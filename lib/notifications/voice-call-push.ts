import "server-only";

import { sendExpoPushToAccount } from "@/lib/notifications/expo-push";
import { databasePool as runnerDatabasePool } from "@/apps/runner/server/db";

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
  const data = {
    type: call.status === "active"
      ? "incoming_voice_call_answered"
      : "incoming_voice_call_cancelled",
    callId: call.callId,
    errandId: call.errandId,
    jobId: call.jobId,
    status: call.status ?? "ended",
  };

  const clearAlerts = [
    sendExpoPushToAccount({
      accountType: "customer",
      accountId: call.customerId,
      title: "",
      body: "",
      data,
      dataOnly: true,
      ttlSeconds: 60,
      throwOnError: call.status === "missed",
    }),
    sendExpoPushToAccount({
      accountType: "runner",
      accountId: call.runnerId,
      title: "",
      body: "",
      data,
      dataOnly: true,
      ttlSeconds: 60,
      throwOnError: call.status === "missed",
    }),
  ];

  const missedCallAlert =
    call.status === "missed" && call.callerType && call.callerRef
      ? sendExpoPushToAccount({
          accountType: call.callerType,
          accountId: call.callerRef,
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
          throwOnError: true,
        })
      : Promise.resolve();

  // Wait for every push request to settle before throwing. This prevents
  // one failed ticket batch from rolling back while sibling sends are still
  // in flight and potentially creating duplicate alerts on queue retry.
  const results = await Promise.allSettled([...clearAlerts, missedCallAlert]);
  const failure = results.find((result) => result.status === "rejected");
  if (failure?.status === "rejected") {
    throw failure.reason instanceof Error
      ? failure.reason
      : new Error("Critical missed-call notification delivery failed.");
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
      await notifyVoiceCallClearedToParticipants({
        customerId: call.customer_id,
        runnerId: call.runner_id,
        callId: call.id,
        errandId: call.customer_errand_ref,
        jobId: call.job_id,
        callerType: call.caller_type,
        callerRef: call.caller_ref,
        status: "missed",
      });
    }

    await client.query("COMMIT");
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw cause;
  } finally {
    client.release();
  }
}
