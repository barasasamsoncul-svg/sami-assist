BEGIN;

-- A route proposal remains separate from the live route until every required
-- approval/payment gate is complete. Cash errands never use payment_status='paid'.
ALTER TABLE public.errands
  ADD COLUMN IF NOT EXISTS pending_route_change jsonb;

-- Associate an incremental Daraja STK payment with the route proposal it funds.
ALTER TABLE public.payment_attempts
  ADD COLUMN IF NOT EXISTS route_change_id uuid;

CREATE INDEX IF NOT EXISTS payment_attempts_route_change_idx
  ON public.payment_attempts(route_change_id, status)
  WHERE route_change_id IS NOT NULL;

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-25-customer-route-change-approval')
ON CONFLICT (version) DO NOTHING;

COMMIT;
