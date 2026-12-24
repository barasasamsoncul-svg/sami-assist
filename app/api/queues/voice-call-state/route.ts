import { voiceCallStateQueue, type VoiceCallState } from "@/lib/notifications/voice-call-state-queue";
import { deliverVoiceCallStateNotification } from "@/lib/notifications/voice-call-push";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type VoiceCallStateMessage = {
  callId?: unknown;
  status?: unknown;
};

const VALID_STATUSES = new Set<VoiceCallState>([
  "active",
  "rejected",
  "ended",
  "missed",
  "failed",
]);

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  );
}

export const POST = voiceCallStateQueue.handleCallback(
  async (message: VoiceCallStateMessage) => {
    if (!message || !isUuid(message.callId) || !VALID_STATUSES.has(message.status as VoiceCallState)) {
      throw new Error("The voice-call state notification payload is invalid.");
    }

    await deliverVoiceCallStateNotification(
      message.callId,
      message.status as VoiceCallState,
    );
  },
);
