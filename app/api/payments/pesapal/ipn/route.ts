import { NextResponse } from "next/server";

import { databasePool, query } from "@/lib/db";
import {
  decryptPaymentProviderSecret,
} from "@/lib/payments/providers/secret-crypto";
import {
  getPesapalTransactionStatus,
  type PesapalCredentials,
  type PesapalTransactionStatus,
} from "@/lib/payments/providers/pesapal";
import {
  protectPesapalTerminalAttempt,
  verifyPesapalTransaction,
} from "@/lib/payments/providers/pesapal-verification.mjs";
import type { PaymentEnvironment } from "@/lib/payments/providers/contracts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_NOTIFICATION_BYTES = 8 * 1024;

type Notification = {
  orderTrackingId: string;
  orderMerchantReference: string;
  orderNotificationType: string;
};

type AttemptRow = {
  id: string;
  errand_id: string;
  customer_id: string;
  status: "initiating" | "pending" | "succeeded" | "failed" | "verification_pending";
  amount: string | number;
  currency: string;
  provider_environment: PaymentEnvironment;
  provider_config_version: string | number | null;
  provider_merchant_reference: string | null;
  provider_ipn_notification_id: string | null;
  provider_order_tracking_id: string | null;
  provider_status_code: number | null;
};

type ConfigRow = {
  environment: PaymentEnvironment;
  enabled: boolean;
  consumer_key_ciphertext: string | null;
  consumer_secret_ciphertext: string | null;
  config_version: string | number;
  ipn_id: string | null;
  ipn_url: string | null;
  ipn_registered_at: string | Date | null;
};

function clean(value: unknown, max = 200): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function acknowledgement(notification: Notification, status = 200, message = "Accepted") {
  return NextResponse.json({
    orderNotificationType: notification.orderNotificationType,
    orderTrackingId: notification.orderTrackingId,
    orderMerchantReference: notification.orderMerchantReference,
    status,
    message,
  }, {
    status: status === 200 ? 200 : 500,
    headers: { "Cache-Control": "no-store, private" },
  });
}

function parseGetNotification(request: Request): Notification {
  const url = new URL(request.url);
  return {
    orderTrackingId: clean(url.searchParams.get("OrderTrackingId")),
    orderMerchantReference: clean(url.searchParams.get("OrderMerchantReference"), 50),
    orderNotificationType: clean(url.searchParams.get("OrderNotificationType"), 40),
  };
}

async function readBoundedBody(request: Request, maxBytes: number): Promise<string | null> {
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) return null;
  if (!request.body) return null;

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return null;
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(combined);
  } catch {
    return null;
  }
}

async function parsePostNotification(request: Request): Promise<Notification | null> {
  const raw = await readBoundedBody(request, MAX_NOTIFICATION_BYTES);
  if (raw === null) return null;
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return null; }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const value = body as Record<string, unknown>;
  return {
    orderTrackingId: clean(value.OrderTrackingId),
    orderMerchantReference: clean(value.OrderMerchantReference, 50),
    orderNotificationType: clean(value.OrderNotificationType, 40),
  };
}

function credentialContext(environment: PaymentEnvironment, field: "consumer-key" | "consumer-secret") {
  return `pesapal:${environment}:${field}`;
}

function credentialsFromConfig(row: ConfigRow): PesapalCredentials {
  if (!row.consumer_key_ciphertext || !row.consumer_secret_ciphertext) {
    throw new Error("Pesapal credentials are not configured for the payment environment.");
  }
  if (!row.ipn_id || !row.ipn_url || !row.ipn_registered_at) {
    throw new Error("Pesapal IPN registration is not configured for the payment environment.");
  }
  return {
    environment: row.environment,
    consumerKey: decryptPaymentProviderSecret(
      row.consumer_key_ciphertext,
      credentialContext(row.environment, "consumer-key"),
    ),
    consumerSecret: decryptPaymentProviderSecret(
      row.consumer_secret_ciphertext,
      credentialContext(row.environment, "consumer-secret"),
    ),
    ipnId: row.ipn_id,
  };
}

function maskPaymentAccount(value: string | null): string | null {
  if (!value) return null;
  const compact = value.replace(/\s+/g, "");
  if (!compact) return null;
  if (compact.length <= 4) return "••••";
  return `${"•".repeat(Math.min(8, compact.length - 4))}${compact.slice(-4)}`;
}

function redactRawProviderPayload(raw: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...raw };
  if (typeof copy.payment_account === "string") {
    copy.payment_account = maskPaymentAccount(copy.payment_account);
  }
  return copy;
}

async function setInboxResult(input: {
  inboxId: string;
  verificationStatus: string;
  statusCode?: number | null;
  providerPayload?: Record<string, unknown> | null;
  error?: string | null;
}) {
  await query(
    `UPDATE public.pesapal_ipn_inbox
     SET verification_status=$2,
         provider_status_code=$3,
         provider_status_payload=$4::jsonb,
         last_error=$5,
         attempt_count=attempt_count+1,
         verified_at=CASE WHEN $2 IN ('verified_pending','verified_success','verified_failed','verified_reversed','needs_review') THEN now() ELSE verified_at END,
         updated_at=now()
     WHERE id=$1::uuid`,
    [
      input.inboxId,
      input.verificationStatus,
      input.statusCode ?? null,
      JSON.stringify(input.providerPayload ?? null),
      input.error ?? null,
    ],
  );
}

async function processNotification(notification: Notification, requestOrigin: string) {
  // Pesapal sends RECURRING for subscription events. SaMi's errand payments do
  // not use subscriptions; acknowledge rather than creating a false payment.
  if (notification.orderNotificationType !== "IPNCHANGE") {
    return acknowledgement(notification, 200, "Notification type is not used by SaMi errand payments; ignored.");
  }
  if (!notification.orderTrackingId || !notification.orderMerchantReference) {
    // Pesapal probes registered URLs in some contexts. A request with no IPN
    // fields is an availability probe, not a payment notification.
    if (!notification.orderTrackingId && !notification.orderMerchantReference) {
      return acknowledgement(notification, 200, "SaMi Pesapal IPN endpoint is available.");
    }
    return acknowledgement(notification, 500, "The IPN notification is incomplete; retry delivery.");
  }

  let attempt: AttemptRow | undefined;
  try {
    const attemptResult = await query<AttemptRow>(
      `SELECT id::text AS id, errand_id::text AS errand_id,
              customer_id::text AS customer_id, status, amount, currency,
              provider_environment, provider_config_version,
              provider_merchant_reference, provider_ipn_notification_id,
              provider_order_tracking_id, provider_status_code
       FROM public.payment_attempts
       WHERE provider='pesapal' AND provider_order_tracking_id=$1
       LIMIT 1`,
      [notification.orderTrackingId],
    );
    attempt = attemptResult.rows[0];
  } catch (cause) {
    console.error("[SaMi Pesapal IPN] Payment attempt lookup failed.", cause instanceof Error ? cause.message : "unknown");
    return acknowledgement(notification, 500, "SaMi could not load the payment attempt; retry delivery.");
  }

  if (!attempt) {
    // Do not call Pesapal for a tracking ID that SaMi never issued. This keeps
    // arbitrary public requests from becoming authenticated provider lookups.
    return acknowledgement(notification, 200, "Unknown payment tracking ID; ignored.");
  }

  let inboxId: string;
  try {
    const inserted = await query<{ id: string }>(
      `INSERT INTO public.pesapal_ipn_inbox
        (attempt_id, environment, order_tracking_id, merchant_reference,
         notification_type, notification_payload, verification_status)
       VALUES ($1::uuid,$2,$3,$4,$5,$6::jsonb,'received')
       RETURNING id::text AS id`,
      [
        attempt.id,
        attempt.provider_environment,
        notification.orderTrackingId,
        notification.orderMerchantReference,
        notification.orderNotificationType,
        JSON.stringify(notification),
      ],
    );
    inboxId = inserted.rows[0].id;
  } catch (cause) {
    console.error("[SaMi Pesapal IPN] Notification could not be persisted.", cause instanceof Error ? cause.message : "unknown");
    return acknowledgement(notification, 500, "SaMi could not persist the notification; retry delivery.");
  }

  if (
    !attempt.provider_merchant_reference ||
    attempt.provider_merchant_reference !== notification.orderMerchantReference
  ) {
    const reason = "The IPN merchant reference did not match the reference saved for this payment attempt.";
    try {
      await setInboxResult({ inboxId, verificationStatus: "needs_review", error: reason });
    } catch (cause) {
      console.error("[SaMi Pesapal IPN] Mismatched notification could not be recorded.", cause instanceof Error ? cause.message : "unknown");
      return acknowledgement(notification, 500, "SaMi could not record the notification mismatch; retry delivery.");
    }
    return acknowledgement(notification, 200, "Notification received but its merchant reference requires operations review.");
  }

  let config: ConfigRow | undefined;
  try {
    const configResult = await query<ConfigRow>(
      `SELECT environment, enabled, consumer_key_ciphertext,
              consumer_secret_ciphertext, config_version, ipn_id,
              ipn_url, ipn_registered_at
       FROM public.payment_provider_configs
       WHERE provider='pesapal' AND environment=$1
       LIMIT 1`,
      [attempt.provider_environment],
    );
    config = configResult.rows[0];
  } catch (cause) {
    await setInboxResult({ inboxId, verificationStatus: "retryable_error", error: "Payment provider configuration lookup failed." }).catch(() => undefined);
    console.error("[SaMi Pesapal IPN] Provider configuration lookup failed.", cause instanceof Error ? cause.message : "unknown");
    return acknowledgement(notification, 500, "SaMi could not load provider configuration; retry delivery.");
  }

  if (!config) {
    await setInboxResult({ inboxId, verificationStatus: "retryable_error", error: "Payment provider configuration is missing." }).catch(() => undefined);
    return acknowledgement(notification, 500, "Pesapal configuration is unavailable; retry delivery.");
  }

  const expectedConfigVersion = Number(attempt.provider_config_version);
  if (!Number.isSafeInteger(expectedConfigVersion) || expectedConfigVersion !== Number(config.config_version)) {
    const reason = "The Pesapal credential configuration changed after this payment attempt was created.";
    await setInboxResult({ inboxId, verificationStatus: "needs_review", error: reason }).catch(() => undefined);
    return acknowledgement(notification, 200, "Payment configuration mismatch requires operations review.");
  }
  if (
    !attempt.provider_ipn_notification_id ||
    attempt.provider_ipn_notification_id !== config.ipn_id
  ) {
    const reason = "The payment attempt IPN identifier does not match the registered environment IPN.";
    await setInboxResult({ inboxId, verificationStatus: "needs_review", error: reason }).catch(() => undefined);
    return acknowledgement(notification, 200, "Payment IPN configuration mismatch requires operations review.");
  }

  let credentials: PesapalCredentials;
  try {
    credentials = credentialsFromConfig(config);
  } catch (cause) {
    await setInboxResult({ inboxId, verificationStatus: "retryable_error", error: "The stored Pesapal credentials or IPN registration could not be loaded." }).catch(() => undefined);
    console.error("[SaMi Pesapal IPN] Provider credentials could not be decrypted.", cause instanceof Error ? cause.message : "unknown");
    return acknowledgement(notification, 500, "Pesapal credentials are temporarily unavailable; retry delivery.");
  }

  let providerStatus: PesapalTransactionStatus;
  try {
    providerStatus = await getPesapalTransactionStatus(credentials, notification.orderTrackingId);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "Pesapal status lookup failed.";
    await setInboxResult({ inboxId, verificationStatus: "retryable_error", error: message }).catch(() => undefined);
    console.error("[SaMi Pesapal IPN] Authoritative transaction status lookup failed.", message);
    return acknowledgement(notification, 500, "Pesapal status verification could not be completed; retry delivery.");
  }

  let verification = verifyPesapalTransaction({
    orderTrackingId: notification.orderTrackingId,
    merchantReference: attempt.provider_merchant_reference,
    amount: Number(attempt.amount),
    currency: String(attempt.currency || "KES").trim(),
  }, providerStatus);

  verification = protectPesapalTerminalAttempt(attempt.status, verification.outcome);

  let providerPayload = {
    statusCode: providerStatus.statusCode,
    statusDescription: providerStatus.statusDescription,
    errorCode: providerStatus.errorCode,
    errorMessage: providerStatus.errorMessage,
    apiStatus: providerStatus.apiStatus,
    merchantReference: providerStatus.merchantReference,
    orderTrackingId: providerStatus.orderTrackingId,
    amount: providerStatus.amount,
    currency: providerStatus.currency,
    confirmationCode: providerStatus.confirmationCode,
    paymentMethod: providerStatus.paymentMethod,
    paymentAccount: maskPaymentAccount(providerStatus.paymentAccount),
    raw: redactRawProviderPayload(providerStatus.raw),
    verificationReason: verification.reason,
  };

  const client = await databasePool().connect();
  let shouldWakeDispatch = false;
  try {
    await client.query("BEGIN");
    const locked = await client.query<AttemptRow>(
      `SELECT id::text AS id, errand_id::text AS errand_id,
              customer_id::text AS customer_id, status, amount, currency,
              provider_environment, provider_config_version,
              provider_merchant_reference, provider_ipn_notification_id,
              provider_order_tracking_id, provider_status_code
       FROM public.payment_attempts
       WHERE id=$1::uuid AND provider='pesapal'
       FOR UPDATE`,
      [attempt.id],
    );
    if (!locked.rowCount) {
      await client.query(
        `UPDATE public.pesapal_ipn_inbox SET verification_status='needs_review',
           last_error='The linked payment attempt disappeared before verification could be recorded.',
           attempt_count=attempt_count+1, updated_at=now() WHERE id=$1::uuid`,
        [inboxId],
      );
      await client.query("COMMIT");
      return acknowledgement(notification, 200, "The payment attempt requires operations review.");
    }

    const current = locked.rows[0];
    const finalConfig = await client.query<{ config_version: string | number; ipn_id: string | null }>(
      `SELECT config_version, ipn_id
       FROM public.payment_provider_configs
       WHERE provider='pesapal' AND environment=$1
       FOR SHARE`,
      [current.provider_environment],
    );
    const latestConfig = finalConfig.rows[0];
    if (
      !latestConfig ||
      Number(latestConfig.config_version) !== Number(current.provider_config_version) ||
      latestConfig.ipn_id !== current.provider_ipn_notification_id ||
      current.provider_order_tracking_id !== notification.orderTrackingId
    ) {
      await client.query(
        `UPDATE public.pesapal_ipn_inbox
         SET verification_status='needs_review',
             last_error='Provider configuration or payment correlation changed during status verification.',
             attempt_count=attempt_count+1, updated_at=now()
         WHERE id=$1::uuid`,
        [inboxId],
      );
      await client.query("COMMIT");
      return acknowledgement(notification, 200, "The payment correlation changed during verification and requires operations review.");
    }

    const verifiedStatus = verifyPesapalTransaction({
      orderTrackingId: current.provider_order_tracking_id || notification.orderTrackingId,
      merchantReference: current.provider_merchant_reference || "",
      amount: Number(current.amount),
      currency: String(current.currency || "KES").trim(),
    }, providerStatus);
    const lockedVerification = current.provider_status_code === 3 && verifiedStatus.outcome === "verified_success"
      ? { outcome: "needs_review" as const, reason: "Pesapal previously reported that this transaction was reversed; the contradictory completed status requires finance reconciliation." }
      : verifiedStatus;
    const terminalProtection = protectPesapalTerminalAttempt(current.status, lockedVerification.outcome);
    const effectiveOutcome = terminalProtection.outcome;
    const effectiveReason = terminalProtection.outcome === "needs_review"
      ? terminalProtection.reason
      : lockedVerification.reason;
    providerPayload = { ...providerPayload, verificationReason: effectiveReason };

    const attemptStatus = current.status === "succeeded" || current.status === "failed"
      ? current.status
      : current.status === "verification_pending" && effectiveOutcome === "verified_pending"
        ? "verification_pending"
        : effectiveOutcome === "verified_success"
          ? "succeeded"
          : effectiveOutcome === "verified_failed"
            ? "failed"
            : effectiveOutcome === "needs_review" || effectiveOutcome === "verified_reversed"
              ? "verification_pending"
              : "pending";

    await client.query(
      `UPDATE public.payment_attempts
       SET status=$2,
           provider_status_code=$3,
           provider_confirmation_code=COALESCE(NULLIF($4,''),provider_confirmation_code),
           provider_receipt=COALESCE(NULLIF($4,''),provider_receipt),
           provider_payment_method=COALESCE(NULLIF($5,''),provider_payment_method),
           provider_payment_account=COALESCE(NULLIF($6,''),provider_payment_account),
           provider_result_description=$7,
           status_check_count=status_check_count+1,
           last_status_checked_at=now(),
           status_check_payload=$8::jsonb,
           updated_at=now()
       WHERE id=$1::uuid`,
      [
        attempt.id,
        attemptStatus,
        providerStatus.statusCode,
        providerStatus.confirmationCode || "",
        providerStatus.paymentMethod || "",
        maskPaymentAccount(providerStatus.paymentAccount) || "",
        effectiveReason.slice(0, 500),
        JSON.stringify(providerPayload),
      ],
    );

    if (effectiveOutcome === "verified_success" && attemptStatus === "succeeded") {
      const errandResult = await client.query<{
        status: string;
        provider_id: string | null;
        service_payment_method: string;
        payment_status: string;
        payment_method: string | null;
        payment_reference: string | null;
        app_payment_reference: string | null;
        service_fee_amount: string | number;
        public_code: string;
      }>(
        `SELECT status, provider_id::text AS provider_id,
                service_payment_method, payment_status, payment_method,
                payment_reference, app_payment_reference,
                service_fee_amount, public_code
         FROM public.errands WHERE id=$1::uuid FOR UPDATE`,
        [attempt.errand_id],
      );
      const paidErrand = errandResult.rows[0];
      const confirmation = providerStatus.confirmationCode || notification.orderTrackingId;
      const alreadySettledByThisAttempt = current.status === "succeeded" &&
        paidErrand?.payment_status === "paid" &&
        paidErrand.payment_method === "Pesapal" &&
        (paidErrand.payment_reference === confirmation ||
         paidErrand.app_payment_reference === notification.orderTrackingId);
      if (alreadySettledByThisAttempt) {
        await client.query(
          `UPDATE public.pesapal_ipn_inbox
           SET verification_status='verified_success', provider_status_code=$2,
               provider_status_payload=$3::jsonb, last_error=NULL,
               attempt_count=attempt_count+1, verified_at=now(), updated_at=now()
           WHERE id=$1::uuid`,
          [inboxId, providerStatus.statusCode, JSON.stringify(providerPayload)],
        );
        await client.query("COMMIT");
        return acknowledgement(notification, 200, "Pesapal payment was already verified and settled.");
      }
      const amountMatches = Boolean(paidErrand) &&
        Math.abs(Number(current.amount) - Number(paidErrand.service_fee_amount)) <= 0.01;
      const canRelease = Boolean(paidErrand) &&
        paidErrand.status === "requested" &&
        paidErrand.provider_id === null &&
        paidErrand.service_payment_method === "in_app" &&
        paidErrand.payment_status !== "paid" && amountMatches;
      await client.query(
        `INSERT INTO public.payment_records
          (errand_id, recorded_by, record_type, amount, currency, method,
           reference, status, notes, idempotency_key)
         VALUES ($1::uuid,$2::uuid,'service_payment',$3,'KES','Pesapal',
                 $4,'recorded',$5,$6)
         ON CONFLICT (errand_id,idempotency_key) DO NOTHING`,
        [
          attempt.errand_id,
          attempt.customer_id,
          Number(current.amount),
          confirmation,
          canRelease
            ? "Confirmed by Pesapal after authoritative server-side transaction verification."
            : "Confirmed by Pesapal but the errand was not eligible for automatic Runner release; operations review required.",
          `pesapal-${notification.orderTrackingId}`,
        ],
      );

      if (canRelease) {
        await client.query(
          `UPDATE public.errands
           SET payment_status='paid', payment_method='Pesapal',
               payment_reference=$2, app_payment_reference=$3,
               app_payment_checkout_status='succeeded',
               paid_at=COALESCE(paid_at,now()),
               version=version+1, updated_at=now()
           WHERE id=$1::uuid AND service_payment_method='in_app'`,
          [attempt.errand_id, confirmation, notification.orderTrackingId],
        );
        await client.query(
          `INSERT INTO public.customer_runner_dispatch_outbox
            (errand_id,event_type,payload)
           VALUES ($1::uuid,'dispatch_requested',$2::jsonb)
           ON CONFLICT (errand_id) DO NOTHING`,
          [attempt.errand_id, JSON.stringify({
            customerErrandRef: attempt.errand_id,
            publicCode: paidErrand!.public_code,
            eventType: "dispatch_requested",
            paymentConfirmed: true,
            paymentProvider: "pesapal",
          })],
        );
        shouldWakeDispatch = true;
        await client.query(
          `INSERT INTO public.errand_events
            (errand_id,actor_id,event_type,from_status,to_status,note,metadata)
           VALUES ($1::uuid,$2::uuid,'service_payment_succeeded',$3,$3,
             'Pesapal confirmed the upfront SaMi service fee. The errand has been released to Runner dispatch.',$4::jsonb)`,
          [attempt.errand_id, attempt.customer_id, paidErrand!.status, JSON.stringify({
            provider: "pesapal", paymentAttemptId: attempt.id,
            orderTrackingId: notification.orderTrackingId,
            merchantReference: notification.orderMerchantReference,
            confirmationCode: confirmation, amount: Number(current.amount),
          })],
        );
        await client.query(
          `INSERT INTO public.notifications(user_id,kind,title,body,href,entity_type,entity_id)
           VALUES ($1::uuid,'payment','Online payment confirmed',$2,'/','errand',$3::uuid)`,
          [attempt.customer_id, paidErrand!.public_code + " · Pesapal confirmed your service-fee payment.", attempt.errand_id],
        );
      } else {
        await client.query(
          `UPDATE public.errands
           SET app_payment_checkout_status='verification_pending',
               version=version+1, updated_at=now()
           WHERE id=$1::uuid AND payment_status<>'paid'`,
          [attempt.errand_id],
        );
        await client.query(
          `INSERT INTO public.errand_events
            (errand_id,actor_id,event_type,from_status,to_status,note,metadata)
           SELECT $1::uuid,$2::uuid,'pesapal_payment_review_required',e.status,e.status,
             'Pesapal confirmed a payment, but the errand was not eligible for automatic Runner release. Operations must reconcile the payment.',$3::jsonb
           FROM public.errands e WHERE e.id=$1::uuid`,
          [attempt.errand_id, attempt.customer_id, JSON.stringify({
            provider: "pesapal", paymentAttemptId: attempt.id,
            orderTrackingId: notification.orderTrackingId,
            confirmationCode: confirmation,
            reason: !paidErrand ? "errand_missing" : !amountMatches ? "amount_mismatch" : "errand_not_dispatchable",
          })],
        );
        await client.query(
          `INSERT INTO public.notifications(user_id,kind,title,body,href,entity_type,entity_id)
           SELECT u.id,'payment_review','Pesapal payment needs review',$2,'/admin/payments','errand',$3::uuid
           FROM public.users u WHERE u.role='admin' AND u.is_active=true`,
          [attempt.customer_id, (paidErrand?.public_code || "SaMi errand") + " · Pesapal confirmed funds but automatic dispatch was blocked. Review the payment before taking another payment.", attempt.errand_id],
        );
      }
    } else if (effectiveOutcome === "verified_failed" && attemptStatus === "failed") {
      await client.query(
        `UPDATE public.errands
         SET payment_status='unpaid', app_payment_checkout_status='failed',
             version=version+1, updated_at=now()
         WHERE id=$1::uuid AND payment_status<>'paid'`,
        [attempt.errand_id],
      );
      await client.query(
        `INSERT INTO public.errand_events
          (errand_id,actor_id,event_type,from_status,to_status,note,metadata)
         SELECT $1::uuid,$2::uuid,'service_payment_failed',e.status,e.status,$3,$4::jsonb
         FROM public.errands e WHERE e.id=$1::uuid`,
        [attempt.errand_id, attempt.customer_id, "Pesapal confirmed that the hosted payment failed.", JSON.stringify({ provider: "pesapal", paymentAttemptId: attempt.id, orderTrackingId: notification.orderTrackingId, statusCode: providerStatus.statusCode })],
      );
    } else if (effectiveOutcome === "needs_review" || effectiveOutcome === "verified_reversed") {
      await client.query(
        `UPDATE public.errands
         SET app_payment_checkout_status='verification_pending',
             version=version+1, updated_at=now()
         WHERE id=$1::uuid AND payment_status<>'paid'`,
        [attempt.errand_id],
      );
      await client.query(
        `INSERT INTO public.notifications(user_id,kind,title,body,href,entity_type,entity_id)
         SELECT admin.id,'payment_review','Pesapal payment needs operations review',$2,
                '/admin/payments','errand',$3::uuid
         FROM public.users admin
         WHERE admin.role='admin' AND admin.is_active=true
           AND NOT EXISTS (
             SELECT 1 FROM public.notifications n
             WHERE n.user_id=admin.id AND n.kind='payment_review'
               AND n.entity_type='errand' AND n.entity_id=$3::uuid
               AND n.body LIKE '%' || $4 || '%'
           )`,
        [attempt.customer_id, `Errand ${attempt.errand_id} · ${effectiveReason}`, attempt.errand_id, notification.orderTrackingId],
      );
    }

    await client.query(
      `UPDATE public.pesapal_ipn_inbox
       SET verification_status=$2, provider_status_code=$3,
           provider_status_payload=$4::jsonb, last_error=$5,
           attempt_count=attempt_count+1, verified_at=now(), updated_at=now()
       WHERE id=$1::uuid`,
      [inboxId, effectiveOutcome, providerStatus.statusCode, JSON.stringify(providerPayload), effectiveOutcome === "needs_review" ? effectiveReason : null],
    );
    await client.query("COMMIT");

    if (shouldWakeDispatch) {
      const secret = process.env.CRON_SECRET?.trim();
      const baseUrl = process.env.APP_URL?.trim() || requestOrigin;
      if (secret) {
        void fetch(new URL("/api/internal/runner-dispatch", baseUrl), {
          method: "POST",
          headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
          body: JSON.stringify({ errandId: attempt.errand_id }),
          cache: "no-store",
          signal: AbortSignal.timeout(8000),
        }).catch((cause) => console.error("[SaMi Pesapal] Dispatch wake failed; outbox recovery remains active.", cause instanceof Error ? cause.message : "unknown"));
      }
    }
    return acknowledgement(notification, 200, `Pesapal status verified: ${effectiveOutcome}.`);
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("[SaMi Pesapal IPN] Verified status could not be persisted.", cause instanceof Error ? cause.message : "unknown");
    return acknowledgement(notification, 500, "SaMi could not persist the verified payment status; retry delivery.");
  } finally {
    client.release();
  }
}

export async function GET(request: Request) {
  return processNotification(parseGetNotification(request), new URL(request.url).origin);
}

export async function POST(request: Request) {
  const notification = await parsePostNotification(request);
  if (!notification) {
    return NextResponse.json({ status: 500, message: "Invalid or oversized Pesapal IPN body." }, {
      status: 500,
      headers: { "Cache-Control": "no-store, private" },
    });
  }
  return processNotification(notification, new URL(request.url).origin);
}
