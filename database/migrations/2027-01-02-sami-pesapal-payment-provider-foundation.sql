BEGIN;

-- SaMi payment provider foundation.
-- Existing M-PESA rows and their Daraja identifiers remain untouched.
-- New Pesapal payments use provider_order_tracking_id and the provider snapshot
-- columns below. The legacy errands.service_payment_method value "in_app"
-- continues to mean a prepaid online payment; it is intentionally not renamed.

ALTER TABLE public.payment_attempts
  DROP CONSTRAINT IF EXISTS payment_attempts_provider_check;

ALTER TABLE public.payment_attempts
  ADD CONSTRAINT payment_attempts_provider_check
  CHECK (provider IN ('mpesa', 'pesapal'));

ALTER TABLE public.payment_attempts
  ALTER COLUMN phone_number DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS currency char(3) NOT NULL DEFAULT 'KES',
  ADD COLUMN IF NOT EXISTS provider_environment text,
  ADD COLUMN IF NOT EXISTS provider_config_version bigint,
  ADD COLUMN IF NOT EXISTS provider_order_tracking_id text,
  ADD COLUMN IF NOT EXISTS provider_confirmation_code text,
  ADD COLUMN IF NOT EXISTS provider_payment_method text,
  ADD COLUMN IF NOT EXISTS provider_payment_account text,
  ADD COLUMN IF NOT EXISTS provider_ipn_notification_id text,
  ADD COLUMN IF NOT EXISTS provider_status_code smallint;

ALTER TABLE public.payment_attempts
  DROP CONSTRAINT IF EXISTS payment_attempts_provider_environment_check,
  ADD CONSTRAINT payment_attempts_provider_environment_check
    CHECK (
      provider_environment IS NULL
      OR provider_environment IN ('sandbox', 'production')
    ),
  DROP CONSTRAINT IF EXISTS payment_attempts_provider_status_code_check,
  ADD CONSTRAINT payment_attempts_provider_status_code_check
    CHECK (provider_status_code IS NULL OR provider_status_code BETWEEN 0 AND 3);

CREATE UNIQUE INDEX IF NOT EXISTS payment_attempts_pesapal_order_tracking_unique
  ON public.payment_attempts(provider_order_tracking_id)
  WHERE provider = 'pesapal' AND provider_order_tracking_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS payment_attempts_pesapal_confirmation_unique
  ON public.payment_attempts(provider_confirmation_code)
  WHERE provider = 'pesapal' AND provider_confirmation_code IS NOT NULL;

CREATE INDEX IF NOT EXISTS payment_attempts_pesapal_pending_idx
  ON public.payment_attempts(provider_environment, created_at)
  WHERE provider = 'pesapal'
    AND status IN ('initiating', 'pending', 'verification_pending');

-- One independently configured Pesapal account per environment.
-- Credentials are AES-256-GCM envelopes, never plaintext.
CREATE TABLE IF NOT EXISTS public.payment_provider_configs (
  provider text NOT NULL CHECK (provider = 'pesapal'),
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  enabled boolean NOT NULL DEFAULT false,
  consumer_key_ciphertext text,
  consumer_secret_ciphertext text,
  encryption_key_version text,
  ipn_id text,
  ipn_url text,
  ipn_notification_type text NOT NULL DEFAULT 'GET'
    CHECK (ipn_notification_type IN ('GET', 'POST')),
  config_version bigint NOT NULL DEFAULT 1 CHECK (config_version > 0),
  credentials_tested_at timestamptz,
  ipn_registered_at timestamptz,
  last_test_status text NOT NULL DEFAULT 'not_tested'
    CHECK (last_test_status IN ('not_tested', 'succeeded', 'failed')),
  last_test_message text,
  updated_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, environment),
  CHECK (
    enabled = false
    OR (
      NULLIF(BTRIM(consumer_key_ciphertext), '') IS NOT NULL
      AND NULLIF(BTRIM(consumer_secret_ciphertext), '') IS NOT NULL
      AND NULLIF(BTRIM(encryption_key_version), '') IS NOT NULL
      AND NULLIF(BTRIM(ipn_id), '') IS NOT NULL
      AND NULLIF(BTRIM(ipn_url), '') IS NOT NULL
      AND credentials_tested_at IS NOT NULL
      AND ipn_registered_at IS NOT NULL
    )
  )
);

CREATE TABLE IF NOT EXISTS public.payment_provider_config_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (provider = 'pesapal'),
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  admin_user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (
    action IN (
      'credentials_saved',
      'connection_tested',
      'ipn_registered',
      'provider_enabled',
      'provider_disabled'
    )
  ),
  changed_fields text[] NOT NULL DEFAULT ARRAY[]::text[],
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payment_provider_config_audit_recent_idx
  ON public.payment_provider_config_audit(provider, environment, created_at DESC);

-- One customer preference is shared by Personal and Business requests for now.
-- The current app has a transient accountMode toggle, not persistent workspaces.
-- "in_app" remains the stored online-payment value for compatibility with the
-- existing errand lifecycle; the UI will call this "Online payment".
CREATE TABLE IF NOT EXISTS public.customer_payment_preferences (
  customer_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  default_method text NOT NULL DEFAULT 'cash'
    CHECK (default_method IN ('cash', 'in_app')),
  preferred_phone text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (preferred_phone IS NULL OR length(BTRIM(preferred_phone)) BETWEEN 7 AND 20)
);

INSERT INTO public.schema_migrations(version)
VALUES ('2027-01-02-sami-pesapal-payment-provider-foundation')
ON CONFLICT (version) DO NOTHING;

COMMIT;
