BEGIN;

-- Stores the Runner assigned to a Customer errand.
-- Runner identity is stored as an opaque reference.
-- Do not use the Runner UUID as errands.provider_id:
-- that column references Customer database users.

CREATE TABLE IF NOT EXISTS public.customer_runner_assignment_projection (
  errand_id uuid PRIMARY KEY
    REFERENCES public.errands(id) ON DELETE CASCADE,

  runner_ref text NOT NULL
    CHECK (length(trim(runner_ref)) BETWEEN 1 AND 128),

  runner_full_name text NOT NULL
    CHECK (length(trim(runner_full_name)) BETWEEN 1 AND 160),

  runner_photo_url text,

  runner_rating_average numeric(4, 2)
    CHECK (
      runner_rating_average IS NULL
      OR runner_rating_average BETWEEN 0 AND 5
    ),

  runner_rating_count integer NOT NULL DEFAULT 0
    CHECK (runner_rating_count >= 0),

  runner_completed_jobs integer NOT NULL DEFAULT 0
    CHECK (runner_completed_jobs >= 0),

  runner_verified boolean NOT NULL DEFAULT false,

  runner_service_area text,

  runner_job_status text NOT NULL
    CHECK (
      runner_job_status IN (
        'accepted',
        'in_progress',
        'completion_submitted',
        'completed',
        'cancelled'
      )
    ),

  runner_errand_stage text NOT NULL
    CHECK (
      runner_errand_stage IN (
        'accepted',
        'pickup_en_route',
        'pickup_arrived',
        'delivery_in_progress',
        'delivery_arrived'
      )
    ),

  runner_accepted_at timestamptz NOT NULL,

  runner_started_at timestamptz,

  runner_pickup_arrived_at timestamptz,

  runner_delivery_started_at timestamptz,

  runner_delivery_arrived_at timestamptz,

  runner_completion_submitted_at timestamptz,

  source_job_updated_at timestamptz NOT NULL,

  source_event_id uuid NOT NULL,

  source_event_type text NOT NULL,

  created_at timestamptz NOT NULL DEFAULT now(),

  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS
  customer_runner_assignment_status_idx
ON public.customer_runner_assignment_projection (
  runner_job_status,
  updated_at DESC
);


-- Records events received from the separate Runner database.
-- source_event_id is the Runner outbox event UUID.
-- This makes integration processing idempotent.

CREATE TABLE IF NOT EXISTS public.customer_runner_integration_inbox (
  source_event_id uuid PRIMARY KEY,

  errand_id uuid NOT NULL
    REFERENCES public.errands(id) ON DELETE CASCADE,

  event_type text NOT NULL,

  payload jsonb NOT NULL
    CHECK (jsonb_typeof(payload) = 'object'),

  source_created_at timestamptz NOT NULL,

  received_at timestamptz NOT NULL DEFAULT now(),

  processed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS
  customer_runner_integration_inbox_errand_idx
ON public.customer_runner_integration_inbox (
  errand_id,
  source_created_at DESC
);


GRANT SELECT, INSERT, UPDATE
ON public.customer_runner_assignment_projection
TO sami_errands_app;

GRANT SELECT, INSERT, UPDATE
ON public.customer_runner_integration_inbox
TO sami_errands_app;


INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-13-customer-runner-assignment-projection')
ON CONFLICT (version) DO NOTHING;

COMMIT;