import { NextResponse } from "next/server";

import { authenticateRunner } from "@/apps/runner/server/auth";
import { query as customerQuery } from "@/lib/db";
import { query } from "@/apps/runner/server/db";
import { errorResponse } from "@/apps/runner/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type CustomerErrandRouteRow = {
  pickup_location: string | null;
  pickup_latitude: number | string | null;
  pickup_longitude: number | string | null;
  destination_location: string | null;
  destination_latitude: number | string | null;
  destination_longitude: number | string | null;
  distance_km: number | string | null;
  provider_earning_amount: number | string | null;
  route_stops: Array<{ label: string; latitude: number | string; longitude: number | string }> | null;
};

type IncomingErrandRow = {
  id: string;
  customer_errand_ref: string;
  public_code: string;
  title: string;
  category: string;
  description: string;
  customer_name: string | null;
  server_now: string | Date;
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
  expires_at: string;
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

function shapeIncomingErrand(
  row: IncomingErrandRow,
  customerRoute: CustomerErrandRouteRow | null,
) {
  const routeStops = Array.isArray(customerRoute?.route_stops)
    ? customerRoute.route_stops.flatMap((stop) => {
        const latitude = Number(stop.latitude);
        const longitude = Number(stop.longitude);
        return stop.label && Number.isFinite(latitude) && Number.isFinite(longitude)
          ? [{ label: stop.label, latitude, longitude }]
          : [];
      })
    : [];
  return {
    id: row.id,
    publicCode: row.public_code,
    title: row.title,
    category: row.category,
    description: row.description,
    customerName: row.customer_name?.trim() || null,

    pickupLabel:
      customerRoute?.pickup_location?.trim() || row.pickup_label,
    pickupCoordinates: {
      latitude: nullableNumber(
        customerRoute?.pickup_latitude ?? row.pickup_latitude,
      ),
      longitude: nullableNumber(
        customerRoute?.pickup_longitude ?? row.pickup_longitude,
      ),
    },

    destinationLabel:
      customerRoute?.destination_location?.trim() || row.destination_label,
    destinationCoordinates: {
      latitude: nullableNumber(
        customerRoute?.destination_latitude ?? row.destination_latitude,
      ),
      longitude: nullableNumber(
        customerRoute?.destination_longitude ?? row.destination_longitude,
      ),
    },
    routeStops,

    distanceKm: nullableNumber(
      customerRoute?.distance_km ?? row.distance_km,
    ),
    runnerPayoutAmount: nullableNumber(
      customerRoute?.provider_earning_amount ?? row.runner_payout_amount,
    ),
    currency: row.currency,
    status: row.status,
    offerExpiresAt: row.expires_at,
    offerServerNow:
  row.server_now instanceof Date
    ? row.server_now.toISOString()
    : row.server_now,
  };
}

export async function GET(request: Request) {
  try {
    const auth = await authenticateRunner(request);

    if (auth.response) {
      return auth.response;
    }

    const result = await query<IncomingErrandRow>(
      `SELECT
         j.id,
         j.customer_errand_ref,
         j.public_code,
         j.title,
         j.category,
         j.description,
         j.source_projection->>'customerName' AS customer_name,
        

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

         o.expires_at,
         clock_timestamp() AS server_now

       FROM public.runner_job_offers AS o

       JOIN public.runner_jobs AS j
         ON j.id = o.job_id

       WHERE o.runner_id = $1
         AND o.offer_status = 'offered'
         AND o.expires_at > now()

         AND j.status = 'offered'
         AND j.accepted_runner_id IS NULL
      AND j.source_projection->>'source' = 'automatic_dispatch'

       ORDER BY o.created_at ASC
       LIMIT 1`,
      [auth.runner.id],
    );

    const row = result.rows[0] ?? null;

    let customerRoute: CustomerErrandRouteRow | null = null;
    if (row?.customer_errand_ref) {
      const customerRouteResult = await customerQuery<CustomerErrandRouteRow>(
        `SELECT
           pickup_location,
           pickup_latitude,
           pickup_longitude,
           destination_location,
           destination_latitude,
           destination_longitude,
           distance_km,
           provider_earning_amount,
           route_stops
         FROM public.errands
         WHERE id = $1::uuid
         LIMIT 1`,
        [row.customer_errand_ref],
      );
      customerRoute = customerRouteResult.rows[0] ?? null;
    }

    return NextResponse.json(
      {
        incomingErrand: row
          ? shapeIncomingErrand(row, customerRoute)
          : null,
      },
      {
        headers: {
          "Cache-Control": "no-store, private",
        },
      },
    );
  } catch (cause) {
    console.error(
      "[SaMi Runner] Incoming errand lookup failed.",
      cause instanceof Error
        ? cause.message
        : "unknown error",
    );

    return errorResponse(
      "The incoming errand could not be loaded.",
      503,
    );
  }
}