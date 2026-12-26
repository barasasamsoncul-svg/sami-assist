import { NextResponse, after } from "next/server";

import { authenticateRunner } from "@/apps/runner/server/auth";
import { databasePool as runnerDatabasePool } from "@/apps/runner/server/db";
import type { PoolClient } from "pg";
import { errorResponse, isRecord } from "@/apps/runner/server/http";
import { databasePool } from "@/lib/db";
import { enqueueRunnerPayoutSync } from "@/lib/payments/runner-payout-sync";
import { queueMpesRefund } from "@/lib/payments/mpesa/refund-queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ id: string }> | { id: string };
};

type RouteProposal = {
  id: string;
  status: string;
  pickupLabel: string;
  pickupLat: number;
  pickupLng: number;
  deliveryLabel: string;
  deliveryLat: number;
  deliveryLng: number;
  routeStops: Array<{ label: string; latitude: number; longitude: number }>;
  distanceKm: number;
  routeDistanceMeters: number;
  routeDurationSeconds: number;
  transportType: string;
  transportFareAmount: number;
  serviceFeeAmount: number;
  distanceFeeAmount: number;
  commissionRate: number;
  commissionAmount: number;
  providerEarningAmount: number;
  transportQuoteSnapshot: Record<string, unknown>;
  paymentRequired: boolean;
  paymentStatus: string;
  additionalPaymentAmount: number;
  cashDueAmount?: number;
  cashDueProviderEarningAmount?: number;
  runnerApprovalRequired: boolean;
  runnerApprovalStatus: string;
  completedStopsCount?: number;
};

function validId(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function parseProposal(value: unknown): RouteProposal | null {
  if (!isRecord(value)) return null;
  const proposal = value as unknown as RouteProposal;
  if (
    typeof proposal.id !== "string" ||
    typeof proposal.status !== "string" ||
    !Array.isArray(proposal.routeStops) ||
    !Number.isFinite(Number(proposal.serviceFeeAmount))
  ) return null;
  return proposal;
}

export async function POST(request: Request, context: RouteContext) {
  const auth = await authenticateRunner(request);
  if (auth.response) return auth.response;

  const { id } = await context.params;
  if (!validId(id)) return errorResponse("Invalid Runner job identifier.");

  const body: unknown = await request.json().catch(() => null);
  if (!isRecord(body) || !["accept", "decline"].includes(String(body.action))) {
    return errorResponse("Choose whether to accept or decline the proposed route change.");
  }
  const action = body.action as "accept" | "decline";

  // Lock the Runner job first, matching the lock order used by the status
  // endpoint. This prevents a stop-arrival transition racing an approval.
  const runnerClient = await runnerDatabasePool().connect();
  let customerClient: PoolClient | null = null;

  try {
    await runnerClient.query("BEGIN");

    const jobResult = await runnerClient.query<{
      customer_errand_ref: string;
      status: string;
      errand_stage: string;
      route_stop_index: number | string;
    }>(
      `SELECT customer_errand_ref, status, errand_stage, route_stop_index
       FROM public.runner_jobs
       WHERE id = $1
         AND accepted_runner_id = $2
         AND source_projection->>'source' = 'automatic_dispatch'
       LIMIT 1
       FOR UPDATE`,
      [id, auth.runner.id],
    );
    const job = jobResult.rows[0];
    if (!job) {
      await runnerClient.query("ROLLBACK");
      return errorResponse("This active errand was not found for your Runner account.", 404);
    }
    if (
      !["accepted", "in_progress"].includes(job.status) ||
      !["accepted", "pickup_en_route", "pickup_arrived", "delivery_in_progress"].includes(job.errand_stage)
    ) {
      await runnerClient.query("ROLLBACK");
      return errorResponse(
        "Route changes must be reviewed before the Runner confirms arrival at drop-off.",
        409,
      );
    }

    customerClient = await databasePool().connect();
    await customerClient.query("BEGIN");
    const selected = await customerClient.query(
      `SELECT id, customer_id, status, service_payment_method, pending_route_change,
              pickup_location, pickup_latitude, pickup_longitude, route_stops, currency,
              provider_earning_amount, cash_due_amount, cash_due_provider_earning_amount
       FROM public.errands
       WHERE id = $1::uuid
       FOR UPDATE`,
      [job.customer_errand_ref],
    );
    const errand = selected.rows[0];
    if (!errand) {
      await customerClient.query("ROLLBACK");
      await runnerClient.query("ROLLBACK");
      return errorResponse("The Customer errand could not be found.", 404);
    }

    const proposal = parseProposal(errand.pending_route_change);
    if (
      !proposal ||
      proposal.runnerApprovalRequired !== true ||
      proposal.runnerApprovalStatus !== "pending" ||
      proposal.status !== "awaiting_runner"
    ) {
      await customerClient.query("ROLLBACK");
      await runnerClient.query("ROLLBACK");
      return errorResponse("There is no pending route change awaiting your decision.", 409);
    }

    if (action === "accept") {
      const completedStopsCount = Math.max(
        0,
        Math.floor(Number(job.route_stop_index) || 0),
      );
      const currentStops = Array.isArray(errand.route_stops)
        ? errand.route_stops as Array<{ label: string; latitude: number | string; longitude: number | string }>
        : [];
      const sameCompletedStop = (current: typeof currentStops[number], proposed: typeof proposal.routeStops[number]) =>
        Boolean(
          proposed &&
          current.label === proposed.label &&
          Math.abs(Number(current.latitude) - Number(proposed.latitude)) <= 0.000001 &&
          Math.abs(Number(current.longitude) - Number(proposed.longitude)) <= 0.000001
        );

      for (let index = 0; index < completedStopsCount; index += 1) {
        const current = currentStops[index];
        const proposed = proposal.routeStops[index];
        if (!current || !proposed || !sameCompletedStop(current, proposed)) {
          await customerClient.query("ROLLBACK");
          await runnerClient.query("ROLLBACK");
          return errorResponse(
            "A stop was completed after this change was requested. Refresh the errand and submit a new change for the remaining stops.",
            409,
          );
        }
      }
    }

    if (
      action === "accept" &&
      ["pickup_arrived", "delivery_in_progress"].includes(job.errand_stage)
    ) {
      const sameCoordinate = (left: unknown, right: unknown) => {
        const a = Number(left);
        const b = Number(right);
        return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 0.000001;
      };
      const pickupStillMatches =
        proposal.pickupLabel === String(errand.pickup_location || "") &&
        sameCoordinate(proposal.pickupLat, errand.pickup_latitude) &&
        sameCoordinate(proposal.pickupLng, errand.pickup_longitude);
      if (!pickupStillMatches) {
        await customerClient.query("ROLLBACK");
        await runnerClient.query("ROLLBACK");
        return errorResponse(
          "The Runner has already arrived at the original pickup. This pending request can no longer move pickup; submit a drop-off-only change instead.",
          409,
        );
      }
    }

    if (action === "decline") {
      proposal.status = "declined";
      proposal.runnerApprovalStatus = "declined";
      await customerClient.query(
        "UPDATE public.errands SET pending_route_change = $2::jsonb, version = version + 1, updated_at = now() WHERE id = $1::uuid",
        [errand.id, JSON.stringify(proposal)],
      );
      await customerClient.query(
        `INSERT INTO public.errand_events
          (errand_id, actor_id, event_type, from_status, to_status, note, metadata)
         VALUES ($1::uuid, NULL, 'route_change_runner_declined', $2, $2,
           'Runner declined the requested route change. The active route was not changed.',
           $3::jsonb)`,
        [errand.id, errand.status, JSON.stringify({ routeChangeId: proposal.id, runnerRef: auth.runner.id })],
      );
      await customerClient.query("COMMIT");
      await runnerClient.query("COMMIT");
      return NextResponse.json(
        { ok: true, action: "declined", routeApplied: false, message: "The route change was declined. Your current route remains unchanged." },
        { headers: { "Cache-Control": "no-store, private" } },
      );
    }

    proposal.runnerApprovalStatus = "accepted";
    if (proposal.paymentRequired === true && Number(proposal.additionalPaymentAmount) > 0) {
      proposal.status = "awaiting_payment";
      await customerClient.query(
        "UPDATE public.errands SET pending_route_change = $2::jsonb, version = version + 1, updated_at = now() WHERE id = $1::uuid",
        [errand.id, JSON.stringify(proposal)],
      );
      await customerClient.query(
        `INSERT INTO public.errand_events
          (errand_id, actor_id, event_type, from_status, to_status, note, metadata)
         VALUES ($1::uuid, NULL, 'route_change_runner_approved', $2, $2,
           'Runner approved the route change. The route will change after the Customer pays any incremental in-app service fee.',
           $3::jsonb)`,
        [errand.id, errand.status, JSON.stringify({ routeChangeId: proposal.id, runnerRef: auth.runner.id, additionalPaymentAmount: proposal.additionalPaymentAmount })],
      );
      await customerClient.query("COMMIT");
      await runnerClient.query("COMMIT");
      return NextResponse.json(
        {
          ok: true,
          action: "accepted",
          routeApplied: false,
          requiresCustomerPayment: true,
          additionalPaymentAmount: proposal.additionalPaymentAmount,
          message: "Route change approved. It becomes active after any additional M-PESA payment is confirmed.",
        },
        { headers: { "Cache-Control": "no-store, private" } },
      );
    }

    const paidResult = await customerClient.query(
      `SELECT
         COALESCE((SELECT SUM(amount) FROM public.payment_attempts
           WHERE errand_id = $1::uuid AND status = 'succeeded'), 0)
         + COALESCE((SELECT SUM(amount) FROM public.payment_records
           WHERE errand_id = $1::uuid
             AND record_type = 'service_payment'
             AND method = 'M-Pesa'
             AND status IN ('recorded', 'reconciled')
             AND notes = 'Manually recorded by operations.'), 0)
         - COALESCE((SELECT SUM(amount) FROM public.payment_records
           WHERE errand_id = $1::uuid
             AND record_type = 'refund'
             AND method = 'M-Pesa'
             AND status IN ('recorded', 'reconciled')), 0)
         - COALESCE((SELECT SUM(amount) FROM public.mpesa_reversal_outbox
           WHERE errand_id = $1::uuid AND status = 'succeeded'), 0)::numeric AS amount`,
      [errand.id],
    );
        const alreadyPaid = Number(paidResult.rows[0]?.amount ?? 0);
    const inAppPaid = errand.service_payment_method === "in_app" &&
      alreadyPaid + 0.01 >= Math.max(
        0,
        Number(proposal.serviceFeeAmount) - Number(proposal.cashDueAmount ?? errand.cash_due_amount ?? 0),
      );
    proposal.status = "applied";
    proposal.paymentStatus = errand.service_payment_method === "in_app" ? (inAppPaid ? "succeeded" : "not_required") : "not_required";

    await customerClient.query(
      `UPDATE public.errands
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
           cash_due_amount = $20,
           cash_due_provider_earning_amount = $21,
           payment_status = CASE
             WHEN service_payment_method = 'cash' THEN 'unpaid'
             WHEN $22 THEN 'paid'
             ELSE 'unpaid'
           END,
           payment_method = CASE WHEN service_payment_method = 'cash' THEN 'Cash' ELSE payment_method END,
           paid_at = CASE
             WHEN service_payment_method = 'cash' THEN NULL
             WHEN $22 THEN COALESCE(paid_at, now())
             ELSE NULL
           END,
           version = version + 1,
           updated_at = now()
       WHERE id = $1::uuid`,
      [
        errand.id,
        proposal.pickupLabel,
        proposal.pickupLat,
        proposal.pickupLng,
        proposal.deliveryLabel,
        proposal.deliveryLat,
        proposal.deliveryLng,
        JSON.stringify(proposal.routeStops),
        proposal.distanceKm,
        proposal.routeDistanceMeters,
        proposal.routeDurationSeconds,
        proposal.transportFareAmount,
        proposal.serviceFeeAmount,
        proposal.distanceFeeAmount,
        proposal.commissionRate,
        proposal.commissionAmount,
        proposal.providerEarningAmount,
        JSON.stringify(proposal.transportQuoteSnapshot),
        JSON.stringify(proposal),
        Number(proposal.cashDueAmount ?? errand.cash_due_amount ?? 0),
        Number(proposal.cashDueProviderEarningAmount ?? errand.cash_due_provider_earning_amount ?? 0),
        inAppPaid,
      ],
    );
    await customerClient.query(
      `INSERT INTO public.errand_events
        (errand_id, actor_id, event_type, from_status, to_status, note, metadata)
       VALUES ($1::uuid, NULL, 'route_change_applied', $2, $2,
         'Runner approved the route change. The updated route is now active.',
         $3::jsonb)`,
      [errand.id, errand.status, JSON.stringify({ routeChangeId: proposal.id, runnerRef: auth.runner.id, stopCount: proposal.routeStops.length })],
    );

    const mPesaTargetAmount = Math.max(
      0,
      Number(proposal.serviceFeeAmount) - Number(proposal.cashDueAmount ?? errand.cash_due_amount ?? 0),
    );
    const surplusRefund = errand.service_payment_method === "in_app"
      ? Math.max(0, Math.round((alreadyPaid - mPesaTargetAmount) * 100) / 100)
      : 0;
    if (surplusRefund > 0.009) {
      const refund = await queueMpesRefund(customerClient, {
        errandId: errand.id,
        customerId: errand.customer_id,
        amount: surplusRefund,
        idempotencyPrefix: `route-reduction:${proposal.id}`,
        reason: "Runner-approved route reduction returned the excess M-PESA service fee.",
      });
      if (refund.unallocatedAmount > 0.009) {
        await customerClient.query(
          `INSERT INTO public.errand_events
            (errand_id,actor_id,event_type,from_status,to_status,note,metadata)
           VALUES ($1::uuid,NULL,'mpesa_refund_reconciliation_required',$2,$2,
             'The approved route reduction created a surplus with no reversible STK receipt for part of the amount.',$3::jsonb)`,
          [errand.id, errand.status, JSON.stringify({ routeChangeId: proposal.id, unallocatedAmount: refund.unallocatedAmount })],
        );
      }
    }

    await enqueueRunnerPayoutSync(customerClient, {
      errandId: errand.id,
      payoutAmount: Number(proposal.providerEarningAmount),
      currency: String(errand.currency || "KES"),
    });
    await runnerClient.query(
      "UPDATE public.runner_jobs SET runner_payout_amount=$2, currency=$3, updated_at=now() WHERE id=$1::uuid",
      [id, Number(proposal.providerEarningAmount), String(errand.currency || "KES")],
    );

    await customerClient.query("COMMIT");
    await runnerClient.query("COMMIT");
    after(async () => {
      const secret = process.env.CRON_SECRET?.trim();
      if (!secret) return;
      const base = process.env.APP_URL?.trim() || new URL(request.url).origin;
      await fetch(new URL("/api/internal/platform-recovery", base), {
        method: "POST",
        headers: { Authorization: `Bearer ${secret}` },
        cache: "no-store",
      }).catch((cause) => console.error("[SaMi Runner route change] Settlement recovery wake failed.", cause instanceof Error ? cause.message : "unknown"));
    });

    return NextResponse.json(
      { ok: true, action: "accepted", routeApplied: true, message: "Route change approved and the route has been updated." },
      { headers: { "Cache-Control": "no-store, private" } },
    );
  } catch (cause) {
    await customerClient?.query("ROLLBACK").catch(() => undefined);
    await runnerClient.query("ROLLBACK").catch(() => undefined);
    console.error(
      "[SaMi Runner route change] Decision failed.",
      cause instanceof Error ? cause.message : "Unknown error",
    );
    return errorResponse("The route-change decision could not be saved. Refresh the errand and try again.", 503);
  } finally {
    customerClient?.release();
    runnerClient.release();
  }
}
