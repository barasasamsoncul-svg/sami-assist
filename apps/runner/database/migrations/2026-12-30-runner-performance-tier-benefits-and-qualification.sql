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
  DROP CONSTRAINT IF EXISTS runner_performance_tiers_maximum_cancellation_rate_check,
  ADD CONSTRAINT runner_performance_tiers_maximum_cancellation_rate_check
    CHECK (maximum_cancellation_rate BETWEEN 0 AND 100),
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
    CHECK (dispatch_distance_credit_meters >= 0),
  DROP CONSTRAINT IF EXISTS runner_performance_tiers_support_priority_check,
  ADD CONSTRAINT runner_performance_tiers_support_priority_check
    CHECK (support_priority BETWEEN 0 AND 32767),
  DROP CONSTRAINT IF EXISTS runner_performance_tiers_support_response_target_check,
  ADD CONSTRAINT runner_performance_tiers_support_response_target_check
    CHECK (
      support_response_target_minutes IS NULL
      OR support_response_target_minutes >= 1
    ),
  DROP CONSTRAINT IF EXISTS runner_performance_tiers_benefits_array_check,
  ADD CONSTRAINT runner_performance_tiers_benefits_array_check
    CHECK (jsonb_typeof(benefits) = 'array');

-- Tier thresholds, purposes, benefits, qualification gates and operational
-- advantages intentionally remain Admin-managed. Do not seed business values
-- here or overwrite existing Admin configuration during deployment.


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
