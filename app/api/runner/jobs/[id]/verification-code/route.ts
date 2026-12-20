
import { NextResponse } from "next/server";

import { authenticateRunner } from "@/apps/runner/server/auth";

import {
  databasePool as runnerDatabasePool,
} from "@/apps/runner/server/db";

import {
  databasePool as customerDatabasePool,
} from "@/lib/db";

import {
  verifyErrandVerificationCode,
} from "@/lib/errand-verification";

import {
  errorResponse,
  isRecord,
} from "@/apps/runner/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ id: string }> | { id: string };
};

type VerificationPhase = "pickup" | "dropoff";

type RunnerJobRow = {
  customer_errand_ref: string;
  status: string;
  errand_stage: string;
};

type VerificationRow = {
  pickup_code_hash: string;
  dropoff_code_hash: string;

  pickup_verified_at: Date | string | null;
  pickup_verified_runner_ref: string | null;

  dropoff_verified_at: Date | string | null;
  dropoff_verified_runner_ref: string | null;

  pickup_failed_attempts: number;
  pickup_locked_until: Date | string | null;

  dropoff_failed_attempts: number;
  dropoff_locked_until: Date | string | null;
};

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function isLocked(
  lockedUntil: Date | string | null,
): boolean {
  if (!lockedUntil) return false;

  const timestamp =
    lockedUntil instanceof Date
      ? lockedUntil.getTime()
      : Date.parse(lockedUntil);

  return Number.isFinite(timestamp) &&
    timestamp > Date.now();
}

export async function POST(
  request: Request,
  context: RouteContext,
) {
  const auth = await authenticateRunner(request);

  if (auth.response) {
    return auth.response;
  }

  const { id } = await context.params;

  if (!isUuid(id)) {
    return errorResponse("Invalid errand identifier.");
  }

  const body: unknown = await request.json().catch(() => null);

  if (
    !isRecord(body) ||
    !["pickup", "dropoff"].includes(String(body.phase)) ||
    typeof body.code !== "string" ||
    !/^\\d{4}$/.test(body.code.trim())
  ) {
    return errorResponse(
     "Enter the four-digit verification code.",
    );
  }

  const phase = body.phase as VerificationPhase;
  const submittedCode = body.code.trim();

  const runnerClient =
    await runnerDatabasePool().connect();

  const customerClient =
    await customerDatabasePool().connect();

  let runnerTransactionOpen = false;
  let customerTransactionOpen = false;

  try {
    // Lock the assigned Runner job so its stage cannot
    // change while this verification is being processed.
    await runnerClient.query("BEGIN");
    runnerTransactionOpen = true;

    const jobResult =
      await runnerClient.query<RunnerJobRow>(
        `SELECT
           j.customer_errand_ref,
           j.status,
           j.errand_stage

         FROM public.runner_jobs AS j

         WHERE j.id = $1::uuid
           AND j.accepted_runner_id = $2::uuid
           AND j.source_projection->>'source'
             = 'automatic_dispatch'

         FOR UPDATE`,
        [
          id,
          auth.runner.id,
        ],
      );

    const job = jobResult.rows[0];

    if (!job) {
      await runnerClient.query("ROLLBACK");
      runnerTransactionOpen = false;

      return errorResponse(
        "This errand is not assigned to your Runner account.",
        404,
      );
    }

    // Only verify pickup at the pickup waiting stage,
    // and drop-off at the destination waiting stage.
    const expectedStage =
      phase === "pickup"
        ? "pickup_arrived"
        : "delivery_arrived";

    if (
      job.status !== "in_progress" ||
      job.errand_stage !== expectedStage
    ) {
      await runnerClient.query("ROLLBACK");
      runnerTransactionOpen = false;

      return errorResponse(
        phase === "pickup"
          ? "Pickup verification is only available after arriving at the pickup location."
          : "Drop-off verification is only available after arriving at the destination.",
        409,
      );
    }

    // Lock the corresponding Customer verification record.
    await customerClient.query("BEGIN");
    customerTransactionOpen = true;

    const verificationResult =
      await customerClient.query<VerificationRow>(
        `SELECT
           pickup_code_hash,
           dropoff_code_hash,

           pickup_verified_at,
           pickup_verified_runner_ref,

           dropoff_verified_at,
           dropoff_verified_runner_ref,

           pickup_failed_attempts,
           pickup_locked_until,

           dropoff_failed_attempts,
           dropoff_locked_until

         FROM public.customer_errand_verification_codes

         WHERE errand_id = $1::uuid

         FOR UPDATE`,
        [job.customer_errand_ref],
      );

    const verification = verificationResult.rows[0];

    if (!verification) {
      await customerClient.query("ROLLBACK");
      customerTransactionOpen = false;

      await runnerClient.query("ROLLBACK");
      runnerTransactionOpen = false;

      return errorResponse(
        "Verification codes are not available for this errand.",
        409,
      );
    }

    const verifiedAt =
      phase === "pickup"
        ? verification.pickup_verified_at
        : verification.dropoff_verified_at;

    const verifiedRunner =
      phase === "pickup"
        ? verification.pickup_verified_runner_ref
        : verification.dropoff_verified_runner_ref;

    // Allow a retry after a successful verification if the
    // following Runner action was interrupted.
    if (verifiedAt) {
      if (verifiedRunner !== auth.runner.id) {
        await customerClient.query("ROLLBACK");
        customerTransactionOpen = false;

        await runnerClient.query("ROLLBACK");
        runnerTransactionOpen = false;

        return errorResponse(
          "This verification belongs to a different Runner.",
          409,
        );
      }

      await customerClient.query("COMMIT");
      customerTransactionOpen = false;

      await runnerClient.query("COMMIT");
      runnerTransactionOpen = false;

      return NextResponse.json(
        {
          ok: true,
          verified: true,
          alreadyVerified: true,
          phase,
          message: "Code already verified.",
        },
        {
          headers: {
            "Cache-Control": "no-store, private",
          },
        },
      );
    }

    // Drop-off verification must never happen before
    // successful pickup verification by this Runner.
    if (
      phase === "dropoff" &&
      (
        !verification.pickup_verified_at ||
        verification.pickup_verified_runner_ref !==
          auth.runner.id
      )
    ) {
      await customerClient.query("ROLLBACK");
      customerTransactionOpen = false;

      await runnerClient.query("ROLLBACK");
      runnerTransactionOpen = false;

      return errorResponse(
        "Pickup verification must be completed first.",
        409,
      );
    }

    const failedAttempts =
      phase === "pickup"
        ? Number(verification.pickup_failed_attempts)
        : Number(verification.dropoff_failed_attempts);

    const lockedUntil =
      phase === "pickup"
        ? verification.pickup_locked_until
        : verification.dropoff_locked_until;

    if (isLocked(lockedUntil)) {
      await customerClient.query("ROLLBACK");
      customerTransactionOpen = false;

      await runnerClient.query("ROLLBACK");
      runnerTransactionOpen = false;

      return errorResponse(
        "Too many incorrect attempts. Try again after 15 minutes.",
        429,
      );
    }

    const expectedHash =
      phase === "pickup"
        ? verification.pickup_code_hash
        : verification.dropoff_code_hash;

    const valid = verifyErrandVerificationCode(
      submittedCode,
      expectedHash,
    );

    if (!valid) {
      // Start a fresh attempt window if an earlier lock expired.
      const lockExpired =
        lockedUntil !== null &&
        !isLocked(lockedUntil);

      const nextAttempts = lockExpired
        ? 1
        : failedAttempts + 1;

      const shouldLock = nextAttempts >= 5;

      if (phase === "pickup") {
        await customerClient.query(
          `UPDATE public.customer_errand_verification_codes
           SET
             pickup_failed_attempts = $2,
             pickup_locked_until = CASE
               WHEN $3 THEN now() + interval '15 minutes'
               ELSE NULL
             END,
             updated_at = now()
           WHERE errand_id = $1::uuid`,
          [
            job.customer_errand_ref,
            nextAttempts,
            shouldLock,
          ],
        );
      } else {
        await customerClient.query(
          `UPDATE public.customer_errand_verification_codes
           SET
             dropoff_failed_attempts = $2,
             dropoff_locked_until = CASE
               WHEN $3 THEN now() + interval '15 minutes'
               ELSE NULL
             END,
             updated_at = now()
           WHERE errand_id = $1::uuid`,
          [
            job.customer_errand_ref,
            nextAttempts,
            shouldLock,
          ],
        );
      }

      // Preserve the failed-attempt counter.
      await customerClient.query("COMMIT");
      customerTransactionOpen = false;

      await runnerClient.query("ROLLBACK");
      runnerTransactionOpen = false;

      return errorResponse(
        shouldLock
          ? "Too many incorrect attempts. Verification is locked for 15 minutes."
          : "Incorrect verification code. Check with the Customer and try again.",
        shouldLock ? 429 : 400,
      );
    }

    // Record successful verification against the exact Runner.
    if (phase === "pickup") {
      await customerClient.query(
        `UPDATE public.customer_errand_verification_codes
         SET
           pickup_verified_at = now(),
           pickup_verified_runner_ref = $2,
           pickup_failed_attempts = 0,
           pickup_locked_until = NULL,
           updated_at = now()
         WHERE errand_id = $1::uuid`,
        [
          job.customer_errand_ref,
          auth.runner.id,
        ],
      );
    } else {
      await customerClient.query(
        `UPDATE public.customer_errand_verification_codes
         SET
           dropoff_verified_at = now(),
           dropoff_verified_runner_ref = $2,
           dropoff_failed_attempts = 0,
           dropoff_locked_until = NULL,
           updated_at = now()
         WHERE errand_id = $1::uuid`,
        [
          job.customer_errand_ref,
          auth.runner.id,
        ],
      );
    }

    await customerClient.query("COMMIT");
    customerTransactionOpen = false;

    await runnerClient.query("COMMIT");
    runnerTransactionOpen = false;

    return NextResponse.json(
      {
        ok: true,
        verified: true,
        alreadyVerified: false,
        phase,
        message:
          phase === "pickup"
            ? "Pickup code verified. Delivery can now start."
            : "Drop-off code verified. Completion can now continue.",
      },
      {
        headers: {
          "Cache-Control": "no-store, private",
        },
      },
    );
  } catch (cause) {
    if (customerTransactionOpen) {
      await customerClient.query("ROLLBACK").catch(() => undefined);
    }

    if (runnerTransactionOpen) {
      await runnerClient.query("ROLLBACK").catch(() => undefined);
    }

    console.error(
      "[Runner errand verification]",
      cause instanceof Error
        ? cause.message
        : "Unknown verification error.",
    );

    return errorResponse(
      "The verification request could not be completed.",
      503,
    );
  } finally {
    customerClient.release();
    runnerClient.release();
  }
}
