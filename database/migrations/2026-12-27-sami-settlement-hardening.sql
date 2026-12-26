BEGIN;

ALTER TABLE public.payment_attempts
  ADD COLUMN IF NOT EXISTS last_status_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS status_check_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS status_check_payload jsonb;

CREATE INDEX IF NOT EXISTS payment_attempts_stk_reconciliation_idx
  ON public.payment_attempts(status, last_status_checked_at, created_at)
  WHERE status IN ('initiating','pending','verification_pending');

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.payment_attempts
    WHERE provider_receipt IS NOT NULL
    GROUP BY provider_receipt
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate M-PESA provider receipts exist; reconcile before applying receipt uniqueness.';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS payment_attempts_provider_receipt_unique
  ON public.payment_attempts(provider_receipt)
  WHERE provider_receipt IS NOT NULL;

ALTER TABLE public.mpesa_reversal_outbox
  ADD COLUMN IF NOT EXISTS idempotency_key text;

UPDATE public.mpesa_reversal_outbox
SET idempotency_key = 'legacy:' || id::text
WHERE idempotency_key IS NULL;

ALTER TABLE public.mpesa_reversal_outbox
  ALTER COLUMN idempotency_key SET NOT NULL;

ALTER TABLE public.mpesa_reversal_outbox
  DROP CONSTRAINT IF EXISTS mpesa_reversal_outbox_payment_attempt_id_key;

CREATE UNIQUE INDEX IF NOT EXISTS mpesa_reversal_outbox_idempotency_unique
  ON public.mpesa_reversal_outbox(idempotency_key);

CREATE UNIQUE INDEX IF NOT EXISTS mpesa_reversal_outbox_conversation_unique
  ON public.mpesa_reversal_outbox(conversation_id)
  WHERE conversation_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.mpesa_reversal_callback_inbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payload_hash char(64) NOT NULL UNIQUE,
  originator_conversation_id text,
  conversation_id text,
  is_timeout boolean NOT NULL DEFAULT false,
  payload jsonb NOT NULL,
  processing_status text NOT NULL DEFAULT 'pending'
    CHECK (processing_status IN ('pending','matched','needs_review')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  matched_reversal_id uuid REFERENCES public.mpesa_reversal_outbox(id) ON DELETE SET NULL,
  matched_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS mpesa_reversal_callback_inbox_pending_idx
  ON public.mpesa_reversal_callback_inbox(available_at, created_at)
  WHERE processing_status = 'pending';

CREATE TABLE IF NOT EXISTS public.runner_job_payout_sync_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  errand_id uuid NOT NULL UNIQUE REFERENCES public.errands(id) ON DELETE CASCADE,
  payout_amount numeric(12,2) NOT NULL CHECK (payout_amount >= 0),
  currency char(3) NOT NULL DEFAULT 'KES',
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','processing','delivered','failed')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  synced_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS runner_job_payout_sync_pending_idx
  ON public.runner_job_payout_sync_outbox(available_at, created_at)
  WHERE status IN ('queued','processing');

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-27-sami-settlement-hardening')
ON CONFLICT (version) DO NOTHING;

COMMIT;
