
import { createHmac } from "node:crypto";
import { NextResponse } from "next/server";

import { authenticateRunner } from "@/apps/runner/server/auth";
import {
  databasePool as runnerDatabasePool,
  query as runnerQuery,
} from "@/apps/runner/server/db";
import { query as customerQuery } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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

function error(message: string, status = 400) {
  return NextResponse.json(
    { error: message },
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

function buildIceServers(identity: string) {
  const servers: Array<Record<string, unknown>> = [
    {
      urls: [
        "stun:stun.l.google.com:19302",
        "stun:stun1.l.google.com:19302",
      ],
    },
  ];

  const turnUrls = (process.env.TURN_SERVER_URL || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

  const turnSecret = process.env.TURN_SHARED_SECRET || "";

  if (turnUrls.length > 0 && turnSecret.length >= 32) {
    const expiry = Math.floor(Date.now() / 1000) + 3600;
    const username = `${expiry}:${identity}`;

    const credential = createHmac("sha1", turnSecret)
      .update(username)
      .digest("base64");

    servers.push({
      urls: turnUrls,
      username,
      credential,
    });
  }

  return servers;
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
         'in_progress',
         'completion_submitted'
       )
     LIMIT 1`,
    [jobId, runnerId],
  );

  return result.rows[0] ?? null;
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

    const job = await getAssignedJob(jobId, auth.runner.id);

    if (!job) {
      return error(
        "Voice calling is only available to the Runner assigned to this active job.",
        403,
      );
    }

    const params = new URL(request.url).searchParams;
    const callId = safeText(params.get("callId"), 80);

    const afterValue = Number(params.get("after") || 0);
    const after =
      Number.isSafeInteger(afterValue) && afterValue >= 0
        ? afterValue
        : 0;

    if (callId && !validUuid(callId)) {
      return error("A valid call identifier is required.", 400);
    }

    // Mark unanswered calls as missed after 45 seconds.
    await runnerQuery(
      `UPDATE public.runner_job_voice_calls
       SET
         status = 'missed',
         ended_at = now(),
         updated_at = now()
       WHERE job_id = $1::uuid
         AND runner_id = $2::uuid
         AND status = 'ringing'
         AND created_at < now() - interval '45 seconds'`,
      [job.id, auth.runner.id],
    );

    let callResult: { rows: VoiceCallRow[] };

    if (callId) {
      callResult = await runnerQuery<VoiceCallRow>(
        `SELECT *
         FROM public.runner_job_voice_calls
         WHERE id = $1::uuid
           AND job_id = $2::uuid
           AND runner_id = $3::uuid
           AND (
             (caller_type = 'runner' AND caller_ref = $3)
             OR
             (callee_type = 'runner' AND callee_ref = $3)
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

    if (!call) {
      return success({
        call: null,
        signals: [],
        nextAfter: after,
        iceServers: buildIceServers(auth.runner.id),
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
      [call.id, call.customer_id, after],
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
        : after;

    return success({
      call: serializeCall(call),
      signals,
      nextAfter,
      iceServers: buildIceServers(auth.runner.id),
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
        "Voice calling is not available for this Runner job.",
        403,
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

        await client.query("COMMIT");

        return success(
          {
            call: serializeCall(call),
            offerSignalId: Number(signal.rows[0].id),
            iceServers: buildIceServers(auth.runner.id),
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
             (caller_type = 'runner' AND caller_ref = $3)
             OR
             (callee_type = 'runner' AND callee_ref = $3)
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

    if (action === "reject" || action === "end") {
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
          action === "reject" ? "rejected" : "ended";

        await client.query(
          `UPDATE public.runner_job_voice_calls
           SET
             status = $2,
             ended_at = now(),
             updated_at = now()
           WHERE id = $1::uuid`,
          [callId, nextStatus],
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
