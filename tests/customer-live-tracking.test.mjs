import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Customer live tracking renders only the transport-mode Ionicon for the Runner marker", () => {
  const screen = read("../apps/mobile/src/components/CustomerLiveTrackingScreen.tsx");
  const markerStart = screen.indexOf("<AnimatedRunnerMarker\n");
  const markerEnd = screen.indexOf("</AnimatedRunnerMarker>", markerStart);
  assert.ok(markerStart >= 0 && markerEnd > markerStart, "Animated Runner marker must exist");
  const marker = screen.slice(markerStart, markerEnd);

  assert.match(screen, /import MapView, \{ AnimatedRegion, Marker, Polyline, PROVIDER_GOOGLE \}/);
  assert.match(marker, /coordinate=\{runnerAnimatedCoordinateRef\.current\}/);
  assert.match(screen, /AnimatedRunnerMarker = Marker\.Animated as unknown as ComponentType/);
  assert.match(marker, /<Ionicons[\s\S]*name=\{/);
  assert.match(marker, /errand\.transport_type/);
  assert.doesNotMatch(marker, /\btitle=|\bdescription=|pinColor=/);
  assert.match(marker, /name="motorbike"/);
  assert.match(marker, /"bicycle"/);
  assert.match(marker, /"car"/);
});

test("Customer live tracking animates fresh Runner fixes instead of jumping between polls", () => {
  const screen = read("../apps/mobile/src/components/CustomerLiveTrackingScreen.tsx");
  assert.match(screen, /new AnimatedRegion\(nextRegion\)/);
  assert.match(screen, /Animated\.parallel\(\[/);
  assert.match(screen, /Animated\.timing\(animatedCoordinate\.latitude/);
  assert.match(screen, /Animated\.timing\(animatedCoordinate\.longitude/);
  assert.match(screen, /const animationDuration = Math\.min\(/);
  assert.match(screen, /duration: animationDuration/);
  assert.match(screen, /animatedCoordinate\.setValue\(nextRegion\)/);
  assert.equal((screen.match(/useNativeDriver: false/g) ?? []).length >= 2, true);
});

test("Customer Runner location polling is serialized and rejects older or cross-errand responses", () => {
  const screen = read("../apps/mobile/src/components/CustomerLiveTrackingScreen.tsx");
  assert.match(screen, /runnerLocationRequestInFlightRef\.current/);
  assert.match(screen, /runnerLocationEpochRef\.current/);
  assert.match(screen, /capturedAtMs >= previous\.capturedAtMs/);
  assert.match(screen, /Ignore a late response after this screen has switched errands/);
});

test("Customer map recentering includes the Runner and frames the first received Runner fix once", () => {
  const screen = read("../apps/mobile/src/components/CustomerLiveTrackingScreen.tsx");
  assert.match(screen, /\.\.\.\(runner \? \[runner\] : \[\]\)/);
  assert.match(screen, /runnerMarkerHasBeenFramedRef\.current = true/);
  assert.match(screen, /frameRouteRef\.current\(\)/);
});

test("Customer live location API is scoped to the assigned Runner and active errand", () => {
  const endpoint = read("../app/api/customer/errands/[id]/runner-location/route.ts");
  const publisher = read("../app/api/runner/location/route.ts");
  const runnerService = read("../apps/runner/src/location/runner-location-service.ts");

  assert.match(endpoint, /e\.customer_id = \$2/);
  assert.match(endpoint, /j\.accepted_runner_id = \$2::uuid/);
  assert.match(endpoint, /j\.customer_errand_ref = \$1/);
  assert.match(endpoint, /j\.status IN \(\s*'accepted',\s*'in_progress'/);
  assert.match(endpoint, /LOCATION_FRESHNESS_SECONDS = 90/);
  assert.match(endpoint, /isFresh:/);
  assert.match(publisher, /INSERT INTO public\.runner_live_locations/);
  assert.match(publisher, /activeJob\.status === "accepted" \|\| activeJob\.status === "in_progress"/);
  assert.match(runnerService, /publishRunnerLocation\(/);
  assert.match(runnerService, /MIN_PUBLISH_INTERVAL_MS = 5_000/);
});
