BEGIN;

-- Rebuild historical Customer balances against the approved two-decimal policy.
-- Original ledger rows remain immutable. One aggregate balancing event per
-- Customer records the difference between the old and corrected score.
INSERT INTO public.runner_customer_reputation_balances (customer_ref)
SELECT DISTINCT subject_ref
FROM public.runner_reputation_events
WHERE subject_type = 'customer'
ON CONFLICT (customer_ref) DO NOTHING;

WITH RECURSIVE source_events AS (
  SELECT
    event.subject_ref,
    event.id,
    event.created_at,
    event.event_type,
    event.metadata,
    event.delta::numeric AS stored_delta,
    CASE
      WHEN event.metadata->>'requestedDelta' ~ '^-?[0-9]+(\\.[0-9]+)?$'
        THEN (event.metadata->>'requestedDelta')::numeric
      ELSE event.delta::numeric
    END AS source_delta,
    row_number() OVER (
      PARTITION BY event.subject_ref
      ORDER BY event.created_at ASC, event.id ASC
    ) AS event_sequence
  FROM public.runner_reputation_events AS event
  WHERE event.subject_type = 'customer'
    AND event.source_type <> 'customer_reputation_policy_migration'
),
base_event_effects AS (
  SELECT
    id,
    subject_ref,
    event_type,
    CASE
      WHEN event_type = 'customer_cancellation'
        AND metadata->>'cancellationStage' = 'offered'
        THEN 0.00::numeric
      WHEN event_type = 'customer_cancellation' AND source_delta = -0.10
        THEN -0.01::numeric
      WHEN event_type = 'runner_customer_rating' AND source_delta = -0.20
        THEN -0.02::numeric
      WHEN event_type = 'runner_customer_rating' AND source_delta = -0.10
        THEN -0.01::numeric
      WHEN event_type = 'runner_customer_rating' AND source_delta = 0.10
        THEN 0.01::numeric
      WHEN event_type = 'runner_customer_rating' AND source_delta = 0.20
        THEN 0.02::numeric
      ELSE source_delta
    END AS effective_delta,
    CASE
      WHEN event_type = 'customer_cancellation'
        AND metadata->>'cancellationStage' = 'offered'
        THEN 1 ELSE 0
    END AS excluded_pre_acceptance,
    CASE
      WHEN event_type = 'customer_cancellation'
        AND metadata->>'cancellationStage' IS DISTINCT FROM 'offered'
        AND source_delta = -0.10 THEN 1
      WHEN event_type = 'runner_customer_rating'
        AND source_delta IN (-0.20, -0.10, 0.10, 0.20) THEN 1
      ELSE 0
    END AS rescaled_default
  FROM source_events
  WHERE event_type <> 'reversal'
),
normalized_events AS (
  SELECT
    source.subject_ref,
    source.event_sequence,
    CASE
      WHEN source.event_type = 'reversal'
        THEN COALESCE(-original_effect.effective_delta, source.source_delta)
      ELSE COALESCE(base_effect.effective_delta, source.source_delta)
    END AS effective_delta,
    COALESCE(base_effect.excluded_pre_acceptance, 0) AS excluded_pre_acceptance,
    COALESCE(base_effect.rescaled_default, 0) AS rescaled_default
  FROM source_events AS source
  LEFT JOIN base_event_effects AS base_effect
    ON base_effect.id = source.id
  LEFT JOIN base_event_effects AS original_effect
    ON source.event_type = 'reversal'
   AND source.metadata->>'reversesEventId' = original_effect.id::text
),
score_replay AS (
  SELECT
    subject_ref,
    event_sequence,
    LEAST(5.00::numeric, GREATEST(0.00::numeric, 5.00::numeric + effective_delta))::numeric(3,2) AS score,
    excluded_pre_acceptance AS excluded_count,
    rescaled_default AS rescaled_count
  FROM normalized_events
  WHERE event_sequence = 1

  UNION ALL

  SELECT
    event.subject_ref,
    event.event_sequence,
    LEAST(5.00::numeric, GREATEST(0.00::numeric, prior.score + event.effective_delta))::numeric(3,2),
    prior.excluded_count + event.excluded_pre_acceptance,
    prior.rescaled_count + event.rescaled_default
  FROM normalized_events AS event
  INNER JOIN score_replay AS prior
    ON prior.subject_ref = event.subject_ref
   AND event.event_sequence = prior.event_sequence + 1
),
last_replayed_score AS (
  SELECT DISTINCT ON (subject_ref)
    subject_ref,
    score,
    excluded_count,
    rescaled_count
  FROM score_replay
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
    customers.customer_ref,
    balances.current_score AS previous_score,
    COALESCE(replayed.score, balances.current_score, 5.00)::numeric(3,2) AS corrected_score,
    COALESCE(replayed.excluded_count, 0) AS excluded_pre_acceptance_count,
    COALESCE(replayed.rescaled_count, 0) AS rescaled_default_count
  FROM customer_refs AS customers
  LEFT JOIN public.runner_customer_reputation_balances AS balances
    ON balances.customer_ref = customers.customer_ref
  LEFT JOIN last_replayed_score AS replayed
    ON replayed.subject_ref = customers.customer_ref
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
    'ledgerRowsRewritten', false
  )
FROM reconciliation
WHERE reconciliation.previous_score IS NOT NULL
  AND reconciliation.corrected_score <> reconciliation.previous_score
ON CONFLICT (subject_type, source_type, source_ref) DO NOTHING;

WITH RECURSIVE source_events AS (
  SELECT
    event.subject_ref,
    event.id,
    event.created_at,
    event.event_type,
    event.metadata,
    event.delta::numeric AS stored_delta,
    CASE
      WHEN event.metadata->>'requestedDelta' ~ '^-?[0-9]+(\\.[0-9]+)?$'
        THEN (event.metadata->>'requestedDelta')::numeric
      ELSE event.delta::numeric
    END AS source_delta,
    row_number() OVER (
      PARTITION BY event.subject_ref
      ORDER BY event.created_at ASC, event.id ASC
    ) AS event_sequence
  FROM public.runner_reputation_events AS event
  WHERE event.subject_type = 'customer'
    AND event.source_type <> 'customer_reputation_policy_migration'
),
base_event_effects AS (
  SELECT
    id,
    CASE
      WHEN event_type = 'customer_cancellation'
        AND metadata->>'cancellationStage' = 'offered'
        THEN 0.00::numeric
      WHEN event_type = 'customer_cancellation' AND source_delta = -0.10
        THEN -0.01::numeric
      WHEN event_type = 'runner_customer_rating' AND source_delta = -0.20
        THEN -0.02::numeric
      WHEN event_type = 'runner_customer_rating' AND source_delta = -0.10
        THEN -0.01::numeric
      WHEN event_type = 'runner_customer_rating' AND source_delta = 0.10
        THEN 0.01::numeric
      WHEN event_type = 'runner_customer_rating' AND source_delta = 0.20
        THEN 0.02::numeric
      ELSE source_delta
    END AS effective_delta
  FROM source_events
  WHERE event_type <> 'reversal'
),
normalized_events AS (
  SELECT
    source.subject_ref,
    source.event_sequence,
    CASE
      WHEN source.event_type = 'reversal'
        THEN COALESCE(-original_effect.effective_delta, source.source_delta)
      ELSE COALESCE(base_effect.effective_delta, source.source_delta)
    END AS effective_delta
  FROM source_events AS source
  LEFT JOIN base_event_effects AS base_effect
    ON base_effect.id = source.id
  LEFT JOIN base_event_effects AS original_effect
    ON source.event_type = 'reversal'
   AND source.metadata->>'reversesEventId' = original_effect.id::text
),
score_replay AS (
  SELECT
    subject_ref,
    event_sequence,
    LEAST(5.00::numeric, GREATEST(0.00::numeric, 5.00::numeric + effective_delta))::numeric(3,2) AS score
  FROM normalized_events
  WHERE event_sequence = 1
  UNION ALL
  SELECT
    event.subject_ref,
    event.event_sequence,
    LEAST(5.00::numeric, GREATEST(0.00::numeric, prior.score + event.effective_delta))::numeric(3,2)
  FROM normalized_events AS event
  INNER JOIN score_replay AS prior
    ON prior.subject_ref = event.subject_ref
   AND event.event_sequence = prior.event_sequence + 1
),
last_replayed_score AS (
  SELECT DISTINCT ON (subject_ref) subject_ref, score
  FROM score_replay
  ORDER BY subject_ref, event_sequence DESC
)
UPDATE public.runner_customer_reputation_balances AS balances
SET current_score = replayed.score,
    updated_at = now()
FROM last_replayed_score AS replayed
WHERE balances.customer_ref = replayed.subject_ref;

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-30-runner-customer-reputation-history-reconciliation')
ON CONFLICT (version) DO NOTHING;

COMMIT;
