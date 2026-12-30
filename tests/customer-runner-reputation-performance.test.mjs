import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  acceptanceMetrics,
  applyRatingDelta,
  compareDispatchCandidates,
  customerCancellationMetrics,
  isQuarterlyPromotionEligible,
  isRunnerCancellationRetry,
  isReversibleReputationEvent,
  nullableMetric,
  percentageRate,
  reputationIncidentKey,
  runnerCancellationMetrics,
} from "../apps/runner/server/reputation-performance-metrics.mjs";
import { sortRunnerMigrationFiles } from "../scripts/runner-migration-order.mjs";
import { validateVerifiedIssueReputationPolicies } from "../apps/runner/server/verified-issue-reputation-policy.mjs";
import {
  CUSTOMER_RATING_DELTAS,
  customerRatingDelta,
  getCustomerReputationPolicy,
  calculateCustomerReputationAdjustment,
  isCustomerCancellationPenaltyEligible,
  isCustomerReputationPolicyStorageReady,
} from "../apps/runner/server/customer-reputation.mjs";
import {
  findDuplicatePointRuleKey,
  validateTierThresholdProgression,
} from "../apps/runner/server/performance-config-validation.ts";


const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Runner migration ordering applies reputation schema before audit fixes", () => {
  const ordered = sortRunnerMigrationFiles([
    "2026-12-28-runner-dispatch-cancellation-snapshot-precision.sql",
    "2026-12-28-runner-dispatch-offer-attempt-history.sql",
    "2026-12-28-runner-reputation-performance-audit-fixes.sql",
    "2026-12-28-runner-reputation-performance-policy-enforcement.sql",
    "2026-12-28-runner-reputation-performance.sql",
    "2026-12-29-runner-customer-reputation-policy.sql",
    "2026-12-29-runner-verified-issue-reputation-policy.sql",
    "2026-12-30-runner-customer-rating-precision-and-cancellation-policy.sql",
    "2026-12-19-runner-dispatch-cycles.sql",
    "2026-12-13-runner-automatic-dispatch-foundation.sql",
    "2026-11-27-runner-document-expiry-capture.sql",
    "2026-11-27-runner-vehicle-management.sql",
  ]);
  assert.deepEqual(ordered, [
    "2026-11-27-runner-vehicle-management.sql",
    "2026-11-27-runner-document-expiry-capture.sql",
    "2026-12-13-runner-automatic-dispatch-foundation.sql",
    "2026-12-19-runner-dispatch-cycles.sql",
    "2026-12-28-runner-reputation-performance.sql",
    "2026-12-28-runner-reputation-performance-audit-fixes.sql",
    "2026-12-28-runner-reputation-performance-policy-enforcement.sql",
    "2026-12-28-runner-dispatch-offer-attempt-history.sql",
    "2026-12-28-runner-dispatch-cancellation-snapshot-precision.sql",
    "2026-12-29-runner-customer-reputation-policy.sql",
    "2026-12-29-runner-verified-issue-reputation-policy.sql",
    "2026-12-30-runner-customer-rating-precision-and-cancellation-policy.sql",
  ]);
  const migrationRunner = read("../scripts/migrate-runner-database.mjs");
  assert.match(migrationRunner, /sortRunnerMigrationFiles/);
});

test("Unavailable dispatch metrics remain null in persisted offer snapshots", () => {
  assert.equal(nullableMetric(null), null);
  assert.equal(nullableMetric(undefined), null);
  assert.equal(nullableMetric("0"), 0);
  assert.equal(nullableMetric("12.5"), 12.5);
  assert.equal(nullableMetric("not-a-number"), null);
  const dispatch = read("../apps/runner/server/automatic-dispatch.ts");
  assert.match(dispatch, /nullableMetric\(candidate\.cancellation_rate\)/);
  assert.match(dispatch, /nullableMetric\(candidate\.acceptance_rate\)/);
});

test("Only verified Admin deduction types can be reversed from the ledger", () => {
  assert.equal(isReversibleReputationEvent("verified_complaint"), true);
  assert.equal(isReversibleReputationEvent("verified_general_issue"), true);
  assert.equal(isReversibleReputationEvent("verified_behaviour"), true);
  assert.equal(isReversibleReputationEvent("runner_customer_rating"), true);
  assert.equal(isReversibleReputationEvent("customer_cancellation"), true);
  assert.equal(isReversibleReputationEvent("reversal"), false);
  const page = read("../apps/admin/features/reputation/ReputationEventsPage.tsx");
  assert.match(page, /isReversibleReputationEvent\(item\.event_type\)/);
});

test("acceptance is a 100-point net score: declines reduce it and acceptances restore it", () => {
  const decline = acceptanceMetrics([{ status: "declined" }]);
  assert.deepEqual(decline, {
    sampleSize: 1, acceptedCount: 0, declinedCount: 1, expiredCount: 0, rate: 99,
  });

  const recovered = acceptanceMetrics([
    { status: "declined" }, { status: "accepted" },
    { status: "withdrawn" }, { status: "offered" },
  ]);
  assert.deepEqual(recovered, {
    sampleSize: 2, acceptedCount: 1, declinedCount: 1, expiredCount: 0, rate: 100,
  });

  const repeatedDecisions = acceptanceMetrics([
    { status: "declined" }, { status: "declined" },
    { status: "accepted" }, { status: "expired" },
  ]);
  assert.deepEqual(repeatedDecisions, {
    sampleSize: 4, acceptedCount: 1, declinedCount: 2, expiredCount: 1, rate: 98,
  });

  assert.equal(acceptanceMetrics([]).rate, 100);
  assert.equal(
    acceptanceMetrics(Array.from({ length: 110 }, () => ({ status: "declined" }))).rate,
    0,
  );
});

test("Runner cancellation rate uses the latest 100 completed or Runner-cancelled outcomes", () => {
  const now = Date.parse("2026-12-28T12:00:00.000Z");
  const outcomes = Array.from({ length: 100 }, (_, index) => ({
    status: index < 4 ? "runner_cancelled" : "completed",
    outcomeAt: new Date(now - index * 1000).toISOString(),
  }));
  outcomes.push({ status: "runner_cancelled", outcomeAt: new Date(now - 101000).toISOString() });
  outcomes.push({ status: "customer_cancelled", outcomeAt: new Date(now + 1000).toISOString() });
  outcomes.push({ status: "in_progress", outcomeAt: new Date(now + 2000).toISOString() });
  const metrics = runnerCancellationMetrics(outcomes);
  assert.deepEqual(metrics, { sampleSize: 100, cancellationCount: 4, rate: 4 });
});

test("Customer cancellation denominator excludes active errands and counts only Customer cancellations", () => {
  const errands = [
    ...Array.from({ length: 7 }, () => ({ status: "completed" })),
    { status: "cancelled", cancelledBy: "customer" },
    { status: "cancelled", cancelledBy: "customer" },
    { status: "cancelled", cancelledBy: "runner" },
    ...Array.from({ length: 5 }, () => ({ status: "in_progress" })),
  ];
  assert.deepEqual(customerCancellationMetrics(errands), {
    sampleSize: 9, cancellationCount: 2, rate: 22.22,
  });
  assert.equal(percentageRate(0, 0), null);
});

test("Admin incident keys stay identical for retries and differ for new incidents", () => {
  const first = reputationIncidentKey("runner", "admin_review", "incident-1");
  const retry = reputationIncidentKey("runner", "admin_review", "incident-1");
  const next = reputationIncidentKey("runner", "admin_review", "incident-2");
  assert.equal(first, retry);
  assert.notEqual(first, next);
  const route = read("../app/api/admin/reputation-events/route.ts");
  const page = read("../apps/admin/features/reputation/ReputationEventsPage.tsx");
  assert.ok(route.includes("ON CONFLICT DO NOTHING"));
  assert.match(route, /alreadyRecorded: subjectType === "customer"/);
  assert.match(route, /ON CONFLICT \(runner_id, source_type, source_ref\) DO NOTHING/);
  assert.match(page, /sessionStorage\.setItem\("sami-admin-reputation-incident-ref"/);
  assert.match(page, /sessionStorage\.getItem\("sami-admin-reputation-incident-ref"/);
});

test("Runner cancellation retry resumes Customer finalisation without repeating Runner cancellation", () => {
  assert.equal(isRunnerCancellationRetry("cancelled", { reason: "persisted" }), true);
  assert.equal(isRunnerCancellationRetry("cancelled", null), false);
  assert.equal(isRunnerCancellationRetry("in_progress", { reason: "persisted" }), false);
  const route = read("../app/api/runner/jobs/[id]/cancel/route.ts");
  assert.match(route, /reason_code = 'runner_cancelled_before_pickup'/);
  assert.match(route, /isRunnerCancellationRetry\(job\.status, priorCancellation\)/);
  assert.match(route, /if \(!isRecovery\) \{/);
  assert.match(route, /queueAllRemainingMpesRefunds/);
  assert.match(route, /event_type = 'runner_cancelled'/);
});

test("Rating deductions and reversals are clamped at the 0-to-5 boundaries", () => {
  assert.equal(applyRatingDelta(4.5, -1), 3.5);
  assert.equal(applyRatingDelta(3.5, 1), 4.5);
  assert.equal(applyRatingDelta(0, -0.5), 0);
  assert.equal(applyRatingDelta(5, 0.5), 5);
  assert.equal(applyRatingDelta(2.25, 0), 2.25);
  const profile = read("../app/api/customer/profile/route.ts");
  assert.match(profile, /runner_customer_reputation_balances/);
  assert.match(profile, /current_score/);
  assert.match(profile, /score: Number\(currentScore\.toFixed\(2\)\)/);
  assert.doesNotMatch(profile, /AVG\(score\)/);
  const adminReputation = read("../app/api/admin/reputation-events/route.ts");
  assert.match(adminReputation, /LEFT JOIN public\.runner_customer_reputation_event_adjustments/);
  assert.match(adminReputation, /COALESCE\(adjustment\.reconciled_delta, event\.delta\)/);
  assert.match(adminReputation, /subjectType === "customer"[\s\S]*Customer reputation history reconciliation is still running/);
  assert.match(adminReputation, /reversesEventId/);
  assert.match(adminReputation, /runner_reputation_reversal/);
  assert.match(adminReputation, /-original\.points/);
  assert.match(adminReputation, /normalizedEventType = isReversal/);
  assert.ok(adminReputation.includes("isPositiveBehaviour"));
  assert.ok(adminReputation.includes("isPositiveBehaviour && subjectType !== \"runner\""));
  assert.ok(adminReputation.includes("isPositiveBehaviour && sourceType !== \"admin_review\""));
  assert.ok(adminReputation.includes("isPositiveBehaviour ? null : severity"));
  assert.ok(adminReputation.includes("isPositiveBehaviour ? 0 : -deduction"));
  assert.ok(adminReputation.includes("ON CONFLICT DO NOTHING"));
  assert.match(adminReputation, /subjectType === "customer" && sourceType !== "support_ticket"/);
  assert.doesNotMatch(adminReputation, /A Customer support ticket can only be used to reverse/);
  assert.match(read("../apps/admin/features/reputation/ReputationEventsPage.tsx"), /option value="reversal"/);
  const auditMigration = read("../apps/runner/database/migrations/2026-12-28-runner-reputation-performance-audit-fixes.sql");
  assert.match(auditMigration, /runner_reputation_events_single_reversal_idx/);
});

test("Quarterly promotion uses the Admin-configured cancellation ceiling and requires enough points", () => {
  assert.equal(isQuarterlyPromotionEligible(1000, 1000, 5, 5, 100), true);
  assert.equal(isQuarterlyPromotionEligible(1000, 1000, 5.01, 5, 100), false);
  assert.equal(isQuarterlyPromotionEligible(999, 1000, 4.99, 5, 100), false);
  assert.equal(isQuarterlyPromotionEligible(1000, 1000, 0, 5, 0), false);
  const close = read("../app/api/internal/runner-performance/quarterly-close/route.ts");
  assert.doesNotMatch(close, /COALESCE\(j\.completed_at, runner_cancellation\.created_at, j\.updated_at\) >= \$2::date/);
  assert.doesNotMatch(close, /COALESCE\(o\.responded_at, o\.created_at\) >= \$2::date/);
  assert.match(close, /LIMIT 100/);
  assert.match(close, /selectQuarterlyPerformanceTier\(/);
  assert.equal(acceptanceMetrics([]).rate, 100);
});

test("Dispatch uses bounded tier proximity credit without overriding nearby Runners", () => {
  const runners = [
    { id: "silver-near", distanceMeters: 1100, tierDistanceCreditMeters: 0, acceptanceScore: 100, cancellationRate: 1, ratingAverage: 4.9 },
    { id: "gold-credit", distanceMeters: 1300, tierDistanceCreditMeters: 300, acceptanceScore: 85, cancellationRate: 2, ratingAverage: 4.7 },
    { id: "diamond-far", distanceMeters: 4000, tierDistanceCreditMeters: 300, acceptanceScore: 100, cancellationRate: 0, ratingAverage: 5 },
  ];
  assert.deepEqual(runners.sort(compareDispatchCandidates).map((runner) => runner.id), [
    "gold-credit", "silver-near", "diamond-far",
  ]);
  const dispatch = read("../apps/runner/server/automatic-dispatch.ts");
  assert.match(dispatch, /GREATEST\(0, distance_meters - tier_distance_credit_meters\) ASC/);
  assert.doesNotMatch(dispatch, /PROVISIONAL DISPATCH POLICY/);
  assert.doesNotMatch(dispatch, /performance_tier_sort_order DESC/);
  assert.match(dispatch, /acceptance\.acceptance_rate DESC/);
  assert.match(dispatch, /cancellation\.cancellation_rate ASC/);
  assert.match(dispatch, /ratings\.average_rating DESC/);
  assert.match(dispatch, /distance_meters ASC/);
});

test("Accepting a Runner job withdraws only outstanding offers, preserving past declines and expiries", () => {
  const accept = read("../app/api/runner/jobs/[id]/accept/route.ts");
  assert.match(accept, /ELSE 'withdrawn'/);
  assert.ok(accept.includes("WHERE job_id = $1\n         AND offer_status = 'offered'"));
});

test("Admin point rules cover completion, ratings, reliability, acceptance and verified issues", () => {
  const api = read("../app/api/admin/runner-performance/route.ts");
  const page = read("../apps/admin/features/runner-performance/RunnerPerformancePage.tsx");
  const migration = read("../apps/runner/database/migrations/2026-12-28-runner-reputation-performance-audit-fixes.sql");
  for (const event of [
    "errand_completed", "positive_customer_rating", "acceptance_rate_qualified",
    "low_cancellation_rate", "verified_complaint", "verified_general_issue", "verified_behaviour", "good_behaviour",
  ]) {
    assert.ok(api.includes(event), "Admin API missing " + event);
    assert.ok(page.includes(event), "Admin UI missing " + event);
  }
  const policyMigration = read("../apps/runner/database/migrations/2026-12-28-runner-reputation-performance-policy-enforcement.sql");
  assert.match(api, /severity, label, points/);
  assert.match(policyMigration, /PRIMARY KEY \(event_type, severity\)/);
  assert.match(policyMigration, /ADD COLUMN IF NOT EXISTS severity text/);
  assert.match(policyMigration, /SET points_required = NULL[\s\S]*WHERE tier_key = 'gold'/);
  assert.doesNotMatch(policyMigration, /maximum_cancellation_rate = 4\.00/);
  assert.match(policyMigration, /maximum_cancellation_rate BETWEEN 0 AND 100/);
  assert.doesNotMatch(read("../apps/runner/database/migrations/2026-12-28-runner-reputation-performance.sql"), /\('gold', 'Gold', 1, 1000,/);
  assert.match(read("../app/api/admin/reputation-events/route.ts"), /rule\.severity IN \(COALESCE\(\$4::text, 'all'\), 'all'\)/);
  assert.match(api, /tier\.maximumCancellationRate > 100/);
  assert.match(page, /max=\{100\}/);
  assert.match(api, /qualification_threshold_percent/);
  assert.match(migration, /qualification_threshold_percent numeric/);
  assert.match(read("../apps/admin/features/reputation/ReputationEventsPage.tsx"), /option value="good_behaviour"/);
});

test("Customer cancellation metrics are independent from reputation penalties", () => {
  const profile = read("../app/api/customer/profile/route.ts");
  const cancellation = read("../app/api/customer/errands/[id]/cancel/route.ts");
  assert.match(profile, /event\.event_type = 'customer_cancelled'/);
  assert.match(profile, /customerCancellationMetrics/);
  assert.doesNotMatch(profile, /runner_reputation_events/);
  assert.ok(cancellation.includes("recordCustomerCancellationReputationEvent"));
  assert.match(cancellation, /classifyCustomerCancellationStage/);
});

test("Runner iOS VoIP pod does not force a static framework into the aggregate target", () => {
  const podspec = read("../apps/runner/modules/sami-voip/ios/SaMiVoip.podspec");
  assert.doesNotMatch(podspec, /s\.static_framework = true/);
});


test("Three-star Runner ratings do not require a reason and cannot block completion", () => {
  const migration = read("../apps/runner/database/migrations/2026-12-28-runner-reputation-performance-audit-fixes.sql");
  const status = read("../app/api/runner/jobs/[id]/status/route.ts");
  const ratingReasons = read("../apps/admin/features/customer-rating-reasons/CustomerRatingReasonsPage.tsx");
  assert.match(migration, /score < 3[\s\S]*?OR score = 3/);
  assert.match(status, /ratingScore < 3/);
  assert.match(ratingReasons, /one- or two-star rating/);
  assert.match(migration, /DO \$\$[\s\S]*?END \$\$;/);
});

test("Errand completion points are recorded at Runner completion, not gated by Customer rating", () => {
  const status = read("../app/api/runner/jobs/[id]/status/route.ts");
  const customerRating = read("../app/api/customer/errands/[id]/rating/route.ts");
  assert.match(status, /transition\.toStatus === "completed"[\s\S]*?'errand_completed', 100/);
  assert.match(status, /ON CONFLICT \(runner_id, source_type, source_ref\) DO NOTHING/);
  assert.doesNotMatch(customerRating, /rule\.event_type = 'errand_completed'/);
  assert.match(customerRating, /rule\.event_type = 'positive_customer_rating'/);
});

test("New Runner profile defaults to 5.00 rating and a 100-point acceptance score", () => {
  const profile = read("../app/api/runner/me/route.ts");
  const types = read("../apps/runner/src/api.ts");
  const dashboard = read("../apps/runner/src/features/runner-dashboard/RunnerDashboardView.tsx");
  const chrome = read("../apps/runner/src/components/RunnerDashboardChrome.tsx");
  assert.match(profile, /next_tier\.maximum_cancellation_rate AS next_tier_maximum_cancellation_rate/);
  assert.match(profile, /COALESCE\(ratings\.rating_average, 5\.00\)/);
  assert.match(profile, /acceptance\.acceptance_rate,/);
  assert.match(profile, /100\s*\+ COUNT\(\*\) FILTER \(WHERE offer\.offer_status = 'accepted'\)/);
  assert.match(profile, /WHEN cancellation\.cancellation_sample_size = 0 THEN NULL/);
  assert.match(profile, /acceptanceRate: Number\(row\.acceptance_rate\)/);
  assert.match(profile, /cancellationRate: row\.cancellation_rate === null \? null/);
  assert.match(types, /ratingAverage: number/);
  assert.match(types, /acceptanceRate: number/);
  assert.match(types, /cancellationRate: number \| null/);
  assert.match(dashboard, /ratingAverage=\{runner\?\.ratingAverage \?\? 5\}/);
  assert.match(dashboard, /acceptanceRate=\{runner\?\.acceptanceScore \?\? runner\?\.acceptanceRate \?\? 100\}/);
  assert.doesNotMatch(dashboard, /cancellationRate=\{runner\?\.cancellationRate \?\? 0\}/);
  assert.match(chrome, /ratingAverage\.toFixed\(2\)/);
  assert.match(chrome, /<Text[^>]*>\{acceptanceRate\.toFixed\(0\)\}\/100<\/Text>/);
});

test("Dispatch attempts are append-only across Customer retry cycles", () => {
  const dispatch = read("../apps/runner/server/automatic-dispatch.ts");
  assert.match(dispatch, /ON CONFLICT \(job_id, runner_id, dispatch_cycle\) DO NOTHING/);
  assert.doesNotMatch(dispatch, /ON CONFLICT \(job_id, runner_id\) DO UPDATE SET/);
  assert.match(dispatch, /if \(!insertedOffer\)/);
  const history = read("../apps/runner/database/migrations/2026-12-28-runner-dispatch-offer-attempt-history.sql");
  assert.match(history, /DROP CONSTRAINT IF EXISTS runner_job_offers_job_id_runner_id_key/);
  assert.match(history, /runner_job_offers_cycle_identity_idx/);
});
test("Dispatch uses the new Runner defaults and the shared acceptance-score formula", () => {
  const dispatch = read("../apps/runner/server/automatic-dispatch.ts");
  assert.match(dispatch, /COALESCE\(rating_feedback\.average_rating, 5\.00\)/);
  assert.match(dispatch, /100\s*\+ COUNT\(\*\) FILTER \(WHERE offer\.offer_status = 'accepted'\)/);
  assert.match(dispatch, /offer\.offer_status = 'declined'/);
  assert.match(dispatch, /offer\.offer_status = 'expired'/);
  const snapshotMigration = read("../apps/runner/database/migrations/2026-12-28-runner-dispatch-cancellation-snapshot-precision.sql");
  assert.match(snapshotMigration, /TYPE numeric\(7,4\)/);
  assert.match(snapshotMigration, /runner_cancellation_rate_snapshot/);
  assert.match(
    read("../apps/runner/database/migrations/2026-12-13-runner-automatic-dispatch-foundation.sql"),
    /runner_cancellation_rate_snapshot numeric\(7,4\)/,
  );
  assert.match(dispatch, /cancellation\.cancellation_rate ASC NULLS LAST/);
});

test("Runner cancellation UI submits the optional reason supported by the API", () => {
  const ui = read("../apps/runner/src/features/runner-dashboard/components/RunnerErrandExperience.tsx");
  const api = read("../apps/runner/src/api.ts");
  assert.match(ui, /cancelRunnerJob\(currentJob\.id, cancellationReason\.trim\(\) \|\| undefined\)/);
  assert.match(ui, /maxLength=\{1000\}/);
  assert.match(api, /body: normalizedReason \? \{ reason: normalizedReason \} : \{\}/);
});

test("Admin can inspect and paginate the complete reputation ledger with valid reversal controls", () => {
  const api = read("../app/api/admin/reputation-events/route.ts");
  const page = read("../apps/admin/features/reputation/ReputationEventsPage.tsx");
  assert.match(api, /FROM public\.runner_reputation_events[\s\S]*?metadata->>'reversesEventId'/);
  assert.match(api, /LIMIT \$3 OFFSET \$4/);
  assert.match(api, /hasMore/);
  assert.match(page, /Reputation ledger/);
  assert.match(page, /Load more history/);
  assert.match(page, /isReversibleReputationEvent\(item\.event_type\)/);
  assert.ok(page.includes("&subjectType=${subjectType}"));
  assert.match(page, /reverses_event_id === item\.id/);
});

test("Reputation evidence selector can page through resolved and closed support tickets", () => {
  const page = read("../apps/admin/features/reputation/ReputationEventsPage.tsx");
  assert.match(page, /status=resolved&limit=100&offset=0/);
  assert.match(page, /loadMoreResolvedTickets/);
  assert.match(page, /Load more resolved tickets/);
  assert.match(page, /resolvedHasMore/);
  assert.match(page, /closedHasMore/);
});

test("Support inbox API and Admin UI page through the full ticket list", () => {
  const api = read("../app/api/support/tickets/route.ts");
  const page = read("../apps/admin/features/support/SupportInboxPage.tsx");
  assert.match(api, /LIMIT \$3 OFFSET \$4/);
  assert.match(api, /hasMore: result\.rows\.length === limit/);
  assert.match(page, /URLSearchParams\(\{ limit: "100", offset: String\(offset\) \}\)/);
  assert.match(page, /Load more tickets/);
});


test("Runner decline resolves only the current dispatch-cycle offer and updates its exact row", () => {
  const handler = read("../apps/runner/server/runner-decline-handler.ts");
  const route = read("../app/api/runner/jobs/[id]/decline/route.ts");
  assert.ok(handler.includes("FROM public.runner_dispatch_state"));
  assert.ok(handler.includes("FOR UPDATE"));
  assert.ok(handler.includes("dispatchState.current_runner_id !== auth.runner.id"));
  assert.ok(handler.includes("AND o.dispatch_cycle = $3"));
  assert.ok(handler.includes("AND o.offer_status = 'offered'"));
  assert.ok(handler.includes("WHERE id = $1"));
  assert.ok(handler.includes("AND job_id = $2"));
  assert.ok(handler.includes("AND runner_id = $3"));
  assert.ok(handler.includes("AND ($4::integer IS NULL OR dispatch_cycle = $4)"));
  assert.ok(!handler.includes("WHERE job_id = $1\n           AND runner_id = $2\n           AND offer_status = 'offered'"));
  assert.ok(route.includes("createDeclinePostHandler(productionDependencies)"));
});
test("Admin performance configuration rejects unordered thresholds and duplicate severity keys", () => {
  const current = [
    { tierKey: "silver", sortOrder: 0, pointsRequired: 0 },
    { tierKey: "gold", sortOrder: 1, pointsRequired: null },
    { tierKey: "platinum", sortOrder: 2, pointsRequired: null },
    { tierKey: "diamond", sortOrder: 3, pointsRequired: null },
  ];
  assert.equal(
    validateTierThresholdProgression(current, [
      { tierKey: "silver", pointsRequired: 2000 },
      { tierKey: "gold", pointsRequired: 1000 },
    ]),
    "gold must require more points than silver.",
  );
  assert.equal(
    validateTierThresholdProgression(current, [
      { tierKey: "silver", pointsRequired: 0 },
      { tierKey: "gold", pointsRequired: null },
    ]),
    null,
  );
  assert.equal(
    validateTierThresholdProgression(current, [
      { tierKey: "silver", pointsRequired: 0 },
      { tierKey: "gold", pointsRequired: null },
      { tierKey: "platinum", pointsRequired: 3000 },
    ]),
    "platinum cannot be configured while a lower tier has no points threshold.",
  );
  assert.equal(
    validateTierThresholdProgression(current, [
      { tierKey: "silver", pointsRequired: 0 },
      { tierKey: "silver", pointsRequired: 100 },
    ]),
    "Tier silver was submitted more than once.",
  );
  assert.equal(
    validateTierThresholdProgression(current, [
      { tierKey: "unknown", pointsRequired: 100 },
    ]),
    "Unknown tier: unknown.",
  );

  assert.deepEqual(
    findDuplicatePointRuleKey([
      { eventType: "verified_general_issue", severity: "minor" },
      { eventType: "verified_general_issue", severity: "critical" },
    ]),
    null,
  );
  assert.deepEqual(
    findDuplicatePointRuleKey([
      { eventType: "verified_general_issue", severity: "minor" },
      { eventType: "verified_general_issue", severity: "minor" },
    ]),
    { eventType: "verified_general_issue", severity: "minor" },
  );
  assert.deepEqual(
    findDuplicatePointRuleKey([
      { eventType: "errand_completed" },
      { eventType: "errand_completed", severity: "all" },
    ]),
    { eventType: "errand_completed", severity: "all" },
  );
});

test("Customer Runner ratings use the two-decimal automatic score scale and 0–5 clamping", () => {
  assert.deepEqual(CUSTOMER_RATING_DELTAS, {
    1: -0.02, 2: -0.01, 3: 0.00, 4: 0.01, 5: 0.02,
  });
  for (const [stars, delta] of [[1, -0.02], [2, -0.01], [3, 0], [4, 0.01], [5, 0.02]]) {
    assert.equal(customerRatingDelta(stars), delta);
  }
  assert.throws(() => customerRatingDelta(0), RangeError);
  assert.deepEqual(calculateCustomerReputationAdjustment(4.98, 0.02), {
    scoreBefore: 4.98, scoreAfter: 5.00, appliedDelta: 0.02,
  });
  assert.deepEqual(calculateCustomerReputationAdjustment(5.00, -0.02), {
    scoreBefore: 5.00, scoreAfter: 4.98, appliedDelta: -0.02,
  });
  assert.deepEqual(calculateCustomerReputationAdjustment(0.01, -0.02), {
    scoreBefore: 0.01, scoreAfter: 0.00, appliedDelta: -0.01,
  });
  assert.throws(() => calculateCustomerReputationAdjustment(4.50, 0.001), RangeError);
  const status = read("../app/api/runner/jobs/[id]/status/route.ts");
  assert.ok(status.includes("applyCustomerReputationEvent(client"));
  assert.ok(status.includes("customerRatingDelta(score, reputationPolicy.ratingDeltas)"));
  assert.match(status, /sourceRef: id/);
  const migration = read("../apps/runner/database/migrations/2026-12-29-runner-customer-reputation-policy.sql");
  assert.match(migration, /runner_customer_reputation_balances/);
  assert.match(migration, /WITH RECURSIVE ranked_events/);
  assert.match(migration, /runner_customer_rating/);
  assert.match(migration, /runner_customer_reputation_policy/);
  const precisionMigration = read("../apps/runner/database/migrations/2026-12-30-runner-customer-rating-precision-and-cancellation-policy.sql");
  assert.ok(precisionMigration.includes("WHEN 'rating_1' THEN -0.02"));
  assert.ok(precisionMigration.includes("WHEN 'customer_cancellation' THEN -0.01"));
});

test("Customer cancellation reputation penalties require confirmed Runner acceptance", () => {
  assert.equal(isCustomerCancellationPenaltyEligible("offered", null), false);
  assert.equal(isCustomerCancellationPenaltyEligible("offered", "runner-1"), false);
  assert.equal(isCustomerCancellationPenaltyEligible("accepted", null), false);
  assert.equal(isCustomerCancellationPenaltyEligible("accepted", "runner-1"), true);
  assert.equal(isCustomerCancellationPenaltyEligible("in_progress", "runner-1"), true);
  assert.equal(isCustomerCancellationPenaltyEligible("in_progress", null), false);

  const cancellation = read("../app/api/customer/errands/[id]/cancel/route.ts");
  const reputation = read("../apps/runner/server/customer-reputation.mjs");
  assert.ok(cancellation.includes("classifyCustomerCancellationStage(runnerJob)"));
  assert.ok(cancellation.includes("recordCustomerCancellationReputationEvent(runnerClient"));
  assert.ok(cancellation.includes("customerReputationPenaltyEligible: cancellationPenaltyEligible"));
  assert.ok(cancellation.includes("FROM public.runner_job_cancellations"));
  assert.ok(cancellation.includes("cancelled_by = 'customer'"));
  assert.ok(cancellation.includes('priorCancellation?.cancellation_stage === "accepted"'));
  assert.ok(reputation.includes("isCustomerCancellationPenaltyEligible("));
  assert.ok(reputation.includes("if (!penaltyEligible)"));
});

test("Legacy Customer reputation defaults are normalized until the precision migration completes", async () => {
  const legacyRows = [
    { policy_key: "rating_1", adjustment: "-0.20" },
    { policy_key: "rating_2", adjustment: "-0.10" },
    { policy_key: "rating_3", adjustment: "0.00" },
    { policy_key: "rating_4", adjustment: "0.10" },
    { policy_key: "rating_5", adjustment: "0.20" },
    { policy_key: "customer_cancellation", adjustment: "-0.10" },
  ];
  const pendingClient = {
    query: async (sql) => String(sql).includes("public.schema_migrations")
      ? { rows: [] }
      : { rows: legacyRows },
  };
  assert.equal(await isCustomerReputationPolicyStorageReady(pendingClient), false);
  assert.deepEqual(await getCustomerReputationPolicy(pendingClient), {
    ratingDeltas: { 1: -0.02, 2: -0.01, 3: 0, 4: 0.01, 5: 0.02 },
    cancellationDelta: -0.01,
  });

  // Once the database migration is recorded, Admin may deliberately choose
  // a numeric value that matches an old default; it must then be respected.
  const migratedClient = {
    query: async (sql) => String(sql).includes("public.schema_migrations")
      ? { rows: [{ version: "2026-12-30-runner-customer-rating-precision-and-cancellation-policy" }] }
      : { rows: legacyRows },
  };
  assert.equal(await isCustomerReputationPolicyStorageReady(migratedClient), true);
  assert.deepEqual(await getCustomerReputationPolicy(migratedClient), {
    ratingDeltas: { 1: -0.20, 2: -0.10, 3: 0, 4: 0.10, 5: 0.20 },
    cancellationDelta: -0.10,
  });
});

test("Admin-configured Customer reputation policy is applied to future rating and cancellation events", async () => {
  const client = {
    query: async (sql) => {
      if (String(sql).includes("public.schema_migrations")) {
        return { rows: [{ version: "2026-12-30-runner-customer-rating-precision-and-cancellation-policy" }] };
      }
      return {
        rows: [
          { policy_key: "rating_1", adjustment: "-0.50" },
          { policy_key: "rating_2", adjustment: "-0.20" },
          { policy_key: "rating_3", adjustment: "0.00" },
          { policy_key: "rating_4", adjustment: "0.15" },
          { policy_key: "rating_5", adjustment: "0.30" },
          { policy_key: "customer_cancellation", adjustment: "-0.25" },
        ],
      };
    },
  };
  const policy = await getCustomerReputationPolicy(client);
  assert.deepEqual(policy, {
    ratingDeltas: { 1: -0.5, 2: -0.2, 3: 0, 4: 0.15, 5: 0.3 },
    cancellationDelta: -0.25,
  });
  assert.equal(customerRatingDelta(5, policy.ratingDeltas), 0.3);

  const adminPolicyApi = read("../app/api/admin/customer-reputation-policy/route.ts");
  const adminPolicyUi = read("../apps/admin/features/customer-rating-reasons/CustomerRatingReasonsPage.tsx");
  assert.match(adminPolicyApi, /export async function PATCH/);
  assert.match(adminPolicyApi, /isCustomerReputationPolicyStorageReady/);
  assert.match(adminPolicyApi, /Customer reputation precision migration must complete/);
  assert.match(adminPolicyApi, /One- and two-star ratings must not increase reputation/);
  assert.match(adminPolicyUi, /Customer reputation policy/);
  assert.match(adminPolicyUi, /Save reputation policy/);

  const cancellation = read("../app/api/customer/errands/[id]/cancel/route.ts");
  const reputation = read("../apps/runner/server/customer-reputation.mjs");
  assert.ok(cancellation.includes("recordCustomerCancellationReputationEvent(runnerClient"));
  assert.match(reputation, /const policy = await getCustomerReputationPolicy\(client\)/);
  assert.match(reputation, /requestedDelta: policy\.cancellationDelta/);
});

test("verified-issue reputation deductions are bounded, editable policy values", () => {
  const valid = [
    { severity: "minor", deductionAmount: 0.10, isActive: true },
    { severity: "moderate", deductionAmount: 0.29, isActive: true },
    { severity: "serious", deductionAmount: 0.50, isActive: true },
    { severity: "critical", deductionAmount: 1.00, isActive: true },
  ];
  assert.equal(validateVerifiedIssueReputationPolicies(valid), null);
  assert.match(validateVerifiedIssueReputationPolicies(valid.slice(0, 3)), /All four/);
  assert.match(validateVerifiedIssueReputationPolicies([
    ...valid.slice(0, 3), { ...valid[3], deductionAmount: 5.01 },
  ]), /between 0.00 and 5.00/);
  assert.match(validateVerifiedIssueReputationPolicies([
    ...valid.slice(0, 3), { ...valid[3], deductionAmount: 0.001 },
  ]), /two decimal places/);
  assert.equal(validateVerifiedIssueReputationPolicies([
    ...valid.slice(0, 3), { ...valid[3], deductionAmount: 0.29 },
  ]), null);
  assert.match(validateVerifiedIssueReputationPolicies([
    ...valid.slice(0, 3), { ...valid[3], deductionAmount: 0.291 },
  ]), /two decimal places/);
  const route = read("../app/api/admin/reputation-events/route.ts");
  const policyApi = read("../app/api/admin/reputation-severity-policy/route.ts");
  assert.match(route, /runner_verified_issue_reputation_policy/);
  assert.doesNotMatch(route, /const DEDUCTIONS/);
  assert.match(policyApi, /authenticateAdmin/);
  assert.match(policyApi, /isSameOrigin/);
});

test("Admin dashboard exposes Customer and Runner reputation deduction controls", () => {
  const adminDashboard = read("../apps/admin/features/dashboard/AdminDashboard.tsx");
  const customerRatingPage = read("../apps/admin/features/customer-rating-reasons/CustomerRatingReasonsPage.tsx");
  const reputationPage = read("../apps/admin/features/reputation/ReputationEventsPage.tsx");
  const runnerPerformancePage = read("../apps/admin/features/runner-performance/RunnerPerformancePage.tsx");

  assert.ok(adminDashboard.includes('href="/admin/runner-performance"'));
  assert.ok(adminDashboard.includes('href="/admin/reputation"'));
  assert.match(adminDashboard, /Reputation and deductions/);
  assert.match(adminDashboard, /Runner performance/);
  assert.match(customerRatingPage, /Customer reputation policy/);
  assert.match(customerRatingPage, /Save reputation policy/);
  assert.match(reputationPage, /Verified-issue deduction policy/);
  assert.match(runnerPerformancePage, /Point awards/);
  assert.ok(runnerPerformancePage.includes("Points (+ / −)"));
});

test("Runner performance tiers are Admin-configurable, visible and evaluated quarterly", () => {
  const adminApi = read("../app/api/admin/runner-performance/route.ts");
  const adminPage = read("../apps/admin/features/runner-performance/RunnerPerformancePage.tsx");
  const profileApi = read("../app/api/runner/me/route.ts");
  const dispatch = read("../apps/runner/server/automatic-dispatch.ts");
  const dashboard = read("../apps/runner/src/components/RunnerDashboardChrome.tsx");
  const vercel = read("../vercel.json");
  const quarterlyClose = read("../app/api/internal/runner-performance/quarterly-close/route.ts");
  assert.match(adminApi, /is_active = COALESCE\(\$4::boolean, is_active\)/);
  assert.match(adminApi, /performance_points/);
  assert.match(adminApi, /current_tier_label/);
  assert.match(adminPage, /Available for promotion/);
  assert.match(adminPage, /Current tier/);
  const tierMigration = read("../apps/runner/database/migrations/2026-12-30-runner-performance-tier-benefits-and-qualification.sql");
  assert.doesNotMatch(tierMigration, /points_required = CASE tier_key/);
  assert.doesNotMatch(tierMigration, /WHEN 'gold' THEN 3000|WHEN 'platinum' THEN 5000|WHEN 'diamond' THEN 7000/);
  assert.doesNotMatch(tierMigration, /Priority SaMi support queue|Highest-priority SaMi support queue/);
  assert.match(tierMigration, /maximum_cancellation_rate BETWEEN 0 AND 100/);
  assert.match(tierMigration, /support_priority BETWEEN 0 AND 32767/);
  assert.match(tierMigration, /support_response_target_minutes IS NULL[\s\S]*OR support_response_target_minutes >= 1/);
  assert.match(profileApi, /current_tier/);
  assert.match(dispatch, /tier_distance_credit_meters/);
  assert.doesNotMatch(dashboard, /PERFORMANCE_TIERS/);
  assert.match(dashboard, /progression threshold has not been configured/);
  assert.match(dashboard, /pointsToMaintainCurrentTier/);
  assert.match(quarterlyClose, /selectQuarterlyPerformanceTier/);
  const supportMigration = read("../database/migrations/2026-12-30-runner-priority-support-tickets.sql");
  assert.match(supportMigration, /support_priority BETWEEN 0 AND 32767/);
  assert.match(supportMigration, /support_response_target_minutes IS NULL[\s\S]*OR support_response_target_minutes >= 1/);
  const runnerSupportRoute = read("../app/api/runner/support/tickets/route.ts");
  assert.match(runnerSupportRoute, /const priority = Number\(tier\.support_priority\) \|\| 0/);
  assert.match(runnerSupportRoute, /Number\(tier\.support_response_target_minutes\)/);
  assert.doesNotMatch(runnerSupportRoute, /Math\.min\(3,/);
  assert.doesNotMatch(runnerSupportRoute, /Math\.min\(1440,/);
  assert.doesNotMatch(runnerSupportRoute, /Math\.max\(15,/);
  assert.match(profileApi, /current_tier_points_required/);
  const platformRecovery = read("../app/api/internal/platform-recovery/route.ts");
  assert.match(platformRecovery, /name: "runner-performance-quarterly-close"/);
});

test("period-wide tier thresholds recalculate from zero each period", async () => {
  const { selectQuarterlyPerformanceTier } = await import("../apps/runner/server/reputation-performance-metrics.mjs");
  const tiers = [
    { tierKey: "silver", sortOrder: 0, pointsRequired: 0, maximumCancellationRate: 4, isActive: true, isCurrent: false },
    { tierKey: "gold", sortOrder: 1, pointsRequired: 3000, maximumCancellationRate: 4, isActive: true, isCurrent: false },
    { tierKey: "platinum", sortOrder: 2, pointsRequired: 5000, maximumCancellationRate: 4, isActive: true, isCurrent: false },
    { tierKey: "diamond", sortOrder: 3, pointsRequired: 7000, maximumCancellationRate: 4, isActive: true, isCurrent: false },
  ];
  const make = (points, currentKey) => selectQuarterlyPerformanceTier(
    tiers.map((tier) => ({ ...tier, isCurrent: tier.tierKey === currentKey })),
    { points, acceptanceScore: 100, acceptanceSampleSize: 100, ratingAverage: 5, ratingCount: 10,
      cancellationRate: 0, cancellationSampleSize: 50, completedErrands: Math.floor(points / 100) },
  ).selectedTierKey;

  assert.equal(make(2999, "gold"), "silver");
  assert.equal(make(3000, "silver"), "gold");
  assert.equal(make(4999, "platinum"), "gold");
  assert.equal(make(5000, "gold"), "platinum");
  assert.equal(make(6999, "diamond"), "platinum");
  assert.equal(make(7000, "platinum"), "diamond");
  assert.equal(make(3000, "diamond"), "gold");
  assert.equal(make(0, "diamond"), "silver");
});

test("optional tier quality gates apply only when explicitly configured", async () => {
  const { selectQuarterlyPerformanceTier } = await import("../apps/runner/server/reputation-performance-metrics.mjs");
  const tiers = [
    { tierKey: "silver", sortOrder: 0, pointsRequired: 0, maximumCancellationRate: 4, isActive: true },
    { tierKey: "gold", sortOrder: 1, pointsRequired: 3000, maximumCancellationRate: 4, isActive: true, minimumAcceptanceScore: 90 },
    { tierKey: "platinum", sortOrder: 2, pointsRequired: 5000, maximumCancellationRate: 4, isActive: true },
  ];
  const result = selectQuarterlyPerformanceTier(tiers, {
    points: 5000, acceptanceScore: 80, acceptanceSampleSize: 100, ratingAverage: 5, ratingCount: 20,
    cancellationRate: 0, cancellationSampleSize: 50, completedErrands: 50,
  });
  assert.equal(result.selectedTierKey, "platinum");
  assert.equal(result.evaluations.find((item) => item.tierKey === "gold").eligible, false);

  const noOfferHistory = selectQuarterlyPerformanceTier(tiers, {
    points: 5000, acceptanceScore: 100, acceptanceSampleSize: 0,
    ratingAverage: 5, ratingCount: 20,
    cancellationRate: 0, cancellationSampleSize: 50, completedErrands: 50,
  });
  assert.equal(noOfferHistory.selectedTierKey, "platinum");
  assert.equal(noOfferHistory.evaluations.find((item) => item.tierKey === "gold").eligible, false);
});
