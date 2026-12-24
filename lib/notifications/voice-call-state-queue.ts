import { Queue } from "@vercel/queue";

export type VoiceCallState = "active" | "rejected" | "ended" | "missed" | "failed";

export const VOICE_CALL_STATE_TOPIC = "sami-voice-call-state";

export const voiceCallStateQueue = new Queue({
  routing: "pin",
});

/**
 * Enqueue state changes before the call transaction commits. A queue publish
 * failure therefore rolls back the state transition instead of leaving the
 * recipient's native call UI permanently stale.
 */
export async function enqueueVoiceCallState(
  callId: string,
  status: VoiceCallState,
  persistOutbox: () => Promise<unknown>,
  attempt = 0,
): Promise<void> {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(callId)
  ) {
    throw new Error("A valid voice-call identifier is required.");
  }

  // Call this inside the transaction that changes the voice-call row. If
  // either persistence or queue publication fails, the transaction rolls back.
  await persistOutbox();

  await voiceCallStateQueue.send(
    VOICE_CALL_STATE_TOPIC,
    { callId, status },
    {
      delaySeconds: 1,
      retentionSeconds: 24 * 60 * 60,
      idempotencyKey: `sami-voice-call-state:${callId}:${status}:${attempt}`,
    },
  );
}
