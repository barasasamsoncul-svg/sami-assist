
import { NextResponse } from "next/server";

import { authenticateRunner } from "@/apps/runner/server/auth";
import {
  databasePool,
  query,
} from "@/apps/runner/server/db";
import {
  errorResponse,
  isRecord,
} from "@/apps/runner/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RunnerProfileRow = {
  id: string;
  phone_e164: string | null;
  email: string | null;
  full_name: string | null;
  account_status: string;
  verification_status: string;
  service_area: string | null;
  vehicle_type: string | null;
  vehicle_registration: string | null;
  is_online: boolean;
  last_heartbeat_at: string | null;
  rating_average: number | string;
  rating_count: number | string;
  rating_deduction: number | string;
  acceptance_rate: number | string;
  acceptance_sample_size: number | string;
  accepted_offer_count: number | string;
  cancellation_rate: number | string | null;
  cancellation_sample_size: number | string;
  cancellation_count: number | string;
  performance_points: number | string;
  current_tier_key: string;
  current_tier_label: string;
  current_tier_points_required: number | string | null;
  current_tier_purpose: string;
  current_tier_benefits: unknown;
  current_tier_support_priority: number | string;
  current_tier_support_target_minutes: number | string | null;
  current_tier_distance_credit_meters: number | string;
  next_tier_key: string | null;
  next_tier_label: string | null;
  next_tier_points: number | string | null;
  next_tier_maximum_cancellation_rate: number | string | null;
  next_tier_minimum_acceptance_score: number | string | null;
  next_tier_minimum_rating: number | string | null;
  next_tier_minimum_completed_errands: number | string | null;
  next_tier_purpose: string | null;
  next_tier_benefits: unknown;
  next_tier_support_priority: number | string | null;
  next_tier_support_target_minutes: number | string | null;
  next_tier_distance_credit_meters: number | string | null;
  period_start: string;
  period_end: string;
};

type RunnerVehicleType =
  | "bike"
  | "motorbike"
  | "vehicle";

type StoredVehicleType =
  | "bicycle"
  | "motorcycle"
  | "car";

const MOTORBIKE_REGISTRATION_PATTERN =
  /^KM[A-HJ-NP-Z]{2}[0-9]{3}[A-HJ-NP-Z]$/;

const VEHICLE_REGISTRATION_PATTERN =
  /^K[A-HJ-NP-Z]{2}[0-9]{3}[A-HJ-NP-Z]$/;

/* -------------------------------------------------------------------------- */
/* VEHICLE NORMALIZATION                                                      */
/* -------------------------------------------------------------------------- */

function normalizeVehicleType(
  value: string,
): RunnerVehicleType | null {
  switch (value.trim().toLowerCase()) {
    case "bike":
    case "bicycle":
      return "bike";

    case "motorbike":
    case "motorcycle":
      return "motorbike";

    case "vehicle":
    case "car":
    case "van":
    case "other":
      return "vehicle";

    default:
      return null;
  }
}

function toStoredVehicleType(
  value: RunnerVehicleType,
): StoredVehicleType {
  switch (value) {
    case "bike":
      return "bicycle";

    case "motorbike":
      return "motorcycle";

    case "vehicle":
      return "car";
  }
}

function compactKenyanRegistration(
  value: string,
): string {
  return value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function normalizeKenyanRegistration(
  value: string,
  vehicleType: RunnerVehicleType,
): string {
  const compact = compactKenyanRegistration(value);

  if (vehicleType === "motorbike") {
    return compact.length > 4
      ? `${compact.slice(0, 4)} ${compact.slice(4)}`
      : compact;
  }

  if (vehicleType === "vehicle") {
    return compact.length > 3
      ? `${compact.slice(0, 3)} ${compact.slice(3)}`
      : compact;
  }

  return "";
}

function isValidKenyanRegistration(
  value: string,
  vehicleType: RunnerVehicleType,
): boolean {
  const compact = compactKenyanRegistration(value);

  if (vehicleType === "motorbike") {
    return MOTORBIKE_REGISTRATION_PATTERN.test(compact);
  }

  if (vehicleType === "vehicle") {
    return VEHICLE_REGISTRATION_PATTERN.test(compact);
  }

  return true;
}

function registrationValidationMessage(
  vehicleType: RunnerVehicleType,
): string {
  return vehicleType === "motorbike"
    ? "Enter a valid Kenyan motorcycle registration number, for example KMAB 123."
    : "Enter a valid Kenyan vehicle registration number, for example KDA 123A.";
}

function isVehicleRegistrationUniqueViolation(
  cause: unknown,
): boolean {
  if (
    cause === null ||
    typeof cause !== "object"
  ) {
    return false;
  }

  const databaseError = cause as {
    code?: unknown;
    constraint?: unknown;
  };

  return (
    databaseError.code === "23505" &&
    databaseError.constraint ===
      "runner_profiles_vehicle_registration_normalized_uidx"
  );
}

/* -------------------------------------------------------------------------- */
/* RESPONSE SHAPING                                                           */
/* -------------------------------------------------------------------------- */

function shapeRunner(row: RunnerProfileRow) {
  const acceptanceSampleSize = Number(row.acceptance_sample_size ?? 0);
  const cancellationSampleSize = Number(row.cancellation_sample_size ?? 0);
  const cancellationCount = Number(row.cancellation_count ?? 0);

  return {
    id: row.id,
    phone: row.phone_e164,
    email: row.email,
    fullName: row.full_name,
    accountStatus: row.account_status,
    verificationStatus: row.verification_status,
    serviceArea: row.service_area,
    vehicleType: normalizeVehicleType(
      row.vehicle_type ?? "",
    ) ?? row.vehicle_type,
    vehicleRegistration: row.vehicle_registration,

    profileComplete: Boolean(
      row.full_name &&
      row.full_name.trim().length >= 2 &&
      row.service_area &&
      row.service_area.trim().length >= 2 &&
      row.vehicle_type,
    ),

    ratingAverage: Number(row.rating_average),
    ratingCount: Number(row.rating_count ?? 0),
    ratingDeduction: Number(row.rating_deduction ?? 0),

    acceptanceRate: Number(row.acceptance_rate),
    acceptanceScore: Number(row.acceptance_rate),
    acceptanceSampleSize,
    acceptedOfferCount: Number(row.accepted_offer_count ?? 0),

    cancellationRate: row.cancellation_rate === null ? null : Number(row.cancellation_rate),
    cancellationSampleSize,
    cancellationCount,

    performancePoints: Number(row.performance_points ?? 0),
    performanceTierKey: row.current_tier_key || "silver",
    performanceTier: row.current_tier_label || "Silver",
    performanceTierPointsRequired: row.current_tier_points_required === null ? null : Number(row.current_tier_points_required),
    performanceTierPurpose: row.current_tier_purpose || "",
    performanceTierBenefits: Array.isArray(row.current_tier_benefits) ? row.current_tier_benefits : [],
    performanceTierSupportPriority: Number(row.current_tier_support_priority ?? 0),
    performanceTierSupportTargetMinutes: row.current_tier_support_target_minutes === null ? null : Number(row.current_tier_support_target_minutes),
    performanceTierDistanceCreditMeters: Number(row.current_tier_distance_credit_meters ?? 0),
    nextPerformanceTierKey: row.next_tier_key,
    nextPerformanceTier: row.next_tier_label,
    nextPerformanceTierPoints: row.next_tier_points === null
      ? null
      : Number(row.next_tier_points),
    nextPerformanceTierMaximumCancellationRate: row.next_tier_maximum_cancellation_rate === null
      ? null
      : Number(row.next_tier_maximum_cancellation_rate),
    nextPerformanceTierMinimumAcceptanceScore: row.next_tier_minimum_acceptance_score === null ? null : Number(row.next_tier_minimum_acceptance_score),
    nextPerformanceTierMinimumRating: row.next_tier_minimum_rating === null ? null : Number(row.next_tier_minimum_rating),
    nextPerformanceTierMinimumCompletedErrands: row.next_tier_minimum_completed_errands === null ? null : Number(row.next_tier_minimum_completed_errands),
    nextPerformanceTierPurpose: row.next_tier_purpose || null,
    nextPerformanceTierBenefits: Array.isArray(row.next_tier_benefits) ? row.next_tier_benefits : [],
    nextPerformanceTierSupportPriority: row.next_tier_support_priority === null ? null : Number(row.next_tier_support_priority),
    nextPerformanceTierSupportTargetMinutes: row.next_tier_support_target_minutes === null ? null : Number(row.next_tier_support_target_minutes),
    nextPerformanceTierDistanceCreditMeters: row.next_tier_distance_credit_meters === null ? null : Number(row.next_tier_distance_credit_meters),
    performancePeriodStart: row.period_start,
    performancePeriodEnd: row.period_end,

    availability: {
      isOnline: row.is_online,
      lastHeartbeatAt: row.last_heartbeat_at,
    },
  };
}
/* -------------------------------------------------------------------------- */
/* GET /api/runner/me                                                         */
/* -------------------------------------------------------------------------- */

export async function GET(request: Request) {
  try {
    const auth = await authenticateRunner(request);

    if (auth.response) {
      return auth.response;
    }

    const result = await query<RunnerProfileRow>(
      `SELECT
         GREATEST(
           0,
           LEAST(
             5,
             COALESCE(ratings.rating_average, 5.00) + COALESCE(reputation.rating_delta, 0)
           )
         )::numeric(4,2) AS rating_average,
         COALESCE(ratings.rating_count, 0)::int AS rating_count,
         GREATEST(0, -COALESCE(reputation.rating_delta, 0))::numeric(8,2) AS rating_deduction,
         acceptance.acceptance_sample_size,
         acceptance.accepted_offer_count,
         acceptance.acceptance_rate,
         cancellation.cancellation_sample_size,
         cancellation.cancellation_count,
         CASE
           WHEN cancellation.cancellation_sample_size = 0 THEN NULL
           ELSE ROUND(
             cancellation.cancellation_count::numeric
             / cancellation.cancellation_sample_size * 100,
             1
           )
         END AS cancellation_rate,
         points.performance_points,
         current_tier.tier_key AS current_tier_key,
         current_tier.label AS current_tier_label,
         current_tier.points_required AS current_tier_points_required,
         next_tier.tier_key AS next_tier_key,
         next_tier.label AS next_tier_label,
         next_tier.points_required AS next_tier_points,
         next_tier.maximum_cancellation_rate AS next_tier_maximum_cancellation_rate,
         date_trunc('quarter', now())::date::text AS period_start,
         (date_trunc('quarter', now()) + interval '3 months')::date::text AS period_end,
         a.id,
         a.phone_e164,
         a.email,
         a.full_name,
         a.account_status,
         a.verification_status,
         p.service_area,
         p.vehicle_type,
         p.vehicle_registration,
         COALESCE(v.is_online, false) AS is_online,
         v.last_heartbeat_at
       FROM public.runner_accounts AS a
       LEFT JOIN public.runner_profiles AS p
         ON p.runner_id = a.id
       LEFT JOIN public.runner_availability AS v
         ON v.runner_id = a.id
       LEFT JOIN LATERAL (
         SELECT
           ROUND(AVG(r.score)::numeric, 2) AS rating_average,
           COUNT(*)::int AS rating_count
         FROM public.runner_service_ratings AS r
         WHERE r.runner_id = a.id
       ) AS ratings ON true
       LEFT JOIN LATERAL (
         SELECT COALESCE(SUM(e.delta), 0)::numeric(8,2) AS rating_delta
         FROM public.runner_reputation_events AS e
         WHERE e.subject_type = 'runner'
           AND e.subject_ref = a.id::text
       ) AS reputation ON true
       LEFT JOIN LATERAL (
         SELECT
           COUNT(*)::int AS acceptance_sample_size,
           COUNT(*) FILTER (WHERE offer.offer_status = 'accepted')::int AS accepted_offer_count,
           GREATEST(
             0,
             LEAST(
               100,
               100
                 + COUNT(*) FILTER (WHERE offer.offer_status = 'accepted')
                 - COUNT(*) FILTER (WHERE offer.offer_status = 'declined')
                 - COUNT(*) FILTER (WHERE offer.offer_status = 'expired')
             )
           )::numeric(5,1) AS acceptance_rate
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
           COUNT(*)::int AS cancellation_sample_size,
           COUNT(*) FILTER (WHERE recent.runner_cancelled)::int AS cancellation_count
         FROM (
           SELECT
             j.id,
             (runner_cancellation.id IS NOT NULL) AS runner_cancelled
           FROM public.runner_jobs AS j
           LEFT JOIN LATERAL (
             SELECT c.id, c.created_at
             FROM public.runner_job_cancellations AS c
             WHERE c.job_id = j.id
               AND c.runner_id = a.id
               AND c.cancelled_by = 'runner'
               AND c.cancellation_stage IN ('accepted', 'in_progress')
             ORDER BY c.created_at DESC, c.id DESC
             LIMIT 1
           ) AS runner_cancellation ON true
           WHERE j.accepted_runner_id = a.id
             AND j.accepted_at IS NOT NULL
             AND (j.status = 'completed' OR runner_cancellation.id IS NOT NULL)
           ORDER BY
             COALESCE(j.completed_at, runner_cancellation.created_at, j.updated_at) DESC,
             j.id DESC
           LIMIT 100
         ) AS recent
       ) AS cancellation ON true
       LEFT JOIN LATERAL (
         SELECT COALESCE(SUM(e.points), 0)::int AS performance_points
         FROM public.runner_performance_point_events AS e
         WHERE e.runner_id = a.id
           AND e.period_start = date_trunc('quarter', now())::date
       ) AS points ON true
       LEFT JOIN LATERAL (
         SELECT t.tier_key, t.label, t.sort_order, t.points_required, t.purpose, t.benefits,
                t.support_priority, t.support_response_target_minutes,
                t.dispatch_distance_credit_meters
         FROM public.runner_performance_tiers AS t
         WHERE t.tier_key = COALESCE(
           (
             SELECT h.tier_after_key
             FROM public.runner_performance_tier_history AS h
             WHERE h.runner_id = a.id
             ORDER BY h.period_end DESC, h.evaluated_at DESC
             LIMIT 1
           ),
           'silver'
         )
                    LIMIT 1
       ) AS current_tier ON true
       LEFT JOIN LATERAL (
         SELECT t.tier_key, t.label, t.points_required,
                t.maximum_cancellation_rate, t.minimum_acceptance_score,
                t.minimum_rating, t.minimum_completed_errands,
                t.purpose, t.benefits, t.support_priority,
                t.support_response_target_minutes,
                t.dispatch_distance_credit_meters
         FROM public.runner_performance_tiers AS t
         WHERE t.is_active = true
           AND t.sort_order > current_tier.sort_order
         ORDER BY t.sort_order ASC
         LIMIT 1
       ) AS next_tier ON true
       WHERE a.id = $1
       LIMIT 1`,
      [auth.runner.id],
    );

    const row = result.rows[0];

    if (!row) {
      return errorResponse(
        "Runner profile not found.",
        404,
      );
    }

    return NextResponse.json(
      {
        runner: shapeRunner(row),
      },
      {
        headers: {
          "Cache-Control": "no-store, private",
        },
      },
    );
  } catch (cause) {
    console.error(
      "[SaMi Runner profile] Read failed.",
      cause instanceof Error
        ? cause.message
        : "unknown error",
    );

    return errorResponse(
      "Your Runner profile could not be loaded.",
      503,
    );
  }
}

/* -------------------------------------------------------------------------- */
/* PUT /api/runner/me                                                         */
/* -------------------------------------------------------------------------- */

export async function PUT(request: Request) {
  const auth = await authenticateRunner(request);

  if (auth.response) {
    return auth.response;
  }

  const body: unknown = await request.json().catch(
    () => null,
  );

  if (
    !isRecord(body) ||
    typeof body.fullName !== "string" ||
    typeof body.serviceArea !== "string" ||
    typeof body.vehicleType !== "string"
  ) {
    return errorResponse(
      "Complete the required Runner profile details.",
    );
  }

  const fullName = body.fullName
    .trim()
    .replace(/\s+/g, " ");

  const serviceArea = body.serviceArea
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 120);

  const vehicleType = normalizeVehicleType(
    body.vehicleType,
  );

  if (!vehicleType) {
    return errorResponse(
      "Choose Bicycle, Motorbike or Vehicle.",
    );
  }

  const storedVehicleType =
    toStoredVehicleType(vehicleType);

  const rawRegistration =
    typeof body.vehicleRegistration === "string"
      ? body.vehicleRegistration
      : "";

  const compactRegistration =
    compactKenyanRegistration(rawRegistration);

  const vehicleRegistration =
    vehicleType === "bike"
      ? ""
      : normalizeKenyanRegistration(
          compactRegistration,
          vehicleType,
        );

  if (fullName.length < 2 || fullName.length > 120) {
    return errorResponse(
      "Your full name must be between 2 and 120 characters.",
    );
  }

  if (
    serviceArea.length < 2 ||
    serviceArea.length > 120
  ) {
    return errorResponse(
      "Enter your main service area.",
    );
  }

  if (
    vehicleType !== "bike" &&
    !isValidKenyanRegistration(
      compactRegistration,
      vehicleType,
    )
  ) {
    return errorResponse(
      registrationValidationMessage(vehicleType),
    );
  }

  const savedRegistration =
    vehicleType === "bike"
      ? null
      : vehicleRegistration;

  const client = await databasePool().connect();

  let transactionStarted = false;

  try {
    await client.query("BEGIN");
    transactionStarted = true;

    // Lock the Runner account before changing details
    // that influence verification or document requirements.
    const accountResult = await client.query<{
      account_status: string;
      verification_status: string;
    }>(
      `SELECT
         account_status,
         verification_status
       FROM public.runner_accounts
       WHERE id = $1
       LIMIT 1
       FOR UPDATE`,
      [auth.runner.id],
    );

    const account = accountResult.rows[0];

    if (!account) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return errorResponse(
        "Runner account not found.",
        404,
      );
    }

    if (
      ["suspended", "closed"].includes(
        account.account_status,
      )
    ) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return errorResponse(
        "This Runner account cannot be updated.",
        403,
      );
    }

    if (
      ["submitted", "approved"].includes(
        account.verification_status,
      )
    ) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return errorResponse(
        "Your profile cannot be changed while your application is under review or after approval. Contact SaMi Operations if your verified details need to change.",
        409,
      );
    }

    /*
     * Check whether another Runner already owns this plate.
     * The current Runner is excluded so they can save
     * their own existing registration again.
     */
    if (savedRegistration) {
      const duplicateResult =
        await client.query<{ runner_id: string }>(
          `SELECT runner_id
           FROM public.runner_profiles
           WHERE regexp_replace(
             upper(btrim(vehicle_registration)),
             '[^A-Z0-9]',
             '',
             'g'
           ) = $1
             AND runner_id <> $2
           LIMIT 1`,
          [
            compactRegistration,
            auth.runner.id,
          ],
        );

      if (duplicateResult.rows.length > 0) {
        await client.query("ROLLBACK");
        transactionStarted = false;

        return errorResponse(
          "This vehicle registration is already registered to another SaMi Runner. Use a different vehicle registration number.",
          409,
        );
      }
    }

    await client.query(
      `UPDATE public.runner_accounts
       SET
         full_name = $2,
         account_status = 'pending_verification',
         updated_at = now()
       WHERE id = $1`,
      [
        auth.runner.id,
        fullName,
      ],
    );

    await client.query(
      `INSERT INTO public.runner_profiles (
         runner_id,
         service_area,
         vehicle_type,
         vehicle_registration,
         updated_at
       )
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (runner_id)
       DO UPDATE SET
         service_area = EXCLUDED.service_area,
         vehicle_type = EXCLUDED.vehicle_type,
         vehicle_registration = EXCLUDED.vehicle_registration,
         updated_at = now()`,
      [
        auth.runner.id,
        serviceArea,
        storedVehicleType,
        savedRegistration,
      ],
    );

    await client.query("COMMIT");
    transactionStarted = false;

    return NextResponse.json(
      {
        ok: true,
        message: "Your Runner profile has been saved.",
      },
      {
        headers: {
          "Cache-Control": "no-store, private",
        },
      },
    );
  } catch (cause) {
    if (transactionStarted) {
      await client.query("ROLLBACK").catch(
        () => undefined,
      );
    }

    /*
     * The unique database index is the final protection
     * when two Runner accounts submit the same plate
     * at almost exactly the same time.
     */
    if (isVehicleRegistrationUniqueViolation(cause)) {
      return errorResponse(
        "This vehicle registration is already registered to another SaMi Runner. Use a different vehicle registration number.",
        409,
      );
    }

    console.error(
      "[SaMi Runner profile] Update failed.",
      cause instanceof Error
        ? cause.message
        : "unknown error",
    );

    return errorResponse(
      "Your Runner profile could not be saved.",
      503,
    );
  } finally {
    client.release();
  }
}
