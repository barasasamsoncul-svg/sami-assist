BEGIN;

CREATE TABLE IF NOT EXISTS public.customer_identity_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  identity_type text NOT NULL CHECK (identity_type IN ('national_id', 'passport')),
  document_front_key text NOT NULL,
  document_back_key text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'resubmission_required')),
  rejection_reason text,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  reviewed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (identity_type = 'national_id' AND document_back_key IS NOT NULL)
    OR
    (identity_type = 'passport' AND document_back_key IS NULL)
  ),
  CHECK (
    (status = 'pending' AND reviewed_at IS NULL AND reviewed_by IS NULL)
    OR
    (status <> 'pending' AND reviewed_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS customer_identity_submissions_customer_latest_idx
  ON public.customer_identity_submissions (customer_id, submitted_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS customer_identity_submissions_review_queue_idx
  ON public.customer_identity_submissions (status, submitted_at ASC)
  WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS public.customer_identity_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id uuid NOT NULL REFERENCES public.customer_identity_submissions(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  admin_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  previous_status text NOT NULL
    CHECK (previous_status IN ('pending', 'approved', 'rejected', 'resubmission_required')),
  new_status text NOT NULL
    CHECK (new_status IN ('approved', 'rejected', 'resubmission_required')),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (new_status = 'approved' AND reason IS NULL)
    OR
    (new_status IN ('rejected', 'resubmission_required') AND length(trim(COALESCE(reason, ''))) >= 10)
  )
);

CREATE INDEX IF NOT EXISTS customer_identity_reviews_submission_idx
  ON public.customer_identity_reviews (submission_id, created_at DESC);

COMMIT;
