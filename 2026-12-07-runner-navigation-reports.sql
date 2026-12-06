BEGIN;

CREATE TABLE IF NOT EXISTS public.runner_navigation_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  runner_id uuid NOT NULL REFERENCES public.runner_accounts(id) ON DELETE CASCADE,
  job_id uuid REFERENCES public.runner_jobs(id) ON DELETE SET NULL,
  category text NOT NULL CHECK (
    category IN ('accident', 'road_hazard', 'road_closure', 'heavy_traffic')
  ),
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 minutes')
);

CREATE INDEX IF NOT EXISTS runner_navigation_reports_active_idx
  ON public.runner_navigation_reports(expires_at, created_at DESC);

CREATE INDEX IF NOT EXISTS runner_navigation_reports_runner_recent_idx
  ON public.runner_navigation_reports(runner_id, created_at DESC);

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-07-runner-navigation-reports')
ON CONFLICT (version) DO NOTHING;

COMMIT;
