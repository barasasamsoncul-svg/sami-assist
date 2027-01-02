import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";

import { getCurrentUser } from "@/lib/auth";
import { databasePool, query } from "@/lib/db";
import { loadEnabledPesapalConfig } from "@/lib/payments/providers/pesapal-runtime-config";
import { submitPesapalOrder } from "@/lib/payments/providers/pesapal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fail = (message: string, status = 400) => NextResponse.json({ ok: false, error: message }, {
  status,
  headers: { "Cache-Control": "no-store, private" },
});
const clean = (value: unknown, max = 200) => typeof value === "string" ? value.trim().slice(0, max) : "";
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function publicOrigin(request: Request): string {
  const configured = process.env.APP_URL?.trim();
  const parsed = new URL(configured || request.url);
  if (parsed.protocol !== "https:") throw new Error("APP_URL must be a public HTTPS origin for Pesapal checkout.");
  const host = parsed.hostname.toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
      host.endsWith(".internal") || host.endsWith(".test") || host.endsWith(".invalid")) {
    throw new Error("APP_URL must point to SaMi's public HTTPS domain.");
  }
  return parsed.origin;
}

function billingName(value: string): { firstName: string; lastName: string } {
  const parts = value.trim().split(/\s+/).filter(Boolean);
  return { firstName: parts[0] || "SaMi", lastName: parts.slice(1).join(" ") || "Customer" };
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return fail("Cross-origin checkout is not permitted.", 403);
  const user = await getCurrentUser(request).catch(() => null);
  if (!user || user.role !== "customer") return fail("Sign in with a customer account to pay for an errand.", 401);

  const body: unknown = await request.json().catch(() => null);
  const errandId = body && typeof body === "object" && !Array.isArray(body)
    ? clean((body as Record<string, unknown>).errandId, 80)
    : "";
  if (!uuidPattern.test(errandId)) return fail("Choose a valid errand before starting checkout.");

  let providerConfig;
  try {
    providerConfig = await loadEnabledPesapalConfig();
  } catch (cause) {
    console.error("[SaMi Pesapal checkout] Configuration could not be loaded.", cause instanceof Error ? cause.message : "unknown");
    return fail("Online payments are temporarily unavailable. Choose Cash or contact SaMi support.", 503);
  }
  if (!providerConfig) return fail("Online payment is not currently available. Choose Cash or contact SaMi support.", 503);

  let originUrl: string;
  try { originUrl = publicOrigin(request); }
  catch (cause) { return fail(cause instanceof Error ? cause.message : "SaMi's public URL is not configured.", 503); }

  const client = await databasePool().connect();
  const attemptId = randomUUID();
  const merchantReference = `SAMI-${attemptId.replaceAll("-", "").slice(0, 32).toUpperCase()}`;
  let errand: {
    id: string; public_code: string; status: string; provider_id: string | null;
    service_payment_method: string; payment_status: string; service_fee_amount: string | number;
    customer_name: string; customer_email: string | null; customer_phone: string | null;
  } | undefined;
  let amount = 0;

  try {
    await client.query("BEGIN");
    const selected = await client.query(
      `SELECT e.id::text AS id, e.public_code, e.status,
              e.provider_id::text AS provider_id, e.service_payment_method,
              e.payment_status, e.service_fee_amount,
              u.full_name AS customer_name, u.email AS customer_email, u.phone AS customer_phone
       FROM public.errands e
       JOIN public.users u ON u.id=e.customer_id
       WHERE e.id=$1::uuid AND e.customer_id=$2::uuid
       FOR UPDATE OF e`,
      [errandId, user.id],
    );
    errand = selected.rows[0];
    if (!errand) { await client.query("ROLLBACK"); return fail("Errand not found or access is not permitted.", 404); }
    if (errand.service_payment_method !== "in_app") { await client.query("ROLLBACK"); return fail("This errand is configured for Cash. Online checkout is unavailable.", 409); }
    if (errand.payment_status === "paid") { await client.query("ROLLBACK"); return fail("The SaMi service fee is already paid.", 409); }
    if (errand.status !== "requested" || errand.provider_id !== null) {
      await client.query("ROLLBACK");
      return fail("The upfront online service fee must be confirmed before Runner dispatch. A new checkout cannot start after assignment.", 409);
    }

    const prior = await client.query(
      `SELECT id::text AS id, provider, status
       FROM public.payment_attempts
       WHERE errand_id=$1::uuid
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [errandId],
    );
    const previous = prior.rows[0];
    if (previous && ["initiating", "pending", "verification_pending"].includes(previous.status)) {
      await client.query("ROLLBACK");
      return fail("A payment request is already in progress. Check its status before starting another payment.", 409);
    }
    if (previous?.status === "succeeded") {
      await client.query("ROLLBACK");
      return fail("A previous payment was confirmed and needs reconciliation. Do not pay again; contact SaMi support.", 409);
    }

    amount = Math.round(Number(errand.service_fee_amount) * 100) / 100;
    if (!Number.isFinite(amount) || amount <= 0) { await client.query("ROLLBACK"); return fail("The saved service fee is invalid. Contact SaMi support.", 409); }

    await client.query(
      `INSERT INTO public.payment_attempts
        (id, errand_id, customer_id, provider, status, amount, phone_number,
         idempotency_key, currency, provider_environment, provider_config_version,
         provider_merchant_reference, provider_ipn_notification_id)
       VALUES ($1::uuid,$2::uuid,$3::uuid,'pesapal','initiating',$4,NULL,$5,'KES',$6,$7,$8,$9)`,
      [attemptId, errandId, user.id, amount, randomUUID(), providerConfig.environment,
       providerConfig.configVersion, merchantReference, providerConfig.ipnId],
    );
    await client.query(
      `UPDATE public.errands
       SET payment_status='pending', app_payment_checkout_status='initiated',
           version=version+1, updated_at=now()
       WHERE id=$1::uuid AND service_payment_method='in_app' AND payment_status<>'paid'`,
      [errandId],
    );
    await client.query(
      `INSERT INTO public.errand_events
        (errand_id,actor_id,event_type,from_status,to_status,note,metadata)
       VALUES ($1::uuid,$2::uuid,'service_payment_initiated',$3,$3,
         'Customer initiated hosted Pesapal checkout for the SaMi service fee.',$4::jsonb)`,
      [errandId, user.id, errand.status, JSON.stringify({ paymentAttemptId: attemptId, provider: "pesapal", environment: providerConfig.environment, amount, merchantReference })],
    );
    await client.query("COMMIT");
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("[SaMi Pesapal checkout] Attempt could not be prepared.", cause instanceof Error ? cause.message : "unknown");
    return fail("SaMi could not prepare the online payment. Please retry from the errand screen.", 503);
  } finally {
    client.release();
  }

  const name = billingName(errand!.customer_name || "SaMi Customer");
  const phone = (errand!.customer_phone || "").replace(/\D/g, "");
  const email = (errand!.customer_email || "").trim();
  if (!email && !phone) {
    await query(
      `UPDATE public.payment_attempts SET status='failed', provider_result_description=$2, updated_at=now()
       WHERE id=$1::uuid AND status='initiating'`,
      [attemptId, "Customer email and phone are both missing from the account."],
    ).catch(() => undefined);
    await query("UPDATE public.errands SET payment_status='unpaid',app_payment_checkout_status='failed',version=version+1,updated_at=now() WHERE id=$1::uuid AND payment_status='pending'", [errandId]).catch(() => undefined);
    return fail("Add an email address or mobile number to your SaMi account before using online payment.", 409);
  }

  try {
    const callbackUrl = new URL(`/api/payments/pesapal/return?errandId=${encodeURIComponent(errandId)}`, originUrl).toString();
    const order = await submitPesapalOrder(providerConfig.credentials, {
      merchantReference,
      currency: "KES",
      amount,
      description: `SaMi service fee ${errand!.public_code}`.slice(0, 100),
      callbackUrl,
      cancellationUrl: callbackUrl,
      notificationId: providerConfig.ipnId,
      billingAddress: {
        country_code: "KE",
        first_name: name.firstName,
        last_name: name.lastName,
        ...(email ? { email_address: email } : {}),
        ...(phone ? { phone_number: phone } : {}),
      },
    });

    await query(
      `UPDATE public.payment_attempts
       SET status='pending', provider_order_tracking_id=$2,
           provider_merchant_reference=$3,
           provider_result_description='Hosted checkout created. Waiting for Pesapal confirmation.',
           provider_response=$4::jsonb, updated_at=now()
       WHERE id=$1::uuid AND provider='pesapal' AND status='initiating'`,
      [attemptId, order.orderTrackingId, order.merchantReference,
       JSON.stringify({ orderTrackingId: order.orderTrackingId, merchantReference: order.merchantReference })],
    );
    return NextResponse.json({
      ok: true,
      status: "pending",
      attemptId,
      redirectUrl: order.redirectUrl,
      amount,
      currency: "KES",
      message: "Pesapal checkout is ready. Complete payment in the secure Pesapal window. Runner dispatch starts only after SaMi verifies payment.",
    }, { headers: { "Cache-Control": "no-store, private" } });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "Pesapal checkout could not be started.";
    // Once a provider request may have reached Pesapal, never allow an automatic
    // retry to create a second charge. An unresolved attempt is held for review.
    await query(
      `UPDATE public.payment_attempts
       SET status='verification_pending', provider_result_description=$2,
           updated_at=now()
       WHERE id=$1::uuid AND status IN ('initiating','pending')`,
      [attemptId, `Checkout response was ambiguous: ${message}`.slice(0, 500)],
    ).catch(() => undefined);
    await query(
      `UPDATE public.errands
       SET app_payment_checkout_status='verification_pending', version=version+1, updated_at=now()
       WHERE id=$1::uuid AND payment_status<>'paid'`,
      [errandId],
    ).catch(() => undefined);
    console.error("[SaMi Pesapal checkout] Provider submission was not confirmed.", message);
    return fail("Pesapal checkout could not be confirmed. Do not pay again yet; refresh the errand and contact SaMi support if it remains unresolved.", 502);
  }
}
