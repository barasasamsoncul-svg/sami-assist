import "server-only";

import { query as customerQuery } from "@/lib/db";
import { query as runnerQuery } from "@/apps/runner/server/db";
import { sendExpoPushToAccount } from "@/lib/notifications/expo-push";
import { sendApnsVoipCallToAccount } from "@/lib/notifications/apns-voip";
import { createVoiceCallWatchUrl } from "@/lib/notifications/voice-call-watch-token";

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
  status: "pending" | "processing" | "delivered" | "unavailable" | "failed" | "cancelled";
  attempt_count: number;
  caller_name: string;
};

function isActiveErrandStatus(status: string): boolean {
  return ["assigned", "accepted", "in_progress"].includes(status);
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
         available_at = CASE
           WHEN $3 = 'failed'
             THEN now() + (
               LEAST(300, 5 * power(2, LEAST(GREATEST(attempt_count - 1, 0), 6)))::double precision
               * interval '1 second'
             )
           ELSE available_at
         END,
         locked_until = NULL,
         delivered_at = CASE
           WHEN $3 = 'delivered' THEN COALESCE(delivered_at, now())
           ELSE delivered_at
         END,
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
 * Durable at-least-once invitation delivery. A database lease is claimed
 * independently for Android and iOS, so a concurrent worker cannot send
 * the same platform invitation while another worker owns its lease.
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
    // A missing call is not a successful delivery. Retry so a transient
    // cross-database visibility issue cannot silently lose the invitation.
    throw new Error("The committed voice call is not visible to the invitation worker yet.");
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
           locked_until = NULL,
           last_error = 'The errand or call is no longer active.',
           updated_at = now()
       WHERE call_id = $1::uuid
         AND status IN ('pending', 'processing', 'failed')`,
      [callId],
    );
    return;
  }

  const deliveryResult = await runnerQuery<DeliveryRow>(
    `SELECT platform, status, attempt_count, caller_name
     FROM public.runner_job_voice_call_deliveries
     WHERE call_id = $1::uuid
     ORDER BY platform`,
    [callId],
  );
  if (deliveryResult.rows.length === 0) {
    throw new Error("No durable platform delivery rows exist for the incoming call.");
  }

  const failures: string[] = [];

  for (const delivery of deliveryResult.rows) {
    if (["delivered", "unavailable", "cancelled"].includes(delivery.status)) {
      continue;
    }

    const platform = delivery.platform;
    const claim = await runnerQuery<{ attempt_count: number; caller_name: string }>(
      `UPDATE public.runner_job_voice_call_deliveries
       SET status = 'processing',
           attempt_count = attempt_count + 1,
           last_attempt_at = now(),
           locked_until = now() + interval '2 minutes',
           last_error = NULL,
           updated_at = now()
       WHERE call_id = $1::uuid
         AND platform = $2
         AND available_at <= now()
         AND (
           status IN ('pending', 'failed')
           OR (
             status = 'processing'
             AND (locked_until IS NULL OR locked_until <= now())
           )
         )
       RETURNING attempt_count, caller_name`,
      [callId, platform],
    );
    const claimed = claim.rows[0];
    if (!claimed) continue;

    const accountType = call.callee_type;
    const accountId = call.callee_ref;
    const normalizedCallerName =
      (claimed.caller_name || delivery.caller_name || callerName).trim().slice(0, 100) ||
      callerName.trim().slice(0, 100) ||
      "SaMi contact";

    try {
      const hasDevice = await accountHasDevice(accountType, accountId, platform);
      if (!hasDevice) {
        const message = `No active ${platform === "ios" ? "PushKit" : "Expo"} device is registered for the recipient yet.`;
        await updateDelivery(callId, platform, "failed", message);
        failures.push(`${platform}: ${message}`);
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
          verifyProviderReceipt: true,
          collapseId: `sami-incoming-call-${call.id}`,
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
            watchUrl: createVoiceCallWatchUrl(call.id),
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
    throw new Error(`Incoming call invitation delivery failed: ${failures.join("; ")}`);
  }
}
