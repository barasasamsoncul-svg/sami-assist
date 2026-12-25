BEGIN;

-- The Runner advances one delivery waypoint at a time. Stops remain canonical
-- in the Customer database; this index records the next stop to visit.
ALTER TABLE public.runner_jobs
  ADD COLUMN IF NOT EXISTS route_stop_index integer NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'runner_jobs_route_stop_index_check'
      AND conrelid = 'public.runner_jobs'::regclass
  ) THEN
    ALTER TABLE public.runner_jobs
      ADD CONSTRAINT runner_jobs_route_stop_index_check
      CHECK (route_stop_index >= 0 AND route_stop_index <= 5);
  END IF;
END $$;

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-25-runner-multi-stop-navigation')
ON CONFLICT (version) DO NOTHING;

COMMIT;
