BEGIN;

-- Transport pricing is independently configurable for each
-- SaMi errand type and transport option.

CREATE TABLE IF NOT EXISTS public.transport_pricing (
  category text NOT NULL
    CHECK (category IN ('pickup_delivery', 'shopping')),

  transport_type text NOT NULL
    CHECK (transport_type IN ('bicycle', 'motorbike', 'vehicle')),

  base_fare numeric(12,2) NOT NULL DEFAULT 0
    CHECK (base_fare >= 0),

  distance_rate_per_km numeric(12,2) NOT NULL DEFAULT 0
    CHECK (distance_rate_per_km >= 0),

  minimum_fare numeric(12,2) NOT NULL DEFAULT 0
    CHECK (minimum_fare >= 0),

  enabled boolean NOT NULL DEFAULT false,

  updated_at timestamptz NOT NULL DEFAULT now(),

  PRIMARY KEY (category, transport_type)
);

-- Create configuration slots without inventing production prices.
INSERT INTO public.transport_pricing (
  category,
  transport_type
)
VALUES
  ('pickup_delivery', 'bicycle'),
  ('pickup_delivery', 'motorbike'),
  ('pickup_delivery', 'vehicle'),
  ('shopping', 'bicycle'),
  ('shopping', 'motorbike'),
  ('shopping', 'vehicle')
ON CONFLICT (category, transport_type) DO NOTHING;

-- Persist the selected transport and the fare used for the errand.
ALTER TABLE public.errands
  ADD COLUMN IF NOT EXISTS transport_type text;

ALTER TABLE public.errands
  ADD COLUMN IF NOT EXISTS transport_fare_amount numeric(12,2)
    CHECK (
      transport_fare_amount IS NULL
      OR transport_fare_amount >= 0
    );

ALTER TABLE public.errands
  ADD COLUMN IF NOT EXISTS transport_quote_snapshot jsonb
    NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'errands_transport_type_check'
      AND conrelid = 'public.errands'::regclass
  ) THEN
    ALTER TABLE public.errands
      ADD CONSTRAINT errands_transport_type_check
      CHECK (
        transport_type IS NULL
        OR transport_type IN (
          'bicycle',
          'motorbike',
          'vehicle'
        )
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS errands_transport_type_idx
  ON public.errands(transport_type, created_at DESC);

GRANT SELECT, INSERT, UPDATE
  ON public.transport_pricing TO sami_errands_app;

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-15-sami-transport-pricing')
ON CONFLICT (version) DO NOTHING;

COMMIT;