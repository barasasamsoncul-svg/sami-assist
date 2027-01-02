BEGIN;

-- The application checkout, verified settlement and dispatch release are now
-- deployed in this release. This marks both Admin-configurable environments
-- as technically ready, but DOES NOT enable either environment. Admin must
-- explicitly enable Sandbox or Production after credentials and IPN are tested.
UPDATE public.payment_provider_configs
SET checkout_flow_ready_at = COALESCE(checkout_flow_ready_at, now()),
    updated_at = now()
WHERE provider='pesapal';

INSERT INTO public.schema_migrations(version)
VALUES ('2027-01-02-sami-pesapal-checkout-release')
ON CONFLICT (version) DO NOTHING;

COMMIT;
