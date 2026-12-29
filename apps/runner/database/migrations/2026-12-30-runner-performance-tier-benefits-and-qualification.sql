BEGIN;

ALTER TABLE public.runner_performance_tiers
  ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS benefits jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS minimum_acceptance_score numeric(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS minimum_rating numeric(3,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS minimum_completed_errands integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS dispatch_distance_credit_meters integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS support_priority smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS support_response_target_minutes integer;

ALTER TABLE public.runner_performance_tiers
  DROP CONSTRAINT IF EXISTS runner_performance_tiers_minimum_acceptance_score_check,
  ADD CONSTRAINT runner_performance_tiers_minimum_acceptance_score_check
    CHECK (minimum_acceptance_score BETWEEN 0 AND 100),
  DROP CONSTRAINT IF EXISTS runner_performance_tiers_minimum_rating_check,
  ADD CONSTRAINT runner_performance_tiers_minimum_rating_check
    CHECK (minimum_rating BETWEEN 0 AND 5),
  DROP CONSTRAINT IF EXISTS runner_performance_tiers_minimum_completed_errands_check,
  ADD CONSTRAINT runner_performance_tiers_minimum_completed_errands_check
    CHECK (minimum_completed_errands >= 0),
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
  purpose = CASE tier_key
    WHEN 'silver' THEN 'Foundation tier: establish a dependable service history while learning SaMi operating standards.'
    WHEN 'gold' THEN 'Reliable Runner tier: reward consistent completion, strong customer service and responsible offer decisions.'
    WHEN 'platinum' THEN 'High-performing Runner tier: recognise sustained reliability and make it easier to stay productively assigned.'
    WHEN 'diamond' THEN 'Elite Runner tier: recognise exceptional, sustained service quality and reliability with the strongest operational support.'
    ELSE purpose
  END,
  benefits = CASE tier_key
    WHEN 'silver' THEN '[
      "Standard dispatch matching",
      "Standard SaMi support queue",
      "Performance progress and qualification tracking"
    ]'::jsonb
    WHEN 'gold' THEN '[
      "Priority SaMi support queue",
      "Priority matching within a 100 metre proximity allowance",
      "Performance and tier progress visibility"
    ]'::jsonb
    WHEN 'platinum' THEN '[
      "Higher-priority SaMi support queue",
      "Priority matching within a 200 metre proximity allowance",
      "Earlier consideration for eligible high-demand errands"
    ]'::jsonb
    WHEN 'diamond' THEN '[
      "Highest-priority SaMi support queue",
      "Priority matching within a 300 metre proximity allowance",
      "First consideration for eligible high-demand errands",
      "Escalation visibility for unresolved support requests"
    ]'::jsonb
    ELSE benefits
  END,
  minimum_acceptance_score = CASE tier_key
    WHEN 'silver' THEN 0
    WHEN 'gold' THEN 85
    WHEN 'platinum' THEN 90
    WHEN 'diamond' THEN 95
    ELSE minimum_acceptance_score
  END,
  minimum_rating = CASE tier_key
    WHEN 'silver' THEN 0
    WHEN 'gold' THEN 4.30
    WHEN 'platinum' THEN 4.60
    WHEN 'diamond' THEN 4.80
    ELSE minimum_rating
  END,
  minimum_completed_errands = CASE tier_key
    WHEN 'silver' THEN 0
    WHEN 'gold' THEN 10
    WHEN 'platinum' THEN 30
    WHEN 'diamond' THEN 60
    ELSE minimum_completed_errands
  END,
  maximum_cancellation_rate = CASE tier_key
    WHEN 'silver' THEN 4.00
    WHEN 'gold' THEN 4.00
    WHEN 'platinum' THEN 3.00
    WHEN 'diamond' THEN 2.00
    ELSE maximum_cancellation_rate
  END,
  dispatch_distance_credit_meters = CASE tier_key
    WHEN 'silver' THEN 0
    WHEN 'gold' THEN 100
    WHEN 'platinum' THEN 200
    WHEN 'diamond' THEN 300
    ELSE dispatch_distance_credit_meters
  END,
  support_priority = CASE tier_key
    WHEN 'silver' THEN 0
    WHEN 'gold' THEN 1
    WHEN 'platinum' THEN 2
    WHEN 'diamond' THEN 3
    ELSE support_priority
  END,
  support_response_target_minutes = CASE tier_key
    WHEN 'silver' THEN 240
    WHEN 'gold' THEN 120
    WHEN 'platinum' THEN 60
    WHEN 'diamond' THEN 30
    ELSE support_response_target_minutes
  END,
  updated_at = now();

UPDATE public.runner_performance_tiers
SET points_required = CASE tier_key
  WHEN 'silver' THEN 0
  WHEN 'gold' THEN 100
  WHEN 'platinum' THEN 300
  WHEN 'diamond' THEN 600
  ELSE points_required
END,
updated_at = now()
WHERE tier_key IN ('silver', 'gold', 'platinum', 'diamond');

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
  ('errand_completed', 'all', 'Completed errand', 10, NULL, true),
  ('positive_customer_rating', 'all', 'Customer rating of 4 or 5 stars', 5, NULL, true),
  ('acceptance_rate_qualified', 'all', 'Acceptance score qualification', 10, 90, true),
  ('low_cancellation_rate', 'all', 'Low Runner cancellation rate', 15, 2.5, true),
  ('good_behaviour', 'all', 'Verified positive Runner behaviour', 10, NULL, true),
  ('verified_complaint', 'minor', 'Verified minor complaint', -10, NULL, true),
  ('verified_complaint', 'moderate', 'Verified moderate complaint', -25, NULL, true),
  ('verified_complaint', 'serious', 'Verified serious complaint', -50, NULL, true),
  ('verified_complaint', 'critical', 'Verified critical complaint', -100, NULL, true),
  ('verified_general_issue', 'minor', 'Verified minor general issue', -10, NULL, true),
  ('verified_general_issue', 'moderate', 'Verified moderate general issue', -25, NULL, true),
  ('verified_general_issue', 'serious', 'Verified serious general issue', -50, NULL, true),
  ('verified_general_issue', 'critical', 'Verified critical general issue', -100, NULL, true),
  ('verified_behaviour', 'minor', 'Verified minor behaviour issue', -10, NULL, true),
  ('verified_behaviour', 'moderate', 'Verified moderate behaviour issue', -25, NULL, true),
  ('verified_behaviour', 'serious', 'Verified serious behaviour issue', -50, NULL, true),
  ('verified_behaviour', 'critical', 'Verified critical behaviour issue', -100, NULL, true)
ON CONFLICT (event_type, severity) DO NOTHING;

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-30-runner-performance-tier-benefits-and-qualification')
ON CONFLICT (version) DO NOTHING;

COMMIT;
