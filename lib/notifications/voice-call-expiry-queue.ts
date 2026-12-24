import { Queue } from "@vercel/queue";

export const VOICE_CALL_EXPIRY_TOPIC = "sami-voice-call-expiry";

export const voiceCallExpiryQueue = new Queue({
  routing: "pin",
});

/**
 * Persist a delayed expiry task before the call transaction commits.
 * If publishing fails, the caller's database transaction is rolled back,
 * so a ringing call cannot be created without a durable expiry message.
 */
export async function enqueueVoiceCallExpiry(callId: string): Promise<void> {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      callId,
    )
  ) {
    throw new Error("A valid voice-call identifier is required.");
  }

  await voiceCallExpiryQueue.send(
    VOICE_CALL_EXPIRY_TOPIC,
    { callId },
    {
      delaySeconds: 45,
      retentionSeconds: 24 * 60 * 60,
      idempotencyKey: "sami-voice-call-expiry:" + callId,
    },
  );
}
