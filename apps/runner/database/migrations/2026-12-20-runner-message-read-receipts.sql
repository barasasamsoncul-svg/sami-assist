BEGIN;

ALTER TABLE public.runner_job_messages
  ADD COLUMN IF NOT EXISTS customer_read_at timestamptz;

CREATE INDEX IF NOT EXISTS runner_job_messages_customer_unread_idx
  ON public.runner_job_messages (job_id, created_at ASC)
  WHERE sender_type = 'runner'
    AND customer_read_at IS NULL;

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-20-runner-message-read-receipts')
ON CONFLICT (version) DO NOTHING;

COMMIT;