BEGIN;

CREATE TABLE IF NOT EXISTS public.runner_wallet_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  runner_id uuid NOT NULL REFERENCES public.runner_accounts(id) ON DELETE CASCADE,
  job_id uuid NOT NULL REFERENCES public.runner_jobs(id) ON DELETE RESTRICT,
  customer_errand_ref text NOT NULL,
  transaction_type text NOT NULL DEFAULT 'service_earning'
    CHECK (transaction_type = 'service_earning'),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  currency char(3) NOT NULL DEFAULT 'KES',
  description text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, transaction_type)
);

CREATE INDEX IF NOT EXISTS runner_wallet_transactions_runner_created_idx
  ON public.runner_wallet_transactions(runner_id, created_at DESC);

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-26-runner-wallet-ledger')
ON CONFLICT (version) DO NOTHING;

COMMIT;
