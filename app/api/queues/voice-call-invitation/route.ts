import { voiceCallInvitationQueue } from "@/lib/notifications/voice-call-invitation-queue";
import { deliverVoiceCallInvitation } from "@/lib/notifications/voice-call-invitation-delivery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type InvitationMessage = {
  callId?: unknown;
  callerName?: unknown;
};

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  );
}

export const POST = voiceCallInvitationQueue.handleCallback(
  async (message: InvitationMessage) => {
    if (!message || !isUuid(message.callId)) {
      throw new Error("The incoming voice-call invitation message is invalid.");
    }

    const callerName =
      typeof message.callerName === "string"
        ? message.callerName.trim().slice(0, 100)
        : "SaMi contact";

    await deliverVoiceCallInvitation(message.callId, callerName || "SaMi contact");
  },
);
