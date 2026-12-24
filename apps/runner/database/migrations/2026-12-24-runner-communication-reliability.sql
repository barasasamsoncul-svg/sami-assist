BEGIN;

-- Message submissions are idempotent across client retries and cross-database
-- inbox failures. Legacy rows remain valid with a NULL client_message_id.
ALTER TABLE public.runner_job_messages
  ADD COLUMN IF NOT EXISTS client_message_id text;

CREATE UNIQUE INDEX IF NOT EXISTS runner_job_messages_client_request_unique
  ON public.runner_job_messages (
    job_id,
    sender_type,
    sender_ref,
    client_message_id
  )
  WHERE client_message_id IS NOT NULL;

-- The invitation queue is at-least-once. This table records delivery per
-- platform so a retry only resends a channel that has not been accepted.
CREATE TABLE IF NOT EXISTS public.runner_job_voice_call_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id uuid NOT NULL
    REFERENCES public.runner_job_voice_calls(id)
    ON DELETE CASCADE,
  platform text NOT NULL
    CHECK (platform IN ('android', 'ios')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'delivered', 'unavailable', 'failed', 'cancelled')),
  attempt_count integer NOT NULL DEFAULT 0
    CHECK (attempt_count >= 0),
  last_attempt_at timestamptz,
  delivered_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (call_id, platform)
);

CREATE INDEX IF NOT EXISTS runner_job_voice_call_deliveries_pending_idx
  ON public.runner_job_voice_call_deliveries (status, updated_at)
  WHERE status IN ('pending', 'failed');

-- Every committed chat message gets a durable notification outbox row in the
-- same SQL statement as the message insert. Queue publication can be recovered
-- independently if the application process stops between the two operations.
CREATE TABLE IF NOT EXISTS public.runner_job_message_notification_outbox (
  message_id uuid PRIMARY KEY
    REFERENCES public.runner_job_messages(id)
    ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'queued', 'processing', 'delivered')),
  attempt_count integer NOT NULL DEFAULT 0
    CHECK (attempt_count >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  last_error text,
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS runner_job_message_notification_outbox_pending_idx
  ON public.runner_job_message_notification_outbox (status, available_at, created_at)
  WHERE delivered_at IS NULL;

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-24-runner-communication-reliability')
ON CONFLICT (version) DO NOTHING;

COMMIT;
