BEGIN;

-- Customer identity is represented by the Customer profile photo.
-- The temporary document-based identity workflow is no longer used.
-- Drop its tables only when no submissions exist, so a migration never
-- destroys already-submitted private documents or their audit records.
DO $$
DECLARE
  has_submissions boolean := false;
BEGIN
  IF to_regclass('public.customer_identity_submissions') IS NOT NULL THEN
    EXECUTE
      'SELECT EXISTS (SELECT 1 FROM public.customer_identity_submissions)'
      INTO has_submissions;
  END IF;

  IF NOT has_submissions THEN
    DROP TABLE IF EXISTS public.customer_identity_reviews;
    DROP TABLE IF EXISTS public.customer_identity_submissions;
  ELSE
    RAISE NOTICE
      'Existing Customer identity document submissions were retained to preserve their records and private R2 objects.';
  END IF;
END;
$$;

COMMIT;
