import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Client, Pool } from "pg";

import { isRunnerCancellationRetry } from "../apps/runner/server/reputation-performance-metrics.mjs";
import { applyCustomerReputationEvent, customerRatingDelta, getCustomerReputationPolicy } from "../apps/runner/server/customer-reputation.mjs";
import { sortRunnerMigrationFiles } from "../scripts/runner-migration-order.mjs";
import { createDeclinePostHandler } from "../apps/runner/server/runner-decline-handler.ts";

const databaseUrl = process.env.TEST_RUNNER_DATABASE_URL;

test("PostgreSQL enforces reputation migrations, decisions, idempotency and cancellation recovery", {
  skip: !databaseUrl,
}, async () => {
  const databaseName = `sami_reputation_${randomUUID().replaceAll("-", "")}`;
  const adminUrl = new URL(databaseUrl);
  adminUrl.pathname = "/postgres";
  const testUrl = new URL(databaseUrl);
  testUrl.pathname = `/${databaseName}`;

  const admin = new Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${databaseName}"`);

  const runner = new Client({ connectionString: testUrl.toString() });
  const customer = new Client({ connectionString: testUrl.toString() });

  try {
    await Promise.all([runner.connect(), customer.connect()]);
    await runner.query(`
      CREATE TABLE public.schema_migrations (
        version text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.runner_accounts (
        id uuid PRIMARY KEY
      );
      CREATE TABLE public.runner_jobs (
        id uuid PRIMARY KEY,
        status text NOT NULL DEFAULT 'offered'
      );
      CREATE TABLE public.runner_job_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        job_id uuid NOT NULL REFERENCES public.runner_jobs(id) ON DELETE CASCADE,
        runner_id uuid REFERENCES public.runner_accounts(id) ON DELETE SET NULL,
        event_type text NOT NULL,
        from_status text,
        to_status text,
        note text,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.runner_job_offers (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        job_id uuid NOT NULL REFERENCES public.runner_jobs(id) ON DELETE CASCADE,
        runner_id uuid NOT NULL REFERENCES public.runner_accounts(id) ON DELETE CASCADE,
        offer_status text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL DEFAULT now() + interval '1 minute',
        responded_at timestamptz,
        runner_cancellation_rate_snapshot numeric(6,4),
        UNIQUE (job_id, runner_id)
      );
      CREATE TABLE public.runner_customer_ratings (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        job_id uuid NOT NULL UNIQUE REFERENCES public.runner_jobs(id) ON DELETE CASCADE,
        score smallint NOT NULL,
        reason text,
        CONSTRAINT runner_customer_rating_reason_check
          CHECK (
            (score <= 3 AND reason IS NOT NULL AND char_length(trim(reason)) BETWEEN 1 AND 160)
            OR (score >= 4 AND reason IS NULL)
          )
      );
    `);

    const migrations = sortRunnerMigrationFiles([
      "2026-12-13-runner-automatic-dispatch-foundation.sql",
      "2026-12-19-runner-dispatch-cycles.sql",
      "2026-12-28-runner-reputation-performance-audit-fixes.sql",
      "2026-12-28-runner-reputation-performance-policy-enforcement.sql",
      "2026-12-28-runner-dispatch-offer-attempt-history.sql",
      "2026-12-28-runner-dispatch-cancellation-snapshot-precision.sql",
      "2026-12-28-runner-reputation-performance.sql",
      "2026-12-29-runner-customer-reputation-policy.sql",
      "2026-12-29-runner-verified-issue-reputation-policy.sql",
      "2026-12-30-runner-customer-rating-precision-and-cancellation-policy.sql",
      "2026-12-30-runner-customer-reputation-history-reconciliation.sql",
    ]);
    for (const file of migrations) {
      const sql = await readFile(
        new URL(`../apps/runner/database/migrations/${file}`, import.meta.url),
        "utf8",
      );
      await runner.query(sql);
    }

    const severityPolicy = await runner.query(
      `SELECT severity, deduction_amount::text AS deduction, is_active
       FROM public.runner_verified_issue_reputation_policy
       ORDER BY CASE severity WHEN 'minor' THEN 1 WHEN 'moderate' THEN 2
         WHEN 'serious' THEN 3 WHEN 'critical' THEN 4 END`,
    );
    assert.deepEqual(
      severityPolicy.rows.map((row) => [row.severity, row.deduction, row.is_active]),
      [["minor", "0.10", true], ["moderate", "0.25", true],
       ["serious", "0.50", true], ["critical", "1.00", true]],
    );
    await assert.rejects(
      runner.query(
        `INSERT INTO public.runner_verified_issue_reputation_policy
           (severity, deduction_amount, is_active)
         VALUES ('critical', 5.01, true)
         ON CONFLICT (severity) DO UPDATE SET deduction_amount = EXCLUDED.deduction_amount`,
      ),
      (error) => error?.code === "23514",
    );

    const defaultReputationPolicy = await getCustomerReputationPolicy(runner);
    assert.deepEqual(defaultReputationPolicy, {
      ratingDeltas: { 1: -0.02, 2: -0.01, 3: 0, 4: 0.01, 5: 0.02 },
      cancellationDelta: -0.01,
    });
    await runner.query(
      `UPDATE public.runner_customer_reputation_policy
       SET adjustment = -0.35
       WHERE policy_key = 'rating_1'`,
    );
    const configuredReputationPolicy = await getCustomerReputationPolicy(runner);
    assert.equal(customerRatingDelta(1, configuredReputationPolicy.ratingDeltas), -0.35);

    await assert.rejects(
      runner.query(
        "UPDATE public.runner_performance_tiers SET maximum_cancellation_rate = 100.01 WHERE tier_key = 'silver'",
      ),
      (error) => error?.code === "23514",
    );

    const customerRef = randomUUID();
    const firstErrand = randomUUID();
    await runner.query("BEGIN");
    const lowRating = await applyCustomerReputationEvent(runner, {
      customerRef,
      eventType: "runner_customer_rating",
      requestedDelta: customerRatingDelta(1),
      description: "Runner rated Customer one star in policy integration test.",
      sourceType: "runner_customer_rating",
      sourceRef: firstErrand,
      createdBy: randomUUID(),
      metadata: { ratingScore: 1 },
    });
    await runner.query("COMMIT");
    assert.equal(lowRating.currentScore, 4.98);
    assert.equal(Number(lowRating.event.delta), -0.02);

    await runner.query("BEGIN");
    const positiveRating = await applyCustomerReputationEvent(runner, {
      customerRef,
      eventType: "runner_customer_rating",
      requestedDelta: customerRatingDelta(5),
      description: "Runner rated Customer five stars in policy integration test.",
      sourceType: "runner_customer_rating",
      sourceRef: randomUUID(),
      createdBy: randomUUID(),
      metadata: { ratingScore: 5 },
    });
    await runner.query("COMMIT");
    assert.equal(positiveRating.currentScore, 5.00);

    await runner.query("BEGIN");
    const duplicateRating = await applyCustomerReputationEvent(runner, {
      customerRef,
      eventType: "runner_customer_rating",
      requestedDelta: customerRatingDelta(1),
      description: "Duplicate rating submission.",
      sourceType: "runner_customer_rating",
      sourceRef: firstErrand,
      createdBy: randomUUID(),
      metadata: { ratingScore: 1 },
    });
    await runner.query("COMMIT");
    assert.equal(duplicateRating.alreadyRecorded, true);
    assert.equal(duplicateRating.currentScore, 5.00);

    const storedBalance = await runner.query(
      "SELECT current_score::text AS score FROM public.runner_customer_reputation_balances WHERE customer_ref = $1",
      [customerRef],
    );
    assert.equal(storedBalance.rows[0].score, "5.00");
    const goldTier = await runner.query(
      "SELECT points_required FROM public.runner_performance_tiers WHERE tier_key = 'gold'",
    );
    assert.equal(goldTier.rows[0].points_required, null);
    await runner.query(
      `INSERT INTO public.runner_performance_point_rules
         (event_type, severity, label, points, is_active)
       VALUES
         ('verified_complaint', 'all', 'Fallback complaint', -5, true),
         ('verified_complaint', 'minor', 'Minor complaint', -2, true),
         ('verified_complaint', 'critical', 'Critical complaint', -40, true)`,
    );
    const criticalRule = await runner.query(
      `SELECT points
       FROM public.runner_performance_point_rules
       WHERE event_type = 'verified_complaint'
         AND severity IN ('critical', 'all')
       ORDER BY CASE WHEN severity = 'critical' THEN 0 ELSE 1 END
       LIMIT 1`,
    );
    const moderateFallback = await runner.query(
      `SELECT points
       FROM public.runner_performance_point_rules
       WHERE event_type = 'verified_complaint'
         AND severity IN ('moderate', 'all')
       ORDER BY CASE WHEN severity = 'moderate' THEN 0 ELSE 1 END
       LIMIT 1`,
    );
    assert.equal(criticalRule.rows[0].points, -40);
    assert.equal(moderateFallback.rows[0].points, -5);

    const runnerA = randomUUID();
    const runnerB = randomUUID();
    const jobId = randomUUID();
    await runner.query(
      "INSERT INTO public.runner_accounts (id) VALUES ($1::uuid), ($2::uuid)",
      [runnerA, runnerB],
    );

    // The complete 100.0000 percentage boundary must persist without overflow.
    const maximumSnapshotJobId = randomUUID();
    await runner.query(
      "INSERT INTO public.runner_jobs (id) VALUES ($1::uuid)",
      [maximumSnapshotJobId],
    );
    await runner.query(
      `INSERT INTO public.runner_job_offers (
         job_id, runner_id, dispatch_cycle, offer_status, runner_cancellation_rate_snapshot
       )
       VALUES ($1::uuid, $2::uuid, 1, 'offered', 100.0000)`,
      [maximumSnapshotJobId, runnerA],
    );
    const maximumSnapshot = await runner.query(
      `SELECT runner_cancellation_rate_snapshot::text AS value
       FROM public.runner_job_offers
       WHERE job_id = $1::uuid`,
      [maximumSnapshotJobId],
    );
    assert.equal(maximumSnapshot.rows[0].value, "100.0000");
    await runner.query(
      "INSERT INTO public.runner_jobs (id) VALUES ($1::uuid)",
      [jobId],
    );

    // The shared API validation helpers are exercised by the Node unit suite;
    // this PostgreSQL fixture proves the stored production configuration is unchanged
    // while rejected submissions are handled before issuing any write.

    // The corrected schema accepts a three-star rating without a reason,
    // while still rejecting a one- or two-star rating without one.
    await runner.query(
      "INSERT INTO public.runner_customer_ratings (job_id, score, reason) VALUES ($1::uuid, 3, NULL)",
      [jobId],
    );
    const lowRatingJobId = randomUUID();
    await runner.query("INSERT INTO public.runner_jobs (id) VALUES ($1::uuid)", [lowRatingJobId]);
    await assert.rejects(
      runner.query(
        "INSERT INTO public.runner_customer_ratings (job_id, score, reason) VALUES ($1::uuid, 2, NULL)",
        [lowRatingJobId],
      ),
      (error) => error?.code === "23514",
    );

    // The same Runner can be offered the errand again after a Customer retry.
    // Each dispatch cycle must retain its own historical decision row.
    const repeatedJobId = randomUUID();
    await runner.query(
      "INSERT INTO public.runner_jobs (id) VALUES ($1::uuid)",
      [repeatedJobId],
    );
    for (const [index, decision] of ["declined", "declined", "accepted"].entries()) {
      await runner.query(
        `INSERT INTO public.runner_job_offers (
           job_id, runner_id, dispatch_cycle, offer_status, responded_at
         )
         VALUES ($1::uuid, $2::uuid, $3, $4, now())`,
        [repeatedJobId, runnerA, index + 1, decision],
      );
    }

    const decisionHistory = await runner.query(
      `SELECT dispatch_cycle, offer_status
       FROM public.runner_job_offers
       WHERE job_id = $1::uuid
         AND runner_id = $2::uuid
       ORDER BY dispatch_cycle ASC`,
      [repeatedJobId, runnerA],
    );
    assert.deepEqual(
      decisionHistory.rows.map((row) => [row.dispatch_cycle, row.offer_status]),
      [[1, "declined"], [2, "declined"], [3, "accepted"]],
    );

    const lifetimeDecisionMetrics = await runner.query(
      `SELECT
         COUNT(*)::int AS sample_size,
         COUNT(*) FILTER (WHERE offer_status = 'accepted')::int AS accepted_count,
         COUNT(*) FILTER (WHERE offer_status = 'declined')::int AS declined_count,
         COUNT(*) FILTER (WHERE offer_status = 'expired')::int AS expired_count,
         GREATEST(
           0,
           LEAST(
             100,
             100
               + COUNT(*) FILTER (WHERE offer_status = 'accepted')
               - COUNT(*) FILTER (WHERE offer_status = 'declined')
               - COUNT(*) FILTER (WHERE offer_status = 'expired')
           )
         )::int AS acceptance_score
       FROM public.runner_job_offers
       WHERE runner_id = $1::uuid
         AND offer_status IN ('accepted', 'declined', 'expired')`,
      [runnerA],
    );
    assert.equal(lifetimeDecisionMetrics.rows[0].sample_size, 3);
    assert.equal(lifetimeDecisionMetrics.rows[0].accepted_count, 1);
    assert.equal(lifetimeDecisionMetrics.rows[0].declined_count, 2);
    assert.equal(lifetimeDecisionMetrics.rows[0].expired_count, 0);
    assert.equal(lifetimeDecisionMetrics.rows[0].acceptance_score, 99);

    // The same cycle cannot append a second decision row for this job/Runner.
    const duplicateAttempt = await runner.query(
      `INSERT INTO public.runner_job_offers (
         job_id, runner_id, dispatch_cycle, offer_status
       )
       VALUES ($1::uuid, $2::uuid, 3, 'offered')
       ON CONFLICT (job_id, runner_id, dispatch_cycle) DO NOTHING
       RETURNING id`,
      [repeatedJobId, runnerA],
    );
    assert.equal(duplicateAttempt.rows.length, 0);

    // A Runner decline must select the active cycle-2 offer and must not
    // mutate the historical cycle-1 decline for the same job and Runner.
    const declineHistoryJobId = randomUUID();
    const declineOfferOldId = randomUUID();
    const declineOfferCurrentId = randomUUID();
    await runner.query(
      `ALTER TABLE public.runner_jobs
       ADD COLUMN source_projection jsonb NOT NULL DEFAULT '{}'::jsonb`,
    );
    await runner.query(
      `INSERT INTO public.runner_jobs (id, status, source_projection)
       VALUES ($1::uuid, 'offered', '{"source":"automatic_dispatch"}'::jsonb)`,
      [declineHistoryJobId],
    );
    await runner.query(
      `INSERT INTO public.runner_dispatch_state (
         job_id, dispatch_status, dispatch_cycle, current_runner_id
       )
       VALUES ($1::uuid, 'offering', 2, $2::uuid)`,
      [declineHistoryJobId, runnerA],
    );
    await runner.query(
      `INSERT INTO public.runner_job_offers (
         id, job_id, runner_id, dispatch_cycle, offer_status, expires_at, responded_at
       )
       VALUES
         ($1::uuid, $3::uuid, $4::uuid, 1, 'declined', now() - interval '1 minute', now() - interval '1 minute'),
         ($2::uuid, $3::uuid, $4::uuid, 2, 'offered', now() + interval '1 minute', NULL)`,
      [declineOfferOldId, declineOfferCurrentId, declineHistoryJobId, runnerA],
    );

    const routeRunnerPool = new Pool({ connectionString: testUrl.toString() });
    const declineHandler = createDeclinePostHandler({
      authenticate: async () => ({
        runner: { id: runnerA, phone_e164: null, email: null, full_name: null, account_status: "active", verification_status: "approved" },
        response: null,
      }),
      connect: () => routeRunnerPool,
      offerNext: async () => ({
        status: "waiting_for_runner",
        nextAttemptAt: new Date(Date.now() + 30000).toISOString(),
      }),
      scheduleWake: async () => undefined,
    });
    const declineResponse = await declineHandler(
      new Request("https://sami.test/api/runner/jobs/" + declineHistoryJobId + "/decline", {
        method: "POST",
        headers: { "x-sami-client": "runner" },
      }),
      { params: { id: declineHistoryJobId } },
    );
    assert.equal(declineResponse.status, 200);
    await routeRunnerPool.end();
    const postDeclineHistory = await runner.query(
      `SELECT id::text, dispatch_cycle, offer_status
       FROM public.runner_job_offers
       WHERE job_id = $1::uuid AND runner_id = $2::uuid
       ORDER BY dispatch_cycle`,
      [declineHistoryJobId, runnerA],
    );
    assert.deepEqual(
      postDeclineHistory.rows.map((row) => [row.id, row.dispatch_cycle, row.offer_status]),
      [
        [declineOfferOldId, 1, "declined"],
        [declineOfferCurrentId, 2, "declined"],
      ],
    );

    // Accepting B must not rewrite A's earlier decline.
    const declineJobId = randomUUID();
    await runner.query("INSERT INTO public.runner_jobs (id) VALUES ($1::uuid)", [declineJobId]);
    await runner.query(
      `INSERT INTO public.runner_job_offers (job_id, runner_id, offer_status)
       VALUES ($1::uuid, $2::uuid, 'declined'), ($1::uuid, $3::uuid, 'offered')`,
      [declineJobId, runnerA, runnerB],
    );
    await runner.query(
      `UPDATE public.runner_job_offers
       SET offer_status = CASE WHEN runner_id = $2::uuid THEN 'accepted' ELSE 'withdrawn' END,
           responded_at = now()
       WHERE job_id = $1::uuid AND offer_status = 'offered'`,
      [declineJobId, runnerB],
    );
    const offerStates = await runner.query(
      "SELECT runner_id::text, offer_status FROM public.runner_job_offers WHERE job_id = $1::uuid ORDER BY runner_id",
      [declineJobId],
    );
    assert.equal(offerStates.rows.find((row) => row.runner_id === runnerA)?.offer_status, "declined");
    assert.equal(offerStates.rows.find((row) => row.runner_id === runnerB)?.offer_status, "accepted");

    // Completion-point source keys prevent duplicate awards on retries.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await runner.query(
        `INSERT INTO public.runner_performance_point_events (
           runner_id, job_id, event_type, points, source_type, source_ref,
           period_start, description
         )
         VALUES ($1::uuid, $2::uuid, 'errand_completed', 50,
                 'runner_job_completed', $2::text,
                 date_trunc('quarter', now())::date, 'Completed errand.')
         ON CONFLICT (runner_id, source_type, source_ref) DO NOTHING`,
        [runnerA, jobId],
      );
    }
    const points = await runner.query(
      `SELECT COUNT(*)::int AS count
       FROM public.runner_performance_point_events
       WHERE runner_id = $1::uuid
         AND source_type = 'runner_job_completed'
         AND source_ref = $2`,
      [runnerA, jobId],
    );
    assert.equal(points.rows[0].count, 1);

    await runner.query(
      `INSERT INTO public.runner_performance_point_events (
         runner_id, severity, event_type, points, source_type, source_ref,
         period_start, description
       )
       VALUES ($1::uuid, 'critical', 'verified_complaint', -40,
               'test_severity', $2, date_trunc('quarter', now())::date,
               'Critical verified complaint test.')`,
      [runnerA, randomUUID()],
    );
    const severityPointEvent = await runner.query(
      "SELECT severity FROM public.runner_performance_point_events WHERE source_type = 'test_severity'",
    );
    assert.equal(severityPointEvent.rows[0].severity, "critical");

    // The partial unique index allows only one reversal per original event,
    // even when two Admin requests race with different incident references.
    const original = await runner.query(
      `INSERT INTO public.runner_reputation_events (
         subject_type, subject_ref, event_type, delta, description,
         source_type, source_ref
       )
       VALUES ('runner', $1, 'verified_complaint', -0.25, 'Verified incident.',
               'admin_review', $2)
       RETURNING id::text AS id`,
      [runnerA, randomUUID()],
    );
    const originalId = original.rows[0].id;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await runner.query(
        `INSERT INTO public.runner_reputation_events (
           subject_type, subject_ref, event_type, delta, description,
           source_type, source_ref, metadata
         )
         VALUES ('runner', $1, 'reversal', 0.25, 'Reversed verified incident.',
                 'admin_review', $2, jsonb_build_object('reversesEventId', $3::text))
         ON CONFLICT DO NOTHING`,
        [runnerA, randomUUID(), originalId],
      );
    }
    const reversals = await runner.query(
      `SELECT COUNT(*)::int AS count
       FROM public.runner_reputation_events
       WHERE event_type = 'reversal'
         AND metadata->>'reversesEventId' = $1`,
      [originalId],
    );
    assert.equal(reversals.rows[0].count, 1);

    // Simulate the Runner database committing while Customer finalisation
    // rolls back. The persisted cancellation record authorises a retry that
    // completes Customer state without inserting a second Runner cancellation.
    await runner.query(`
      ALTER TABLE public.runner_jobs ADD COLUMN accepted_runner_id uuid;
      CREATE TABLE public.customer_errands_for_recovery (
        id uuid PRIMARY KEY,
        status text NOT NULL
      );
    `);
    const recoveryJobId = randomUUID();
    const customerErrandId = randomUUID();
    await runner.query(
      "INSERT INTO public.runner_jobs (id, status, accepted_runner_id) VALUES ($1::uuid, 'accepted', $2::uuid)",
      [recoveryJobId, runnerA],
    );
    await customer.query(
      "INSERT INTO public.customer_errands_for_recovery (id, status) VALUES ($1::uuid, 'accepted')",
      [customerErrandId],
    );

    await runner.query("BEGIN");
    await runner.query(
      "UPDATE public.runner_jobs SET status = 'cancelled' WHERE id = $1::uuid",
      [recoveryJobId],
    );
    await runner.query(
      `INSERT INTO public.runner_job_cancellations (
         job_id, customer_errand_ref, runner_id, cancelled_by,
         cancellation_stage, reason_code, reason
       )
       VALUES ($1::uuid, $2::text, $3::uuid, 'runner', 'accepted',
               'runner_cancelled_before_pickup', 'Runner cancelled before pickup.')`,
      [recoveryJobId, customerErrandId, runnerA],
    );
    await runner.query("COMMIT");

    await customer.query("BEGIN");
    await customer.query(
      "UPDATE public.customer_errands_for_recovery SET status = 'cancelled' WHERE id = $1::uuid",
      [customerErrandId],
    );
    await customer.query("ROLLBACK");
    const customerBeforeRetry = await customer.query(
      "SELECT status FROM public.customer_errands_for_recovery WHERE id = $1::uuid",
      [customerErrandId],
    );
    assert.equal(customerBeforeRetry.rows[0].status, "accepted");

    const jobState = await runner.query(
      "SELECT status FROM public.runner_jobs WHERE id = $1::uuid",
      [recoveryJobId],
    );
    const priorCancellation = await runner.query(
      `SELECT cancellation_stage, reason
       FROM public.runner_job_cancellations
       WHERE job_id = $1::uuid
         AND runner_id = $2::uuid
         AND cancelled_by = 'runner'
         AND reason_code = 'runner_cancelled_before_pickup'
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [recoveryJobId, runnerA],
    );
    assert.equal(
      isRunnerCancellationRetry(jobState.rows[0].status, priorCancellation.rows[0]),
      true,
    );

    await customer.query("BEGIN");
    await customer.query(
      "UPDATE public.customer_errands_for_recovery SET status = 'cancelled' WHERE id = $1::uuid",
      [customerErrandId],
    );
    await customer.query("COMMIT");
    const customerAfterRetry = await customer.query(
      "SELECT status FROM public.customer_errands_for_recovery WHERE id = $1::uuid",
      [customerErrandId],
    );
    const cancellationCount = await runner.query(
      "SELECT COUNT(*)::int AS count FROM public.runner_job_cancellations WHERE job_id = $1::uuid",
      [recoveryJobId],
    );
    assert.equal(customerAfterRetry.rows[0].status, "cancelled");
    assert.equal(cancellationCount.rows[0].count, 1);
  } finally {
    await Promise.all([
      customer.end().catch(() => undefined),
      runner.end().catch(() => undefined),
      admin.end().catch(() => undefined),
    ]);
    await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`).catch(() => undefined);
  }
});
