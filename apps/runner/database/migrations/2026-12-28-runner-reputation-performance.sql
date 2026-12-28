BEGIN;

-- A single auditable ledger for non-star reputation deductions.
-- Star feedback remains canonical in runner_service_ratings and
-- runner_customer_ratings; the displayed general rating is their average
-- less the cumulative applied deductions below.
CREATE TABLE IF NOT EXISTS public.runner_reputation_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type text NOT NULL
    CHECK (subject_type IN ('customer', 'runner')),
  subject_ref text NOT NULL,
  event_type text NOT NULL
    CHECK (event_type IN (
      'customer_cancellation',
      'verified_complaint',
      'verified_general_issue',
      'verified_behaviour',
      'admin_adjustment',
      'reversal'
    )),
  severity text
    CHECK (severity IS NULL OR severity IN ('minor', 'moderate', 'serious', 'critical')),
  delta numeric(5,2) NOT NULL
    CHECK (delta BETWEEN -5.00 AND 5.00),
  description text NOT NULL
    CHECK (char_length(trim(description)) BETWEEN 2 AND 1200),
  source_type text NOT NULL,
  source_ref text NOT NULL,
  created_by text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (subject_type, source_type, source_ref)
);

CREATE INDEX IF NOT EXISTS runner_reputation_events_subject_recent_idx
  ON public.runner_reputation_events(subject_type, subject_ref, created_at DESC);

CREATE INDEX IF NOT EXISTS runner_reputation_events_subject_type_idx
  ON public.runner_reputation_events(subject_type, event_type, created_at DESC);


-- Performance tiers are configuration, not hard-coded UI assumptions.
-- Gold's 1,000 point threshold matches the existing Runner Hub progression
-- label. Higher thresholds remain unset until Operations configures them.
CREATE TABLE IF NOT EXISTS public.runner_performance_tiers (
  tier_key text PRIMARY KEY,
  label text NOT NULL
    CHECK (char_length(trim(label)) BETWEEN 2 AND 40),
  sort_order integer NOT NULL UNIQUE CHECK (sort_order >= 0),
  points_required integer
    CHECK (points_required IS NULL OR points_required >= 0),
  maximum_cancellation_rate numeric(5,2) NOT NULL DEFAULT 4.00
    CHECK (maximum_cancellation_rate BETWEEN 0 AND 100),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.runner_performance_tiers
  (tier_key, label, sort_order, points_required, maximum_cancellation_rate)
VALUES
  ('silver', 'Silver', 0, 0, 4.00),
  ('gold', 'Gold', 1, 1000, 4.00),
  ('platinum', 'Platinum', 2, NULL, 4.00),
  ('diamond', 'Diamond', 3, NULL, 4.00)
ON CONFLICT (tier_key) DO NOTHING;


-- Point awards are rules-driven so Operations can tune values without
-- changing application code. No unapproved point value is invented here.
CREATE TABLE IF NOT EXISTS public.runner_performance_point_rules (
  event_type text PRIMARY KEY,
  label text NOT NULL
    CHECK (char_length(trim(label)) BETWEEN 2 AND 100),
  points integer NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.runner_performance_point_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  runner_id uuid NOT NULL
    REFERENCES public.runner_accounts(id) ON DELETE CASCADE,
  job_id uuid
    REFERENCES public.runner_jobs(id) ON DELETE SET NULL,
  event_type text NOT NULL,
  points integer NOT NULL CHECK (points <> 0),
  source_type text NOT NULL,
  source_ref text NOT NULL,
  period_start date NOT NULL,
  description text NOT NULL
    CHECK (char_length(trim(description)) BETWEEN 2 AND 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (runner_id, source_type, source_ref)
);

CREATE INDEX IF NOT EXISTS runner_performance_points_runner_period_idx
  ON public.runner_performance_point_events(runner_id, period_start, created_at DESC);


-- Promotions are recorded once per completed three-month calendar quarter.
CREATE TABLE IF NOT EXISTS public.runner_performance_tier_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  runner_id uuid NOT NULL
    REFERENCES public.runner_accounts(id) ON DELETE CASCADE,
  period_start date NOT NULL,
  period_end date NOT NULL,
  points_earned integer NOT NULL DEFAULT 0,
  cancellation_rate numeric(5,2) NOT NULL DEFAULT 0,
  tier_before_key text REFERENCES public.runner_performance_tiers(tier_key),
  tier_after_key text REFERENCES public.runner_performance_tiers(tier_key),
  promoted boolean NOT NULL DEFAULT false,
  evaluated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (runner_id, period_start),
  CHECK (period_end > period_start)
);

CREATE INDEX IF NOT EXISTS runner_performance_tier_history_runner_idx
  ON public.runner_performance_tier_history(runner_id, period_start DESC);


ALTER TABLE public.runner_job_offers
  ADD COLUMN IF NOT EXISTS runner_acceptance_rate_snapshot numeric(6,2),
  ADD COLUMN IF NOT EXISTS runner_tier_snapshot text,
  ADD COLUMN IF NOT EXISTS runner_performance_points_snapshot integer;

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-28-runner-reputation-performance')
ON CONFLICT (version) DO NOTHING;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sami_runner_app') THEN
    EXECUTE 'GRANT SELECT, INSERT ON TABLE public.runner_reputation_events TO sami_runner_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON TABLE public.runner_performance_tiers TO sami_runner_app';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE ON TABLE public.runner_performance_point_rules TO sami_runner_app';
    EXECUTE 'GRANT SELECT, INSERT ON TABLE public.runner_performance_point_events TO sami_runner_app';
    EXECUTE 'GRANT SELECT, INSERT ON TABLE public.runner_performance_tier_history TO sami_runner_app';
  END IF;
END $$;

COMMIT;
