BEGIN;

-- Identify each five-minute search cycle for an errand.
ALTER TABLE public.runner_dispatch_state
  ADD COLUMN IF NOT EXISTS dispatch_cycle integer
  NOT NULL DEFAULT 1
  CHECK (dispatch_cycle >= 1);

-- Record the cycle in which each Runner was last offered this errand.
ALTER TABLE public.runner_job_offers
  ADD COLUMN IF NOT EXISTS dispatch_cycle integer
  NOT NULL DEFAULT 1
  CHECK (dispatch_cycle >= 1);

-- Support checking whether a Runner has already been approached
-- during the current dispatch cycle.
CREATE INDEX IF NOT EXISTS runner_job_offers_dispatch_cycle_idx
  ON public.runner_job_offers (
    job_id,
    dispatch_cycle,
    runner_id
  );

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-19-runner-dispatch-cycles')
ON CONFLICT (version) DO NOTHING;

COMMIT;