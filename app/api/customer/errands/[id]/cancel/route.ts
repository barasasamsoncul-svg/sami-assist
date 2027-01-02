import { NextResponse, after } from "next/server";
import { queueAllRemainingMpesRefunds } from "@/lib/payments/mpesa/refund-queue";
import { describeRefundSummary, getErrandRefundSummary } from "@/lib/payments/mpesa/refund-summary";
import type { PoolClient } from "pg";

import { getCurrentUser } from "@/lib/auth";
import { databasePool as customerDatabasePool } from "@/lib/db";
import { databasePool as runnerDatabasePool } from "@/apps/runner/server/db";
import { enqueueVoiceCallState } from "@/lib/notifications/voice-call-state-queue";
import {
  classifyCustomerCancellationStage,
  recordCustomerCancellationReputationEvent,
} from "@/apps/runner/server/customer-reputation.mjs";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type RouteContext = {
  params: Promise<{ id: string }> | { id: string };
};

function respond(message: string, status: number) {
  return NextResponse.json(
    { error: message },
    { status, headers: { "Cache-Control": "no-store, private" } },
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validErrandId(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

async function rollback(client: PoolClient | null) {
  if (client) await client.query("ROLLBACK").catch(() => undefined);
}
async function ensurePesapalCancellationRefundReview(
  client: PoolClient,
  input: {
    errandId: string;
    customerId: string;
    publicCode: string;
    errandStatus: string;
  },
): Promise<{ required: boolean; amount: number }> {
  const result = await client.query<{
    id: string;
    amount: string | number;
  }>(
    `SELECT id::text AS id,
            amount::numeric(12,2)::text AS amount
     FROM public.payment_attempts
     WHERE errand_id = $1::uuid
       AND provider = 'pesapal'
       AND status = 'succeeded'
     ORDER BY created_at ASC, id ASC`,
    [input.errandId],
  );

  const amount = Math.round(
    result.rows.reduce((total, row) => total + Number(row.amount || 0), 0) * 100,
  ) / 100;

  if (!result.rows.length || amount <= 0.009) {
    return { required: false, amount: 0 };
  }

  const paymentAttemptIds = result.rows.map((row) => row.id);

  await client.query(
    `INSERT INTO public.errand_events
       (errand_id, actor_id, event_type, from_status, to_status, note, metadata)
     SELECT $1::uuid, $2::uuid, 'pesapal_refund_review_required',
            $3, $3,
            'Customer cancelled an errand with confirmed Pesapal funds. SaMi Support must review and arrange any applicable manual refund; automated Pesapal refunds are not available.',
            $4::jsonb
     WHERE NOT EXISTS (
       SELECT 1
       FROM public.errand_events
       WHERE errand_id = $1::uuid
         AND event_type = 'pesapal_refund_review_required'
     )`,
    [
      input.errandId,
      input.customerId,
      input.errandStatus,
      JSON.stringify({
        provider: "pesapal",
        paymentAttemptIds,
        confirmedAmount: amount,
        action: "manual_refund_review",
      }),
    ],
  );

  const money = `KES ${amount.toLocaleString("en-KE", {
    maximumFractionDigits: 2,
  })}`;

  await client.query(
    `INSERT INTO public.notifications
       (user_id, kind, title, body, href, entity_type, entity_id)
     SELECT u.id, 'payment_review',
            'Pesapal cancellation refund review',
            $1, '/admin/payments', 'errand', $2::uuid
     FROM public.users u
     WHERE u.role = 'admin'
       AND u.is_active = true
       AND NOT EXISTS (
         SELECT 1
         FROM public.notifications n
         WHERE n.user_id = u.id
           AND n.kind = 'payment_review'
           AND n.entity_type = 'errand'
           AND n.entity_id = $2::uuid
           AND n.title = 'Pesapal cancellation refund review'
       )`,
    [
      `Errand ${input.publicCode} was cancelled with ${money} in confirmed Pesapal payment(s). SaMi Support must review and arrange any applicable refund manually; automated Pesapal refunds are not available.`,
      input.errandId,
    ],
  );

  return { required: true, amount };
}

export async function POST(request: Request, context: RouteContext) {
  const user = await getCurrentUser(request).catch(() => null);
  if (!user) return respond("Authentication is required.", 401);
  if (user.role !== "customer") return respond("Customer access is required.", 403);

  const { id } = await context.params;
  if (!validErrandId(id)) return respond("Invalid errand identifier.", 400);

  const body: unknown = await request.json().catch(() => ({}));
  if (!isRecord(body)) return respond("Invalid cancellation request.", 400);
  if (body.reason !== undefined && typeof body.reason !== "string") {
    return respond("Invalid cancellation reason.", 400);
  }
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (reason.length > 1000) {
    return respond("The cancellation reason cannot exceed 1000 characters.", 400);
  }
  const cancellationReason = reason || "Cancelled by customer before pickup handoff.";

  let runnerClient: PoolClient | null = null;
  let customerClient: PoolClient | null = null;
  let runnerTransactionOpen = false;
  let customerTransactionOpen = false;
  let runnerCommitted = false;

  try {
    // Keep the same lock order as Runner stage changes and route approval:
    // Runner job first, then the corresponding Customer errand.
    runnerClient = await runnerDatabasePool().connect();
    await runnerClient.query("BEGIN");
    runnerTransactionOpen = true;

    const runnerJobResult = await runnerClient.query<{
      id: string;
      status: string;
      errand_stage: string | null;
      accepted_runner_id: string | null;
    }>(
      `SELECT id::text AS id, status, errand_stage,
              accepted_runner_id::text AS accepted_runner_id
       FROM public.runner_jobs
       WHERE customer_errand_ref = $1
       FOR UPDATE`,
      [id],
    );
    const runnerJob = runnerJobResult.rows[0] ?? null;

    customerClient = await customerDatabasePool().connect();
    await customerClient.query("BEGIN");
    customerTransactionOpen = true;

    const errandResult = await customerClient.query<{
      id: string;
      public_code: string;
      status: string;
      service_payment_method: string;
      payment_status: string;
    }>(
      `SELECT id::text AS id, public_code, status,
              service_payment_method, payment_status
       FROM public.errands
       WHERE id = $1::uuid
         AND customer_id = $2::uuid
       FOR UPDATE`,
      [id, user.id],
    );
    const errand = errandResult.rows[0];
    if (!errand) {
      await rollback(customerClient);
      customerTransactionOpen = false;
      await rollback(runnerClient);
      runnerTransactionOpen = false;
      return respond("Errand not found.", 404);
    }

    if (errand.status === "cancelled" && (!runnerJob || runnerJob.status === "cancelled")) {
      const refundSummary = await getErrandRefundSummary(customerClient, errand.id);
      const pesapalRefundReview = await ensurePesapalCancellationRefundReview(
  customerClient,
  {
    errandId: errand.id,
    customerId: user.id,
    publicCode: errand.public_code,
    errandStatus: errand.status,
  },
);
      const unallocated = await customerClient.query<{ amount: string | number }>(
        `SELECT COALESCE(SUM((metadata->>'unallocatedAmount')::numeric),0)::numeric(12,2)::text AS amount
         FROM public.errand_events
         WHERE errand_id=$1::uuid
           AND event_type='mpesa_refund_reconciliation_required'`,
        [errand.id],
      );
      const unallocatedAmount = Number(unallocated.rows[0]?.amount ?? 0);
  const refundStatus =
  unallocatedAmount > 0.009 || pesapalRefundReview.required
    ? "partial"
    : refundSummary.status;
      await customerClient.query("COMMIT");
      customerTransactionOpen = false;
      await runnerClient.query("COMMIT");
      runnerTransactionOpen = false;
      runnerCommitted = true;
      return NextResponse.json({
        ok: true,
        status: "cancelled",
        message: "This delivery is already cancelled.",
        refundReviewRequired:
          refundSummary.reviewRequired ||
          unallocatedAmount > 0.009 ||
          pesapalRefundReview.required,
        refundStatus,
        refundAmount: refundSummary.confirmedAmount,
        refundOutstandingAmount:
        refundSummary.outstandingAmount +
        unallocatedAmount +
        pesapalRefundReview.amount,
        refundMessage: [
          unallocatedAmount > 0.009
            ? describeRefundSummary(refundSummary) +
              ` ${unallocatedAmount.toLocaleString("en-KE")} KES has no matching STK receipt and needs SaMi support review.`
            : describeRefundSummary(refundSummary),
          pesapalRefundReview.required
            ? `Confirmed Pesapal payment(s) totalling KES ${pesapalRefundReview.amount.toLocaleString("en-KE", {
                maximumFractionDigits: 2,
              })} require SaMi Support review for a manual refund. Automated Pesapal refunds are not available.`
            : "",
        ].filter(Boolean).join(" "),
      }, { headers: { "Cache-Control": "no-store, private" } });
    }

    if (!["requested", "quoted", "assigned", "accepted", "in_progress"].includes(errand.status)) {
      await rollback(customerClient);
      customerTransactionOpen = false;
      await rollback(runnerClient);
      runnerTransactionOpen = false;
      return respond("This delivery can no longer be cancelled.", 409);
    }

    let cancellationStage: "offered" | "accepted" | "in_progress" = "offered";
    let runnerId: string | null = null;
    if (runnerJob && runnerJob.status !== "cancelled") {
      const stageClassification = classifyCustomerCancellationStage(runnerJob);
      if (!stageClassification?.allowed) {
        await rollback(customerClient);
        customerTransactionOpen = false;
        await rollback(runnerClient);
        runnerTransactionOpen = false;
        return respond(
          "This delivery can only be cancelled before the Runner verifies pickup. The item may already be with the Runner; contact SaMi support to arrange a return.",
          409,
        );
      }
      cancellationStage = stageClassification.stage;
      runnerId = stageClassification.runnerId;

      if (runnerId) {
        const pickupVerification = await customerClient.query<{
          pickup_verified_at: string | null;
          pickup_verified_runner_ref: string | null;
        }>(
          `SELECT pickup_verified_at::text, pickup_verified_runner_ref::text
           FROM public.customer_errand_verification_codes
           WHERE errand_id = $1::uuid
           LIMIT 1`,
          [errand.id],
        );
        const verified = pickupVerification.rows[0];
        if (verified?.pickup_verified_at) {
          await rollback(customerClient);
          customerTransactionOpen = false;
          await rollback(runnerClient);
          runnerTransactionOpen = false;
          return respond(
            "Pickup has already been verified. This delivery cannot be cancelled in the app; contact SaMi support to arrange a return.",
            409,
          );
        }
      }

      const endedCalls = await runnerClient.query<{ id: string }>(
        `UPDATE public.runner_job_voice_calls
         SET status = 'ended',
             ended_at = COALESCE(ended_at, now()),
             updated_at = now()
         WHERE job_id = $1::uuid
           AND status IN ('ringing', 'active')
         RETURNING id::text AS id`,
        [runnerJob.id],
      );
      for (const call of endedCalls.rows) {
        await enqueueVoiceCallState(call.id, "ended", () =>
          runnerClient!.query(
            `INSERT INTO public.runner_job_voice_call_state_outbox (call_id, status)
             VALUES ($1::uuid, 'ended')
             ON CONFLICT (call_id, status) DO NOTHING`,
            [call.id],
          ),
        );
      }

      await runnerClient.query(
        `UPDATE public.runner_jobs
         SET status = 'cancelled',
             cancelled_at = COALESCE(cancelled_at, now()),
             updated_at = now()
         WHERE id = $1::uuid
           AND status IN ('offered', 'accepted', 'in_progress')`,
        [runnerJob.id],
      );
      await runnerClient.query(
        `UPDATE public.runner_dispatch_state
         SET dispatch_status = 'cancelled',
             current_runner_id = NULL,
             next_attempt_at = NULL,
             exhausted_at = NULL,
             updated_at = now()
         WHERE job_id = $1::uuid`,
        [runnerJob.id],
      );
      await runnerClient.query(
        `UPDATE public.runner_job_offers
         SET offer_status = 'withdrawn',
             responded_at = COALESCE(responded_at, now())
         WHERE job_id = $1::uuid
           AND offer_status = 'offered'`,
        [runnerJob.id],
      );
      await runnerClient.query(
        `INSERT INTO public.runner_job_events
           (job_id, event_type, from_status, to_status, note)
         VALUES ($1::uuid, 'customer_cancelled', $2, 'cancelled', $3)`,
        [
          runnerJob.id,
          runnerJob.status,
          "Customer cancelled the delivery before pickup verification.",
        ],
      );
      const existingCancellation = await runnerClient.query(
        `SELECT id FROM public.runner_job_cancellations
         WHERE job_id = $1::uuid
           AND cancelled_by = 'customer'
           AND reason_code = 'customer_cancelled_before_pickup'
         LIMIT 1`,
        [runnerJob.id],
      );
      if (!existingCancellation.rows[0]) {
        await runnerClient.query(
          `INSERT INTO public.runner_job_cancellations
             (job_id, customer_errand_ref, runner_id, cancelled_by,
              cancellation_stage, reason_code, reason)
           VALUES ($1::uuid, $2, $3::uuid, 'customer', $4,
                   'customer_cancelled_before_pickup', $5)`,
          [runnerJob.id, errand.id, runnerId, cancellationStage, cancellationReason],
        );
      }

      if (runnerId) {
        await runnerClient.query(
          `INSERT INTO public.runner_presence_locations
             (runner_id, latitude, longitude, accuracy_meters,
              heading_degrees, speed_meters_per_second, captured_at)
           SELECT runner_id, latitude, longitude, accuracy_meters,
                  heading_degrees, speed_meters_per_second, captured_at
           FROM public.runner_live_locations
           WHERE runner_id = $1::uuid
             AND job_id = $2::uuid
             AND captured_at >= now() - interval '90 seconds'
           ON CONFLICT (runner_id)
           DO UPDATE SET
             latitude = EXCLUDED.latitude,
             longitude = EXCLUDED.longitude,
             accuracy_meters = EXCLUDED.accuracy_meters,
             heading_degrees = EXCLUDED.heading_degrees,
             speed_meters_per_second = EXCLUDED.speed_meters_per_second,
             captured_at = EXCLUDED.captured_at`,
          [runnerId, runnerJob.id],
        );
        await runnerClient.query(
          `DELETE FROM public.runner_live_locations
           WHERE runner_id = $1::uuid AND job_id = $2::uuid`,
          [runnerId, runnerJob.id],
        );
        await runnerClient.query(
          `UPDATE public.runner_availability AS v
           SET is_online = true, last_heartbeat_at = now(), updated_at = now()
           FROM public.runner_accounts AS a
           WHERE v.runner_id = $1::uuid
             AND a.id = v.runner_id
             AND a.account_status = 'active'
             AND a.verification_status = 'approved'`,
          [runnerId],
        );
      }
    } else if (runnerJob && runnerJob.status === "cancelled") {
      // A prior attempt may have committed the Runner transaction but failed
      // before the Customer transaction. Recover the original accepted stage
      // only from a persisted Customer cancellation record.
      const priorCustomerCancellation = await runnerClient.query<{
        runner_id: string | null;
        cancellation_stage: string;
      }>(
        `SELECT runner_id::text AS runner_id, cancellation_stage
         FROM public.runner_job_cancellations
         WHERE job_id = $1::uuid
           AND cancelled_by = 'customer'
           AND reason_code = 'customer_cancelled_before_pickup'
         ORDER BY created_at DESC
         LIMIT 1`,
        [runnerJob.id],
      );
      const priorCancellation = priorCustomerCancellation.rows[0];
      if (priorCancellation?.cancellation_stage === "accepted") {
        cancellationStage = "accepted";
        runnerId = priorCancellation.runner_id ?? runnerJob.accepted_runner_id;
      } else if (priorCancellation?.cancellation_stage === "in_progress") {
        cancellationStage = "in_progress";
        runnerId = priorCancellation.runner_id ?? runnerJob.accepted_runner_id;
      }
    } else if (!runnerJob && !["requested", "quoted"].includes(errand.status)) {
      await rollback(customerClient);
      customerTransactionOpen = false;
      await rollback(runnerClient);
      runnerTransactionOpen = false;
      return respond("The Runner assignment could not be verified. Refresh the delivery and try again.", 409);
    }

    const updated = await customerClient.query(
      `UPDATE public.errands
       SET status = 'cancelled',
           cancellation_reason = $3,
           version = version + 1,
           updated_at = now()
       WHERE id = $1::uuid
         AND customer_id = $2::uuid
         AND status IN ('requested', 'quoted', 'assigned', 'accepted', 'in_progress')
       RETURNING id::text AS id`,
      [errand.id, user.id, cancellationReason],
    );
    if (!updated.rows[0]) {
      await rollback(customerClient);
      customerTransactionOpen = false;
      await rollback(runnerClient);
      runnerTransactionOpen = false;
      return respond("The delivery could not be cancelled because its status changed.", 409);
    }

    const reputationUpdate = await recordCustomerCancellationReputationEvent(runnerClient, {
      customerRef: user.id,
      errandId: errand.id,
      publicCode: errand.public_code,
      runnerJobId: runnerJob?.id ?? null,
      cancellationStage,
      acceptedRunnerId: runnerId,
      reason: cancellationReason,
      createdBy: user.id,
    });
    const cancellationPenaltyEligible = reputationUpdate.penaltyEligible;

    let refundQueued = false;
    let refundUnallocatedAmount = 0;
    if (errand.service_payment_method === "in_app") {
      const queued = await queueAllRemainingMpesRefunds(customerClient, {
        errandId: errand.id,
        customerId: user.id,
        idempotencyPrefix: `cancellation:${errand.id}`,
        reason: "Customer cancelled the errand; return all remaining M-PESA service-fee payments.",
      });
      refundQueued = queued.queuedCount > 0;
      refundUnallocatedAmount = queued.unallocatedAmount;
      if (refundUnallocatedAmount > 0.009) {
        await customerClient.query(
          `INSERT INTO public.errand_events
            (errand_id,actor_id,event_type,from_status,to_status,note,metadata)
           VALUES ($1::uuid,$2::uuid,'mpesa_refund_reconciliation_required',$3,$3,
             'Some paid M-PESA amount has no reversible STK receipt and needs operations review.',$4::jsonb)`,
          [
            errand.id,
            user.id,
            errand.status,
            JSON.stringify({ unallocatedAmount: refundUnallocatedAmount }),
          ],
        );
      }
    }

        const pesapalRefundReview = await ensurePesapalCancellationRefundReview(
      customerClient,
      {
        errandId: errand.id,
        customerId: user.id,
        publicCode: errand.public_code,
        errandStatus: errand.status,
      },
    );

    await customerClient.query(
      `INSERT INTO public.errand_events
         (errand_id, actor_id, event_type, from_status, to_status, note, metadata)
       VALUES ($1::uuid, $2::uuid, 'customer_cancelled', $3, 'cancelled', $4, $5::jsonb)`,
      [
        errand.id,
        user.id,
        errand.status,
        cancellationReason,
        JSON.stringify({
          source: "customer_app",
          publicCode: errand.public_code,
          runnerJobId: runnerJob?.id ?? null,
          runnerRef: runnerId,
          cancellationStage,
          customerReputationPenaltyEligible: cancellationPenaltyEligible,
          pickupVerified: false,
          refundReviewRequired:
            (errand.service_payment_method === "in_app" &&
              errand.payment_status === "paid") ||
            refundUnallocatedAmount > 0.009 ||
            pesapalRefundReview.required,
          pesapalRefundReviewRequired: pesapalRefundReview.required,
          pesapalRefundReviewAmount: pesapalRefundReview.amount,
        }),
      ],
    );
    await customerClient.query(
      `UPDATE public.customer_runner_dispatch_outbox
       SET status = 'pending', available_at = now(), locked_until = NULL,
           last_error = NULL, updated_at = now()
       WHERE errand_id = $1::uuid`,
      [errand.id],
    );

    // Commit the Runner cancellation first. If the Customer commit must be
    // retried, the cancelled Runner job makes the retry idempotent.
    await runnerClient.query("COMMIT");
    runnerTransactionOpen = false;
    runnerCommitted = true;
    await customerClient.query("COMMIT");
    customerTransactionOpen = false;

    if (refundQueued) {
      after(async () => {
        const secret = process.env.CRON_SECRET?.trim();
        if (!secret) return;
        const base = process.env.APP_URL?.trim() || new URL(request.url).origin;
        await fetch(new URL("/api/internal/mpesa-reversal-recovery", base), {
          method: "POST",
          headers: { Authorization: `Bearer ${secret}` },
          cache: "no-store",
        }).catch((cause) => console.error("[SaMi cancellation] M-PESA reversal wake failed.", cause instanceof Error ? cause.message : "unknown"));
      });
    }

    const dispatchSecret = process.env.CRON_SECRET?.trim();
    if (dispatchSecret) {
      const dispatchBaseUrl = process.env.APP_URL?.trim() || new URL(request.url).origin;
      void fetch(new URL("/api/internal/runner-dispatch", dispatchBaseUrl), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + dispatchSecret },
        body: JSON.stringify({ errandId: errand.id }),
        cache: "no-store",
      }).catch((wakeError) => console.error(
        "[SaMi cancellation] Runner dispatch reconciliation wake failed.",
        wakeError instanceof Error ? wakeError.message : "Unknown error",
      ));
    }

    const refundSummary = await getErrandRefundSummary(customerClient, errand.id);
const refundStatus =
  refundUnallocatedAmount > 0.009 || pesapalRefundReview.required
    ? "partial"
    : refundSummary.status;
    return NextResponse.json({
      ok: true,
      status: "cancelled",
      message: "Your delivery has been cancelled.",
      refundReviewRequired:
      refundSummary.reviewRequired ||
      refundUnallocatedAmount > 0.009 ||
      pesapalRefundReview.required,
      refundStatus,
      refundAmount: refundSummary.confirmedAmount,
      refundOutstandingAmount:
      refundSummary.outstandingAmount +
      refundUnallocatedAmount +
      pesapalRefundReview.amount,
      refundMessage: [
        refundUnallocatedAmount > 0.009
          ? describeRefundSummary(refundSummary) +
            ` ${refundUnallocatedAmount.toLocaleString("en-KE")} KES has no matching STK receipt and needs SaMi support review.`
          : describeRefundSummary(refundSummary),
        pesapalRefundReview.required
          ? `Confirmed Pesapal payment(s) totalling KES ${pesapalRefundReview.amount.toLocaleString("en-KE", {
              maximumFractionDigits: 2,
            })} require SaMi Support review for a manual refund. Automated Pesapal refunds are not available.`
          : "",
      ].filter(Boolean).join(" "),
    }, { headers: { "Cache-Control": "no-store, private" } });
  } catch (cause) {
    if (customerTransactionOpen) await rollback(customerClient);
    if (runnerTransactionOpen) await rollback(runnerClient);
    console.error(
      "[Customer errand cancellation]",
      cause instanceof Error ? cause.message : "Unknown error",
      { runnerCommitted },
    );
    return respond(
      "Your delivery could not be cancelled. Refresh and try again.",
      503,
    );
  } finally {
    customerClient?.release();
    runnerClient?.release();
  }
}
