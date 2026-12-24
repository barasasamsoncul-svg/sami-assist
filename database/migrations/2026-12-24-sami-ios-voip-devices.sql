BEGIN;

CREATE TABLE IF NOT EXISTS public.voip_push_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_type text NOT NULL
    CHECK (account_type IN ('customer', 'runner')),
  account_id uuid NOT NULL,
  voip_token varchar(512) NOT NULL UNIQUE
    CHECK (voip_token ~ '^[A-Fa-f0-9]{64,512}$'),
  app_bundle_id text NOT NULL
    CHECK (app_bundle_id IN ('com.sami.errands', 'com.sami.runner')),
  apns_environment text NOT NULL
    CHECK (apns_environment IN ('sandbox', 'production')),
  is_active boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS voip_push_devices_account_idx
  ON public.voip_push_devices (account_type, account_id, last_seen_at DESC)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS voip_push_devices_active_environment_idx
  ON public.voip_push_devices (apns_environment, app_bundle_id)
  WHERE is_active = true;

COMMIT;
