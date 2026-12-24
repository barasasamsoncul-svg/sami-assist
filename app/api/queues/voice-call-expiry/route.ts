import { voiceCallExpiryQueue } from "@/lib/notifications/voice-call-expiry-queue";
import { expireUnansweredVoiceCall } from "@/lib/notifications/voice-call-push";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type VoiceCallExpiryMessage = {
  callId?: unknown;
};

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

export const POST = voiceCallExpiryQueue.handleCallback(
  async (message: VoiceCallExpiryMessage) => {
    if (!message || !isUuid(message.callId)) {
      throw new Error("The voice-call expiry queue message is invalid.");
    }

    await expireUnansweredVoiceCall(message.callId);
  },
);
