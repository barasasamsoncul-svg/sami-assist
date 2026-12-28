BEGIN;

-- Enforce a hard 4% promotion ceiling. Clamp existing Admin configuration
-- before adding the stricter database constraint.
UPDATE public.runner_performance_tiers
SET maximum_cancellation_rate = 4.00,
    updated_at = now()
WHERE maximum_cancellation_rate > 4.00;

-- Gold's 1,000-point seed was not an approved progression threshold. Keep it
-- unavailable until Operations configures an explicit threshold in Admin.
UPDATE public.runner_performance_tiers
SET points_required = NULL,
    updated_at = now()
WHERE tier_key = 'gold'
  AND points_required = 1000;

ALTER TABLE public.runner_performance_tiers
  DROP CONSTRAINT IF EXISTS runner_performance_tiers_maximum_cancellation_rate_check;

ALTER TABLE public.runner_performance_tiers
  ADD CONSTRAINT runner_performance_tiers_maximum_cancellation_rate_check
  CHECK (maximum_cancellation_rate BETWEEN 0 AND 4.00);

-- Existing generic point rules become the "all" fallback, preserving their
-- configured values while enabling severity-specific verified-incident rules.
ALTER TABLE public.runner_performance_point_rules
  ADD COLUMN IF NOT EXISTS severity text;

UPDATE public.runner_performance_point_rules
SET severity = 'all'
WHERE severity IS NULL;

ALTER TABLE public.runner_performance_point_rules
  ALTER COLUMN severity SET DEFAULT 'all',
  ALTER COLUMN severity SET NOT NULL;

DO $$
DECLARE
  primary_key_name text;
BEGIN
  SELECT conname
  INTO primary_key_name
  FROM pg_constraint
  WHERE conrelid = 'public.runner_performance_point_rules'::regclass
    AND contype = 'p'
  LIMIT 1;

  IF primary_key_name IS NOT NULL THEN
    EXECUTE format(
      'ALTER TABLE public.runner_performance_point_rules DROP CONSTRAINT %I',
      primary_key_name
    );
  END IF;
END $$;

ALTER TABLE public.runner_performance_point_rules
  ADD CONSTRAINT runner_performance_point_rules_pkey
  PRIMARY KEY (event_type, severity);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'runner_performance_point_rules_severity_check'
      AND conrelid = 'public.runner_performance_point_rules'::regclass
  ) THEN
    ALTER TABLE public.runner_performance_point_rules
      ADD CONSTRAINT runner_performance_point_rules_severity_check
      CHECK (severity IN ('all', 'minor', 'moderate', 'serious', 'critical'));
  END IF;
END $$;

-- Persist applied severity on each verified Admin point event.
ALTER TABLE public.runner_performance_point_events
  ADD COLUMN IF NOT EXISTS severity text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'runner_performance_point_events_severity_check'
      AND conrelid = 'public.runner_performance_point_events'::regclass
  ) THEN
    ALTER TABLE public.runner_performance_point_events
      ADD CONSTRAINT runner_performance_point_events_severity_check
      CHECK (severity IS NULL OR severity IN ('minor', 'moderate', 'serious', 'critical'));
  END IF;
END $$;

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-28-runner-reputation-performance-policy-enforcement')
ON CONFLICT (version) DO NOTHING;

COMMIT;
