import "server-only";

import { sendExpoPushToAccount } from "@/lib/notifications/expo-push";
import { query as runnerQuery } from "@/apps/runner/server/db";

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
    type: "incoming_voice_call_cancelled",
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
    }),
    sendExpoPushToAccount({
      accountType: "runner",
      accountId: call.runnerId,
      title: "",
      body: "",
      data,
      dataOnly: true,
      ttlSeconds: 60,
    }),
  ];

  const missedCallAlert =
    call.status === "missed" && call.callerType && call.callerRef
      ? sendExpoPushToAccount({
          accountType: call.callerType,
          accountId: call.callerRef,
          title: "Missed call",
          body: "You did not answer an incoming SaMi voice call.",
          data: {
            type: "voice_call_missed",
            callId: call.callId,
            errandId: call.errandId,
            jobId: call.jobId,
          },
          channelId: "missed-calls-v3",
          ttlSeconds: 86400,
        })
      : Promise.resolve();

  await Promise.all([...clearAlerts, missedCallAlert]);
}
 
const CALL_RING_TIMEOUT_MS = 45_000;

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/**
 * Runs after the outgoing-call response. If the same call is still ringing
 * after 45 seconds, records it as missed and notifies both participants.
 * Answered, declined, ended, or already-expired calls are left untouched.
 */
export async function expireUnansweredVoiceCall(
  call: VoiceCallParticipants & {
    callerType: "customer" | "runner";
    callerRef: string;
  },
): Promise<void> {
  await wait(CALL_RING_TIMEOUT_MS);

  const expired = await runnerQuery<{ id: string }>(
    `UPDATE public.runner_job_voice_calls
     SET
       status = 'missed',
       ended_at = COALESCE(ended_at, now()),
       updated_at = now()
     WHERE id = $1::uuid
       AND status = 'ringing'
       AND created_at <= now() - interval '45 seconds'
     RETURNING id`,
    [call.callId],
  );

  if (expired.rows.length === 0) return;

  await notifyVoiceCallClearedToParticipants({
    ...call,
    status: "missed",
  });
}
