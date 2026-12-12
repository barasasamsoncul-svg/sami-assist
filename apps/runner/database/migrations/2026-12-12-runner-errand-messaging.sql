-- SaMi Runner errand conversation storage.
-- The Customer and Runner identity stores remain separate. sender_ref is text
-- so either identity can be recorded without cross-database foreign keys.

BEGIN;

CREATE TABLE IF NOT EXISTS public.runner_job_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.runner_jobs(id) ON DELETE CASCADE,
  customer_errand_ref text NOT NULL,
  runner_id uuid NOT NULL REFERENCES public.runner_accounts(id) ON DELETE CASCADE,
  sender_type text NOT NULL
    CHECK (sender_type IN ('customer', 'runner')),
  sender_ref text NOT NULL,
  sender_name text NOT NULL,
  message text NOT NULL
    CHECK (char_length(message) BETWEEN 1 AND 4000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS runner_job_messages_timeline_idx
  ON public.runner_job_messages(job_id, created_at ASC, id ASC);

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-12-runner-errand-messaging')
ON CONFLICT (version) DO NOTHING;

COMMIT;
