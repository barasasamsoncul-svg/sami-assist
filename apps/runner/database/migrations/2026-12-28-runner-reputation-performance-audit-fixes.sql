BEGIN;

-- The Runner rating flow requires a reason only below three stars.
-- Keep the database constraint aligned with the API and Runner screen.
ALTER TABLE public.runner_customer_ratings
  DROP CONSTRAINT IF EXISTS runner_customer_rating_reason_check;

ALTER TABLE public.runner_customer_ratings
  ADD CONSTRAINT runner_customer_rating_reason_check
  CHECK (
    (
      score < 3
      AND reason IS NOT NULL
      AND char_length(trim(reason)) BETWEEN 1 AND 160
    )
    OR score = 3
    OR (score > 3 AND reason IS NULL)
  );

-- Positive Runner behaviour is an audited event that can award configured
-- performance points without changing the Runner's star-rating aggregate.
DO $$
DECLARE
  event_type_constraint record;
BEGIN
  FOR event_type_constraint IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.runner_reputation_events'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%event_type%'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.runner_reputation_events DROP CONSTRAINT %I',
      event_type_constraint.conname
    );
  END LOOP;
END $$;

ALTER TABLE public.runner_reputation_events
  ADD CONSTRAINT runner_reputation_events_event_type_check
  CHECK (event_type IN (
    'customer_cancellation',
    'verified_complaint',
    'verified_general_issue',
    'verified_behaviour',
    'admin_adjustment',
    'reversal',
    'good_behaviour'
  ));

-- A reputation deduction may be reversed once only. This database-level
-- unique index protects the ledger from concurrent Admin reversal requests.
CREATE UNIQUE INDEX IF NOT EXISTS runner_reputation_events_single_reversal_idx
  ON public.runner_reputation_events ((metadata->>'reversesEventId'))
  WHERE event_type = 'reversal'
    AND metadata ? 'reversesEventId';

-- Qualification events are awarded at quarterly close only when the
-- configured acceptance/cancellation metric meets the Admin-set threshold.
ALTER TABLE public.runner_performance_point_rules
  ADD COLUMN IF NOT EXISTS qualification_threshold_percent numeric(5,2);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'runner_performance_point_rules_threshold_check'
      AND conrelid = 'public.runner_performance_point_rules'::regclass
  ) THEN
    ALTER TABLE public.runner_performance_point_rules
      ADD CONSTRAINT runner_performance_point_rules_threshold_check
      CHECK (
        qualification_threshold_percent IS NULL
        OR qualification_threshold_percent BETWEEN 0 AND 100
      );
  END IF;
END $$;

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-28-runner-reputation-performance-audit-fixes')
ON CONFLICT (version) DO NOTHING;

COMMIT;
