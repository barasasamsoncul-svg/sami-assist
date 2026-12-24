BEGIN;

-- Link each Customer inbox entry to its originating Runner-database message.
-- The source is intentionally not a foreign key because messages and inboxes
-- are stored in separate databases.
ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS source_message_id uuid;

-- Multiple legacy notifications may have no source message; each message UUID
-- can produce only one inbox notification.
CREATE UNIQUE INDEX IF NOT EXISTS notifications_source_message_id_unique
  ON public.notifications (source_message_id);

COMMIT;
