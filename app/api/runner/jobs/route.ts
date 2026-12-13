import { NextResponse } from "next/server";

import { query as customerQuery } from "@/lib/db";
import { authenticateRunner } from "@/apps/runner/server/auth";
import { query } from "@/apps/runner/server/db";
import { errorResponse } from "@/apps/runner/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RunnerJobRow = {
  id: string;
  customer_errand_ref: string;
  public_code: string;
  title: string;
  category: string;
  description: string;
  customer_name: string | null;
  customer_phone: string | null;
  pickup_label: string;
  pickup_latitude: number | null;
  pickup_longitude: number | null;
  destination_label: string;
  destination_latitude: number | null;
  destination_longitude: number | null;
  distance_km: number | string | null;
  runner_payout_amount: number | string | null;
  currency: string;
  status: string;
  errand_stage: string | null;
  pickup_arrived_at: string | null;
  accepted_at: string | null;
  delivery_started_at: string | null;
  delivery_arrived_at: string | null;
  offer_expires_at: string | null;
};

type CustomerProfileRow = {
  customer_errand_ref: string;
  full_name: string | null;
  phone: string | null;
  rating: number | string | null;
  service_fee_amount: number | string | null;
  distance_fee_amount: number | string | null;
  item_size_fee_amount: number | string | null;
  value_surcharge_amount: number | string | null;
  currency: string | null;
  payment_status: string | null;
  service_payment_method: string | null;
};

function nullableNumber(
  value: number | string | null,
): number | null {
  if (value === null || value === undefined) {
    return null;
  }

  const number = Number(value);

  return Number.isFinite(number) ? number : null;
}

function shapeJob(
  row: RunnerJobRow,
  customer?: CustomerProfileRow,
) {
  const rating = nullableNumber(customer?.rating ?? null);

  return {
    id: row.id,
    publicCode: row.public_code,
    title: row.title,
    category: row.category,
    description: row.description,

    customerName:
      customer?.full_name?.trim() ||
      row.customer_name?.trim() ||
      null,

    customerPhone:
      customer?.phone?.trim() ||
      row.customer_phone?.trim() ||
      null,

    customerRating: rating,

    pickupLabel: row.pickup_label,
    pickupCoordinates: {
      latitude: nullableNumber(row.pickup_latitude),
      longitude: nullableNumber(row.pickup_longitude),
    },

    destinationLabel: row.destination_label,
    destinationCoordinates: {
      latitude: nullableNumber(row.destination_latitude),
      longitude: nullableNumber(row.destination_longitude),
    },

    distanceKm: nullableNumber(row.distance_km),
    runnerPayoutAmount: nullableNumber(row.runner_payout_amount),
    currency: customer?.currency?.trim() || row.currency,

    status: row.status,
    errandStage: row.errand_stage ?? "accepted",

    pickupArrivedAt: row.pickup_arrived_at,
    acceptedAt: row.accepted_at,
    deliveryStartedAt: row.delivery_started_at,
    deliveryArrivedAt: row.delivery_arrived_at,

    offerExpiresAt: row.offer_expires_at,

    serviceFeeAmount: nullableNumber(
      customer?.service_fee_amount ?? null,
    ),

    distanceFeeAmount: nullableNumber(
      customer?.distance_fee_amount ?? null,
    ),

    itemSizeFeeAmount: nullableNumber(
      customer?.item_size_fee_amount ?? null,
    ),

    valueSurchargeAmount: nullableNumber(
      customer?.value_surcharge_amount ?? null,
    ),

    servicePaymentStatus:
      customer?.payment_status ?? null,

    servicePaymentMethod:
      customer?.service_payment_method ?? null,
  };
}

export async function GET(request: Request) {
  try {
    const auth = await authenticateRunner(request);

    if (auth.response) {
      return auth.response;
    }

    const [offers, active] = await Promise.all([
      /*
       * Incoming offers:
       * Automatic dispatch is the only supported assignment source.
       *
       * The expiry check is server-side. Expired offers are never
       * returned to the Runner app.
       */
      query<RunnerJobRow>(
        `SELECT
           j.id,
           j.customer_errand_ref,
           j.public_code,
           j.title,
           j.category,
           j.description,

           j.source_projection->>'customerName'
             AS customer_name,

           NULL::text AS customer_phone,

           j.pickup_label,
           j.pickup_latitude,
           j.pickup_longitude,

           j.destination_label,
           j.destination_latitude,
           j.destination_longitude,

           j.distance_km,
           j.runner_payout_amount,
           j.currency,
           j.status,
           j.errand_stage,
           j.pickup_arrived_at,
           NULL::timestamptz AS accepted_at,
           j.delivery_started_at,
           j.delivery_arrived_at,

           o.expires_at AS offer_expires_at

         FROM public.runner_job_offers AS o

         JOIN public.runner_jobs AS j
           ON j.id = o.job_id

         WHERE o.runner_id = $1
           AND o.offer_status = 'offered'
           AND o.expires_at > now()
           AND j.status = 'offered'
           AND j.accepted_runner_id IS NULL
           AND j.source_projection->>'source' = 'automatic_dispatch'

         ORDER BY o.created_at DESC
         LIMIT 50`,
        [auth.runner.id],
      ),

      /*
       * Active jobs:
       * Only accepted and in-progress jobs belong here.
       *
       * completed and legacy completion_submitted jobs are excluded.
       * This releases the Runner dashboard immediately after completion.
       */
      query<RunnerJobRow>(
        `SELECT
           j.id,
           j.customer_errand_ref,
           j.public_code,
           j.title,
           j.category,
           j.description,

           j.source_projection->>'customerName'
             AS customer_name,

           j.source_projection->>'customerPhone'
             AS customer_phone,

           j.pickup_label,
           j.pickup_latitude,
           j.pickup_longitude,

           j.destination_label,
           j.destination_latitude,
           j.destination_longitude,

           j.distance_km,
           j.runner_payout_amount,
           j.currency,
           j.status,
           j.errand_stage,
           j.pickup_arrived_at,
           j.accepted_at,
           j.delivery_started_at,
           j.delivery_arrived_at,

           NULL::timestamptz AS offer_expires_at

         FROM public.runner_jobs AS j

         WHERE j.accepted_runner_id = $1
           AND j.status IN (
             'accepted',
             'in_progress'
           )

         ORDER BY j.accepted_at DESC
         LIMIT 20`,
        [auth.runner.id],
      ),
    ]);

    /*
     * Customer profile and payment details are only loaded for
     * active jobs, not for incoming offers or completed jobs.
     */
    const profilesByErrand = new Map<
      string,
      CustomerProfileRow
    >();

    const errandRefs = [
      ...new Set(
        active.rows
          .map((job) => job.customer_errand_ref)
          .filter(Boolean),
      ),
    ];

    if (errandRefs.length > 0) {
      try {
        const profiles =
          await customerQuery<CustomerProfileRow>(
            `SELECT
               e.id::text AS customer_errand_ref,

               e.service_fee_amount,
               e.distance_fee_amount,
               e.item_size_fee_amount,
               e.value_surcharge_amount,

               e.currency,
               e.payment_status,
               e.service_payment_method,

               u.full_name,
               u.phone,

               AVG(r.score)::numeric(4, 2) AS rating

             FROM public.errands AS e

             JOIN public.users AS u
               ON u.id = e.customer_id
              AND u.role = 'customer'

             LEFT JOIN public.errand_ratings AS r
               ON r.reviewee_id = u.id

             WHERE e.id::text = ANY($1::text[])

             GROUP BY
               e.id,
               u.id,
               u.full_name,
               u.phone`,
            [errandRefs],
          );

        for (const profile of profiles.rows) {
          profilesByErrand.set(
            profile.customer_errand_ref,
            profile,
          );
        }
      } catch (cause) {
        console.error(
          "[SaMi Runner jobs] Customer profile lookup failed.",
          cause instanceof Error
            ? cause.message
            : "Unknown error",
        );

        /*
         * Keep the active job available even when the separate
         * Customer profile database is temporarily unavailable.
         */
      }
    }

    return NextResponse.json(
      {
        offers: offers.rows.map((job) => shapeJob(job)),

        active: active.rows.map((job) =>
          shapeJob(
            job,
            profilesByErrand.get(job.customer_errand_ref),
          ),
        ),
      },
      {
        headers: {
          "Cache-Control": "no-store, private",
        },
      },
    );
  } catch (cause) {
    console.error(
      "[SaMi Runner jobs] Job lookup failed.",
      cause instanceof Error
        ? cause.message
        : "Unknown error",
    );

    return errorResponse(
      "Your errand list could not be loaded.",
      503,
    );
  }
}