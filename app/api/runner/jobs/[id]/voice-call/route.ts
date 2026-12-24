
import { after, NextResponse } from "next/server";
import { expireUnansweredVoiceCallAfterDelay } from "@/lib/notifications/voice-call-push";
import { enqueueVoiceCallExpiry } from "@/lib/notifications/voice-call-expiry-queue";
import { enqueueVoiceCallInvitation } from "@/lib/notifications/voice-call-invitation-queue";
import { deliverVoiceCallInvitation } from "@/lib/notifications/voice-call-invitation-delivery";
import { enqueueVoiceCallState } from "@/lib/notifications/voice-call-state-queue";

import { authenticateRunner } from "@/apps/runner/server/auth";
import {
  databasePool as runnerDatabasePool,
  query as runnerQuery,
} from "@/apps/runner/server/db";
import { query as customerQuery } from "@/lib/db";
import { getCloudflareIceServers } from "@/lib/voice-call-turn";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

type RouteContext = {
  params: Promise<{ id: string }>;
};

type ParticipantType = "customer" | "runner";
type CallStatus =
  | "ringing"
  | "active"
  | "rejected"
  | "ended"
  | "missed"
  | "failed";

type JobRow = {
  id: string;
  customer_errand_ref: string;
  accepted_runner_id: string;
  status: string;
};

type VoiceCallRow = {
  id: string;
  job_id: string;
  customer_errand_ref: string;
  customer_id: string;
  runner_id: string;
  caller_type: ParticipantType;
  caller_ref: string;
  callee_type: ParticipantType;
  callee_ref: string;
  status: CallStatus;
  created_at: string;
  answered_at: string | null;
  ended_at: string | null;
};

type SignalRow = {
  id: string | number;
  signal_type: "offer" | "answer" | "ice_candidate";
  payload: Record<string, unknown>;
  from_type: ParticipantType;
  from_ref: string;
  created_at: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function safeText(value: unknown, maxLength: number): string {
  return typeof value === "string"
    ? value.trim().slice(0, maxLength)
    : "";
}

function validUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function error(message: string, status = 400, code?: string) {
  return NextResponse.json(
    { error: message, ...(code ? { code } : {}) },
    {
      status,
      headers: { "Cache-Control": "no-store, private" },
    },
  );
}

function success(data: Record<string, unknown>, status = 200) {
  return NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "no-store, private" },
  });
}

function serializeCall(call: VoiceCallRow) {
  return {
    id: call.id,
    jobId: call.job_id,
    customerErrandRef: call.customer_errand_ref,
    customerId: call.customer_id,
    runnerId: call.runner_id,
    callerType: call.caller_type,
    callerRef: call.caller_ref,
    calleeType: call.callee_type,
    calleeRef: call.callee_ref,
    status: call.status,
    createdAt: call.created_at,
    answeredAt: call.answered_at,
    endedAt: call.ended_at,
  };
}


function validSessionDescription(
  value: unknown,
  expectedType: "offer" | "answer",
): boolean {
  if (!isRecord(value)) return false;

  return (
    value.type === expectedType &&
    typeof value.sdp === "string" &&
    value.sdp.length > 0 &&
    JSON.stringify(value).length <= 12000
  );
}

async function getAssignedJob(
  jobId: string,
  runnerId: string,
): Promise<JobRow | null> {
  const result = await runnerQuery<JobRow>(
    `SELECT
       id,
       customer_errand_ref,
       accepted_runner_id,
       status
     FROM public.runner_jobs
     WHERE id = $1::uuid
       AND accepted_runner_id = $2::uuid
       AND status IN (
         'accepted',
         'in_progress'
       )
     LIMIT 1`,
    [jobId, runnerId],
  );

  const job = result.rows[0] ?? null;
  if (!job) return null;

  const errand = await customerQuery<{ status: string }>(
    `SELECT status
     FROM public.errands
     WHERE id::text = $1
       AND status IN ('assigned', 'accepted', 'in_progress')
     LIMIT 1`,
    [job.customer_errand_ref],
  );

  return errand.rows[0] ? job : null;
}

async function getCustomerId(errandRef: string) {
  const result = await customerQuery<{
    customer_id: string;
  }>(
    `SELECT customer_id
     FROM public.errands
     WHERE id::text = $1
     LIMIT 1`,
    [errandRef],
  );

  return result.rows[0]?.customer_id ?? null;
}

export async function GET(
  request: Request,
  context: RouteContext,
) {
  try {
    const auth = await authenticateRunner(request);

    if (auth.response) return auth.response;

    const { id: jobId } = await context.params;

    if (!validUuid(jobId)) {
      return error("A valid Runner job is required.", 400);
    }

    const params = new URL(request.url).searchParams;
    const callId = safeText(params.get("callId"), 80);
    if (callId && !validUuid(callId)) {
      return error("A valid call identifier is required.", 400);
    }

    const job = await getAssignedJob(jobId, auth.runner.id);

    if (!job) {
      // Close live calls and record their state-notification work atomically.
      const cleanupClient = await runnerDatabasePool().connect();
      try {
        await cleanupClient.query("BEGIN");
        const revokedCalls = await cleanupClient.query<VoiceCallRow>(
          `UPDATE public.runner_job_voice_calls
           SET status = 'ended',
               ended_at = COALESCE(ended_at, now()),
               updated_at = now()
           WHERE job_id = $1::uuid
             AND runner_id = $2::uuid
             AND status IN ('ringing', 'active')
           RETURNING *`,
          [jobId, auth.runner.id],
        );
        for (const call of revokedCalls.rows) {
          await enqueueVoiceCallState(call.id, "ended", () =>
            cleanupClient.query(
              `INSERT INTO public.runner_job_voice_call_state_outbox (call_id, status)
               VALUES ($1::uuid, 'ended')
               ON CONFLICT (call_id, status) DO NOTHING`,
              [call.id],
            ),
          );
        }
        await cleanupClient.query("COMMIT");
      } catch (cause) {
        await cleanupClient.query("ROLLBACK").catch(() => undefined);
        throw cause;
      } finally {
        cleanupClient.release();
      }

      if (callId) {
        const endedCall = await runnerQuery<VoiceCallRow>(
          `SELECT *
           FROM public.runner_job_voice_calls
           WHERE id = $1::uuid
             AND job_id = $2::uuid
             AND runner_id = $3::uuid
             AND (
               (caller_type = 'runner' AND caller_ref = $3::text)
               OR
               (callee_type = 'runner' AND callee_ref = $3::text)
             )
           LIMIT 1`,
          [callId, jobId, auth.runner.id],
        );

        return success({
          call: endedCall.rows[0] ? serializeCall(endedCall.rows[0]) : null,
          signals: [],
        });
      }

      return error(
        "This call couldn't be started right now.",
        403,
        "CALL_NOT_ACTIVE",
      );
    }

    const afterValue = Number(params.get("after") || 0);
    const afterSignalId =
      Number.isSafeInteger(afterValue) && afterValue >= 0
        ? afterValue
        : 0;

    // Expire abandoned calls transactionally and keep their notification
    // state in the durable outbox for background retry.
    const cleanupClient = await runnerDatabasePool().connect();
    try {
      await cleanupClient.query("BEGIN");
      const expiredCalls = await cleanupClient.query<VoiceCallRow>(
        `UPDATE public.runner_job_voice_calls
         SET status = 'failed',
             ended_at = COALESCE(ended_at, now()),
             updated_at = now()
         WHERE runner_id = $1::uuid
           AND status = 'active'
           AND updated_at < now() - interval '3 minutes'
         RETURNING *`,
        [auth.runner.id],
      );
      for (const call of expiredCalls.rows) {
        await enqueueVoiceCallState(call.id, "failed", () =>
          cleanupClient.query(
            `INSERT INTO public.runner_job_voice_call_state_outbox (call_id, status)
             VALUES ($1::uuid, 'failed')
             ON CONFLICT (call_id, status) DO NOTHING`,
            [call.id],
          ),
        );
      }
      await cleanupClient.query("COMMIT");
    } catch (cause) {
      await cleanupClient.query("ROLLBACK").catch(() => undefined);
      throw cause;
    } finally {
      cleanupClient.release();
    }

    let callResult: { rows: VoiceCallRow[] };

    if (callId) {
      callResult = await runnerQuery<VoiceCallRow>(
        `SELECT *
         FROM public.runner_job_voice_calls
         WHERE id = $1::uuid
           AND job_id = $2::uuid
           AND runner_id = $3::uuid
           AND (
             (caller_type = 'runner' AND caller_ref = $3::text)
             OR
             (callee_type = 'runner' AND callee_ref = $3::text)
           )
         LIMIT 1`,
        [callId, job.id, auth.runner.id],
      );
    } else {
      callResult = await runnerQuery<VoiceCallRow>(
        `SELECT *
         FROM public.runner_job_voice_calls
         WHERE job_id = $1::uuid
           AND runner_id = $2::uuid
           AND status IN ('ringing', 'active')
         ORDER BY created_at DESC
         LIMIT 1`,
        [job.id, auth.runner.id],
      );
    }

const call = callResult.rows[0] ?? null;

    // An active call stays live while the Runner app keeps polling. Calls
    // abandoned by both devices expire after the three-minute lease window.
    if (callId && call?.status === "active") {
      await runnerQuery(
        `UPDATE public.runner_job_voice_calls
         SET updated_at = now()
         WHERE id = $1::uuid
           AND job_id = $2::uuid
           AND runner_id = $3::uuid
           AND status = 'active'
           AND updated_at < now() - interval '10 seconds'`,
        [call.id, job.id, auth.runner.id],
      );
    }

const includeIceServers =
  params.get("includeIceServers") === "1";

const iceServers = includeIceServers
  ? await getCloudflareIceServers()
  : undefined;

if (!call) {
  return success({
    call: null,
    signals: [],
    nextAfter: afterSignalId,
    ...(iceServers ? { iceServers } : {}),
  });
}

    const signalResult = await runnerQuery<SignalRow>(
      `SELECT
         id,
         signal_type,
         payload,
         from_type,
         from_ref,
         created_at
       FROM public.runner_job_voice_signals
       WHERE call_id = $1::uuid
         AND from_type = 'customer'
         AND from_ref = $2
         AND id > $3
       ORDER BY id ASC
       LIMIT 100`,
      [call.id, call.customer_id, afterSignalId],
    );

    const signals = signalResult.rows.map((row) => ({
      id: Number(row.id),
      signalType: row.signal_type,
      payload: row.payload,
      fromType: row.from_type,
      fromRef: row.from_ref,
      createdAt: row.created_at,
    }));

    const nextAfter =
      signals.length > 0
        ? signals[signals.length - 1].id
        : afterSignalId;

return success({
  call: serializeCall(call),
  signals,
  nextAfter,
  ...(iceServers ? { iceServers } : {}),
});
  } catch (cause) {
    console.error(
      "[SaMi Runner voice call] Read failed.",
      cause instanceof Error ? cause.message : "unknown error",
    );

    return error(
      "Voice-call information could not be loaded. Please try again.",
      503,
    );
  }
}

export async function POST(
  request: Request,
  context: RouteContext,
) {
  try {
    const auth = await authenticateRunner(request);

    if (auth.response) return auth.response;

    const { id: jobId } = await context.params;

    if (!validUuid(jobId)) {
      return error("A valid Runner job is required.", 400);
    }

    const job = await getAssignedJob(jobId, auth.runner.id);
    if (!job) {
      return error(
        "This call couldn't be started right now.",
        403,
        "CALL_NOT_ACTIVE",
      );
    }

    const payload: unknown = await request.json().catch(() => null);

    if (!isRecord(payload)) {
      return error("A valid voice-call action is required.", 400);
    }

    const action = safeText(payload.action, 30);

    // -----------------------------------------------------
    // RUNNER INITIATES A CALL
    // -----------------------------------------------------

    if (action === "start") {
      const offer = payload.offer;

      if (!validSessionDescription(offer, "offer")) {
        return error("A valid WebRTC offer is required.", 400);
      }

      const customerId = await getCustomerId(
        job.customer_errand_ref,
      );

      if (!customerId) {
        return error(
          "The Customer account for this job could not be identified.",
          409,
        );
      }

      const client = await runnerDatabasePool().connect();

      try {
        await client.query("BEGIN");

        // Completion locks this same Runner job row. Revalidate and lock the
        // active assignment before a new call can be created.
        const lockedJob = await client.query(
          `SELECT id
           FROM public.runner_jobs
           WHERE id = $1::uuid
             AND accepted_runner_id = $2::uuid
             AND status IN ('accepted', 'in_progress')
           FOR UPDATE`,
          [job.id, auth.runner.id],
        );
        if (lockedJob.rows.length === 0) {
          await client.query("ROLLBACK");
          return error("This call couldn't be started right now.", 409, "CALL_NOT_ACTIVE");
        }

        // Serialize call creation for both participants, even when they are
        // trying to call from different active errands at the same time.
        const participantLocks = [
          `customer:${customerId}`,
          `runner:${auth.runner.id}`,
        ].sort();

        for (const participantKey of participantLocks) {
          await client.query(
            "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
            [participantKey],
          );
        }

        // Release old calls for either participant before enforcing the
        // one-live-call-per-participant rule across all active errands.
        const expiredCalls = await client.query<VoiceCallRow>(
          `UPDATE public.runner_job_voice_calls
           SET
             status = CASE WHEN status = 'ringing' THEN 'missed' ELSE 'failed' END,
             ended_at = COALESCE(ended_at, now()),
             updated_at = now()
           WHERE (customer_id = $1 OR runner_id = $2::uuid)
             AND (
               (status = 'ringing' AND created_at < now() - interval '45 seconds')
               OR
               (status = 'active' AND updated_at < now() - interval '3 minutes')
             )
           RETURNING *`,
          [customerId, auth.runner.id],
        );

        for (const expiredCall of expiredCalls.rows) {
          const expiredStatus = expiredCall.status === "missed" ? "missed" as const : "failed" as const;
          await enqueueVoiceCallState(expiredCall.id, expiredStatus, () =>
            client.query(
              `INSERT INTO public.runner_job_voice_call_state_outbox (call_id, status)
               VALUES ($1::uuid, $2)
               ON CONFLICT (call_id, status) DO NOTHING`,
              [expiredCall.id, expiredStatus],
            ),
          );
        }

        const activeCallResult = await client.query<{
          customer_id: string;
          runner_id: string;
        }>(
          `SELECT customer_id, runner_id
           FROM public.runner_job_voice_calls
           WHERE status IN ('ringing', 'active')
             AND (customer_id = $1 OR runner_id = $2::uuid)
           ORDER BY created_at DESC
           LIMIT 1
           FOR UPDATE`,
          [customerId, auth.runner.id],
        );

        const activeCall = activeCallResult.rows[0];

        if (activeCall) {
          await client.query("ROLLBACK");

          return error(
            activeCall.runner_id === auth.runner.id
              ? "You are already on an active call. Finish your current call before starting another."
              : "The Customer is already on an active call. Try again after their current call ends.",
            409,
          );
        }

        const inserted = await client.query<VoiceCallRow>(
          `INSERT INTO public.runner_job_voice_calls (
             job_id,
             customer_errand_ref,
             customer_id,
             runner_id,
             caller_type,
             caller_ref,
             callee_type,
             callee_ref,
             status
           )
           VALUES (
             $1::uuid,
             $2,
             $3,
             $4::uuid,
             'runner',
             $4,
             'customer',
             $3,
             'ringing'
           )
           RETURNING *`,
          [
            job.id,
            job.customer_errand_ref,
            customerId,
            auth.runner.id,
          ],
        );

        const call = inserted.rows[0];

        const signal = await client.query<{ id: string }>(
          `INSERT INTO public.runner_job_voice_signals (
             call_id,
             from_type,
             from_ref,
             signal_type,
             payload
           )
           VALUES (
             $1::uuid,
             'runner',
             $2,
             'offer',
             $3::jsonb
           )
           RETURNING id`,
          [
            call.id,
            auth.runner.id,
            JSON.stringify(offer),
          ],
        );

        const callerName =
          auth.runner.full_name?.trim() || "SaMi Runner";

        await client.query(
          `INSERT INTO public.runner_job_voice_call_deliveries (call_id, platform, caller_name)
           VALUES ($1::uuid, 'android', $2), ($1::uuid, 'ios', $2)
           ON CONFLICT (call_id, platform) DO NOTHING`,
          [call.id, callerName],
        );

        await enqueueVoiceCallExpiry(call.id);
        await client.query("COMMIT");

        // Invitation delivery is published after commit. If Queue is
        // temporarily unavailable, the durable platform rows are recovered
        // by the scheduled invitation recovery worker.
        try {
          await enqueueVoiceCallInvitation(call.id, callerName);
        } catch (queueCause) {
          console.error(
            "[SaMi Voice Call] Queue publication failed; using the durable invitation outbox directly.",
            queueCause instanceof Error ? queueCause.message : "Unknown queue error",
          );

          try {
            await deliverVoiceCallInvitation(call.id, callerName);
          } catch (deliveryCause) {
            console.error(
              "[SaMi Voice Call] Direct invitation delivery failed; short retries are scheduled.",
              deliveryCause instanceof Error ? deliveryCause.message : "Unknown delivery error",
            );

            // Do not wait for the two-minute cron when a call only rings for
            // 45 seconds. Keep retrying the same per-platform durable rows
            // while the call is in its active ringing window.
            after(async () => {
              for (let attempt = 0; attempt < 3; attempt += 1) {
                await new Promise((resolve) =>
                  setTimeout(resolve, 4000 * (attempt + 1)),
                );
                try {
                  await deliverVoiceCallInvitation(call.id, callerName);
                  return;
                } catch (retryCause) {
                  console.error(
                    "[SaMi Voice Call] Durable invitation retry failed.",
                    retryCause instanceof Error ? retryCause.message : "Unknown delivery error",
                  );
                }
              }
            });
          }
        }
        after(async () => {
          await expireUnansweredVoiceCallAfterDelay(call.id);
        });

return success(
  {
    call: serializeCall(call),
    offerSignalId: Number(signal.rows[0].id),
  },
  201,
);
      } catch (cause) {
        await client.query("ROLLBACK").catch(() => undefined);

        if (isRecord(cause) && cause.code === "23505") {
          return error(
            "A voice call is already ringing or active for this errand.",
            409,
          );
        }

        throw cause;
      } finally {
        client.release();
      }
    }

    const callId = safeText(payload.callId, 80);

    if (!validUuid(callId)) {
      return error("A valid call identifier is required.", 400);
    }

    // -----------------------------------------------------
    // RUNNER ANSWERS A CUSTOMER CALL
    // -----------------------------------------------------

    if (action === "answer") {
      const answer = payload.answer;

      if (!validSessionDescription(answer, "answer")) {
        return error("A valid WebRTC answer is required.", 400);
      }

      const client = await runnerDatabasePool().connect();

      try {
        await client.query("BEGIN");

        const result = await client.query<VoiceCallRow>(
          `SELECT *
           FROM public.runner_job_voice_calls
           WHERE id = $1::uuid
             AND job_id = $2::uuid
             AND runner_id = $3::uuid
           FOR UPDATE`,
          [callId, job.id, auth.runner.id],
        );

        const call = result.rows[0];

        if (
          !call ||
          call.callee_type !== "runner" ||
          call.callee_ref !== auth.runner.id ||
          call.status !== "ringing"
        ) {
          await client.query("ROLLBACK");

          return error(
            "This call is no longer available to answer.",
            409,
            "CALL_TERMINAL",
          );
        }

        await client.query(
          `UPDATE public.runner_job_voice_calls
           SET
             status = 'active',
             answered_at = now(),
             updated_at = now()
           WHERE id = $1::uuid`,
          [callId],
        );

        await client.query(
          `INSERT INTO public.runner_job_voice_signals (
             call_id,
             from_type,
             from_ref,
             signal_type,
             payload
           )
           VALUES (
             $1::uuid,
             'runner',
             $2,
             'answer',
             $3::jsonb
           )`,
          [
            callId,
            auth.runner.id,
            JSON.stringify(answer),
          ],
        );

        await enqueueVoiceCallState(call.id, "active", () =>
          client.query(
            `INSERT INTO public.runner_job_voice_call_state_outbox (call_id, status)
             VALUES ($1::uuid, 'active')
             ON CONFLICT (call_id, status) DO NOTHING`,
            [call.id],
          ),
        );
        await client.query("COMMIT");

        return success({
          ok: true,
          status: "active",
        });
      } catch (cause) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw cause;
      } finally {
        client.release();
      }
    }

    // -----------------------------------------------------
    // RUNNER SENDS AN ICE CANDIDATE
    // -----------------------------------------------------

    if (action === "signal") {
      const signalType = safeText(payload.signalType, 30);
      const candidate = payload.payload;

      if (
        signalType !== "ice_candidate" ||
        !isRecord(candidate) ||
        JSON.stringify(candidate).length > 12000
      ) {
        return error(
          "Only valid WebRTC ICE candidates can be sent.",
          400,
        );
      }

      const callResult = await runnerQuery<VoiceCallRow>(
        `SELECT *
         FROM public.runner_job_voice_calls
         WHERE id = $1::uuid
           AND job_id = $2::uuid
           AND runner_id = $3::uuid
           AND status IN ('ringing', 'active')
           AND (
             (caller_type = 'runner' AND caller_ref = $3::text)
             OR
             (callee_type = 'runner' AND callee_ref = $3::text)
           )
         LIMIT 1`,
        [callId, job.id, auth.runner.id],
      );

      if (!callResult.rows[0]) {
        return error(
          "This call has ended or you are not a participant.",
          409,
        );
      }

      await runnerQuery(
        `INSERT INTO public.runner_job_voice_signals (
           call_id,
           from_type,
           from_ref,
           signal_type,
           payload
         )
         VALUES (
           $1::uuid,
           'runner',
           $2,
           'ice_candidate',
           $3::jsonb
         )`,
        [
          callId,
          auth.runner.id,
          JSON.stringify(candidate),
        ],
      );

      await runnerQuery(
        `UPDATE public.runner_job_voice_calls
         SET updated_at = now()
         WHERE id = $1::uuid`,
        [callId],
      );

      return success({ ok: true });
    }

    // -----------------------------------------------------
    // RUNNER REJECTS OR ENDS A CALL
    // -----------------------------------------------------

    if (action === "reject" || action === "end" || action === "fail") {
      const client = await runnerDatabasePool().connect();

      try {
        await client.query("BEGIN");

        const result = await client.query<VoiceCallRow>(
          `SELECT *
           FROM public.runner_job_voice_calls
           WHERE id = $1::uuid
             AND job_id = $2::uuid
             AND runner_id = $3::uuid
           FOR UPDATE`,
          [callId, job.id, auth.runner.id],
        );

        const call = result.rows[0];

        if (
          !call ||
          ![
            call.caller_ref,
            call.callee_ref,
          ].includes(auth.runner.id)
        ) {
          await client.query("ROLLBACK");

          return error(
            "This call is not available to your Runner account.",
            404,
          );
        }

        if (!["ringing", "active"].includes(call.status)) {
          await client.query("ROLLBACK");

          return error("This call has already ended.", 409);
        }

        if (
          action === "reject" &&
          (
            call.callee_type !== "runner" ||
            call.callee_ref !== auth.runner.id ||
            call.status !== "ringing"
          )
        ) {
          await client.query("ROLLBACK");

          return error(
            "Only the invited Runner can reject this ringing call.",
            409,
          );
        }

        const nextStatus =
          action === "reject" ? "rejected" : action === "fail" ? "failed" : "ended";

        await client.query(
          `UPDATE public.runner_job_voice_calls
           SET
             status = $2,
             ended_at = now(),
             updated_at = now()
           WHERE id = $1::uuid`,
          [callId, nextStatus],
        );

        const state = nextStatus as "rejected" | "failed" | "ended";
        await enqueueVoiceCallState(call.id, state, () =>
          client.query(
            `INSERT INTO public.runner_job_voice_call_state_outbox (call_id, status)
             VALUES ($1::uuid, $2)
             ON CONFLICT (call_id, status) DO NOTHING`,
            [call.id, state],
          ),
        );
        await client.query("COMMIT");

        return success({
          ok: true,
          status: nextStatus,
        });
      } catch (cause) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw cause;
      } finally {
        client.release();
      }
    }

    return error("Unsupported voice-call action.", 400);
  } catch (cause) {
    console.error(
      "[SaMi Runner voice call] Request failed.",
      cause instanceof Error ? cause.message : "unknown error",
    );

    return error(
      "The voice-call request could not be completed. Please try again.",
      503,
    );
  }
}
