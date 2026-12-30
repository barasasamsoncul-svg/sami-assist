import { applyRatingDelta } from "./reputation-performance-metrics.mjs";

export const CUSTOMER_RATING_DELTAS = Object.freeze({
  1: -0.02,
  2: -0.01,
  3: 0.00,
  4: 0.01,
  5: 0.02,
});

export const DEFAULT_CUSTOMER_REPUTATION_POLICY = Object.freeze({
  ratingDeltas: CUSTOMER_RATING_DELTAS,
  cancellationDelta: -0.01,
});

function hasCentPrecision(value) {
  return Math.abs(value * 100 - Math.round(value * 100)) < 1e-8;
}

function validateCustomerReputationDelta(value, label = "Customer reputation adjustment") {
  if (!Number.isFinite(value)) {
    throw new TypeError(`${label} must be a finite number.`);
  }
  if (value < -5 || value > 5 || !hasCentPrecision(value)) {
    throw new RangeError(`${label} must be between -5.00 and 5.00 with at most two decimal places.`);
  }
  return Number(value.toFixed(2));
}

export function isCustomerCancellationPenaltyEligible(cancellationStage, acceptedRunnerId) {
  return Boolean(acceptedRunnerId) &&
    (cancellationStage === "accepted" || cancellationStage === "in_progress");
}

/**
 * Classify the Runner state used by the Customer cancellation endpoint.
 * The offered state is explicitly non-punishable. A penalty requires both
 * an accepted Runner identity and a pre-pickup accepted/in-progress stage.
 *
 * @param {{ status: string, errand_stage: string | null, accepted_runner_id: string | null } | null} runnerJob
 * @returns {{ allowed: boolean, stage: "offered" | "accepted" | "in_progress", runnerId: string | null } | null}
 */
export function classifyCustomerCancellationStage(runnerJob) {
  if (!runnerJob || runnerJob.status === "cancelled") return null;

  if (runnerJob.status === "offered" && !runnerJob.accepted_runner_id) {
    return { allowed: true, stage: "offered", runnerId: null };
  }

  if (
    runnerJob.status === "accepted" &&
    runnerJob.errand_stage === "accepted" &&
    runnerJob.accepted_runner_id
  ) {
    return {
      allowed: true,
      stage: "accepted",
      runnerId: runnerJob.accepted_runner_id,
    };
  }

  if (
    runnerJob.status === "in_progress" &&
    ["pickup_en_route", "pickup_arrived"].includes(runnerJob.errand_stage ?? "") &&
    runnerJob.accepted_runner_id
  ) {
    return {
      allowed: true,
      stage: "in_progress",
      runnerId: runnerJob.accepted_runner_id,
    };
  }

  return { allowed: false, stage: "offered", runnerId: null };
}

/**
 * Record a Customer cancellation penalty in the caller's Runner transaction.
 * This keeps eligibility and the ledger write together so the production
 * rule can be integration-tested without mocking the database layer.
 */
export async function recordCustomerCancellationReputationEvent(client, input) {
  const acceptedRunnerId = input.acceptedRunnerId
    ? String(input.acceptedRunnerId)
    : null;
  const penaltyEligible = isCustomerCancellationPenaltyEligible(
    input.cancellationStage,
    acceptedRunnerId,
  );

  if (!penaltyEligible) {
    return {
      penaltyEligible: false,
      applied: false,
      alreadyRecorded: false,
      currentScore: null,
      event: null,
    };
  }

  const policy = await getCustomerReputationPolicy(client);
  const result = await applyCustomerReputationEvent(client, {
    customerRef: input.customerRef,
    eventType: "customer_cancellation",
    requestedDelta: policy.cancellationDelta,
    description: `Customer cancelled errand ${input.publicCode} after Runner acceptance.`,
    sourceType: "customer_errand_cancellation",
    sourceRef: input.errandId,
    createdBy: input.createdBy,
    metadata: {
      errandId: input.errandId,
      runnerJobId: input.runnerJobId ?? null,
      cancellationStage: input.cancellationStage,
      acceptedRunnerId,
      reason: input.reason,
    },
  });

  return {
    penaltyEligible: true,
    ...result,
    applied: !result.alreadyRecorded,
  };
}

const CUSTOMER_REPUTATION_PRECISION_MIGRATION =
  "2026-12-30-runner-customer-rating-precision-and-cancellation-policy";

const LEGACY_CUSTOMER_REPUTATION_DEFAULTS = Object.freeze({
  rating_1: -0.20,
  rating_2: -0.10,
  rating_3: 0.00,
  rating_4: 0.10,
  rating_5: 0.20,
  customer_cancellation: -0.10,
});

const CURRENT_CUSTOMER_REPUTATION_DEFAULTS = Object.freeze({
  rating_1: -0.02,
  rating_2: -0.01,
  rating_3: 0.00,
  rating_4: 0.01,
  rating_5: 0.02,
  customer_cancellation: -0.01,
});

export async function isCustomerReputationPolicyStorageReady(client) {
  try {
    const result = await client.query(
      `SELECT 1
       FROM public.schema_migrations
       WHERE version = $1
       LIMIT 1`,
      [CUSTOMER_REPUTATION_PRECISION_MIGRATION],
    );
    return Boolean(result.rows[0]);
  } catch (cause) {
    if (cause && typeof cause === "object" && cause.code === "42P01") {
      return false;
    }
    throw cause;
  }
}

export async function getCustomerReputationPolicy(client) {
  // Vercel marks the deployment ready before the production migration
  // workflow runs. Until the precision migration is recorded, translate only
  // the shipped legacy defaults so new events never use the old 0.1/0.2 scale.
  // Once the migration is recorded, all Admin-configured values are respected.
  const precisionMigrationApplied =
    await isCustomerReputationPolicyStorageReady(client);

  let result;
  try {
    result = await client.query(
      `SELECT policy_key, adjustment
       FROM public.runner_customer_reputation_policy`,
    );
  } catch (cause) {
    if (cause && typeof cause === "object" && cause.code === "42P01") {
      return DEFAULT_CUSTOMER_REPUTATION_POLICY;
    }
    throw cause;
  }

  const policy = {
    ratingDeltas: { ...CUSTOMER_RATING_DELTAS },
    cancellationDelta: DEFAULT_CUSTOMER_REPUTATION_POLICY.cancellationDelta,
  };
  for (const row of result.rows) {
    const value = Number(row.adjustment);
    if (!Number.isFinite(value)) continue;
    const normalizedValue = !precisionMigrationApplied &&
      Object.hasOwn(LEGACY_CUSTOMER_REPUTATION_DEFAULTS, row.policy_key) &&
      value === LEGACY_CUSTOMER_REPUTATION_DEFAULTS[row.policy_key]
        ? CURRENT_CUSTOMER_REPUTATION_DEFAULTS[row.policy_key]
        : value;

    if (["rating_1", "rating_2", "rating_3", "rating_4", "rating_5"].includes(row.policy_key)) {
      const score = Number(row.policy_key.slice(-1));
      policy.ratingDeltas[score] = normalizedValue;
    } else if (row.policy_key === "customer_cancellation") {
      policy.cancellationDelta = normalizedValue;
    }
  }
  return policy;
}

export function customerRatingDelta(score, ratingDeltas = CUSTOMER_RATING_DELTAS) {
  if (!Number.isInteger(score) || !Object.hasOwn(ratingDeltas, score)) {
    throw new RangeError("Customer ratings must be whole stars from 1 to 5.");
  }
  return validateCustomerReputationDelta(
    Number(ratingDeltas[score]),
    `The configured ${score}-star adjustment`,
  );
}

export function calculateCustomerReputationAdjustment(currentScore, requestedDelta) {
  if (!Number.isFinite(Number(currentScore)) || !Number.isFinite(requestedDelta)) {
    throw new TypeError("Customer reputation values must be finite numbers.");
  }
  const normalizedDelta = validateCustomerReputationDelta(requestedDelta);
  const before = Number(Math.max(0, Math.min(5, Number(currentScore))).toFixed(2));
  const after = applyRatingDelta(before, normalizedDelta);
  return {
    scoreBefore: before,
    scoreAfter: after,
    appliedDelta: Number((after - before).toFixed(2)),
  };
}

/**
 * Apply a Customer event inside the caller's existing Runner-database
 * transaction. A per-Customer row lock serialises ratings, cancellations
 * and Admin corrections. The unique source key makes retries idempotent.
 */
export async function applyCustomerReputationEvent(client, input) {
  const customerRef = String(input.customerRef || "").trim();
  const sourceType = String(input.sourceType || "").trim();
  const sourceRef = String(input.sourceRef || "").trim();
  const description = String(input.description || "").trim();
  if (!customerRef || !sourceType || !sourceRef || description.length < 2 || description.length > 1200) {
    throw new TypeError("A Customer, event source and event description are required.");
  }
  const requestedDelta = validateCustomerReputationDelta(input.requestedDelta);

  await client.query(
    `INSERT INTO public.runner_customer_reputation_balances (customer_ref)
     VALUES ($1)
     ON CONFLICT (customer_ref) DO NOTHING`,
    [customerRef],
  );
  const balanceResult = await client.query(
    `SELECT current_score
     FROM public.runner_customer_reputation_balances
     WHERE customer_ref = $1
     FOR UPDATE`,
    [customerRef],
  );
  const balance = balanceResult.rows[0];
  if (!balance) throw new Error("The Customer reputation balance could not be locked.");

  const findExisting = () => client.query(
    `SELECT id::text AS id, subject_type, subject_ref, event_type, severity,
            delta, description, source_type, source_ref,
            metadata->>'reversesEventId' AS reverses_event_id,
            created_at::text AS created_at
     FROM public.runner_reputation_events
     WHERE subject_type = 'customer'
       AND subject_ref = $1
       AND source_type = $2
       AND source_ref = $3
     LIMIT 1`,
    [customerRef, sourceType, sourceRef],
  );
  const existing = await findExisting();
  if (existing.rows[0]) {
    return { alreadyRecorded: true, currentScore: Number(balance.current_score), event: existing.rows[0] };
  }

  const adjustment = calculateCustomerReputationAdjustment(Number(balance.current_score), requestedDelta);
  const metadata = {
    ...(input.metadata && typeof input.metadata === "object" ? input.metadata : {}),
    requestedDelta,
    appliedDelta: adjustment.appliedDelta,
    scoreBefore: adjustment.scoreBefore,
    scoreAfter: adjustment.scoreAfter,
  };
  const inserted = await client.query(
    `INSERT INTO public.runner_reputation_events (
       subject_type, subject_ref, event_type, severity, delta, description,
       source_type, source_ref, created_by, metadata
     )
     VALUES ('customer', $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
     ON CONFLICT (subject_type, source_type, source_ref) DO NOTHING
     RETURNING id::text AS id, subject_type, subject_ref, event_type, severity,
               delta, description, source_type, source_ref,
               metadata->>'reversesEventId' AS reverses_event_id,
               created_at::text AS created_at`,
    [
      customerRef, input.eventType, input.severity ?? null, adjustment.appliedDelta,
      description, sourceType, sourceRef, input.createdBy ?? null, JSON.stringify(metadata),
    ],
  );
  if (!inserted.rows[0]) {
    const prior = await findExisting();
    if (!prior.rows[0]) throw new Error("The Customer reputation event conflicted with another event.");
    const latestBalance = await client.query(
      `SELECT current_score FROM public.runner_customer_reputation_balances WHERE customer_ref = $1`,
      [customerRef],
    );
    return {
      alreadyRecorded: true,
      currentScore: Number(latestBalance.rows[0]?.current_score ?? balance.current_score),
      event: prior.rows[0],
    };
  }
  await client.query(
    `UPDATE public.runner_customer_reputation_balances
     SET current_score = $2, updated_at = now()
     WHERE customer_ref = $1`,
    [customerRef, adjustment.scoreAfter],
  );
  return { alreadyRecorded: false, currentScore: adjustment.scoreAfter, event: inserted.rows[0] };
}
