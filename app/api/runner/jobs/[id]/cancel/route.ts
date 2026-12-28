import { NextResponse, after } from "next/server";
import type { PoolClient } from "pg";

import { authenticateRunner } from "@/apps/runner/server/auth";
import { databasePool as runnerDatabasePool } from "@/apps/runner/server/db";
import { databasePool as customerDatabasePool } from "@/lib/db";
import { queueAllRemainingMpesRefunds } from "@/lib/payments/mpesa/refund-queue";
import {
  describeRefundSummary,
  getErrandRefundSummary,
} from "@/lib/payments/mpesa/refund-summary";
import { enqueueVoiceCallState } from "@/lib/notifications/voice-call-state-queue";
import { isRunnerCancellationRetry } from "@/apps/runner/server/reputation-performance-metrics.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type RouteContext = {
  params: Promise<{ id: string }> | { id: string };
};

function response(body: object, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store, private" },
  });
}

function validUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

async function rollback(client: PoolClient | null) {
  if (client) await client.query("ROLLBACK").catch(() => undefined);
}

export async function POST(request: Request, context: RouteContext) {
  const auth = await authenticateRunner(request);
  if (auth.response) return auth.response;

  const { id } = await context.params;
  if (!validUuid(id)) return response({ ok: false, error: "Invalid errand identifier." }, 400);

  const body: unknown = await request.json().catch(() => ({}));
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return response({ ok: false, error: "Invalid cancellation request." }, 400);
  }
  const suppliedReason = (body as Record<string, unknown>).reason;
  if (suppliedReason !== undefined && typeof suppliedReason !== "string") {
    return response({ ok: false, error: "Invalid cancellation reason." }, 400);
  }
  const reason = typeof suppliedReason === "string" ? suppliedReason.trim() : "";
  if (reason.length > 1000) {
    return response({ ok: false, error: "The cancellation reason cannot exceed 1,000 characters." }, 400);
  }
  const cancellationReason = reason || "Runner cancelled the errand before pickup verification.";

  let runnerClient: PoolClient | null = null;
  let customerClient: PoolClient | null = null;
  let runnerTransactionOpen = false;
  let customerTransactionOpen = false;
  let runnerCommitted = false;

  try {
    // Keep the same Runner -> Customer lock order as the Customer cancellation
    // and Runner stage-transition routes.
    runnerClient = await runnerDatabasePool().connect();
    await runnerClient.query("BEGIN");
    runnerTransactionOpen = true;

    const jobResult = await runnerClient.query<{
      id: string;
      customer_errand_ref: string;
      public_code: string;
      status: string;
      errand_stage: string;
    }>(
      `SELECT
         id::text AS id,
         customer_errand_ref,
         public_code,
         status,
         errand_stage
       FROM public.runner_jobs
       WHERE id = $1::uuid
         AND accepted_runner_id = $2::uuid
       FOR UPDATE`,
      [id, auth.runner.id],
    );
    const job = jobResult.rows[0];

    if (!job) {
      await rollback(runnerClient);
      runnerTransactionOpen = false;
      return response({ ok: false, error: "This errand is not assigned to your Runner account." }, 404);
    }

    // A Runner-side commit can succeed while the Customer-side commit fails.
    // Only a persisted Runner cancellation record authorizes retry recovery.
    const priorCancellationResult = await runnerClient.query<{
      cancellation_stage: string;
      reason: string;
    }>(
      `SELECT cancellation_stage, reason
       FROM public.runner_job_cancellations
       WHERE job_id = $1::uuid
         AND runner_id = $2::uuid
         AND cancelled_by = 'runner'
         AND reason_code = 'runner_cancelled_before_pickup'
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [job.id, auth.runner.id],
    );
    const priorCancellation = priorCancellationResult.rows[0] ?? null;
    const isRecovery = isRunnerCancellationRetry(job.status, priorCancellation);

    if (job.status === "cancelled" && !isRecovery) {
      await rollback(runnerClient);
      runnerTransactionOpen = false;
      return response({ ok: false, error: "This errand was cancelled by another process and cannot be recovered as a Runner cancellation." }, 409);
    }

    if (
      !isRecovery &&
      !(
        (job.status === "accepted" && job.errand_stage === "accepted") ||
        (job.status === "in_progress" && ["pickup_en_route", "pickup_arrived"].includes(job.errand_stage))
      )
    ) {
      await rollback(runnerClient);
      runnerTransactionOpen = false;
      return response({
        ok: false,
        error: "A Runner can cancel an accepted errand only before pickup verification. Contact SaMi Support if the item has already been collected.",
      }, 409);
    }

    customerClient = await customerDatabasePool().connect();
    await customerClient.query("BEGIN");
    customerTransactionOpen = true;

    const errandResult = await customerClient.query<{
      id: string;
      customer_id: string;
      public_code: string;
      status: string;
      service_payment_method: string;
      payment_status: string;
    }>(
      `SELECT
         id::text AS id,
         customer_id::text AS customer_id,
         public_code,
         status,
         service_payment_method,
         payment_status
       FROM public.errands
       WHERE id = $1::uuid
       FOR UPDATE`,
      [job.customer_errand_ref],
    );
    const errand = errandResult.rows[0];

    if (
      !errand ||
      (!["assigned", "accepted", "in_progress"].includes(errand.status) &&
        !(isRecovery && errand.status === "cancelled"))
    ) {
      await rollback(customerClient);
      customerTransactionOpen = false;
      await rollback(runnerClient);
      runnerTransactionOpen = false;
      return response({ ok: false, error: "The Customer errand is no longer eligible for Runner cancellation." }, 409);
    }

    const verificationResult = await customerClient.query<{
      pickup_verified_at: string | null;
      pickup_verified_runner_ref: string | null;
    }>(
      `SELECT
         pickup_verified_at::text,
         pickup_verified_runner_ref::text
       FROM public.customer_errand_verification_codes
       WHERE errand_id = $1::uuid
       LIMIT 1`,
      [errand.id],
    );
    if (verificationResult.rows[0]?.pickup_verified_at) {
      await rollback(customerClient);
      customerTransactionOpen = false;
      await rollback(runnerClient);
      runnerTransactionOpen = false;
      return response({
        ok: false,
        error: "Pickup has already been verified. Contact SaMi Support to arrange a safe return.",
      }, 409);
    }

    const cancellationStage = isRecovery
      ? (priorCancellation!.cancellation_stage as "accepted" | "in_progress")
      : job.status === "accepted" ? "accepted" : "in_progress";

    if (!isRecovery) {
    const endedCalls = await runnerClient.query<{ id: string }>(
      `UPDATE public.runner_job_voice_calls
       SET status = 'ended',
           ended_at = COALESCE(ended_at, now()),
           updated_at = now()
       WHERE job_id = $1::uuid
         AND status IN ('ringing', 'active')
       RETURNING id::text AS id`,
      [job.id],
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

    const cancelledJob = await runnerClient.query(
      `UPDATE public.runner_jobs
       SET status = 'cancelled',
           cancelled_at = COALESCE(cancelled_at, now()),
           updated_at = now()
       WHERE id = $1::uuid
         AND accepted_runner_id = $2::uuid
         AND status IN ('accepted', 'in_progress')
       RETURNING id`,
      [job.id, auth.runner.id],
    );
    if (!cancelledJob.rows[0]) {
      await rollback(customerClient);
      customerTransactionOpen = false;
      await rollback(runnerClient);
      runnerTransactionOpen = false;
      return response({ ok: false, error: "The errand changed while cancellation was being processed. Refresh and try again." }, 409);
    }

    await runnerClient.query(
      `UPDATE public.runner_dispatch_state
       SET dispatch_status = 'cancelled',
           current_runner_id = NULL,
           next_attempt_at = NULL,
           exhausted_at = NULL,
           updated_at = now()
       WHERE job_id = $1::uuid`,
      [job.id],
    );

    // Preserve the accepted offer as an acceptance outcome. Only an offer
    // still awaiting a decision is withdrawn.
    await runnerClient.query(
      `UPDATE public.runner_job_offers
       SET offer_status = 'withdrawn',
           responded_at = COALESCE(responded_at, now())
       WHERE job_id = $1::uuid
         AND offer_status = 'offered'`,
      [job.id],
    );

    await runnerClient.query(
      `INSERT INTO public.runner_job_cancellations (
         job_id,
         customer_errand_ref,
         runner_id,
         cancelled_by,
         cancellation_stage,
         reason_code,
         reason
       )
       VALUES (
         $1::uuid,
         $2,
         $3::uuid,
         'runner',
         $4,
         'runner_cancelled_before_pickup',
         $5
       )`,
      [job.id, errand.id, auth.runner.id, cancellationStage, cancellationReason],
    );

    await runnerClient.query(
      `INSERT INTO public.runner_job_events (
         job_id,
         runner_id,
         event_type,
         from_status,
         to_status,
         note,
         metadata
       )
       VALUES (
         $1::uuid,
         $2::uuid,
         'runner_cancelled',
         $3,
         'cancelled',
         $4,
         $5::jsonb
       )`,
      [
        job.id,
        auth.runner.id,
        job.status,
        cancellationReason,
        JSON.stringify({
          source: "runner_app",
          cancellationStage,
          pickupVerified: false,
          reputationRatingDeduction: 0,
        }),
      ],
    );

    await runnerClient.query(
      `INSERT INTO public.runner_presence_locations (
         runner_id, latitude, longitude, accuracy_meters,
         heading_degrees, speed_meters_per_second, captured_at
       )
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
      [auth.runner.id, job.id],
    );
    await runnerClient.query(
      `DELETE FROM public.runner_live_locations
       WHERE runner_id = $1::uuid AND job_id = $2::uuid`,
      [auth.runner.id, job.id],
    );
    await runnerClient.query(
      `UPDATE public.runner_availability AS v
       SET is_online = true,
           last_heartbeat_at = now(),
           updated_at = now()
       FROM public.runner_accounts AS a
       WHERE v.runner_id = $1::uuid
         AND a.id = v.runner_id
         AND a.account_status = 'active'
         AND a.verification_status = 'approved'`,
      [auth.runner.id],
    );
    } // The Runner-side state is already committed during a recovery retry.

    let updatedErrandRows: Array<{ id: string }> = [];
    if (errand.status !== "cancelled") {
      const updatedErrand = await customerClient.query(
      `UPDATE public.errands
       SET status = 'cancelled',
           cancellation_reason = $3,
           version = version + 1,
           updated_at = now()
       WHERE id = $1::uuid
         AND customer_id = $2::uuid
         AND status IN ('assigned', 'accepted', 'in_progress')
       RETURNING id`,
      [errand.id, errand.customer_id, isRecovery ? priorCancellation!.reason : cancellationReason],
      );
      updatedErrandRows = updatedErrand.rows;
    } else {
      updatedErrandRows = [{ id: errand.id }];
    }
    if (!updatedErrandRows[0]) {
      await rollback(customerClient);
      customerTransactionOpen = false;
      await rollback(runnerClient);
      runnerTransactionOpen = false;
      return response({ ok: false, error: "The Customer errand changed before cancellation could complete." }, 409);
    }

    let refundQueued = false;
    let refundUnallocatedAmount = 0;
    if (errand.service_payment_method === "in_app") {
      const queued = await queueAllRemainingMpesRefunds(customerClient, {
        errandId: errand.id,
        customerId: errand.customer_id,
        idempotencyPrefix: `runner-cancellation:${errand.id}`,
        reason: "Runner cancelled before pickup; return any remaining M-PESA service-fee payments.",
      });
      refundQueued = queued.queuedCount > 0;
      refundUnallocatedAmount = queued.unallocatedAmount;

      if (refundUnallocatedAmount > 0.009) {
        await customerClient.query(
          `INSERT INTO public.errand_events (
             errand_id, actor_id, event_type, from_status, to_status, note, metadata
           )
           VALUES (
             $1::uuid, NULL, 'mpesa_refund_reconciliation_required', $2, $2,
             'Some paid M-PESA amount has no reversible STK receipt and needs operations review.',
             $3::jsonb
           )`,
          [
            errand.id,
            errand.status,
            JSON.stringify({ unallocatedAmount: refundUnallocatedAmount, source: "runner_cancelled" }),
          ],
        );
      }
    }

    if (!isRecovery || errand.status !== "cancelled") {
      await customerClient.query(
        `INSERT INTO public.errand_events (
           errand_id, actor_id, event_type, from_status, to_status, note, metadata
         )
         SELECT $1::uuid, NULL, 'runner_cancelled', $2, 'cancelled', $3, $4::jsonb
         WHERE NOT EXISTS (
           SELECT 1 FROM public.errand_events
           WHERE errand_id = $1::uuid
             AND event_type = 'runner_cancelled'
             AND metadata->>'runnerJobId' = $5
         )`,
        [
          errand.id,
          errand.status,
          isRecovery ? priorCancellation!.reason : cancellationReason,
          JSON.stringify({
            source: "runner_app",
            runnerRef: auth.runner.id,
            runnerJobId: job.id,
            cancellationStage,
            pickupVerified: false,
            customerReputationDeduction: 0,
          }),
          job.id,
        ],
      );
    }

    await customerClient.query(
      `UPDATE public.customer_runner_dispatch_outbox
       SET status = 'delivered',
           locked_until = NULL,
           last_error = NULL,
           updated_at = now()
       WHERE errand_id = $1::uuid`,
      [errand.id],
    );

    // Commit the Runner state first, matching the established two-database
    // cancellation transaction order used by the Customer cancellation API.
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
        }).catch((cause) => console.error(
          "[SaMi Runner cancellation] M-PESA reversal wake failed.",
          cause instanceof Error ? cause.message : "unknown error",
        ));
      });
    }

    const refundSummary = await getErrandRefundSummary(customerClient, errand.id);
    return response({
      ok: true,
      status: "cancelled",
      message: "The errand has been cancelled. Your account is available for another incoming errand.",
      cancellationRateAffected: true,
      ratingDeduction: 0,
      refundReviewRequired: refundSummary.reviewRequired || refundUnallocatedAmount > 0.009,
      refundStatus: refundUnallocatedAmount > 0.009 ? "partial" : refundSummary.status,
      refundAmount: refundSummary.confirmedAmount,
      refundOutstandingAmount: refundSummary.outstandingAmount + refundUnallocatedAmount,
      refundMessage: refundUnallocatedAmount > 0.009
        ? describeRefundSummary(refundSummary) + ` ${refundUnallocatedAmount.toLocaleString("en-KE")} KES has no matching STK receipt and needs SaMi support review.`
        : describeRefundSummary(refundSummary),
    });
  } catch (cause) {
    if (customerTransactionOpen) await rollback(customerClient);
    if (runnerTransactionOpen) await rollback(runnerClient);
    console.error(
      "[SaMi Runner errand cancellation]",
      cause instanceof Error ? cause.message : "Unknown error",
      { runnerCommitted },
    );
    return response({ ok: false, error: "The errand could not be cancelled. Refresh and try again." }, 503);
  } finally {
    customerClient?.release();
    runnerClient?.release();
  }
}
