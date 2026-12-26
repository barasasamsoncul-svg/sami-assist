import { NextResponse, after } from "next/server";
import { randomUUID } from "node:crypto";

import { getCurrentUser } from "@/lib/auth";
import { databasePool } from "@/lib/db";
import { query as runnerQuery } from "@/apps/runner/server/db";
import { getRoadRoute } from "@/lib/location";
import { enqueueRunnerPayoutSync } from "@/lib/payments/runner-payout-sync";
import { queueMpesRefund } from "@/lib/payments/mpesa/refund-queue";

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

const ROUTE_EDIT_CLOSED_RUNNER_STAGES = new Set([
  "delivery_arrived",
  "completed",
]);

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
  const editTargetValue = input.editTarget;
  if (
    editTargetValue !== undefined &&
    !["pickup", "delivery", "add_stop", "stops", "all"].includes(String(editTargetValue))
  ) {
    return responseError("Choose a valid route edit target.", 400);
  }
  const editTarget =
    editTargetValue === "pickup" ||
    editTargetValue === "delivery" ||
    editTargetValue === "add_stop" ||
    editTargetValue === "stops" ||
    editTargetValue === "all"
      ? editTargetValue
      : "all";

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
  let settlementWorkerRequired = false;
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

    const existingProposal = errand.pending_route_change as Record<string, unknown> | null;
    if (
      existingProposal &&
      ["awaiting_runner", "awaiting_payment"].includes(String(existingProposal.status || ""))
    ) {
      await client.query("ROLLBACK");
      return responseError(
        "A route change is already awaiting approval or payment. Complete or decline it before requesting another change.",
        409,
      );
    }

    const activePayment = await client.query(
      "SELECT id FROM public.payment_attempts WHERE errand_id = $1::uuid AND status IN ('initiating', 'pending', 'verification_pending') LIMIT 1",
      [id],
    );
    if (activePayment.rowCount) {
      await client.query("ROLLBACK");
      return responseError("An M-PESA payment is already awaiting confirmation. Wait for its result before changing the route.", 409);
    }

    const runnerJobResult = await runnerQuery<{
      status: string;
      errand_stage: string | null;
      transport_type: string | null;
      route_stop_index: number | string;
    }>(
      "SELECT status, errand_stage, transport_type, route_stop_index FROM public.runner_jobs WHERE customer_errand_ref = $1 LIMIT 1",
      [id],
    );
    const runnerJob = runnerJobResult.rows[0] ?? null;
    if (
      runnerJob &&
      ROUTE_EDIT_CLOSED_RUNNER_STAGES.has(runnerJob.errand_stage ?? "")
    ) {
      await client.query("ROLLBACK");
      return responseError(
        "Route editing is closed once the Runner confirms arrival at drop-off.",
        409,
      );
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

    const previousStops = Array.isArray(errand.route_stops)
      ? errand.route_stops
      : [];
    let latestRunnerJob = runnerJob;
    if (runnerJob) {
      const latestRunnerResult = await runnerQuery<{
        status: string;
        errand_stage: string | null;
        transport_type: string | null;
        route_stop_index: number | string;
      }>(
        "SELECT status, errand_stage, transport_type, route_stop_index FROM public.runner_jobs WHERE customer_errand_ref = $1 LIMIT 1",
        [id],
      );
      latestRunnerJob = latestRunnerResult.rows[0] ?? null;
      if (
        !latestRunnerJob ||
        !["offered", "accepted", "in_progress"].includes(latestRunnerJob.status) ||
        ROUTE_EDIT_CLOSED_RUNNER_STAGES.has(latestRunnerJob.errand_stage ?? "")
      ) {
        await client.query("ROLLBACK");
        return responseError("The Runner has arrived at drop-off or the errand has ended; its route can no longer be changed.", 409);
      }
      if (
        latestRunnerJob.transport_type &&
        latestRunnerJob.transport_type !== transportType
      ) {
        await client.query("ROLLBACK");
        return responseError("The accepted Runner's transport type cannot be changed.", 409);
      }
    }

    const sameCoordinate = (left: unknown, right: unknown) => {
      const a = Number(left);
      const b = Number(right);
      return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 0.000001;
    };
    const pickupUnchanged =
      pickupLabel === String(errand.pickup_location || "") &&
      sameCoordinate(pickupLat, errand.pickup_latitude) &&
      sameCoordinate(pickupLng, errand.pickup_longitude);
    const deliveryUnchanged =
      deliveryLabel === String(errand.destination_location || "") &&
      sameCoordinate(deliveryLat, errand.destination_latitude) &&
      sameCoordinate(deliveryLng, errand.destination_longitude);
    const existingStopsPreserved =
      routeStops.length >= previousStops.length &&
      previousStops.every((stop: RouteStop, index: number) => {
        const proposed = routeStops[index];
        return Boolean(
          proposed &&
          proposed.label === stop.label &&
          sameCoordinate(proposed.latitude, stop.latitude) &&
          sameCoordinate(proposed.longitude, stop.longitude),
        );
      });
    const routeStopsUnchanged =
      routeStops.length === previousStops.length && existingStopsPreserved;
    const completedStopsCount = Math.max(
      0,
      Math.floor(Number(latestRunnerJob?.route_stop_index ?? 0)) || 0,
    );
    const completedStopsPreserved = previousStops
      .slice(0, completedStopsCount)
      .every((stop: RouteStop, index: number) => {
        const proposed = routeStops[index];
        return Boolean(
          proposed &&
          proposed.label === stop.label &&
          sameCoordinate(proposed.latitude, stop.latitude) &&
          sameCoordinate(proposed.longitude, stop.longitude),
        );
      });

    const currentRunnerStage = latestRunnerJob?.errand_stage ?? "";
    const pickupHasArrived = [
      "pickup_arrived",
      "delivery_in_progress",
      "delivery_arrived",
      "completed",
    ].includes(currentRunnerStage);
    const deliveryHasArrived = ["delivery_arrived", "completed"].includes(currentRunnerStage);

    if (pickupHasArrived && !pickupUnchanged) {
      await client.query("ROLLBACK");
      return responseError("Pickup can no longer be changed after the Runner marks arrival at pickup. Drop-off remains editable until its own arrival.", 409);
    }
    if (deliveryHasArrived && !deliveryUnchanged) {
      await client.query("ROLLBACK");
      return responseError("Drop-off can no longer be changed after the Runner marks arrival at drop-off.", 409);
    }

    if (
      (editTarget === "pickup" && (!deliveryUnchanged || !routeStopsUnchanged)) ||
      (editTarget === "delivery" && (!pickupUnchanged || !routeStopsUnchanged)) ||
      (editTarget === "add_stop" && (!pickupUnchanged || !deliveryUnchanged || !existingStopsPreserved)) ||
      (editTarget === "stops" && (!pickupUnchanged || !deliveryUnchanged))
    ) {
      await client.query("ROLLBACK");
      return responseError("This edit only permits changing the selected route location. Keep the other route locations unchanged.", 409);
    }

    const runnerAssigned =
      Boolean(latestRunnerJob) &&
      ["accepted", "in_progress"].includes(latestRunnerJob?.status ?? "");
    const tripStarted =
      runnerAssigned &&
      ["pickup_en_route", "pickup_arrived", "delivery_in_progress"].includes(currentRunnerStage);

    if (tripStarted && editTarget === "all") {
      await client.query("ROLLBACK");
      return responseError("During an active trip, edit pickup and drop-off separately. Each location locks only when the Runner arrives there.", 409);
    }
    if (tripStarted && !completedStopsPreserved) {
      await client.query("ROLLBACK");
      return responseError(
        "Stops the Runner has already completed cannot be moved or removed. You can manage the remaining stops, subject to Runner approval.",
        409,
      );
    }
    if (
      editTarget === "stops" &&
      routeStopsUnchanged
    ) {
      await client.query("ROLLBACK");
      return responseError("Make or remove a stop change before submitting.", 400);
    }
    if (editTarget === "add_stop" && routeStops.length <= previousStops.length) {
      await client.query("ROLLBACK");
      return responseError("Add a new stop before submitting this route change.", 400);
    }

    const sameStop = (left: RouteStop, right: RouteStop) =>
      left.label === right.label &&
      sameCoordinate(left.latitude, right.latitude) &&
      sameCoordinate(left.longitude, right.longitude);
    const addedStops = routeStops.filter((stop) =>
      !previousStops.some((previous: RouteStop) => sameStop(previous, stop)),
    );
    const removedStops = previousStops.filter((previous: RouteStop) =>
      !routeStops.some((stop) => sameStop(previous, stop)),
    );
    const routeStopsChanged = !routeStopsUnchanged;
    const requiresRunnerApproval =
      (tripStarted || (runnerAssigned && addedStops.length > 0)) &&
      (routeStopsChanged || addedStops.length > 0 || !pickupUnchanged || !deliveryUnchanged);

    const succeededPayments = await client.query(
      `SELECT
         COALESCE((SELECT SUM(amount) FROM public.payment_attempts
           WHERE errand_id = $1::uuid AND status = 'succeeded'), 0)
         + COALESCE((SELECT SUM(amount) FROM public.payment_records
           WHERE errand_id = $1::uuid
             AND record_type = 'service_payment'
             AND method = 'M-Pesa'
             AND status IN ('recorded', 'reconciled')
             AND notes = 'Manually recorded by operations.'), 0)
         - COALESCE((SELECT SUM(amount) FROM public.payment_records
           WHERE errand_id = $1::uuid
             AND record_type = 'refund'
             AND method = 'M-Pesa'
             AND status IN ('recorded', 'reconciled')), 0)
         - COALESCE((SELECT SUM(amount) FROM public.mpesa_reversal_outbox
           WHERE errand_id = $1::uuid AND status = 'succeeded'), 0)::numeric AS amount`,
      [id],
    );
    const amountAlreadyPaid = roundMoney(Number(succeededPayments.rows[0]?.amount ?? 0));
    const previousCashDueAmount = Math.max(0, roundMoney(Number(errand.cash_due_amount ?? 0)));
    const previousCashDueProviderEarningAmount = Math.max(
      0,
      roundMoney(Number(errand.cash_due_provider_earning_amount ?? 0)),
    );
    const cashDueAmount = errand.service_payment_method === "in_app"
      ? runnerAssigned && addedStops.length > 0
        ? Math.max(0, roundMoney(serviceFee - amountAlreadyPaid))
        : Math.min(previousCashDueAmount, Math.max(0, roundMoney(serviceFee - amountAlreadyPaid)))
      : 0;
    const addedStopProviderEarning = runnerAssigned && addedStops.length > 0
      ? Math.max(0, roundMoney(providerEarningAmount - Number(errand.provider_earning_amount ?? 0)))
      : 0;
    const cashDueProviderEarningAmount = errand.service_payment_method === "in_app"
      ? Math.min(
          providerEarningAmount,
          Math.max(0, roundMoney(previousCashDueProviderEarningAmount + addedStopProviderEarning)),
        )
      : 0;
    const additionalPaymentAmount =
      errand.service_payment_method === "in_app"
        ? Math.max(0, roundMoney(serviceFee - amountAlreadyPaid - cashDueAmount))
        : 0;
    const requiresPayment = additionalPaymentAmount > 0;
    const routeChangeId = randomUUID();

    const routeProposal = {
      id: routeChangeId,
      editTarget,
      status: requiresRunnerApproval
        ? "awaiting_runner"
        : "awaiting_payment",
      requestedAt: new Date().toISOString(),
      pickupLabel,
      pickupLat,
      pickupLng,
      deliveryLabel,
      deliveryLat,
      deliveryLng,
      routeStops,
      distanceKm,
      routeDistanceMeters,
      routeDurationSeconds,
      transportType,
      transportFareAmount,
      serviceFeeAmount: serviceFee,
      distanceFeeAmount,
      commissionRate,
      commissionAmount,
      providerEarningAmount,
      transportQuoteSnapshot,
      previousServiceFeeAmount: Number(errand.service_fee_amount ?? 0),
      amountAlreadyPaid,
      surplusRefundAmount: errand.service_payment_method === "in_app"
        ? Math.max(0, roundMoney(amountAlreadyPaid - serviceFee))
        : 0,
      additionalPaymentAmount,
      cashDueAmount,
      cashDueProviderEarningAmount,
      cashCollectionAtCompletion: cashDueAmount > 0,
      paymentRequired: requiresPayment,
      paymentStatus: requiresPayment ? "not_started" : "not_required",
      runnerApprovalRequired: requiresRunnerApproval,
      runnerApprovalStatus: requiresRunnerApproval ? "pending" : "not_required",
      completedStopsCount,
      addedStops,
      removedStops,
    };

    if (requiresRunnerApproval || requiresPayment) {
      const saved = await client.query(
        "UPDATE public.errands SET pending_route_change = $2::jsonb, version = version + 1, updated_at = now() WHERE id = $1::uuid RETURNING *",
        [id, JSON.stringify(routeProposal)],
      );
      updatedErrand = saved.rows[0] ?? null;

      await client.query(
        "INSERT INTO public.errand_events (errand_id, actor_id, event_type, from_status, to_status, note, metadata) VALUES ($1::uuid, $2::uuid, 'route_change_requested', $3, $3, $4, $5::jsonb)",
        [
          id,
          user.id,
          errand.status,
          requiresRunnerApproval
            ? "Customer requested a route change while a Runner is assigned. Runner approval is required."
            : "Customer requested a route update that requires an additional in-app service-fee payment.",
          JSON.stringify({
            routeChangeId,
            editTarget,
            pickupChanged: !pickupUnchanged,
            dropoffChanged: !deliveryUnchanged,
            addedStopCount: addedStops.length,
            additionalPaymentAmount,
            cashDueAmount,
            cashCollectionAtCompletion: cashDueAmount > 0,
            requiresRunnerApproval,
            servicePaymentMethod: errand.service_payment_method,
          }),
        ],
      );

      await client.query("COMMIT");
      return NextResponse.json(
        {
          ok: true,
          routeApplied: false,
          pendingRouteChange: {
            id: routeChangeId,
            status: routeProposal.status,
            requiresRunnerApproval,
            requiresPayment,
            additionalPaymentAmount,
            cashDueAmount,
            cashCollectionAtCompletion: cashDueAmount > 0,
            addedStops,
          },
          errand: updatedErrand,
        },
        { headers: { "Cache-Control": "no-store, private" } },
      );
    }

    const paymentStatus = errand.service_payment_method === "cash"
      ? "unpaid"
      : amountAlreadyPaid >= serviceFee
        ? "paid"
        : "unpaid";

    const saved = await client.query(
      "UPDATE public.errands SET pickup_location = $2, pickup_latitude = $3, pickup_longitude = $4, destination_location = $5, destination_latitude = $6, destination_longitude = $7, route_stops = $8::jsonb, distance_km = $9, route_distance_meters = $10, route_duration_seconds = $11, transport_fare_amount = $12, service_fee_amount = $13, distance_fee_amount = $14, commission_rate = $15, commission_amount = $16, provider_earning_amount = $17, transport_quote_snapshot = $18::jsonb, pending_route_change = NULL, payment_status = $19, paid_at = CASE WHEN $20 = 'cash' THEN NULL WHEN $19 = 'paid' THEN COALESCE(paid_at, now()) ELSE NULL END, version = version + 1, updated_at = now() WHERE id = $1::uuid RETURNING *",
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
        paymentStatus,
        errand.service_payment_method,
      ],
    );
    updatedErrand = saved.rows[0] ?? null;

    if (errand.service_payment_method === "in_app" && amountAlreadyPaid > serviceFee + 0.009) {
      const refund = await queueMpesRefund(client, {
        errandId: id,
        customerId: user.id,
        amount: roundMoney(amountAlreadyPaid - serviceFee),
        idempotencyPrefix: `route-reduction:${routeChangeId}`,
        reason: "Approved route reduction returned the excess M-PESA service fee.",
      });
      settlementWorkerRequired = settlementWorkerRequired || refund.queuedCount > 0;
      if (refund.unallocatedAmount > 0.009) {
        await client.query(
          `INSERT INTO public.errand_events
            (errand_id,actor_id,event_type,from_status,to_status,note,metadata)
           VALUES ($1::uuid,$2::uuid,'mpesa_refund_reconciliation_required',$3,$3,
             'The route reduction created a surplus that could not be matched to a reversible STK receipt.',$4::jsonb)`,
          [id, user.id, errand.status, JSON.stringify({ routeChangeId, unallocatedAmount: refund.unallocatedAmount })],
        );
      }
    }
    await enqueueRunnerPayoutSync(client, {
      errandId: id,
      payoutAmount: providerEarningAmount,
      currency: String(errand.currency || "KES"),
    });
    settlementWorkerRequired = true;

    await client.query(
      "INSERT INTO public.errand_events (errand_id, actor_id, event_type, from_status, to_status, note, metadata) VALUES ($1::uuid, $2::uuid, 'route_updated', $3, $3, 'Customer updated the route and the new route was applied.', $4::jsonb)",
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
          servicePaymentMethod: errand.service_payment_method,
        }),
      ],
    );

    await client.query("COMMIT");
    if (settlementWorkerRequired) {
      after(async () => {
        const secret = process.env.CRON_SECRET?.trim();
        if (!secret) return;
        const base = process.env.APP_URL?.trim() || new URL(request.url).origin;
        await fetch(new URL("/api/internal/platform-recovery", base), {
          method: "POST",
          headers: { Authorization: `Bearer ${secret}` },
          cache: "no-store",
        }).catch((cause) => console.error("[SaMi Customer route] Settlement recovery wake failed.", cause instanceof Error ? cause.message : "unknown"));
      });
    }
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

  return NextResponse.json(
    { ok: true, routeApplied: true, errand: updatedErrand },
    { headers: { "Cache-Control": "no-store, private" } },
  );
}
