BEGIN;

-- Correlation key returned to Pesapal as SubmitOrderRequest.id. The checkout
-- phase will create this value before submission and persist the returned
-- order_tracking_id before redirecting the Customer.
ALTER TABLE public.payment_attempts
  ADD COLUMN IF NOT EXISTS provider_merchant_reference text;

CREATE UNIQUE INDEX IF NOT EXISTS payment_attempts_pesapal_merchant_reference_unique
  ON public.payment_attempts(provider_merchant_reference)
  WHERE provider = 'pesapal' AND provider_merchant_reference IS NOT NULL;

-- A provider must not be activated merely because its credentials and IPN are
-- configured. The complete checkout/settlement cut-over must explicitly mark
-- the environment ready in a later phase.
ALTER TABLE public.payment_provider_configs
  ADD COLUMN IF NOT EXISTS checkout_flow_ready_at timestamptz;

-- Phase 2 allowed enablement after credentials/IPN setup. Force any such
-- pre-release configuration off before applying the stricter checkout gate.
WITH disabled AS (
  UPDATE public.payment_provider_configs
  SET enabled = false, updated_at = now()
  WHERE enabled = true AND checkout_flow_ready_at IS NULL
  RETURNING provider, environment
)
INSERT INTO public.payment_provider_config_audit
  (provider, environment, admin_user_id, action, changed_fields, details)
SELECT provider, environment, NULL, 'provider_disabled',
       ARRAY['enabled']::text[],
       '{"reason":"checkout_release_not_ready","migration":"2027-01-02-sami-pesapal-z-ipn-verification"}'::jsonb
FROM disabled;

ALTER TABLE public.payment_provider_configs
  DROP CONSTRAINT IF EXISTS payment_provider_configs_enabled_requires_checkout_ready;

ALTER TABLE public.payment_provider_configs
  ADD CONSTRAINT payment_provider_configs_enabled_requires_checkout_ready
  CHECK (enabled = false OR checkout_flow_ready_at IS NOT NULL);

-- Durable record of each IPN delivery and the server-side status query result.
-- Repeated notifications are intentionally retained as separate rows because
-- the same tracking ID can move from pending to completed or reversed.
CREATE TABLE IF NOT EXISTS public.pesapal_ipn_inbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid REFERENCES public.payment_attempts(id) ON DELETE SET NULL,
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  order_tracking_id text NOT NULL,
  merchant_reference text NOT NULL,
  notification_type text NOT NULL,
  notification_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  verification_status text NOT NULL DEFAULT 'received'
    CHECK (verification_status IN (
      'received',
      'verified_pending',
      'verified_success',
      'verified_failed',
      'verified_reversed',
      'needs_review',
      'retryable_error'
    )),
  provider_status_code smallint
    CHECK (provider_status_code IS NULL OR provider_status_code BETWEEN 0 AND 3),
  provider_status_payload jsonb,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error text,
  received_at timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pesapal_ipn_inbox_tracking_recent_idx
  ON public.pesapal_ipn_inbox(order_tracking_id, received_at DESC);

CREATE INDEX IF NOT EXISTS pesapal_ipn_inbox_review_idx
  ON public.pesapal_ipn_inbox(verification_status, received_at DESC)
  WHERE verification_status IN ('needs_review', 'retryable_error');

CREATE INDEX IF NOT EXISTS pesapal_ipn_inbox_attempt_recent_idx
  ON public.pesapal_ipn_inbox(attempt_id, received_at DESC)
  WHERE attempt_id IS NOT NULL;

INSERT INTO public.schema_migrations(version)
VALUES ('2027-01-02-sami-pesapal-z-ipn-verification')
ON CONFLICT (version) DO NOTHING;

COMMIT;
