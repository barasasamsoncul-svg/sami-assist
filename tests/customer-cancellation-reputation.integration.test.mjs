import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Client } from "pg";

import {
  classifyCustomerCancellationStage,
  recordCustomerCancellationReputationEvent,
} from "../apps/runner/server/customer-reputation.mjs";
import { customerCancellationMetrics } from "../apps/runner/server/reputation-performance-metrics.mjs";
import { sortRunnerMigrationFiles } from "../scripts/runner-migration-order.mjs";

const databaseUrl = process.env.TEST_RUNNER_DATABASE_URL;
const historyMigration = "2026-12-30-runner-customer-reputation-history-reconciliation.sql";

test("Customer cancellation penalty requires an accepted Runner in the pre-pickup window", () => {
  const offered = classifyCustomerCancellationStage({
    status: "offered", errand_stage: null, accepted_runner_id: null,
  });
  assert.deepEqual(offered, { allowed: true, stage: "offered", runnerId: null });

  const accepted = classifyCustomerCancellationStage({
    status: "accepted", errand_stage: "accepted", accepted_runner_id: "runner-1",
  });
  assert.deepEqual(accepted, { allowed: true, stage: "accepted", runnerId: "runner-1" });

  const inProgress = classifyCustomerCancellationStage({
    status: "in_progress", errand_stage: "pickup_arrived", accepted_runner_id: "runner-1",
  });
  assert.deepEqual(inProgress, { allowed: true, stage: "in_progress", runnerId: "runner-1" });

  const afterPickupWindow = classifyCustomerCancellationStage({
    status: "in_progress", errand_stage: "delivery_en_route", accepted_runner_id: "runner-1",
  });
  assert.equal(afterPickupWindow.allowed, false);

  const missingRunner = classifyCustomerCancellationStage({
    status: "accepted", errand_stage: "accepted", accepted_runner_id: null,
  });
  assert.equal(missingRunner.allowed, false);
  assert.equal(classifyCustomerCancellationStage({
    status: "cancelled", errand_stage: "accepted", accepted_runner_id: "runner-1",
  }), null);
});

test("Customer cancellation metrics count pre-acceptance cancellations without requiring a penalty event", () => {
  const metrics = customerCancellationMetrics([
    { status: "cancelled", cancelledBy: "customer", cancellationStage: "offered" },
    { status: "cancelled", cancelledBy: "customer", cancellationStage: "accepted" },
    { status: "cancelled", cancelledBy: "runner" },
    { status: "completed" },
    { status: "in_progress" },
  ]);
  assert.deepEqual(metrics, { sampleSize: 3, cancellationCount: 2, rate: 66.67 });
});

test("Customer history migration corrects balances and keeps reversals aligned", {
  skip: !databaseUrl,
}, async () => {
  const databaseName = `sami_customer_cancel_${randomUUID().replaceAll("-", "")}`;
  const adminUrl = new URL(databaseUrl);
  adminUrl.pathname = "/postgres";
  const testUrl = new URL(databaseUrl);
  testUrl.pathname = `/${databaseName}`;

  const admin = new Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  const runner = new Client({ connectionString: testUrl.toString() });

  try {
    await runner.connect();
    await runner.query(`
      CREATE TABLE public.schema_migrations (
        version text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.runner_customer_reputation_balances (
        customer_ref text PRIMARY KEY,
        current_score numeric(3,2) NOT NULL DEFAULT 5.00
          CHECK (current_score BETWEEN 0.00 AND 5.00),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.runner_customer_reputation_policy (
        policy_key text PRIMARY KEY,
        adjustment numeric(4,2) NOT NULL CHECK (adjustment BETWEEN -5.00 AND 5.00),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.runner_reputation_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        subject_type text NOT NULL CHECK (subject_type IN ('customer', 'runner')),
        subject_ref text NOT NULL,
        event_type text NOT NULL CHECK (event_type IN (
          'customer_cancellation', 'runner_customer_rating',
          'verified_complaint', 'verified_general_issue', 'verified_behaviour',
          'admin_adjustment', 'reversal', 'good_behaviour'
        )),
        severity text,
        delta numeric(5,2) NOT NULL CHECK (delta BETWEEN -5.00 AND 5.00),
        description text NOT NULL,
        source_type text NOT NULL,
        source_ref text NOT NULL,
        created_by text,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (subject_type, source_type, source_ref)
      );
      INSERT INTO public.runner_customer_reputation_policy (policy_key, adjustment)
      VALUES
        ('rating_1', -0.20), ('rating_2', -0.10), ('rating_3', 0.00),
        ('rating_4', 0.10), ('rating_5', 0.20),
        ('customer_cancellation', -0.10);
    `);

    const policyMigration = await readFile(
      new URL("../apps/runner/database/migrations/2026-12-30-runner-customer-rating-precision-and-cancellation-policy.sql", import.meta.url),
      "utf8",
    );
    await runner.query(policyMigration);

    const customerRef = randomUUID();
    const offeredCancellation = randomUUID();
    const acceptedCancellation = randomUUID();
    const oneStarErrand = randomUUID();
    const fiveStarErrand = randomUUID();

    await runner.query(
      `INSERT INTO public.runner_customer_reputation_balances (customer_ref, current_score)
       VALUES ($1, 4.60)`,
      [customerRef],
    );
    const oneStar = await runner.query(
      `INSERT INTO public.runner_reputation_events (
         subject_type, subject_ref, event_type, delta, description,
         source_type, source_ref, metadata, created_at
       ) VALUES (
         'customer', $1, 'runner_customer_rating', -0.20,
         'Legacy one-star rating.', 'runner_customer_rating', $2,
         '{"requestedDelta":-0.20,"ratingScore":1}'::jsonb,
         '2026-12-01T10:02:00Z'
       ) RETURNING id::text AS id`,
      [customerRef, oneStarErrand],
    );
    await runner.query(
      `INSERT INTO public.runner_reputation_events (
         subject_type, subject_ref, event_type, delta, description,
         source_type, source_ref, metadata, created_at
       ) VALUES
         ('customer', $1, 'customer_cancellation', -0.10,
          'Legacy offered cancellation.', 'customer_errand_cancellation', $2,
          '{"requestedDelta":-0.10,"cancellationStage":"offered"}'::jsonb,
          '2026-12-01T10:00:00Z'),
         ('customer', $1, 'customer_cancellation', -0.10,
          'Legacy accepted cancellation.', 'customer_errand_cancellation', $3,
          '{"requestedDelta":-0.10,"cancellationStage":"accepted"}'::jsonb,
          '2026-12-01T10:01:00Z'),
         ('customer', $1, 'runner_customer_rating', 0.20,
          'Legacy five-star rating.', 'runner_customer_rating', $4,
          '{"requestedDelta":0.20,"ratingScore":5}'::jsonb,
          '2026-12-01T10:03:00Z')`,
      [customerRef, offeredCancellation, acceptedCancellation, fiveStarErrand],
    );
    const fiveStarOriginal = await runner.query(
      `SELECT id::text AS id FROM public.runner_reputation_events
       WHERE subject_type='customer' AND subject_ref=$1
         AND source_type='runner_customer_rating' AND source_ref=$2`,
      [customerRef, fiveStarErrand],
    );
    await runner.query(
      `INSERT INTO public.runner_reputation_events (
         subject_type, subject_ref, event_type, delta, description,
         source_type, source_ref, metadata, created_at
       ) VALUES (
         'customer', $1, 'reversal', -0.20,
         'Legacy reversal of the five-star event.', 'support_ticket', $2,
         jsonb_build_object('reversesEventId', $3::text),
         '2026-12-01T10:04:00Z'
       )`,
      [customerRef, randomUUID(), fiveStarOriginal.rows[0].id],
    );

    // A historic one-star event was clamped at 0.01 under the old -0.20
    // request. Reconciliation must apply -0.01 at the boundary and reverse
    // that actual amount, not the original requested amount.
    const clampedCustomer = randomUUID();
    const clampedRatingErrand = randomUUID();
    const clampedReversalTicket = randomUUID();
    await runner.query(
      `INSERT INTO public.runner_customer_reputation_balances (customer_ref, current_score)
       VALUES ($1, 0.01)`,
      [clampedCustomer],
    );
    await runner.query(
      `INSERT INTO public.runner_reputation_events (
         subject_type, subject_ref, event_type, delta, description,
         source_type, source_ref, metadata, created_at
       ) VALUES (
         'customer', $1, 'admin_adjustment', -4.99,
         'Historic balance before clamped rating.', 'admin_review', $2,
         '{}'::jsonb, '2026-12-01T11:00:00Z'
       )`,
      [clampedCustomer, randomUUID()],
    );
    const clampedOriginal = await runner.query(
      `INSERT INTO public.runner_reputation_events (
         subject_type, subject_ref, event_type, delta, description,
         source_type, source_ref, metadata, created_at
       ) VALUES (
         'customer', $1, 'runner_customer_rating', -0.01,
         'Historic one-star rating clamped at zero.', 'runner_customer_rating', $2,
         '{"requestedDelta":-0.20,"ratingScore":1}'::jsonb,
         '2026-12-01T11:01:00Z'
       ) RETURNING id::text AS id`,
      [clampedCustomer, clampedRatingErrand],
    );
    await runner.query(
      `INSERT INTO public.runner_reputation_events (
         subject_type, subject_ref, event_type, delta, description,
         source_type, source_ref, metadata, created_at
       ) VALUES (
         'customer', $1, 'reversal', 0.01,
         'Historic reversal of the clamped one-star event.', 'support_ticket', $2,
         jsonb_build_object('requestedDelta', 0.01, 'reversesEventId', $3::text),
         '2026-12-01T11:02:00Z'
       )`,
      [clampedCustomer, clampedReversalTicket, clampedOriginal.rows[0].id],
    );

    // A custom Admin historical adjustment must not be reinterpreted as a shipped default.
    const customCustomer = randomUUID();
    await runner.query(
      `INSERT INTO public.runner_customer_reputation_balances (customer_ref, current_score)
       VALUES ($1, 4.65)`,
      [customCustomer],
    );
    await runner.query(
      `INSERT INTO public.runner_reputation_events (
         subject_type, subject_ref, event_type, delta, description,
         source_type, source_ref, metadata
       ) VALUES (
         'customer', $1, 'runner_customer_rating', -0.35,
         'Historical custom policy event.', 'runner_customer_rating', $2,
         '{"requestedDelta":-0.35,"ratingScore":1}'::jsonb
       )`,
      [customCustomer, randomUUID()],
    );

    const order = sortRunnerMigrationFiles([
      "2026-12-30-runner-customer-rating-precision-and-cancellation-policy.sql",
      historyMigration,
    ]);
    assert.deepEqual(order, [
      "2026-12-30-runner-customer-rating-precision-and-cancellation-policy.sql",
      historyMigration,
    ]);

    const historySql = await readFile(
      new URL(`../apps/runner/database/migrations/${historyMigration}`, import.meta.url),
      "utf8",
    );
    await runner.query(historySql);

    const corrected = await runner.query(
      `SELECT current_score::text AS score
       FROM public.runner_customer_reputation_balances WHERE customer_ref=$1`,
      [customerRef],
    );
    assert.equal(corrected.rows[0].score, "4.97");

    const correction = await runner.query(
      `SELECT delta::text AS delta, metadata
       FROM public.runner_reputation_events
       WHERE subject_type='customer' AND subject_ref=$1
         AND source_type='customer_reputation_policy_migration'`,
      [customerRef],
    );
    assert.equal(correction.rows.length, 1);
    assert.equal(correction.rows[0].delta, "0.37");
    assert.equal(Number(correction.rows[0].metadata.excludedPreAcceptanceCancellationEvents), 1);
    assert.equal(Number(correction.rows[0].metadata.rescaledDefaultPolicyEvents), 3);

    const customBalance = await runner.query(
      `SELECT current_score::text AS score
       FROM public.runner_customer_reputation_balances WHERE customer_ref=$1`,
      [customCustomer],
    );
    assert.equal(customBalance.rows[0].score, "4.65");

    const clampedBalance = await runner.query(
      `SELECT current_score::text AS score
       FROM public.runner_customer_reputation_balances WHERE customer_ref=$1`,
      [clampedCustomer],
    );
    assert.equal(clampedBalance.rows[0].score, "0.01");

    const reconciledOriginal = await runner.query(
      `SELECT original_delta::text AS original_delta,
              reconciled_delta::text AS reconciled_delta
       FROM public.runner_customer_reputation_event_adjustments
       WHERE original_event_id=$1::uuid`,
      [clampedOriginal.rows[0].id],
    );
    assert.equal(reconciledOriginal.rows[0].original_delta, "-0.01");
    assert.equal(reconciledOriginal.rows[0].reconciled_delta, "-0.01");

    // The mapping is the amount the Admin reversal API must use.
    const customAdjustment = await runner.query(
      `SELECT reconciled_delta::text AS reconciled_delta
       FROM public.runner_customer_reputation_event_adjustments
       WHERE customer_ref=$1 AND original_delta=-0.35`,
      [customCustomer],
    );
    assert.equal(customAdjustment.rows[0].reconciled_delta, "-0.35");

    // Rerun is idempotent: no second balancing event is appended.
    await runner.query(historySql);
    const correctionCount = await runner.query(
      `SELECT COUNT(*)::int AS count
       FROM public.runner_reputation_events
       WHERE subject_type='customer' AND subject_ref=$1
         AND source_type='customer_reputation_policy_migration'`,
      [customerRef],
    );
    assert.equal(correctionCount.rows[0].count, 1);

    // Exercise the production helper used in the live POST route with PostgreSQL.
    const penaltyCustomer = randomUUID();
    const acceptedRunner = randomUUID();
    const offeredErrandId = randomUUID();
    const acceptedErrandId = randomUUID();
    const offered = classifyCustomerCancellationStage({
      status: "offered", errand_stage: null, accepted_runner_id: null,
    });
    await runner.query("BEGIN");
    const noPenalty = await recordCustomerCancellationReputationEvent(runner, {
      customerRef: penaltyCustomer,
      errandId: offeredErrandId,
      publicCode: "TEST-OFFERED",
      cancellationStage: offered.stage,
      acceptedRunnerId: offered.runnerId,
      reason: "Cancelled before Runner acceptance.",
      createdBy: penaltyCustomer,
    });
    await runner.query("COMMIT");
    assert.equal(noPenalty.penaltyEligible, false);
    assert.equal(noPenalty.applied, false);

    const accepted = classifyCustomerCancellationStage({
      status: "accepted", errand_stage: "accepted", accepted_runner_id: acceptedRunner,
    });
    await runner.query("BEGIN");
    const penalized = await recordCustomerCancellationReputationEvent(runner, {
      customerRef: penaltyCustomer,
      errandId: acceptedErrandId,
      publicCode: "TEST-ACCEPTED",
      cancellationStage: accepted.stage,
      acceptedRunnerId: accepted.runnerId,
      reason: "Cancelled after Runner acceptance.",
      createdBy: penaltyCustomer,
    });
    await runner.query("COMMIT");
    assert.equal(penalized.penaltyEligible, true);
    assert.equal(Number(penalized.event.delta), -0.01);
    assert.equal(penalized.currentScore, 4.99);

    await runner.query("BEGIN");
    const retry = await recordCustomerCancellationReputationEvent(runner, {
      customerRef: penaltyCustomer,
      errandId: acceptedErrandId,
      publicCode: "TEST-ACCEPTED",
      cancellationStage: accepted.stage,
      acceptedRunnerId: accepted.runnerId,
      reason: "Retry.",
      createdBy: penaltyCustomer,
    });
    await runner.query("COMMIT");
    assert.equal(retry.alreadyRecorded, true);
    assert.equal(retry.currentScore, 4.99);
  } finally {
    await runner.end().catch(() => undefined);
    await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`).catch(() => undefined);
    await admin.end().catch(() => undefined);
  }
});
