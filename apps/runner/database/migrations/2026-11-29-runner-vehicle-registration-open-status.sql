
-- ============================================================================
-- SaMi Runner: Vehicle Registration Uniqueness for Open Review States
--
-- A normalized vehicle registration is globally unique while its vehicle
-- is pending review, awaiting corrections, or approved.
--
-- Inactive historical vehicles do not reserve a registration globally.
-- A Runner may still reactivate their own saved inactive vehicle through
-- the dedicated reactivation workflow.
--
-- Existing duplicates are reported. No records are deleted or reassigned.
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. VERIFY THE VEHICLE TABLE
-- ============================================================================

DO $$
BEGIN
  IF to_regclass('public.runner_vehicles') IS NULL THEN
    RAISE EXCEPTION
      'Cannot update vehicle registration uniqueness: public.runner_vehicles does not exist.';
  END IF;
END;
$$;


-- ============================================================================
-- 2. CHECK FOR DUPLICATES IN THE STATES THAT WILL BE RESERVED
-- ============================================================================

DO $$
DECLARE
  duplicate_registrations text;
BEGIN
  SELECT string_agg(
    format(
      '%s (records: %s)',
      duplicate.normalized_registration,
      duplicate.vehicle_records
    ),
    E'\n'
  )
  INTO duplicate_registrations
  FROM (
    SELECT
      regexp_replace(
        upper(btrim(vehicle_registration)),
        '[^A-Z0-9]',
        '',
        'g'
      ) AS normalized_registration,

      string_agg(
        format(
          'Runner=%s, Vehicle=%s, Status=%s',
          runner_id::text,
          id::text,
          status
        ),
        E'; '
        ORDER BY created_at, id
      ) AS vehicle_records

    FROM public.runner_vehicles

    WHERE vehicle_registration IS NOT NULL
      AND regexp_replace(
        upper(btrim(vehicle_registration)),
        '[^A-Z0-9]',
        '',
        'g'
      ) <> ''
      AND status IN (
        'pending_review',
        'changes_required',
        'approved'
      )

    GROUP BY
      regexp_replace(
        upper(btrim(vehicle_registration)),
        '[^A-Z0-9]',
        '',
        'g'
      )

    HAVING COUNT(*) > 1
  ) AS duplicate;

  IF duplicate_registrations IS NOT NULL THEN
    RAISE EXCEPTION
      'Cannot create the vehicle registration unique index. Resolve these duplicate active/open registrations first:%',
      E'\n' || duplicate_registrations;
  END IF;
END;
$$;


-- ============================================================================
-- 3. REBUILD THE GLOBAL REGISTRATION UNIQUE INDEX
-- ============================================================================

DROP INDEX IF EXISTS
  public.runner_vehicles_current_registration_uidx;

CREATE UNIQUE INDEX
  runner_vehicles_current_registration_uidx

ON public.runner_vehicles (
  (
    regexp_replace(
      upper(btrim(vehicle_registration)),
      '[^A-Z0-9]',
      '',
      'g'
    )
  )
)

WHERE vehicle_registration IS NOT NULL
  AND regexp_replace(
    upper(btrim(vehicle_registration)),
    '[^A-Z0-9]',
    '',
    'g'
  ) <> ''
  AND status IN (
    'pending_review',
    'changes_required',
    'approved'
  );


-- ============================================================================
-- 4. RECORD MIGRATION
-- ============================================================================

INSERT INTO public.schema_migrations(version)
VALUES ('2026-11-29-runner-vehicle-registration-open-status')
ON CONFLICT (version) DO NOTHING;

COMMIT;
