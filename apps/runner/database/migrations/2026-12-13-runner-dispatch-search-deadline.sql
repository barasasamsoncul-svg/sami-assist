BEGIN;

ALTER TABLE public.runner_dispatch_state
  ADD COLUMN IF NOT EXISTS search_deadline_at timestamptz;

-- Give existing dispatch records a deadline.
UPDATE public.runner_dispatch_state
SET search_deadline_at =
  COALESCE(last_offer_at, updated_at, now())
  + interval '5 minutes'
WHERE search_deadline_at IS NULL;

ALTER TABLE public.runner_dispatch_state
  ALTER COLUMN search_deadline_at
  SET DEFAULT (now() + interval '5 minutes');

ALTER TABLE public.runner_dispatch_state
  ALTER COLUMN search_deadline_at SET NOT NULL;

CREATE INDEX IF NOT EXISTS runner_dispatch_state_deadline_idx
  ON public.runner_dispatch_state(search_deadline_at)
  WHERE dispatch_status IN ('searching', 'offering');

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-13-runner-dispatch-search-deadline')
ON CONFLICT (version) DO NOTHING;

COMMIT;