
BEGIN;

-- Stop rather than silently assigning a registration that
-- is already held by another current or pending vehicle.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.runner_accounts AS a
    JOIN public.runner_profiles AS p
      ON p.runner_id = a.id
    JOIN public.runner_vehicles AS existing
      ON existing.runner_id <> a.id
     AND existing.status IN ('pending_review', 'approved')
     AND regexp_replace(
       upper(btrim(COALESCE(existing.vehicle_registration, ''))),
       '[^A-Z0-9]',
       '',
       'g'
     ) = regexp_replace(
       upper(btrim(COALESCE(p.vehicle_registration, ''))),
       '[^A-Z0-9]',
       '',
       'g'
     )
    WHERE a.account_status = 'active'
      AND a.verification_status = 'approved'

      AND NOT EXISTS (
        SELECT 1
        FROM public.runner_vehicles AS own
        WHERE own.runner_id = a.id
      )

      AND p.vehicle_type IN (
        'motorcycle', 'car', 'van', 'other'
      )

      AND char_length(
        btrim(COALESCE(p.vehicle_model, ''))
      ) >= 2

      AND (
        (
          p.vehicle_type = 'motorcycle'
          AND regexp_replace(
            upper(btrim(p.vehicle_registration)),
            '[^A-Z0-9]',
            '',
            'g'
          ) ~ '^KM[A-HJ-NP-Z]{2}[0-9]{3}[A-HJ-NP-Z]$'
        )
        OR
        (
          p.vehicle_type IN ('car', 'van', 'other')
          AND regexp_replace(
            upper(btrim(p.vehicle_registration)),
            '[^A-Z0-9]',
            '',
            'g'
          ) ~ '^K[A-HJ-NP-Z]{2}[0-9]{3}[A-HJ-NP-Z]$'
        )
      )
  ) THEN
    RAISE EXCEPTION
      'Vehicle provisioning stopped: an approved Runner registration is already assigned to another Runner.';
  END IF;
END
$$;


-- Recover approved Runners who have no saved vehicle record.
-- Do not overwrite or modify existing vehicle history.
INSERT INTO public.runner_vehicles (
  runner_id,
  vehicle_type,
  vehicle_model,
  vehicle_registration,
  status,
  is_active,
  approved_at,
  created_at,
  updated_at
)
SELECT
  a.id,
  p.vehicle_type,
  NULLIF(btrim(p.vehicle_model), ''),
  NULLIF(btrim(p.vehicle_registration), ''),
  'approved',
  true,
  now(),
  now(),
  now()

FROM public.runner_accounts AS a

JOIN public.runner_profiles AS p
  ON p.runner_id = a.id

WHERE a.account_status = 'active'
  AND a.verification_status = 'approved'

  AND p.vehicle_type IN (
    'bicycle',
    'motorcycle',
    'car',
    'van',
    'other'
  )

  AND NOT EXISTS (
    SELECT 1
    FROM public.runner_vehicles AS existing
    WHERE existing.runner_id = a.id
  )

  AND (
    p.vehicle_type = 'bicycle'

    OR (
      char_length(
        btrim(COALESCE(p.vehicle_model, ''))
      ) >= 2

      AND (
        (
          p.vehicle_type = 'motorcycle'
          AND regexp_replace(
            upper(btrim(p.vehicle_registration)),
            '[^A-Z0-9]',
            '',
            'g'
          ) ~ '^KM[A-HJ-NP-Z]{2}[0-9]{3}[A-HJ-NP-Z]$'
        )
        OR
        (
          p.vehicle_type IN ('car', 'van', 'other')
          AND regexp_replace(
            upper(btrim(p.vehicle_registration)),
            '[^A-Z0-9]',
            '',
            'g'
          ) ~ '^K[A-HJ-NP-Z]{2}[0-9]{3}[A-HJ-NP-Z]$'
        )
      )
    )
  );


INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-19-runner-approved-vehicle-provisioning')
ON CONFLICT (version) DO NOTHING;

COMMIT;
