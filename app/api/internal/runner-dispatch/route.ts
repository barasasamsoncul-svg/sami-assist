
import { NextResponse } from "next/server";

import { databasePool as customerDatabasePool } from "@/lib/db";
import { databasePool as runnerDatabasePool } from "@/apps/runner/server/db";
import { offerNextRunner } from "@/apps/runner/server/automatic-dispatch";
import { scheduleAutomaticDispatchWake } from "@/apps/runner/server/dispatch-wake";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BATCH_SIZE = 5;
const LEASE_SECONDS = 90;

type ClaimedDispatch = {
  id: string;
  errand_id: string;
  attempt_count: number;
};

type CustomerErrand = {
  id: string;
  public_code: string;
  title: string;
  category: string;
  transport_type: string | null;
  description: string;
  status: string;
  created_at_epoch_ms: string;
  provider_id: string | null;
  service_payment_method: string;
  payment_status: string;

  pickup_location: string | null;
  pickup_latitude: number | string | null;
  pickup_longitude: number | string | null;

  destination_location: string | null;
  destination_latitude: number | string | null;
  destination_longitude: number | string | null;
  route_stops: Array<{ label: string; latitude: number; longitude: number }> | null;

  distance_km: number | string | null;
  provider_earning_amount: number | string | null;
  currency: string | null;

  customer_name: string | null;
  customer_phone: string | null;
};

type ExistingRunnerJob = {
  id: string;
  status: string;
  accepted_runner_id: string | null;
  source: string | null;
};

function nullableNumber(
  value: number | string | null,
): number | null {
  if (value === null || value === undefined) {
    return null;
  }

  const number = Number(value);

  return Number.isFinite(number) ? number : null;
}

function cleanText(
  value: string | null,
  maximum = 1000,
): string {
  return typeof value === "string"
    ? value.trim().slice(0, maximum)
    : "";
}

function getRunnerServiceType(
  category: string,
): "shop_deliver" | "pickup_deliver" {
  const shoppingCategories = new Set([
    "shopping",
    "clothing_retail",
    "groceries",
    "shopping_gifts",
    "pharmacy_health",
  ]);

  return shoppingCategories.has(category.trim().toLowerCase())
    ? "shop_deliver"
    : "pickup_deliver";
}

function getLocationLabel(
  label: string | null,
  latitude: number | string | null,
  longitude: number | string | null,
  fallback: string,
): string {
  const supplied = cleanText(label, 300);

  if (supplied) {
    return supplied;
  }

  const lat = nullableNumber(latitude);
  const lng = nullableNumber(longitude);

  if (lat !== null && lng !== null) {
    return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  }

  return fallback;
}

function isAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();

  if (!secret) {
    return false;
  }

  const authorization =
    request.headers.get("authorization") ?? "";

  return authorization === `Bearer ${secret}`;
}

async function claimDispatchBatch(
  targetErrandId: string | null = null,
): Promise<ClaimedDispatch[]> {
  const client = await customerDatabasePool().connect();

  try {
    await client.query("BEGIN");

    const result = await client.query<ClaimedDispatch>(
      `WITH candidates AS (
         SELECT id
         FROM public.customer_runner_dispatch_outbox
         WHERE
           ($1::uuid IS NULL OR errand_id = $1::uuid)
           AND (
                        (
            status = 'pending'
            AND (
                $1::uuid IS NOT NULL
                OR available_at <= now()
            )
            )
             OR (
               status = 'processing'
               AND COALESCE(
                 locked_until,
                 now() - interval '1 second'
               ) <= now()
             )
           )
         ORDER BY available_at ASC, created_at ASC
         LIMIT $3
         FOR UPDATE SKIP LOCKED
       )
       UPDATE public.customer_runner_dispatch_outbox AS o
       SET
         status = 'processing',
         locked_until =
           now() + ($2::integer * interval '1 second'),
         attempt_count = o.attempt_count + 1,
         updated_at = now()
       FROM candidates AS c
       WHERE o.id = c.id
       RETURNING
         o.id,
         o.errand_id::text AS errand_id,
         o.attempt_count`,
      [
        targetErrandId,
        LEASE_SECONDS,
        targetErrandId ? 1 : BATCH_SIZE,
      ],
    );

    await client.query("COMMIT");

    return result.rows;
  } catch (cause) {
    await client.query("ROLLBACK").catch(
      () => undefined,
    );

    throw cause;
  } finally {
    client.release();
  }
}

async function loadCustomerErrand(
  errandId: string,
): Promise<CustomerErrand | null> {
  const result = await customerDatabasePool().query<CustomerErrand>(
    `SELECT
       e.id::text AS id,
       e.public_code,
       e.title,
       e.category,
       e.description,
       e.status,
       e.transport_type,

        floor(
        extract(epoch FROM e.created_at) * 1000
        )::bigint::text AS created_at_epoch_ms,

        e.provider_id::text AS provider_id,
       e.service_payment_method,
       e.payment_status,

       e.pickup_location,
       e.pickup_latitude,
       e.pickup_longitude,

       e.destination_location,
       e.destination_latitude,
       e.destination_longitude,
       e.route_stops,

       e.distance_km,
       e.provider_earning_amount,
       e.currency,

       c.full_name AS customer_name,
       c.phone AS customer_phone

     FROM public.errands AS e

     JOIN public.users AS c
       ON c.id = e.customer_id

     WHERE e.id = $1
     LIMIT 1`,
    [errandId],
  );

  return result.rows[0] ?? null;
}

async function markOutboxDelivered(
  outboxId: string,
): Promise<void> {
  await customerDatabasePool().query(
    `UPDATE public.customer_runner_dispatch_outbox
     SET
       status = 'delivered',
       locked_until = NULL,
       delivered_at = COALESCE(delivered_at, now()),
       last_error = NULL,
       updated_at = now()
     WHERE id = $1`,
    [outboxId],
  );
}

async function markOutboxFailed(
  outboxId: string,
  reason: string,
): Promise<void> {
  await customerDatabasePool().query(
    `UPDATE public.customer_runner_dispatch_outbox
     SET
       status = 'failed',
       locked_until = NULL,
       last_error = $2,
       updated_at = now()
     WHERE id = $1`,
    [outboxId, reason.slice(0, 1000)],
  );
}

async function scheduleOutboxRetry(
  outboxId: string,
  availableAt: string | null,
  reason: string | null = null,
): Promise<void> {
  await customerDatabasePool().query(
    `UPDATE public.customer_runner_dispatch_outbox
     SET
       status = 'pending',
       available_at = COALESCE(
         $2::timestamptz,
         now() + interval '30 seconds'
       ),
       locked_until = NULL,
       last_error = $3,
       updated_at = now()
     WHERE id = $1`,
    [
      outboxId,
      availableAt,
      reason?.slice(0, 1000) ?? null,
    ],
  );
}

async function scheduleErrorRetry(
  item: ClaimedDispatch,
  cause: unknown,
): Promise<void> {
  const backoffSeconds = Math.min(
    300,
    5 * Math.pow(2, Math.min(item.attempt_count - 1, 6)),
  );

  const reason =
    cause instanceof Error
      ? cause.message
      : "Unknown dispatch processing error.";

  await customerDatabasePool().query(
    `UPDATE public.customer_runner_dispatch_outbox
     SET
       status = 'pending',
       available_at =
         now() + ($2::integer * interval '1 second'),
       locked_until = NULL,
       last_error = $3,
       updated_at = now()
     WHERE id = $1`,
    [
      item.id,
      backoffSeconds,
      reason.slice(0, 1000),
    ],
  );
}

async function projectAndDispatch(
  item: ClaimedDispatch,
): Promise<"offered" | "waiting" | "delivered" | "failed"> {
  const errand = await loadCustomerErrand(item.errand_id);

  if (!errand) {
    await markOutboxFailed(
      item.id,
      "The original customer errand could not be found.",
    );

    return "failed";
  }

  // Initial in-app service fees must be fully verified before a Runner sees
  // the request. Keep any stale outbox pending so the verified callback can
  // release it without creating a duplicate dispatch record.
  if (errand.service_payment_method === "in_app" && errand.payment_status !== "paid") {
    await scheduleOutboxRetry(
      item.id,
      null,
      "Blocked from Runner dispatch until the full upfront M-PESA service fee is verified.",
    );
    return "waiting";
  }

  // Do not dispatch a cancelled, completed, or legacy-provider
  // assigned errand.
  if (errand.status !== "requested" || errand.provider_id !== null) {
    // A cancellation can race with initial projection. Reconcile the
    // Runner-side job before closing this outbox event.
    if (errand.status === "cancelled" && errand.provider_id === null) {
      const cancelClient = await runnerDatabasePool().connect();
      try {
        await cancelClient.query("BEGIN");
        const job = await cancelClient.query<{ id: string; status: string; accepted_runner_id: string | null }>(
          "SELECT id::text AS id, status, accepted_runner_id::text AS accepted_runner_id FROM public.runner_jobs WHERE customer_errand_ref = $1 FOR UPDATE",
          [errand.id],
        );
        const projectedJob = job.rows[0];
        if (projectedJob && projectedJob.status === "offered" && !projectedJob.accepted_runner_id) {
          await cancelClient.query("UPDATE public.runner_jobs SET status = 'cancelled', cancelled_at = now(), updated_at = now() WHERE id = $1::uuid", [projectedJob.id]);
          await cancelClient.query("UPDATE public.runner_dispatch_state SET dispatch_status = 'cancelled', current_runner_id = NULL, next_attempt_at = NULL, updated_at = now() WHERE job_id = $1::uuid", [projectedJob.id]);
          await cancelClient.query("UPDATE public.runner_job_offers SET offer_status = 'withdrawn', responded_at = COALESCE(responded_at, now()) WHERE job_id = $1::uuid AND offer_status = 'offered'", [projectedJob.id]);
          await cancelClient.query("INSERT INTO public.runner_job_events (job_id, event_type, from_status, to_status, note) VALUES ($1::uuid, 'customer_cancelled', 'offered', 'cancelled', 'Customer cancelled before Runner acceptance.')", [projectedJob.id]);
        }
        await cancelClient.query("COMMIT");
      } catch (cancelCause) {
        await cancelClient.query("ROLLBACK").catch(() => undefined);
        throw cancelCause;
      } finally {
        cancelClient.release();
      }
    }
    await markOutboxDelivered(item.id);
    return "delivered";
  }

  const pickupLatitude = nullableNumber(
    errand.pickup_latitude,
  );

  const pickupLongitude = nullableNumber(
    errand.pickup_longitude,
  );

  if (
    pickupLatitude === null ||
    pickupLongitude === null
  ) {
    await markOutboxFailed(
      item.id,
      "Pickup map coordinates are missing. Automatic nearest-Runner matching requires a valid pickup location.",
    );

    return "failed";
  }

  const serviceType = getRunnerServiceType(errand.category);

  const client = await runnerDatabasePool().connect();

  try {
    await client.query("BEGIN");

    const projection = {
      source: "automatic_dispatch",
      dispatchMode: "nearest_first",
      customerErrandRef: errand.id,
      transportType: errand.transport_type,
      routeStops: Array.isArray(errand.route_stops) ? errand.route_stops : [],
      customerName:
        cleanText(errand.customer_name, 120) || null,
      customerPhone:
        cleanText(errand.customer_phone, 32) || null,
      customerCategory: errand.category,
      runnerServiceType: serviceType,
    };

    // Insert once. A retry must never reset an existing job or
    // recreate offers for a job that was already accepted.
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO public.runner_jobs (
         customer_errand_ref,
         public_code,
         title,
         category,
         description,
         pickup_label,
         pickup_latitude,
         pickup_longitude,
         destination_label,
         destination_latitude,
         destination_longitude,
         distance_km,
         runner_payout_amount,
         currency,
        status,
        source_projection,
        transport_type
       )
       VALUES (
         $1, $2, $3, $4, $5,
         $6, $7, $8, $9, $10,
         $11, $12, $13, $14,
        'offered', $15::jsonb, $16
       )
       ON CONFLICT (customer_errand_ref)
       DO NOTHING
       RETURNING id`,
      [
        errand.id,
        errand.public_code,
        errand.title,
        serviceType,
        errand.description,
        getLocationLabel(
          errand.pickup_location,
          errand.pickup_latitude,
          errand.pickup_longitude,
          "Pickup location not specified",
        ),
        pickupLatitude,
        pickupLongitude,
        getLocationLabel(
          errand.destination_location,
          errand.destination_latitude,
          errand.destination_longitude,
          "Destination not specified",
        ),
        nullableNumber(errand.destination_latitude),
        nullableNumber(errand.destination_longitude),
        nullableNumber(errand.distance_km),
        nullableNumber(errand.provider_earning_amount),
        (errand.currency || "KES").trim(),
        JSON.stringify(projection),
        errand.transport_type,
      ],
    );

    let jobId = inserted.rows[0]?.id ?? null;

    if (!jobId) {
      const existing = await client.query<ExistingRunnerJob>(
        `SELECT
           id,
           status,
           accepted_runner_id,
           source_projection->>'source' AS source
         FROM public.runner_jobs
         WHERE customer_errand_ref = $1
         LIMIT 1
         FOR UPDATE`,
        [errand.id],
      );

      const job = existing.rows[0];

      if (!job) {
        throw new Error(
          "The Runner job could not be created or recovered.",
        );
      }

      // Do not hijack a job created by the old Admin assignment
      // workflow or by another integration.
      if (job.source !== "automatic_dispatch") {
        await client.query("COMMIT");
        await markOutboxDelivered(item.id);

        return "delivered";
      }

      // The Runner already accepted or the job was closed.
      if (
        job.status !== "offered" ||
        job.accepted_runner_id !== null
      ) {
        await client.query("COMMIT");
        await markOutboxDelivered(item.id);

        return "delivered";
      }

      jobId = job.id;
    } else {
      await client.query(
        `INSERT INTO public.runner_job_events (
           job_id,
           event_type,
           from_status,
           to_status,
           note,
           metadata
         )
         VALUES (
           $1,
           'automatic_dispatch_created',
           NULL,
           'offered',
           'Customer errand projected into the Runner dispatch system.',
           $2::jsonb
         )`,
        [
          jobId,
          JSON.stringify({
            customerErrandRef: errand.id,
            serviceType,
            transportType: errand.transport_type,
          }),
        ],
      );
    }

    // Re-read Customer status after projecting the Runner job. Cancellation
    // can happen while the original outbox event is being processed. Never
    // send an offer from a stale Customer request.
    const latestCustomerErrand = await customerDatabasePool().query<{ status: string }>(
      "SELECT status FROM public.errands WHERE id = $1::uuid LIMIT 1",
      [errand.id],
    );
    if (latestCustomerErrand.rows[0]?.status !== "requested") {
      await client.query(
        `UPDATE public.runner_jobs SET status = 'cancelled', cancelled_at = now(), updated_at = now()
         WHERE id = $1::uuid AND status = 'offered' AND accepted_runner_id IS NULL`,
        [jobId],
      );
      await client.query(
        `INSERT INTO public.runner_dispatch_state (job_id, dispatch_status, search_deadline_at)
         VALUES ($1::uuid, 'cancelled', now() + interval '5 minutes')
         ON CONFLICT (job_id) DO UPDATE SET dispatch_status = 'cancelled', current_runner_id = NULL, next_attempt_at = NULL, exhausted_at = NULL, updated_at = now()`,
        [jobId],
      );
      await client.query(
        `UPDATE public.runner_job_offers SET offer_status = 'withdrawn', responded_at = COALESCE(responded_at, now())
         WHERE job_id = $1::uuid AND offer_status = 'offered'`,
        [jobId],
      );
      await client.query("COMMIT");
      await markOutboxDelivered(item.id);
      return "delivered";
    }

    // The dispatch engine and job projection share this transaction.
   const customerCreatedAtMs = Number(
  errand.created_at_epoch_ms,
);

if (
  !Number.isSafeInteger(customerCreatedAtMs) ||
  customerCreatedAtMs <= 0
) {
  throw new Error(
    "The customer errand creation timestamp is invalid.",
  );
}

const searchDeadlineAt = new Date(
  customerCreatedAtMs + 5 * 60 * 1000,
);

const dispatch = await offerNextRunner(
  client,
  jobId,
  searchDeadlineAt,
);
    await client.query("COMMIT");

    if (
      dispatch.status === "offered" ||
      dispatch.status === "awaiting_runner_response"
    ) {
      // Recheck just after the current offer expires. The next run
      // will either see acceptance or select the next nearest Runner.
      const expiresAt = dispatch.expiresAt;

      await scheduleOutboxRetry(
        item.id,
        expiresAt,
      );
      await scheduleAutomaticDispatchWake(
        item.errand_id,
        expiresAt,
      );
      return "offered";
    }
    if (dispatch.status === "waiting_for_runner") {
      await scheduleOutboxRetry(
        item.id,
        dispatch.nextAttemptAt,
      );

      await scheduleAutomaticDispatchWake(
        item.errand_id,
        dispatch.nextAttemptAt,
      );

      return "waiting";
    }

    if (dispatch.status === "missing_pickup_location") {
      await markOutboxFailed(
        item.id,
        "The Runner dispatch engine requires pickup coordinates.",
      );

      return "failed";
    }

    // Accepted, cancelled, exhausted, or otherwise closed.
    await markOutboxDelivered(item.id);

    return "delivered";
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw cause;
  } finally {
    client.release();
  }
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

type DispatchTarget = {
  errandId: string | null;
  runnerId: string | null;
};

async function readDispatchTarget(
  request: Request,
): Promise<DispatchTarget> {
  const raw = await request.text();

  // Scheduled recovery requests have no body.
  if (!raw.trim()) {
    return {
      errandId: null,
      runnerId: null,
    };
  }

  let body: unknown;

  try {
    body = JSON.parse(raw);
  } catch {
    throw new Error("Invalid dispatch request body.");
  }

  if (
    typeof body !== "object" ||
    body === null ||
    Array.isArray(body)
  ) {
    throw new Error("Invalid dispatch request body.");
  }

  const record = body as Record<string, unknown>;

  const hasErrandId = Object.prototype.hasOwnProperty.call(
    record,
    "errandId",
  );

  const hasRunnerId = Object.prototype.hasOwnProperty.call(
    record,
    "runnerId",
  );

  if (hasErrandId === hasRunnerId) {
    throw new Error("Specify exactly one dispatch target.");
  }

  if (hasErrandId) {
    if (!isUuid(record.errandId)) {
      throw new Error("Invalid errand identifier.");
    }

    return {
      errandId: record.errandId,
      runnerId: null,
    };
  }

  if (!isUuid(record.runnerId)) {
    throw new Error("Invalid Runner identifier.");
  }

  return {
    errandId: null,
    runnerId: record.runnerId,
  };
}

async function findActiveSearchErrandsForRunner(
  runnerId: string,
): Promise<string[]> {
  const result = await runnerDatabasePool().query<{
    customer_errand_ref: string;
  }>(
    `SELECT
       j.customer_errand_ref

     FROM public.runner_jobs AS j

     INNER JOIN public.runner_dispatch_state AS d
       ON d.job_id = j.id

     WHERE j.source_projection->>'source' = 'automatic_dispatch'
       AND j.status = 'offered'
       AND j.accepted_runner_id IS NULL
       AND j.customer_errand_ref IS NOT NULL

       AND d.dispatch_status IN ('searching', 'offering')
       AND d.search_deadline_at > now()

       AND (
         d.dispatch_status = 'searching'
         OR (
           d.dispatch_status = 'offering'
           AND d.next_attempt_at <= now()
         )
       )

       AND EXISTS (
         SELECT 1
         FROM public.runner_account_service_categories AS sc
         WHERE sc.runner_id = $1::uuid
           AND sc.category_key = j.category
       )

       AND (
         j.transport_type IS NULL
         OR EXISTS (
           SELECT 1
           FROM public.runner_vehicles AS rv
           WHERE rv.runner_id = $1::uuid
             AND rv.is_active = true
             AND rv.status = 'approved'
             AND (
               (
                 j.transport_type = 'bicycle'
                 AND rv.vehicle_type = 'bicycle'
               )
               OR (
                 j.transport_type = 'motorbike'
                 AND rv.vehicle_type = 'motorcycle'
               )
               OR (
                 j.transport_type = 'vehicle'
                 AND rv.vehicle_type IN ('car', 'van')
               )
             )
         )
       )

     ORDER BY d.updated_at ASC
     LIMIT 20`,
    [runnerId],
  );

  return result.rows.map(
    (row) => row.customer_errand_ref,
  );
}

async function handleRequest(request: Request) {
  if (!process.env.CRON_SECRET?.trim()) {
    return NextResponse.json(
      {
        ok: false,
        error: "CRON_SECRET is not configured.",
      },
      { status: 503 },
    );
  }

  if (!isAuthorized(request)) {
    return NextResponse.json(
      { ok: false, error: "Unauthorized." },
      { status: 401 },
    );
  }

let target: DispatchTarget;

try {
  target = await readDispatchTarget(request);
} catch {
  return NextResponse.json(
    {
      ok: false,
      error: "Invalid targeted dispatch request.",
    },
    { status: 400 },
  );
}

  try {
    const batch: ClaimedDispatch[] = [];

if (target.runnerId) {
  const errandIds =
    await findActiveSearchErrandsForRunner(
      target.runnerId,
    );

  for (const errandId of errandIds) {
    const claimed = await claimDispatchBatch(errandId);
    batch.push(...claimed);
  }
} else {
  const claimed = await claimDispatchBatch(
    target.errandId,
  );

  batch.push(...claimed);
}
    const totals = {
      claimed: batch.length,
      offered: 0,
      waiting: 0,
      delivered: 0,
      failed: 0,
      retried: 0,
    };

    for (const item of batch) {
      try {
        const result = await projectAndDispatch(item);

        totals[result] += 1;
      } catch (cause) {
        console.error(
          "[SaMi automatic dispatch] Processing failed.",
          {
            outboxId: item.id,
            errandId: item.errand_id,
            message:
              cause instanceof Error
                ? cause.message
                : "Unknown error",
          },
        );

        await scheduleErrorRetry(item, cause);

        totals.retried += 1;
      }
    }

    return NextResponse.json(
      {
        ok: true,
        targetErrandId: target.errandId,
        targetRunnerId: target.runnerId,
        processed: totals,
      },
      {
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (cause) {
    console.error(
      "[SaMi automatic dispatch] Queue processing failed.",
      cause instanceof Error
        ? cause.message
        : "Unknown database error",
    );

    return NextResponse.json(
      {
        ok: false,
        error: "The automatic dispatch queue could not be processed.",
      },
      { status: 503 },
    );
  }
}

export async function GET(request: Request) {
  return handleRequest(request);
}

export async function POST(request: Request) {
  return handleRequest(request);
}
