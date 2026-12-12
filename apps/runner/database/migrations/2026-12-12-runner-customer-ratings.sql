-- SaMi Runner customer feedback storage
-- Runner identity remains isolated from the Customer database.

BEGIN;

CREATE TABLE IF NOT EXISTS public.runner_customer_ratings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  job_id uuid NOT NULL UNIQUE
    REFERENCES public.runner_jobs(id) ON DELETE CASCADE,

  customer_errand_ref text NOT NULL,

  runner_id uuid NOT NULL
    REFERENCES public.runner_accounts(id) ON DELETE CASCADE,

  score smallint NOT NULL
    CHECK (score BETWEEN 1 AND 5),

  reason text,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT runner_customer_rating_reason_check
    CHECK (
      (
        score <= 3
        AND reason IS NOT NULL
        AND char_length(trim(reason)) BETWEEN 1 AND 160
      )
      OR
      (
        score >= 4
        AND reason IS NULL
      )
    )
);

CREATE INDEX IF NOT EXISTS runner_customer_ratings_customer_idx
  ON public.runner_customer_ratings(customer_errand_ref, created_at DESC);

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-12-runner-customer-ratings')
ON CONFLICT (version) DO NOTHING;

COMMIT;