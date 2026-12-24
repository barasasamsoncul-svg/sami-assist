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
    CHECK (status IN ('pending', 'processing', 'delivered', 'unavailable', 'failed', 'cancelled')),
  caller_name text NOT NULL DEFAULT 'SaMi contact',
  available_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  attempt_count integer NOT NULL DEFAULT 0
    CHECK (attempt_count >= 0),
  last_attempt_at timestamptz,
  delivered_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (call_id, platform)
);

-- Make this migration safe for a database that applied an earlier draft of
-- the communication migration before the invitation outbox was finalized.
ALTER TABLE public.runner_job_voice_call_deliveries
  ADD COLUMN IF NOT EXISTS caller_name text NOT NULL DEFAULT 'SaMi contact',
  ADD COLUMN IF NOT EXISTS available_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS locked_until timestamptz;

ALTER TABLE public.runner_job_voice_call_deliveries
  DROP CONSTRAINT IF EXISTS runner_job_voice_call_deliveries_status_check;

ALTER TABLE public.runner_job_voice_call_deliveries
  ADD CONSTRAINT runner_job_voice_call_deliveries_status_check
  CHECK (status IN ('pending', 'processing', 'delivered', 'unavailable', 'failed', 'cancelled'));

CREATE INDEX IF NOT EXISTS runner_job_voice_call_deliveries_pending_idx
  ON public.runner_job_voice_call_deliveries (status, available_at, updated_at)
  WHERE status IN ('pending', 'processing', 'failed');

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

-- Durable call-state projection. Every state change is inserted in the same
-- Runner transaction as the call update and is retried until both devices'
-- system-call alerts have been reconciled.
CREATE TABLE IF NOT EXISTS public.runner_job_voice_call_state_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id uuid NOT NULL
    REFERENCES public.runner_job_voice_calls(id)
    ON DELETE CASCADE,
  status text NOT NULL
    CHECK (status IN ('active', 'rejected', 'ended', 'missed', 'failed')),
  delivery_status text NOT NULL DEFAULT 'pending'
    CHECK (delivery_status IN ('pending', 'queued', 'processing', 'delivered')),
  attempt_count integer NOT NULL DEFAULT 0
    CHECK (attempt_count >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  last_error text,
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (call_id, status)
);

CREATE INDEX IF NOT EXISTS runner_job_voice_call_state_outbox_pending_idx
  ON public.runner_job_voice_call_state_outbox (delivery_status, available_at, created_at)
  WHERE delivered_at IS NULL;

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-24-runner-communication-reliability')
ON CONFLICT (version) DO NOTHING;

COMMIT;
