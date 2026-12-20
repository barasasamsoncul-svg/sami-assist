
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

type CustomerErrandAccess = {
  id: string;
  status: string;
  provider_id: string | null;
  runner_ref: string | null;
  runner_job_status: string | null;
};

type RunnerVehicleRow = {
  vehicle_type: string;
  vehicle_model: string | null;
  vehicle_registration: string | null;
};

const ACTIVE_STATUSES = new Set([
  "accepted",
  "in_progress",
  "completion_submitted",
]);

function respond(message: string, status: number) {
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

function cleanText(value: string | null): string | null {
  if (typeof value !== "string") return null;

  const cleaned = value.trim().slice(0, 120);
  return cleaned || null;
}

function emptyVehicleResponse() {
  return NextResponse.json(
    { vehicle: null },
    {
      headers: {
        "Cache-Control": "no-store, private",
      },
    },
  );
}

export async function GET(
  request: Request,
  context: RouteContext,
) {
  try {
    const user = await getCurrentUser(request);

    if (!user) {
      return respond("Authentication is required.", 401);
    }

    if (user.role !== "customer") {
      return respond("Customer access is required.", 403);
    }

    const params = await context.params;
    const errandId = params?.id;

    if (!isUuid(errandId)) {
      return respond("Invalid errand identifier.", 400);
    }

    // Verify Customer ownership and assignment access.
    const customerResult =
      await customerDatabasePool().query<CustomerErrandAccess>(
        `SELECT
           e.id::text AS id,
           e.status,
           e.provider_id::text AS provider_id,
           p.runner_ref,
           p.runner_job_status

         FROM public.errands AS e

         LEFT JOIN public.customer_runner_assignment_projection AS p
           ON p.errand_id = e.id

         WHERE e.id = $1::uuid
           AND e.customer_id = $2

         LIMIT 1`,
        [errandId, user.id],
      );

    const errand = customerResult.rows[0];

    if (!errand) {
      return respond("Errand not found.", 404);
    }

    if (errand.provider_id !== null) {
      return emptyVehicleResponse();
    }

    if (
      !isUuid(errand.runner_ref) ||
      !ACTIVE_STATUSES.has(errand.status) ||
      !ACTIVE_STATUSES.has(errand.runner_job_status ?? "")
    ) {
      return emptyVehicleResponse();
    }

    // Retrieve only the currently active, approved vehicle
    // assigned to the Runner who accepted this exact errand.
    const runnerResult =
      await runnerDatabasePool().query<RunnerVehicleRow>(
        `SELECT
           v.vehicle_type,
           v.vehicle_model,
           v.vehicle_registration

         FROM public.runner_jobs AS j

         INNER JOIN public.runner_accounts AS a
           ON a.id = j.accepted_runner_id

         INNER JOIN public.runner_vehicles AS v
           ON v.runner_id = a.id

         WHERE j.customer_errand_ref = $1
           AND j.accepted_runner_id = $2::uuid

           AND j.source_projection->>'source'
             = 'automatic_dispatch'

           AND j.status IN (
             'accepted',
             'in_progress',
             'completion_submitted'
           )

           AND a.account_status = 'active'
           AND a.verification_status = 'approved'

           AND v.status = 'approved'
           AND v.is_active = true

         ORDER BY
           v.approved_at DESC NULLS LAST,
           v.updated_at DESC,
           v.created_at DESC

         LIMIT 1`,
        [errand.id, errand.runner_ref],
      );

    const row = runnerResult.rows[0];

    if (!row) {
      return emptyVehicleResponse();
    }

    return NextResponse.json(
      {
        vehicle: {
          vehicleType: row.vehicle_type,
          model: cleanText(row.vehicle_model),
          registration: cleanText(row.vehicle_registration),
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
      "[Customer Runner vehicle]",
      cause instanceof Error
        ? cause.message
        : "Unknown vehicle error.",
    );

    return respond(
      "Could not retrieve the Runner vehicle details.",
      503,
    );
  }
}
