import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  getRunnerMarkerRotation,
  getRunnerTransportMarkerType,
  isCurrentRunnerLocationRequest,
  isRunnerFixTimestampOrdered,
  shouldAnimateRunnerFix,
  shouldFrameCustomerTrackingRoute,
} from "../apps/mobile/src/components/customer-live-tracking-logic.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Customer live tracking renders only the transport-mode icon for the Runner map marker", () => {
  const screen = read("../apps/mobile/src/components/CustomerLiveTrackingScreen.tsx");
  const markerStart = screen.indexOf("<AnimatedRunnerMarker\n");
  const markerEnd = screen.indexOf("</AnimatedRunnerMarker>", markerStart);
  assert.ok(markerStart >= 0 && markerEnd > markerStart, "Animated Runner marker must exist");
  const marker = screen.slice(markerStart, markerEnd);

  assert.match(screen, /import MapView, \{ AnimatedRegion, Marker, Polyline, PROVIDER_GOOGLE \}/);
  assert.match(marker, /coordinate=\{runnerAnimatedCoordinateRef\.current\}/);
  assert.match(screen, /AnimatedRunnerMarker = Marker\.Animated as unknown as ComponentType/);
  assert.match(marker, /accessibilityLabel=/);
  assert.match(marker, /<Ionicons[\s\S]*name=\{/);
  assert.match(screen, /getRunnerTransportMarkerType\(customerRunnerVehicle\?\.vehicleType\)/);
  assert.match(marker, /runnerMarkerTransportType/);
  assert.doesNotMatch(marker, /errand\.transport_type/);
  assert.doesNotMatch(marker, /\btitle=|\bdescription=|pinColor=/);
  assert.match(marker, /name="motorbike"/);
  assert.match(marker, /"bicycle"/);
  assert.match(marker, /"car"/);
});

test("approved Runner vehicle aliases select the correct moving transport glyph", () => {
  assert.equal(getRunnerTransportMarkerType("bike"), "bicycle");
  assert.equal(getRunnerTransportMarkerType("bicycle"), "bicycle");
  assert.equal(getRunnerTransportMarkerType("motorbike"), "motorbike");
  assert.equal(getRunnerTransportMarkerType("motorcycle"), "motorbike");
  assert.equal(getRunnerTransportMarkerType("vehicle"), "vehicle");
  assert.equal(getRunnerTransportMarkerType("car"), "vehicle");
  assert.equal(getRunnerTransportMarkerType("van"), "vehicle");
  assert.equal(getRunnerTransportMarkerType("other"), "vehicle");
  assert.equal(getRunnerTransportMarkerType(null), null);
  assert.equal(getRunnerTransportMarkerType("unknown"), null);
});

test("fresh Runner GPS fixes animate only across a short, continuous fresh interval", () => {
  assert.equal(shouldAnimateRunnerFix(1_000, true, 5_000, true), true);
  assert.equal(shouldAnimateRunnerFix(1_000, false, 5_000, true), false);
  assert.equal(shouldAnimateRunnerFix(1_000, true, 5_000, false), false);
  assert.equal(shouldAnimateRunnerFix(1_000, true, 13_001, true), false);
  assert.equal(shouldAnimateRunnerFix(1_000, true, 1_000, true), false);
  assert.equal(shouldAnimateRunnerFix(5_000, true, 4_000, true), false);
});

test("Runner GPS timestamps never let an older response replace a newer marker fix", () => {
  assert.equal(isRunnerFixTimestampOrdered(null, 1_000), true);
  assert.equal(isRunnerFixTimestampOrdered(1_000, 1_000), true);
  assert.equal(isRunnerFixTimestampOrdered(1_000, 2_000), true);
  assert.equal(isRunnerFixTimestampOrdered(2_000, 1_000), false);
  assert.equal(isRunnerFixTimestampOrdered(1_000, Number.NaN), false);
});

test("side-facing transport icons are rotated from their east-facing artwork to GPS heading", () => {
  assert.equal(getRunnerMarkerRotation(90, 4, true, "bicycle"), 0);
  assert.equal(getRunnerMarkerRotation(0, 4, true, "bicycle"), 270);
  assert.equal(getRunnerMarkerRotation(180, 4, true, "motorbike"), 90);
  assert.equal(getRunnerMarkerRotation(270, 4, true, "motorbike"), 180);
  assert.equal(getRunnerMarkerRotation(90, 4, true, "vehicle"), 90);
  assert.equal(getRunnerMarkerRotation(0, 4, true, "vehicle"), 0);
  assert.equal(getRunnerMarkerRotation(90, 1.49, true, "bicycle"), null);
  assert.equal(getRunnerMarkerRotation(90, 4, false, "vehicle"), null);
  assert.equal(getRunnerMarkerRotation(360, 4, true, "bicycle"), null);
  assert.equal(getRunnerMarkerRotation(null, 4, true, "motorbike"), null);
  assert.equal(getRunnerMarkerRotation(90, 4, true, null), null);
  assert.equal(getRunnerMarkerRotation(90, 4, true, undefined), null);
  assert.equal(getRunnerMarkerRotation(90, 4, true, "unknown"), null);
});

test("late location responses from a previous errand cannot update the current screen", () => {
  assert.equal(isCurrentRunnerLocationRequest(7, 7), true);
  assert.equal(isCurrentRunnerLocationRequest(6, 7), false);
  assert.equal(isCurrentRunnerLocationRequest(7, 8), false);
});

test("the map reframes on route changes or explicit invalidation, not on every GPS movement", () => {
  assert.equal(shouldFrameCustomerTrackingRoute(true, 700, 30, true), true);
  assert.equal(shouldFrameCustomerTrackingRoute(true, 700, 30, false), false);
  assert.equal(shouldFrameCustomerTrackingRoute(false, 700, 30, true), false);
  assert.equal(shouldFrameCustomerTrackingRoute(true, 0, 30, true), false);
  assert.equal(shouldFrameCustomerTrackingRoute(true, 700, 1, true), false);
});

test("Customer tracking sheet handles vertical swipes across its full overlay", () => {
  const screen = read("../apps/mobile/src/components/CustomerLiveTrackingScreen.tsx");
  const handleMarker = screen.indexOf("{/* FULL-WIDTH SHEET DRAG AREA */}");
  const sheetRootStart = screen.lastIndexOf("<Animated.View", handleMarker);
  const rootOpeningEnd = screen.indexOf(">", screen.indexOf('overflow: "hidden"', sheetRootStart));
  const rootClose = screen.indexOf("</Animated.View>", handleMarker);
  const contentMarker = screen.indexOf("{/* CONTENT-SIZED TRACKING PANEL */}", handleMarker);

  assert.ok(handleMarker >= 0 && sheetRootStart >= 0, "Tracking sheet root must exist");
  assert.ok(rootOpeningEnd > sheetRootStart, "Tracking sheet root must open correctly");
  assert.ok(
    screen.slice(sheetRootStart, rootOpeningEnd).includes("{...sheetPanResponder.panHandlers}"),
    "Vertical gesture responder must be attached to the full overlay",
  );
  assert.ok(contentMarker > handleMarker && rootClose > contentMarker,
    "The sheet content must remain inside the gesture-enabled overlay");
  assert.equal(
    screen.slice(handleMarker, contentMarker).includes("{...sheetPanResponder.panHandlers}"),
    false,
    "Gesture handling must not be limited to the top handle",
  );
});

test("Customer tracking wires request serialization, errand epochs, route refitting and animated fixes", () => {
  const screen = read("../apps/mobile/src/components/CustomerLiveTrackingScreen.tsx");
  assert.match(screen, /runnerLocationRequestInFlightRef\.current/);
  assert.match(screen, /runnerLocationEpochRef\.current/);
  assert.match(screen, /isCurrentRunnerLocationRequest\(requestEpoch, runnerLocationEpochRef\.current\)/);
  assert.match(screen, /isRunnerFixTimestampOrdered\(/);
  assert.match(screen, /shouldAnimateRunnerFix\(/);
  assert.match(screen, /shouldFrameCustomerTrackingRoute\(/);
  assert.match(screen, /trackingRouteFrameKey/);
  assert.match(screen, /Animated\.parallel\(\[/);
  assert.match(screen, /animatedCoordinate\.setValue\(nextRegion\)/);
  assert.ok(
    screen.includes("}, [id, runnerTrackingActive, runnerMarkerTransportType]);"),
    "Runner location refresh must follow the accepted dispatch state and resolved vehicle type",
  );
  assert.match(screen, /lifecycle\.lifecycle\?\.dispatch\.status === "accepted"/);
  assert.match(screen, /if \(!runnerTrackingActive\) return;/);
  assert.ok(
    screen.includes('{runner &&\n  runnerAnimatedCoordinateRef.current &&\n  runnerMarkerTransportType ? ('),
    "The transport marker must wait for the assigned Runner vehicle type",
  );
});

test("Customer live location API remains scoped to the assigned Runner and active errand", () => {
  const endpoint = read("../app/api/customer/errands/[id]/runner-location/route.ts");
  const publisher = read("../app/api/runner/location/route.ts");
  const runnerService = read("../apps/runner/src/location/runner-location-service.ts");

  assert.match(endpoint, /e\.customer_id = \$2/);
  assert.match(endpoint, /j\.accepted_runner_id = \$2::uuid/);
  assert.match(endpoint, /j\.customer_errand_ref = \$1/);
  assert.match(endpoint, /j\.status IN \('accepted', 'in_progress'\)/);
  assert.doesNotMatch(endpoint, /customer_runner_assignment_projection/);
  assert.match(endpoint, /j\.status IN \(\s*'accepted',\s*'in_progress'/);
  assert.match(endpoint, /LOCATION_FRESHNESS_SECONDS = 90/);
  assert.match(endpoint, /isFresh:/);
  assert.match(publisher, /INSERT INTO public\.runner_live_locations/);
  assert.match(publisher, /activeJob\.status === "accepted" \|\| activeJob\.status === "in_progress"/);
  assert.match(runnerService, /publishRunnerLocation\(/);
  assert.match(runnerService, /export async function publishRunnerLocationNow/);
  assert.match(runnerService, /await startRunnerLocationTracking\(\)/);
  assert.match(runnerService, /MIN_PUBLISH_INTERVAL_MS = 5_000/);

  const customerVehicleEndpoint = read("../app/api/customer/errands/[id]/runner-vehicle/route.ts");
  assert.match(customerVehicleEndpoint, /j\.customer_errand_ref = \$1/);
  assert.match(customerVehicleEndpoint, /j\.accepted_runner_id IS NOT NULL/);
  assert.doesNotMatch(customerVehicleEndpoint, /customer_runner_assignment_projection/);
  assert.match(
    customerVehicleEndpoint,
    /j\.status = 'completed'[\s\S]*\$2::text IN \('in_progress', 'completion_submitted'\)/,
    "The approved vehicle must remain available while the Customer confirms Runner completion",
  );
  assert.match(customerVehicleEndpoint, /\[errand\.id, errand\.status\]/);

  const dashboard = read("../apps/runner/src/features/runner-dashboard/useRunnerDashboard.ts");
  assert.match(dashboard, /void publishRunnerLocationNow\(\)\.catch/);
  assert.match(dashboard, /Immediate accepted-job location publish failed/);
});
