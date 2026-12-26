BEGIN;

ALTER TABLE public.runner_service_ratings
  ADD COLUMN IF NOT EXISTS reason text
    CHECK (reason IS NULL OR char_length(trim(reason)) BETWEEN 2 AND 100);

CREATE TABLE IF NOT EXISTS public.runner_service_rating_reasons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label text NOT NULL
    CHECK (char_length(trim(label)) BETWEEN 2 AND 100),
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS runner_service_rating_reason_label_unique
  ON public.runner_service_rating_reasons (lower(trim(label)));

CREATE INDEX IF NOT EXISTS runner_service_rating_reason_active_order
  ON public.runner_service_rating_reasons (is_active, sort_order);

INSERT INTO public.runner_service_rating_reasons (label, sort_order)
SELECT seed.label, seed.sort_order
FROM (
  VALUES
    ('Arrived late', 1),
    ('Poor communication', 2),
    ('Unprofessional behaviour', 3),
    ('Did not follow instructions', 4),
    ('Item handling issue', 5),
    ('Unsafe conduct', 6),
    ('Item damaged', 7)
) AS seed(label, sort_order)
WHERE NOT EXISTS (
  SELECT 1
  FROM public.runner_service_rating_reasons existing
  WHERE lower(trim(existing.label)) = lower(trim(seed.label))
);

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-26-runner-service-rating-reasons')
ON CONFLICT (version) DO NOTHING;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'sami_runner_app'
  ) THEN
    EXECUTE 'GRANT SELECT ON TABLE public.runner_service_rating_reasons TO sami_runner_app';
  END IF;
END $$;

COMMIT;
