BEGIN;

CREATE TABLE IF NOT EXISTS public.runner_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  runner_id uuid NOT NULL,

  kind varchar(40) NOT NULL DEFAULT 'message',

  title varchar(160) NOT NULL,

  body varchar(1000) NOT NULL DEFAULT '',

  errand_id uuid,

  runner_job_id uuid,

  source_message_id uuid UNIQUE,

  read_at timestamptz,

  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS runner_notifications_runner_created_idx
  ON public.runner_notifications (
    runner_id,
    created_at DESC
  );

CREATE INDEX IF NOT EXISTS runner_notifications_runner_unread_idx
  ON public.runner_notifications (
    runner_id,
    created_at DESC
  )
  WHERE read_at IS NULL;

COMMIT;