import { NextResponse, after } from "next/server";

import { authenticateAdmin, isSameOrigin } from "@/apps/admin/server/auth";
import { databasePool } from "@/lib/db";
import { enqueueRunnerPayoutSync } from "@/lib/payments/runner-payout-sync";
import { queueMpesRefund } from "@/lib/payments/mpesa/refund-queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const text = (value: unknown, max = 500) => typeof value === "string" ? value.trim().slice(0, max) : "";
const validUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

async function wakeRecovery(request: Request) {
  after(async () => {
    const secret = process.env.CRON_SECRET?.trim();
    if (!secret) return;
    const base = process.env.APP_URL?.trim() || new URL(request.url).origin;
    await fetch(new URL("/api/internal/platform-recovery", base), {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}` },
      cache: "no-store",
    }).catch((cause) => console.error("[SaMi manual M-PESA reconciliation] Recovery wake failed.", cause instanceof Error ? cause.message : "unknown"));
  });
}

export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return NextResponse.json({ error: "Cross-origin Admin reconciliation is not permitted." }, { status: 403 });
  }
  const auth = await authenticateAdmin(request);
  if (auth.response || !auth.user) {
    return auth.response ?? NextResponse.json({ error: "Operations access is required." }, { status: 403 });
  }
  const admin = auth.user;

  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "A reconciliation decision is required." }, { status: 400 });
  const attemptId = text(body.paymentAttemptId, 80);
  const decision = text(body.decision, 40);
  const receipt = text(body.receipt, 80);
  const note = text(body.note, 1000);
  const actualAmount = Number(body.amount);

  if (!validUuid(attemptId)) return NextResponse.json({ error: "A valid payment attempt is required." }, { status: 400 });
  if (!["verified_success", "verified_failed"].includes(decision)) {
    return NextResponse.json({ error: "Choose verified_success or verified_failed." }, { status: 400 });
  }
  if (note.length < 10) return NextResponse.json({ error: "Add an operations reconciliation note of at least 10 characters." }, { status: 400 });

  const client = await databasePool().connect();
  let shouldWakeRecovery = false;

  try {
    await client.query("BEGIN");
    const lookup = await client.query(
      "SELECT errand_id FROM public.payment_attempts WHERE id=$1::uuid",
      [attemptId],
    );
    if (!lookup.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Payment attempt not found." }, { status: 404 });
    }

    const errandResult = await client.query(
      `SELECT id::text AS id, public_code, status, customer_id::text AS customer_id,
              service_payment_method, service_fee_amount, currency,
              provider_earning_amount, pending_route_change
       FROM public.errands
       WHERE id=$1::uuid
       FOR UPDATE`,
      [lookup.rows[0].errand_id],
    );
    const errand = errandResult.rows[0];
    const attemptResult = await client.query(
      `SELECT id::text AS id, customer_id::text AS customer_id, status,
              amount, checkout_request_id, route_change_id::text AS route_change_id,
              provider_receipt
       FROM public.payment_attempts
       WHERE id=$1::uuid AND errand_id=$2::uuid
       FOR UPDATE`,
      [attemptId, lookup.rows[0].errand_id],
    );
    const attempt = attemptResult.rows[0];

    if (!errand || !attempt) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Errand or payment attempt not found." }, { status: 404 });
    }
    if (errand.service_payment_method !== "in_app") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Only in-app M-PESA service payments can be reconciled here." }, { status: 409 });
    }
    if (!["initiating", "pending", "verification_pending"].includes(attempt.status)) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "This payment attempt already has a final result." }, { status: 409 });
    }

    if (decision === "verified_failed") {
      await client.query(
        `UPDATE public.payment_attempts
         SET status='failed',
             provider_result_description=$2,
             status_check_payload=jsonb_build_object('operationsDecision','verified_failed','adminId',$3::text,'note',$2),
             updated_at=now()
         WHERE id=$1::uuid`,
        [attemptId, note, admin.id],
      );

      const balance = await client.query(
        `SELECT
           COALESCE((SELECT SUM(amount) FROM public.payment_attempts
             WHERE errand_id=$1::uuid AND status='succeeded'),0)
           + COALESCE((SELECT SUM(amount) FROM public.payment_records
             WHERE errand_id=$1::uuid AND record_type='service_payment'
               AND method='M-Pesa' AND status IN ('recorded','reconciled')
               AND notes='Manually recorded by operations.'),0)
           - COALESCE((SELECT SUM(amount) FROM public.payment_records
             WHERE errand_id=$1::uuid AND record_type='refund'
               AND method='M-Pesa' AND status IN ('recorded','reconciled')),0)
           - COALESCE((SELECT SUM(amount) FROM public.mpesa_reversal_outbox
             WHERE errand_id=$1::uuid AND status = 'succeeded'),0)::numeric AS amount`,
        [errand.id],
      );
      const paid = Number(balance.rows[0]?.amount ?? 0);
      const paymentStatus = paid + 0.01 >= Number(errand.service_fee_amount) ? "paid" : "unpaid";
      if (attempt.route_change_id && errand.pending_route_change?.id === attempt.route_change_id) {
        const proposal = errand.pending_route_change;
        proposal.status = "awaiting_payment";
        proposal.paymentStatus = "failed";
        proposal.additionalPaymentAmount = Math.max(0, Math.round((Number(proposal.serviceFeeAmount) - paid) * 100) / 100);
        await client.query(
          `UPDATE public.errands SET pending_route_change=$2::jsonb,
             payment_status=$3, app_payment_checkout_status='failed',
             version=version+1, updated_at=now()
           WHERE id=$1::uuid`,
          [errand.id, JSON.stringify(proposal), paymentStatus],
        );
      } else {
        await client.query(
          "UPDATE public.errands SET payment_status=$2, app_payment_checkout_status='failed', version=version+1, updated_at=now() WHERE id=$1::uuid",
          [errand.id, paymentStatus],
        );
      }

      await client.query(
        `INSERT INTO public.errand_events
          (errand_id,actor_id,event_type,from_status,to_status,note,metadata)
         VALUES ($1::uuid,$2::uuid,'mpesa_payment_manually_reconciled_failed',$3,$3,$4,$5::jsonb)`,
        [errand.id, admin.id, errand.status, note, JSON.stringify({ paymentAttemptId: attempt.id, checkoutRequestId: attempt.checkout_request_id })],
      );
      await client.query("COMMIT");
      return NextResponse.json({ ok: true, decision, paymentStatus, message: "The failed M-PESA result was recorded by operations." });
    }

    if (!receipt || !/^[A-Z0-9]{6,20}$/i.test(receipt)) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Enter the M-PESA receipt confirmed from the statement or Safaricom records." }, { status: 400 });
    }
    if (!Number.isSafeInteger(actualAmount) || actualAmount !== Number(attempt.amount)) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "The verified receipt amount must exactly match the original STK attempt amount." }, { status: 409 });
    }

    const duplicate = await client.query(
      `SELECT id FROM public.payment_attempts
       WHERE provider_receipt=$1 AND id<>$2::uuid
       UNION ALL
       SELECT id FROM public.payment_records
       WHERE method='M-Pesa' AND reference=$1 AND record_type='service_payment'
       LIMIT 1`,
      [receipt, attempt.id],
    );
    if (duplicate.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "This M-PESA receipt is already linked to another payment." }, { status: 409 });
    }

    await client.query(
      `UPDATE public.payment_attempts
       SET status='succeeded', provider_receipt=$2, provider_result_code=0,
           provider_result_description=$3,
           status_check_payload=jsonb_build_object('operationsDecision','verified_success','adminId',$4::text,'note',$3),
           updated_at=now()
       WHERE id=$1::uuid`,
      [attempt.id, receipt, note, admin.id],
    );
    await client.query(
      `INSERT INTO public.payment_records
        (errand_id,recorded_by,record_type,amount,currency,method,reference,status,notes,idempotency_key)
       VALUES ($1::uuid,$2::uuid,'service_payment',$3,$4,'M-Pesa',$5,'recorded',$6,$7)
       ON CONFLICT (errand_id,idempotency_key) DO NOTHING`,
      [
        errand.id,
        admin.id,
        Number(attempt.amount),
        String(errand.currency || "KES"),
        receipt,
        "M-PESA payment verified by operations against Safaricom records. " + note,
        "mpesa-stk-" + (attempt.checkout_request_id || attempt.id),
      ],
    );

    if (errand.status === "cancelled") {
      const refund = await queueMpesRefund(client, {
        errandId: errand.id,
        customerId: errand.customer_id,
        amount: Number(attempt.amount),
        idempotencyPrefix: `admin-late-payment:${attempt.id}`,
        reason: "Operations confirmed a late payment for an already cancelled errand.",
      });
      shouldWakeRecovery = refund.queuedCount > 0;
      await client.query(
        `INSERT INTO public.errand_events
          (errand_id,actor_id,event_type,from_status,to_status,note,metadata)
         VALUES ($1::uuid,$2::uuid,'cancelled_errand_payment_reversal_queued',$3,$3,$4,$5::jsonb)`,
        [errand.id, admin.id, errand.status, note, JSON.stringify({ paymentAttemptId: attempt.id, receipt, reversalQueued: refund.queuedCount > 0 })],
      );
      await client.query("COMMIT");
      if (shouldWakeRecovery) wakeRecovery(request);
      return NextResponse.json({
        ok: true,
        decision,
        refundQueued: shouldWakeRecovery,
        message: "The late M-PESA payment was recorded and queued for reversal. The cancelled errand was not dispatched.",
      });
    }

    const balance = await client.query(
      `SELECT
         COALESCE((SELECT SUM(amount) FROM public.payment_attempts
           WHERE errand_id=$1::uuid AND status='succeeded'),0)
         + COALESCE((SELECT SUM(amount) FROM public.payment_records
           WHERE errand_id=$1::uuid AND record_type='service_payment'
             AND method='M-Pesa' AND status IN ('recorded','reconciled')
             AND notes='Manually recorded by operations.'),0)
         - COALESCE((SELECT SUM(amount) FROM public.payment_records
           WHERE errand_id=$1::uuid AND record_type='refund'
             AND method='M-Pesa' AND status IN ('recorded','reconciled')),0)
         - COALESCE((SELECT SUM(amount) FROM public.mpesa_reversal_outbox
           WHERE errand_id=$1::uuid AND status = 'succeeded'),0)::numeric AS amount`,
      [errand.id],
    );
    const totalPaid = Number(balance.rows[0]?.amount ?? 0);
    let paymentStatus = totalPaid + 0.01 >= Number(errand.service_fee_amount) ? "paid" : "unpaid";
    let routeApplied = false;

    if (attempt.route_change_id && errand.pending_route_change?.id === attempt.route_change_id) {
      const proposal = errand.pending_route_change;
      const runnerApproved = proposal.runnerApprovalRequired !== true || proposal.runnerApprovalStatus === "accepted";
      const targetFee = Number(proposal.serviceFeeAmount ?? 0);
      if (runnerApproved && totalPaid + 0.01 >= targetFee) {
        proposal.status = "applied";
        proposal.paymentStatus = "succeeded";
        await client.query(
          `UPDATE public.errands
           SET pickup_location=$2,pickup_latitude=$3,pickup_longitude=$4,
               destination_location=$5,destination_latitude=$6,destination_longitude=$7,
               route_stops=$8::jsonb,distance_km=$9,route_distance_meters=$10,
               route_duration_seconds=$11,transport_fare_amount=$12,
               service_fee_amount=$13,distance_fee_amount=$14,commission_rate=$15,
               commission_amount=$16,provider_earning_amount=$17,
               transport_quote_snapshot=$18::jsonb,pending_route_change=$19::jsonb,
               payment_status='paid',payment_method='M-Pesa',payment_reference=$20,
               app_payment_reference=$21,app_payment_checkout_status='succeeded',
               paid_at=COALESCE(paid_at,now()),version=version+1,updated_at=now()
           WHERE id=$1::uuid`,
          [
            errand.id, proposal.pickupLabel, proposal.pickupLat, proposal.pickupLng,
            proposal.deliveryLabel, proposal.deliveryLat, proposal.deliveryLng,
            JSON.stringify(proposal.routeStops || []), proposal.distanceKm,
            proposal.routeDistanceMeters, proposal.routeDurationSeconds,
            proposal.transportFareAmount, proposal.serviceFeeAmount,
            proposal.distanceFeeAmount, proposal.commissionRate, proposal.commissionAmount,
            proposal.providerEarningAmount, JSON.stringify(proposal), receipt,
            attempt.checkout_request_id || receipt,
          ],
        );
        const surplus = Math.max(0, Math.round((totalPaid - targetFee) * 100) / 100);
        if (surplus > 0.009) {
          const refund = await queueMpesRefund(client, {
            errandId: errand.id,
            customerId: errand.customer_id,
            amount: surplus,
            idempotencyPrefix: `manual-route-reduction:${proposal.id}`,
            reason: "Manual route-change reconciliation discovered an overpayment.",
          });
          shouldWakeRecovery = shouldWakeRecovery || refund.queuedCount > 0;
        }
        await enqueueRunnerPayoutSync(client, {
          errandId: errand.id,
          payoutAmount: Number(proposal.providerEarningAmount),
          currency: String(errand.currency || "KES"),
        });
        shouldWakeRecovery = true;
        routeApplied = true;
        paymentStatus = "paid";
      } else {
        proposal.status = runnerApproved ? "awaiting_payment" : "awaiting_runner";
        proposal.paymentStatus = totalPaid + 0.01 >= targetFee ? "succeeded" : "partial";
        proposal.additionalPaymentAmount = Math.max(0, Math.round((targetFee - totalPaid) * 100) / 100);
        await client.query(
          `UPDATE public.errands
           SET pending_route_change=$2::jsonb,payment_status=$3,
               app_payment_checkout_status='succeeded',version=version+1,updated_at=now()
           WHERE id=$1::uuid`,
          [errand.id, JSON.stringify(proposal), paymentStatus],
        );
      }
    } else {
      const checkoutStatus = paymentStatus === "paid" ? "succeeded" : "initiated";
      await client.query(
        `UPDATE public.errands
         SET payment_status=$2,payment_method='M-Pesa',payment_reference=$3,
             app_payment_reference=$4,app_payment_checkout_status=$5,
             paid_at=CASE WHEN $2='paid' THEN COALESCE(paid_at,now()) ELSE NULL END,
             version=version+1,updated_at=now()
         WHERE id=$1::uuid`,
        [errand.id, paymentStatus, receipt, attempt.checkout_request_id || receipt, checkoutStatus],
      );
      if (paymentStatus === "paid" && errand.status === "requested") {
        await client.query(
          `INSERT INTO public.customer_runner_dispatch_outbox(errand_id,event_type,payload)
           VALUES($1::uuid,'dispatch_requested',$2::jsonb)
           ON CONFLICT (errand_id) DO NOTHING`,
          [errand.id, JSON.stringify({ customerErrandRef: errand.id, publicCode: errand.public_code, eventType: "dispatch_requested", paymentConfirmed: true })],
        );
        shouldWakeRecovery = true;
      }
    }

    await client.query(
      `INSERT INTO public.errand_events
        (errand_id,actor_id,event_type,from_status,to_status,note,metadata)
       VALUES ($1::uuid,$2::uuid,'mpesa_payment_manually_reconciled',$3,$3,$4,$5::jsonb)`,
      [
        errand.id, admin.id, errand.status, note,
        JSON.stringify({ paymentAttemptId: attempt.id, receipt, amount: actualAmount, paymentStatus, routeApplied }),
      ],
    );
    await client.query("COMMIT");
    if (shouldWakeRecovery) wakeRecovery(request);
    return NextResponse.json({
      ok: true,
      decision,
      paymentStatus,
      routeApplied,
      message: routeApplied
        ? "Payment verified and the Runner-approved route change has been applied."
        : paymentStatus === "paid" && errand.status === "requested"
          ? "Payment verified and the errand has been released to Runner dispatch."
          : "Payment verification recorded by operations.",
    });
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("[SaMi manual M-PESA reconciliation]", cause instanceof Error ? cause.message : "unknown");
    return NextResponse.json({ error: "The M-PESA reconciliation could not be saved." }, { status: 503 });
  } finally {
    client.release();
  }
}
