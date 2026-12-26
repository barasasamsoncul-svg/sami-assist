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
  assert.match(locationApi, /j\.errand_stage/);
  assert.match(locationApi, /j\.route_stop_index/);
  assert.match(locationApi, /errandStage: runnerErrandStage/);
});

test("Customer pickup and drop-off edits lock independently at their own Runner arrival stages", () => {
  const routeApi = read("../app/api/customer/errands/[id]/route/route.ts");
  const runnerDecision = read("../app/api/runner/jobs/[id]/route-change/route.ts");
  const tracking = read("../apps/mobile/src/components/CustomerLiveTrackingScreen.tsx");
  const routeScreen = read("../apps/mobile/src/components/RouteSelectionScreen.tsx");

  assert.match(routeApi, /ROUTE_EDIT_CLOSED_RUNNER_STAGES/);
  assert.match(routeApi, /pickupHasArrived/);
  assert.match(routeApi, /deliveryHasArrived/);
  assert.match(routeApi, /editTarget === "pickup"/);
  assert.match(routeApi, /editTarget === "delivery"/);
  assert.match(tracking, /canEditPickupLocation/);
  assert.match(tracking, /canEditDropoffLocation/);
  assert.match(routeScreen, /routeEditTarget/);
  assert.match(routeScreen, /isLocationSlotEditable/);
  assert.match(runnerDecision, /"pickup_en_route", "pickup_arrived", "delivery_in_progress"/);
});

test("incoming Runner offers prefer canonical Customer route and payout", () => {
  const incoming = read("../app/api/runner/errands/incoming/route.ts");

  assert.match(incoming, /customerRoute\?\.pickup_location/);
  assert.match(incoming, /customerRoute\?\.destination_location/);
  assert.match(incoming, /customerRoute\?\.distance_km/);
  assert.match(incoming, /customerRoute\?\.provider_earning_amount/);
});

test("route changes remain proposals until Runner approval or required M-PESA payment clears", () => {
  const routeApi = read("../app/api/customer/errands/[id]/route/route.ts");
  const runnerDecision = read("../app/api/runner/jobs/[id]/route-change/route.ts");
  const checkout = read("../app/api/payments/mpesa/checkout/route.ts");
  const callback = read("../app/api/payments/mpesa/callback/route.ts");

  assert.match(routeApi, /pending_route_change = \$2::jsonb/);
  assert.match(routeApi, /runnerApprovalRequired/);
  assert.match(routeApi, /additionalPaymentAmount/);
  assert.match(routeApi, /const sameStop = \(left: RouteStop, right: RouteStop\)/);
  assert.match(routeApi, /const addedStops = routeStops\.filter/);
  assert.match(routeApi, /const removedStops = previousStops\.filter/);
  assert.match(routeApi, /const routeStopsChanged = !routeStopsUnchanged/);
  assert.match(routeApi, /requiresRunnerApproval\s*=\s*\(tripStarted\s*\|\|\s*\(runnerAssigned\s*&&\s*addedStops\.length\s*>\s*0\)\)/);
  assert.match(routeApi, /cashDueAmount/);
  assert.match(routeApi, /providerEarningAmount \* cashDueAmount \/ serviceFee/);
  assert.match(routeApi, /cashCollectionAtCompletion/);
  assert.match(routeApi, /completedStopsCount/);
  assert.match(routeApi, /completedStopsPreserved/);
  assert.match(routeApi, /record_type = 'refund'/);
  assert.match(routeApi, /Manually recorded by operations/);
  assert.match(routeApi, /routeApplied: false/);
  assert.match(runnerDecision, /action === "decline"/);
  assert.match(runnerDecision, /proposal\.runnerApprovalStatus = "accepted"/);
  assert.match(runnerDecision, /action === "decline"/);
  assert.match(runnerDecision, /runnerApprovalStatus = "accepted"/);
  assert.match(runnerDecision, /routeApplied: true/);
  assert.match(checkout, /routeChangeId/);
  assert.match(checkout, /additionalPaymentAmount/);
  assert.match(checkout, /route_change_id/);
  assert.match(checkout, /record_type = 'refund'/);
  assert.match(callback, /record_type = 'refund'/);
  assert.match(runnerDecision, /record_type = 'refund'/);
  assert.match(callback, /attempt\.route_change_id/);
  assert.match(callback, /totalPaid \+ 0\.01 >= targetServiceFee/);
  assert.match(callback, /route_change_applied/);
});

test("cash collections stay out of errand-level paid status while still allowing completion", () => {
  const cashPayment = read("../app/api/runner/jobs/[id]/payment/route.ts");
  const runnerStatus = read("../app/api/runner/jobs/[id]/status/route.ts");
  const adminDispatch = read("../app/api/dispatch/route.ts");
  const cashScreenApi = read("../apps/runner/src/api.ts");
  const cashScreen = read("../apps/runner/app/(app)/payment-collection/[id].tsx");
  const migration = read("../database/migrations/2026-12-27-customer-route-change-cash-due.sql");

  assert.match(cashPayment, /SET payment_status = 'unpaid'/);
  assert.match(cashPayment, /collectionStatus: "recorded"/);
  assert.doesNotMatch(cashPayment, /SET payment_status = 'paid'/);
  assert.match(runnerStatus, /payment\.service_payment_method === "cash"/);
  assert.match(runnerStatus, /payment_records/);
  assert.match(runnerStatus, /method = 'Cash'/);
  assert.match(adminDispatch, /act==="mark_paid"&&e\.service_payment_method==="cash"&&method!=="Cash"/);
  assert.match(adminDispatch, /act==="mark_paid"&&e\.service_payment_method==="in_app"&&method!=="M-Pesa"/);
  assert.match(adminDispatch, /SET payment_status='unpaid',payment_method='Cash'/);
  assert.match(adminDispatch, /act==="recordRefund"&&e\.service_payment_method!=="in_app"/);
  assert.match(cashPayment, /cash_due_amount/);
  assert.match(cashPayment, /cash_collected_amount/);
  assert.match(cashPayment, /cashOutstandingAmount/);
  assert.match(cashPayment, /cashDueAmount - alreadyCollected/);
  assert.match(cashPayment, /cashCollectionStatus: cashOutstandingAmount <= 0\.01/);
  assert.match(runnerStatus, /Collect and record the approved additional-stop cash charge before submitting completion/);
  assert.match(cashScreenApi, /cashCollectionStatus: "recorded" \| "not_recorded"/);
  assert.match(cashScreenApi, /collectionStatus: "recorded"/);
  assert.match(cashScreen, /const isCashCollected/);
  assert.match(cashScreen, /Cash collection already recorded/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS cash_due_amount/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS cash_due_provider_earning_amount/);
  assert.match(migration, /cash_due_amount >= 0/);
});

test("Runner receives canonical stops, approves post-start additions, and advances each waypoint", () => {
  const runnerJobs = read("../app/api/runner/jobs/route.ts");
  const incoming = read("../app/api/runner/errands/incoming/route.ts");
  const runnerStatus = read("../app/api/runner/jobs/[id]/status/route.ts");
  const runnerApi = read("../apps/runner/src/api.ts");
  const dashboard = read("../apps/runner/src/features/runner-dashboard/useRunnerDashboard.ts");
  const runnerUi = read("../apps/runner/src/features/runner-dashboard/components/RunnerErrandExperience.tsx");

  assert.match(runnerJobs, /e\.route_stops/);
  assert.match(runnerJobs, /e\.pending_route_change/);
  assert.match(incoming, /route_stops[\s\S]*FROM public\.errands/);
  assert.match(runnerStatus, /route_stop_index = route_stop_index \+ 1/);
  assert.match(runnerStatus, /awaiting_runner/);
  assert.match(runnerStatus, /action === "start"/);
  assert.match(runnerApi, /routeStops\?: Array/);
  assert.match(runnerApi, /routeStopIndex\?: number/);
  assert.match(dashboard, /nextRouteStop/);
  assert.match(runnerUi, /Customer requested a route change/);
  assert.match(runnerUi, /Accept route change/);
  assert.match(runnerUi, /decidePendingRouteChange/);
});

test("Customer only commits an applied route and shows pending approval/payment state", () => {
  const routeScreen = read("../apps/mobile/src/components/RouteSelectionScreen.tsx");
  const tracking = read("../apps/mobile/src/components/CustomerLiveTrackingScreen.tsx");
  const routeApi = read("../app/api/customer/errands/[id]/route/route.ts");

  assert.match(routeScreen, /if \(saved\.routeApplied === true\)/);
  assert.match(tracking, /pending_route_change/);
  assert.match(tracking, /Waiting for Runner approval/);
  assert.match(tracking, /Pay additional amount/);
  assert.match(tracking, /routeChangeId: pendingRouteChange\.id/);
  assert.match(tracking, /setInterval\(\(\) => \{\s*void loadErrand\(\)/);
  assert.match(routeApi, /Customer requested a route change while a Runner is assigned/);
});

test("Runner navigation advances through requested stops before the final drop-off", () => {
  const migration = read("../apps/runner/database/migrations/2026-12-25-runner-multi-stop-navigation.sql");
  const jobs = read("../app/api/runner/jobs/route.ts");
  const navigation = read("../apps/runner/src/features/runner-dashboard/useRunnerDashboard.ts");
  const status = read("../app/api/runner/jobs/[id]/status/route.ts");

  assert.match(migration, /route_stop_index integer NOT NULL DEFAULT 0/);
  assert.match(jobs, /j\.route_stop_index/);
  assert.match(jobs, /routeStopIndex:/);
  assert.match(navigation, /activeJob\.routeStops/);
  assert.match(navigation, /routeStopIndex/);
  assert.match(status, /routeStopCount: routeStops\.length/);
});

test("active-trip route edits preserve completed stops and require Runner approval for remaining-stop changes", () => {
  const routeApi = read("../app/api/customer/errands/[id]/route/route.ts");
  const tracking = read("../apps/mobile/src/components/CustomerLiveTrackingScreen.tsx");
  const routeScreen = read("../apps/mobile/src/components/RouteSelectionScreen.tsx");

  assert.match(routeApi, /const tripStarted =/);
  assert.match(routeApi, /completedStopsPreserved/);
  assert.match(routeApi, /completedStopsCount/);
  assert.match(routeApi, /route_stop_index/);
  assert.match(routeApi, /pickupUnchanged/);
  assert.match(routeApi, /deliveryUnchanged/);
  assert.match(routeApi, /routeStopsChanged/);
  assert.match(routeApi, /removedStops/);
  assert.match(routeApi, /requiresRunnerApproval/);
  assert.match(tracking, /activeTripStopAdditionOnly/);
  assert.match(tracking, /activeTripStopAdditionOnly: activeTripStopAdditionOnly \? "1" : "0"/);
  assert.match(routeScreen, /activeTripStopAdditionOnly/);
  assert.match(routeScreen, /isLocationSlotEditable/);
  assert.match(routeScreen, /editable=\{editable\}/);
});



test("Customer can edit or remove remaining route stops without altering completed stops", () => {
  const routeScreen = read("../apps/mobile/src/components/RouteSelectionScreen.tsx");
  const tracking = read("../apps/mobile/src/components/CustomerLiveTrackingScreen.tsx");
  const routeApi = read("../app/api/customer/errands/[id]/route/route.ts");
  const runnerDecision = read("../app/api/runner/jobs/[id]/route-change/route.ts");
  const runnerApi = read("../apps/runner/src/api.ts");
  const runnerUi = read("../apps/runner/src/features/runner-dashboard/components/RunnerErrandExperience.tsx");

  assert.match(routeScreen, /removeStopIndex\?\.trim\(\)[\s\S]*Number\.NaN/);
  assert.match(routeScreen, /focusStopIndex\?\.trim\(\)[\s\S]*Number\.NaN/);
  assert.match(routeScreen, /shouldRemoveStopOnOpen/);
  assert.match(tracking, /Remove stop/);
  assert.match(tracking, /Edit stop/);
  assert.match(routeApi, /editTargetValue === "stops"/);
  assert.match(routeApi, /completedStopsPreserved/);
  assert.match(routeApi, /const removedStops = previousStops\.filter/);
  assert.match(routeApi, /routeStopsChanged/);
  assert.match(routeApi, /requiresRunnerApproval/);
  assert.match(runnerDecision, /sameCompletedStop/);
  assert.match(runnerDecision, /A stop was completed after this change was requested/);
  assert.match(runnerApi, /removedStops\?: Array/);
  assert.match(runnerUi, /Remove: \{stop\.label\}/);
});

test("Runner route approval shows the proposed net payout before acceptance", () => {
  const routeApi = read("../app/api/customer/errands/[id]/route/route.ts");
  const jobsApi = read("../app/api/runner/jobs/route.ts");
  const runnerApi = read("../apps/runner/src/api.ts");
  const runnerUi = read("../apps/runner/src/features/runner-dashboard/components/RunnerErrandExperience.tsx");

  assert.match(routeApi, /providerEarningAmount,/);
  assert.match(jobsApi, /pendingRouteChange: customer\?\.pending_route_change \?\? null/);
  assert.match(runnerApi, /providerEarningAmount\?: number/);
  assert.match(runnerUi, /YOUR UPDATED NET PAYOUT/);
  assert.match(runnerUi, /Current: \{formatRunnerPayout\(payoutAmount, runnerCurrency\)\}/);
  assert.match(runnerUi, /disabled=\{routeChangeBusy \|\| proposedPayoutAmount === null\}/);
  assert.match(runnerUi, /Estimated Runner earnings after SaMi commission/);
});


test("existing-stop edits are accepted by the Customer API and Runner approval serializes against stop progress", () => {
  const routeApi = read("../app/api/customer/errands/[id]/route/route.ts");
  const runnerDecision = read("../app/api/runner/jobs/[id]/route-change/route.ts");

  const validationStart = routeApi.indexOf("editTargetValue !== undefined");
  const validationEnd = routeApi.indexOf("const editTarget =", validationStart);
  assert.ok(validationStart >= 0 && validationEnd > validationStart);
  assert.match(
    routeApi.slice(validationStart, validationEnd),
    /"pickup", "delivery", "add_stop", "stops", "all"/,
    'The route API must accept the "stops" target sent by edit/remove controls',
  );
  assert.match(runnerDecision, /databasePool as runnerDatabasePool/);
  assert.match(runnerDecision, /FROM public\.runner_jobs[\s\S]*FOR UPDATE/);
  assert.match(runnerDecision, /customerClient = await databasePool\(\)\.connect\(\)/);
});

test("Runner stage transitions hold the Customer errand lock through the Runner commit", () => {
  const status = read("../app/api/runner/jobs/[id]/status/route.ts");

  assert.match(status, /databasePool as customerDatabasePool/);
  assert.match(status, /customerGuardClient = await customerDatabasePool\(\)\.connect\(\)/);
  assert.match(
    status,
    /SELECT pending_route_change FROM public\.errands WHERE id = \$1::uuid FOR UPDATE/,
  );
  assert.match(
    status,
    /await client\.query\("COMMIT"\);\s*await releaseCustomerGuard\(\);/,
    "Release the Customer row lock only after the Runner stage update commits",
  );
  assert.match(
    status,
    /await releaseCustomerGuard\(\);\s*await client\.query\("ROLLBACK"\);/,
    "A pending route proposal must abort the Runner transition while both locks are held",
  );
});
