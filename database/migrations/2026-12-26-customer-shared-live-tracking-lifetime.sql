BEGIN;

ALTER TABLE public.errand_live_share_links
  ALTER COLUMN expires_at DROP NOT NULL;

UPDATE public.errand_live_share_links AS s
SET expires_at = NULL,
    revoked_at = NULL
FROM public.errands AS e
WHERE e.id = s.errand_id
  AND e.status IN ('assigned', 'accepted', 'in_progress', 'completion_submitted');

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-26-customer-shared-live-tracking-lifetime')
ON CONFLICT (version) DO NOTHING;

COMMIT;
