BEGIN;

ALTER TABLE public.support_tickets
  ALTER COLUMN customer_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS requester_type text NOT NULL DEFAULT 'customer',
  ADD COLUMN IF NOT EXISTS runner_ref text,
  ADD COLUMN IF NOT EXISTS requester_name text,
  ADD COLUMN IF NOT EXISTS runner_tier_snapshot text,
  ADD COLUMN IF NOT EXISTS support_priority smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS support_response_target_minutes integer,
  ADD COLUMN IF NOT EXISTS response_due_at timestamptz,
  ADD COLUMN IF NOT EXISTS first_response_at timestamptz;

ALTER TABLE public.support_tickets
  DROP CONSTRAINT IF EXISTS support_tickets_requester_check,
  ADD CONSTRAINT support_tickets_requester_check
    CHECK (
      (requester_type = 'customer' AND customer_id IS NOT NULL AND runner_ref IS NULL)
      OR
      (requester_type = 'runner' AND customer_id IS NULL AND runner_ref IS NOT NULL)
    ),
  DROP CONSTRAINT IF EXISTS support_tickets_support_priority_check,
  ADD CONSTRAINT support_tickets_support_priority_check
    CHECK (support_priority BETWEEN 0 AND 3),
  DROP CONSTRAINT IF EXISTS support_tickets_support_response_target_check,
  ADD CONSTRAINT support_tickets_support_response_target_check
    CHECK (
      support_response_target_minutes IS NULL
      OR support_response_target_minutes BETWEEN 15 AND 1440
    );

ALTER TABLE public.support_ticket_messages
  DROP CONSTRAINT IF EXISTS support_ticket_messages_sender_role_check,
  ADD CONSTRAINT support_ticket_messages_sender_role_check
    CHECK (sender_role IN ('customer', 'runner', 'admin'));

CREATE INDEX IF NOT EXISTS support_tickets_runner_recent_idx
  ON public.support_tickets(runner_ref, updated_at DESC)
  WHERE requester_type = 'runner';

CREATE INDEX IF NOT EXISTS support_tickets_priority_queue_idx
  ON public.support_tickets(support_priority DESC, response_due_at ASC, updated_at DESC)
  WHERE status IN ('open', 'in_progress', 'waiting_customer');

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-30-runner-priority-support-tickets')
ON CONFLICT (version) DO NOTHING;

COMMIT;
