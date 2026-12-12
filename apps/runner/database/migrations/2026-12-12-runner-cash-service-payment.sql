-- SaMi Errands: allow authenticated SaMi Runners to record
-- cash service-fee collections against customer errands.

BEGIN;

ALTER TABLE public.payment_records
  ALTER COLUMN recorded_by DROP NOT NULL;

ALTER TABLE public.payment_records
  ADD COLUMN IF NOT EXISTS runner_ref text;

ALTER TABLE public.payment_records
  DROP CONSTRAINT IF EXISTS payment_records_recorder_or_runner_check;

ALTER TABLE public.payment_records
  ADD CONSTRAINT payment_records_recorder_or_runner_check
  CHECK (
    (
      recorded_by IS NOT NULL
      AND runner_ref IS NULL
    )
    OR
    (
      recorded_by IS NULL
      AND NULLIF(BTRIM(runner_ref), '') IS NOT NULL
    )
  );

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-12-runner-cash-service-payment')
ON CONFLICT (version) DO NOTHING;

COMMIT;