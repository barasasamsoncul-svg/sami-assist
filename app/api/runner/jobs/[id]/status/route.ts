import { NextResponse } from "next/server";

import type { PoolClient } from "pg";
import { databasePool as customerDatabasePool, query as customerQuery } from "@/lib/db";
import { authenticateRunner } from "@/apps/runner/server/auth";
import { databasePool } from "@/apps/runner/server/db";
import { scheduleRunnerIntegrationWake } from "@/apps/runner/server/integration-wake";
import { enqueueVoiceCallState } from "@/lib/notifications/voice-call-state-queue";
import {
  errorResponse,
  isRecord,
} from "@/apps/runner/server/http";
import { applyCustomerReputationEvent, customerRatingDelta, getCustomerReputationPolicy } from "@/apps/runner/server/customer-reputation.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ id: string }> | { id: string };
};

type ErrandAction =
  | "start"
  | "arrived"
  | "start_delivery"
  | "submit_completion";

type Transition = {
  fromStatus: string;
  fromStage: string;
  toStatus: string;
  toStage: string;
  event: string;
  note: string;
  message: string;
};

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function resolveTransition(
  action: ErrandAction,
  currentStatus: string,
  currentStage: string,
): Transition | null {
  if (
    action === "start" &&
    currentStatus === "accepted" &&
    currentStage === "accepted"
  ) {
    return {
      fromStatus: "accepted",
      fromStage: "accepted",
      toStatus: "in_progress",
      toStage: "pickup_en_route",
      event: "runner_started_to_pickup",
      note: "Runner started travelling to the pickup location.",
      message: "Pickup journey started.",
    };
  }

  if (
    action === "arrived" &&
    currentStatus === "in_progress" &&
    currentStage === "pickup_en_route"
  ) {
    return {
      fromStatus: "in_progress",
      fromStage: "pickup_en_route",
      toStatus: "in_progress",
      toStage: "pickup_arrived",
      event: "runner_arrived_at_pickup",
      note: "Runner arrived at the pickup location. Waiting time started.",
      message: "Pickup arrival recorded. Waiting time has started.",
    };
  }

  if (
    action === "start_delivery" &&
    currentStatus === "in_progress" &&
    currentStage === "pickup_arrived"
  ) {
    return {
      fromStatus: "in_progress",
      fromStage: "pickup_arrived",
      toStatus: "in_progress",
      toStage: "delivery_in_progress",
      event: "runner_started_delivery",
      note: "Runner started delivery to the customer.",
      message: "Delivery started.",
    };
  }

  // The same ARRIVED action handles arrival at the destination.
  if (
    action === "arrived" &&
    currentStatus === "in_progress" &&
    currentStage === "delivery_in_progress"
  ) {
    return {
      fromStatus: "in_progress",
      fromStage: "delivery_in_progress",
      toStatus: "in_progress",
      toStage: "delivery_arrived",
      event: "runner_arrived_at_destination",
      note: "Runner arrived at the destination. Destination waiting time started.",
      message: "Destination arrival recorded. Waiting time has started.",
    };
  }

  // Runner completion is final for the Runner side.
  // Customer confirmation or dispute remains a separate Customer action.
  if (
    action === "submit_completion" &&
    currentStatus === "in_progress" &&
    currentStage === "delivery_arrived"
  ) {
    return {
      fromStatus: "in_progress",
      fromStage: "delivery_arrived",
      toStatus: "completed",
      toStage: "delivery_arrived",
      event: "runner_submitted_completion",
      note:
        "Runner completed the errand after payment verification and Customer rating. Awaiting Customer confirmation.",
      message:
       "Errand completed successfully. You are back online and ready for another errand.",
    };
  }

  return null;
}

export async function POST(
  request: Request,
  context: RouteContext,
) {
  const auth = await authenticateRunner(request);

  if (auth.response) {
    return auth.response;
  }

  const { id } = await context.params;

  if (!isUuid(id)) {
    return errorResponse("Invalid errand identifier.");
  }

  const body: unknown = await request.json().catch(() => null);

  if (
    !isRecord(body) ||
    typeof body.action !== "string" ||
    ![
      "start",
      "arrived",
      "start_delivery",
      "submit_completion",
    ].includes(body.action)
  ) {
    return errorResponse("Choose a valid errand action.");
  }

  const action = body.action as ErrandAction;

  let ratingScore: number | null = null;
  let ratingReasonId: string | null = null;
  let ratingReasonLabel: string | null = null;

  /*
   * Completion always requires a valid Customer rating.
   * A reason is required only for one- and two-star ratings.
   */
  if (action === "submit_completion") {
    if (!isRecord(body.rating)) {
      return errorResponse("Customer rating details are required.");
    }

    const score = body.rating.score;
    const reasonId = body.rating.reasonId;

    if (
      typeof score !== "number" ||
      !Number.isInteger(score) ||
      score < 1 ||
      score > 5
    ) {
      return errorResponse("Choose a customer rating from 1 to 5.");
    }

    ratingScore = score;

    if (score < 3) {
      if (
        typeof reasonId !== "string" ||
        !isUuid(reasonId)
      ) {
        return errorResponse(
          "Select a reason for ratings below 3 stars.",
        );
      }

      ratingReasonId = reasonId;
    } else if (
      reasonId !== null &&
      reasonId !== undefined
    ) {
      return errorResponse(
        "A reason is only required for ratings below 3 stars.",
      );
    }
  } else if (body.rating !== undefined) {
    return errorResponse(
      "Rating can only be submitted with completion.",
    );
  }

  const client = await databasePool().connect();

  let customerErrandRef = "";
  let customerGuardClient: PoolClient | null = null;
  let customerGuardTransactionOpen = false;

  const releaseCustomerGuard = async () => {
    if (!customerGuardClient || !customerGuardTransactionOpen) return;
    await customerGuardClient.query("ROLLBACK");
    customerGuardTransactionOpen = false;
  };

  let completionPayment: {
    payment_status: string;
    service_payment_method: string;
    service_fee_amount: number | string;
    provider_earning_amount: number | string;
    cash_due_amount: number | string | null;
    cash_due_provider_earning_amount: number | string | null;
    currency: string | null;
  } | null = null;

  const endedVoiceCalls: Array<{
    id: string;
    job_id: string;
    customer_errand_ref: string;
    customer_id: string;
    runner_id: string;
    caller_type: "customer" | "runner";
    caller_ref: string;
  }> = [];

  try {
    await client.query("BEGIN");

    const result = await client.query<{
      customer_errand_ref: string;
      public_code: string;
      status: string;
      errand_stage: string;
      route_stop_index: number;
      runner_payout_amount: number | string | null;
      currency: string;
    }>(
      `SELECT
         customer_errand_ref,
         public_code,
         status,
         errand_stage,
         route_stop_index,
         runner_payout_amount,
         currency
       FROM public.runner_jobs
       WHERE id = $1
         AND accepted_runner_id = $2
       FOR UPDATE`,
      [id, auth.runner.id],
    );

    const job = result.rows[0];

    if (!job) {
      await client.query("ROLLBACK");

      return errorResponse("Errand not found.", 404);
    }

    customerErrandRef = job.customer_errand_ref;

    // A pending route change must be resolved before the Runner confirms
    // pickup arrival. Otherwise delivery could start on the old route while
    // the Customer is still waiting for approval or an M-PESA charge.
    if (
      (action === "start" &&
        job.status === "accepted" &&
        job.errand_stage === "accepted") ||
      (action === "arrived" &&
        job.status === "in_progress" &&
        job.errand_stage === "pickup_en_route") ||
      (action === "start_delivery" &&
        job.errand_stage === "pickup_arrived") ||
      (action === "arrived" &&
        job.status === "in_progress" &&
        job.errand_stage === "delivery_in_progress")
    ) {
      // The Runner job is already locked above. Lock the matching Customer
      // errand in the same Runner -> Customer order used by route-change
      // approval. Keep this lock until the Runner transition commits so a
      // Customer PATCH cannot save a proposal between our check and update.
      customerGuardClient = await customerDatabasePool().connect();
      await customerGuardClient.query("BEGIN");
      customerGuardTransactionOpen = true;
      const routeChangeResult = await customerGuardClient.query<{
        pending_route_change: Record<string, unknown> | null;
      }>(
        "SELECT pending_route_change FROM public.errands WHERE id = $1::uuid FOR UPDATE",
        [job.customer_errand_ref],
      );
      if (!routeChangeResult.rows[0]) {
        await releaseCustomerGuard();
        await client.query("ROLLBACK");
        return errorResponse("The Customer errand could not be verified.", 409);
      }
      const pendingRouteChange = routeChangeResult.rows[0]?.pending_route_change;
      const pendingRouteChangeStatus =
        pendingRouteChange && typeof pendingRouteChange === "object"
          ? String(pendingRouteChange.status || "")
          : "";

      if (["awaiting_runner", "awaiting_payment"].includes(pendingRouteChangeStatus)) {
        await releaseCustomerGuard();
        await client.query("ROLLBACK");
        return errorResponse(
          pendingRouteChangeStatus === "awaiting_runner"
            ? action === "start"
              ? "Review the Customer's requested stop addition before starting the pickup journey."
              : action === "start_delivery"
                ? "Review the Customer's requested stop addition before starting delivery."
                : "Review the Customer's requested stop addition before confirming arrival."
            : action === "start"
              ? "The Customer's route change is awaiting additional M-PESA payment. Wait for confirmation before starting the pickup journey."
              : action === "start_delivery"
                ? "The Customer's route change is awaiting additional M-PESA payment. Wait for confirmation before starting delivery."
                : "The Customer's route change is awaiting additional M-PESA payment. Wait for confirmation before confirming arrival.",
          409,
        );
      }
    }

    /*
     * Idempotency:
     * If the rating and completion were already committed, a retry
     * must not create a duplicate rating or attempt another transition.
     *
     * completion_submitted is also recognised for older records.
     */
    if (
      action === "submit_completion" &&
      ["completion_submitted", "completed"].includes(job.status)
    ) {
      const existingRating = await client.query(
        `SELECT id
         FROM public.runner_customer_ratings
         WHERE job_id = $1
           AND runner_id = $2
         LIMIT 1`,
        [id, auth.runner.id],
      );

      if (existingRating.rows.length > 0) {
        await client.query("COMMIT");

        return NextResponse.json(
          {
            ok: true,
            alreadySubmitted: true,
            message: "Completion was already submitted.",
            status: job.status,
            errandStage: job.errand_stage,
          },
          {
            headers: {
              "Cache-Control": "no-store, private",
            },
          },
        );
      }
    }

        // Pickup cannot transition to delivery until the
    // assigned Runner has verified the Customer's pickup code.
    if (action === "start_delivery") {
      const pickupVerification =
        await customerQuery<{
          pickup_verified_at: string | null;
          pickup_verified_runner_ref: string | null;
        }>(
          `SELECT
             pickup_verified_at::text,
             pickup_verified_runner_ref
           FROM public.customer_errand_verification_codes
           WHERE errand_id = $1::uuid
           LIMIT 1`,
          [job.customer_errand_ref],
        );

      const pickup = pickupVerification.rows[0];

      if (
        !pickup?.pickup_verified_at ||
        pickup.pickup_verified_runner_ref !== auth.runner.id
      ) {
        await client.query("ROLLBACK");

        return errorResponse(
          "Verify the Customer pickup code before starting delivery.",
          409,
        );
      }
    }

    // Completion cannot be submitted until the same
    // assigned Runner has verified the drop-off code.
    if (action === "submit_completion") {
      const dropoffVerification =
        await customerQuery<{
          pickup_verified_at: string | null;
          pickup_verified_runner_ref: string | null;
          dropoff_verified_at: string | null;
          dropoff_verified_runner_ref: string | null;
        }>(
          `SELECT
             pickup_verified_at::text,
             pickup_verified_runner_ref,
             dropoff_verified_at::text,
             dropoff_verified_runner_ref
           FROM public.customer_errand_verification_codes
           WHERE errand_id = $1::uuid
           LIMIT 1`,
          [job.customer_errand_ref],
        );

      const verification = dropoffVerification.rows[0];

      if (
        !verification?.pickup_verified_at ||
        verification.pickup_verified_runner_ref !== auth.runner.id ||
        !verification.dropoff_verified_at ||
        verification.dropoff_verified_runner_ref !== auth.runner.id
      ) {
        await client.query("ROLLBACK");

        return errorResponse(
          "Verify the Customer drop-off code before completing the errand.",
          409,
        );
      }
    }
    
    /*
     * Resolve rating reason from the live Admin catalogue.
     * Never trust a reason label supplied by the mobile app.
     */
    if (
      action === "submit_completion" &&
      ratingScore !== null &&
      ratingScore < 3 &&
      ratingReasonId
    ) {
      const reasonResult = await customerQuery<{
        label: string;
      }>(
        `SELECT label
         FROM public.runner_customer_rating_reasons
         WHERE id = $1
           AND is_active = true
         LIMIT 1`,
        [ratingReasonId],
      );

      const activeReason = reasonResult.rows[0];

      if (!activeReason) {
        await client.query("ROLLBACK");

        return errorResponse(
          "That rating reason is no longer available. Reload the reasons and select another one.",
          409,
        );
      }

      ratingReasonLabel = activeReason.label;
    }

    /*
     * M-PESA is complete only after the provider callback marks the
     * Customer errand paid. Cash has its own Runner collection record
     * and deliberately leaves payment_status='unpaid'.
     */
    if (action === "submit_completion") {
      const paymentResult = await customerQuery<{
        payment_status: string;
        service_payment_method: string;
        service_fee_amount: number | string;
        provider_earning_amount: number | string;
        cash_due_amount: number | string | null;
        cash_due_provider_earning_amount: number | string | null;
        currency: string | null;
      }>(
        `SELECT payment_status, service_payment_method, service_fee_amount,
                provider_earning_amount, cash_due_amount, cash_due_provider_earning_amount, currency
         FROM public.errands
         WHERE id = $1
         LIMIT 1`,
        [job.customer_errand_ref],
      );
      const payment = paymentResult.rows[0];
      completionPayment = payment ?? null;

      if (!payment) {
        await client.query("ROLLBACK");
        return errorResponse("Customer payment details could not be verified.", 409);
      }

      if (payment.service_payment_method === "in_app") {
        if (payment.payment_status !== "paid") {
          await client.query("ROLLBACK");
          return errorResponse(
            "The M-PESA service payment must be confirmed by the payment provider before completion.",
            409,
          );
        }
        const cashDueAmount = Math.max(0, Number(payment.cash_due_amount ?? 0));
        if (cashDueAmount > 0) {
          const collection = await customerQuery<{ amount: number | string }>(
            `SELECT COALESCE(SUM(amount), 0)::numeric AS amount
             FROM public.payment_records
             WHERE errand_id = $1
               AND record_type = 'service_payment'
               AND method = 'Cash'
               AND status IN ('recorded', 'reconciled')`,
            [job.customer_errand_ref],
          );
          const collectedAmount = Number(collection.rows[0]?.amount ?? 0);
          if (!Number.isFinite(cashDueAmount) || collectedAmount + 0.01 < cashDueAmount) {
            await client.query("ROLLBACK");
            return errorResponse(
              "Collect and record the approved additional-stop cash charge before submitting completion.",
              409,
            );
          }
        }
      } else if (payment.service_payment_method === "cash") {
        const collection = await customerQuery<{ amount: number | string }>(
          `SELECT COALESCE(SUM(amount), 0)::numeric AS amount
           FROM public.payment_records
           WHERE errand_id = $1
             AND record_type = 'service_payment'
             AND method = 'Cash'
             AND status IN ('recorded', 'reconciled')`,
          [job.customer_errand_ref],
        );
        const collectedAmount = Number(collection.rows[0]?.amount ?? 0);
        const requiredAmount = Number(payment.service_fee_amount ?? 0);
        if (!Number.isFinite(requiredAmount) || collectedAmount + 0.01 < requiredAmount) {
          await client.query("ROLLBACK");
          return errorResponse(
            "Record the full cash service-fee collection before submitting completion.",
            409,
          );
        }
      } else {
        await client.query("ROLLBACK");
        return errorResponse("The service payment method could not be verified.", 409);
      }
    }

    if (
      action === "arrived" &&
      job.status === "in_progress" &&
      job.errand_stage === "delivery_in_progress"
    ) {
      const routeResult = await customerQuery<{
        route_stops: Array<{ label: string; latitude: number; longitude: number }> | null;
      }>(
        "SELECT route_stops FROM public.errands WHERE id = $1::uuid LIMIT 1",
        [job.customer_errand_ref],
      );
      const routeStops = Array.isArray(routeResult.rows[0]?.route_stops)
        ? routeResult.rows[0].route_stops
        : [];
      const currentStopIndex = Number(job.route_stop_index ?? 0);

      if (currentStopIndex < routeStops.length) {
        const advanced = await client.query<{ route_stop_index: number }>(
          `UPDATE public.runner_jobs
           SET route_stop_index = route_stop_index + 1,
               updated_at = now()
           WHERE id = $1
             AND accepted_runner_id = $2
             AND route_stop_index = $3
           RETURNING route_stop_index`,
          [id, auth.runner.id, currentStopIndex],
        );

        if (!advanced.rows[0]) {
          await client.query("ROLLBACK");
          return errorResponse("The route stop was updated elsewhere. Refresh the errand and try again.", 409);
        }

        await client.query("COMMIT");
        await releaseCustomerGuard();
        return NextResponse.json(
          {
            ok: true,
            status: job.status,
            errandStage: job.errand_stage,
            routeStopIndex: advanced.rows[0].route_stop_index,
            routeStopCount: routeStops.length,
            message: `Stop ${currentStopIndex + 1} confirmed. Continue to the next route point.`,
          },
          { headers: { "Cache-Control": "no-store, private" } },
        );
      }
    }

    const transition = resolveTransition(
      action,
      job.status,
      job.errand_stage,
    );

    if (!transition) {
      await client.query("ROLLBACK");

      return errorResponse(
        "This action is not available at the current errand stage.",
        409,
      );
    }

    /*
     * Save the Customer rating inside the same Runner transaction
     * as the completion update.
     */
    if (action === "submit_completion") {
      if (ratingScore === null) {
        await client.query("ROLLBACK");
        return errorResponse("A valid Customer rating is required before completion.", 409);
      }
      const score = ratingScore;

      await client.query(
        `INSERT INTO public.runner_customer_ratings (
           job_id, customer_errand_ref, runner_id, score, reason
         )
         VALUES ($1, $2, $3, $4, $5)`,
        [
          id, job.customer_errand_ref, auth.runner.id, ratingScore,
          ratingScore !== null && ratingScore < 3 ? ratingReasonLabel : null,
        ],
      );

      const customerOwner = await customerQuery<{ customer_id: string }>(
        `SELECT customer_id::text AS customer_id
         FROM public.errands
         WHERE id = $1::uuid
         LIMIT 1`,
        [job.customer_errand_ref],
      );
      const customerRef = customerOwner.rows[0]?.customer_id;
      if (!customerRef) {
        await client.query("ROLLBACK");
        return errorResponse("The Customer account for this errand could not be verified.", 409);
      }

      const reputationPolicy = await getCustomerReputationPolicy(client);
      await applyCustomerReputationEvent(client, {
        customerRef,
        eventType: "runner_customer_rating",
        requestedDelta: customerRatingDelta(score, reputationPolicy.ratingDeltas),
        description: `Runner rated Customer ${score}/5 after completing errand ${job.public_code}.`,
        sourceType: "runner_customer_rating",
        sourceRef: id,
        createdBy: auth.runner.id,
        metadata: {
          errandId: job.customer_errand_ref,
          runnerJobId: id,
          runnerId: auth.runner.id,
          ratingScore: score,
          ratingReason: score < 3 ? ratingReasonLabel : null,
        },
      });
    }

    const updated = await client.query<{
      status: string;
      errand_stage: string;
      pickup_arrived_at: string | null;
      delivery_started_at: string | null;
      delivery_arrived_at: string | null;
      completion_submitted_at: string | null;
      completed_at: string | null;
    }>(
      `UPDATE public.runner_jobs
       SET
         status = $2,
         errand_stage = $3,

         started_at = CASE
           WHEN $3 = 'pickup_en_route'
             THEN COALESCE(started_at, now())
           ELSE started_at
         END,

         pickup_arrived_at = CASE
           WHEN $3 = 'pickup_arrived'
             THEN COALESCE(pickup_arrived_at, now())
           ELSE pickup_arrived_at
         END,

         delivery_started_at = CASE
           WHEN $3 = 'delivery_in_progress'
             THEN COALESCE(delivery_started_at, now())
           ELSE delivery_started_at
         END,

         delivery_arrived_at = CASE
           WHEN $3 = 'delivery_arrived'
             THEN COALESCE(delivery_arrived_at, now())
           ELSE delivery_arrived_at
         END,

         completion_submitted_at = CASE
           WHEN $2 = 'completed'
             THEN COALESCE(completion_submitted_at, now())
           ELSE completion_submitted_at
         END,

         completed_at = CASE
           WHEN $2 = 'completed'
             THEN COALESCE(completed_at, now())
           ELSE completed_at
         END,

         updated_at = now()

       WHERE id = $1

       RETURNING
         status,
         errand_stage,
         pickup_arrived_at,
         delivery_started_at,
         delivery_arrived_at,
         completion_submitted_at,
         completed_at`,
      [
        id,
        transition.toStatus,
        transition.toStage,
      ],
    );

    const updatedJob = updated.rows[0];

    if (!updatedJob) {
      throw new Error("The Runner job could not be updated.");
    }

    if (
      action === "submit_completion" &&
      completionPayment?.service_payment_method === "in_app" &&
      completionPayment.payment_status === "paid"
    ) {
      // Customer errand is the source of truth for the latest approved route fee.
      // Never settle from a stale Runner projection after a route change.
      const totalNetEarning = Number(completionPayment.provider_earning_amount ?? 0);
      const cashPaidEarning = Math.max(0, Number(completionPayment.cash_due_provider_earning_amount ?? 0));
      const netPayout = Math.max(0, Math.round((totalNetEarning - cashPaidEarning) * 100) / 100);
      const serviceFee = Number(completionPayment.service_fee_amount ?? 0);
      const currency = completionPayment.currency?.trim() || "KES";
      if (
        serviceFee > 0 &&
        (!Number.isFinite(netPayout) || netPayout <= 0 || netPayout > serviceFee)
      ) {
        throw new Error("The final Customer net payout is missing or invalid; completion was not committed.");
      }
      await client.query(
        `UPDATE public.runner_jobs
         SET runner_payout_amount=$2, currency=$3, updated_at=now()
         WHERE id=$1::uuid`,
        [id, netPayout, currency],
      );
      if (netPayout > 0) {
        await client.query(
          `INSERT INTO public.runner_wallet_transactions
            (runner_id, job_id, customer_errand_ref, transaction_type, amount, currency, description)
           VALUES ($1::uuid,$2::uuid,$3,'service_earning',$4,$5,$6)
           ON CONFLICT (job_id, transaction_type) DO UPDATE
           SET amount=EXCLUDED.amount, currency=EXCLUDED.currency,
               description=EXCLUDED.description`,
          [
            auth.runner.id,
            id,
            job.customer_errand_ref,
            netPayout,
            currency,
            "Completed in-app errand · final net amount after SaMi commission",
          ],
        );
      }
    }

    if (transition.toStatus === "completed") {
      // Completion closes the communication channel at the same database
      // commit as the Runner job. No background phone poll is required to
      // change the call's durable state.
      const endedCalls = await client.query<{
        id: string;
        job_id: string;
        customer_errand_ref: string;
        customer_id: string;
        runner_id: string;
        caller_type: "customer" | "runner";
        caller_ref: string;
      }>(
        `UPDATE public.runner_job_voice_calls
         SET
           status = 'ended',
           ended_at = COALESCE(ended_at, now()),
           updated_at = now()
         WHERE job_id = $1::uuid
           AND runner_id = $2::uuid
           AND status IN ('ringing', 'active')
         RETURNING
           id,
           job_id,
           customer_errand_ref,
           customer_id,
           runner_id,
           caller_type,
           caller_ref`,
        [id, auth.runner.id],
      );
      endedVoiceCalls.push(...endedCalls.rows);
    }

    /*
     * Record the transition in the Runner event history.
     */
    await client.query(
      `INSERT INTO public.runner_job_events (
         job_id,
         runner_id,
         event_type,
         from_status,
         to_status,
         note,
         metadata
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        id,
        auth.runner.id,
        transition.event,
        transition.fromStatus,
        transition.toStatus,
        transition.note,
        JSON.stringify({
          previousStage: transition.fromStage,
          errandStage: transition.toStage,
          deliveryArrivedAt: updatedJob.delivery_arrived_at,
          completionSubmittedAt:
            updatedJob.completion_submitted_at,
          completedAt: updatedJob.completed_at,
          customerRating: ratingScore,
        }),
      ],
    );

    // Completion points are awarded on the Runner's durable completion
    // transition, independently of whether the Customer later submits a rating.
    // The Runner/job source key prevents duplicate awards if the status request
    // is retried after the completion has already been committed.
    if (transition.toStatus === "completed") {
      await client.query(
        `INSERT INTO public.runner_performance_point_events (
           runner_id, job_id, event_type, points, source_type,
           source_ref, period_start, description
         )
         SELECT $1::uuid, $2::uuid, rule.event_type, rule.points,
                'runner_job_completed', $2::text,
                date_trunc('quarter', now())::date,
                'Runner completed the SaMi errand.'
         FROM public.runner_performance_point_rules AS rule
         WHERE rule.event_type = 'errand_completed'
           AND rule.severity = 'all'
           AND rule.is_active = true
           AND rule.points <> 0
         ON CONFLICT (runner_id, source_type, source_ref) DO NOTHING`,
        [auth.runner.id, id],
      );
    }

    /*
     * Queue the Customer-side projection.
     *
     * The integration worker will translate Runner status 'completed'
     * into Customer status 'completion_submitted'.
     *
     * The Customer is still required to confirm or dispute.
     */
    await client.query(
      `INSERT INTO public.runner_integration_outbox (
         event_type,
         customer_errand_ref,
         payload
       )
       VALUES ($1, $2, $3::jsonb)`,
      [
        transition.event,
        job.customer_errand_ref,
        JSON.stringify({
          customerErrandRef: job.customer_errand_ref,
          publicCode: job.public_code,
          runnerRef: auth.runner.id,
          eventType: transition.event,
          status: transition.toStatus,
          errandStage: transition.toStage,
          pickupArrivedAt: updatedJob.pickup_arrived_at,
          deliveryStartedAt: updatedJob.delivery_started_at,
          deliveryArrivedAt: updatedJob.delivery_arrived_at,
          completionSubmittedAt:
            updatedJob.completion_submitted_at,
          completedAt: updatedJob.completed_at,
        }),
      ],
    );

    /*
     * Release the Runner's active GPS record.
     * The Runner job is now completed and no longer an active trip.
     */
   if (transition.toStatus === "completed") {
  // 1. Restore the latest fresh trip location as idle online presence.
  await client.query(
    `INSERT INTO public.runner_presence_locations (
       runner_id,
       latitude,
       longitude,
       accuracy_meters,
       heading_degrees,
       speed_meters_per_second,
       captured_at
     )
     SELECT
       runner_id,
       latitude,
       longitude,
       accuracy_meters,
       heading_degrees,
       speed_meters_per_second,
       captured_at
     FROM public.runner_live_locations
     WHERE runner_id = $1
       AND job_id = $2
       AND captured_at >= now() - interval '90 seconds'
     ON CONFLICT (runner_id)
     DO UPDATE SET
       latitude = EXCLUDED.latitude,
       longitude = EXCLUDED.longitude,
       accuracy_meters = EXCLUDED.accuracy_meters,
       heading_degrees = EXCLUDED.heading_degrees,
       speed_meters_per_second = EXCLUDED.speed_meters_per_second,
       captured_at = EXCLUDED.captured_at`,
    [auth.runner.id, id],
  );

  // 2. Automatically restore online availability.
  // Only active, approved accounts can return online.
  await client.query(
    `UPDATE public.runner_availability AS v
     SET
       is_online = true,
       last_heartbeat_at = now(),
       updated_at = now()
     FROM public.runner_accounts AS a
     WHERE v.runner_id = $1
       AND a.id = v.runner_id
       AND a.account_status = 'active'
       AND a.verification_status = 'approved'`,
    [auth.runner.id],
  );

  // Keep the last fresh trip fix separate from mutable idle Runner presence.
  // It remains available only while the Customer is confirming or disputing completion.
  await client.query(
    `INSERT INTO public.runner_job_completion_location_snapshots (
       job_id, runner_id, latitude, longitude, accuracy_meters,
       heading_degrees, speed_meters_per_second, captured_at
     )
     SELECT
       job_id, runner_id, latitude, longitude, accuracy_meters,
       heading_degrees, speed_meters_per_second, captured_at
     FROM public.runner_live_locations
     WHERE runner_id = $1
       AND job_id = $2
       AND captured_at <= now()
       AND captured_at >= now() - interval '90 seconds'
     ON CONFLICT (job_id) DO NOTHING`,
    [auth.runner.id, id],
  );

  // 3. Remove the completed trip's live GPS record.
  await client.query(
    `DELETE FROM public.runner_live_locations
     WHERE runner_id = $1
       AND job_id = $2`,
    [auth.runner.id, id],
  );
}

    // The call-state outbox rows commit atomically with completion. Publish
    // each queue wake before the transaction commits, so no completed errand
    // can be left with a ringing CallKit alert and no recovery record.
    for (const call of endedVoiceCalls) {
      await enqueueVoiceCallState(call.id, "ended", () =>
        client.query(
          `INSERT INTO public.runner_job_voice_call_state_outbox (call_id, status)
           VALUES ($1::uuid, 'ended')
           ON CONFLICT (call_id, status) DO NOTHING`,
          [call.id],
        ),
      );
    }

    await client.query("COMMIT");
    await releaseCustomerGuard();

    /*
     * Wake the Customer projection worker only after the Runner
     * transaction has successfully committed.
     */
    scheduleRunnerIntegrationWake(
      customerErrandRef,
      process.env.APP_URL?.trim() ||
        new URL(request.url).origin,
    );

    return NextResponse.json(
      {
        ok: true,
        message: transition.message,
        status: updatedJob.status,
        errandStage: updatedJob.errand_stage,
        pickupArrivedAt: updatedJob.pickup_arrived_at,
        deliveryStartedAt: updatedJob.delivery_started_at,
        deliveryArrivedAt: updatedJob.delivery_arrived_at,
        completionSubmittedAt:
          updatedJob.completion_submitted_at,
        completedAt: updatedJob.completed_at,
      },
      {
        headers: {
          "Cache-Control": "no-store, private",
        },
      },
    );
  } catch (cause) {
    await releaseCustomerGuard().catch(() => undefined);
    await client.query("ROLLBACK").catch(() => undefined);

    console.error(
      "[SaMi Runner errand status] Transition failed.",
      cause instanceof Error
        ? cause.message
        : "Unknown error",
    );

    return errorResponse(
      "The errand stage could not be updated.",
      503,
    );
  } finally {
    await releaseCustomerGuard().catch(() => undefined);
    customerGuardClient?.release();
    client.release();
  }
}