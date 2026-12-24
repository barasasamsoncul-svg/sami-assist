BEGIN;

-- A missed-call alert is an in-app event even when the recipient has no
-- ordinary push token or has disabled notification permission. These IDs are
-- deduplication keys across at-least-once call-state queue retries.
ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS source_call_id uuid;

CREATE UNIQUE INDEX IF NOT EXISTS notifications_source_call_id_unique
  ON public.notifications (source_call_id);

ALTER TABLE public.runner_notifications
  ADD COLUMN IF NOT EXISTS source_call_id uuid;

CREATE UNIQUE INDEX IF NOT EXISTS runner_notifications_source_call_id_unique
  ON public.runner_notifications (source_call_id);

COMMIT;
