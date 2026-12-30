BEGIN;

-- Keep original reputation ledger rows and deltas intact. Store the corrected
-- applied amount separately so later Admin reversals use the amount that the
-- corrected Customer balance actually absorbed.
CREATE TABLE IF NOT EXISTS public.runner_customer_reputation_event_adjustments (
  original_event_id uuid PRIMARY KEY
    REFERENCES public.runner_reputation_events(id) ON DELETE CASCADE,
  customer_ref text NOT NULL,
  original_delta numeric(5,2) NOT NULL,
  reconciled_delta numeric(5,2) NOT NULL,
  migration_version text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sami_runner_app') THEN
    EXECUTE 'GRANT SELECT ON TABLE public.runner_customer_reputation_event_adjustments TO sami_runner_app';
  END IF;
END $$;

-- Pause reputation writes while the historical balance projection is rebuilt.
-- Match the application's lock order: Customer balance first, then the event ledger.
LOCK TABLE public.runner_customer_reputation_balances IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.runner_reputation_events IN SHARE ROW EXCLUSIVE MODE;

-- A missing balance means a Customer's starting score is 5.00.
INSERT INTO public.runner_customer_reputation_balances (customer_ref)
SELECT DISTINCT subject_ref
FROM public.runner_reputation_events
WHERE subject_type = 'customer'
ON CONFLICT (customer_ref) DO NOTHING;

-- Replay each Customer ledger in event order. The JSON map carries the
-- *actually applied* delta for each event, not its requested delta. A later
-- reversal therefore reverses only the amount that affected the score after
-- clamping at 0.00 or 5.00.
CREATE TEMP TABLE sami_customer_reputation_history_replay
ON COMMIT DROP
AS
WITH RECURSIVE source_events AS (
  SELECT
    event.id,
    event.subject_ref,
    event.event_type,
    event.delta::numeric(5,2) AS original_delta,
    event.metadata,
    event.metadata->>'reversesEventId' AS reverses_event_id,
    CASE
      WHEN event.metadata->>'requestedDelta' ~ '^-?[0-9]+(\.[0-9]+)?$'
        THEN (event.metadata->>'requestedDelta')::numeric(5,2)
      ELSE event.delta::numeric(5,2)
    END AS source_delta,
    row_number() OVER (
      PARTITION BY event.subject_ref
      ORDER BY event.created_at ASC, event.id ASC
    ) AS event_sequence
  FROM public.runner_reputation_events AS event
  WHERE event.subject_type = 'customer'
    AND event.source_type <> 'customer_reputation_policy_migration'
),
normalized_events AS (
  SELECT
    event.*,
    CASE
      WHEN event.event_type = 'customer_cancellation'
        AND event.metadata->>'cancellationStage' = 'offered'
        THEN 0.00::numeric(5,2)
      WHEN event.event_type = 'customer_cancellation'
        AND event.source_delta = -0.10
        THEN -0.01::numeric(5,2)
      WHEN event.event_type = 'runner_customer_rating'
        AND event.source_delta = -0.20
        THEN -0.02::numeric(5,2)
      WHEN event.event_type = 'runner_customer_rating'
        AND event.source_delta = -0.10
        THEN -0.01::numeric(5,2)
      WHEN event.event_type = 'runner_customer_rating'
        AND event.source_delta = 0.10
        THEN 0.01::numeric(5,2)
      WHEN event.event_type = 'runner_customer_rating'
        AND event.source_delta = 0.20
        THEN 0.02::numeric(5,2)
      ELSE event.source_delta
    END AS normalized_requested_delta,
    CASE
      WHEN event.event_type = 'customer_cancellation'
        AND event.metadata->>'cancellationStage' = 'offered'
        THEN 1 ELSE 0
    END::integer AS excluded_pre_acceptance,
    CASE
      WHEN event.event_type = 'customer_cancellation'
        AND event.metadata->>'cancellationStage' IS DISTINCT FROM 'offered'
        AND event.source_delta = -0.10 THEN 1
      WHEN event.event_type = 'runner_customer_rating'
        AND event.source_delta IN (-0.20, -0.10, 0.10, 0.20) THEN 1
      ELSE 0
    END::integer AS rescaled_default
  FROM source_events AS event
),
replayed_events (
  id,
  subject_ref,
  event_sequence,
  event_type,
  original_delta,
  score_after,
  applied_delta,
  applied_delta_by_event,
  excluded_pre_acceptance_count,
  rescaled_default_count
) AS (
  SELECT
    event.id,
    event.subject_ref,
    event.event_sequence,
    event.event_type,
    event.original_delta,
    next_score.score_after,
    applied.applied_delta,
    jsonb_build_object(event.id::text, applied.applied_delta::text),
    event.excluded_pre_acceptance,
    event.rescaled_default
  FROM normalized_events AS event
  CROSS JOIN LATERAL (
    SELECT LEAST(
      5.00::numeric,
      GREATEST(0.00::numeric, 5.00::numeric + event.normalized_requested_delta)
    )::numeric(3,2) AS score_after
  ) AS next_score
  CROSS JOIN LATERAL (
    SELECT (next_score.score_after - 5.00::numeric)::numeric(5,2) AS applied_delta
  ) AS applied
  WHERE event.event_sequence = 1

  UNION ALL

  SELECT
    event.id,
    event.subject_ref,
    event.event_sequence,
    event.event_type,
    event.original_delta,
    next_score.score_after,
    applied.applied_delta,
    prior.applied_delta_by_event ||
      jsonb_build_object(event.id::text, applied.applied_delta::text),
    prior.excluded_pre_acceptance_count + event.excluded_pre_acceptance,
    prior.rescaled_default_count + event.rescaled_default
  FROM replayed_events AS prior
  INNER JOIN normalized_events AS event
    ON event.subject_ref = prior.subject_ref
   AND event.event_sequence = prior.event_sequence + 1
  CROSS JOIN LATERAL (
    SELECT CASE
      WHEN event.event_type = 'reversal'
        THEN COALESCE(
          -((prior.applied_delta_by_event->>event.reverses_event_id)::numeric),
          event.normalized_requested_delta
        )
      ELSE event.normalized_requested_delta
    END::numeric(5,2) AS requested_delta
  ) AS requested
  CROSS JOIN LATERAL (
    SELECT LEAST(
      5.00::numeric,
      GREATEST(0.00::numeric, prior.score_after + requested.requested_delta)
    )::numeric(3,2) AS score_after
  ) AS next_score
  CROSS JOIN LATERAL (
    SELECT (next_score.score_after - prior.score_after)::numeric(5,2) AS applied_delta
  ) AS applied
)
SELECT
  id,
  subject_ref,
  event_sequence,
  event_type,
  original_delta,
  score_after,
  applied_delta,
  excluded_pre_acceptance_count,
  rescaled_default_count
FROM replayed_events;

-- Persist the corrected *applied* amount per historic event. The original
-- delta column is never rewritten.
INSERT INTO public.runner_customer_reputation_event_adjustments (
  original_event_id,
  customer_ref,
  original_delta,
  reconciled_delta,
  migration_version
)
SELECT
  id,
  subject_ref,
  original_delta,
  applied_delta,
  '2026-12-30-runner-customer-reputation-history-reconciliation'
FROM sami_customer_reputation_history_replay
ON CONFLICT (original_event_id) DO UPDATE
SET customer_ref = EXCLUDED.customer_ref,
    original_delta = EXCLUDED.original_delta,
    reconciled_delta = EXCLUDED.reconciled_delta,
    migration_version = EXCLUDED.migration_version,
    created_at = now();

-- Append one auditable balance adjustment per Customer. Existing source
-- events remain untouched, and the stable source reference makes retries safe.
WITH last_replayed_score AS (
  SELECT DISTINCT ON (subject_ref)
    subject_ref,
    score_after,
    excluded_pre_acceptance_count,
    rescaled_default_count
  FROM sami_customer_reputation_history_replay
  ORDER BY subject_ref, event_sequence DESC
),
customer_refs AS (
  SELECT customer_ref FROM public.runner_customer_reputation_balances
  UNION
  SELECT subject_ref
  FROM public.runner_reputation_events
  WHERE subject_type = 'customer'
),
reconciliation AS (
  SELECT
    customer.customer_ref,
    balance.current_score AS previous_score,
    COALESCE(replayed.score_after, balance.current_score, 5.00)::numeric(3,2) AS corrected_score,
    COALESCE(replayed.excluded_pre_acceptance_count, 0) AS excluded_pre_acceptance_count,
    COALESCE(replayed.rescaled_default_count, 0) AS rescaled_default_count
  FROM customer_refs AS customer
  LEFT JOIN public.runner_customer_reputation_balances AS balance
    ON balance.customer_ref = customer.customer_ref
  LEFT JOIN last_replayed_score AS replayed
    ON replayed.subject_ref = customer.customer_ref
)
INSERT INTO public.runner_reputation_events (
  subject_type,
  subject_ref,
  event_type,
  delta,
  description,
  source_type,
  source_ref,
  created_by,
  metadata
)
SELECT
  'customer',
  reconciliation.customer_ref,
  'admin_adjustment',
  (reconciliation.corrected_score - reconciliation.previous_score)::numeric(5,2),
  'Historical Customer reputation reconciled to the two-decimal cancellation and rating policy.',
  'customer_reputation_policy_migration',
  '2026-12-30-runner-customer-reputation-history-reconciliation:' || reconciliation.customer_ref,
  NULL,
  jsonb_build_object(
    'migrationVersion', '2026-12-30-runner-customer-reputation-history-reconciliation',
    'previousScore', reconciliation.previous_score,
    'correctedScore', reconciliation.corrected_score,
    'excludedPreAcceptanceCancellationEvents', reconciliation.excluded_pre_acceptance_count,
    'rescaledDefaultPolicyEvents', reconciliation.rescaled_default_count,
    'sourceLedgerDeltasRewritten', false
  )
FROM reconciliation
WHERE reconciliation.previous_score IS NOT NULL
  AND reconciliation.corrected_score <> reconciliation.previous_score
ON CONFLICT (subject_type, source_type, source_ref) DO NOTHING;

-- Keep the live balance projection aligned with the replayed ledger effects.
WITH last_replayed_score AS (
  SELECT DISTINCT ON (subject_ref)
    subject_ref,
    score_after
  FROM sami_customer_reputation_history_replay
  ORDER BY subject_ref, event_sequence DESC
)
UPDATE public.runner_customer_reputation_balances AS balance
SET current_score = replayed.score_after,
    updated_at = now()
FROM last_replayed_score AS replayed
WHERE balance.customer_ref = replayed.subject_ref;

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-30-runner-customer-reputation-history-reconciliation')
ON CONFLICT (version) DO NOTHING;

COMMIT;
