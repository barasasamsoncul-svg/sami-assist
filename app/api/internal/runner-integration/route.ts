import { NextResponse, after } from "next/server";
import type { PoolClient } from "pg";

import {
  databasePool as customerDatabasePool,
} from "@/lib/db";

import {
  databasePool as runnerDatabasePool,
} from "@/apps/runner/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BATCH_SIZE = 10;

const SUPPORTED_EVENTS = new Set([
  "runner_job_accepted",
  "runner_started_to_pickup",
  "runner_arrived_at_pickup",
  "runner_started_delivery",
  "runner_arrived_at_destination",
  "runner_submitted_completion",
]);

const VALID_RUNNER_STATUSES = new Set([
  "accepted",
  "in_progress",
  "completion_submitted",
  "completed",
  "cancelled",
]);

const VALID_RUNNER_STAGES = new Set([
  "accepted",
  "pickup_en_route",
  "pickup_arrived",
  "delivery_in_progress",
  "delivery_arrived",
]);

const CUSTOMER_STATUSES_THAT_CAN_RECEIVE_RUNNER = new Set([
  "requested",
  "accepted",
  "in_progress",
  "completion_submitted",
  "completed",
]);

type RunnerOutboxEvent = {
  id: string;
  event_type: string;
  customer_errand_ref: string;
  payload: unknown;
  created_at: string;
  attempt_count: number;
};

type RunnerSnapshot = {
  customer_errand_ref: string;
  source: string | null;

  runner_ref: string;
  runner_full_name: string | null;
  runner_verification_status: string;
  runner_service_area: string | null;

  rating_average: string | null;
  rating_count: number;
  completed_jobs: number;

  job_status: string;
  errand_stage: string;

  accepted_at: string | null;
  started_at: string | null;
  pickup_arrived_at: string | null;
  delivery_started_at: string | null;
  delivery_arrived_at: string | null;
  completion_submitted_at: string | null;

  source_job_updated_at: string;
};

type CustomerErrandLock = {
  status: string;
  provider_id: string | null;
};

type ProcessResult =
  | "processed"
  | "skipped"
  | "retried"
  | "idle";

function isRecord(
  value: unknown,
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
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

  const number = Number(value);

  return Number.isFinite(number) ? number : null;
}

function cleanOptionalText(
  value: string | null,
  maximum = 300,
): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const cleaned = value.trim().slice(0, maximum);

  return cleaned || null;
}

function isAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();

  if (!secret) {
    return false;
  }

  return (
    request.headers.get("authorization") ===
    `Bearer ${secret}`
  );
}

/**
 * Determine the Customer-facing status from the Runner job status.
 *
 * Runner completion directly completes the Customer errand.
 * Customer confirmation is not part of this current workflow.
 *
 * completion_submitted is treated as completed for compatibility
 * with Runner jobs created by the previous implementation.
 */
function getNextCustomerErrandStatus(
  currentStatus: string,
  runnerStatus: string,
): string | null {
  const runnerHasCompleted =
    runnerStatus === "completed" ||
    runnerStatus === "completion_submitted";

  if (runnerHasCompleted) {
    if (
      [
        "requested",
        "accepted",
        "in_progress",
        "completion_submitted",
      ].includes(currentStatus)
    ) {
      return "completed";
    }

    return null;
  }

  if (
    currentStatus === "requested" &&
    runnerStatus === "accepted"
  ) {
    return "accepted";
  }

  if (
    ["requested", "accepted"].includes(currentStatus) &&
    runnerStatus === "in_progress"
  ) {
    return "in_progress";
  }

  return null;
}

async function readTargetCustomerErrandRef(
  request: Request,
): Promise<string | null> {
  const raw = await request.text();

  // Scheduled recovery requests have no body.
  if (!raw.trim()) {
    return null;
  }

  let body: unknown;

  try {
    body = JSON.parse(raw);
  } catch {
    throw new Error("Invalid integration request body.");
  }

  if (
    !isRecord(body) ||
    !isUuid(body.customerErrandRef)
  ) {
    throw new Error("Invalid Customer errand reference.");
  }

  return body.customerErrandRef;
}

async function loadRunnerSnapshot(
  client: PoolClient,
  event: RunnerOutboxEvent,
): Promise<RunnerSnapshot | null> {
  if (!isRecord(event.payload)) {
    throw new Error(
      "Runner integration event payload is invalid.",
    );
  }

  const payloadErrandRef =
    event.payload.customerErrandRef;

  const payloadRunnerRef =
    event.payload.runnerRef;

  if (
    typeof payloadErrandRef !== "string" ||
    payloadErrandRef !== event.customer_errand_ref
  ) {
    throw new Error(
      "Runner integration event has an invalid Customer errand reference.",
    );
  }

  if (!isUuid(payloadRunnerRef)) {
    throw new Error(
      "Runner integration event has an invalid Runner reference.",
    );
  }

  const result = await client.query<RunnerSnapshot>(
    `SELECT
       j.customer_errand_ref,

       j.source_projection->>'source' AS source,

       a.id::text AS runner_ref,
       a.full_name AS runner_full_name,
       a.verification_status AS runner_verification_status,

       p.service_area AS runner_service_area,

       ratings.rating_average,
       ratings.rating_count,

       completed.completed_jobs,

       j.status AS job_status,
       j.errand_stage,

       j.accepted_at::text AS accepted_at,
       j.started_at::text AS started_at,
       j.pickup_arrived_at::text AS pickup_arrived_at,
       j.delivery_started_at::text AS delivery_started_at,
       j.delivery_arrived_at::text AS delivery_arrived_at,
       j.completion_submitted_at::text
         AS completion_submitted_at,

       j.updated_at::text AS source_job_updated_at

     FROM public.runner_jobs AS j

     INNER JOIN public.runner_accounts AS a
       ON a.id = j.accepted_runner_id

     LEFT JOIN public.runner_profiles AS p
       ON p.runner_id = a.id

     LEFT JOIN LATERAL (
       SELECT
         AVG(r.score)::numeric(4, 2)::text
           AS rating_average,
         COUNT(*)::integer AS rating_count
       FROM public.runner_service_ratings AS r
       WHERE r.runner_id = a.id
     ) AS ratings ON true

     LEFT JOIN LATERAL (
       SELECT
         COUNT(*)::integer AS completed_jobs
       FROM public.runner_jobs AS completed_jobs
       WHERE completed_jobs.accepted_runner_id = a.id
         AND completed_jobs.status = 'completed'
     ) AS completed ON true

     WHERE j.customer_errand_ref = $1
       AND j.accepted_runner_id = $2
     LIMIT 1`,
    [
      event.customer_errand_ref,
      payloadRunnerRef,
    ],
  );

  const snapshot = result.rows[0];

  if (!snapshot) {
    throw new Error(
      "The accepted Runner job or Runner account could not be found.",
    );
  }

  // Only automatic-dispatch jobs belong to this integration.
  if (snapshot.source !== "automatic_dispatch") {
    return null;
  }

  if (
    snapshot.runner_ref !== payloadRunnerRef ||
    !snapshot.runner_full_name?.trim()
  ) {
    throw new Error(
      "The accepted Runner identity or profile is incomplete.",
    );
  }

  if (
    !VALID_RUNNER_STATUSES.has(snapshot.job_status) ||
    !VALID_RUNNER_STAGES.has(snapshot.errand_stage)
  ) {
    throw new Error(
      "The Runner job has an unsupported status or stage.",
    );
  }

  if (
    !snapshot.accepted_at ||
    !snapshot.source_job_updated_at
  ) {
    throw new Error(
      "The accepted Runner job is missing required timestamps.",
    );
  }

  return snapshot;
}

async function applyCustomerProjection(
  event: RunnerOutboxEvent,
  snapshot: RunnerSnapshot,
): Promise<"applied" | "duplicate" | "ignored"> {
  const runnerFullName =
    snapshot.runner_full_name?.trim();

  if (!runnerFullName) {
    throw new Error(
      "The accepted Runner profile has no valid full name.",
    );
  }

  const client = await customerDatabasePool().connect();
  let paymentDueNotificationQueued = false;
  let receiptEmailQueued = false;

  try {
    await client.query("BEGIN");

    const errandResult =
      await client.query<CustomerErrandLock>(
        `SELECT
           status,
           provider_id::text AS provider_id
         FROM public.errands
         WHERE id = $1::uuid
         FOR UPDATE`,
        [event.customer_errand_ref],
      );

    const errand = errandResult.rows[0];

    if (!errand) {
      await client.query("COMMIT");
      return "ignored";
    }

    /*
     * Record each source event once.
     * The inbox record and Customer projection share
     * the same Customer database transaction.
     */
    const inboxResult = await client.query(
      `INSERT INTO public.customer_runner_integration_inbox (
         source_event_id,
         errand_id,
         event_type,
         payload,
         source_created_at
       )
       VALUES (
         $1::uuid,
         $2::uuid,
         $3,
         $4::jsonb,
         $5::timestamptz
       )
       ON CONFLICT (source_event_id)
       DO NOTHING
       RETURNING source_event_id`,
      [
        event.id,
        event.customer_errand_ref,
        event.event_type,
        JSON.stringify(event.payload),
        event.created_at,
      ],
    );

    if (!inboxResult.rowCount) {
      await client.query("COMMIT");
      return "duplicate";
    }

    /*
     * Runner IDs must never be written into provider_id.
     * Do not override cancelled or disputed Customer errands.
     */
    if (
      errand.provider_id !== null ||
      !CUSTOMER_STATUSES_THAT_CAN_RECEIVE_RUNNER.has(
        errand.status,
      )
    ) {
      await client.query("COMMIT");
      return "ignored";
    }

    /*
     * Preserve the Runner assignment projection for the
     * Customer application and other read-only views.
     */
    await client.query(
      `INSERT INTO public.customer_runner_assignment_projection (
         errand_id,
         runner_ref,
         runner_full_name,
         runner_photo_url,
         runner_rating_average,
         runner_rating_count,
         runner_completed_jobs,
         runner_verified,
         runner_service_area,
         runner_job_status,
         runner_errand_stage,
         runner_accepted_at,
         runner_started_at,
         runner_pickup_arrived_at,
         runner_delivery_started_at,
         runner_delivery_arrived_at,
         runner_completion_submitted_at,
         source_job_updated_at,
         source_event_id,
         source_event_type
       )
       VALUES (
         $1::uuid,
         $2,
         $3,
         NULL,
         $4,
         $5,
         $6,
         $7,
         $8,
         $9,
         $10,
         $11::timestamptz,
         $12::timestamptz,
         $13::timestamptz,
         $14::timestamptz,
         $15::timestamptz,
         $16::timestamptz,
         $17::timestamptz,
         $18::uuid,
         $19
       )

       ON CONFLICT (errand_id)
       DO UPDATE SET
         runner_ref =
           EXCLUDED.runner_ref,

         runner_full_name =
           EXCLUDED.runner_full_name,

         runner_photo_url =
           COALESCE(
             EXCLUDED.runner_photo_url,
             public.customer_runner_assignment_projection.runner_photo_url
           ),

         runner_rating_average =
           EXCLUDED.runner_rating_average,

         runner_rating_count =
           EXCLUDED.runner_rating_count,

         runner_completed_jobs =
           EXCLUDED.runner_completed_jobs,

         runner_verified =
           EXCLUDED.runner_verified,

         runner_service_area =
           EXCLUDED.runner_service_area,

         runner_job_status =
           EXCLUDED.runner_job_status,

         runner_errand_stage =
           EXCLUDED.runner_errand_stage,

         runner_accepted_at =
           EXCLUDED.runner_accepted_at,

         runner_started_at =
           EXCLUDED.runner_started_at,

         runner_pickup_arrived_at =
           EXCLUDED.runner_pickup_arrived_at,

         runner_delivery_started_at =
           EXCLUDED.runner_delivery_started_at,

         runner_delivery_arrived_at =
           EXCLUDED.runner_delivery_arrived_at,

         runner_completion_submitted_at =
           EXCLUDED.runner_completion_submitted_at,

         source_job_updated_at =
           EXCLUDED.source_job_updated_at,

         source_event_id =
           EXCLUDED.source_event_id,

         source_event_type =
           EXCLUDED.source_event_type,

         updated_at = now()

       WHERE
         EXCLUDED.source_job_updated_at >=
         public.customer_runner_assignment_projection.source_job_updated_at`,
      [
        event.customer_errand_ref,
        snapshot.runner_ref,
        runnerFullName.slice(0, 160),
        nullableNumber(snapshot.rating_average),
        snapshot.rating_count ?? 0,
        snapshot.completed_jobs ?? 0,
        snapshot.runner_verification_status === "approved",
        cleanOptionalText(snapshot.runner_service_area),
        snapshot.job_status,
        snapshot.errand_stage,
        snapshot.accepted_at,
        snapshot.started_at,
        snapshot.pickup_arrived_at,
        snapshot.delivery_started_at,
        snapshot.delivery_arrived_at,
        snapshot.completion_submitted_at,
        snapshot.source_job_updated_at,
        event.id,
        event.event_type,
      ],
    );

    /*
     * Automatically project Runner progress to the Customer errand.
     *
     * Runner completed or legacy completion_submitted:
     *   Customer errand -> completed
     *
     * There is no intermediate Customer confirmation state
     * in this current workflow.
     */
    if (snapshot.job_status === "in_progress" && snapshot.errand_stage === "delivery_arrived") {
      const paymentDetails = await client.query(
        `SELECT customer_id::text AS customer_id, service_fee_amount, currency,
                service_payment_method, payment_status, public_code
         FROM public.errands WHERE id = $1::uuid LIMIT 1`,
        [event.customer_errand_ref],
      );
      const due = paymentDetails.rows[0];
      if (due?.service_payment_method === "cash" && due.payment_status !== "paid" && Number(due.service_fee_amount) > 0) {
        const amount = Number(due.service_fee_amount);
        const notice = await client.query(
          `INSERT INTO public.notifications
            (user_id, kind, title, body, href, entity_type, entity_id)
           VALUES ($1::uuid, 'payment_due', 'Cash payment due', $2, $3, 'errand', $4::uuid)
           ON CONFLICT DO NOTHING
           RETURNING id::text AS id`,
          [
            due.customer_id,
            `${due.public_code} · KES ${amount.toLocaleString("en-KE", { maximumFractionDigits: 2 })} is due to your Runner. Pay directly in cash and wait for the Runner to confirm in SaMi.`,
            `/(app)/errand/${event.customer_errand_ref}/completion-payment`,
            event.customer_errand_ref,
          ],
        );
        if (notice.rows[0]) {
          await client.query(
            `INSERT INTO public.customer_notification_delivery_outbox
              (notification_id, account_id, notification_type, payload)
             VALUES ($1::uuid,$2::uuid,'errand_payment_due',$3::jsonb)
             ON CONFLICT (notification_id) DO NOTHING`,
            [
              notice.rows[0].id,
              due.customer_id,
              JSON.stringify({
                type: "errand_payment_due",
                errandId: event.customer_errand_ref,
                amount: String(amount),
                currency: due.currency?.trim() || "KES",
              }),
            ],
          );
          paymentDueNotificationQueued = true;
        }
      }
    }

    const nextCustomerStatus =
      getNextCustomerErrandStatus(
        errand.status,
        snapshot.job_status,
      );

    if (
      nextCustomerStatus &&
      nextCustomerStatus !== errand.status
    ) {
      const updatedErrand = await client.query(
        `UPDATE public.errands
         SET
           status = $2,

           completed_at = CASE
             WHEN $2 = 'completed'
               THEN COALESCE(completed_at, now())
             ELSE completed_at
           END,

           version = version + 1,
           updated_at = now()

         WHERE id = $1::uuid
           AND provider_id IS NULL
           AND status = $3
         RETURNING id`,
        [
          event.customer_errand_ref,
          nextCustomerStatus,
          errand.status,
        ],
      );

      if (updatedErrand.rowCount) {
        const isCompletion =
          nextCustomerStatus === "completed";

        await client.query(
          `INSERT INTO public.errand_events (
             errand_id,
             actor_id,
             event_type,
             from_status,
             to_status,
             note,
             metadata
           )
           VALUES (
             $1::uuid,
             NULL,
             $2,
             $3,
             $4,
             $5,
             $6::jsonb
           )`,
          [
            event.customer_errand_ref,
            isCompletion
              ? "runner_completed_errand"
              : "runner_status_projected",
            errand.status,
            nextCustomerStatus,
            isCompletion
              ? "Runner completed the errand after payment verification and Customer rating."
              : "Runner progress was synchronized with the Customer errand.",
            JSON.stringify({
              runnerRef: snapshot.runner_ref,
              runnerJobStatus: snapshot.job_status,
              runnerErrandStage: snapshot.errand_stage,
              sourceEventId: event.id,
              sourceEventType: event.event_type,
              completionSource: isCompletion
                ? "runner_completion"
                : null,
            }),
          ],
        );
      }
    }

    if (snapshot.job_status === "completed") {
      const receiptQueue = await client.query(
        `INSERT INTO public.receipt_email_outbox
          (errand_id, customer_id, kind, idempotency_key)
         SELECT id, customer_id, 'completion', 'completion'
         FROM public.errands
         WHERE id = $1::uuid AND status = 'completed'
         ON CONFLICT (errand_id, idempotency_key) DO NOTHING
         RETURNING id`,
        [event.customer_errand_ref],
      );
      receiptEmailQueued = Boolean(receiptQueue.rowCount);
    }

    await client.query("COMMIT");
    if (paymentDueNotificationQueued || receiptEmailQueued) {
      after(async () => {
        const secret = process.env.CRON_SECRET?.trim();
        if (!secret) return;
        const base = process.env.APP_URL?.trim() ||
          (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "");
        if (!base) return;
        const tasks = [
          paymentDueNotificationQueued ? "/api/internal/payment-due-notification-recovery" : null,
          receiptEmailQueued ? "/api/internal/receipt-email-recovery" : null,
        ].filter((path): path is string => Boolean(path));
        await Promise.all(tasks.map((path) =>
          fetch(new URL(path, base), {
            method: "POST",
            headers: { Authorization: `Bearer ${secret}` },
            cache: "no-store",
          }).catch((cause) => console.error("[SaMi Runner integration] Outbox worker wake failed.", { path, error: cause instanceof Error ? cause.message : "unknown" })),
        ));
      });
    }

    return "applied";
  } catch (cause) {
    await client.query("ROLLBACK").catch(
      () => undefined,
    );

    throw cause;
  } finally {
    client.release();
  }
}

async function scheduleRetry(
  event: RunnerOutboxEvent,
  cause: unknown,
): Promise<void> {
  const backoffSeconds = Math.min(
    300,
    5 * Math.pow(
      2,
      Math.min(event.attempt_count, 6),
    ),
  );

  const reason =
    cause instanceof Error
      ? cause.message
      : "Unknown Runner integration processing error.";

  await runnerDatabasePool().query(
    `UPDATE public.runner_integration_outbox
     SET
       attempt_count = attempt_count + 1,
       available_at =
         now() + ($2::integer * interval '1 second'),
       last_error = $3
     WHERE id = $1::uuid
       AND delivered_at IS NULL`,
    [
      event.id,
      backoffSeconds,
      reason.slice(0, 1000),
    ],
  );
}

async function processNextEvent(
  customerErrandRef: string | null,
): Promise<ProcessResult> {
  const client = await runnerDatabasePool().connect();

  let event: RunnerOutboxEvent | null = null;
  let transactionOpen = false;

  try {
    await client.query("BEGIN");
    transactionOpen = true;

    const result =
      await client.query<RunnerOutboxEvent>(
        `SELECT
           id::text AS id,
           event_type,
           customer_errand_ref,
           payload,
           created_at::text AS created_at,
           attempt_count

         FROM public.runner_integration_outbox

         WHERE delivered_at IS NULL
           AND available_at <= now()
           AND (
             $1::text IS NULL
             OR customer_errand_ref = $1
           )

         ORDER BY available_at ASC, created_at ASC

         LIMIT 1
         FOR UPDATE SKIP LOCKED`,
        [customerErrandRef],
      );

    event = result.rows[0] ?? null;

    if (!event) {
      await client.query("COMMIT");
      transactionOpen = false;

      return "idle";
    }

    // Unknown events must not block the integration queue.
    if (!SUPPORTED_EVENTS.has(event.event_type)) {
      await client.query(
        `UPDATE public.runner_integration_outbox
         SET
           delivered_at = COALESCE(delivered_at, now()),
           last_error = NULL
         WHERE id = $1::uuid`,
        [event.id],
      );

      await client.query("COMMIT");
      transactionOpen = false;

      return "skipped";
    }

    if (!isUuid(event.customer_errand_ref)) {
      throw new Error(
        "The Customer errand reference is not a valid UUID.",
      );
    }

    const snapshot = await loadRunnerSnapshot(
      client,
      event,
    );

    // Ignore jobs created by another assignment workflow.
    if (!snapshot) {
      await client.query(
        `UPDATE public.runner_integration_outbox
         SET
           delivered_at = COALESCE(delivered_at, now()),
           last_error = NULL
         WHERE id = $1::uuid`,
        [event.id],
      );

      await client.query("COMMIT");
      transactionOpen = false;

      return "skipped";
    }

    const projectionResult =
      await applyCustomerProjection(event, snapshot);

    /*
     * Mark the source event delivered only after the Customer
     * transaction commits. Customer inbox processing is idempotent,
     * so retries remain safe.
     */
    await client.query(
      `UPDATE public.runner_integration_outbox
       SET
         delivered_at = COALESCE(delivered_at, now()),
         last_error = NULL
       WHERE id = $1::uuid`,
      [event.id],
    );

    await client.query("COMMIT");
    transactionOpen = false;

    return projectionResult === "applied"
      ? "processed"
      : "skipped";
  } catch (cause) {
    if (transactionOpen) {
      await client.query("ROLLBACK").catch(
        () => undefined,
      );
    }

    if (event) {
      try {
        await scheduleRetry(event, cause);
      } catch (retryCause) {
        console.error(
          "[SaMi Runner integration] Retry scheduling failed.",
          retryCause instanceof Error
            ? retryCause.message
            : "Unknown retry error",
        );
      }

      console.error(
        "[SaMi Runner integration] Event processing failed.",
        {
          eventId: event.id,
          errandRef: event.customer_errand_ref,
          message:
            cause instanceof Error
              ? cause.message
              : "Unknown processing error",
        },
      );

      return "retried";
    }

    throw cause;
  } finally {
    client.release();
  }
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
      {
        ok: false,
        error: "Unauthorized.",
      },
      { status: 401 },
    );
  }

  let targetCustomerErrandRef: string | null;

  try {
    targetCustomerErrandRef =
      await readTargetCustomerErrandRef(request);
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: "Invalid Customer errand reference.",
      },
      { status: 400 },
    );
  }

  const totals = {
    processed: 0,
    skipped: 0,
    retried: 0,
  };

  try {
    for (
      let index = 0;
      index < BATCH_SIZE;
      index += 1
    ) {
      const result = await processNextEvent(
        targetCustomerErrandRef,
      );

      if (result === "idle") {
        break;
      }

      totals[result] += 1;
    }

    return NextResponse.json(
      {
        ok: true,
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
      "[SaMi Runner integration] Queue processing failed.",
      cause instanceof Error
        ? cause.message
        : "Unknown database error",
    );

    return NextResponse.json(
      {
        ok: false,
        error:
          "The Runner integration queue could not be processed.",
        processed: totals,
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