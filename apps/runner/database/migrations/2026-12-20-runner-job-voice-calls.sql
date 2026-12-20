
-- SaMi Customer <-> Runner voice call sessions and WebRTC signalling.
-- Customer identities are stored as text references because the Customer
-- and Runner identity databases are separate.

BEGIN;

CREATE TABLE IF NOT EXISTS public.runner_job_voice_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  job_id uuid NOT NULL
    REFERENCES public.runner_jobs(id)
    ON DELETE CASCADE,

  customer_errand_ref text NOT NULL,

  customer_id text NOT NULL,

  runner_id uuid NOT NULL
    REFERENCES public.runner_accounts(id)
    ON DELETE CASCADE,

  caller_type text NOT NULL
    CHECK (caller_type IN ('customer', 'runner')),

  caller_ref text NOT NULL,

  callee_type text NOT NULL
    CHECK (callee_type IN ('customer', 'runner')),

  callee_ref text NOT NULL,

  status text NOT NULL DEFAULT 'ringing'
    CHECK (status IN (
      'ringing',
      'active',
      'rejected',
      'ended',
      'missed',
      'failed'
    )),

  created_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz,
  ended_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT runner_job_voice_call_participants_check
    CHECK (
      (caller_type = 'customer' AND callee_type = 'runner')
      OR
      (caller_type = 'runner' AND callee_type = 'customer')
    ),

  CONSTRAINT runner_job_voice_call_distinct_participants_check
    CHECK (caller_ref <> callee_ref)
);

-- Only one ringing or active call can exist for an errand at a time.
CREATE UNIQUE INDEX IF NOT EXISTS
  runner_job_voice_calls_one_live_per_job_idx
  ON public.runner_job_voice_calls(job_id)
  WHERE status IN ('ringing', 'active');

CREATE INDEX IF NOT EXISTS
  runner_job_voice_calls_customer_lookup_idx
  ON public.runner_job_voice_calls(customer_id, created_at DESC);

CREATE INDEX IF NOT EXISTS
  runner_job_voice_calls_runner_lookup_idx
  ON public.runner_job_voice_calls(runner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.runner_job_voice_signals (
  id bigserial PRIMARY KEY,

  call_id uuid NOT NULL
    REFERENCES public.runner_job_voice_calls(id)
    ON DELETE CASCADE,

  from_type text NOT NULL
    CHECK (from_type IN ('customer', 'runner')),

  from_ref text NOT NULL,

  signal_type text NOT NULL
    CHECK (signal_type IN (
      'offer',
      'answer',
      'ice_candidate'
    )),

  payload jsonb NOT NULL
    CHECK (jsonb_typeof(payload) = 'object')
    CHECK (octet_length(payload::text) <= 12000),

  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS
  runner_job_voice_signals_timeline_idx
  ON public.runner_job_voice_signals(call_id, id ASC);

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-20-runner-job-voice-calls')
ON CONFLICT (version) DO NOTHING;

COMMIT;
