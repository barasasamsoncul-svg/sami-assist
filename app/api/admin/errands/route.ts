import { NextResponse } from "next/server";

import { authenticateAdmin } from "@/apps/admin/server/auth";
import { query as runnerQuery } from "@/apps/runner/server/db";
import { ensureErrandLocationSchema } from "@/lib/errand-location-schema";
import { query as customerQuery } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type CustomerErrandRow = {
  id: string;
  public_code: string;
  title: string;
  category: string;
  description: string;
  status: string;
  provider_id: string | null;
  service_area: string | null;
  pickup_location: string | null;
  pickup_latitude: number | string | null;
  pickup_longitude: number | string | null;
  destination_location: string | null;
  destination_latitude: number | string | null;
  destination_longitude: number | string | null;
  distance_km: number | string | null;
  service_fee_amount: number | string | null;
  provider_earning_amount: number | string | null;
  currency: string | null;
  payment_status: string;
  created_at: string;
  customer_id: string;
  customer_name: string;
  customer_email: string | null;
  customer_phone: string | null;
};

type AssignmentRow = {
  customer_errand_ref: string;
  job_status: string;
  accepted_runner_id: string | null;
  accepted_runner_name: string | null;
  offered_runner_id: string | null;
  offered_runner_name: string | null;
  offer_status: string | null;
  offer_expires_at: string | null;
  completion_submitted_at: string | null;
  completed_at: string | null;
  runner_job_id: string;
  customer_rating_score: number | null;
  customer_rating_reason: string | null;
  customer_rating_created_at: string | null;
  customer_reputation_delta: number | string | null;
};

function errorResponse(message: string, status = 400) {
  return NextResponse.json(
    {
      ok: false,
      error: message,
    },
    {
      status,
      headers: {
        "Cache-Control": "no-store, private",
      },
    },
  );
}

function toNullableNumber(
  value: number | string | null,
): number | null {
  if (value === null || value === undefined) {
    return null;
  }

  const number = Number(value);

  return Number.isFinite(number) ? number : null;
}

function getRunnerServiceType(
  category: string,
): "shop_deliver" | "pickup_deliver" {
  const normalized = category.trim().toLowerCase();

  return new Set([
    "shopping",
    "clothing_retail",
    "groceries",
    "shopping_gifts",
    "pharmacy_health",
  ]).has(normalized)
    ? "shop_deliver"
    : "pickup_deliver";
}

function shapeErrand(
  row: CustomerErrandRow,
  assignment: AssignmentRow | undefined,
  customerReputationScore: number | null,
  customerCancellationDelta: number | null,
) {
  return {
    id: row.id,
    publicCode: row.public_code,
    title: row.title,
    category: row.category,
    runnerServiceType: getRunnerServiceType(row.category),
    description: row.description,
    status: row.status,
    hasLegacyProviderAssignment: Boolean(row.provider_id),
    serviceArea: row.service_area,

    pickupLocation: row.pickup_location,

    pickupCoordinates: {
      latitude: toNullableNumber(row.pickup_latitude),
      longitude: toNullableNumber(row.pickup_longitude),
    },

    destinationLocation: row.destination_location,

    destinationCoordinates: {
      latitude: toNullableNumber(row.destination_latitude),
      longitude: toNullableNumber(row.destination_longitude),
    },

    distanceKm: toNullableNumber(row.distance_km),
    serviceFeeAmount: toNullableNumber(row.service_fee_amount),
    runnerPayoutAmount: toNullableNumber(row.provider_earning_amount),
    currency: (row.currency || "KES").trim(),
    paymentStatus: row.payment_status,
    createdAt: row.created_at,

    customer: {
      name: row.customer_name,
      email: row.customer_email,
      phone: row.customer_phone,
      reputationScore: customerReputationScore,
      cancellationDelta: customerCancellationDelta,
    },

    assignment: assignment
      ? {
          jobStatus: assignment.job_status,

          runnerId:
            assignment.accepted_runner_id ||
            assignment.offered_runner_id,

          runnerName:
            assignment.accepted_runner_name ||
            assignment.offered_runner_name,

          offerStatus: assignment.offer_status,
          offerExpiresAt: assignment.offer_expires_at,

          completionSubmittedAt:
            assignment.completion_submitted_at,

          completedAt: assignment.completed_at,
          runnerJobId: assignment.runner_job_id,
          customerRatingScore: assignment.customer_rating_score === null ? null : Number(assignment.customer_rating_score),
          customerRatingReason: assignment.customer_rating_reason,
          customerRatingCreatedAt: assignment.customer_rating_created_at,
          customerReputationDelta: assignment.customer_reputation_delta === null ? null : Number(assignment.customer_reputation_delta),
        }
      : null,
  };
}

async function listErrands(request: Request) {
  const auth = await authenticateAdmin(request);

  if (auth.response) {
    return auth.response;
  }

  const params = new URL(request.url).searchParams;

  const requestedFilter = (
    params.get("status") || ""
  ).trim().toLowerCase();

  const statusFilter =
    requestedFilter === "requested" ? "requested" : "all";

  try {
    await ensureErrandLocationSchema();

    const result = await customerQuery<CustomerErrandRow>(
      `SELECT
         e.id::text AS id,
         e.public_code,
         e.title,
         e.category,
         e.description,
         e.status,
         e.provider_id::text AS provider_id,
         e.service_area,
         e.pickup_location,
         e.pickup_latitude,
         e.pickup_longitude,
         e.destination_location,
         e.destination_latitude,
         e.destination_longitude,
         e.distance_km,
         e.service_fee_amount,
         e.provider_earning_amount,
         e.currency,
         e.payment_status,
         e.created_at::text AS created_at,
         c.id::text AS customer_id,
         c.full_name AS customer_name,
         c.email AS customer_email,
         c.phone AS customer_phone
       FROM public.errands AS e
       JOIN public.users AS c
         ON c.id = e.customer_id
       WHERE e.created_at >= now() - interval '90 days'
         AND ($1::text = 'all' OR e.status = $1)
       ORDER BY
         CASE e.status
           WHEN 'requested' THEN 0
           WHEN 'assigned' THEN 1
           WHEN 'accepted' THEN 2
           WHEN 'in_progress' THEN 3
           WHEN 'completion_submitted' THEN 4
           WHEN 'disputed' THEN 5
           ELSE 6
         END,
         e.created_at DESC
       LIMIT 200`,
      [statusFilter],
    );

    const errands = result.rows;
    const refs = errands.map((errand) => errand.id);
    const customerRefs = errands.map((errand) => errand.customer_id);

    let assignmentsByErrand = new Map<string, AssignmentRow>();
    let reputationScoresByCustomer = new Map<string, number>();
    let cancellationDeltasByErrand = new Map<string, number>();

    let runnerError: string | null = null;

    if (refs.length > 0) {
      try {
        const [assignmentResult, reputationResult, cancellationResult] = await Promise.all([
          runnerQuery<AssignmentRow>(
            `WITH selected_errands AS (
               SELECT errand_ref, customer_ref
               FROM unnest($1::text[], $2::text[]) AS selected(errand_ref, customer_ref)
             ),
             latest_jobs AS (
               SELECT DISTINCT ON (j.customer_errand_ref) j.*
               FROM public.runner_jobs AS j
               WHERE j.customer_errand_ref = ANY($1::text[])
               ORDER BY j.customer_errand_ref,
                        COALESCE(j.completed_at, j.accepted_at, j.created_at) DESC,
                        j.id DESC
             )
             SELECT
               j.customer_errand_ref,
               j.id::text AS runner_job_id,
               j.status AS job_status,
               j.completion_submitted_at::text AS completion_submitted_at,
               j.completed_at::text AS completed_at,
               j.accepted_runner_id::text AS accepted_runner_id,
               accepted.full_name AS accepted_runner_name,
               latest_offer.runner_id::text AS offered_runner_id,
               latest_offer.full_name AS offered_runner_name,
               latest_offer.offer_status,
               latest_offer.expires_at::text AS offer_expires_at,
               customer_rating.score AS customer_rating_score,
               customer_rating.reason AS customer_rating_reason,
               customer_rating.created_at::text AS customer_rating_created_at,
               rating_event.delta AS customer_reputation_delta
             FROM latest_jobs AS j
             JOIN selected_errands AS selected
               ON selected.errand_ref = j.customer_errand_ref
             LEFT JOIN public.runner_accounts AS accepted
               ON accepted.id = j.accepted_runner_id
             LEFT JOIN public.runner_customer_ratings AS customer_rating
               ON customer_rating.job_id = j.id
             LEFT JOIN public.runner_reputation_events AS rating_event
               ON rating_event.subject_type = 'customer'
              AND rating_event.subject_ref = selected.customer_ref
              AND rating_event.source_type = 'runner_customer_rating'
              AND rating_event.source_ref = j.id::text
             LEFT JOIN LATERAL (
               SELECT o.runner_id, o.offer_status, o.expires_at, a.full_name
               FROM public.runner_job_offers AS o
               JOIN public.runner_accounts AS a ON a.id = o.runner_id
               WHERE o.job_id = j.id
               ORDER BY o.created_at DESC
               LIMIT 1
             ) AS latest_offer ON true`,
            [refs, customerRefs],
          ),
          runnerQuery<{ customer_ref: string; current_score: number | string }>(
            `SELECT customer_ref, current_score
             FROM public.runner_customer_reputation_balances
             WHERE customer_ref = ANY($1::text[])`,
            [customerRefs],
          ),
          runnerQuery<{ errand_ref: string; delta: number | string }>(
            `WITH selected_errands AS (
               SELECT errand_ref, customer_ref
               FROM unnest($1::text[], $2::text[]) AS selected(errand_ref, customer_ref)
             )
             SELECT selected.errand_ref, event.delta
             FROM selected_errands AS selected
             JOIN public.runner_reputation_events AS event
               ON event.subject_type = 'customer'
              AND event.subject_ref = selected.customer_ref
              AND event.source_type = 'customer_errand_cancellation'
              AND event.source_ref = selected.errand_ref
             LIMIT 200`,
            [refs, customerRefs],
          ),
        ]);
        assignmentsByErrand = new Map(
          assignmentResult.rows.map((row) => [row.customer_errand_ref, row]),
        );
        reputationScoresByCustomer = new Map(
          reputationResult.rows.map((row) => [row.customer_ref, Number(row.current_score)]),
        );
        cancellationDeltasByErrand = new Map(
          cancellationResult.rows.map((row) => [row.errand_ref, Number(row.delta)]),
        );
      } catch (cause) {
        console.error(
          "[SaMi Admin errands] Runner assignment lookup failed.",
          cause instanceof Error
            ? cause.message
            : "unknown error",
        );

        runnerError =
          "Customer errands are visible, but Customer reputation and Runner assignment information are temporarily unavailable.";
      }
    }

    const paymentReviewResult = await customerQuery<{
      attempt_id: string;
      errand_id: string;
      public_code: string;
      customer_name: string;
      customer_phone: string | null;
      amount: string | number;
      currency: string | null;
      status: string;
      description: string | null;
      created_at: string;
      checkout_request_id: string | null;
      status_check_count: number;
    }>(
      `SELECT p.id::text AS attempt_id, e.id::text AS errand_id,
              e.public_code, c.full_name AS customer_name, c.phone AS customer_phone,
              p.amount, e.currency, p.status, p.provider_result_description AS description,
              p.created_at::text AS created_at, p.checkout_request_id,
              p.status_check_count
       FROM public.payment_attempts p
       JOIN public.errands e ON e.id=p.errand_id
       JOIN public.users c ON c.id=e.customer_id
WHERE p.provider='mpesa'
  AND e.service_payment_method='in_app'
  AND (
    p.status='verification_pending'
    OR (
      p.status IN ('initiating','pending')
      AND p.created_at <= now() - interval '3 minutes'
      AND COALESCE(p.status_check_count,0) >= 2
    )
  )
       ORDER BY
         CASE WHEN p.status='verification_pending' THEN 0 ELSE 1 END,
         p.created_at ASC
       LIMIT 50`,
    );

    return NextResponse.json(
      {
        ok: true,
        filter: statusFilter,

        errands: errands.map((row) =>
          shapeErrand(
            row,
            assignmentsByErrand.get(row.id),
            runnerError
              ? null
              : reputationScoresByCustomer.get(row.customer_id) ?? 5,
            cancellationDeltasByErrand.get(row.id) ?? null,
          ),
        ),
        paymentReviews: paymentReviewResult.rows.map((row) => ({
          attemptId: row.attempt_id,
          errandId: row.errand_id,
          publicCode: row.public_code,
          customerName: row.customer_name,
          customerPhone: row.customer_phone,
          amount: Number(row.amount),
          currency: (row.currency || "KES").trim(),
          status: row.status,
          description: row.description,
          createdAt: row.created_at,
          checkoutRequestId: row.checkout_request_id,
          statusCheckCount: Number(row.status_check_count || 0),
        })),

        runnerError,
      },
      {
        headers: {
          "Cache-Control": "no-store, private",
        },
      },
    );
  } catch (cause) {
    console.error(
      "[SaMi Admin errands] Customer errand lookup failed.",
      cause instanceof Error
        ? cause.message
        : "unknown error",
    );

    return errorResponse(
      "Customer errands could not be loaded.",
      503,
    );
  }
}

export async function GET(request: Request) {
  return listErrands(request);
}

/**
 * Admin assignment and Admin completion are intentionally disabled.
 *
 * Automatic dispatch assigns Runner jobs.
 * Runner completion is projected directly to the Customer errand.
 * Customer rating and support actions remain separate.
 */
export async function POST(request: Request) {
  const auth = await authenticateAdmin(request);

  if (auth.response) {
    return auth.response;
  }

  return NextResponse.json(
    {
      ok: false,
      error:
        "Admin assignment and Admin completion are disabled. Automatic dispatch handles Runner assignment, and the Runner controls errand completion.",
    },
    {
      status: 405,
      headers: {
        "Allow": "GET",
        "Cache-Control": "no-store, private",
      },
    },
  );
}