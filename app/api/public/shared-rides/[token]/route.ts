import { createHash } from "node:crypto";
import { NextResponse } from "next/server";

import { databasePool as customerDatabasePool } from "@/lib/db";
import { databasePool as runnerDatabasePool } from "@/apps/runner/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

type RouteContext = {
  params: Promise<{ token: string }> | { token: string };
};

type ShareRow = {
  errand_id: string;
  status: string;
  expires_at: string | null;
  destination_location: string | null;
  destination_latitude: number | string | null;
  destination_longitude: number | string | null;
  route_stops: unknown;
};

type Destination = {
  label: string;
  latitude: number;
  longitude: number;
};

type RunnerTransportType = "bicycle" | "motorbike" | "vehicle" | null;

function normalizeRunnerTransportType(value: unknown): RunnerTransportType {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (normalized === "bike" || normalized === "bicycle") return "bicycle";
  if (normalized === "motorbike" || normalized === "motorcycle") return "motorbike";
  if (normalized === "vehicle" || normalized === "car" || normalized === "van" || normalized === "other") return "vehicle";
  return null;
}

const ACTIVE_ERRAND_STATUSES = [
  "assigned",
  "accepted",
  "in_progress",
  "completion_submitted",
] as const;
const LOCATION_FRESHNESS_SECONDS = 90;

function unavailable() {
  return NextResponse.json(
    { error: "This live ride link is no longer available." },
    { status: 404, headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } },
  );
}

function validCoordinate(value: unknown, min: number, max: number): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

function cleanLabel(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 160);
  return cleaned || fallback;
}

function parseDestinations(row: ShareRow): Destination[] {
  const destinations: Destination[] = [];
  const stops = Array.isArray(row.route_stops)
    ? row.route_stops
    : typeof row.route_stops === "string"
      ? (() => {
          try {
            const parsed: unknown = JSON.parse(row.route_stops as string);
            return Array.isArray(parsed) ? parsed : [];
          } catch {
            return [];
          }
        })()
      : [];

  for (const [index, value] of stops.entries()) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const stop = value as Record<string, unknown>;
    const latitude = validCoordinate(stop.latitude ?? stop.lat, -90, 90);
    const longitude = validCoordinate(stop.longitude ?? stop.lng, -180, 180);
    if (latitude === null || longitude === null) continue;
    destinations.push({
      label: cleanLabel(stop.label, `Stop ${index + 1}`),
      latitude,
      longitude,
    });
  }

  const finalLatitude = validCoordinate(row.destination_latitude, -90, 90);
  const finalLongitude = validCoordinate(row.destination_longitude, -180, 180);
  if (finalLatitude !== null && finalLongitude !== null) {
    destinations.push({
      label: cleanLabel(row.destination_location, "Final destination"),
      latitude: finalLatitude,
      longitude: finalLongitude,
    });
  }

  return destinations.slice(0, 6);
}

export async function GET(_request: Request, context: RouteContext) {
  const params = await context.params;
  const token = typeof params?.token === "string" ? params.token : "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return unavailable();

  const tokenHash = createHash("sha256").update(token).digest("hex");

  try {
    const shareResult = await customerDatabasePool().query<ShareRow>(
      `SELECT
         e.id::text AS errand_id,
         e.status,
         s.expires_at::text AS expires_at,
         e.destination_location,
         e.destination_latitude,
         e.destination_longitude,
         e.route_stops
       FROM public.errand_live_share_links AS s
       INNER JOIN public.errands AS e ON e.id = s.errand_id
       WHERE s.token_hash = $1
         AND s.revoked_at IS NULL
         AND (s.expires_at IS NULL OR s.expires_at > now())
         AND e.status = ANY($2::text[])
       LIMIT 1`,
      [tokenHash, [...ACTIVE_ERRAND_STATUSES]],
    );

    const share = shareResult.rows[0];
    if (!share) return unavailable();

    const destinations = parseDestinations(share);
    if (!destinations.length) return unavailable();

    const runnerJobResult = await runnerDatabasePool().query<{
      job_id: string;
      runner_id: string;
      status: string;
      vehicle_type: string | null;
    }>(
      `SELECT
         j.id::text AS job_id,
         j.accepted_runner_id::text AS runner_id,
         j.status,
         (
           SELECT v.vehicle_type
           FROM public.runner_accounts AS a
           INNER JOIN public.runner_vehicles AS v
             ON v.runner_id = a.id
           WHERE a.id = j.accepted_runner_id
             AND a.account_status = 'active'
             AND a.verification_status = 'approved'
             AND v.status = 'approved'
             AND v.is_active = true
           ORDER BY
             v.approved_at DESC NULLS LAST,
             v.updated_at DESC,
             v.created_at DESC
           LIMIT 1
         ) AS vehicle_type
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
      [share.errand_id, share.status],
    );

    const runnerJob = runnerJobResult.rows[0];
    if (!runnerJob) return unavailable();

    const locationQuery = runnerJob.status === "completed"
      ? `SELECT latitude, longitude, heading_degrees, speed_meters_per_second,
                captured_at::text AS captured_at,
                GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (now() - captured_at))))::integer AS age_seconds
         FROM public.runner_job_completion_location_snapshots
         WHERE job_id = $1::uuid AND runner_id = $2::uuid AND captured_at <= now()
         LIMIT 1`
      : `SELECT l.latitude, l.longitude, l.heading_degrees, l.speed_meters_per_second,
                l.captured_at::text AS captured_at,
                GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (now() - l.captured_at))))::integer AS age_seconds
         FROM public.runner_live_locations AS l
         INNER JOIN public.runner_jobs AS j ON j.id = l.job_id
         WHERE j.id = $1::uuid AND j.accepted_runner_id = $2::uuid
           AND l.runner_id = $2::uuid
           AND j.source_projection->>'source' = 'automatic_dispatch'
           AND j.status IN ('accepted', 'in_progress') AND l.captured_at <= now()
         ORDER BY l.captured_at DESC
         LIMIT 1`;
    const locationResult = await runnerDatabasePool().query<{
      latitude: number | string;
      longitude: number | string;
      heading_degrees: number | string | null;
      speed_meters_per_second: number | string | null;
      captured_at: string;
      age_seconds: number | string;
    }>(locationQuery, [runnerJob.job_id, runnerJob.runner_id]);

    const row = locationResult.rows[0];
    let runnerLocation: null | {
      latitude: number;
      longitude: number;
      headingDegrees: number | null;
      speedMetersPerSecond: number | null;
      capturedAt: string;
      ageSeconds: number;
      isFinal: boolean;
    } = null;

    if (row) {
      const latitude = validCoordinate(row.latitude, -90, 90);
      const longitude = validCoordinate(row.longitude, -180, 180);
      const ageSeconds = Math.max(0, Math.floor(Number(row.age_seconds)));
      if (
        latitude !== null &&
        longitude !== null &&
        Number.isFinite(ageSeconds) &&
        (runnerJob.status === "completed" || ageSeconds <= LOCATION_FRESHNESS_SECONDS)
      ) {
        const heading = row.heading_degrees === null ? null : Number(row.heading_degrees);
        const speed = row.speed_meters_per_second === null ? null : Number(row.speed_meters_per_second);
        runnerLocation = {
          latitude,
          longitude,
          headingDegrees: heading !== null && Number.isFinite(heading) && heading >= 0 && heading < 360 ? heading : null,
          speedMetersPerSecond: speed !== null && Number.isFinite(speed) && speed >= 0 ? speed : null,
          capturedAt: row.captured_at,
          ageSeconds,
          isFinal: runnerJob.status === "completed",
        };
      }
    }

    return NextResponse.json(
      {
        destinations,
        runnerLocation,
        runnerTransportType: normalizeRunnerTransportType(runnerJob.vehicle_type),
        expiresAt: share.expires_at,
        serverTime: new Date().toISOString(),
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate",
          Pragma: "no-cache",
        },
      },
    );
  } catch (cause) {
    console.error(
      "[Public shared ride tracking]",
      cause instanceof Error ? cause.message : "Unknown error.",
    );
    return NextResponse.json(
      { error: "Live tracking is temporarily unavailable. Please retry shortly." },
      {
        status: 503,
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate",
          Pragma: "no-cache",
          "Retry-After": "5",
        },
      },
    );
  }
}
