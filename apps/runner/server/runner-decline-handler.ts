import type { Pool, PoolClient } from "pg";

export type AutomaticDispatchResult =
  | {
      status: "offered";
      runnerId: string;
      distanceMeters: number;
      averageRating: number | null;
      cancellationRate: number | null;
      attempt: number;
      expiresAt: string;
    }
  | { status: "awaiting_runner_response"; runnerId: string; expiresAt: string }
  | { status: "waiting_for_runner"; nextAttemptAt: string | null }
  | { status: "exhausted" | "accepted" | "cancelled" | "closed" }
  | { status: "missing_pickup_location" };

type RouteContext = {
  params: Promise<{ id: string }> | { id: string };
};

type OfferRow = {
  id: string;
  dispatch_cycle: number;
  job_status: string;
  offer_status: string;
  is_offer_active: boolean;
  offer_source: string | null;
};

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function response(body: Record<string, unknown>, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store, private" },
  });
}

function errorResponse(message: string, status = 400): Response {
  return Response.json(
    { error: message },
    { status, headers: { "Cache-Control": "no-store, private" } },
  );
}

export type RunnerAccount = {
  id: string;
  phone_e164: string | null;
  email: string | null;
  full_name: string | null;
  account_status: string;
  verification_status: string;
};


export type RunnerAccountForDecline = RunnerAccount;

export type DeclineRouteDependencies = {
  authenticate: (request: Request) => Promise<
    | { runner: RunnerAccountForDecline; response: null }
    | { runner: null; response: Response }
  >;
  connect: () => Pool;
  offerNext: (client: PoolClient, jobId: string) => Promise<AutomaticDispatchResult>;
  scheduleWake: (jobId: string, wakeAt: string | null) => Promise<void>;
};

async function scheduleNextDispatchWake(
  dependencies: DeclineRouteDependencies,
  jobId: string,
  result: AutomaticDispatchResult | null,
): Promise<void> {
  if (!result) return;

  let wakeAt: string | null = null;
  if (result.status === "offered" || result.status === "awaiting_runner_response") {
    wakeAt = result.expiresAt;
  } else if (result.status === "waiting_for_runner") {
    wakeAt = result.nextAttemptAt;
  }
  if (!wakeAt) return;
  await dependencies.scheduleWake(jobId, wakeAt);
}

async function advanceAutomaticDispatch(
  dependencies: DeclineRouteDependencies,
  jobId: string,
): Promise<AutomaticDispatchResult | null> {
  try {
    const dispatchClient = await dependencies.connect().connect();

    try {
      await dispatchClient.query("BEGIN");
      const result = await dependencies.offerNext(dispatchClient, jobId);
      await dispatchClient.query("COMMIT");
      return result;
    } catch (cause) {
      await dispatchClient.query("ROLLBACK").catch(() => undefined);
      throw cause;
    } finally {
      dispatchClient.release();
    }
  } catch (cause) {
    console.error(
      "[SaMi automatic dispatch] Could not advance after Runner response.",
      cause instanceof Error ? cause.message : "Unknown dispatch error.",
    );
    return null;
  }
}

export function createDeclinePostHandler(
  dependencies: DeclineRouteDependencies,
) {
  return async function POST(
    request: Request,
    context: RouteContext,
  ) {
  const auth = await dependencies.authenticate(request);

  if (auth.response) {
    return auth.response;
  }
  if (!auth.runner) {
    return errorResponse("Sign in to continue.", 401);
  }

  const { id } = await context.params;

  if (!isUuid(id)) {
    return errorResponse(
      "Invalid errand identifier.",
      400,
    );
  }

  const client = await dependencies.connect().connect();

  try {
    await client.query("BEGIN");

    // Serialize automatic responses against dispatch retries. The state row
    // is authoritative for the current cycle and active Runner.
    const jobResult = await client.query<{
      job_status: string;
      offer_source: string | null;
    }>(
      `SELECT
         j.status AS job_status,
         j.source_projection->>'source' AS offer_source
       FROM public.runner_jobs AS j
       WHERE j.id = $1
       FOR UPDATE OF j`,
      [id],
    );
    const job = jobResult.rows[0];

    if (!job) {
      await client.query("ROLLBACK");
      return errorResponse(
        "This errand offer was not found or is no longer assigned to your account.",
        404,
      );
    }

    let offerResult;
    if (job.offer_source === "automatic_dispatch") {
      const dispatchStateResult = await client.query<{
        dispatch_cycle: number;
        current_runner_id: string | null;
      }>(
        `SELECT dispatch_cycle, current_runner_id
         FROM public.runner_dispatch_state
         WHERE job_id = $1
         FOR UPDATE`,
        [id],
      );
      const dispatchState = dispatchStateResult.rows[0];

      if (
        !dispatchState ||
        dispatchState.current_runner_id !== auth.runner.id
      ) {
        await client.query("ROLLBACK");
        return errorResponse(
          "This errand offer is no longer assigned to your account.",
          409,
        );
      }

      offerResult = await client.query<OfferRow>(
        `SELECT
           o.id,
           o.dispatch_cycle,
           j.status AS job_status,
           j.source_projection->>'source' AS offer_source,
           o.offer_status,
           (o.expires_at > now()) AS is_offer_active
         FROM public.runner_jobs AS j
         INNER JOIN public.runner_job_offers AS o
           ON o.job_id = j.id
         WHERE j.id = $1
           AND o.runner_id = $2
           AND o.dispatch_cycle = $3
           AND o.offer_status = 'offered'
         FOR UPDATE OF o`,
        [id, auth.runner.id, dispatchState.dispatch_cycle],
      );
    } else {
      // Legacy Admin-assigned offers do not participate in automatic
      // dispatch cycles; retain their single outstanding-offer path.
      offerResult = await client.query<OfferRow>(
        `SELECT
           o.id,
           o.dispatch_cycle,
           j.status AS job_status,
           j.source_projection->>'source' AS offer_source,
           o.offer_status,
           (o.expires_at > now()) AS is_offer_active
         FROM public.runner_jobs AS j
         INNER JOIN public.runner_job_offers AS o
           ON o.job_id = j.id
         WHERE j.id = $1
           AND o.runner_id = $2
           AND o.offer_status = 'offered'
         FOR UPDATE OF o`,
        [id, auth.runner.id],
      );
    }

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
         WHERE id = $1
           AND job_id = $2
           AND runner_id = $3
           AND offer_status = 'offered'`,
        [
          offer.id,
          id,
          auth.runner.id,
        ],
      );

      await client.query("COMMIT");

      if (offer.offer_source === "automatic_dispatch") {
        const next = await advanceAutomaticDispatch(dependencies, id);

        await scheduleNextDispatchWake(
          dependencies,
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
       WHERE id = $1
         AND job_id = $2
         AND runner_id = $3
         AND offer_status = 'offered'
         AND expires_at > now()
         AND ($4::integer IS NULL OR dispatch_cycle = $4)
       RETURNING id`,
      [
        offer.id,
        id,
        auth.runner.id,
        offer.offer_source === "automatic_dispatch"
          ? offer.dispatch_cycle
          : null,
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
      const next = await advanceAutomaticDispatch(dependencies, id);

      nextDispatch = next?.status ?? "recovery_pending";

      await scheduleNextDispatchWake(
        dependencies,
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
}
