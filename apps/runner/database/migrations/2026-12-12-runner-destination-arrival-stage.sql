-- SaMi Runner: destination arrival stage and waiting timestamp.
--
-- Target Neon project: SaMi Runner
-- Target branch: main
-- Target database: sami_runner
--
-- Extends the existing pickup/delivery stage workflow.
-- Existing errand records and their current stages are preserved.

BEGIN;

ALTER TABLE public.runner_jobs
  ADD COLUMN IF NOT EXISTS delivery_arrived_at timestamptz;

ALTER TABLE public.runner_jobs
  DROP CONSTRAINT IF EXISTS runner_jobs_errand_stage_check;

ALTER TABLE public.runner_jobs
  ADD CONSTRAINT runner_jobs_errand_stage_check
  CHECK (
    errand_stage IN (
      'accepted',
      'pickup_en_route',
      'pickup_arrived',
      'delivery_in_progress',
      'delivery_arrived'
    )
  );

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-12-runner-destination-arrival-stage')
ON CONFLICT (version) DO NOTHING;

COMMIT;