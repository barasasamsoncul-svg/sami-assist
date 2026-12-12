
BEGIN;

-- Tracks the automatic dispatch lifecycle for each Runner job.
CREATE TABLE IF NOT EXISTS public.runner_dispatch_state (
  job_id uuid PRIMARY KEY
    REFERENCES public.runner_jobs(id) ON DELETE CASCADE,

  dispatch_status text NOT NULL DEFAULT 'searching'
    CHECK (
      dispatch_status IN (
        'searching',
        'offering',
        'accepted',
        'exhausted',
        'cancelled'
      )
    ),

  current_runner_id uuid
    REFERENCES public.runner_accounts(id) ON DELETE SET NULL,

  attempt_count integer NOT NULL DEFAULT 0
    CHECK (attempt_count >= 0),

  last_offer_at timestamptz,
  next_attempt_at timestamptz,
  accepted_at timestamptz,
  exhausted_at timestamptz,

  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS runner_dispatch_state_due_idx
  ON public.runner_dispatch_state(
    dispatch_status,
    next_attempt_at
  );


-- Customer-to-Runner ratings.
-- This is separate from Runners rating their customers.
CREATE TABLE IF NOT EXISTS public.runner_service_ratings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  job_id uuid NOT NULL UNIQUE
    REFERENCES public.runner_jobs(id) ON DELETE CASCADE,

  customer_errand_ref text NOT NULL,

  runner_id uuid NOT NULL
    REFERENCES public.runner_accounts(id) ON DELETE CASCADE,

  customer_ref text NOT NULL,

  score smallint NOT NULL
    CHECK (score BETWEEN 1 AND 5),

  comment text
    CHECK (
      comment IS NULL OR char_length(comment) <= 1200
    ),

  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS runner_service_ratings_runner_idx
  ON public.runner_service_ratings(
    runner_id,
    created_at DESC
  );


-- Records cancellations and their responsible party.
CREATE TABLE IF NOT EXISTS public.runner_job_cancellations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  job_id uuid NOT NULL
    REFERENCES public.runner_jobs(id) ON DELETE CASCADE,

  customer_errand_ref text NOT NULL,

  runner_id uuid
    REFERENCES public.runner_accounts(id) ON DELETE SET NULL,

  cancelled_by text NOT NULL
    CHECK (
      cancelled_by IN (
        'runner',
        'customer',
        'system',
        'admin'
      )
    ),

  cancellation_stage text NOT NULL
    CHECK (
      cancellation_stage IN (
        'offered',
        'accepted',
        'in_progress',
        'completion_submitted'
      )
    ),

  reason_code text NOT NULL,
  reason text,

  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS runner_job_cancellations_runner_idx
  ON public.runner_job_cancellations(
    runner_id,
    created_at DESC
  );


-- Store the candidate's selection metrics at offer time.
-- This helps explain why a Runner received a particular offer.
ALTER TABLE public.runner_job_offers
  ADD COLUMN IF NOT EXISTS distance_to_pickup_meters numeric(12,2);

ALTER TABLE public.runner_job_offers
  ADD COLUMN IF NOT EXISTS runner_rating_snapshot numeric(4,2);

ALTER TABLE public.runner_job_offers
  ADD COLUMN IF NOT EXISTS runner_cancellation_rate_snapshot numeric(6,4);

ALTER TABLE public.runner_job_offers
  ADD COLUMN IF NOT EXISTS dispatch_rank integer;


INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-13-runner-automatic-dispatch-foundation')
ON CONFLICT (version) DO NOTHING;

COMMIT;
