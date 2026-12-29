BEGIN;

-- A missing balance row represents a new Customer at the default 5.00.
CREATE TABLE IF NOT EXISTS public.runner_customer_reputation_balances (
  customer_ref text PRIMARY KEY,
  current_score numeric(3,2) NOT NULL DEFAULT 5.00
    CHECK (current_score BETWEEN 0.00 AND 5.00),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Admin-editable Customer reputation weights apply to future events.
CREATE TABLE IF NOT EXISTS public.runner_customer_reputation_policy (
  policy_key text PRIMARY KEY CHECK (policy_key IN (
    'rating_1', 'rating_2', 'rating_3', 'rating_4', 'rating_5',
    'customer_cancellation'
  )),
  adjustment numeric(4,2) NOT NULL CHECK (adjustment BETWEEN -5.00 AND 5.00),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.runner_customer_reputation_policy (policy_key, adjustment)
VALUES
  ('rating_1', -0.20),
  ('rating_2', -0.10),
  ('rating_3', 0.00),
  ('rating_4', 0.10),
  ('rating_5', 0.20),
  ('customer_cancellation', -0.10)
ON CONFLICT (policy_key) DO NOTHING;

-- Index for the lifetime acceptance score used by profile, dispatch and
-- quarterly qualification.
CREATE INDEX IF NOT EXISTS runner_job_offers_acceptance_score_idx
  ON public.runner_job_offers (runner_id)
  WHERE offer_status IN ('accepted', 'declined', 'expired');

-- Ordinary Runner feedback is an automatic policy event.
ALTER TABLE public.runner_reputation_events
  DROP CONSTRAINT IF EXISTS runner_reputation_events_event_type_check;
ALTER TABLE public.runner_reputation_events
  ADD CONSTRAINT runner_reputation_events_event_type_check
  CHECK (event_type IN (
    'customer_cancellation',
    'runner_customer_rating',
    'verified_complaint',
    'verified_general_issue',
    'verified_behaviour',
    'admin_adjustment',
    'reversal',
    'good_behaviour'
  ));

-- Backfill previously recorded Customer ledger events, chronologically and
-- with 0–5 clamping. Historical Runner stars are not retroactively averaged.
WITH RECURSIVE ranked_events AS (
  SELECT subject_ref, id, delta,
         row_number() OVER (PARTITION BY subject_ref ORDER BY created_at, id) AS sequence_number
  FROM public.runner_reputation_events
  WHERE subject_type = 'customer'
),
scores(subject_ref, sequence_number, score) AS (
  SELECT subject_ref, sequence_number,
         LEAST(5.00, GREATEST(0.00, 5.00 + delta))::numeric(3,2)
  FROM ranked_events
  WHERE sequence_number = 1
  UNION ALL
  SELECT event.subject_ref, event.sequence_number,
         LEAST(5.00, GREATEST(0.00, prior.score + event.delta))::numeric(3,2)
  FROM ranked_events AS event
  JOIN scores AS prior
    ON prior.subject_ref = event.subject_ref
   AND event.sequence_number = prior.sequence_number + 1
)
INSERT INTO public.runner_customer_reputation_balances (customer_ref, current_score)
SELECT DISTINCT ON (subject_ref) subject_ref, score
FROM scores
ORDER BY subject_ref, sequence_number DESC
ON CONFLICT (customer_ref) DO NOTHING;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sami_runner_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON TABLE public.runner_customer_reputation_balances TO sami_runner_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON TABLE public.runner_customer_reputation_policy TO sami_runner_app';
  END IF;
END $$;

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-29-runner-customer-reputation-policy')
ON CONFLICT (version) DO NOTHING;

COMMIT;
