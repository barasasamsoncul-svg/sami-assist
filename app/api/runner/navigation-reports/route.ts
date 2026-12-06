import { NextResponse } from "next/server";

import { authenticateRunner } from "@/apps/runner/server/auth";
import { query } from "@/apps/runner/server/db";
import { errorResponse, isRecord } from "@/apps/runner/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const REPORT_CATEGORIES = new Set([
  "accident",
  "road_hazard",
  "road_closure",
  "heavy_traffic",
]);
const EARTH_RADIUS_METERS = 6_371_000;
const REPORT_RADIUS_METERS = 1_500;

function validCoordinate(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function validUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export async function GET(request: Request) {
  try {
    const auth = await authenticateRunner(request);
    if (auth.response) return auth.response;

    const params = new URL(request.url).searchParams;
    const latitude = Number(params.get("latitude"));
    const longitude = Number(params.get("longitude"));

    if (
      !validCoordinate(latitude, -90, 90) ||
      !validCoordinate(longitude, -180, 180)
    ) {
      return errorResponse("A valid current location is required.");
    }

    const result = await query<{
      id: string;
      category: string;
      latitude: number;
      longitude: number;
      distance_meters: number | string;
      created_at: string;
      expires_at: string;
    }>(
      `SELECT
         r.id::text AS id,
         r.category,
         r.latitude,
         r.longitude,
         (
           $4::double precision * 2.0 * asin(sqrt(least(1.0,
             power(sin(radians(r.latitude - $1::double precision) / 2.0), 2) +
             cos(radians($1::double precision)) *
             cos(radians(r.latitude)) *
             power(sin(radians(r.longitude - $2::double precision) / 2.0), 2)
           )))
         ) AS distance_meters,
         r.created_at::text AS created_at,
         r.expires_at::text AS expires_at
       FROM public.runner_navigation_reports AS r
       WHERE r.expires_at > now()
         AND r.created_at > now() - interval '30 minutes'
         AND r.runner_id <> $3
         AND (
           $4::double precision * 2.0 * asin(sqrt(least(1.0,
             power(sin(radians(r.latitude - $1::double precision) / 2.0), 2) +
             cos(radians($1::double precision)) *
             cos(radians(r.latitude)) *
             power(sin(radians(r.longitude - $2::double precision) / 2.0), 2)
           )))
         ) <= $5::double precision
       ORDER BY r.created_at DESC
       LIMIT 25`,
      [latitude, longitude, auth.runner.id, EARTH_RADIUS_METERS, REPORT_RADIUS_METERS],
    );

    return NextResponse.json(
      {
        reports: result.rows.map((row) => ({
          id: row.id,
          category: row.category,
          latitude: Number(row.latitude),
          longitude: Number(row.longitude),
          distanceMeters: Math.round(Number(row.distance_meters)),
          createdAt: row.created_at,
          expiresAt: row.expires_at,
        })),
      },
      { headers: { "Cache-Control": "no-store, private" } },
    );
  } catch (cause) {
    console.error(
      "[SaMi Runner] Nearby navigation reports could not be loaded.",
      cause instanceof Error ? cause.message : "unknown error",
    );
    return errorResponse("Nearby road reports could not be loaded.", 503);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await authenticateRunner(request);
    if (auth.response) return auth.response;

    const body: unknown = await request.json().catch(() => null);
    if (!isRecord(body)) return errorResponse("A valid road report is required.");

    if (
      typeof body.category !== "string" ||
      !REPORT_CATEGORIES.has(body.category) ||
      !validCoordinate(body.latitude, -90, 90) ||
      !validCoordinate(body.longitude, -180, 180)
    ) {
      return errorResponse("Choose a valid report type and use your current location.");
    }

    const jobId = typeof body.jobId === "string" && body.jobId.trim()
      ? body.jobId.trim()
      : null;

    if (jobId) {
      if (!validUuid(jobId)) return errorResponse("Invalid errand identifier.");
      const activeJob = await query<{ id: string }>(
        `SELECT id::text AS id
         FROM public.runner_jobs
         WHERE id = $1
           AND accepted_runner_id = $2
           AND status IN ('accepted', 'in_progress')
         LIMIT 1`,
        [jobId, auth.runner.id],
      );
      if (!activeJob.rows[0]) {
        return errorResponse("Only an active errand can submit this report.", 403);
      }
    } else {
      const availability = await query<{ is_online: boolean }>(
        `SELECT is_online
         FROM public.runner_availability
         WHERE runner_id = $1
         LIMIT 1`,
        [auth.runner.id],
      );
      if (availability.rows[0]?.is_online !== true) {
        return errorResponse("Go online before reporting a road issue.", 403);
      }
    }

    const recent = await query<{ id: string }>(
      `SELECT id::text AS id
       FROM public.runner_navigation_reports
       WHERE runner_id = $1
         AND created_at > now() - interval '30 seconds'
       LIMIT 1`,
      [auth.runner.id],
    );
    if (recent.rows[0]) {
      return errorResponse("Please wait briefly before sending another road report.", 429);
    }

    const inserted = await query<{ id: string; expires_at: string }>(
      `INSERT INTO public.runner_navigation_reports (
         runner_id,
         job_id,
         category,
         latitude,
         longitude,
         expires_at
       )
       VALUES ($1, $2, $3, $4, $5, now() + interval '30 minutes')
       RETURNING id::text AS id, expires_at::text AS expires_at`,
      [auth.runner.id, jobId, body.category, body.latitude, body.longitude],
    );

    const report = inserted.rows[0];
    return NextResponse.json(
      { ok: true, reportId: report.id, expiresAt: report.expires_at },
      { status: 201, headers: { "Cache-Control": "no-store, private" } },
    );
  } catch (cause) {
    console.error(
      "[SaMi Runner] Road report submission failed.",
      cause instanceof Error ? cause.message : "unknown error",
    );
    return errorResponse("The road report could not be submitted.", 503);
  }
}