BEGIN;

CREATE TABLE IF NOT EXISTS public.customer_runner_dispatch_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  errand_id uuid NOT NULL UNIQUE
    REFERENCES public.errands(id) ON DELETE CASCADE,

  event_type text NOT NULL DEFAULT 'dispatch_requested'
    CHECK (event_type = 'dispatch_requested'),

  payload jsonb NOT NULL DEFAULT '{}'::jsonb,

  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN (
      'pending',
      'processing',
      'delivered',
      'failed'
    )),

  attempt_count integer NOT NULL DEFAULT 0
    CHECK (attempt_count >= 0),

  available_at timestamptz NOT NULL DEFAULT now(),

  locked_until timestamptz,

  last_error text,

  created_at timestamptz NOT NULL DEFAULT now(),

  updated_at timestamptz NOT NULL DEFAULT now(),

  delivered_at timestamptz
);

CREATE INDEX IF NOT EXISTS customer_runner_dispatch_outbox_pending_idx
  ON public.customer_runner_dispatch_outbox (
    available_at,
    created_at
  )
  WHERE status IN ('pending', 'processing');

CREATE INDEX IF NOT EXISTS customer_runner_dispatch_outbox_errand_idx
  ON public.customer_runner_dispatch_outbox(errand_id);

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-13-customer-runner-dispatch-outbox')
ON CONFLICT (version) DO NOTHING;

COMMIT;