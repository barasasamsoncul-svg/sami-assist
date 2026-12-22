BEGIN;

CREATE TABLE IF NOT EXISTS public.notification_push_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  account_type text NOT NULL
    CHECK (account_type IN ('customer', 'runner')),

  account_id uuid NOT NULL,

  expo_push_token varchar(255) NOT NULL UNIQUE,

  device_platform text NOT NULL
    CHECK (device_platform IN ('android', 'ios')),

  is_active boolean NOT NULL DEFAULT true,

  last_seen_at timestamptz NOT NULL DEFAULT now(),

  created_at timestamptz NOT NULL DEFAULT now(),

  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS notification_push_devices_account_idx
  ON public.notification_push_devices (
    account_type,
    account_id
  )
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS notification_push_devices_active_idx
  ON public.notification_push_devices (last_seen_at)
  WHERE is_active = true;

COMMIT;