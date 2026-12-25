import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth";
import { databasePool } from "@/lib/db";
import { query as runnerQuery } from "@/apps/runner/server/db";
import { getRoadRoute } from "@/lib/location";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteStop = {
  label: string;
  latitude: number;
  longitude: number;
};

type Coordinate = {
  lat: number;
  lng: number;
};

type RouteContext = {
  params: Promise<{ id: string }> | { id: string };
};

function responseError(message: string, status = 400) {
  return NextResponse.json(
    { error: message },
    { status, headers: { "Cache-Control": "no-store, private" } },
  );
}

function text(value: unknown, maxLength: number): string {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function coordinate(value: unknown, min: number, max: number): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= min && number <= max ? number : null;
}

function parseStops(value: unknown): { stops: RouteStop[]; error: string | null } {
  if (value === null || value === undefined) return { stops: [], error: null };
  if (!Array.isArray(value)) return { stops: [], error: "Additional stops must be a list." };
  if (value.length > 5) return { stops: [], error: "A delivery can contain no more than five additional stops." };

  const stops: RouteStop[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return { stops: [], error: "One of the additional stops is invalid." };
    }
    const row = entry as Record<string, unknown>;
    const label = text(row.label, 300);
    const latitude = coordinate(row.latitude ?? row.lat, -90, 90);
    const longitude = coordinate(row.longitude ?? row.lng, -180, 180);
    if (!label || latitude === null || longitude === null) {
      return { stops: [], error: "Choose a valid address for every additional stop." };
    }
    stops.push({ label, latitude, longitude });
  }
  return { stops, error: null };
}

async function getRoute(points: Coordinate[]) {
  if (points.length < 2 || points.length > 7) {
    throw new Error("The route must have a pickup, drop-off and no more than five additional stops.");
  }
  const legs = [];
  for (let index = 1; index < points.length; index += 1) {
    legs.push(await getRoadRoute(points[index - 1]!, points[index]!));
  }
  return {
    distanceKm: legs.reduce((total, leg) => total + Number(leg.distanceKm || 0), 0),
    distanceMeters: legs.reduce((total, leg) => total + Number(leg.distanceMeters || 0), 0),
    durationSeconds: legs.reduce((total, leg) => total + Number(leg.durationSeconds || 0), 0),
    coordinates: legs.flatMap((leg, index) =>
      index === 0 ? leg.coordinates : leg.coordinates.slice(1),
    ),
  };
}

function calculateTransportFare(
  rule: Record<string, unknown>,
  distanceKm: number,
  multiplier: number,
): number {
  const baseFare = Number(rule.base_fare);
  const distanceRate = Number(rule.distance_rate_per_km);
  const minimumFare = Number(rule.minimum_fare);
  return Math.round(Math.max(minimumFare, baseFare + distanceKm * distanceRate) * multiplier);
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

export async function PATCH(request: Request, context: RouteContext) {
  if (request.headers.get("x-sami-client") !== "native" || request.headers.get("origin")) {
    return responseError("This route can only be updated from the SaMi Customer app.", 403);
  }

  const user = await getCurrentUser(request).catch(() => null);
  if (!user || user.role !== "customer") {
    return responseError("Sign in with your Customer account to update this route.", 401);
  }

  const { id } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    return responseError("A valid errand is required.", 400);
  }

  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return responseError("Route details are required.", 400);
  }
  const input = body as Record<string, unknown>;
  const pickupLabel = text(input.pickupLabel, 300);
  const deliveryLabel = text(input.deliveryLabel, 300);
  const pickupLat = coordinate(input.pickupLat, -90, 90);
  const pickupLng = coordinate(input.pickupLng, -180, 180);
  const deliveryLat = coordinate(input.deliveryLat, -90, 90);
  const deliveryLng = coordinate(input.deliveryLng, -180, 180);
  const parsedStops = parseStops(input.routeStops);

  if (parsedStops.error) return responseError(parsedStops.error, 400);
  if (
    !pickupLabel || !deliveryLabel ||
    pickupLat === null || pickupLng === null ||
    deliveryLat === null || deliveryLng === null
  ) {
    return responseError("Select valid pickup and drop-off locations.", 400);
  }

  const client = await databasePool().connect();
  let updatedErrand: Record<string, unknown> | null = null;
  let runnerProjection: {
    pickupLabel: string;
    pickupLat: number;
    pickupLng: number;
    deliveryLabel: string;
    deliveryLat: number;
    deliveryLng: number;
    distanceKm: number;
    providerEarning: number;
    routeStops: RouteStop[];
  } | null = null;

  try {
    await client.query("BEGIN");

    const selected = await client.query(
      "SELECT * FROM public.errands WHERE id = $1::uuid AND customer_id = $2::uuid FOR UPDATE",
      [id, user.id],
    );
    const errand = selected.rows[0];
    if (!errand) {
      await client.query("ROLLBACK");
      return responseError("This delivery could not be found.", 404);
    }

    if (errand.category !== "pickup_delivery") {
      await client.query("ROLLBACK");
      return responseError("Route editing is available for Pick Up & Deliver errands only.", 409);
    }

    if (!["requested", "assigned", "accepted", "in_progress"].includes(errand.status)) {
      await client.query("ROLLBACK");
      return responseError("This route can no longer be changed.", 409);
    }

    if (errand.payment_status === "paid") {
      await client.query("ROLLBACK");
      return responseError("This route cannot be changed after its service payment has been confirmed.", 409);
    }

    const runnerJobResult = await runnerQuery<{
      status: string;
      errand_stage: string | null;
      transport_type: string | null;
    }>(
      "SELECT status, errand_stage, transport_type FROM public.runner_jobs WHERE customer_errand_ref = $1 LIMIT 1",
      [id],
    );
    const runnerJob = runnerJobResult.rows[0] ?? null;
    if (
      runnerJob &&
      ["pickup_arrived", "delivery_in_progress", "delivery_arrived", "completed"].includes(
        runnerJob.errand_stage ?? "",
      )
    ) {
      await client.query("ROLLBACK");
      return responseError("The route can only be changed before your Runner confirms arrival at pickup.", 409);
    }

    const transportType = String(errand.transport_type || "");
    if (!["bicycle", "motorbike", "vehicle"].includes(transportType)) {
      await client.query("ROLLBACK");
      return responseError("The selected transport option could not be verified.", 409);
    }
    if (runnerJob?.transport_type && runnerJob.transport_type !== transportType) {
      await client.query("ROLLBACK");
      return responseError("The accepted Runner's transport type cannot be changed.", 409);
    }

    const routeStops = parsedStops.stops;
    const points: Coordinate[] = [
      { lat: pickupLat, lng: pickupLng },
      ...routeStops.map((stop) => ({ lat: stop.latitude, lng: stop.longitude })),
      { lat: deliveryLat, lng: deliveryLng },
    ];
    const route = await getRoute(points);
    const distanceKm = Math.round(route.distanceKm * 100) / 100;
    const routeDistanceMeters = Math.round(route.distanceMeters);
    const routeDurationSeconds = Math.round(route.durationSeconds);

    const pricingResult = await client.query(
      "SELECT commission_rate, low_priority_multiplier, standard_priority_multiplier, high_priority_multiplier, urgent_priority_multiplier FROM public.service_pricing WHERE category = 'pickup_delivery' AND enabled = true LIMIT 1",
    );
    const serviceRule = pricingResult.rows[0];
    if (!serviceRule) {
      await client.query("ROLLBACK");
      return responseError("Transport pricing is temporarily unavailable.", 503);
    }

    const transportResult = await client.query(
      "SELECT base_fare, distance_rate_per_km, minimum_fare FROM public.transport_pricing WHERE category = 'pickup_delivery' AND transport_type = $1 AND enabled = true LIMIT 1",
      [transportType],
    );
    const transportRule = transportResult.rows[0];
    if (!transportRule) {
      await client.query("ROLLBACK");
      return responseError("The selected transport option is currently unavailable.", 409);
    }

    const priority = ["low", "standard", "high", "urgent"].includes(errand.priority)
      ? errand.priority
      : "standard";
    const multiplier = Number(
      serviceRule[priority + "_priority_multiplier"] ??
      serviceRule.standard_priority_multiplier ??
      1,
    );
    const transportFareAmount = calculateTransportFare(
      transportRule,
      distanceKm,
      multiplier,
    );
    const itemSizeFee = Number(errand.item_size_fee_amount ?? 0);
    const valueSurcharge = Number(errand.value_surcharge_amount ?? 0);
    const serviceFee = Math.round(transportFareAmount + itemSizeFee + valueSurcharge);
    const commissionRate = Number(serviceRule.commission_rate);
    const commissionAmount = roundMoney((serviceFee * commissionRate) / 100);
    const providerEarningAmount = roundMoney(serviceFee - commissionAmount);
    const distanceFeeAmount = roundMoney(
      distanceKm * Number(transportRule.distance_rate_per_km) * multiplier,
    );
    const transportQuoteSnapshot = {
      version: 2,
      category: "pickup_delivery",
      transportType,
      currency: "KES",
      baseFare: Number(transportRule.base_fare),
      distanceRatePerKm: Number(transportRule.distance_rate_per_km),
      minimumFare: Number(transportRule.minimum_fare),
      distanceKm,
      routeDistanceMeters,
      routeDurationSeconds,
      routeStops,
      priority,
      priorityMultiplier: multiplier,
      transportFareAmount,
      itemSizeFee,
      valueSurcharge,
      serviceFee,
      commissionRate,
      quotedAt: new Date().toISOString(),
    };

    const saved = await client.query(
      "UPDATE public.errands SET pickup_location = $2, pickup_latitude = $3, pickup_longitude = $4, destination_location = $5, destination_latitude = $6, destination_longitude = $7, route_stops = $8::jsonb, distance_km = $9, route_distance_meters = $10, route_duration_seconds = $11, transport_fare_amount = $12, service_fee_amount = $13, distance_fee_amount = $14, commission_rate = $15, commission_amount = $16, provider_earning_amount = $17, transport_quote_snapshot = $18::jsonb, version = version + 1, updated_at = now() WHERE id = $1::uuid RETURNING *",
      [
        id,
        pickupLabel,
        pickupLat,
        pickupLng,
        deliveryLabel,
        deliveryLat,
        deliveryLng,
        JSON.stringify(routeStops),
        distanceKm,
        routeDistanceMeters,
        routeDurationSeconds,
        transportFareAmount,
        serviceFee,
        distanceFeeAmount,
        commissionRate,
        commissionAmount,
        providerEarningAmount,
        JSON.stringify(transportQuoteSnapshot),
      ],
    );
    updatedErrand = saved.rows[0] ?? null;

    await client.query(
      "INSERT INTO public.errand_events (errand_id, actor_id, event_type, from_status, to_status, note, metadata) VALUES ($1::uuid, $2::uuid, 'route_updated', $3, $3, 'Customer updated the route before Runner arrival.', $4::jsonb)",
      [
        id,
        user.id,
        errand.status,
        JSON.stringify({
          stopCount: routeStops.length,
          distanceKm,
          previousTransportFare: Number(errand.transport_fare_amount ?? 0),
          updatedTransportFare: transportFareAmount,
          transportType,
        }),
      ],
    );

    runnerProjection = {
      pickupLabel,
      pickupLat,
      pickupLng,
      deliveryLabel,
      deliveryLat,
      deliveryLng,
      distanceKm,
      providerEarning: providerEarningAmount,
      routeStops,
    };

    await client.query("COMMIT");
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error(
      "[SaMi Customer Route] Update failed.",
      cause instanceof Error ? cause.message : "Unknown error",
    );
    return responseError(
      cause instanceof Error && cause.message
        ? cause.message
        : "The route could not be updated. Please try again.",
      503,
    );
  } finally {
    client.release();
  }

  // The Customer errand is the canonical route record. Refresh the Runner's
  // mirrored dispatch projection so any still-active assignment receives the
  // same addresses, distance, payout and ordered stop list.
  if (runnerProjection) {
    try {
      await runnerQuery(
        "UPDATE public.runner_jobs SET pickup_label = $2, pickup_latitude = $3, pickup_longitude = $4, destination_label = $5, destination_latitude = $6, destination_longitude = $7, distance_km = $8, runner_payout_amount = $9, source_projection = COALESCE(source_projection, '{}'::jsonb) || jsonb_build_object('routeStops', $10::jsonb) WHERE customer_errand_ref = $1 AND status IN ('offered', 'accepted', 'in_progress') AND errand_stage IN ('accepted', 'pickup_en_route')",
        [
          id,
          runnerProjection.pickupLabel,
          runnerProjection.pickupLat,
          runnerProjection.pickupLng,
          runnerProjection.deliveryLabel,
          runnerProjection.deliveryLat,
          runnerProjection.deliveryLng,
          runnerProjection.distanceKm,
          runnerProjection.providerEarning,
          JSON.stringify(runnerProjection.routeStops),
        ],
      );
    } catch (cause) {
      console.error(
        "[SaMi Customer Route] Runner route projection refresh failed.",
        cause instanceof Error ? cause.message : "Unknown error",
      );
    }
  }

  return NextResponse.json(
    { ok: true, errand: updatedErrand },
    { headers: { "Cache-Control": "no-store, private" } },
  );
}
