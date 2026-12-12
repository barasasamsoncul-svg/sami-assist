BEGIN;

CREATE TABLE IF NOT EXISTS public.runner_customer_rating_reasons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  label text NOT NULL
    CHECK (char_length(trim(label)) BETWEEN 2 AND 100),

  is_active boolean NOT NULL DEFAULT true,

  sort_order integer NOT NULL DEFAULT 0,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS runner_rating_reason_label_unique
  ON public.runner_customer_rating_reasons (lower(trim(label)));

CREATE INDEX IF NOT EXISTS runner_rating_reason_active_order
  ON public.runner_customer_rating_reasons (is_active, sort_order);

INSERT INTO public.runner_customer_rating_reasons
  (label, sort_order)
SELECT seed.label, seed.sort_order
FROM (
  VALUES
    ('Late pickup', 1),
    ('Poor communication', 2),
    ('Unprofessional behaviour', 3),
    ('Did not follow instructions', 4),
    ('Item handling issue', 5)
) AS seed(label, sort_order)
WHERE NOT EXISTS (
  SELECT 1
  FROM public.runner_customer_rating_reasons existing
  WHERE lower(trim(existing.label)) = lower(trim(seed.label))
);

COMMIT;