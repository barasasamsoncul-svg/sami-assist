BEGIN;

-- Preserve a fresh trip GPS fix after the Runner's active live-location row is removed.
-- The public and Customer tracking APIs expose this snapshot only while the
-- corresponding Customer errand is awaiting confirmation or dispute.
CREATE TABLE IF NOT EXISTS public.runner_job_completion_location_snapshots (
  job_id uuid PRIMARY KEY REFERENCES public.runner_jobs(id) ON DELETE CASCADE,
  runner_id uuid NOT NULL REFERENCES public.runner_accounts(id) ON DELETE CASCADE,
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  accuracy_meters double precision CHECK (accuracy_meters IS NULL OR accuracy_meters BETWEEN 0 AND 10000),
  heading_degrees double precision CHECK (heading_degrees IS NULL OR heading_degrees BETWEEN 0 AND 360),
  speed_meters_per_second double precision CHECK (speed_meters_per_second IS NULL OR speed_meters_per_second BETWEEN 0 AND 150),
  captured_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS runner_job_completion_location_snapshots_runner_idx
  ON public.runner_job_completion_location_snapshots(runner_id, captured_at DESC);

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-26-runner-completion-location-snapshots')
ON CONFLICT (version) DO NOTHING;

COMMIT;
