import "server-only";

import { sendExpoPushToAccount } from "@/lib/notifications/expo-push";

type VoiceCallParticipants = {
  customerId: string;
  runnerId: string;
  callId: string;
  errandId: string;
  jobId: string;
};

/**
 * Clears the call alert on both participants' devices after a call state change.
 */
export async function notifyVoiceCallClearedToParticipants(
  call: VoiceCallParticipants,
): Promise<void> {
  const data = {
    type: "incoming_voice_call_cancelled",
    callId: call.callId,
    errandId: call.errandId,
    jobId: call.jobId,
  };

  await Promise.all([
    sendExpoPushToAccount({
      accountType: "customer",
      accountId: call.customerId,
      title: "",
      body: "",
      data,
      dataOnly: true,
      ttlSeconds: 30,
    }),
    sendExpoPushToAccount({
      accountType: "runner",
      accountId: call.runnerId,
      title: "",
      body: "",
      data,
      dataOnly: true,
      ttlSeconds: 30,
    }),
  ]);
}
