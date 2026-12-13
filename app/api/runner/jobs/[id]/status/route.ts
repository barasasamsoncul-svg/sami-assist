import { NextResponse } from "next/server";
import { query as customerQuery } from "@/lib/db";
import { authenticateRunner } from "@/apps/runner/server/auth";
import { databasePool } from "@/apps/runner/server/db";
import { scheduleRunnerIntegrationWake } from "@/apps/runner/server/integration-wake";
import {
  errorResponse,
  isRecord,
} from "@/apps/runner/server/http";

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

  // The same ARRIVED action now handles destination arrival.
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

  if (
    action === "submit_completion" &&
    currentStatus === "in_progress" &&
    currentStage === "delivery_arrived"
  ) {
    return {
      fromStatus: "in_progress",
      fromStage: "delivery_arrived",
      toStatus: "completion_submitted",
      toStage: "delivery_arrived",
      event: "runner_submitted_completion",
      note: "Runner submitted the errand for Admin/customer confirmation.",
      message: "Completion submitted for confirmation.",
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

    if (score <= 3) {
      if (
        typeof reasonId !== "string" ||
        !isUuid(reasonId)
      ) {
        return errorResponse(
          "Select a valid reason for ratings of 3 stars or below.",
        );
      }

      ratingReasonId = reasonId;
    } else if (reasonId !== null && reasonId !== undefined) {
      return errorResponse(
        "A reason is only required for ratings of 3 stars or below.",
      );
    }
  } else if (body.rating !== undefined) {
    return errorResponse("Rating can only be submitted with completion.");
  }
  const client = await databasePool().connect();

  try {
    await client.query("BEGIN");

    const result = await client.query<{
      customer_errand_ref: string;
      public_code: string;
      status: string;
      errand_stage: string;
    }>(
      `SELECT
         customer_errand_ref,
         public_code,
         status,
         errand_stage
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
     if (action === "submit_completion") {
      // A retry after a successful submission must not create
      // another rating or fail because the stage has changed.
      if (job.status === "completion_submitted") {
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

          return NextResponse.json({
            ok: true,
            alreadySubmitted: true,
            message: "Completion was already submitted.",
            status: job.status,
            errandStage: job.errand_stage,
          });
        }
      }

      // Resolve the selected reason from the live Admin catalogue.
      // Never trust a reason label supplied by the mobile app.
      if (
        ratingScore !== null &&
        ratingScore <= 3 &&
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

      // Payment must be confirmed before rating and completion
      // are committed.
      const paymentResult = await customerQuery<{
        payment_status: string;
      }>(
        `SELECT payment_status
         FROM public.errands
         WHERE id = $1
         LIMIT 1`,
        [job.customer_errand_ref],
      );

      if (paymentResult.rows[0]?.payment_status !== "paid") {
        await client.query("ROLLBACK");

        return errorResponse(
          "The customer service fee must be confirmed as paid before completion can be submitted.",
          409,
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
    if (action === "submit_completion") {
      await client.query(
        `INSERT INTO public.runner_customer_ratings (
           job_id,
           customer_errand_ref,
           runner_id,
           score,
           reason
         )
         VALUES ($1, $2, $3, $4, $5)`,
        [
          id,
          job.customer_errand_ref,
          auth.runner.id,
          ratingScore,
          ratingScore !== null && ratingScore <= 3
            ? ratingReasonLabel
            : null,
        ],
      );
    }

    const updated = await client.query<{
      status: string;
      errand_stage: string;
      pickup_arrived_at: string | null;
      delivery_started_at: string | null;
      delivery_arrived_at: string | null;
    }>(
      `UPDATE public.runner_jobs
       SET status = $2,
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
             WHEN $2 = 'completion_submitted'
               THEN now()
             ELSE completion_submitted_at
           END,

           updated_at = now()

       WHERE id = $1
       RETURNING
         status,
         errand_stage,
         pickup_arrived_at,
         delivery_started_at,
         delivery_arrived_at`,
      [id, transition.toStatus, transition.toStage],
    );

    const updatedJob = updated.rows[0];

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
        }),
      ],
    );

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
        }),
      ],
    );

    if (transition.toStatus === "completion_submitted") {
      await client.query(
        `DELETE FROM public.runner_live_locations
         WHERE runner_id = $1
           AND job_id = $2`,
        [auth.runner.id, id],
      );
    }

    await client.query("COMMIT");
         scheduleRunnerIntegrationWake(
      job.customer_errand_ref,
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
      },
      {
        headers: {
          "Cache-Control": "no-store, private",
        },
      },
    );
  } catch {
    await client.query("ROLLBACK").catch(() => undefined);

    return errorResponse(
      "The errand stage could not be updated.",
      503,
    );
  } finally {
    client.release();
  }
}