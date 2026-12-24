import "server-only";

import { query as customerQuery } from "@/lib/db";
import { query as runnerQuery } from "@/apps/runner/server/db";
import { sendExpoPushToAccount } from "@/lib/notifications/expo-push";
import { sendApnsVoipCallToAccount } from "@/lib/notifications/apns-voip";

type ParticipantType = "customer" | "runner";
type Platform = "android" | "ios";

type CallRow = {
  id: string;
  job_id: string;
  customer_errand_ref: string;
  caller_type: ParticipantType;
  caller_ref: string;
  callee_type: ParticipantType;
  callee_ref: string;
  status: string;
  job_status: string;
};

type DeliveryRow = {
  platform: Platform;
  status: "pending" | "delivered" | "unavailable" | "failed" | "cancelled";
};

function isActiveErrandStatus(status: string): boolean {
  return ["assigned", "accepted", "in_progress", "completion_submitted"].includes(status);
}

async function updateDelivery(
  callId: string,
  platform: Platform,
  status: DeliveryRow["status"],
  errorMessage: string | null = null,
): Promise<void> {
  await runnerQuery(
    `UPDATE public.runner_job_voice_call_deliveries
     SET status = $3,
         attempt_count = attempt_count + CASE WHEN $3 IN ('delivered', 'failed') THEN 1 ELSE 0 END,
         last_attempt_at = CASE WHEN $3 IN ('delivered', 'failed') THEN now() ELSE last_attempt_at END,
         delivered_at = CASE WHEN $3 = 'delivered' THEN now() ELSE delivered_at END,
         last_error = $4,
         updated_at = now()
     WHERE call_id = $1::uuid
       AND platform = $2`,
    [callId, platform, status, errorMessage?.slice(0, 1000) ?? null],
  );
}

async function accountHasDevice(
  accountType: ParticipantType,
  accountId: string,
  platform: Platform,
): Promise<boolean> {
  if (platform === "android") {
    const result = await customerQuery<{ id: string }>(
      `SELECT id
       FROM public.notification_push_devices
       WHERE account_type = $1
         AND account_id = $2::uuid
         AND device_platform = 'android'
         AND is_active = true
       LIMIT 1`,
      [accountType, accountId],
    );
    return result.rows.length > 0;
  }

  const result = await customerQuery<{ id: string }>(
    `SELECT id
     FROM public.voip_push_devices
     WHERE account_type = $1
       AND account_id = $2::uuid
       AND is_active = true
     LIMIT 1`,
    [accountType, accountId],
  );
  return result.rows.length > 0;
}

/**
 * At-least-once queue consumer. Each platform is tracked independently so
 * a successful Android delivery is not resent just because APNs is retrying.
 * Stable call IDs make local Android notifications idempotent on the device.
 */
export async function deliverVoiceCallInvitation(
  callId: string,
  callerName: string,
): Promise<void> {
  const callResult = await runnerQuery<CallRow>(
    `SELECT
       c.id,
       c.job_id,
       c.customer_errand_ref,
       c.caller_type,
       c.caller_ref,
       c.callee_type,
       c.callee_ref,
       c.status,
       j.status AS job_status
     FROM public.runner_job_voice_calls AS c
     JOIN public.runner_jobs AS j ON j.id = c.job_id
     WHERE c.id = $1::uuid
     LIMIT 1`,
    [callId],
  );

  const call = callResult.rows[0];
  if (!call) {
    // A queue message can race a rolled-back or deleted call. Retrying will
    // not repair a missing call row, so this is a terminal no-op.
    console.warn("[SaMi Voice Call] Invitation queue found no call row.", { callId });
    return;
  }

  const customerErrand = await customerQuery<{ status: string }>(
    `SELECT status
     FROM public.errands
     WHERE id::text = $1
     LIMIT 1`,
    [call.customer_errand_ref],
  );
  const errandStatus = customerErrand.rows[0]?.status ?? "";

  if (
    call.status !== "ringing" ||
    !isActiveErrandStatus(call.job_status) ||
    !isActiveErrandStatus(errandStatus)
  ) {
    await runnerQuery(
      `UPDATE public.runner_job_voice_call_deliveries
       SET status = 'cancelled',
           last_error = 'The errand or call is no longer active.',
           updated_at = now()
       WHERE call_id = $1::uuid
         AND status IN ('pending', 'failed')`,
      [callId],
    );
    return;
  }

  const deliveryResult = await runnerQuery<DeliveryRow>(
    `SELECT platform, status
     FROM public.runner_job_voice_call_deliveries
     WHERE call_id = $1::uuid
     ORDER BY platform`,
    [callId],
  );

  const failures: string[] = [];

  for (const delivery of deliveryResult.rows) {
    if (["delivered", "unavailable", "cancelled"].includes(delivery.status)) {
      continue;
    }

    const platform = delivery.platform;
    const accountType = call.callee_type;
    const accountId = call.callee_ref;
    const normalizedCallerName = callerName.trim().slice(0, 100) || "SaMi contact";

    try {
      const hasDevice = await accountHasDevice(accountType, accountId, platform);
      if (!hasDevice) {
        await updateDelivery(
          callId,
          platform,
          "unavailable",
          `No active ${platform === "ios" ? "PushKit" : "Expo"} device is registered for the recipient.`,
        );
        continue;
      }

      if (platform === "android") {
        await sendExpoPushToAccount({
          accountType,
          accountId,
          platform: "android",
          title: normalizedCallerName,
          body: "Incoming voice call",
          ttlSeconds: 45,
          channelId: "incoming-calls-v2",
          categoryId: "incoming_voice_call",
          androidDataOnly: true,
          throwOnError: true,
          data: {
            type: "incoming_voice_call",
            callerName: normalizedCallerName,
            errandId: call.customer_errand_ref,
            jobId: call.job_id,
            callId: call.id,
          },
        });
      } else {
        await sendApnsVoipCallToAccount({
          accountType,
          accountId,
          throwOnError: true,
          payload: {
            type: "incoming_voice_call",
            callId: call.id,
            errandId: call.customer_errand_ref,
            jobId: call.job_id,
            callerName: normalizedCallerName,
            callerType: call.caller_type,
            calleeType: call.callee_type,
          },
        });
      }

      await updateDelivery(callId, platform, "delivered");
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Unknown push delivery failure";
      await updateDelivery(callId, platform, "failed", message);
      failures.push(`${platform}: ${message}`);
    }
  }

  if (failures.length > 0) {
    throw new Error(
      `Incoming call invitation delivery failed: ${failures.join("; ")}`,
    );
  }
}
