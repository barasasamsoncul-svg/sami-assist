
import { NextResponse } from "next/server";

import { authenticateRunner } from "@/apps/runner/server/auth";
import { databasePool } from "@/apps/runner/server/db";
import { errorResponse } from "@/apps/runner/server/http";
import {
  offerNextRunner,
  type AutomaticDispatchResult,
} from "@/apps/runner/server/automatic-dispatch";

import { scheduleAutomaticDispatchWake } from "@/apps/runner/server/dispatch-wake";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type RouteContext = {
  params: Promise<{ id: string }> | { id: string };
};

type OfferRow = {
  id: string;
  job_status: string;
  offer_status: string;
  is_offer_active: boolean;
  offer_source: string | null;
};

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function response(
  body: Record<string, unknown>,
  status = 200,
) {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store, private",
    },
  });
}

/**
 * Advance automatic dispatch in a separate transaction.
 *
 * The original decline transaction must commit first. This avoids
 * holding the declined job lock while the dispatcher locks the next
 * Runner account and location.
 */
async function advanceAutomaticDispatch(
  jobId: string,
): Promise<AutomaticDispatchResult | null> {
  try {
    const dispatchClient = await databasePool().connect();

    try {
      await dispatchClient.query("BEGIN");

      const result = await offerNextRunner(
        dispatchClient,
        jobId,
      );

      await dispatchClient.query("COMMIT");

      return result;
    } catch (cause) {
      await dispatchClient.query("ROLLBACK").catch(
        () => undefined,
      );

      throw cause;
    } finally {
      dispatchClient.release();
    }
  } catch (cause) {
    console.error(
      "[SaMi automatic dispatch] Could not advance after Runner response.",
      cause instanceof Error
        ? cause.message
        : "Unknown dispatch error.",
    );

    // The dispatch recovery queue can retry this job.
    return null;
  }
}
function scheduleNextDispatchWake(
  request: Request,
  jobId: string,
  result: AutomaticDispatchResult | null,
): void {
  if (!result) {
    return;
  }

  let wakeAt: string | null = null;

  if (
    result.status === "offered" ||
    result.status === "awaiting_runner_response"
  ) {
    wakeAt = result.expiresAt;
  } else if (result.status === "waiting_for_runner") {
    wakeAt = result.nextAttemptAt;
  }

  if (!wakeAt) {
    return;
  }

  const baseUrl =
    process.env.APP_URL?.trim() ||
    new URL(request.url).origin;

  scheduleAutomaticDispatchWake(
    jobId,
    wakeAt,
    baseUrl,
  );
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
    return errorResponse(
      "Invalid errand identifier.",
      400,
    );
  }

  const client = await databasePool().connect();

  try {
    await client.query("BEGIN");

    // Lock the offer and job together to prevent competing
    // acceptance, decline and expiry operations.
    const offerResult = await client.query<OfferRow>(
      `SELECT
         j.id,
         j.status AS job_status,
         j.source_projection->>'source' AS offer_source,
         o.offer_status,
         (o.expires_at > now()) AS is_offer_active
       FROM public.runner_jobs AS j
       INNER JOIN public.runner_job_offers AS o
         ON o.job_id = j.id
       WHERE j.id = $1
         AND o.runner_id = $2
       LIMIT 1
       FOR UPDATE OF j, o`,
      [
        id,
        auth.runner.id,
      ],
    );

    const offer = offerResult.rows[0];

    if (!offer) {
      await client.query("ROLLBACK");

      return errorResponse(
        "This errand offer was not found or is no longer assigned to your account.",
        404,
      );
    }

    if (
      offer.offer_source !== "admin_assignment" &&
      offer.offer_source !== "automatic_dispatch"
    ) {
      await client.query("ROLLBACK");

      return errorResponse(
        "This errand offer is not available through the current assignment workflow.",
        409,
      );
    }

    if (
      offer.job_status !== "offered" ||
      offer.offer_status !== "offered"
    ) {
      await client.query("ROLLBACK");

      return errorResponse(
        "This errand offer has already been accepted, declined or withdrawn.",
        409,
      );
    }

    // Record expiry separately from an intentional decline.
    if (!offer.is_offer_active) {
      await client.query(
        `UPDATE public.runner_job_offers
         SET
           offer_status = 'expired',
           responded_at = COALESCE(responded_at, now())
         WHERE job_id = $1
           AND runner_id = $2
           AND offer_status = 'offered'`,
        [
          id,
          auth.runner.id,
        ],
      );

      await client.query("COMMIT");

      if (offer.offer_source === "automatic_dispatch") {
        const next = await advanceAutomaticDispatch(id);

        scheduleNextDispatchWake(
          request,
          id,
          next,
        );
      }

      return errorResponse(
        "This errand offer has expired and can no longer be accepted or declined.",
        409,
      );
    }

    const updatedOffer = await client.query(
      `UPDATE public.runner_job_offers
       SET
         offer_status = 'declined',
         responded_at = now()
       WHERE job_id = $1
         AND runner_id = $2
         AND offer_status = 'offered'
         AND expires_at > now()
       RETURNING id`,
      [
        id,
        auth.runner.id,
      ],
    );

    if (!updatedOffer.rowCount) {
      await client.query("ROLLBACK");

      return errorResponse(
        "This errand offer is no longer available.",
        409,
      );
    }

    const automatic = offer.offer_source === "automatic_dispatch";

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
         'runner_declined',
         'offered',
         'offered',
         $3,
         $4::jsonb
       )`,
      [
        id,
        auth.runner.id,
        automatic
          ? "Runner declined the automatically dispatched errand offer."
          : "Runner declined the Admin-assigned errand offer.",
        JSON.stringify({
          offerSource: offer.offer_source,
        }),
      ],
    );

    // Commit the decision before attempting the next Runner.
    await client.query("COMMIT");

      let nextDispatch: string | null = null;

    if (automatic) {
      const next = await advanceAutomaticDispatch(id);

      nextDispatch = next?.status ?? "recovery_pending";

      scheduleNextDispatchWake(
        request,
        id,
        next,
      );
    }

    return response({
      ok: true,
      message: "You have declined this errand offer.",
      status: "declined",
      jobId: id,
      nextDispatch,
    });
  } catch (cause) {
    await client.query("ROLLBACK").catch(
      () => undefined,
    );

    console.error(
      "[SaMi Runner errand decline] Failed.",
      cause instanceof Error
        ? cause.message
        : "Unknown database error.",
    );

    return errorResponse(
      "This errand offer could not be declined. Please try again.",
      503,
    );
  } finally {
    client.release();
  }
}
