BEGIN;

ALTER TABLE public.errands
  ADD COLUMN IF NOT EXISTS cash_due_amount numeric(12,2) NOT NULL DEFAULT 0
    CHECK (cash_due_amount >= 0),
  ADD COLUMN IF NOT EXISTS cash_due_provider_earning_amount numeric(12,2) NOT NULL DEFAULT 0
    CHECK (cash_due_provider_earning_amount >= 0);

COMMENT ON COLUMN public.errands.cash_due_amount IS
  'Approved active-trip route additions still payable to the Runner in cash at completion; separate from verified M-PESA payment_status.';
COMMENT ON COLUMN public.errands.cash_due_provider_earning_amount IS
  'Runner net earning represented by the cash-due route addition and excluded from in-app wallet credit.';

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-27-customer-route-change-cash-due')
ON CONFLICT (version) DO NOTHING;

COMMIT;
