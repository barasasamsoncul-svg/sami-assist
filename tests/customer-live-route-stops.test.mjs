import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Customer route schema persists at most five ordered stops", () => {
  const migration = read("../database/migrations/2026-12-25-customer-route-stops.sql");
  assert.match(migration, /ADD COLUMN IF NOT EXISTS route_stops jsonb NOT NULL DEFAULT '\[\]'/);
  assert.match(migration, /jsonb_array_length\(route_stops\) <= 5/);
});

test("transport quotes calculate a road route through every ordered stop", () => {
  const dispatch = read("../app/api/dispatch/route.ts");
  assert.match(dispatch, /function parseRouteStops/);
  assert.match(dispatch, /parsed\.length > 5/);
  assert.match(dispatch, /function getRoadRouteThroughStops/);
  assert.match(dispatch, /routePoints = \[/);
  assert.match(dispatch, /\.\.\.parsedStops\.stops\.map/);
  assert.match(dispatch, /getRoadRouteThroughStops\(routePoints\)/);
  assert.ok(dispatch.includes("const distanceKm = Math.round(route.distanceKm * 100) / 100"));
  assert.match(dispatch, /coordinates: route\.coordinates/);
});

test("errand creation saves stop list and uses it in the pricing snapshot", () => {
  const dispatch = read("../app/api/dispatch/route.ts");
  assert.match(dispatch, /parseRouteStops\(body\.routeStops\)/);
  assert.match(dispatch, /JSON\.stringify\(routeStops\)/);
  assert.match(dispatch, /route_stops/);
  assert.match(dispatch, /routeStops,/);
});

test("live route edits persist route, fare and ordered stops without changing transport", () => {
  const routeApi = read("../app/api/customer/errands/[id]/route/route.ts");
  assert.match(routeApi, /errand_stage/);
  assert.match(routeApi, /pickup_arrived/);
  assert.match(routeApi, /runnerJob\.transport_type !== transportType/);
  assert.match(routeApi, /route_stops = \$8::jsonb/);
  assert.match(routeApi, /transport_fare_amount = \$12/);
  assert.match(routeApi, /service_fee_amount = \$13/);
  assert.match(routeApi, /routeStops/);
});

test("automatic Runner dispatch retains customer route stops", () => {
  const dispatch = read("../app/api/internal/runner-dispatch/route.ts");
  assert.match(dispatch, /e\.route_stops/);
  assert.match(dispatch, /routeStops: Array\.isArray\(errand\.route_stops\)/);
});

test("Customer route selection exposes a five-stop editor and includes stops in quotes", () => {
  const screen = read("../apps/mobile/src/components/RouteSelectionScreen.tsx");
  assert.match(screen, /MAX_ROUTE_STOPS = 5/);
  assert.match(screen, /STOP_LOCATION_SLOTS/);
  assert.match(screen, /Add stop/);
  assert.match(screen, /routeStopsJson/);
  assert.match(screen, /stops: routeStopsJson/);
  assert.match(screen, /isLiveTrackingEdit\) return/);
  assert.match(screen, /apiRequest[\s\S]*method: "PATCH"/);
  assert.match(screen, /Accept new price/);
  assert.match(screen, /addStopOnOpen/);
});

test("Customer live tracking locks route edits from the authoritative Runner stage", () => {
  const screen = read("../apps/mobile/src/components/CustomerLiveTrackingScreen.tsx");
  const locationApi = read("../app/api/customer/errands/[id]/runner-location/route.ts");
  assert.match(screen, /route_stops/);
  assert.ok(screen.includes("STOP {index + 1}"));
  assert.match(screen, /const canEditTrackedRoute/);
  assert.match(screen, /liveRunnerStage/);
  assert.match(screen, /pickup_arrived/);
  assert.match(screen, /Add stop/);
  assert.doesNotMatch(screen, /distanceText/);
  assert.doesNotMatch(screen, /etaText/);
  assert.match(screen, /paymentCategoryLabel/);
  assert.ok(screen.includes("You will pay ${paymentAmountText} in cash to your Runner"));
  assert.ok(locationApi.includes("SELECT j.errand_stage"));
  assert.match(locationApi, /errandStage: runnerErrandStage/);
});
