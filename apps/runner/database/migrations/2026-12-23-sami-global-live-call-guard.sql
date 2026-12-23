BEGIN;

-- A Customer and a Runner may each participate in only one live SaMi call,
-- even when they try to call from different active errands.
CREATE UNIQUE INDEX IF NOT EXISTS runner_job_voice_calls_one_live_per_customer_idx
  ON public.runner_job_voice_calls (customer_id)
  WHERE status IN ('ringing', 'active');

CREATE UNIQUE INDEX IF NOT EXISTS runner_job_voice_calls_one_live_per_runner_idx
  ON public.runner_job_voice_calls (runner_id)
  WHERE status IN ('ringing', 'active');

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-23-sami-global-live-call-guard')
ON CONFLICT (version) DO NOTHING;

COMMIT;
