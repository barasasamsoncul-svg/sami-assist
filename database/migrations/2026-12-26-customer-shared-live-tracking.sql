BEGIN;

CREATE TABLE IF NOT EXISTS public.errand_live_share_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  errand_id uuid NOT NULL REFERENCES public.errands(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at IS NULL OR expires_at > created_at),
  CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);

CREATE INDEX IF NOT EXISTS errand_live_share_links_errand_created_idx
  ON public.errand_live_share_links(errand_id, created_at DESC);

CREATE INDEX IF NOT EXISTS errand_live_share_links_expiry_idx
  ON public.errand_live_share_links(expires_at)
  WHERE revoked_at IS NULL;

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-26-customer-shared-live-tracking')
ON CONFLICT (version) DO NOTHING;

COMMIT;
