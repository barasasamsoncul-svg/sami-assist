BEGIN;

CREATE TABLE IF NOT EXISTS public.runner_verified_issue_reputation_policy (
  severity text PRIMARY KEY CHECK (severity IN ('minor', 'moderate', 'serious', 'critical')),
  deduction_amount numeric(4,2) NOT NULL CHECK (deduction_amount BETWEEN 0.00 AND 5.00),
  is_active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Seed the current weights as Admin-editable values. Existing rows are preserved.
INSERT INTO public.runner_verified_issue_reputation_policy
  (severity, deduction_amount, is_active)
VALUES
  ('minor', 0.10, true),
  ('moderate', 0.25, true),
  ('serious', 0.50, true),
  ('critical', 1.00, true)
ON CONFLICT (severity) DO NOTHING;

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-29-runner-verified-issue-reputation-policy')
ON CONFLICT (version) DO NOTHING;

COMMIT;
