-- SaMi Errands PostgreSQL schema.
-- Customer-facing service fees and seller/goods costs are separate by design.
-- Safe for initial install and repeatable additive upgrades.

CREATE TABLE IF NOT EXISTS users (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 full_name text NOT NULL CHECK(length(trim(full_name)) BETWEEN 2 AND 120),
 email text NOT NULL, phone text, password_hash text,
 role text NOT NULL CHECK(role IN ('customer','provider','admin')),
 is_active boolean NOT NULL DEFAULT true, email_verified_at timestamptz, phone_verified_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS auth_otp_challenges (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 purpose text NOT NULL CHECK (purpose IN ('register', 'login')),
 channel text NOT NULL CHECK (channel IN ('sms', 'whatsapp', 'email')),
 destination text NOT NULL CHECK (length(trim(destination)) BETWEEN 3 AND 320),
 email text NOT NULL CHECK (length(trim(email)) BETWEEN 3 AND 254),
 phone text,
 full_name text,
 user_id uuid REFERENCES users(id) ON DELETE CASCADE,
 provider_sid text UNIQUE,
 status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'consumed', 'failed', 'expired', 'superseded')),
 attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
 verified_at timestamptz,
 consumed_at timestamptz,
 CHECK (expires_at > created_at),
 CHECK ((purpose = 'register' AND full_name IS NOT NULL) OR (purpose = 'login' AND user_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS auth_otp_email_purpose_created_idx ON auth_otp_challenges (lower(email), purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS auth_otp_destination_purpose_created_idx ON auth_otp_challenges (destination, purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS auth_otp_pending_expiry_idx ON auth_otp_challenges (expires_at) WHERE status = 'pending';

CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_unique ON users(lower(email));

CREATE TABLE IF NOT EXISTS provider_profiles (
 user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 provider_type text NOT NULL DEFAULT 'individual' CHECK(provider_type IN ('individual','business','team')),
 business_name text, service_categories text[] NOT NULL DEFAULT '{}',
 service_area text, bio text,
 approval_status text NOT NULL DEFAULT 'pending' CHECK(approval_status IN ('pending','approved','rejected','suspended')),
 available boolean NOT NULL DEFAULT true, rejection_reason text, verified_at timestamptz,
 completed_jobs integer NOT NULL DEFAULT 0 CHECK(completed_jobs>=0),
 rating_average numeric(3,2) NOT NULL DEFAULT 0 CHECK(rating_average BETWEEN 0 AND 5),
 rating_count integer NOT NULL DEFAULT 0 CHECK(rating_count>=0),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS provider_profiles_review_idx ON provider_profiles(approval_status,available,created_at DESC);

CREATE TABLE IF NOT EXISTS service_pricing (
 category text PRIMARY KEY CHECK(category IN ('shopping','clothing_retail','pickup_delivery','documents_admin','personal_errand','queue_appointments','business_support','local_assistance','other')),
 service_name text NOT NULL,
 base_fee numeric(12,2) NOT NULL CHECK(base_fee>=0),
 commission_rate numeric(5,2) NOT NULL DEFAULT 15 CHECK(commission_rate BETWEEN 0 AND 100),
 low_priority_multiplier numeric(5,2) NOT NULL DEFAULT 1 CHECK(low_priority_multiplier>0 AND low_priority_multiplier<=5),
 standard_priority_multiplier numeric(5,2) NOT NULL DEFAULT 1 CHECK(standard_priority_multiplier>0 AND standard_priority_multiplier<=5),
 high_priority_multiplier numeric(5,2) NOT NULL DEFAULT 1.25 CHECK(high_priority_multiplier>0 AND high_priority_multiplier<=5),
 urgent_priority_multiplier numeric(5,2) NOT NULL DEFAULT 1.5 CHECK(urgent_priority_multiplier>0 AND urgent_priority_multiplier<=5),
 distance_rate_per_km numeric(12,2) NOT NULL DEFAULT 25 CHECK(distance_rate_per_km BETWEEN 0 AND 100000),
 small_item_fee numeric(12,2) NOT NULL DEFAULT 0 CHECK(small_item_fee BETWEEN 0 AND 100000),
 medium_item_fee numeric(12,2) NOT NULL DEFAULT 50 CHECK(medium_item_fee BETWEEN 0 AND 100000),
 large_item_fee numeric(12,2) NOT NULL DEFAULT 100 CHECK(large_item_fee BETWEEN 0 AND 100000),
 bulky_item_fee numeric(12,2) NOT NULL DEFAULT 200 CHECK(bulky_item_fee BETWEEN 0 AND 100000),
 value_surcharge_threshold numeric(12,2) NOT NULL DEFAULT 10000 CHECK(value_surcharge_threshold BETWEEN 0 AND 100000000),
 value_surcharge_rate numeric(5,2) NOT NULL DEFAULT 0.5 CHECK(value_surcharge_rate BETWEEN 0 AND 100),
 enabled boolean NOT NULL DEFAULT true, updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO service_pricing(category,service_name,base_fee,commission_rate,low_priority_multiplier,standard_priority_multiplier,high_priority_multiplier,urgent_priority_multiplier,enabled) VALUES
 ('shopping','Shopping & essentials',200,15,1,1,1.25,1.5,true),
 ('clothing_retail','Clothing & retail errands',200,15,1,1,1.25,1.5,true),
 ('pickup_delivery','Pickups & drop-offs',150,15,1,1,1.25,1.5,true),
 ('documents_admin','Documents & administrative errands',180,15,1,1,1.25,1.5,true),
 ('personal_errand','Personal errands',200,15,1,1,1.25,1.5,true),
 ('queue_appointments','Queues, bookings & appointments',220,15,1,1,1.25,1.5,true),
 ('business_support','Business support',300,15,1,1,1.25,1.5,true),
 ('local_assistance','Local assistance',250,15,1,1,1.25,1.5,true),
 ('other','Other legitimate errands',250,15,1,1,1.25,1.5,true)
ON CONFLICT(category) DO NOTHING;

CREATE TABLE IF NOT EXISTS errands (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 public_code text NOT NULL UNIQUE,
 customer_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 provider_id uuid REFERENCES users(id) ON DELETE SET NULL,
 title text NOT NULL CHECK(length(trim(title)) BETWEEN 3 AND 160),
 category text NOT NULL CHECK(category IN ('shopping','clothing_retail','pickup_delivery','documents_admin','personal_errand','queue_appointments','business_support','local_assistance','other')),
 description text NOT NULL CHECK(length(trim(description)) BETWEEN 5 AND 5000),
 pickup_location text, destination_location text, service_area text NOT NULL, due_at timestamptz,
 pickup_latitude double precision CHECK(pickup_latitude IS NULL OR pickup_latitude BETWEEN -90 AND 90),
 pickup_longitude double precision CHECK(pickup_longitude IS NULL OR pickup_longitude BETWEEN -180 AND 180),
 destination_latitude double precision CHECK(destination_latitude IS NULL OR destination_latitude BETWEEN -90 AND 90),
 destination_longitude double precision CHECK(destination_longitude IS NULL OR destination_longitude BETWEEN -180 AND 180),
 route_distance_meters integer CHECK(route_distance_meters IS NULL OR route_distance_meters >= 0),
 route_duration_seconds integer CHECK(route_duration_seconds IS NULL OR route_duration_seconds >= 0),
 distance_km numeric(8,2) NOT NULL DEFAULT 0 CHECK(distance_km BETWEEN 0 AND 500),
 item_size text NOT NULL DEFAULT 'none' CHECK(item_size IN ('none','small','medium','large','bulky')),
 distance_fee_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK(distance_fee_amount>=0),
 item_size_fee_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK(item_size_fee_amount>=0),
 value_surcharge_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK(value_surcharge_amount>=0),
 budget_amount numeric(12,2) CHECK(budget_amount IS NULL OR budget_amount>=0),
 item_budget_amount numeric(12,2) CHECK(item_budget_amount IS NULL OR item_budget_amount>=0),
 seller_actual_amount numeric(12,2) CHECK(seller_actual_amount IS NULL OR seller_actual_amount>=0),
 service_fee_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK(service_fee_amount>=0),
 commission_rate numeric(5,2) NOT NULL DEFAULT 15 CHECK(commission_rate BETWEEN 0 AND 100),
 commission_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK(commission_amount>=0),
 provider_earning_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK(provider_earning_amount>=0),
 currency char(3) NOT NULL DEFAULT 'KES',
 priority text NOT NULL DEFAULT 'standard' CHECK(priority IN ('low','standard','high','urgent')),
 status text NOT NULL DEFAULT 'requested' CHECK(status IN ('requested','assigned','accepted','in_progress','completion_submitted','completed','disputed','cancelled','declined')),
 service_payment_method text NOT NULL DEFAULT 'cash' CHECK(service_payment_method IN ('cash','in_app')),
 payment_status text NOT NULL DEFAULT 'unpaid' CHECK(payment_status IN ('unpaid','pending','paid','refunded')),
 payment_method text, payment_reference text, app_payment_reference text,
 app_payment_checkout_status text NOT NULL DEFAULT 'not_started' CHECK(app_payment_checkout_status IN ('not_started','initiated','succeeded','failed')),
 seller_payment_status text NOT NULL DEFAULT 'not_applicable' CHECK(seller_payment_status IN ('not_applicable','due','paid')),
 seller_payment_method text, seller_payment_reference text,
 completion_notes text, cancellation_reason text,
 estimated_duration_minutes integer CHECK(estimated_duration_minutes IS NULL OR estimated_duration_minutes>0),
 accepted_at timestamptz, started_at timestamptz, completed_at timestamptz,
 customer_confirmed_at timestamptz, disputed_at timestamptz, paid_at timestamptz,
 version integer NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(provider_id IS NULL OR provider_id<>customer_id)
);
CREATE INDEX IF NOT EXISTS errands_customer_created_idx ON errands(customer_id,created_at DESC);
CREATE INDEX IF NOT EXISTS errands_provider_status_idx ON errands(provider_id,status,updated_at DESC);
CREATE INDEX IF NOT EXISTS errands_dispatch_idx ON errands(status,service_area,created_at ASC);
CREATE INDEX IF NOT EXISTS errands_dashboard_created_idx ON errands(created_at DESC,status);

CREATE TABLE IF NOT EXISTS errand_events (
 id bigserial PRIMARY KEY, errand_id uuid NOT NULL REFERENCES errands(id) ON DELETE CASCADE,
 actor_id uuid REFERENCES users(id) ON DELETE SET NULL, event_type text NOT NULL,
 from_status text,to_status text,note text,metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS errand_events_timeline_idx ON errand_events(errand_id,created_at ASC);

CREATE TABLE IF NOT EXISTS errand_live_locations (
 errand_id uuid PRIMARY KEY REFERENCES errands(id) ON DELETE CASCADE,
 provider_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 latitude double precision NOT NULL CHECK(latitude BETWEEN -90 AND 90),
 longitude double precision NOT NULL CHECK(longitude BETWEEN -180 AND 180),
 accuracy_meters double precision CHECK(accuracy_meters IS NULL OR accuracy_meters >= 0),
 heading_degrees double precision CHECK(heading_degrees IS NULL OR heading_degrees BETWEEN 0 AND 360),
 speed_meters_per_second double precision CHECK(speed_meters_per_second IS NULL OR speed_meters_per_second >= 0),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS errand_live_locations_provider_updated_idx ON errand_live_locations(provider_id,updated_at DESC);

CREATE TABLE IF NOT EXISTS errand_messages (
 id bigserial PRIMARY KEY, errand_id uuid NOT NULL REFERENCES errands(id) ON DELETE CASCADE,
 sender_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 message text NOT NULL CHECK(length(trim(message)) BETWEEN 1 AND 4000),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS errand_messages_thread_idx ON errand_messages(errand_id,created_at ASC);

-- SaMi Errands: authenticated, errand-scoped voice-call signalling.
-- Apply with the database-owner role before enabling in-app calling.
CREATE TABLE IF NOT EXISTS errand_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  errand_id uuid NOT NULL REFERENCES errands(id) ON DELETE CASCADE,
  caller_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  callee_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'ringing'
    CHECK (status IN ('ringing','active','rejected','ended','missed','failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz,
  ended_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (caller_id <> callee_id)
);

CREATE INDEX IF NOT EXISTS errand_calls_caller_recent_idx
  ON errand_calls(caller_id, created_at DESC);
CREATE INDEX IF NOT EXISTS errand_calls_callee_recent_idx
  ON errand_calls(callee_id, created_at DESC);
CREATE INDEX IF NOT EXISTS errand_calls_errand_recent_idx
  ON errand_calls(errand_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS errand_calls_one_live_per_errand_idx
  ON errand_calls(errand_id)
  WHERE status IN ('ringing','active');

CREATE TABLE IF NOT EXISTS errand_call_signals (
  id bigserial PRIMARY KEY,
  call_id uuid NOT NULL REFERENCES errand_calls(id) ON DELETE CASCADE,
  from_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  signal_type text NOT NULL CHECK (signal_type IN ('offer','answer','ice_candidate')),
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (octet_length(payload::text) <= 12000)
);
CREATE INDEX IF NOT EXISTS errand_call_signals_thread_idx
  ON errand_call_signals(call_id, id ASC);

CREATE TABLE IF NOT EXISTS payment_records (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 errand_id uuid NOT NULL REFERENCES errands(id) ON DELETE RESTRICT,
 recorded_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 record_type text NOT NULL CHECK(record_type IN ('service_payment','provider_payout','provider_commission','seller_payment','refund','adjustment')),
 amount numeric(12,2) NOT NULL CHECK(amount>=0), currency char(3) NOT NULL DEFAULT 'KES',
 method text NOT NULL, reference text,
 status text NOT NULL DEFAULT 'recorded' CHECK(status IN ('recorded','pending','reconciled','reversed')),
 notes text,idempotency_key text,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS payment_records_idempotency_unique ON payment_records(errand_id,idempotency_key);
CREATE INDEX IF NOT EXISTS payment_records_errand_idx ON payment_records(errand_id,created_at DESC);
CREATE INDEX IF NOT EXISTS payment_records_reconcile_idx ON payment_records(status,created_at DESC);

CREATE TABLE IF NOT EXISTS payment_attempts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 errand_id uuid NOT NULL REFERENCES errands(id) ON DELETE RESTRICT,
 customer_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 provider text NOT NULL DEFAULT 'mpesa' CHECK(provider IN ('mpesa')),
 status text NOT NULL DEFAULT 'initiating' CHECK(status IN ('initiating','pending','succeeded','failed','verification_pending')),
 amount numeric(12,2) NOT NULL CHECK(amount > 0),
 phone_number text NOT NULL,
 idempotency_key text NOT NULL UNIQUE,
 merchant_request_id text,
 checkout_request_id text UNIQUE,
 provider_receipt text,
 provider_result_code integer,
 provider_result_description text,
 provider_response jsonb,
 callback_payload jsonb,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payment_attempts_errand_idx ON payment_attempts(errand_id,created_at DESC);
CREATE INDEX IF NOT EXISTS payment_attempts_pending_idx ON payment_attempts(status,created_at DESC) WHERE status IN ('initiating','pending','verification_pending');

CREATE TABLE IF NOT EXISTS user_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  client_type text NOT NULL DEFAULT 'web'
    CHECK (client_type IN ('web', 'mobile')),
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS user_sessions_user_expiry_idx
  ON user_sessions(user_id, expires_at);

CREATE INDEX IF NOT EXISTS user_sessions_user_client_idx
  ON user_sessions(user_id, client_type, expires_at);

CREATE TABLE IF NOT EXISTS notifications (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 kind text NOT NULL DEFAULT 'update',title text NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 160),
 body text NOT NULL CHECK(length(trim(body)) BETWEEN 1 AND 1000),href text,
 entity_type text,entity_id uuid,source_message_id uuid,read_at timestamptz,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_inbox_idx ON notifications(user_id,read_at,created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS notifications_source_message_id_unique
 ON notifications(source_message_id);

CREATE TABLE IF NOT EXISTS errand_ratings (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),errand_id uuid NOT NULL REFERENCES errands(id) ON DELETE RESTRICT,
 reviewer_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 reviewee_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 score integer NOT NULL CHECK(score BETWEEN 1 AND 5),comment text CHECK(comment IS NULL OR length(comment)<=1200),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(errand_id,reviewer_id),CHECK(reviewer_id<>reviewee_id)
);
CREATE INDEX IF NOT EXISTS errand_ratings_reviewee_idx ON errand_ratings(reviewee_id,created_at DESC);

CREATE TABLE IF NOT EXISTS auth_attempts (
 id bigserial PRIMARY KEY,identifier_hash text NOT NULL,
 attempt_type text NOT NULL CHECK(attempt_type IN ('login','register','bootstrap')),
 succeeded boolean NOT NULL DEFAULT false,attempted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_attempts_rate_limit_idx ON auth_attempts(identifier_hash,attempt_type,attempted_at DESC);

CREATE TABLE IF NOT EXISTS pricing_audit_events (
 id bigserial PRIMARY KEY,actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
 category text NOT NULL,previous_values jsonb NOT NULL,new_values jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pricing_audit_category_idx ON pricing_audit_events(category,created_at DESC);

CREATE TABLE IF NOT EXISTS public.errand_live_share_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  errand_id uuid NOT NULL REFERENCES public.errands(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}
INSERT INTO schema_migrations(version) VALUES
 ('2026-10-25-sami-errands-initial'),
 ('2026-10-25-sami-errands-operations-upgrade'),
 ('2026-10-25-sami-errands-no-quotes-service-fees'),
 ('2026-10-25-sami-errands-broad-categories'),
 ('2026-10-25-sami-errands-service-payment-model'),
 ('2026-10-25-sami-errands-pricing-audit'),
 ('2026-10-25-sami-errands-mpesa-payment-attempts'),
 ('2026-10-25-sami-errands-route-item-pricing'),
 ('2026-10-26-sami-errands-location-tracking'),
 ('2026-11-01-sami-passwordless-otp-auth'),
 ('2026-11-04-sami-mobile-persistent-sessions')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS public.voip_push_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_type text NOT NULL
    CHECK (account_type IN ('customer', 'runner')),
  account_id uuid NOT NULL,
  voip_token varchar(512) NOT NULL UNIQUE
    CHECK (voip_token ~ '^[A-Fa-f0-9]{64,512}$'),
  app_bundle_id text NOT NULL
    CHECK (app_bundle_id IN ('com.sami.errands', 'com.sami.runner')),
  apns_environment text NOT NULL
    CHECK (apns_environment IN ('sandbox', 'production')),
  is_active boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS voip_push_devices_account_idx
  ON public.voip_push_devices (account_type, account_id, last_seen_at DESC)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS voip_push_devices_active_environment_idx
  ON public.voip_push_devices (apns_environment, app_bundle_id)
  WHERE is_active = true;

),
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at IS NULL OR expires_at > created_at),
  CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);
CREATE INDEX IF NOT EXISTS errand_live_share_links_errand_created_idx
  ON public.errand_live_share_links(errand_id, created_at DESC);
CREATE INDEX IF NOT EXISTS errand_live_share_links_expiry_idx
  ON public.errand_live_share_links(expires_at)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS schema_migrations(version text PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT now());
INSERT INTO schema_migrations(version) VALUES
 ('2026-10-25-sami-errands-initial'),
 ('2026-10-25-sami-errands-operations-upgrade'),
 ('2026-10-25-sami-errands-no-quotes-service-fees'),
 ('2026-10-25-sami-errands-broad-categories'),
 ('2026-10-25-sami-errands-service-payment-model'),
 ('2026-10-25-sami-errands-pricing-audit'),
 ('2026-10-25-sami-errands-mpesa-payment-attempts'),
 ('2026-10-25-sami-errands-route-item-pricing'),
 ('2026-10-26-sami-errands-location-tracking'),
 ('2026-11-01-sami-passwordless-otp-auth'),
 ('2026-11-04-sami-mobile-persistent-sessions')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS public.voip_push_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_type text NOT NULL
    CHECK (account_type IN ('customer', 'runner')),
  account_id uuid NOT NULL,
  voip_token varchar(512) NOT NULL UNIQUE
    CHECK (voip_token ~ '^[A-Fa-f0-9]{64,512}$'),
  app_bundle_id text NOT NULL
    CHECK (app_bundle_id IN ('com.sami.errands', 'com.sami.runner')),
  apns_environment text NOT NULL
    CHECK (apns_environment IN ('sandbox', 'production')),
  is_active boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS voip_push_devices_account_idx
  ON public.voip_push_devices (account_type, account_id, last_seen_at DESC)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS voip_push_devices_active_environment_idx
  ON public.voip_push_devices (apns_environment, app_bundle_id)
  WHERE is_active = true;

