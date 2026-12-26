import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth";

import {
  databasePool as customerDatabasePool,
} from "@/lib/db";

import {
  databasePool as runnerDatabasePool,
} from "@/apps/runner/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

type RouteContext = {
  params: Promise<{ id: string }> | { id: string };
};

type CustomerErrandLocationAccess = {
  id: string;
  status: string;
  provider_id: string | null;
};

type RunnerLocationRow = {
  latitude: number | string;
  longitude: number | string;
  accuracy_meters: number | string | null;
  heading_degrees: number | string | null;
  speed_meters_per_second: number | string | null;
  captured_at: string;
  age_seconds: number | string;
};

type RunnerNavigationProgressRow = {
  navigation_stage: "pickup" | "delivery";
  eta_seconds: number | string;
  distance_remaining_meters: number | string;
  updated_at: string;
};

const LOCATION_FRESHNESS_SECONDS = 90;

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

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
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

function validCoordinate(
  value: string | number,
  minimum: number,
  maximum: number,
): number | null {
  const parsed = Number(value);

  if (
    !Number.isFinite(parsed) ||
    parsed < minimum ||
    parsed > maximum
  ) {
    return null;
  }

  return parsed;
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
    const errandId = params?.id;

    if (!isUuid(errandId)) {
      return respond(
        "Invalid errand identifier.",
        400,
      );
    }

    // First verify ownership in the Customer database.
    // Runner references remain separate from Customer provider IDs.
    const customerResult =
      await customerDatabasePool().query<CustomerErrandLocationAccess>(
        `SELECT
           e.id::text AS id,
           e.status,
           e.provider_id::text AS provider_id

         FROM public.errands AS e

         WHERE e.id = $1::uuid
           AND e.customer_id = $2

         LIMIT 1`,
        [
          errandId,
          user.id,
        ],
      );

    const errand = customerResult.rows[0];

    if (!errand) {
      return respond(
        "Errand not found.",
        404,
      );
    }

    // Legacy provider assignments must continue using their
    // existing Customer-provider location implementation.
    if (errand.provider_id !== null) {
      return NextResponse.json(
        {
          location: null,
          source: "legacy_provider",
          serverTime: new Date().toISOString(),
        },
        {
          headers: {
            "Cache-Control": "no-store, private",
          },
        },
      );
    }

    // The Customer errand may still say "assigned" while the Runner
    // integration event is being projected. The Runner database is the
    // authority for whether an automatic-dispatch job has actually been accepted.
    if (!["assigned", "accepted", "in_progress", "completion_submitted"].includes(errand.status)) {
      return NextResponse.json(
        {
          location: null,
          source: "runner",
          serverTime: new Date().toISOString(),
        },
        {
          headers: {
            "Cache-Control": "no-store, private",
          },
        },
      );
    }

    const runnerJobResult = await runnerDatabasePool().query<{
      job_id: string;
      runner_id: string;
      status: string;
      errand_stage: string;
      route_stop_index: number | string;
    }>(
      `SELECT
         j.id::text AS job_id,
         j.accepted_runner_id::text AS runner_id,
         j.status,
         j.errand_stage,
         j.route_stop_index
       FROM public.runner_jobs AS j
       WHERE j.customer_errand_ref = $1
         AND j.source_projection->>'source' = 'automatic_dispatch'
         AND (
           j.status IN ('accepted', 'in_progress')
           OR ($2::text IN ('in_progress', 'completion_submitted') AND j.status = 'completed')
         )
         AND j.accepted_runner_id IS NOT NULL
       ORDER BY j.accepted_at DESC NULLS LAST
       LIMIT 1`,
      [errand.id, errand.status],
    );
    const runnerJob = runnerJobResult.rows[0] ?? null;

    if (!runnerJob || !isUuid(runnerJob.runner_id) || !isUuid(runnerJob.job_id)) {
      return NextResponse.json(
        {
          location: null,
          navigationProgress: null,
          errandStage: null,
          routeStopIndex: 0,
          source: "runner",
          serverTime: new Date().toISOString(),
        },
        {
          headers: {
            "Cache-Control": "no-store, private",
          },
        },
      );
    }

    const runnerId = runnerJob.runner_id;
    const runnerJobId = runnerJob.job_id;
    const runnerErrandStage = [
      "accepted",
      "pickup_en_route",
      "pickup_arrived",
      "delivery_in_progress",
      "delivery_arrived",
    ].includes(runnerJob.errand_stage)
      ? runnerJob.errand_stage
      : null;
    const runnerRouteStopIndex = Math.max(
      0,
      Math.floor(Number(runnerJob.route_stop_index ?? 0)) || 0,
    );

    // Retrieve the Runner's authoritative Mapbox navigation progress.
    // This query is independent of GPS freshness, so the last saved
    // ETA remains available if the Runner app disconnects.
    const navigationResult =
      await runnerDatabasePool().query<RunnerNavigationProgressRow>(
        `SELECT
           p.navigation_stage,
           p.eta_seconds,
           p.distance_remaining_meters,
           p.updated_at::text AS updated_at

         FROM public.runner_job_navigation_progress AS p

         INNER JOIN public.runner_jobs AS j
           ON j.id = p.job_id

         WHERE j.id = $1::uuid
           AND j.accepted_runner_id = $2::uuid
           AND p.runner_id = $2::uuid

           AND j.source_projection->>'source'
             = 'automatic_dispatch'

           AND j.status IN ('accepted', 'in_progress')

           AND (
             (
               p.navigation_stage = 'pickup'
               AND j.errand_stage IN ('accepted', 'pickup_en_route')
             )
             OR
             (
               p.navigation_stage = 'delivery'
               AND j.errand_stage = 'delivery_in_progress'
             )
           )

         ORDER BY p.updated_at DESC
         LIMIT 1`,
        [
          runnerJobId,
          runnerId,
        ],
      );

    const navigationRow = navigationResult.rows[0] ?? null;

    const navigationProgress = navigationRow
      ? {
          stage: navigationRow.navigation_stage,
          etaSeconds: Number(navigationRow.eta_seconds),
          distanceRemainingMeters: Number(
            navigationRow.distance_remaining_meters,
          ),
          updatedAt: navigationRow.updated_at,
        }
      : null;

    // Retrieve the latest location for the exact accepted Runner job
    // resolved above. Both job and Runner IDs remain part of the match.
    const runnerResult = runnerJob.status === "completed"
      ? await runnerDatabasePool().query<RunnerLocationRow>(
          `SELECT latitude, longitude, accuracy_meters, heading_degrees,
                  speed_meters_per_second, captured_at::text AS captured_at,
                  GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (now() - captured_at))))::integer AS age_seconds
           FROM public.runner_job_completion_location_snapshots
           WHERE job_id = $1::uuid AND runner_id = $2::uuid AND captured_at <= now()
           LIMIT 1`,
          [runnerJobId, runnerId],
        )
      : await runnerDatabasePool().query<RunnerLocationRow>(
          `SELECT l.latitude, l.longitude, l.accuracy_meters, l.heading_degrees,
                  l.speed_meters_per_second, l.captured_at::text AS captured_at,
                  GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (now() - l.captured_at))))::integer AS age_seconds
           FROM public.runner_live_locations AS l
           INNER JOIN public.runner_jobs AS j ON j.id = l.job_id
           WHERE j.id = $1::uuid AND j.accepted_runner_id = $2::uuid
             AND l.runner_id = $2::uuid
             AND j.source_projection->>'source' = 'automatic_dispatch'
             AND j.status IN ('accepted', 'in_progress') AND l.captured_at <= now()
           ORDER BY l.captured_at DESC
           LIMIT 1`,
          [runnerJobId, runnerId],
        );

    const row = runnerResult.rows[0];
        const locationAgeSeconds = row
      ? Math.max(0, Math.floor(Number(row.age_seconds)))
      : null;

    if (!row) {
      return NextResponse.json(
        {
          location: null,
          navigationProgress,
          errandStage: runnerErrandStage,
          routeStopIndex: runnerRouteStopIndex,
          source: "runner",
          serverTime: new Date().toISOString(),
        },
        {
          headers: {
            "Cache-Control": "no-store, private",
          },
        },
      );
    }

    const latitude = validCoordinate(
      row.latitude,
      -90,
      90,
    );

    const longitude = validCoordinate(
      row.longitude,
      -180,
      180,
    );

    if (
      latitude === null ||
      longitude === null
    ) {
      return respond(
        "The Runner location data is invalid.",
        502,
      );
    }

    const accuracy = nullableNumber(
      row.accuracy_meters,
    );

    const heading = nullableNumber(
      row.heading_degrees,
    );

    const speed = nullableNumber(
      row.speed_meters_per_second,
    );

    return NextResponse.json(
      {
        location: {
          latitude,
          longitude,

          accuracyMeters:
            accuracy !== null && accuracy >= 0
              ? accuracy
              : null,

          headingDegrees:
            heading !== null &&
            heading >= 0 &&
            heading < 360
              ? heading
              : null,

          speedMetersPerSecond:
            speed !== null && speed >= 0
              ? speed
              : null,

          capturedAt: row.captured_at,
          isFresh:
            locationAgeSeconds !== null &&
            locationAgeSeconds <= LOCATION_FRESHNESS_SECONDS,
          ageSeconds: locationAgeSeconds,
        },
        navigationProgress,
        errandStage: runnerErrandStage,
        routeStopIndex: runnerRouteStopIndex,
        source: "runner",

        serverTime: new Date().toISOString(),
      },
      {
        headers: {
          "Cache-Control": "no-store, private",
        },
      },
    );
  } catch (cause) {
    console.error(
      "[Customer Runner live location]",
      cause instanceof Error
        ? cause.message
        : "Unknown location error.",
    );

    return respond(
      "Could not retrieve the Runner's live location.",
      503,
    );
  }
}