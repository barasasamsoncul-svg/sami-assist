import { NextResponse } from "next/server";

import { authenticateRunner } from "@/apps/runner/server/auth";
import { query as notificationQuery } from "@/lib/db";
import { query as runnerQuery } from "@/apps/runner/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RunnerNotificationRow = {
  id: string;
  kind: string;
  title: string;
  body: string;
  errand_id: string | null;
  runner_job_id: string | null;
  read_at: string | null;
  created_at: string;
};

function error(message: string, status = 400) {
  return NextResponse.json(
    { error: message },
    {
      status,
      headers: { "Cache-Control": "no-store, private" },
    },
  );
}

function validUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

export async function GET(request: Request) {
  try {
    const auth = await authenticateRunner(request);

    if (auth.response) return auth.response;

    const activeJobs = await runnerQuery<{ id: string; customer_errand_ref: string }>(
      `SELECT id, customer_errand_ref
       FROM public.runner_jobs
       WHERE accepted_runner_id = $1::uuid
         AND status IN ('accepted', 'in_progress', 'completion_submitted')`,
      [auth.runner.id],
    );
    const customerErrandRefs = activeJobs.rows.map((row) => row.customer_errand_ref);
    const activeCustomerErrands = customerErrandRefs.length
      ? await notificationQuery<{ id: string }>(
          `SELECT id::text AS id
           FROM public.errands
           WHERE id::text = ANY($1::text[])
             AND status IN ('assigned', 'accepted', 'in_progress', 'completion_submitted')`,
          [customerErrandRefs],
        )
      : { rows: [] as { id: string }[] };
    const activeErrandIds = new Set(activeCustomerErrands.rows.map((row) => row.id));
    const activeJobIds = activeJobs.rows
      .filter((row) => activeErrandIds.has(row.customer_errand_ref))
      .map((row) => row.id);

    const [notifications, unread] = await Promise.all([
      notificationQuery<RunnerNotificationRow>(
        `SELECT
           id,
           kind,
           title,
           body,
           errand_id,
           runner_job_id,
           read_at,
           created_at
         FROM public.runner_notifications
         WHERE runner_id = $1::uuid
           AND (kind <> 'message' OR runner_job_id = ANY($2::uuid[]))
         ORDER BY created_at DESC
         LIMIT 50`,
        [auth.runner.id, activeJobIds],
      ),
      notificationQuery<{ unread_count: number | string }>(
        `SELECT COUNT(*)::int AS unread_count
         FROM public.runner_notifications
         WHERE runner_id = $1::uuid
           AND read_at IS NULL
           AND (kind <> 'message' OR runner_job_id = ANY($2::uuid[]))`,
        [auth.runner.id, activeJobIds],
      ),
    ]);

    return NextResponse.json(
      {
        notifications: notifications.rows.map((row) => ({
          id: row.id,
          kind: row.kind,
          title: row.title,
          body: row.body,
          errandId: row.errand_id,
          jobId: row.runner_job_id,
          readAt: row.read_at,
          createdAt: row.created_at,
        })),
        unread: Number(unread.rows[0]?.unread_count ?? 0),
      },
      {
        headers: { "Cache-Control": "no-store, private" },
      },
    );
  } catch (cause) {
    console.error(
      "[SaMi Runner Notifications] Read failed.",
      cause instanceof Error ? cause.message : "Unknown error",
    );

    return error(
      "Notifications could not be loaded. Please try again.",
      503,
    );
  }
}

export async function POST(request: Request) {
  try {
    const auth = await authenticateRunner(request);

    if (auth.response) return auth.response;

    const payload: unknown = await request.json().catch(() => null);

    if (
      !payload ||
      typeof payload !== "object" ||
      Array.isArray(payload)
    ) {
      return error("A valid notification request is required.");
    }

    const body = payload as Record<string, unknown>;

    if (body.action !== "mark_read") {
      return error("Unsupported notification action.");
    }

    const id =
      typeof body.id === "string" ? body.id.trim() : "";

    if (id && !validUuid(id)) {
      return error("A valid notification is required.");
    }

    const result = id
      ? await notificationQuery<{ id: string }>(
          `UPDATE public.runner_notifications
           SET read_at = now()
           WHERE id = $1::uuid
             AND runner_id = $2::uuid
             AND read_at IS NULL
           RETURNING id`,
          [id, auth.runner.id],
        )
      : await notificationQuery<{ id: string }>(
          `UPDATE public.runner_notifications
           SET read_at = now()
           WHERE runner_id = $1::uuid
             AND read_at IS NULL
           RETURNING id`,
          [auth.runner.id],
        );

    return NextResponse.json(
      {
        success: true,
        markedCount: result.rows.length,
      },
      {
        headers: { "Cache-Control": "no-store, private" },
      },
    );
  } catch (cause) {
    console.error(
      "[SaMi Runner Notifications] Update failed.",
      cause instanceof Error ? cause.message : "Unknown error",
    );

    return error(
      "The notification could not be updated.",
      503,
    );
  }
}