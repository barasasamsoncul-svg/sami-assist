BEGIN;

CREATE TABLE IF NOT EXISTS public.mpesa_reversal_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  errand_id uuid NOT NULL REFERENCES public.errands(id) ON DELETE CASCADE,
  payment_attempt_id uuid NOT NULL REFERENCES public.payment_attempts(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  original_receipt text NOT NULL,
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','initiating','submitted','succeeded','failed','unknown')),
  originator_conversation_id text UNIQUE,
  conversation_id text,
  request_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  response_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  result_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  submitted_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (payment_attempt_id)
);

CREATE INDEX IF NOT EXISTS mpesa_reversal_outbox_pending_idx
  ON public.mpesa_reversal_outbox(available_at, created_at)
  WHERE status = 'queued';

CREATE INDEX IF NOT EXISTS mpesa_reversal_outbox_errand_idx
  ON public.mpesa_reversal_outbox(errand_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.receipt_email_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  errand_id uuid NOT NULL REFERENCES public.errands(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('completion','manual_resend')),
  idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','processing','sent','failed')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  sent_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (errand_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS receipt_email_outbox_pending_idx
  ON public.receipt_email_outbox(available_at, created_at)
  WHERE status IN ('queued','processing');

CREATE TABLE IF NOT EXISTS public.customer_notification_delivery_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL UNIQUE REFERENCES public.notifications(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  notification_type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','processing','sent','failed')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  delivered_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS customer_notification_delivery_pending_idx
  ON public.customer_notification_delivery_outbox(available_at, created_at)
  WHERE status IN ('queued','processing');

CREATE UNIQUE INDEX IF NOT EXISTS notifications_payment_due_once
  ON public.notifications(user_id, entity_type, entity_id)
  WHERE kind = 'payment_due' AND entity_type = 'errand' AND entity_id IS NOT NULL;

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-26-sami-settlement-receipts')
ON CONFLICT (version) DO NOTHING;

COMMIT;
