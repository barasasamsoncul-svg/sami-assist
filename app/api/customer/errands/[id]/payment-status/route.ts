import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { reconcileStkPaymentAttempt } from "@/lib/payments/mpesa/reconcile-stk-attempt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type RouteContext = { params: Promise<{ id: string }> | { id: string } };

const validId = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export async function GET(request: Request, context: RouteContext) {
  const user = await getCurrentUser(request).catch(() => null);
  if (!user || user.role !== "customer") return NextResponse.json({ error: "Customer authentication is required." }, { status: 401 });
  const { id } = await context.params;
  if (!validId(id)) return NextResponse.json({ error: "Invalid errand identifier." }, { status: 400 });

  const result = await query(
    `SELECT e.id::text AS id, e.status, e.service_payment_method,
            e.payment_status, e.app_payment_checkout_status,
            EXISTS (
              SELECT 1 FROM public.customer_runner_dispatch_outbox d
              WHERE d.errand_id=e.id AND d.status IN ('pending','processing','delivered')
            ) AS dispatch_queued,
            latest.id AS latest_attempt_id,
            latest.provider AS latest_attempt_provider,
            latest.status AS latest_attempt_status,
            latest.provider_order_tracking_id,
            latest.provider_merchant_reference,
            latest.checkout_request_id,
            latest.provider_result_description,
            latest.status_check_count,
            latest.last_status_checked_at
     FROM public.errands e
     LEFT JOIN LATERAL (
       SELECT p.id::text AS id, p.provider, p.status,
              p.provider_order_tracking_id, p.provider_merchant_reference,
              p.checkout_request_id, p.provider_result_description, p.status_check_count,
              p.last_status_checked_at
       FROM public.payment_attempts p
       WHERE p.errand_id=e.id
       ORDER BY p.created_at DESC
       LIMIT 1
     ) latest ON true
     WHERE e.id=$1::uuid AND e.customer_id=$2::uuid
     LIMIT 1`,
    [id, user.id],
  );
  const errand = result.rows[0];
  if (!errand) return NextResponse.json({ error: "Errand not found." }, { status: 404 });

  const manualReviewRequired = errand.latest_attempt_status === "verification_pending";
  return NextResponse.json({
    paymentStatus: errand.payment_status,
    checkoutStatus: errand.app_payment_checkout_status,
    confirmed: errand.service_payment_method === "cash" || errand.payment_status === "paid",
    dispatchQueued: Boolean(errand.dispatch_queued),
    errandStatus: errand.status,
    latestAttempt: errand.latest_attempt_id ? {
      id: errand.latest_attempt_id,
      provider: errand.latest_attempt_provider,
      status: errand.latest_attempt_status,
      checkoutRequestId: errand.checkout_request_id,
      description: errand.provider_result_description,
      statusCheckCount: errand.status_check_count,
      lastCheckedAt: errand.last_status_checked_at,
      manualReviewRequired,
    } : null,
  }, { headers: { "Cache-Control": "no-store, private" } });
}

export async function POST(request: Request, context: RouteContext) {
  const user = await getCurrentUser(request).catch(() => null);
  if (!user || user.role !== "customer") return NextResponse.json({ error: "Customer authentication is required." }, { status: 401 });
  const { id } = await context.params;
  if (!validId(id)) return NextResponse.json({ error: "Invalid errand identifier." }, { status: 400 });

  const owned = await query(
    `SELECT p.id::text AS id, p.provider, p.status,
            p.provider_order_tracking_id, p.provider_merchant_reference
     FROM public.errands e
     JOIN LATERAL (
       SELECT id, provider, status, created_at,
              provider_order_tracking_id, provider_merchant_reference
       FROM public.payment_attempts
       WHERE errand_id=e.id
       ORDER BY created_at DESC
       LIMIT 1
     ) p ON true
     WHERE e.id=$1::uuid AND e.customer_id=$2::uuid
     LIMIT 1`,
    [id, user.id],
  );
  const attempt = owned.rows[0];
  if (!attempt) return NextResponse.json({ error: "There is no online payment attempt to reconcile." }, { status: 404 });
  if (!["initiating", "pending", "verification_pending"].includes(attempt.status)) {
    return NextResponse.json({ status: attempt.status, manualReviewRequired: false, message: "This payment attempt already has a final result." }, { status: 409 });
  }

  if (attempt.provider === "pesapal") {
    if (!attempt.provider_order_tracking_id || !attempt.provider_merchant_reference) {
      return NextResponse.json({ status: attempt.status, manualReviewRequired: true, message: "Pesapal has not returned a tracking reference to SaMi yet. Do not make another payment; refresh again shortly or contact support." }, { headers: { "Cache-Control": "no-store, private" } });
    }
    try {
      const ipnUrl = new URL("/api/payments/pesapal/ipn", new URL(request.url).origin);
      ipnUrl.searchParams.set("OrderTrackingId", attempt.provider_order_tracking_id);
      ipnUrl.searchParams.set("OrderMerchantReference", attempt.provider_merchant_reference);
      ipnUrl.searchParams.set("OrderNotificationType", "IPNCHANGE");
      const verified = await fetch(ipnUrl, { method: "GET", cache: "no-store", signal: AbortSignal.timeout(20000) });
      const body = await verified.json().catch(() => ({}));
      if (!verified.ok) return NextResponse.json({ error: "Pesapal status could not be verified. Your payment remains protected from a duplicate charge." }, { status: 503 });
      const latest = await query<{ status: string; provider_result_description: string | null }>(
        "SELECT status,provider_result_description FROM public.payment_attempts WHERE id=$1::uuid LIMIT 1",
        [attempt.id],
      );
      return NextResponse.json({ status: latest.rows[0]?.status || attempt.status, manualReviewRequired: latest.rows[0]?.status === "verification_pending", message: latest.rows[0]?.provider_result_description || body.message || "Pesapal payment status refreshed." }, { headers: { "Cache-Control": "no-store, private" } });
    } catch (cause) {
      console.error("[SaMi Pesapal] Customer-triggered status refresh failed.", cause instanceof Error ? cause.message : "unknown");
      return NextResponse.json({ error: "Pesapal could not be reached. Your payment remains protected from a duplicate charge." }, { status: 503 });
    }
  }

  try {
    const result = await reconcileStkPaymentAttempt(attempt.id);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store, private" } });
  } catch (cause) {
    console.error("[SaMi M-PESA] Customer-triggered STK reconciliation failed.", cause instanceof Error ? cause.message : "unknown");
    return NextResponse.json({ error: "Safaricom could not be reached. Your payment remains protected from a duplicate charge; try checking again shortly." }, { status: 503 });
  }
}
