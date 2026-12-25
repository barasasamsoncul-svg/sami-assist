BEGIN;

-- Customer pickup-and-delivery errands may contain up to five intermediate stops.
-- The route is stored as an ordered JSON array of {label, latitude, longitude}.
ALTER TABLE public.errands
  ADD COLUMN IF NOT EXISTS route_stops jsonb NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'errands_route_stops_array_check'
      AND conrelid = 'public.errands'::regclass
  ) THEN
    ALTER TABLE public.errands
      ADD CONSTRAINT errands_route_stops_array_check
      CHECK (
        jsonb_typeof(route_stops) = 'array'
        AND jsonb_array_length(route_stops) <= 5
      );
  END IF;
END $$;

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-25-customer-route-stops')
ON CONFLICT (version) DO NOTHING;

COMMIT;
