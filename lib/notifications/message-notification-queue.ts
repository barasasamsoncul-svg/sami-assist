import { Queue } from "@vercel/queue";

export const MESSAGE_NOTIFICATION_TOPIC = "sami-message-notification";

export const messageNotificationQueue = new Queue({
  routing: "pin",
});

export async function enqueueMessageNotification(messageId: string, attempt = 0): Promise<void> {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(messageId)
  ) {
    throw new Error("A valid message identifier is required.");
  }

  await messageNotificationQueue.send(
    MESSAGE_NOTIFICATION_TOPIC,
    { messageId },
    {
      delaySeconds: 1,
      retentionSeconds: 24 * 60 * 60,
      idempotencyKey: "sami-message-notification:" + messageId + ":" + attempt,
    },
  );
}
