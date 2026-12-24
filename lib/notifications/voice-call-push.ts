import "server-only";

import { sendExpoPushToAccount } from "@/lib/notifications/expo-push";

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
          title: "",
          body: "",
          data: {
            type: "voice_call_missed",
            callId: call.callId,
            errandId: call.errandId,
            jobId: call.jobId,
          },
          dataOnly: true,
          ttlSeconds: 60,
        })
      : Promise.resolve();

  await Promise.all([...clearAlerts, missedCallAlert]);
}
