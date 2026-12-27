import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Customer is moved from live tracking to completion payment at destination", () => {
  const tracking = read("../apps/mobile/src/components/CustomerLiveTrackingScreen.tsx");
  const layout = read("../apps/mobile/app/(app)/_layout.tsx");
  assert.ok(tracking.includes("runnerAtDestination"));
  assert.ok(tracking.includes('lifecycle.status === "completion_submitted"'));
  assert.ok(tracking.includes('pathname: "/(app)/errand/[id]/completion-payment"'));
  assert.ok(layout.includes('name="errand/[id]/completion-payment"'));
  assert.ok(layout.includes('name="errand/[id]/rating"'));
});

test("Customer completion payment waits for recorded cash or provider-confirmed M-PESA and Runner completion", () => {
  const endpoint = read("../app/api/customer/errands/[id]/completion-payment/route.ts");
  const screen = read("../apps/mobile/app/(app)/errand/[id]/completion-payment.tsx");
  const callback = read("../app/api/payments/mpesa/callback/route.ts");
  assert.ok(endpoint.includes('errand.payment_status === "paid"'));
  assert.ok(endpoint.includes("payment_records"));
  assert.ok(endpoint.includes('runnerJob.status === "completed"'));
  assert.ok(endpoint.includes("readyForRating"));
  assert.ok(screen.includes("/api/customer/errands/"));
  assert.ok(!screen.includes("/api/payments/mpesa/checkout"));
  assert.ok(screen.includes("Upfront M-PESA payment was not confirmed"));
  assert.ok(screen.includes("setInterval"));
  assert.ok(screen.includes("readyForRating"));
  assert.ok(callback.includes("payment_status = 'paid'"));
  assert.ok(callback.includes("status='succeeded'"));
  assert.ok(callback.includes("M-PESA payment was confirmed by the payment provider."));
});

test("Customer Runner rating requires a selected reason below three stars and permits an optional comment", () => {
  const endpoint = read("../app/api/customer/errands/[id]/rating/route.ts");
  const screen = read("../apps/mobile/app/(app)/errand/[id]/rating.tsx");
  const errandDetails = read("../apps/mobile/app/(app)/errand/[id].tsx");
  const migration = read("../apps/runner/database/migrations/2026-12-26-runner-service-rating-reasons.sql");
  assert.ok(endpoint.includes("score < 3"));
  assert.ok(endpoint.includes("if (!normalizedReasonId)"));
  assert.ok(endpoint.includes("runner_service_ratings"));
  assert.ok(endpoint.includes("customer_runner_assignment_projection"));
  assert.ok(screen.includes("(!requiresReason || Boolean(reasonId))"));
  assert.ok(screen.includes("Choose a reason for the low rating. You can add a comment below."));
assert.ok(errandDetails.includes("if (ratingScore < 3 && !ratingReasonId)"));
assert.ok(errandDetails.includes("Choose a reason for the low rating."));
assert.ok(errandDetails.includes('placeholder="Leave a comment (optional)"'));
assert.ok(errandDetails.includes("comment: ratingComment.trim()"));
  assert.ok(migration.includes("runner_service_rating_reasons"));
});

test("Customer rating completion clears the tracking/payment stack before returning home", () => {
  const screen = read("../apps/mobile/app/(app)/errand/[id]/rating.tsx");
  assert.ok(screen.includes("router.dismissAll()"));
  assert.ok(screen.includes('router.replace("/(app)" as never)'));
  assert.ok(screen.includes("hardwareBackPress"));
  assert.ok(screen.includes("gestureEnabled: false"));
});

test("Runner waits on the M-PESA provider result and goes to rating when paid", () => {
  const experience = read("../apps/runner/src/features/runner-dashboard/components/RunnerErrandExperience.tsx");
  const payment = read("../apps/runner/app/(app)/payment-collection/[id].tsx");
  assert.ok(experience.includes('paymentMethod === "in_app"'));
  assert.ok(experience.includes('pathname: "/(app)/payment-collection/[id]"'));
  assert.ok(payment.includes("setInterval"));
  assert.ok(payment.includes("completionNavigationRef"));
  assert.ok(payment.includes("customer-rating"));
  assert.ok(payment.includes("completionNavigationRef.current = true"));
  assert.ok(payment.includes('source: isPaid ? "already_paid" : "cash"'));
});

test("Customer call screen shows Runner rating below the name", () => {
  const screen = read("../apps/mobile/app/(app)/errand/[id]/runner-call.tsx");
  assert.ok(screen.includes("runnerRatingAverage"));
  assert.ok(screen.includes("lifecycle"));
  assert.ok(screen.includes("New Runner · No ratings yet"));
  const nameIndex = screen.indexOf("{runnerName}");
  const ratingIndex = screen.indexOf("runnerRatingAverage", nameIndex);
  assert.ok(nameIndex >= 0 && ratingIndex > nameIndex);
  assert.ok(!screen.slice(nameIndex, ratingIndex).includes("SaMi voice call"));
});
