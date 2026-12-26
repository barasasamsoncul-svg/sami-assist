import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { databasePool as runnerDatabasePool } from "@/apps/runner/server/db";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type RouteContext = {
  params: Promise<{ id: string }> | { id: string };
};

type CustomerErrandStatus =
  | "requested"
  | "quoted"
  | "assigned"
  | "accepted"
  | "in_progress"
  | "completion_submitted"
  | "completed"
  | "cancelled"
  | "disputed";

type CustomerErrandStage =
  | "finding_runner"
  | "runner_found"
  | "tracking"
  | "completion"
  | "closed";

 type RunnerErrandStage =
  | "accepted"
  | "pickup_en_route"
  | "pickup_arrived"
  | "delivery_in_progress"
  | "delivery_arrived";

type CustomerErrandRow = {
  id: string;
  public_code: string;
  title: string;
  category: string;
  description: string;
  status: string;
  provider_id: string | null;

  runner_ref: string | null;
  runner_full_name: string | null;
  runner_photo_url: string | null;
  runner_rating_average: string | null;
  runner_rating_count: number | string | null;
  runner_completed_jobs: number | string | null;
  runner_verified: boolean | null;
  runner_service_area: string | null;
  runner_job_status: string | null;
  runner_errand_stage: string | null;
  created_at: Date | string;
};

const STATUS_STAGES: Record<
  CustomerErrandStatus,
  CustomerErrandStage
> = {
  requested: "finding_runner",
  quoted: "finding_runner",
  assigned: "runner_found",
  accepted: "runner_found",
  in_progress: "tracking",
  completion_submitted: "completion",
  completed: "closed",
  cancelled: "closed",
  disputed: "closed",
};

const CANCELLABLE_STATUSES = new Set<string>([
  "requested",
  "quoted",
]);

const VALID_STATUSES = new Set<string>(
  Object.keys(STATUS_STAGES),
);

const RUNNER_VISIBLE_STATUSES = new Set<string>([
  "accepted",
  "in_progress",
  "completion_submitted",
]);

function respond(
  message: string,
  status: number,
) {
  return NextResponse.json(
    { error: message },
    {
      status,
      headers: {
        "Cache-Control": "no-store, private",
      },
    },
  );
}

function validErrandId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.trim().length <= 128
  );
}

function cleanOptionalText(
  value: string | null,
  maximum = 300,
): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const cleaned = value.trim().slice(0, maximum);

  return cleaned || null;
}

function safePhotoUrl(
  value: string | null,
): string | null {
  const cleaned = cleanOptionalText(value, 2048);

  if (!cleaned) {
    return null;
  }

  try {
    const parsed = new URL(cleaned);

    if (
      parsed.protocol !== "https:" &&
      parsed.protocol !== "http:"
    ) {
      return null;
    }

    return parsed.toString();
  } catch {
    return null;
  }
}

function nullableNumber(
  value: string | number | null,
): number | null {
  if (value === null || value === undefined) {
    return null;
  }

  const parsed = Number(value);

  return Number.isFinite(parsed)
    ? parsed
    : null;
}

function nonNegativeInteger(
  value: string | number | null,
): number {
  const parsed = Number(value ?? 0);

  if (
    !Number.isSafeInteger(parsed) ||
    parsed < 0
  ) {
    return 0;
  }

  return parsed;
}

function buildRunnerProfile(
  row: CustomerErrandRow,
) {
  const runnerRef = cleanOptionalText(
    row.runner_ref,
    128,
  );

  const fullName = cleanOptionalText(
    row.runner_full_name,
    160,
  );
  
  const validRunnerStages = new Set<RunnerErrandStage>([
  "accepted",
  "pickup_en_route",
  "pickup_arrived",
  "delivery_in_progress",
  "delivery_arrived",
]);

const runnerStage =
  row.runner_errand_stage as RunnerErrandStage | null;

  if (
  !runnerRef ||
  !fullName ||
  !runnerStage ||
  !validRunnerStages.has(runnerStage)
) {
  return null;
}

  const ratingAverage = nullableNumber(
    row.runner_rating_average,
  );

  return {
    runnerRef,
    fullName,
    errandStage: runnerStage,
    photoUrl: safePhotoUrl(
      row.runner_photo_url,
    ),
    ratingAverage:
      ratingAverage !== null &&
      ratingAverage >= 0 &&
      ratingAverage <= 5
        ? ratingAverage
        : null,
    ratingCount: nonNegativeInteger(
      row.runner_rating_count,
    ),
    completedJobs: nonNegativeInteger(
      row.runner_completed_jobs,
    ),
    verified: row.runner_verified === true,

    // The Runner database does not currently expose a
    // trusted background-check field to this projection.
    // Never infer background-check completion from approval.
    backgroundChecked: false,

    serviceArea: cleanOptionalText(
      row.runner_service_area,
    ),
  };
}

export async function GET(
  request: Request,
  context: RouteContext,
) {
  try {
    const user = await getCurrentUser(request);

    if (!user) {
      return respond(
        "Authentication is required.",
        401,
      );
    }

    if (user.role !== "customer") {
      return respond(
        "Customer access is required.",
        403,
      );
    }

    const params = await context.params;
    const id = params?.id;

    if (!validErrandId(id)) {
      return respond(
        "Invalid errand identifier.",
        400,
      );
    }

    const result = await query<CustomerErrandRow>(
      `SELECT
         e.id::text AS id,
         e.public_code,
         e.title,
         e.category,
         e.description,
         e.status,
         e.created_at AS created_at,
         e.provider_id::text AS provider_id,
          p.runner_ref,
          p.runner_full_name,
          p.runner_photo_url,
          p.runner_rating_average::text
            AS runner_rating_average,
          p.runner_rating_count,
          p.runner_completed_jobs,
          p.runner_verified,
          p.runner_service_area,
          p.runner_job_status,
          p.runner_errand_stage

       FROM public.errands AS e

       LEFT JOIN public.customer_runner_assignment_projection AS p
         ON p.errand_id = e.id

       WHERE e.id::text = $1
         AND e.customer_id = $2

       LIMIT 1`,
      [id.trim(), user.id],
    );

    const errand = result.rows[0];

    if (!errand) {
      return respond(
        "Errand not found.",
        404,
      );
    }

    const runnerDispatchResult = await runnerDatabasePool().query<{
      job_id: string;
      job_status: string;
      errand_stage: string | null;
      accepted_runner_id: string | null;
      dispatch_status: string | null;
      search_deadline_at: Date | string | null;
    }>(
      `SELECT
         j.id::text AS job_id,
         j.status AS job_status,
         j.errand_stage,
         j.accepted_runner_id::text AS accepted_runner_id,
         d.dispatch_status,
         d.search_deadline_at
       FROM public.runner_jobs AS j
       LEFT JOIN public.runner_dispatch_state AS d ON d.job_id = j.id
       WHERE j.customer_errand_ref = $1
       LIMIT 1`,
      [errand.id],
    );
    const runnerDispatch = runnerDispatchResult.rows[0] ?? null;
    const errandCreatedAt =
      errand.created_at instanceof Date
        ? errand.created_at
        : new Date(errand.created_at);

    if (!Number.isFinite(errandCreatedAt.getTime())) {
      throw new Error("The customer errand creation timestamp is invalid.");
    }

    const inferredDeadline = new Date(
      errandCreatedAt.getTime() + 5 * 60 * 1000,
    );
    const storedDeadline = runnerDispatch?.search_deadline_at;
    const parsedStoredDeadline =
      storedDeadline instanceof Date
        ? storedDeadline
        : storedDeadline
          ? new Date(storedDeadline)
          : null;
    const searchDeadlineDate =
      parsedStoredDeadline &&
      Number.isFinite(parsedStoredDeadline.getTime())
        ? parsedStoredDeadline
        : inferredDeadline;

    if (!Number.isFinite(searchDeadlineDate.getTime())) {
      throw new Error("The Runner search deadline is invalid.");
    }

    const searchDeadlineAt = searchDeadlineDate.toISOString();
    const secondsRemaining = Math.max(
      0,
      Math.ceil(
        (searchDeadlineDate.getTime() - Date.now()) / 1000,
      ),
    );
    const dispatchStatus = runnerDispatch?.accepted_runner_id
      ? (runnerDispatch.job_status === "cancelled" ? "cancelled" : "accepted")
      : runnerDispatch?.dispatch_status === "cancelled" ? "cancelled"
      : runnerDispatch?.dispatch_status === "exhausted" ? "exhausted"
      : runnerDispatch?.job_status === "offered" ? "offering"
      : "searching";

    const status = String(errand.status);

    if (!VALID_STATUSES.has(status)) {
      return respond(
        "The errand has an unsupported status.",
        409,
      );
    }

    const typedStatus =
      status as CustomerErrandStatus;

    const stage = STATUS_STAGES[typedStatus];

    const projectedRunner =
      buildRunnerProfile(errand);

    // Never expose an automatic Runner assignment through
    // the legacy Customer provider identity relationship.
    const isAutomaticRunnerAssignment =
      errand.provider_id === null &&
      projectedRunner !== null;

    // Runner profile access is currently available only
    // during an active accepted errand.
    //
    // Completed errands require a separate explicit
    // visibility-expiry policy before profile access
    // can be enabled again.
    const canViewRunnerProfile =
      isAutomaticRunnerAssignment &&
      RUNNER_VISIBLE_STATUSES.has(typedStatus) &&
      RUNNER_VISIBLE_STATUSES.has(
        errand.runner_job_status ?? "",
      );

    // Runner submit_completion ends the Runner side of the errand even
    // while Customer confirmation is still pending. Keep profile details
    // available for the completion flow, but close communication channels.
    const canContactRunner =
      canViewRunnerProfile &&
      typedStatus !== "completion_submitted" &&
      errand.runner_job_status !== "completion_submitted" &&
      errand.runner_job_status !== "completed";

    const runner =
      canViewRunnerProfile
        ? projectedRunner
        : null;

    let pickupHasBeenVerified = false;
    if (runnerDispatch?.accepted_runner_id) {
      const verificationResult = await query<{ pickup_verified_at: Date | string | null }>(
        `SELECT pickup_verified_at
         FROM public.customer_errand_verification_codes
         WHERE errand_id = $1::uuid
         LIMIT 1`,
        [errand.id],
      );
      pickupHasBeenVerified = Boolean(verificationResult.rows[0]?.pickup_verified_at);
    }

    const canCancelBeforeRunner = CANCELLABLE_STATUSES.has(typedStatus) &&
      dispatchStatus !== "cancelled";
    const canCancelBeforePickup =
      ["assigned", "accepted", "in_progress"].includes(typedStatus) &&
      Boolean(runnerDispatch?.accepted_runner_id) &&
      ["accepted", "in_progress"].includes(runnerDispatch?.job_status ?? "") &&
      ["accepted", "pickup_en_route", "pickup_arrived"].includes(runnerDispatch?.errand_stage ?? "") &&
      !pickupHasBeenVerified;
    const canCancel = canCancelBeforeRunner || canCancelBeforePickup;

    const lifecycle = {
      errand: {
        id: errand.id,
        publicCode: errand.public_code,
        title: errand.title,
        category: errand.category,
        description: errand.description,
        status: typedStatus,
        stage,
      },

      runner,

      dispatch: {
        status: dispatchStatus,
        searchDeadlineAt,
        remainingSeconds: secondsRemaining,
      },

      access: {
        canViewRunnerProfile,
        canMessage: canContactRunner,
        canCall: canContactRunner,
        canCancel,

        runnerProfileVisibleUntil: null,
      },

      serverTime: new Date().toISOString(),
    };

    return NextResponse.json(
      { lifecycle },
      {
        headers: {
          "Cache-Control": "no-store, private",
        },
      },
    );
  } catch (cause) {
    console.error(
      "[Customer errand lifecycle]",
      cause instanceof Error
        ? cause.message
        : "Unknown error",
    );

    return respond(
      "Could not retrieve the errand status.",
      503,
    );
  }
}