import { messageNotificationQueue } from "@/lib/notifications/message-notification-queue";
import { deliverMessageNotification } from "@/lib/notifications/message-notification-delivery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type MessageNotification = {
  messageId?: unknown;
};

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  );
}

export const POST = messageNotificationQueue.handleCallback(
  async (message: MessageNotification) => {
    if (!message || !isUuid(message.messageId)) {
      throw new Error("The message notification queue payload is invalid.");
    }

    await deliverMessageNotification(message.messageId);
  },
);
