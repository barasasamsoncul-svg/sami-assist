import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Customer is moved from live tracking to completion payment at destination", () => {
  const tracking = read("../apps/mobile/src/components/CustomerLiveTrackingScreen.tsx");
  const layout = read("../apps/mobile/app/(app)/_layout.tsx");
  assert.match(tracking, /runnerAtDestination/);
  assert.match(tracking, /lifecycle.status === "completion_submitted"/);
  assert.match(tracking, /router.replace({[sS]{0,180}completion-payment/);
  assert.match(layout, /name="errand/[id]/completion-payment"[sS]{0,100}gestureEnabled: false/);
});

test("Customer completion payment waits for cash or provider-confirmed M-PESA and Runner completion", () => {
  const endpoint = read("../app/api/customer/errands/[id]/completion-payment/route.ts");
  const screen = read("../apps/mobile/app/(app)/errand/[id]/completion-payment.tsx");
  const checkout = read("../app/api/payments/mpesa/checkout/route.ts");
  assert.match(endpoint, /payment_status === "paid"/);
  assert.match(endpoint, /payment_records/);
  assert.match(endpoint, /runnerJob.status === "completed"/);
  assert.match(endpoint, /readyForRating/);
  assert.match(screen, //api/payments/mpesa/checkout/);
  assert.match(screen, /setInterval/);
  assert.match(screen, /readyForRating/);
  assert.match(checkout, /payment_status = 'paid'/);
});

test("Customer Runner rating allows a reason or comment below three stars and optional comment at three or above", () => {
  const endpoint = read("../app/api/customer/errands/[id]/rating/route.ts");
  const screen = read("../apps/mobile/app/(app)/errand/[id]/rating.tsx");
  const migration = read("../apps/runner/database/migrations/2026-12-26-runner-service-rating-reasons.sql");
  assert.match(endpoint, /score < 3/);
  assert.match(endpoint, /!normalizedReasonId && !comment/);
  assert.match(endpoint, /runner_service_ratings/);
  assert.match(endpoint, /customer_runner_assignment_projection/);
  assert.match(screen, /useState(0)/);
  assert.match(screen, /star-outline/);
  assert.match(screen, /What went wrong? Choose a reason or leave a comment/);
  assert.match(screen, /Comment/);
  assert.match(migration, /runner_service_rating_reasons/);
});

test("Customer rating completion clears the tracking/payment stack before returning home", () => {
  const screen = read("../apps/mobile/app/(app)/errand/[id]/rating.tsx");
  assert.match(screen, /router.dismissAll()/);
  assert.match(screen, /router.replace("/(app)"/);
  assert.match(screen, /hardwareBackPress/);
  assert.match(screen, /gestureEnabled: false/);
});

test("Runner waits on the M-PESA provider result and goes to rating when paid", () => {
  const experience = read("../apps/runner/src/features/runner-dashboard/components/RunnerErrandExperience.tsx");
  const payment = read("../apps/runner/app/(app)/payment-collection/[id].tsx");
  assert.match(experience, /paymentMethod === "in_app"[sS]{0,260}payment-collection/);
  assert.match(payment, /setInterval/);
  assert.match(payment, /completionNavigationRef/);
  assert.match(payment, /customer-rating/);
});

test("Customer call screen shows Runner rating below the name", () => {
  const screen = read("../apps/mobile/app/(app)/errand/[id]/runner-call.tsx");
  assert.match(screen, /runnerRatingAverage/);
  assert.match(screen, /lifecycle/);
  assert.match(screen, /New Runner · No ratings yet/);
  assert.doesNotMatch(screen, /SaMi voice call[sS]{0,180}New Runner · No ratings yet/);
});
