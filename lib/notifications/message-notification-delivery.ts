import "server-only";

import { query as customerQuery } from "@/lib/db";
import { query as runnerQuery } from "@/apps/runner/server/db";
import { sendExpoPushToAccount } from "@/lib/notifications/expo-push";

type ParticipantType = "customer" | "runner";

type MessageNotificationRow = {
  id: string;
  job_id: string;
  customer_errand_ref: string;
  runner_id: string;
  sender_type: ParticipantType;
  sender_ref: string;
  sender_name: string;
  message: string;
  job_status: string;
};

function isActiveStatus(status: string): boolean {
  return ["assigned", "accepted", "in_progress"].includes(status);
}

async function finishOutbox(messageId: string): Promise<void> {
  await runnerQuery(
    `UPDATE public.runner_job_message_notification_outbox
     SET status = 'delivered',
         delivered_at = COALESCE(delivered_at, now()),
         locked_until = NULL,
         last_error = NULL,
         updated_at = now()
     WHERE message_id = $1::uuid`,
    [messageId],
  );
}

async function retryOutbox(messageId: string, cause: unknown): Promise<void> {
  const reason = cause instanceof Error ? cause.message : "Unknown notification delivery error";
  await runnerQuery(
    `UPDATE public.runner_job_message_notification_outbox
     SET status = 'pending',
         available_at = now() + (LEAST(300, 5 * power(2, LEAST(attempt_count, 6)))::double precision * interval '1 second'),
         locked_until = NULL,
         last_error = $2,
         updated_at = now()
     WHERE message_id = $1::uuid
       AND delivered_at IS NULL`,
    [messageId, reason.slice(0, 1000)],
  );
}

/**
 * At-least-once delivery from the Runner database outbox. The inbox insert is
 * idempotent by source_message_id, and Expo uses a stable collapse ID so a
 * redelivered queue event does not create a stack of identical alerts.
 */
export async function deliverMessageNotification(messageId: string): Promise<void> {
  const claimed = await runnerQuery<MessageNotificationRow>(
    `WITH claimed AS (
       UPDATE public.runner_job_message_notification_outbox
       SET status = 'processing',
           attempt_count = attempt_count + 1,
           locked_until = now() + interval '2 minutes',
           updated_at = now()
       WHERE message_id = $1::uuid
         AND delivered_at IS NULL
         AND available_at <= now()
         AND (
           status <> 'processing'
           OR locked_until IS NULL
           OR locked_until <= now()
         )
       RETURNING message_id
     )
     SELECT
       m.id::text AS id,
       m.job_id::text AS job_id,
       m.customer_errand_ref,
       m.runner_id::text AS runner_id,
       m.sender_type,
       m.sender_ref,
       m.sender_name,
       m.message,
       j.status AS job_status
     FROM claimed c
     JOIN public.runner_job_messages m ON m.id = c.message_id
     JOIN public.runner_jobs j ON j.id = m.job_id
     LIMIT 1`,
    [messageId],
  );

  const message = claimed.rows[0];
  if (!message) {
    // Already delivered, currently owned by another consumer, or no longer
    // present. Recovery will retry only expired processing leases.
    return;
  }

  try {
    const errand = await customerQuery<{
      customer_id: string;
      status: string;
    }>(
      `SELECT customer_id::text AS customer_id, status
       FROM public.errands
       WHERE id::text = $1
       LIMIT 1`,
      [message.customer_errand_ref],
    );

    const customer = errand.rows[0];
    if (
      !customer ||
      !isActiveStatus(customer.status) ||
      !["accepted", "in_progress"].includes(message.job_status)
    ) {
      await finishOutbox(messageId);
      return;
    }

    const accountType: ParticipantType =
      message.sender_type === "customer" ? "runner" : "customer";
    const accountId =
      message.sender_type === "customer" ? message.runner_id : customer.customer_id;

    if (!accountId) {
      throw new Error("The recipient account could not be resolved.");
    }

    const preview = `${message.sender_name?.trim() || (message.sender_type === "customer" ? "Customer" : "SaMi Runner")}: ${message.message}`.slice(0, 1000);

    if (accountType === "runner") {
      await customerQuery(
        `INSERT INTO public.runner_notifications (
           runner_id, kind, title, body, errand_id, runner_job_id, source_message_id
         )
         VALUES ($1::uuid, 'message', 'New message', $2, $3::uuid, $4::uuid, $5::uuid)
         ON CONFLICT (source_message_id) DO NOTHING`,
        [accountId, preview, message.customer_errand_ref, message.job_id, message.id],
      );
    } else {
      await customerQuery(
        `INSERT INTO public.notifications (
           user_id, kind, title, body, href, entity_type, entity_id, source_message_id
         )
         VALUES ($1::uuid, 'message', 'New message', $2, $3, 'errand', $4::uuid, $5::uuid)
         ON CONFLICT (source_message_id) DO NOTHING`,
        [
          accountId,
          preview,
          `/(app)/errand/${message.customer_errand_ref}/messages`,
          message.customer_errand_ref,
          message.id,
        ],
      );
    }

    const device = await customerQuery<{ id: string }>(
      `SELECT id
       FROM public.notification_push_devices
       WHERE account_type = $1
         AND account_id = $2::uuid
         AND is_active = true
       LIMIT 1`,
      [accountType, accountId],
    );

    if (device.rows.length > 0) {
      await sendExpoPushToAccount({
        accountType,
        accountId,
        title: message.sender_name?.trim() || (message.sender_type === "customer" ? "Customer" : "SaMi Runner"),
        body: message.message,
        data: {
          type: "errand_message",
          errandId: message.customer_errand_ref,
          jobId: message.job_id,
          messageId: message.id,
        },
        collapseId: `sami-message-${message.id}`,
        throwOnError: true,
      });
    }

    await finishOutbox(messageId);
  } catch (cause) {
    await retryOutbox(messageId, cause).catch((retryCause) => {
      console.error(
        "[SaMi Message Notifications] Outbox retry scheduling failed.",
        retryCause instanceof Error ? retryCause.message : "Unknown error",
      );
    });
    throw cause;
  }
}
