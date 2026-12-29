BEGIN;

ALTER TABLE public.runner_performance_tiers
  ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS benefits jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS minimum_acceptance_score numeric(5,2),
  ADD COLUMN IF NOT EXISTS minimum_rating numeric(3,2),
  ADD COLUMN IF NOT EXISTS minimum_completed_errands integer,
  ADD COLUMN IF NOT EXISTS dispatch_distance_credit_meters integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS support_priority smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS support_response_target_minutes integer;

ALTER TABLE public.runner_performance_tiers
  DROP CONSTRAINT IF EXISTS runner_performance_tiers_minimum_acceptance_score_check,
  ADD CONSTRAINT runner_performance_tiers_minimum_acceptance_score_check
    CHECK (minimum_acceptance_score IS NULL OR minimum_acceptance_score BETWEEN 0 AND 100),
  DROP CONSTRAINT IF EXISTS runner_performance_tiers_minimum_rating_check,
  ADD CONSTRAINT runner_performance_tiers_minimum_rating_check
    CHECK (minimum_rating IS NULL OR minimum_rating BETWEEN 0 AND 5),
  DROP CONSTRAINT IF EXISTS runner_performance_tiers_minimum_completed_errands_check,
  ADD CONSTRAINT runner_performance_tiers_minimum_completed_errands_check
    CHECK (minimum_completed_errands IS NULL OR minimum_completed_errands >= 0),
  DROP CONSTRAINT IF EXISTS runner_performance_tiers_dispatch_distance_credit_check,
  ADD CONSTRAINT runner_performance_tiers_dispatch_distance_credit_check
    CHECK (dispatch_distance_credit_meters BETWEEN 0 AND 500),
  DROP CONSTRAINT IF EXISTS runner_performance_tiers_support_priority_check,
  ADD CONSTRAINT runner_performance_tiers_support_priority_check
    CHECK (support_priority BETWEEN 0 AND 3),
  DROP CONSTRAINT IF EXISTS runner_performance_tiers_support_response_target_check,
  ADD CONSTRAINT runner_performance_tiers_support_response_target_check
    CHECK (
      support_response_target_minutes IS NULL
      OR support_response_target_minutes BETWEEN 15 AND 1440
    ),
  DROP CONSTRAINT IF EXISTS runner_performance_tiers_benefits_array_check,
  ADD CONSTRAINT runner_performance_tiers_benefits_array_check
    CHECK (jsonb_typeof(benefits) = 'array');

UPDATE public.runner_performance_tiers
SET
  points_required = CASE tier_key
    WHEN 'silver' THEN 0
    WHEN 'gold' THEN 3000
    WHEN 'platinum' THEN 5000
    WHEN 'diamond' THEN 7000
    ELSE points_required
  END,
  purpose = CASE tier_key
    WHEN 'silver' THEN 'Foundation tier: establish a dependable service history while learning SaMi operating standards.'
    WHEN 'gold' THEN 'Reliable Runner tier: reward consistent completion, strong customer service and responsible offer decisions.'
    WHEN 'platinum' THEN 'High-performing Runner tier: recognise sustained reliability and make it easier to stay productively assigned.'
    WHEN 'diamond' THEN 'Elite Runner tier: recognise exceptional, sustained service quality and reliability with the strongest operational support.'
    ELSE purpose
  END,
  benefits = CASE tier_key
    WHEN 'silver' THEN '[
      "Standard SaMi support queue",
      "Standard dispatch matching"
    ]'::jsonb
    WHEN 'gold' THEN '[
      "Priority SaMi support queue"
    ]'::jsonb
    WHEN 'platinum' THEN '[
      "Higher-priority SaMi support queue"
    ]'::jsonb
    WHEN 'diamond' THEN '[
      "Highest-priority SaMi support queue",
      "Priority escalation for unresolved support requests"
    ]'::jsonb
    ELSE benefits
  END,
  support_priority = CASE tier_key
    WHEN 'silver' THEN 0
    WHEN 'gold' THEN 1
    WHEN 'platinum' THEN 2
    WHEN 'diamond' THEN 3
    ELSE support_priority
  END,
  minimum_acceptance_score = NULL,
  minimum_rating = NULL,
  minimum_completed_errands = NULL,
  dispatch_distance_credit_meters = 0,
  support_priority = 0,
  support_response_target_minutes = NULL,
  updated_at = now();

ALTER TABLE public.runner_performance_tier_history
  ADD COLUMN IF NOT EXISTS change_type text NOT NULL DEFAULT 'unchanged',
  ADD COLUMN IF NOT EXISTS qualification_details jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.runner_performance_tier_history
  DROP CONSTRAINT IF EXISTS runner_performance_tier_history_change_type_check,
  ADD CONSTRAINT runner_performance_tier_history_change_type_check
    CHECK (change_type IN ('promoted', 'demoted', 'unchanged')),
  DROP CONSTRAINT IF EXISTS runner_performance_tier_history_qualification_details_check,
  ADD CONSTRAINT runner_performance_tier_history_qualification_details_check
    CHECK (jsonb_typeof(qualification_details) = 'object');

INSERT INTO public.runner_performance_point_rules
  (event_type, severity, label, points, qualification_threshold_percent, is_active)
VALUES
  ('errand_completed', 'all', 'Completed trip', 100, NULL, true)
ON CONFLICT (event_type, severity) DO UPDATE
SET label = EXCLUDED.label,
    points = 100,
    is_active = true,
    updated_at = now();

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-30-runner-performance-tier-benefits-and-qualification')
ON CONFLICT (version) DO NOTHING;

COMMIT;
