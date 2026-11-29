
BEGIN;

ALTER TABLE public.runner_jobs
  ADD COLUMN IF NOT EXISTS errand_stage text,
  ADD COLUMN IF NOT EXISTS pickup_arrived_at timestamptz,
  ADD COLUMN IF NOT EXISTS delivery_started_at timestamptz;

-- Preserve active errands created before this staged workflow.
UPDATE public.runner_jobs
SET errand_stage = CASE
  WHEN status = 'in_progress' THEN 'delivery_in_progress'
  ELSE 'accepted'
END
WHERE errand_stage IS NULL;

ALTER TABLE public.runner_jobs
  ALTER COLUMN errand_stage SET DEFAULT 'accepted',
  ALTER COLUMN errand_stage SET NOT NULL;

ALTER TABLE public.runner_jobs
  DROP CONSTRAINT IF EXISTS runner_jobs_errand_stage_check;

ALTER TABLE public.runner_jobs
  ADD CONSTRAINT runner_jobs_errand_stage_check
  CHECK (
    errand_stage IN (
      'accepted',
      'pickup_en_route',
      'pickup_arrived',
      'delivery_in_progress'
    )
  );

CREATE INDEX IF NOT EXISTS runner_jobs_runner_stage_idx
  ON public.runner_jobs(accepted_runner_id, status, errand_stage);

INSERT INTO public.schema_migrations(version)
VALUES ('2026-11-29-runner-pickup-delivery-stages')
ON CONFLICT (version) DO NOTHING;

COMMIT;
