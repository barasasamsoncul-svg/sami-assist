import { NextResponse, after } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { databasePool } from "@/lib/db";
import { enqueueRunnerPayoutSync } from "@/lib/payments/runner-payout-sync";
import { queueMpesRefund } from "@/lib/payments/mpesa/refund-queue";
import { getDarajaConfig } from "@/lib/payments/mpesa/daraja-config";

export const runtime = "nodejs";
const text = (value: unknown, max = 500) => typeof value === "string" ? value.trim().slice(0,max) : "";
function sameSecret(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length > 0 && left.length === right.length && timingSafeEqual(left,right);
}
function normalizedPhone(value: unknown): string {
  const input = String(value ?? "").replace(/\D/g,"");
  if (input.startsWith("0")) return "254" + input.slice(1);
  if (input.startsWith("7") || input.startsWith("1")) return "254" + input;
  return input;
}
function callbackMetadata(stk: any): Map<string,unknown> {
  const items = stk?.CallbackMetadata?.Item;
  return new Map(Array.isArray(items) ? items.filter((item:any)=>item && typeof item.Name==="string").map((item:any)=>[item.Name,item.Value]) : []);
}
function ack(description = "Accepted") {
  return NextResponse.json({ ResultCode: 0, ResultDesc: description });
}

export async function POST(request: Request) {
  const daraja = getDarajaConfig({
  requireCallbackToken: false,
});

const expected = daraja.callbackToken;
const supplied = new URL(request.url).searchParams.get("token") || "";

if (
  expected.length < 32 ||
  !sameSecret(expected, supplied)
) {
  return NextResponse.json(
    { error: "Not authorized" },
    { status: 403 },
  );
}
  let payload: any;
  try { payload = await request.json(); } catch { return NextResponse.json({ error:"Invalid callback body" },{status:400}); }
  const stk = payload?.Body?.stkCallback;
  const checkoutId = text(stk?.CheckoutRequestID,200);
  if (!checkoutId) return ack("No checkout identifier; callback ignored.");

  const client = await databasePool().connect();
  try {
    await client.query("BEGIN");
   const lookup = await client.query(
  "SELECT errand_id FROM payment_attempts WHERE checkout_request_id=$1 AND provider='mpesa'",
  [checkoutId],
);
    if (!lookup.rowCount) { await client.query("COMMIT"); return ack("Unknown checkout; callback ignored."); }
    const errandId = lookup.rows[0].errand_id;
    const errandResult = await client.query("SELECT * FROM errands WHERE id=$1 FOR UPDATE", [errandId]);
    const attemptResult = await client.query(
  "SELECT * FROM payment_attempts WHERE checkout_request_id=$1 AND provider='mpesa' FOR UPDATE",
  [checkoutId],
);
    const errand = errandResult.rows[0];
    const attempt = attemptResult.rows[0];
    if (!errand || !attempt) { await client.query("COMMIT"); return ack("Payment attempt no longer exists."); }
    if (attempt.status === "succeeded") { await client.query("COMMIT"); return ack("Payment already recorded."); }

    const resultCode = Number(stk.ResultCode);
    const resultDescription = text(stk.ResultDesc,500) || (resultCode === 0 ? "M-PESA payment succeeded." : "M-PESA payment failed.");
    if (!Number.isFinite(resultCode)) { await client.query("ROLLBACK"); return NextResponse.json({error:"Missing payment result code"},{status:400}); }
    if (resultCode !== 0) {
      await client.query("UPDATE payment_attempts SET status='failed',provider_result_code=$2,provider_result_description=$3,callback_payload=$4::jsonb,updated_at=now() WHERE id=$1", [attempt.id,resultCode,resultDescription,JSON.stringify(payload)]);

      const paidResult = await client.query(
      `SELECT
         COALESCE((SELECT SUM(amount) FROM public.payment_attempts
           WHERE errand_id = $1
  AND provider = 'mpesa'
  AND status = 'succeeded'), 0)
         + COALESCE((SELECT SUM(amount) FROM public.payment_records
           WHERE errand_id = $1
             AND provider = 'mpesa'
             AND record_type = 'service_payment'
             AND method = 'M-Pesa'
             AND status IN ('recorded', 'reconciled')
             AND notes = 'Manually recorded by operations.'), 0)
         - COALESCE((SELECT SUM(amount) FROM public.payment_records
           WHERE errand_id = $1
             AND provider = 'mpesa'
             AND record_type = 'refund'
             AND method = 'M-Pesa'
             AND status IN ('recorded', 'reconciled')), 0)
          AS amount`,
      [errandId],
    );
          const alreadyPaid = Number(paidResult.rows[0]?.amount ?? 0);
      const paymentStatus = errand.service_payment_method === "in_app" &&
        alreadyPaid + 0.01 >= Number(errand.service_fee_amount ?? 0)
          ? "paid"
          : "unpaid";

      if (attempt.route_change_id) {
        const pending = errand.pending_route_change;
        if (pending && pending.id === String(attempt.route_change_id)) {
          pending.paymentStatus = "failed";
          pending.status = "awaiting_payment";
          await client.query(
            "UPDATE errands SET pending_route_change = $2::jsonb, payment_status = $3, app_payment_checkout_status = 'failed', version = version + 1, updated_at = now() WHERE id = $1",
            [errandId, JSON.stringify(pending), paymentStatus],
          );
        } else {
          await client.query(
            "UPDATE errands SET payment_status = $2, app_payment_checkout_status = 'failed', version = version + 1, updated_at = now() WHERE id = $1",
            [errandId, paymentStatus],
          );
        }
      } else {
        await client.query(
          "UPDATE errands SET payment_status = $2, app_payment_checkout_status = 'failed', version = version + 1, updated_at = now() WHERE id = $1",
          [errandId, paymentStatus],
        );
      }

      await client.query("INSERT INTO errand_events(errand_id,actor_id,event_type,from_status,to_status,note,metadata) VALUES($1,$2,'service_payment_failed',$3,$3,$4,$5::jsonb)", [errandId,attempt.customer_id,errand.status,"M-PESA checkout failed: " + resultDescription,JSON.stringify({checkoutRequestId:checkoutId,resultCode,routeChangeId:attempt.route_change_id || null})]);
      await client.query("COMMIT");
      return ack("Payment failure recorded.");
    }

    const meta = callbackMetadata(stk);
    const actualAmount = Number(meta.get("Amount"));
    const receipt = text(meta.get("MpesaReceiptNumber"),80);
    const actualPhone = normalizedPhone(meta.get("PhoneNumber"));
    const expectedPhone = normalizedPhone(attempt.phone_number);
    const merchantRequestMatches = !attempt.merchant_request_id || text(stk.MerchantRequestID,200) === attempt.merchant_request_id;
    const validSuccess = receipt.length >= 6 && Number.isFinite(actualAmount) && actualAmount === Number(attempt.amount) && actualPhone === expectedPhone && merchantRequestMatches;
    if (!validSuccess) {
      await client.query("UPDATE payment_attempts SET status='verification_pending',provider_result_code=0,provider_result_description='Success callback received but transaction details need verification.',callback_payload=$2::jsonb,updated_at=now() WHERE id=$1", [attempt.id,JSON.stringify(payload)]);
      await client.query("UPDATE errands SET app_payment_checkout_status='initiated',version=version+1,updated_at=now() WHERE id=$1 AND payment_status<>'paid'", [errandId]);
      await client.query("INSERT INTO errand_events(errand_id,actor_id,event_type,from_status,to_status,note,metadata) VALUES($1,$2,'service_payment_verification_required',$3,$3,$4,$5::jsonb)", [errandId,attempt.customer_id,errand.status,"M-PESA reported success, but the amount, phone or receipt did not match the stored checkout. Operations must reconcile it.",JSON.stringify({checkoutRequestId:checkoutId,callbackAmount:Number.isFinite(actualAmount)?actualAmount:null,receiptPresent:!!receipt})]);
      await client.query("COMMIT");
      return ack("Payment sent for verification.");
    }

    if (errand.status === "cancelled") {
      if (errand.service_payment_method !== "in_app") {
        await client.query(
          "UPDATE payment_attempts SET status='verification_pending',provider_receipt=$2,provider_result_code=0,provider_result_description='Unexpected M-PESA callback for a cancelled cash errand. Operations reconciliation required.',callback_payload=$3::jsonb,updated_at=now() WHERE id=$1",
          [attempt.id, receipt, JSON.stringify(payload)],
        );
        await client.query(
          "INSERT INTO errand_events(errand_id,actor_id,event_type,from_status,to_status,note,metadata) VALUES($1,$2,'cancelled_cash_errand_mpesa_verification_required',$3,$3,'M-PESA reported a payment for a cancelled cash errand. No automatic reversal was initiated.',$4::jsonb)",
          [errandId, attempt.customer_id, errand.status, JSON.stringify({ checkoutRequestId: checkoutId, receipt, amount: actualAmount })],
        );
        await client.query("COMMIT");
        return ack("Unexpected M-PESA payment for a cancelled cash errand requires operations reconciliation.");
      }

      await client.query(
        "UPDATE payment_attempts SET status='succeeded',provider_receipt=$2,provider_result_code=0,provider_result_description=$3,callback_payload=$4::jsonb,updated_at=now() WHERE id=$1",
        [attempt.id, receipt, resultDescription, JSON.stringify(payload)],
      );
      await client.query(
        "INSERT INTO payment_records(errand_id,recorded_by,record_type,amount,currency,method,reference,status,notes,idempotency_key) VALUES($1,$2,'service_payment',$3,'KES','M-Pesa',$4,'recorded','Confirmed by the M-PESA STK Push callback after cancellation; reversal queued.',$5) ON CONFLICT(errand_id,idempotency_key) DO NOTHING",
        [errandId, attempt.customer_id, Number(attempt.amount), receipt, "mpesa-stk-" + checkoutId],
      );
      await queueMpesRefund(client, {
        errandId,
        customerId: attempt.customer_id,
        amount: Number(attempt.amount),
        idempotencyPrefix: `late-cancel:${errandId}:${attempt.id}`,
        reason: "Late successful M-PESA payment arrived after Customer cancellation.",
      });
      await client.query(
        "INSERT INTO errand_events(errand_id,actor_id,event_type,from_status,to_status,note,metadata) VALUES($1,$2,'cancelled_errand_payment_reversal_queued',$3,$3,'M-PESA payment arrived after cancellation; the original payment was recorded and a full reversal was queued.',$4::jsonb)",
        [errandId, attempt.customer_id, errand.status, JSON.stringify({ checkoutRequestId: checkoutId, receipt, amount: actualAmount })],
      );
      await client.query("COMMIT");
      after(async () => {
        const secret = process.env.CRON_SECRET?.trim();
        if (!secret) return;
        const base = process.env.APP_URL?.trim() || new URL(request.url).origin;
        await fetch(new URL("/api/internal/mpesa-reversal-recovery", base), {
          method: "POST",
          headers: { Authorization: `Bearer ${secret}` },
          cache: "no-store",
        }).catch((cause) => console.error("[SaMi M-PESA] Reversal worker wake failed.", cause instanceof Error ? cause.message : "unknown"));
      });
      return ack("Late M-PESA payment recorded and queued for reversal. No Runner dispatch was created.");
    }

    const callbackRouteChangeId = attempt.route_change_id ? String(attempt.route_change_id) : "";
    const callbackPending = errand.pending_route_change && typeof errand.pending_route_change === "object"
      ? errand.pending_route_change as Record<string, any>
      : null;

    if (errand.service_payment_method !== "in_app") {
      await client.query(
        "UPDATE payment_attempts SET status='verification_pending',provider_receipt=$2,provider_result_code=0,provider_result_description='Unexpected M-PESA callback for a cash errand. Operations reconciliation required.',callback_payload=$3::jsonb,updated_at=now() WHERE id=$1",
        [attempt.id, receipt, JSON.stringify(payload)],
      );
      await client.query(
        "INSERT INTO errand_events(errand_id,actor_id,event_type,from_status,to_status,note,metadata) VALUES($1,$2,'service_payment_verification_required',$3,$3,'M-PESA reported a payment for an errand configured for cash. Cash payment status was not changed.',$4::jsonb)",
        [errandId,attempt.customer_id,errand.status,JSON.stringify({checkoutRequestId:checkoutId,receipt,amount:actualAmount})],
      );
      await client.query("COMMIT");
      return ack("Cash errands are not settled by M-PESA callbacks. Operations reconciliation required.");
    }

    if (
      callbackRouteChangeId &&
      (!callbackPending || callbackPending.id !== callbackRouteChangeId)
    ) {
      await client.query(
        "UPDATE payment_attempts SET status='verification_pending',provider_receipt=$2,provider_result_code=0,provider_result_description='Route proposal no longer matches the payment attempt. Operations reconciliation required.',callback_payload=$3::jsonb,updated_at=now() WHERE id=$1",
        [attempt.id,receipt,JSON.stringify(payload)],
      );
      await client.query(
        "INSERT INTO errand_events(errand_id,actor_id,event_type,from_status,to_status,note,metadata) VALUES($1,$2,'service_payment_verification_required',$3,$3,'M-PESA payment cleared for a route proposal that is no longer current. The active route was not changed.',$4::jsonb)",
        [errandId,attempt.customer_id,errand.status,JSON.stringify({checkoutRequestId:checkoutId,receipt,amount:actualAmount,routeChangeId:callbackRouteChangeId})],
      );
      await client.query("COMMIT");
      return ack("Payment received for an obsolete route proposal. Operations reconciliation required.");
    }

    await client.query("UPDATE payment_attempts SET status='succeeded',provider_receipt=$2,provider_result_code=0,provider_result_description=$3,callback_payload=$4::jsonb,updated_at=now() WHERE id=$1", [attempt.id,receipt,resultDescription,JSON.stringify(payload)]);
    await client.query(
      "INSERT INTO payment_records(errand_id,recorded_by,record_type,amount,currency,method,reference,status,notes,idempotency_key) VALUES($1,$2,'service_payment',$3,'KES','M-Pesa',$4,'recorded','Confirmed by the M-PESA STK Push callback. Seller goods are paid separately.',$5) ON CONFLICT(errand_id,idempotency_key) DO NOTHING",
      [errandId,attempt.customer_id,Number(attempt.amount),receipt,"mpesa-stk-"+checkoutId]
    );

    const paidResult = await client.query(
      `SELECT
         COALESCE((SELECT SUM(amount) FROM payment_attempts
           WHERE errand_id=$1
            AND provider='mpesa'
            AND status='succeeded'),0)
         - COALESCE((SELECT SUM(amount) FROM public.payment_records
           WHERE errand_id=$1 AND record_type='refund' AND method='M-Pesa'
             AND status IN ('recorded','reconciled')),0)
          AS amount`,
      [errandId],
    );
    const totalPaid = Number(paidResult.rows[0]?.amount ?? 0);

    let shouldDispatchErrand = false;
    let shouldWakePlatformRecovery = false;
    let routeChangeApplied = false;
    const routeChangeId = callbackRouteChangeId;
    const pending = callbackPending;

    if (routeChangeId && pending && pending.id === routeChangeId) {
      const targetServiceFee = Number(pending.serviceFeeAmount ?? 0);
      pending.paymentStatus = "succeeded";

      const runnerApproved =
        pending.runnerApprovalRequired !== true ||
        pending.runnerApprovalStatus === "accepted";

      if (
        runnerApproved &&
        Number.isFinite(targetServiceFee) &&
        totalPaid + 0.01 >= targetServiceFee
      ) {
        await client.query(
          `UPDATE errands
           SET pickup_location = $2,
               pickup_latitude = $3,
               pickup_longitude = $4,
               destination_location = $5,
               destination_latitude = $6,
               destination_longitude = $7,
               route_stops = $8::jsonb,
               distance_km = $9,
               route_distance_meters = $10,
               route_duration_seconds = $11,
               transport_fare_amount = $12,
               service_fee_amount = $13,
               distance_fee_amount = $14,
               commission_rate = $15,
               commission_amount = $16,
               provider_earning_amount = $17,
               transport_quote_snapshot = $18::jsonb,
               pending_route_change = $19::jsonb,
               payment_status = 'paid',
               payment_method = 'M-Pesa',
               payment_reference = $20,
               app_payment_reference = $21,
               app_payment_checkout_status = 'succeeded',
               paid_at = now(),
               version = version + 1,
               updated_at = now()
           WHERE id = $1`,
          [
            errandId,
            pending.pickupLabel,
            pending.pickupLat,
            pending.pickupLng,
            pending.deliveryLabel,
            pending.deliveryLat,
            pending.deliveryLng,
            JSON.stringify(pending.routeStops || []),
            pending.distanceKm,
            pending.routeDistanceMeters,
            pending.routeDurationSeconds,
            pending.transportFareAmount,
            pending.serviceFeeAmount,
            pending.distanceFeeAmount,
            pending.commissionRate,
            pending.commissionAmount,
            pending.providerEarningAmount,
            JSON.stringify({ ...pending, status: "applied" }),
            receipt,
            checkoutId,
          ],
        );
        routeChangeApplied = true;
        const surplusRefundAmount = Math.max(0, Math.round((totalPaid - targetServiceFee) * 100) / 100);
        if (surplusRefundAmount > 0.009) {
          const refund = await queueMpesRefund(client, {
            errandId,
            customerId: attempt.customer_id,
            amount: surplusRefundAmount,
            idempotencyPrefix: `route-reduction:${routeChangeId}`,
            reason: "Route change applied with a lower service fee; refund the M-PESA surplus.",
          });
          shouldWakePlatformRecovery = shouldWakePlatformRecovery || refund.queuedCount > 0;
          if (refund.unallocatedAmount > 0.009) {
            await client.query(
              `INSERT INTO errand_events(errand_id,actor_id,event_type,from_status,to_status,note,metadata)
               VALUES($1,$2,'mpesa_refund_reconciliation_required',$3,$3,
                 'The route change has a surplus with no reversible STK receipt for part of the amount.',$4::jsonb)`,
              [errandId, attempt.customer_id, errand.status, JSON.stringify({ routeChangeId, unallocatedAmount: refund.unallocatedAmount })],
            );
          }
        }
        await enqueueRunnerPayoutSync(client, {
          errandId,
          payoutAmount: Number(pending.providerEarningAmount),
          currency: String(errand.currency || "KES"),
        });
        shouldWakePlatformRecovery = true;
        await client.query(
          "INSERT INTO errand_events(errand_id,actor_id,event_type,from_status,to_status,note,metadata) VALUES($1,$2,'route_change_applied',$3,$3,'The Runner-approved route change was applied after the additional M-PESA amount cleared.',$4::jsonb)",
          [errandId,attempt.customer_id,errand.status,JSON.stringify({routeChangeId,receipt,amount:Number(attempt.amount),totalPaid,surplusRefundAmount})],
        );
      } else {
        const proposalPaid = totalPaid + 0.01 >= targetServiceFee;
        pending.status = runnerApproved ? "awaiting_payment" : "awaiting_runner";
        pending.paymentStatus = proposalPaid ? "succeeded" : "partial";
        pending.additionalPaymentAmount = Math.max(0, Math.round((targetServiceFee - totalPaid) * 100) / 100);
        await client.query(
          "UPDATE errands SET pending_route_change = $2::jsonb, payment_status = CASE WHEN $3 THEN 'paid' ELSE 'unpaid' END, app_payment_checkout_status = 'succeeded', payment_method = 'M-Pesa', version = version + 1, updated_at = now() WHERE id = $1",
          [errandId,JSON.stringify(pending),totalPaid + 0.01 >= Number(errand.service_fee_amount ?? 0)],
        );
      }
    } else {
      const serviceFee = Number(errand.service_fee_amount ?? 0);
      const fullyPaid = Number.isFinite(serviceFee) && totalPaid + 0.01 >= serviceFee;
      await client.query(
        "UPDATE errands SET payment_status = $2, payment_method = 'M-Pesa', payment_reference = $3, app_payment_reference = $4, app_payment_checkout_status = $5, paid_at = CASE WHEN $2 = 'paid' THEN COALESCE(paid_at, now()) ELSE NULL END, version = version + 1, updated_at = now() WHERE id = $1",
        [errandId,fullyPaid ? "paid" : "unpaid",receipt,checkoutId,fullyPaid ? "succeeded" : "initiated"],
      );
      if (fullyPaid && errand.status === "requested" && !attempt.route_change_id) {
        const dispatchOutbox = await client.query(
          `INSERT INTO public.customer_runner_dispatch_outbox(errand_id,event_type,payload)
           VALUES($1::uuid,'dispatch_requested',$2::jsonb)
           ON CONFLICT (errand_id) DO NOTHING
           RETURNING id`,
          [errandId, JSON.stringify({ customerErrandRef: errandId, publicCode: errand.public_code, eventType: "dispatch_requested", paymentConfirmed: true })],
        );
        shouldDispatchErrand = Boolean(dispatchOutbox.rowCount);
      }
    }

    await client.query("INSERT INTO errand_events(errand_id,actor_id,event_type,from_status,to_status,note,metadata) VALUES($1,$2,'service_payment_succeeded',$3,$3,$4,$5::jsonb)", [
      errandId,
      attempt.customer_id,
      errand.status,
      routeChangeApplied
        ? "Additional M-PESA route-change service fee cleared and the approved route was applied."
        : "M-PESA payment was confirmed by the payment provider.",
      JSON.stringify({checkoutRequestId:checkoutId,receipt,amount:Number(attempt.amount),routeChangeId:routeChangeId || null,totalPaid}),
    ]);
    await client.query("INSERT INTO notifications(user_id,kind,title,body,href,entity_type,entity_id) VALUES($1,'payment','Errand service fee payment confirmed',$2,'/','errand',$3)", [attempt.customer_id,errand.public_code+" · M-PESA payment confirmed.",errandId]);
    await client.query("COMMIT");
    if (shouldDispatchErrand || shouldWakePlatformRecovery) {
      after(async () => {
        const secret = process.env.CRON_SECRET?.trim();
        if (!secret) return;
        const base = process.env.APP_URL?.trim() || new URL(request.url).origin;
        const path = shouldDispatchErrand ? "/api/internal/runner-dispatch" : "/api/internal/platform-recovery";
        await fetch(new URL(path, base), {
          method: "POST",
          headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
          ...(shouldDispatchErrand ? { body: JSON.stringify({ errandId }) } : {}),
          cache: "no-store",
        }).catch((cause) => console.error("[SaMi M-PESA] Payment recovery wake failed.", cause instanceof Error ? cause.message : "unknown"));
      });
    }
    return ack(routeChangeApplied
      ? "Additional payment confirmed and route change applied."
      : shouldDispatchErrand ? "Payment confirmed. The errand has been released to Runner dispatch." : "Payment confirmed and recorded.");
  } catch {
    await client.query("ROLLBACK").catch(()=>undefined);
    return NextResponse.json({error:"Could not persist the payment callback; retry delivery."},{status:500});
  } finally { client.release(); }
}
