import { NextResponse } from "next/server";

import {
  authenticateAdmin,
  isSameOrigin,
} from "@/apps/admin/server/auth";

import { query } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const response = (body: object, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store, private",
    },
  });

const allowedCategories = new Set([
  "pickup_delivery",
  "shopping",
]);

const allowedTransportTypes = new Set([
  "bicycle",
  "motorbike",
  "vehicle",
]);

function readAmount(value: unknown): number | null {
  if (
    typeof value !== "number" &&
    typeof value !== "string"
  ) {
    return null;
  }

  if (
    typeof value === "string" &&
    value.trim() === ""
  ) {
    return null;
  }

  const amount = Number(value);

  return Number.isFinite(amount) ? amount : null;
}

export async function GET(request: Request) {
  const auth = await authenticateAdmin(request);

  if (auth.response) return auth.response;

  try {
    const result = await query(
      `SELECT
         category,
         transport_type,
         base_fare,
         distance_rate_per_km,
         minimum_fare,
         enabled,
         updated_at
       FROM public.transport_pricing
       ORDER BY category, transport_type`,
    );

    const pricing = result.rows.map((row: any) => ({
      category: row.category,
      transport_type: row.transport_type,
      base_fare: Number(row.base_fare),
      distance_rate_per_km: Number(
        row.distance_rate_per_km,
      ),
      minimum_fare: Number(row.minimum_fare),
      enabled: Boolean(row.enabled),
      updated_at: row.updated_at,
    }));

    return response({
      ok: true,
      pricing,
    });
  } catch {
    return response(
      {
        ok: false,
        error: "Transport pricing could not be loaded.",
      },
      503,
    );
  }
}

export async function PATCH(request: Request) {
  if (!isSameOrigin(request)) {
    return response(
      {
        ok: false,
        error: "Invalid request origin.",
      },
      403,
    );
  }

  const auth = await authenticateAdmin(request);

  if (auth.response) return auth.response;

  const body = await request.json().catch(() => null);

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body)
  ) {
    return response(
      {
        ok: false,
        error: "Invalid pricing request.",
      },
      400,
    );
  }

  const input = body as Record<string, unknown>;

  const category =
    typeof input.category === "string"
      ? input.category.trim()
      : "";

  const transportType =
    typeof input.transportType === "string"
      ? input.transportType.trim()
      : "";

  const baseFare = readAmount(input.baseFare);
  const distanceRate = readAmount(
    input.distanceRatePerKm,
  );
  const minimumFare = readAmount(input.minimumFare);

  const enabled = input.enabled;

  if (!allowedCategories.has(category)) {
    return response(
      { ok: false, error: "Choose a valid errand category." },
      400,
    );
  }

  if (!allowedTransportTypes.has(transportType)) {
    return response(
      { ok: false, error: "Choose a valid transport type." },
      400,
    );
  }

  if (
    baseFare === null ||
    baseFare < 0 ||
    baseFare > 1000000
  ) {
    return response(
      { ok: false, error: "Enter a valid base fare." },
      400,
    );
  }

  if (
    distanceRate === null ||
    distanceRate < 0 ||
    distanceRate > 100000
  ) {
    return response(
      { ok: false, error: "Enter a valid distance rate." },
      400,
    );
  }

  if (
    minimumFare === null ||
    minimumFare < 0 ||
    minimumFare > 1000000
  ) {
    return response(
      { ok: false, error: "Enter a valid minimum fare." },
      400,
    );
  }

  if (typeof enabled !== "boolean") {
    return response(
      { ok: false, error: "Choose whether this option is enabled." },
      400,
    );
  }

  if (
    enabled &&
    baseFare === 0 &&
    distanceRate === 0 &&
    minimumFare === 0
  ) {
    return response(
      {
        ok: false,
        error: "Configure at least one fare amount before enabling this option.",
      },
      400,
    );
  }

  try {
    const result = await query(
      `UPDATE public.transport_pricing
       SET
         base_fare = $3,
         distance_rate_per_km = $4,
         minimum_fare = $5,
         enabled = $6,
         updated_at = now()
       WHERE category = $1
         AND transport_type = $2
       RETURNING
         category,
         transport_type,
         base_fare,
         distance_rate_per_km,
         minimum_fare,
         enabled,
         updated_at`,
      [
        category,
        transportType,
        baseFare,
        distanceRate,
        minimumFare,
        enabled,
      ],
    );

    if (!result.rows.length) {
      return response(
        {
          ok: false,
          error: "Transport pricing option was not found.",
        },
        404,
      );
    }

    const row = result.rows[0];

    return response({
      ok: true,
      message: "Transport pricing saved.",
      pricing: {
        ...row,
        base_fare: Number(row.base_fare),
        distance_rate_per_km: Number(
          row.distance_rate_per_km,
        ),
        minimum_fare: Number(row.minimum_fare),
        enabled: Boolean(row.enabled),
      },
    });
  } catch {
    return response(
      {
        ok: false,
        error: "Transport pricing could not be saved.",
      },
      503,
    );
  }
}