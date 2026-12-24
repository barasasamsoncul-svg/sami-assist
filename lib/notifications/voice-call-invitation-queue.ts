import { Queue } from "@vercel/queue";

export const VOICE_CALL_INVITATION_TOPIC = "sami-voice-call-invitation";

export const voiceCallInvitationQueue = new Queue({
  routing: "pin",
});

/**
 * Publish an incoming invitation after the ringing transaction commits.
 * A durable per-platform delivery row and recovery worker own retries.
 */
export async function enqueueVoiceCallInvitation(
  callId: string,
  callerName: string,
): Promise<void> {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(callId)
  ) {
    throw new Error("A valid voice-call identifier is required.");
  }

  await voiceCallInvitationQueue.send(
    VOICE_CALL_INVITATION_TOPIC,
    {
      callId,
      callerName: callerName.trim().slice(0, 100) || "SaMi contact",
    },
    {
      retentionSeconds: 24 * 60 * 60,
    },
  );
}
