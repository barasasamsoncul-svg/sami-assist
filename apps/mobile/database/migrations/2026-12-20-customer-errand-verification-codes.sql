
BEGIN;

CREATE TABLE IF NOT EXISTS public.customer_errand_verification_codes (
  errand_id uuid PRIMARY KEY
    REFERENCES public.errands(id) ON DELETE CASCADE,

  -- Hashed for verification; encrypted values are used
  -- only when the Customer needs to view the active code.
  pickup_code_hash char(64) NOT NULL,
  pickup_code_encrypted text NOT NULL,
  pickup_code_iv char(24) NOT NULL,
  pickup_code_auth_tag char(32) NOT NULL,

  dropoff_code_hash char(64) NOT NULL,
  dropoff_code_encrypted text NOT NULL,
  dropoff_code_iv char(24) NOT NULL,
  dropoff_code_auth_tag char(32) NOT NULL,

  pickup_verified_at timestamptz,
  pickup_verified_runner_ref text,

  dropoff_verified_at timestamptz,
  dropoff_verified_runner_ref text,

  pickup_failed_attempts smallint NOT NULL DEFAULT 0
    CHECK (pickup_failed_attempts >= 0),

  pickup_locked_until timestamptz,

  dropoff_failed_attempts smallint NOT NULL DEFAULT 0
    CHECK (dropoff_failed_attempts >= 0),

  dropoff_locked_until timestamptz,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT pickup_verification_identity_check
    CHECK (
      (pickup_verified_at IS NULL) =
      (pickup_verified_runner_ref IS NULL)
    ),

  CONSTRAINT dropoff_verification_identity_check
    CHECK (
      (dropoff_verified_at IS NULL) =
      (dropoff_verified_runner_ref IS NULL)
    )
);

GRANT SELECT, INSERT, UPDATE
ON public.customer_errand_verification_codes
TO sami_errands_app;

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-20-customer-errand-verification-codes')
ON CONFLICT (version) DO NOTHING;

COMMIT;
