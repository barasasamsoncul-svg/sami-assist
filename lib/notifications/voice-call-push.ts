import "server-only";

import { sendExpoPushToAccount } from "@/lib/notifications/expo-push";
import { query as customerQuery } from "@/lib/db";
import {
  databasePool as runnerDatabasePool,
  query as runnerQuery,
} from "@/apps/runner/server/db";
import {
  enqueueVoiceCallState,
  type VoiceCallState,
} from "@/lib/notifications/voice-call-state-queue";

type VoiceCallParticipants = {
  customerId: string;
  runnerId: string;
  callId: string;
  errandId: string;
  jobId: string;
  callerType?: "customer" | "runner";
  callerRef?: string;
  status?: "ringing" | "active" | "rejected" | "ended" | "missed" | "failed";
};

/**
 * Removes the ringing alert from both participants. A missed call also
 * creates a separate data event for the original caller so their device
 * can present a normal, persistent notification-center entry.
 */
export async function notifyVoiceCallClearedToParticipants(
  call: VoiceCallParticipants,
): Promise<void> {
  const status = call.status ?? "ended";
  const data = {
    type: status === "active"
      ? "incoming_voice_call_answered"
      : "incoming_voice_call_cancelled",
    callId: call.callId,
    errandId: call.errandId,
    jobId: call.jobId,
    status,
  };
  const collapseId = `sami-call-state-${call.callId}-${status}`;

  const sendClearToAccount = async (
    accountType: "customer" | "runner",
    accountId: string,
  ): Promise<void> => {
    const device = await customerQuery<{ id: string }>(
      `SELECT id
       FROM public.notification_push_devices
       WHERE account_type = $1
         AND account_id = $2::uuid
         AND is_active = true
       LIMIT 1`,
      [accountType, accountId],
    );
    if (device.rows.length === 0) return;

    await sendExpoPushToAccount({
      accountType,
      accountId,
      title: "",
      body: "",
      data,
      dataOnly: true,
      ttlSeconds: 60,
      collapseId,
      throwOnError: true,
    });
  };

  const clearAlerts = [
    sendClearToAccount("customer", call.customerId),
    sendClearToAccount("runner", call.runnerId),
  ];

  const missedCallAlert =
    status === "missed" && call.callerType && call.callerRef
      ? (async () => {
          // The generic clear alert is already sent to both participants
          // above. Send only the separate missed-call entry here.
          const device = await customerQuery<{ id: string }>(
            `SELECT id
             FROM public.notification_push_devices
             WHERE account_type = $1
               AND account_id = $2::uuid
               AND is_active = true
             LIMIT 1`,
            [call.callerType, call.callerRef],
          );
          if (device.rows.length === 0) return;
          await sendExpoPushToAccount({
            accountType: call.callerType!,
            accountId: call.callerRef!,
            title: "Missed call",
            body: "Your call was not answered.",
            data: {
              type: "voice_call_missed",
              localCallAlert: "true",
              callId: call.callId,
              errandId: call.errandId,
              jobId: call.jobId,
            },
            channelId: "missed-calls-v3",
            ttlSeconds: 86400,
            collapseId: `sami-missed-call-${call.callId}`,
            throwOnError: true,
          });
        })()
      : Promise.resolve();

  // Settle every request before returning an error so the durable Queue can
  // retry without leaving concurrent delivery requests running after failure.
  const results = await Promise.allSettled([...clearAlerts, missedCallAlert]);
  const failure = results.find((result) => result.status === "rejected");
  if (failure?.status === "rejected") {
    throw failure.reason instanceof Error
      ? failure.reason
      : new Error("Voice-call state notification delivery failed.");
  }
}

/**
 * Queue consumer entry point. A stale state event is ignored if a newer state
 * already won the race (for example, an answer event arriving after hang-up).
 */
export async function deliverVoiceCallStateNotification(
  callId: string,
  status: VoiceCallState,
): Promise<void> {
  const claimed = await runnerQuery<{
    id: string;
    call_id: string;
    status: VoiceCallState;
  }>(
    `WITH claimed AS (
       UPDATE public.runner_job_voice_call_state_outbox
       SET delivery_status = 'processing',
           attempt_count = attempt_count + 1,
           locked_until = now() + interval '2 minutes',
           updated_at = now()
       WHERE call_id = $1::uuid
         AND status = $2
         AND delivered_at IS NULL
         AND available_at <= now()
         AND (
           delivery_status <> 'processing'
           OR locked_until IS NULL
           OR locked_until <= now()
         )
       RETURNING id, call_id, status
     )
     SELECT id::text, call_id::text, status
     FROM claimed
     LIMIT 1`,
    [callId, status],
  );
  const outbox = claimed.rows[0];
  if (!outbox) return;

  try {
    const result = await runnerQuery<{
      id: string;
      job_id: string;
      customer_errand_ref: string;
      customer_id: string;
      runner_id: string;
      caller_type: "customer" | "runner";
      caller_ref: string;
      status: VoiceCallState;
    }>(
      `SELECT id, job_id, customer_errand_ref, customer_id, runner_id,
              caller_type, caller_ref, status
       FROM public.runner_job_voice_calls
       WHERE id = $1::uuid
       LIMIT 1`,
      [callId],
    );
    const call = result.rows[0];

    // Skip obsolete events if a newer call state has already been committed.
    if (call && call.status === status) {
      await notifyVoiceCallClearedToParticipants({
        customerId: call.customer_id,
        runnerId: call.runner_id,
        callId: call.id,
        errandId: call.customer_errand_ref,
        jobId: call.job_id,
        callerType: call.caller_type,
        callerRef: call.caller_ref,
        status: call.status,
      });
    }

    await runnerQuery(
      `UPDATE public.runner_job_voice_call_state_outbox
       SET delivery_status = 'delivered',
           delivered_at = COALESCE(delivered_at, now()),
           locked_until = NULL,
           last_error = NULL,
           updated_at = now()
       WHERE id = $1::uuid`,
      [outbox.id],
    );
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : "Unknown call-state delivery error";
    await runnerQuery(
      `UPDATE public.runner_job_voice_call_state_outbox
       SET delivery_status = 'pending',
           available_at = now() + (LEAST(300, 5 * power(2, LEAST(attempt_count, 6)))::double precision * interval '1 second'),
           locked_until = NULL,
           last_error = $2,
           updated_at = now()
       WHERE id = $1::uuid
         AND delivered_at IS NULL`,
      [outbox.id, reason.slice(0, 1000)],
    );
    throw cause;
  }
}

type ExpiredVoiceCallRow = {
  id: string;
  job_id: string;
  customer_errand_ref: string;
  customer_id: string;
  runner_id: string;
  caller_type: "customer" | "runner";
  caller_ref: string;
};

/**
 * Expires an unanswered call and sends its clear / missed-call notifications
 * in the same database transaction. If notification delivery fails, the
 * status change rolls back so a durable Queue delivery can retry it.
 */
const CALL_RING_TIMEOUT_MS = 45_000;

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/**
 * Best-effort in-process fallback. The durable delayed queue remains the
 * source of truth if this request lifecycle is interrupted.
 */
export async function expireUnansweredVoiceCallAfterDelay(
  callId: string,
): Promise<void> {
  await wait(CALL_RING_TIMEOUT_MS);
  await expireUnansweredVoiceCall(callId);
}

export async function expireUnansweredVoiceCall(
  callId: string,
): Promise<void> {
  const client = await runnerDatabasePool().connect();

  try {
    await client.query("BEGIN");

    const expired = await client.query<ExpiredVoiceCallRow>(
      `UPDATE public.runner_job_voice_calls
       SET
         status = 'missed',
         ended_at = COALESCE(ended_at, now()),
         updated_at = now()
       WHERE id = $1::uuid
         AND status = 'ringing'
         AND created_at <= now() - interval '45 seconds'
       RETURNING
         id,
         job_id,
         customer_errand_ref,
         customer_id,
         runner_id,
         caller_type,
         caller_ref`,
      [callId],
    );

    const call = expired.rows[0];

    if (call) {
      // Persist the state event in the same Runner transaction as the missed
      // status change, then publish its queue wake before committing.
      await enqueueVoiceCallState(call.id, "missed", () =>
        client.query(
          `INSERT INTO public.runner_job_voice_call_state_outbox (call_id, status)
           VALUES ($1::uuid, 'missed')
           ON CONFLICT (call_id, status) DO NOTHING`,
          [call.id],
        ),
      );
    }

    await client.query("COMMIT");
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw cause;
  } finally {
    client.release();
  }
}
