
import { NextResponse } from "next/server";

import { authenticateRunner } from "@/apps/runner/server/auth";
import { query } from "@/apps/runner/server/db";
import { errorResponse, isRecord } from "@/apps/runner/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ id: string }> | { id: string };
};

type NavigationProgressRow = {
  navigation_stage: "pickup" | "delivery";
  eta_seconds: number;
  distance_remaining_meters: number;
  updated_at: string;
};

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

export async function POST(
  request: Request,
  context: RouteContext,
) {
  try {
    const auth = await authenticateRunner(request);

    if (auth.response) {
      return auth.response;
    }

    const { id } = await context.params;

    if (!isUuid(id)) {
      return errorResponse("Invalid Runner job identifier.");
    }

    const body: unknown = await request.json().catch(() => null);

    if (!isRecord(body)) {
      return errorResponse("Navigation progress details are required.");
    }

    const stage = body.stage;
    const etaSeconds = body.etaSeconds;
    const distanceRemainingMeters =
      body.distanceRemainingMeters;

    if (
      (stage !== "pickup" && stage !== "delivery") ||
      typeof etaSeconds !== "number" ||
      !Number.isInteger(etaSeconds) ||
      etaSeconds < 0 ||
      etaSeconds > 86400 ||
      typeof distanceRemainingMeters !== "number" ||
      !Number.isInteger(distanceRemainingMeters) ||
      distanceRemainingMeters < 0 ||
      distanceRemainingMeters > 1000000
    ) {
      return errorResponse("Invalid navigation progress values.");
    }

    const result = await query<NavigationProgressRow>(
      `INSERT INTO public.runner_job_navigation_progress (
         job_id,
         runner_id,
         navigation_stage,
         eta_seconds,
         distance_remaining_meters,
         updated_at
       )
       SELECT
         j.id,
         j.accepted_runner_id,
         $3,
         $4,
         $5,
         now()
       FROM public.runner_jobs AS j
       WHERE j.id = $1::uuid
         AND j.accepted_runner_id = $2::uuid
         AND j.status IN ('accepted', 'in_progress')
         AND (
           (
             $3 = 'pickup'
             AND j.errand_stage IN ('accepted', 'pickup_en_route')
           )
           OR
           (
             $3 = 'delivery'
             AND j.errand_stage = 'delivery_in_progress'
           )
         )
       ON CONFLICT (job_id)
       DO UPDATE SET
         runner_id = EXCLUDED.runner_id,
         navigation_stage = EXCLUDED.navigation_stage,
         eta_seconds = EXCLUDED.eta_seconds,
         distance_remaining_meters =
           EXCLUDED.distance_remaining_meters,
         updated_at = now()
       RETURNING
         navigation_stage,
         eta_seconds,
         distance_remaining_meters,
         updated_at::text AS updated_at`,
      [
        id,
        auth.runner.id,
        stage,
        etaSeconds,
        distanceRemainingMeters,
      ],
    );

    const progress = result.rows[0];

    if (!progress) {
      return errorResponse(
        "Navigation progress does not match your assigned errand or its current stage.",
        409,
      );
    }

    return NextResponse.json(
      {
        ok: true,
        progress: {
          stage: progress.navigation_stage,
          etaSeconds: Number(progress.eta_seconds),
          distanceRemainingMeters: Number(
            progress.distance_remaining_meters,
          ),
          updatedAt: progress.updated_at,
        },
      },
      {
        headers: {
          "Cache-Control": "no-store, private",
        },
      },
    );
  } catch (cause) {
    console.error(
      "[SaMi Runner navigation progress] Save failed.",
      cause instanceof Error ? cause.message : "Unknown error",
    );

    return errorResponse(
      "Navigation progress could not be saved.",
      503,
    );
  }
}
