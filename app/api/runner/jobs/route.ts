import { NextResponse } from "next/server";

import { authenticateRunner } from "@/apps/runner/server/auth";
import { query } from "@/apps/runner/server/db";
import { errorResponse } from "@/apps/runner/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RunnerJobRow = {
  id: string;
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

  distance_km: number | null;
  runner_payout_amount: number | null;
  currency: string;
  status: string;
  errand_stage: string | null;

  pickup_arrived_at: string | null;
  accepted_at: string | null;
  delivery_started_at: string | null;
  delivery_arrived_at: string | null;
  offer_expires_at: string | null;
};

function nullableNumber(value: number | null): number | null {
  if (value === null || value === undefined) {
    return null;
  }

  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function shapeJob(row: RunnerJobRow) {
  return {
    id: row.id,
    publicCode: row.public_code,
    title: row.title,
    category: row.category,
    description: row.description,
    customerName: row.customer_name?.trim() || null,
    customerPhone: row.customer_phone?.trim() || null,

    pickupLabel: row.pickup_label,
    acceptedAt: row.accepted_at,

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

    runnerPayoutAmount: nullableNumber(
      row.runner_payout_amount,
    ),

    currency: row.currency,
    status: row.status,
    errandStage: row.errand_stage ?? "accepted",

    pickupArrivedAt: row.pickup_arrived_at,
    deliveryStartedAt: row.delivery_started_at,
    deliveryArrivedAt: row.delivery_arrived_at,

    offerExpiresAt: row.offer_expires_at,
  };
}

export async function GET(request: Request) {
  try {
    const auth = await authenticateRunner(request);

    if (auth.response) {
      return auth.response;
    }

    const [offers, active] = await Promise.all([
      query<RunnerJobRow>(
        `SELECT
           j.id,
           j.public_code,
           j.title,
           j.category,
           j.description,
           j.source_projection->>'customerName' AS customer_name,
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
           NULL::timestamptz AS delivery_arrived_at,
           o.expires_at AS offer_expires_at

         FROM public.runner_job_offers AS o

         JOIN public.runner_jobs AS j
           ON j.id = o.job_id

         WHERE o.runner_id = $1
           AND o.offer_status = 'offered'
           AND o.expires_at > now()
           AND j.status = 'offered'
           AND j.accepted_runner_id IS NULL
           AND j.source_projection->>'source' = 'admin_assignment'

         ORDER BY o.created_at DESC
         LIMIT 50`,
        [auth.runner.id],
      ),

      query<RunnerJobRow>(
        `SELECT
           j.id,
           j.public_code,
           j.title,
           j.category,
           j.description,
           j.source_projection->>'customerName' AS customer_name,
           j.source_projection->>'customerPhone' AS customer_phone,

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

           CASE
             WHEN j.errand_stage = 'delivery_arrived' THEN j.updated_at
             ELSE NULL::timestamptz
           END AS delivery_arrived_at,

           NULL::timestamptz AS offer_expires_at

         FROM public.runner_jobs AS j

         WHERE j.accepted_runner_id = $1
           AND j.status IN (
             'accepted',
             'in_progress',
             'completion_submitted'
           )

         ORDER BY j.accepted_at DESC
         LIMIT 20`,
        [auth.runner.id],
      ),
    ]);

    return NextResponse.json(
      {
        offers: offers.rows.map(shapeJob),
        active: active.rows.map(shapeJob),
      },
      {
        headers: {
          "Cache-Control": "no-store, private",
        },
      },
    );
  } catch {
    return errorResponse(
      "Your errand list could not be loaded.",
      503,
    );
  }
}