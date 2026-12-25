BEGIN;

-- A route proposal remains separate from the live route until every required
-- approval/payment gate is complete. Cash errands never use payment_status='paid'.
ALTER TABLE public.errands
  ADD COLUMN IF NOT EXISTS pending_route_change jsonb;

-- Associate an incremental Daraja STK payment with the route proposal it funds.
ALTER TABLE public.payment_attempts
  ADD COLUMN IF NOT EXISTS route_change_id uuid;

-- Cash collection is reconciled in payment_records. Errand-level paid status
-- is reserved for verified in-app M-PESA payments only.
UPDATE public.errands
SET payment_status = 'unpaid',
    paid_at = NULL
WHERE service_payment_method = 'cash'
  AND payment_status = 'paid';

CREATE INDEX IF NOT EXISTS payment_attempts_route_change_idx
  ON public.payment_attempts(route_change_id, status)
  WHERE route_change_id IS NOT NULL;

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-25-customer-route-change-approval')
ON CONFLICT (version) DO NOTHING;

COMMIT;
