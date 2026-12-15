BEGIN;

-- Runner jobs must retain the transport requested by the customer.
-- NULL remains permitted for historical jobs.

ALTER TABLE public.runner_jobs
  ADD COLUMN IF NOT EXISTS transport_type text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'runner_jobs_transport_type_check'
      AND conrelid = 'public.runner_jobs'::regclass
  ) THEN
    ALTER TABLE public.runner_jobs
      ADD CONSTRAINT runner_jobs_transport_type_check
      CHECK (
        transport_type IS NULL
        OR transport_type IN (
          'bicycle',
          'motorbike',
          'vehicle'
        )
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS runner_jobs_transport_status_idx
  ON public.runner_jobs(transport_type, status);

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-15-runner-transport-selection')
ON CONFLICT (version) DO NOTHING;

COMMIT;