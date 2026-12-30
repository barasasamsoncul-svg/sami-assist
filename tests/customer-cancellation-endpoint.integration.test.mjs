import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { Client } from "pg";

import {
  closeCustomerCancellationMocks,
  configureCustomerCancellationMocks,
} from "./support/customer-cancellation-route-mocks/state.mjs";

const routeAliases = new Map([
  ["next/server", new URL("./support/customer-cancellation-route-mocks/next-server.mjs", import.meta.url).href],
  ["@/lib/auth", new URL("./support/customer-cancellation-route-mocks/auth.mjs", import.meta.url).href],
  ["@/lib/db", new URL("./support/customer-cancellation-route-mocks/customer-db.mjs", import.meta.url).href],
  ["@/apps/runner/server/db", new URL("./support/customer-cancellation-route-mocks/runner-db.mjs", import.meta.url).href],
  ["@/lib/payments/mpesa/refund-queue", new URL("./support/customer-cancellation-route-mocks/refund-queue.mjs", import.meta.url).href],
  ["@/lib/payments/mpesa/refund-summary", new URL("./support/customer-cancellation-route-mocks/refund-summary.mjs", import.meta.url).href],
  ["@/lib/notifications/voice-call-state-queue", new URL("./support/customer-cancellation-route-mocks/voice-queue.mjs", import.meta.url).href],
  ["@/apps/runner/server/customer-reputation.mjs", new URL("../apps/runner/server/customer-reputation.mjs", import.meta.url).href],
]);

registerHooks({
  resolve(specifier, context, nextResolve) {
    const mapped = routeAliases.get(specifier);
    if (mapped) return { url: mapped, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const databaseUrl = process.env.TEST_RUNNER_DATABASE_URL;

test("Customer cancellation POST enforces eligibility and recovers after Runner-only commit", {
  skip: !databaseUrl,
}, async () => {
  const databaseName = "sami_customer_cancel_route_" + randomUUID().replaceAll("-", "");
  const adminUrl = new URL(databaseUrl);
  adminUrl.pathname = "/postgres";
  const testUrl = new URL(databaseUrl);
  testUrl.pathname = "/" + databaseName;

  const admin = new Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  await admin.query('CREATE DATABASE "' + databaseName + '"');

  const setup = new Client({ connectionString: testUrl.toString() });
  const customerId = randomUUID();
  const offeredErrandId = randomUUID();
  const offeredJobId = randomUUID();
  const acceptedErrandId = randomUUID();
  const acceptedJobId = randomUUID();
  const acceptedRunnerId = randomUUID();

  const originalCronSecret = process.env.CRON_SECRET;
  delete process.env.CRON_SECRET;

  try {
    await setup.connect();
    await setup.query(`
      CREATE TABLE public.schema_migrations (
        version text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.runner_reputation_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        subject_type text NOT NULL,
        subject_ref text NOT NULL,
        event_type text NOT NULL,
        severity text,
        delta numeric(5,2) NOT NULL,
        description text NOT NULL,
        source_type text NOT NULL,
        source_ref text NOT NULL,
        created_by text,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (subject_type, source_type, source_ref)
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
        adjustment numeric(4,2) NOT NULL
      );
      INSERT INTO public.runner_customer_reputation_policy (policy_key, adjustment)
      VALUES
        ('rating_1', -0.02), ('rating_2', -0.01), ('rating_3', 0.00),
        ('rating_4', 0.01), ('rating_5', 0.02),
        ('customer_cancellation', -0.01);

      CREATE TABLE public.runner_jobs (
        id uuid PRIMARY KEY,
        customer_errand_ref text NOT NULL,
        status text NOT NULL,
        errand_stage text,
        accepted_runner_id uuid,
        cancelled_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.runner_job_cancellations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        job_id uuid NOT NULL,
        customer_errand_ref text NOT NULL,
        runner_id uuid,
        cancelled_by text NOT NULL,
        cancellation_stage text NOT NULL,
        reason_code text NOT NULL,
        reason text,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.runner_dispatch_state (
        job_id uuid PRIMARY KEY,
        dispatch_status text NOT NULL,
        current_runner_id uuid,
        next_attempt_at timestamptz,
        exhausted_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.runner_job_offers (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        job_id uuid NOT NULL,
        offer_status text NOT NULL,
        responded_at timestamptz
      );
      CREATE TABLE public.runner_job_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        job_id uuid NOT NULL,
        event_type text NOT NULL,
        from_status text,
        to_status text,
        note text
      );
      CREATE TABLE public.runner_job_voice_calls (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        job_id uuid NOT NULL,
        status text NOT NULL,
        ended_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.runner_job_voice_call_state_outbox (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        call_id uuid NOT NULL,
        status text NOT NULL,
        UNIQUE (call_id, status)
      );
      CREATE TABLE public.runner_accounts (
        id uuid PRIMARY KEY,
        account_status text NOT NULL,
        verification_status text NOT NULL
      );
      CREATE TABLE public.runner_live_locations (
        runner_id uuid NOT NULL,
        job_id uuid NOT NULL,
        latitude numeric,
        longitude numeric,
        accuracy_meters numeric,
        heading_degrees numeric,
        speed_meters_per_second numeric,
        captured_at timestamptz NOT NULL
      );
      CREATE TABLE public.runner_presence_locations (
        runner_id uuid PRIMARY KEY,
        latitude numeric,
        longitude numeric,
        accuracy_meters numeric,
        heading_degrees numeric,
        speed_meters_per_second numeric,
        captured_at timestamptz
      );
      CREATE TABLE public.runner_availability (
        runner_id uuid PRIMARY KEY,
        is_online boolean NOT NULL DEFAULT false,
        last_heartbeat_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE public.errands (
        id uuid PRIMARY KEY,
        customer_id uuid NOT NULL,
        public_code text NOT NULL,
        status text NOT NULL,
        service_payment_method text NOT NULL,
        payment_status text NOT NULL,
        cancellation_reason text,
        version integer NOT NULL DEFAULT 1,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.errand_events (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        errand_id uuid NOT NULL,
        actor_id uuid,
        event_type text NOT NULL,
        from_status text,
        to_status text,
        note text,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.customer_errand_verification_codes (
        errand_id uuid PRIMARY KEY,
        pickup_verified_at timestamptz,
        pickup_verified_runner_ref uuid
      );
      CREATE TABLE public.customer_runner_dispatch_outbox (
        errand_id uuid PRIMARY KEY,
        status text NOT NULL DEFAULT 'pending',
        available_at timestamptz,
        locked_until timestamptz,
        last_error text,
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE SEQUENCE public.customer_cancel_commit_failure_seq START WITH 1;
      CREATE FUNCTION public.fail_customer_cancel_commit_once()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $$
      BEGIN
        IF OLD.public_code = 'TEST-RETRY'
           AND NEW.status = 'cancelled'
           AND nextval('public.customer_cancel_commit_failure_seq') = 1 THEN
          RAISE EXCEPTION 'simulated Customer database commit failure';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE CONSTRAINT TRIGGER fail_customer_cancel_commit_once
      AFTER UPDATE ON public.errands
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW
      EXECUTE FUNCTION public.fail_customer_cancel_commit_once();
    `);

    await setup.query(
      `INSERT INTO public.errands
        (id, customer_id, public_code, status, service_payment_method, payment_status)
       VALUES ($1, $2, 'TEST-OFFERED', 'assigned', 'cash', 'unpaid')`,
      [offeredErrandId, customerId],
    );
    await setup.query(
      `INSERT INTO public.runner_jobs (id, customer_errand_ref, status, errand_stage)
       VALUES ($1, $2, 'offered', 'accepted')`,
      [offeredJobId, offeredErrandId],
    );
    await setup.query(
      `INSERT INTO public.runner_dispatch_state (job_id, dispatch_status)
       VALUES ($1, 'offered')`,
      [offeredJobId],
    );

    await setup.query(
      `INSERT INTO public.errands
        (id, customer_id, public_code, status, service_payment_method, payment_status)
       VALUES ($1, $2, 'TEST-RETRY', 'accepted', 'cash', 'unpaid')`,
      [acceptedErrandId, customerId],
    );
    await setup.query(
      `INSERT INTO public.runner_jobs
        (id, customer_errand_ref, status, errand_stage, accepted_runner_id)
       VALUES ($1, $2, 'accepted', 'accepted', $3)`,
      [acceptedJobId, acceptedErrandId, acceptedRunnerId],
    );
    await setup.query(
      `INSERT INTO public.runner_dispatch_state (job_id, dispatch_status, current_runner_id)
       VALUES ($1, 'assigned', $2)`,
      [acceptedJobId, acceptedRunnerId],
    );
    await setup.query(
      `INSERT INTO public.runner_accounts (id, account_status, verification_status)
       VALUES ($1, 'active', 'approved')`,
      [acceptedRunnerId],
    );
    await setup.query(
      `INSERT INTO public.runner_availability (runner_id, is_online)
       VALUES ($1, false)`,
      [acceptedRunnerId],
    );
    await setup.query(
      `INSERT INTO public.customer_errand_verification_codes
        (errand_id, pickup_verified_at, pickup_verified_runner_ref)
       VALUES ($1, NULL, NULL)`,
      [acceptedErrandId],
    );

    configureCustomerCancellationMocks({
      connectionString: testUrl.toString(),
      currentUser: { id: customerId, role: "customer" },
    });

    const { POST } = await import("../app/api/customer/errands/[id]/cancel/route.ts");
    const callCancel = async (errandId) => {
      const request = new Request(
        "https://sami.test/api/customer/errands/" + errandId + "/cancel",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: "Customer requested cancellation in integration test." }),
        },
      );
      const response = await POST(request, { params: { id: errandId } });
      return { status: response.status, body: await response.json() };
    };

    // A pre-acceptance cancellation completes through the actual HTTP handler
    // but creates no Customer reputation event or balance deduction.
    const offeredResponse = await callCancel(offeredErrandId);
    assert.equal(offeredResponse.status, 200);
    assert.equal(offeredResponse.body.status, "cancelled");
    const offeredEvidence = await setup.query(
      `SELECT metadata->>'customerReputationPenaltyEligible' AS penalty_eligible
       FROM public.errand_events
       WHERE errand_id = $1 AND event_type = 'customer_cancelled'`,
      [offeredErrandId],
    );
    assert.equal(offeredEvidence.rows[0].penalty_eligible, "false");
    const offeredReputation = await setup.query(
      `SELECT COUNT(*)::int AS count
       FROM public.runner_reputation_events
       WHERE subject_type = 'customer' AND subject_ref = $1`,
      [customerId],
    );
    assert.equal(offeredReputation.rows[0].count, 0);

    // Simulate a failure at Customer COMMIT after the Runner transaction
    // has committed. The deferred trigger fires only after Runner COMMIT,
    // leaving the Customer errand retryable with a persisted cancellation
    // record and reputation event.
    const firstAcceptedResponse = await callCancel(acceptedErrandId);
    assert.equal(firstAcceptedResponse.status, 503);
    const runnerAfterPartialCommit = await setup.query(
      `SELECT status FROM public.runner_jobs WHERE id = $1`,
      [acceptedJobId],
    );
    assert.equal(runnerAfterPartialCommit.rows[0].status, "cancelled");
    const customerAfterPartialCommit = await setup.query(
      `SELECT status FROM public.errands WHERE id = $1`,
      [acceptedErrandId],
    );
    assert.equal(customerAfterPartialCommit.rows[0].status, "accepted");
    const persistedCancellation = await setup.query(
      `SELECT cancellation_stage, runner_id::text AS runner_id
       FROM public.runner_job_cancellations
       WHERE job_id = $1 AND cancelled_by = 'customer'
         AND reason_code = 'customer_cancelled_before_pickup'`,
      [acceptedJobId],
    );
    assert.equal(persistedCancellation.rows[0].cancellation_stage, "accepted");
    assert.equal(persistedCancellation.rows[0].runner_id, acceptedRunnerId);
    const persistedReputation = await setup.query(
      `SELECT delta::text AS delta, metadata->>'cancellationStage' AS cancellation_stage
       FROM public.runner_reputation_events
       WHERE subject_type = 'customer' AND subject_ref = $1
         AND event_type = 'customer_cancellation'`,
      [customerId],
    );
    assert.equal(persistedReputation.rows.length, 1);
    assert.equal(persistedReputation.rows[0].delta, "-0.01");
    assert.equal(persistedReputation.rows[0].cancellation_stage, "accepted");
    const scoreAfterPartialCommit = await setup.query(
      `SELECT current_score::text AS score
       FROM public.runner_customer_reputation_balances WHERE customer_ref = $1`,
      [customerId],
    );
    assert.equal(scoreAfterPartialCommit.rows[0].score, "4.99");

    // Retry through the same production POST handler. The persisted
    // cancellation stage restores eligibility, but event idempotency prevents
    // a second reputation deduction.
    const retryResponse = await callCancel(acceptedErrandId);
    assert.equal(retryResponse.status, 200);
    assert.equal(retryResponse.body.status, "cancelled");
    const finalScore = await setup.query(
      `SELECT current_score::text AS score
       FROM public.runner_customer_reputation_balances WHERE customer_ref = $1`,
      [customerId],
    );
    assert.equal(finalScore.rows[0].score, "4.99");
    const finalEvents = await setup.query(
      `SELECT COUNT(*)::int AS count
       FROM public.runner_reputation_events
       WHERE subject_type = 'customer' AND subject_ref = $1
         AND event_type = 'customer_cancellation'`,
      [customerId],
    );
    assert.equal(finalEvents.rows[0].count, 1);
    const finalErrand = await setup.query(
      `SELECT status FROM public.errands WHERE id = $1`,
      [acceptedErrandId],
    );
    assert.equal(finalErrand.rows[0].status, "cancelled");
    const finalCustomerEvents = await setup.query(
      `SELECT COUNT(*)::int AS count
       FROM public.errand_events
       WHERE errand_id = $1 AND event_type = 'customer_cancelled'`,
      [acceptedErrandId],
    );
    assert.equal(finalCustomerEvents.rows[0].count, 1);
  } finally {
    await closeCustomerCancellationMocks().catch(() => undefined);
    await setup.end().catch(() => undefined);
    await admin.query('DROP DATABASE IF EXISTS "' + databaseName + '"').catch(() => undefined);
    await admin.end().catch(() => undefined);
    if (originalCronSecret !== undefined) process.env.CRON_SECRET = originalCronSecret;
  }
});
