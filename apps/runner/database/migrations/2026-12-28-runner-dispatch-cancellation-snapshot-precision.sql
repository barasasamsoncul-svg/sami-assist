BEGIN;

-- Snapshot values are percentage points, so numeric(7,4) is needed to store
-- the full 0.0000..100.0000 range without PostgreSQL numeric overflow.
ALTER TABLE public.runner_job_offers
  ALTER COLUMN runner_cancellation_rate_snapshot TYPE numeric(7,4);

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-28-runner-dispatch-cancellation-snapshot-precision')
ON CONFLICT (version) DO NOTHING;

COMMIT;
