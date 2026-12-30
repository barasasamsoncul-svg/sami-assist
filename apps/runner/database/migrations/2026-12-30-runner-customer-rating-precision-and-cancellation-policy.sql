BEGIN;

-- Convert only the original shipped defaults to the approved two-decimal
-- Customer reputation scale. Admin-customized policy values are preserved.
UPDATE public.runner_customer_reputation_policy
SET adjustment = CASE policy_key
      WHEN 'rating_1' THEN -0.02
      WHEN 'rating_2' THEN -0.01
      WHEN 'rating_4' THEN 0.01
      WHEN 'rating_5' THEN 0.02
      WHEN 'customer_cancellation' THEN -0.01
      ELSE adjustment
    END,
    updated_at = now()
WHERE (policy_key = 'rating_1' AND adjustment = -0.20)
   OR (policy_key = 'rating_2' AND adjustment = -0.10)
   OR (policy_key = 'rating_4' AND adjustment = 0.10)
   OR (policy_key = 'rating_5' AND adjustment = 0.20)
   OR (policy_key = 'customer_cancellation' AND adjustment = -0.10);

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-30-runner-customer-rating-precision-and-cancellation-policy')
ON CONFLICT (version) DO NOTHING;

COMMIT;
