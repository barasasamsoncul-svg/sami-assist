import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Customer general reputation starts at five, combines Runner feedback with the full reputation ledger, and remains decimal", () => {
  const profile = read("../app/api/customer/profile/route.ts");
  const cancellation = read("../app/api/customer/errands/[id]/cancel/route.ts");
  const account = read("../apps/mobile/app/(app)/account.tsx");

  assert.match(profile, /average: 5/);
  assert.match(profile, /runner_customer_ratings/);
  assert.match(profile, /SUM\(delta\)/);
  assert.match(profile, /baseRating \+ reputationDelta/);
  assert.match(profile, /toFixed\(2\)/);
  assert.doesNotMatch(profile, /subject_ref = \$1[\s\S]{0,80}delta < 0/);
  assert.match(cancellation, /'customer_cancellation',[\s\S]{0,100}-0\.10/);
  assert.match(cancellation, /ON CONFLICT \(subject_type, source_type, source_ref\) DO NOTHING/);
  assert.match(account, /customer\.rating\.average\.toFixed\(2\)/);
});

test("Runner acceptance rate uses the last 100 decided incoming errands and begins at 100 percent", () => {
  const profile = read("../app/api/runner/me/route.ts");
  const dispatch = read("../apps/runner/server/automatic-dispatch.ts");

  for (const source of [profile, dispatch]) {
    assert.match(source, /offer_status IN \('accepted', 'declined', 'expired'\)/);
    assert.match(source, /LIMIT 100/);
    assert.match(source, /offer_status = 'accepted'/);
    assert.match(source, /100\.00/);
  }
  assert.match(profile, /acceptanceRate: Number\(row\.acceptance_rate \?\? 100\)/);
});

test("Runner cancellation affects reliability but never creates a star-rating deduction", () => {
  const cancel = read("../app/api/runner/jobs/[id]/cancel/route.ts");
  const profile = read("../app/api/runner/me/route.ts");
  const experience = read("../apps/runner/src/features/runner-dashboard/components/RunnerErrandExperience.tsx");

  assert.match(cancel, /pickup_verified_at/);
  assert.match(cancel, /'runner',[\s\S]{0,140}'runner_cancelled_before_pickup'/);
  assert.match(cancel, /INSERT INTO public\\.runner_job_cancellations/);
  assert.match(cancel, /reputationRatingDeduction: 0/);
  assert.doesNotMatch(cancel, /INSERT INTO public\.runner_reputation_events/);
  assert.match(profile, /cancelled_by = 'runner'/);
  assert.match(profile, /cancellation_stage IN \('accepted', 'in_progress'\)/);
  assert.match(profile, /LIMIT 100/);
  assert.match(experience, /cancelRunnerJob\(currentJob\.id\)/);
  assert.match(experience, /star rating is not reduced/);
});

test("Runner dashboard and Performance screen display live server metrics and quarterly progress", () => {
  const api = read("../app/api/runner/me/route.ts");
  const chrome = read("../apps/runner/src/components/RunnerDashboardChrome.tsx");
  const dashboard = read("../apps/runner/src/features/runner-dashboard/RunnerDashboardView.tsx");
  const section = read("../apps/runner/app/(app)/runner-section.tsx");

  for (const field of [
    "ratingAverage",
    "acceptanceRate",
    "cancellationRate",
    "performanceTier",
    "performancePoints",
  ]) {
    assert.ok(api.includes(field), `Runner API is missing ${field}`);
  }
  assert.match(dashboard, /ratingAverage=\{runner\?\.ratingAverage/);
  assert.match(dashboard, /acceptanceRate=\{runner\?\.acceptanceRate/);
  assert.match(dashboard, /cancellationRate=\{runner\?\.cancellationRate/);
  assert.match(chrome, /acceptanceRate\.toFixed/);
  assert.match(chrome, /cancellationRate\.toFixed/);
  assert.match(section, /section === "performance"/);
  assert.match(section, /cancellationEligible = runner\.cancellationRate <= 4/);
});

test("Dispatch priority considers performance tier, points, acceptance, cancellation, rating and distance", () => {
  const dispatch = read("../apps/runner/server/automatic-dispatch.ts");

  assert.match(dispatch, /performance_tier_sort_order DESC/);
  assert.match(dispatch, /performance_points DESC/);
  assert.match(dispatch, /acceptance\.acceptance_rate DESC/);
  assert.match(dispatch, /cancellation\.cancellation_rate ASC/);
  assert.match(dispatch, /ratings\.average_rating DESC/);
  assert.match(dispatch, /distance_meters ASC/);
  assert.match(dispatch, /runner_acceptance_rate_snapshot/);
  assert.match(dispatch, /runner_tier_snapshot/);
  assert.match(dispatch, /runner_performance_points_snapshot/);
});

test("Only verified Admin reputation events apply severity-based deductions", () => {
  const route = read("../app/api/admin/reputation-events/route.ts");
  const page = read("../apps/admin/features/reputation/ReputationEventsPage.tsx");

  assert.match(route, /authenticateAdmin/);
  assert.match(route, /isSameOrigin/);
  assert.match(route, /minor: 0\.10/);
  assert.match(route, /moderate: 0\.25/);
  assert.match(route, /serious: 0\.50/);
  assert.match(route, /critical: 1\.00/);
  assert.match(route, /Only resolved or closed support tickets/);
  assert.match(route, /subjectType !== "runner"/);
  assert.match(route, /ON CONFLICT \(subject_type, source_type, source_ref\) DO NOTHING/);
  assert.match(page, /reviewed and verified/);
});

test("Performance points are configured by Admin and only awarded for implemented events", () => {
  const config = read("../app/api/admin/runner-performance/route.ts");
  const completion = read("../app/api/customer/errands/[id]/rating/route.ts");
  const migration = read("../apps/runner/database/migrations/2026-12-28-runner-reputation-performance.sql");

  assert.match(config, /"errand_completed"/);
  assert.match(config, /"positive_customer_rating"/);
  assert.match(completion, /'runner_job_completed'/);
  assert.match(completion, /'runner_service_rating'/);
  assert.match(completion, /ON CONFLICT \(runner_id, source_type, source_ref\) DO NOTHING/);
  assert.match(migration, /runner_performance_point_rules/);
  assert.match(migration, /points_required/);
});

test("Quarterly promotion requires the configured points target and cancellation rate at or below four percent", () => {
  const close = read("../app/api/internal/runner-performance/quarterly-close/route.ts");
  const recovery = read("../app/api/internal/platform-recovery/route.ts");
  const vercel = JSON.parse(read("../vercel.json"));

  assert.match(close, /date_trunc\('quarter'/);
  assert.match(close, /points >= nextTier\.points_required/);
  assert.match(close, /cancellationRate <= Number\(nextTier\.maximum_cancellation_rate\)/);
  assert.match(close, /ON CONFLICT \(runner_id, period_start\) DO NOTHING/);
  assert.match(recovery, /recoverRunnerPerformanceQuarterlyClose/);
  assert.deepEqual(Object.keys(vercel.schedules), ["platform-recovery"]);
});
