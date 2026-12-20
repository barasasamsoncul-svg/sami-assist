
import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth";

import {
  databasePool as customerDatabasePool,
} from "@/lib/db";

import {
  databasePool as runnerDatabasePool,
} from "@/apps/runner/server/db";

import {
  decryptErrandVerificationCode,
  type StoredErrandVerificationCode,
} from "@/lib/errand-verification";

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

type VerificationRow = {
  pickup_code_encrypted: string;
  pickup_code_iv: string;
  pickup_code_auth_tag: string;
  pickup_code_hash: string;

  dropoff_code_encrypted: string;
  dropoff_code_iv: string;
  dropoff_code_auth_tag: string;
  dropoff_code_hash: string;

  pickup_verified_at: Date | string | null;
  dropoff_verified_at: Date | string | null;
};

type RunnerAssignmentRow = {
  id: string;
  status: string;
  errand_stage: string;
  accepted_runner_id: string;
};

type VerificationPhase =
  | "pickup"
  | "dropoff"
  | "verified"
  | "unavailable";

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

function emptyResponse(
  phase: VerificationPhase = "unavailable",
) {
  return NextResponse.json(
    {
      verification: {
        phase,
        code: null,
      },
    },
    {
      headers: {
        "Cache-Control": "no-store, private",
      },
    },
  );
}

function storedCode(
  encrypted: string,
  iv: string,
  authTag: string,
  hash: string,
): StoredErrandVerificationCode {
  return {
    encrypted,
    iv,
    authTag,
    hash,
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
    const errandId = params?.id;

    if (!isUuid(errandId)) {
      return respond(
        "Invalid errand identifier.",
        400,
      );
    }

    // Confirm that the signed-in Customer owns this errand.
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

    // Codes are not available for legacy provider assignments.
    if (errand.provider_id !== null) {
      return emptyResponse();
    }

    const activeStatuses = new Set([
      "accepted",
      "in_progress",
      "completion_submitted",
    ]);

    if (
      !isUuid(errand.runner_ref) ||
      !activeStatuses.has(errand.status) ||
      !activeStatuses.has(errand.runner_job_status ?? "")
    ) {
      return emptyResponse();
    }

    // Confirm the exact assigned Runner still owns
    // the active automatic-dispatch job.
    const runnerResult =
      await runnerDatabasePool().query<RunnerAssignmentRow>(
        `SELECT
           j.id,
           j.status,
           j.errand_stage,
           j.accepted_runner_id::text AS accepted_runner_id

         FROM public.runner_jobs AS j

         INNER JOIN public.runner_accounts AS a
           ON a.id = j.accepted_runner_id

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

         LIMIT 1`,
        [
          errand.id,
          errand.runner_ref,
        ],
      );

    const assignment = runnerResult.rows[0];

    if (!assignment) {
      return emptyResponse();
    }

    // Read the encrypted verification codes from the
    // Customer database, never from the Runner database.
    const verificationResult =
      await customerDatabasePool().query<VerificationRow>(
        `SELECT
           pickup_code_encrypted,
           pickup_code_iv,
           pickup_code_auth_tag,
           pickup_code_hash,

           dropoff_code_encrypted,
           dropoff_code_iv,
           dropoff_code_auth_tag,
           dropoff_code_hash,

           pickup_verified_at,
           dropoff_verified_at

         FROM public.customer_errand_verification_codes

         WHERE errand_id = $1::uuid

         LIMIT 1`,
        [errand.id],
      );

    const row = verificationResult.rows[0];

    if (!row) {
      return respond(
        "Verification codes have not been generated for this errand.",
        503,
      );
    }

    // Never reveal a code after the errand has completed.
    if (
      assignment.status === "completed" ||
      assignment.status === "cancelled"
    ) {
      return emptyResponse("verified");
    }

    // Pickup is active until the Runner successfully
    // verifies the pickup code.
    if (!row.pickup_verified_at) {
      const code = decryptErrandVerificationCode(
        errand.id,
        storedCode(
          row.pickup_code_encrypted,
          row.pickup_code_iv,
          row.pickup_code_auth_tag,
          row.pickup_code_hash,
        ),
      );

      return NextResponse.json(
        {
          verification: {
            phase: "pickup",
            code,
          },
        },
        {
          headers: {
            "Cache-Control": "no-store, private",
          },
        },
      );
    }

    // Once pickup is verified, the Customer sees
    // the drop-off code instead.
    if (!row.dropoff_verified_at) {
      const code = decryptErrandVerificationCode(
        errand.id,
        storedCode(
          row.dropoff_code_encrypted,
          row.dropoff_code_iv,
          row.dropoff_code_auth_tag,
          row.dropoff_code_hash,
        ),
      );

      return NextResponse.json(
        {
          verification: {
            phase: "dropoff",
            code,
          },
        },
        {
          headers: {
            "Cache-Control": "no-store, private",
          },
        },
      );
    }

    // Both verification stages are complete.
    return emptyResponse("verified");
  } catch (cause) {
    console.error(
      "[Customer errand verification codes]",
      cause instanceof Error
        ? cause.message
        : "Unknown verification-code error.",
    );

    return respond(
      "Could not retrieve the errand verification code.",
      503,
    );
  }
}
