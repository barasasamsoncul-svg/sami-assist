BEGIN;

-- Keep all existing offer rows. The 2026-12-19 migration has already added
-- dispatch_cycle; remove only the old job/Runner uniqueness constraint so
-- the same Runner can receive a new attempt in a later cycle.
ALTER TABLE public.runner_job_offers
  DROP CONSTRAINT IF EXISTS runner_job_offers_job_id_runner_id_key;

CREATE UNIQUE INDEX IF NOT EXISTS runner_job_offers_cycle_identity_idx
  ON public.runner_job_offers(job_id, runner_id, dispatch_cycle);

CREATE INDEX IF NOT EXISTS runner_job_offers_runner_decisions_recent_idx
  ON public.runner_job_offers(runner_id, created_at DESC, id DESC)
  WHERE offer_status IN ('accepted', 'declined', 'expired');

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-28-runner-dispatch-offer-attempt-history')
ON CONFLICT (version) DO NOTHING;

COMMIT;
