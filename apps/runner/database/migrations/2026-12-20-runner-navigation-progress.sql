-- Persist the Runner's Mapbox navigation ETA and remaining distance.
-- Customer tracking will read this snapshot instead of calculating
-- a separate ETA from the Runner's GPS coordinates.

BEGIN;

CREATE TABLE IF NOT EXISTS public.runner_job_navigation_progress (
  job_id uuid PRIMARY KEY
    REFERENCES public.runner_jobs(id)
    ON DELETE CASCADE,

  runner_id uuid NOT NULL
    REFERENCES public.runner_accounts(id)
    ON DELETE CASCADE,

  navigation_stage text NOT NULL
    CHECK (navigation_stage IN ('pickup', 'delivery')),

  eta_seconds integer NOT NULL
    CHECK (eta_seconds BETWEEN 0 AND 86400),

  distance_remaining_meters integer NOT NULL
    CHECK (distance_remaining_meters BETWEEN 0 AND 1000000),

  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS
  runner_job_navigation_progress_runner_idx
  ON public.runner_job_navigation_progress (
    runner_id,
    updated_at DESC
  );

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-20-runner-navigation-progress')
ON CONFLICT (version) DO NOTHING;

COMMIT;