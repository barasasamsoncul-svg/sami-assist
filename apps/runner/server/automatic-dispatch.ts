import type { PoolClient } from "pg";
import { nullableMetric } from "./reputation-performance-metrics.mjs";

const OFFER_TIMEOUT_SECONDS = 20;
const LOCATION_FRESHNESS_SECONDS = 90;
const RETRY_DELAY_SECONDS = 30;
const SEARCH_WINDOW_SECONDS = 300;

type DispatchJob = {
  id: string;
  category: string;
  status: string;
  accepted_runner_id: string | null;
  pickup_latitude: number | string | null;
  pickup_longitude: number | string | null;
};

type DispatchState = {
  dispatch_status: string;
  dispatch_cycle: number;
  current_runner_id: string | null;
  attempt_count: number;
  next_attempt_at: string | null;
  search_deadline_at: string;
};

type CandidateRunner = {
  runner_id: string;
  distance_meters: number | string;
  average_rating: number | string | null;
  rating_count: number;
  acceptance_rate: number | string | null;
  acceptance_sample_size: number;
  cancellation_rate: number | string | null;
  cancellation_sample_size: number;
  performance_tier_key: string;
  performance_tier_sort_order: number;
  tier_distance_credit_meters: number;
  performance_points: number;
};

export type AutomaticDispatchResult =
  | {
      status: "offered";
      runnerId: string;
      distanceMeters: number;
      averageRating: number | null;
      cancellationRate: number | null;
      attempt: number;
      expiresAt: string;
    }
  | {
      status: "awaiting_runner_response";
      runnerId: string;
      expiresAt: string;
    }
  | {
      status: "waiting_for_runner";
      nextAttemptAt: string | null;
    }
  | {
      status: "exhausted" | "accepted" | "cancelled" | "closed";
    }
  | {
      status: "missing_pickup_location";
    };

async function lockDispatchJob(
  client: PoolClient,
  jobId: string,
) {
  const jobResult = await client.query<DispatchJob>(
    `SELECT
       id,
       category,
       status,
       accepted_runner_id,
       pickup_latitude,
       pickup_longitude
     FROM public.runner_jobs
     WHERE id = $1
     FOR UPDATE`,
    [jobId],
  );

  return jobResult.rows[0] ?? null;
}

async function ensureDispatchState(
  client: PoolClient,
  jobId: string,
  requestedSearchDeadline?: Date,
): Promise<DispatchState> {
  const searchDeadline =
    requestedSearchDeadline ??
    new Date(Date.now() + SEARCH_WINDOW_SECONDS * 1000);

  if (!Number.isFinite(searchDeadline.getTime())) {
    throw new Error("Invalid automatic dispatch search deadline.");
  }

  await client.query(
    `INSERT INTO public.runner_dispatch_state (
       job_id,
       search_deadline_at
     )
     VALUES ($1, $2::timestamptz)
     ON CONFLICT (job_id) DO NOTHING`,
    [jobId, searchDeadline.toISOString()],
  );

  const result = await client.query<DispatchState>(
    `SELECT
      dispatch_status,
      dispatch_cycle,
      current_runner_id,
      attempt_count,
       next_attempt_at::text AS next_attempt_at,
       search_deadline_at::text AS search_deadline_at
     FROM public.runner_dispatch_state
     WHERE job_id = $1`,
    [jobId],
  );

  const state = result.rows[0];

  if (!state) {
    throw new Error("Dispatch state could not be initialized.");
  }

  return state;
}

async function lockDispatchState(
  client: PoolClient,
  jobId: string,
): Promise<DispatchState> {
  const result = await client.query<DispatchState>(
    `SELECT
      dispatch_status,
      dispatch_cycle,
      current_runner_id,
      attempt_count,
       next_attempt_at::text AS next_attempt_at,
       search_deadline_at::text AS search_deadline_at
     FROM public.runner_dispatch_state
     WHERE job_id = $1
     FOR UPDATE`,
    [jobId],
  );

  const state = result.rows[0];

  if (!state) {
    throw new Error("Dispatch state could not be locked.");
  }

  return state;
}

async function expirePreviousOffers(
  client: PoolClient,
  jobId: string,
) {
  const expired = await client.query<{ runner_id: string }>(
    `UPDATE public.runner_job_offers
     SET
       offer_status = 'expired',
       responded_at = COALESCE(responded_at, now())
     WHERE job_id = $1
       AND offer_status = 'offered'
       AND expires_at <= now()
     RETURNING runner_id`,
    [jobId],
  );

  for (const offer of expired.rows) {
    await client.query(
      `INSERT INTO public.runner_job_events (
         job_id,
         runner_id,
         event_type,
         from_status,
         to_status,
         note
       )
       VALUES (
         $1,
         $2,
         'runner_offer_expired',
         'offered',
         'offered',
         'Runner did not respond before the offer expired.'
       )`,
      [jobId, offer.runner_id],
    );
  }
}

async function findNearestEligibleRunner(
  client: PoolClient,
  jobId: string,
  dispatchCycle: number,
): Promise<CandidateRunner | null> {
  const result = await client.query<CandidateRunner>(
    `SELECT
       a.id::text AS runner_id,

       (
         2 * 6371000 * asin(
           sqrt(
             LEAST(
               1,
               power(
                 sin(
                   radians(
                     pl.latitude - j.pickup_latitude
                   ) / 2
                 ),
                 2
               )
               +
               cos(radians(j.pickup_latitude))
               * cos(radians(pl.latitude))
               * power(
                 sin(
                   radians(
                     pl.longitude - j.pickup_longitude
                   ) / 2
                 ),
                 2
               )
             )
           )
         )
       )::numeric(12, 2) AS distance_meters,

       ratings.average_rating,
       ratings.rating_count,
       acceptance.acceptance_rate,
       acceptance.acceptance_sample_size,
       cancellation.cancellation_rate,
       cancellation.cancellation_sample_size,
       COALESCE(performance_tier.tier_key, 'silver') AS performance_tier_key,
       COALESCE(performance_tier.sort_order, 0) AS performance_tier_sort_order,
       COALESCE(performance_tier.dispatch_distance_credit_meters, 0)::integer AS tier_distance_credit_meters,
       COALESCE(performance_points.points, 0)::integer AS performance_points

     FROM public.runner_jobs AS j

     JOIN public.runner_accounts AS a
       ON a.account_status = 'active'
      AND a.verification_status = 'approved'

     JOIN public.runner_profiles AS p
       ON p.runner_id = a.id
      AND NULLIF(trim(a.full_name), '') IS NOT NULL
      AND NULLIF(trim(p.service_area), '') IS NOT NULL
      AND NULLIF(trim(p.vehicle_type), '') IS NOT NULL

     JOIN public.runner_availability AS v
       ON v.runner_id = a.id
      AND v.is_online = true
      AND v.last_heartbeat_at >=
          now() - ($2::integer * interval '1 second')

     JOIN public.runner_presence_locations AS pl
       ON pl.runner_id = a.id
      AND pl.captured_at >=
          now() - ($2::integer * interval '1 second')

     JOIN public.runner_account_service_categories AS sc
       ON sc.runner_id = a.id
      AND sc.category_key = j.category

     LEFT JOIN LATERAL (
       SELECT
         GREATEST(
           0,
           LEAST(
             5,
             COALESCE(rating_feedback.average_rating, 5.00)
             + COALESCE(reputation.rating_delta, 0)
           )
         )::numeric(4, 2) AS average_rating,
         COALESCE(rating_feedback.rating_count, 0)::integer AS rating_count
       FROM (
         SELECT
           AVG(r.score)::numeric(4, 2) AS average_rating,
           COUNT(*)::integer AS rating_count
         FROM public.runner_service_ratings AS r
         WHERE r.runner_id = a.id
       ) AS rating_feedback
       CROSS JOIN LATERAL (
         SELECT COALESCE(SUM(e.delta), 0)::numeric(8,2) AS rating_delta
         FROM public.runner_reputation_events AS e
         WHERE e.subject_type = 'runner'
           AND e.subject_ref = a.id::text
       ) AS reputation
     ) AS ratings ON true

     LEFT JOIN LATERAL (
       SELECT
         COUNT(*)::integer AS acceptance_sample_size,
         COUNT(*) FILTER (
           WHERE offer.offer_status = 'accepted'
         )::integer AS accepted_offer_count,
         GREATEST(
           0,
           LEAST(
             100,
             100
               + COUNT(*) FILTER (WHERE offer.offer_status = 'accepted')
               - COUNT(*) FILTER (WHERE offer.offer_status = 'declined')
               - COUNT(*) FILTER (WHERE offer.offer_status = 'expired')
           )
         )::numeric(5,2) AS acceptance_rate
       FROM (
         SELECT offer.offer_status
         FROM public.runner_job_offers AS offer
         WHERE offer.runner_id = a.id
           AND offer.offer_status IN ('accepted', 'declined', 'expired')
         ORDER BY COALESCE(offer.responded_at, offer.expires_at, offer.created_at) DESC,
                  offer.created_at DESC, offer.id DESC
         LIMIT 100
       ) AS offer
     ) AS acceptance ON true

     LEFT JOIN LATERAL (
       SELECT
         COUNT(*)::integer AS cancellation_sample_size,
         COUNT(*) FILTER (
           WHERE recent.runner_cancelled
         )::integer AS runner_cancellations,
         CASE
           WHEN COUNT(*) = 0 THEN NULL
           ELSE ROUND(
             COUNT(*) FILTER (WHERE recent.runner_cancelled)::numeric
             / COUNT(*)::numeric * 100,
             2
           )
         END AS cancellation_rate
       FROM (
         SELECT
           history_jobs.id,
           (runner_cancellation.id IS NOT NULL) AS runner_cancelled,
           COALESCE(
             history_jobs.completed_at,
             runner_cancellation.created_at,
             history_jobs.updated_at
           ) AS outcome_at
         FROM public.runner_jobs AS history_jobs
         LEFT JOIN LATERAL (
           SELECT c.id, c.created_at
           FROM public.runner_job_cancellations AS c
           WHERE c.job_id = history_jobs.id
             AND c.runner_id = a.id
             AND c.cancelled_by = 'runner'
             AND c.cancellation_stage IN ('accepted', 'in_progress')
           ORDER BY c.created_at DESC, c.id DESC
           LIMIT 1
         ) AS runner_cancellation ON true
         WHERE history_jobs.accepted_runner_id = a.id
           AND history_jobs.accepted_at IS NOT NULL
           AND (
             history_jobs.status = 'completed'
             OR runner_cancellation.id IS NOT NULL
           )
         ORDER BY
           COALESCE(
             history_jobs.completed_at,
             runner_cancellation.created_at,
             history_jobs.updated_at
           ) DESC,
           history_jobs.id DESC
         LIMIT 100
       ) AS recent
     ) AS cancellation ON true

     LEFT JOIN LATERAL (
       SELECT
         tiers.tier_key,
         tiers.sort_order,
         tiers.dispatch_distance_credit_meters
       FROM public.runner_performance_tiers AS tiers
       WHERE tiers.tier_key = COALESCE(
           (
             SELECT history.tier_after_key
             FROM public.runner_performance_tier_history AS history
             WHERE history.runner_id = a.id
             ORDER BY history.period_end DESC, history.evaluated_at DESC
             LIMIT 1
           ),
           'silver'
         )
       LIMIT 1
     ) AS performance_tier ON true

     LEFT JOIN LATERAL (
       SELECT COALESCE(SUM(points.points), 0)::integer AS points
       FROM public.runner_performance_point_events AS points
       WHERE points.runner_id = a.id
         AND points.period_start = date_trunc('quarter', now())::date
     ) AS performance_points ON true

     WHERE j.id = $1
       AND j.status = 'offered'
       AND j.accepted_runner_id IS NULL

       AND j.pickup_latitude IS NOT NULL
       AND j.pickup_longitude IS NOT NULL
        AND (
  j.transport_type IS NULL
  OR EXISTS (
    SELECT 1
    FROM public.runner_vehicles AS rv
    WHERE rv.runner_id = a.id
      AND rv.is_active = true
      AND rv.status = 'approved'
      AND (
        (
          j.transport_type = 'bicycle'
          AND rv.vehicle_type = 'bicycle'
        )
        OR (
          j.transport_type = 'motorbike'
          AND rv.vehicle_type = 'motorcycle'
        )
        OR (
          j.transport_type = 'vehicle'
          AND rv.vehicle_type IN ('car', 'van')
        )
      )
  )
)

       AND NOT EXISTS (
         SELECT 1
         FROM public.runner_jobs AS active
         WHERE active.accepted_runner_id = a.id
           AND active.status IN (
            'accepted',
            'in_progress'
            )
       )
              -- Do not give a Runner another errand while
       -- an existing offer is still awaiting a response.
       AND NOT EXISTS (
         SELECT 1
         FROM public.runner_job_offers AS pending
         INNER JOIN public.runner_jobs AS pending_job
           ON pending_job.id = pending.job_id
         WHERE pending.runner_id = a.id
           AND pending.offer_status = 'offered'
           AND pending.expires_at > now()
           AND pending_job.status = 'offered'
           AND pending_job.accepted_runner_id IS NULL
       )
AND NOT EXISTS (
  SELECT 1
  FROM public.runner_job_offers AS previous
  WHERE previous.job_id = j.id
    AND previous.runner_id = a.id
    AND previous.dispatch_cycle = $3::integer
)

     -- Tier benefits create a bounded proximity credit. Effective distance
     -- may reorder Runners only within a 300m credit; the actual distance is
     -- retained as the final tie-break to protect Customer pickup expectations.
     ORDER BY
       GREATEST(0, distance_meters - tier_distance_credit_meters) ASC,
       acceptance.acceptance_rate DESC NULLS LAST,
       cancellation.cancellation_rate ASC NULLS LAST,
       ratings.average_rating DESC NULLS LAST,
       distance_meters ASC,
       a.created_at ASC

     LIMIT 1

     FOR UPDATE OF a, v SKIP LOCKED`,
[
  jobId,
  LOCATION_FRESHNESS_SECONDS,
  dispatchCycle,
],
  );

  return result.rows[0] ?? null;
}

/**
 * Must be called inside an existing Runner database transaction.
 * The caller is responsible for COMMIT or ROLLBACK.
 */
export async function offerNextRunner(
  client: PoolClient,
  jobId: string,
  requestedSearchDeadline?: Date,
): Promise<AutomaticDispatchResult> {
  // Prevent simultaneous dispatch attempts for the same errand.
  await client.query(
    `SELECT pg_advisory_xact_lock(hashtext($1))`,
    [`sami-automatic-dispatch:${jobId}`],
  );

  const initialJobResult = await client.query<DispatchJob>(
    `SELECT
       id,
       category,
       status,
       accepted_runner_id,
       pickup_latitude,
       pickup_longitude
     FROM public.runner_jobs
     WHERE id = $1`,
    [jobId],
  );

  const initialJob = initialJobResult.rows[0];

  if (!initialJob) {
    return { status: "closed" };
  }

  if (initialJob.status === "cancelled") {
    return { status: "cancelled" };
  }

  if (
    initialJob.status !== "offered" ||
    initialJob.accepted_runner_id
  ) {
    return { status: "accepted" };
  }

  if (
    initialJob.pickup_latitude === null ||
    initialJob.pickup_longitude === null
  ) {
    return { status: "missing_pickup_location" };
  }

  // Initialize the five-minute deadline only once.
  // Existing dispatches retain their original deadline.
  const initialState = await ensureDispatchState(
    client,
    jobId,
    requestedSearchDeadline,
  );

  if (initialState.dispatch_status === "accepted") {
    return { status: "accepted" };
  }

  if (initialState.dispatch_status === "cancelled") {
    return { status: "cancelled" };
  }

  const initialDeadlineMs = Date.parse(
    initialState.search_deadline_at,
  );

  const searchWindowStillOpen =
    Number.isFinite(initialDeadlineMs) &&
    initialDeadlineMs > Date.now();

  // Keep the current Runner's offer active until it expires
  // or the Runner responds.
  if (
    searchWindowStillOpen &&
    initialState.dispatch_status === "offering" &&
    initialState.current_runner_id
  ) {
    const activeOffer = await client.query<{
      expires_at: string;
    }>(
      `SELECT expires_at::text AS expires_at
       FROM public.runner_job_offers
       WHERE job_id = $1
         AND runner_id = $2
         AND offer_status = 'offered'
         AND expires_at > now()
       LIMIT 1`,
      [
        jobId,
        initialState.current_runner_id,
      ],
    );

    if (activeOffer.rows[0]) {
      return {
        status: "awaiting_runner_response",
        runnerId: initialState.current_runner_id,
        expiresAt: activeOffer.rows[0].expires_at,
      };
    }
  }

  // Find the next nearest eligible Runner only while
  // the customer's discovery window remains open.
const candidate = searchWindowStillOpen
  ? await findNearestEligibleRunner(
      client,
      jobId,
      initialState.dispatch_cycle,
    )
  : null;

  // Lock the job after candidate selection, then recheck it.
  const job = await lockDispatchJob(client, jobId);

  if (!job) {
    return { status: "closed" };
  }

  const state = await lockDispatchState(client, jobId);

  if (
    job.status === "cancelled" ||
    state.dispatch_status === "cancelled"
  ) {
    return { status: "cancelled" };
  }

  if (
    job.status !== "offered" ||
    job.accepted_runner_id ||
    state.dispatch_status === "accepted"
  ) {
    await client.query(
      `UPDATE public.runner_dispatch_state
       SET
         dispatch_status = 'accepted',
         current_runner_id = NULL,
         next_attempt_at = NULL,
         accepted_at = COALESCE(accepted_at, now()),
         exhausted_at = NULL,
         updated_at = now()
       WHERE job_id = $1`,
      [jobId],
    );

    return { status: "accepted" };
  }

  // Recheck the deadline after acquiring the dispatch-state lock.
  const lockedDeadlineMs = Date.parse(
    state.search_deadline_at,
  );

  if (
    !Number.isFinite(lockedDeadlineMs) ||
    lockedDeadlineMs <= Date.now()
  ) {
    await client.query(
      `UPDATE public.runner_job_offers
       SET
         offer_status = 'expired',
         responded_at = COALESCE(responded_at, now())
       WHERE job_id = $1
         AND offer_status = 'offered'`,
      [jobId],
    );

    // Avoid recording the same exhausted event repeatedly.
    if (state.dispatch_status !== "exhausted") {
      await client.query(
        `INSERT INTO public.runner_job_events (
           job_id,
           event_type,
           from_status,
           to_status,
           note
         )
         VALUES (
           $1,
           'automatic_dispatch_exhausted',
           'offered',
           'offered',
           'The five-minute Runner discovery window expired without acceptance.'
         )`,
        [jobId],
      );
    }

    await client.query(
      `UPDATE public.runner_dispatch_state
       SET
         dispatch_status = 'exhausted',
         current_runner_id = NULL,
         next_attempt_at = NULL,
         exhausted_at = COALESCE(exhausted_at, now()),
         updated_at = now()
       WHERE job_id = $1`,
      [jobId],
    );

    return { status: "exhausted" };
  }

  // Recover an earlier premature exhausted state if the
  // customer's original five-minute window is still open.
  if (state.dispatch_status === "exhausted") {
    await client.query(
      `UPDATE public.runner_dispatch_state
       SET
         dispatch_status = 'searching',
         current_runner_id = NULL,
         next_attempt_at = NULL,
         exhausted_at = NULL,
         updated_at = now()
       WHERE job_id = $1`,
      [jobId],
    );
  }

  // Mark previous unanswered offers expired before continuing.
  await expirePreviousOffers(client, jobId);

  // Nobody eligible is online right now.
  // Keep searching until the original deadline.
  if (!candidate) {
    const retry = await client.query<{
      next_attempt_at: string;
    }>(
      `UPDATE public.runner_dispatch_state
       SET
         dispatch_status = 'searching',
         current_runner_id = NULL,
         next_attempt_at = LEAST(
           clock_timestamp() + ($2::integer * interval '1 second'),
           search_deadline_at
         ),
         exhausted_at = NULL,
         updated_at = now()
       WHERE job_id = $1
       RETURNING next_attempt_at::text AS next_attempt_at`,
      [
        jobId,
        RETRY_DELAY_SECONDS,
      ],
    );

    return {
      status: "waiting_for_runner",
      nextAttemptAt:
        retry.rows[0]?.next_attempt_at ?? null,
    };
  }

  const nextAttempt = state.attempt_count + 1;

  // The Runner gets 20 seconds, but never beyond the
  // customer's five-minute discovery deadline.
  const offerResult = await client.query<{
    expires_at: string;
  }>(
`INSERT INTO public.runner_job_offers (
   job_id,
   runner_id,
   dispatch_cycle,
   offer_status,
   expires_at,
   distance_to_pickup_meters,
   runner_rating_snapshot,
   runner_cancellation_rate_snapshot,
   runner_acceptance_rate_snapshot,
   runner_tier_snapshot,
   runner_performance_points_snapshot,
   dispatch_rank
 )
 VALUES (
   $1,
   $2,
   $3,
   'offered',
   LEAST(
     clock_timestamp() + ($4::integer * interval '1 second'),
     $12::timestamptz
   ),
   $5,
   $6,
   $7,
   $8,
   $9,
   $10,
   $11
 )
 ON CONFLICT (job_id, runner_id, dispatch_cycle) DO NOTHING
RETURNING expires_at::text AS expires_at`,
[
  jobId,
  candidate.runner_id,
  state.dispatch_cycle,
  OFFER_TIMEOUT_SECONDS,
  Number(candidate.distance_meters),
  candidate.average_rating === null
    ? null
    : Number(candidate.average_rating),
  nullableMetric(candidate.cancellation_rate),
  nullableMetric(candidate.acceptance_rate),
  candidate.performance_tier_key,
  Number(candidate.performance_points),
  nextAttempt,
  state.search_deadline_at,
],
  );

  const insertedOffer = offerResult.rows[0];
  if (!insertedOffer) {
    const existingOffer = await client.query<{ expires_at: string }>(
      `SELECT expires_at::text AS expires_at
       FROM public.runner_job_offers
       WHERE job_id = $1
         AND runner_id = $2
         AND dispatch_cycle = $3
         AND offer_status = 'offered'
         AND expires_at > now()
       LIMIT 1`,
      [jobId, candidate.runner_id, state.dispatch_cycle],
    );

    if (existingOffer.rows[0]) {
      return {
        status: "awaiting_runner_response",
        runnerId: candidate.runner_id,
        expiresAt: existingOffer.rows[0].expires_at,
      };
    }

    return {
      status: "waiting_for_runner",
      nextAttemptAt: state.next_attempt_at,
    };
  }

  const expiresAt = insertedOffer.expires_at;

  await client.query(
    `UPDATE public.runner_jobs
     SET
       source_projection =
         COALESCE(source_projection, '{}'::jsonb)
         || jsonb_build_object(
              'source', 'automatic_dispatch',
              'dispatchMode', 'nearest_first'
            ),
       updated_at = now()
     WHERE id = $1`,
    [jobId],
  );

  await client.query(
    `UPDATE public.runner_dispatch_state
     SET
       dispatch_status = 'offering',
       current_runner_id = $2,
       attempt_count = $3,
       last_offer_at = now(),
       next_attempt_at = $4::timestamptz,
       exhausted_at = NULL,
       updated_at = now()
     WHERE job_id = $1`,
    [
      jobId,
      candidate.runner_id,
      nextAttempt,
      expiresAt,
    ],
  );

  await client.query(
    `INSERT INTO public.runner_job_events (
       job_id,
       runner_id,
       event_type,
       from_status,
       to_status,
       note,
       metadata
     )
     VALUES (
       $1,
       $2,
       'automatic_runner_offer_sent',
       'offered',
       'offered',
       'Automatic nearest-Runner offer sent.',
       $3::jsonb
     )`,
    [
      jobId,
      candidate.runner_id,
      JSON.stringify({
        attempt: nextAttempt,
        distanceMeters: Number(candidate.distance_meters),
        averageRating:
          candidate.average_rating === null
            ? null
            : Number(candidate.average_rating),
        ratingCount: candidate.rating_count,
        cancellationRate: candidate.cancellation_rate === null ? null : Number(candidate.cancellation_rate),
        acceptanceRate: candidate.acceptance_rate === null ? null : Number(candidate.acceptance_rate),
        acceptanceSampleSize: candidate.acceptance_sample_size,
        performanceTier: candidate.performance_tier_key,
        performanceTierSortOrder: candidate.performance_tier_sort_order,
        performancePoints: Number(candidate.performance_points),
        cancellationSampleSize: candidate.cancellation_sample_size,
        expiresAt,
      }),
    ],
  );

  return {
    status: "offered",
    runnerId: candidate.runner_id,
    distanceMeters: Number(candidate.distance_meters),
    averageRating:
      candidate.average_rating === null
        ? null
        : Number(candidate.average_rating),
    cancellationRate: candidate.cancellation_rate === null ? null : Number(candidate.cancellation_rate),
    attempt: nextAttempt,
    expiresAt,
  };
}