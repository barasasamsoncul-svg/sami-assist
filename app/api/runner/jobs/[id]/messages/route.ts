import { after, NextResponse } from "next/server";
import { sendExpoPushToAccount } from "@/lib/notifications/expo-push";

import { authenticateRunner } from "@/apps/runner/server/auth";
import { query as runnerQuery } from "@/apps/runner/server/db";
import { errorResponse, isRecord } from "@/apps/runner/server/http";
import { query as customerQuery } from "@/lib/db";
import { createR2ReadUrl } from "@/lib/storage/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ id: string }>;
};

type JobAccessRow = {
  id: string;
  customer_errand_ref: string;
  status: string;
  source_projection: Record<string, unknown> | null;
};

type CustomerRow = {
  id: string;
  full_name: string | null;
  phone: string | null;
  avatar_key: string | null;
  rating: number | string | null;
};

type RunnerRow = {
  id: string;
  full_name: string | null;
  avatar_storage_key: string | null;
};

type MessageRow = {
  id: string;
  sender_type: "customer" | "runner";
  sender_ref: string;
  sender_name: string;
  message: string;
  created_at: string;
  customer_read_at: string | null;
  runner_read_at: string | null;
};

function safeText(value: unknown, maxLength: number): string {
  return typeof value === "string"
    ? value.trim().slice(0, maxLength)
    : "";
}

function validId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

async function getAssignedJob(jobId: string, runnerId: string) {
  const result = await runnerQuery<JobAccessRow>(
    `SELECT
       id,
       customer_errand_ref,
       status,
       source_projection
     FROM public.runner_jobs
     WHERE id = $1::uuid
       AND accepted_runner_id = $2::uuid
       AND status IN ('accepted', 'in_progress', 'completion_submitted')
     LIMIT 1`,
    [jobId, runnerId],
  );

  const job = result.rows[0] ?? null;
  if (!job) return null;

  const errand = await customerQuery<{ status: string }>(
    `SELECT status
     FROM public.errands
     WHERE id::text = $1
       AND status IN ('assigned', 'accepted', 'in_progress', 'completion_submitted')
     LIMIT 1`,
    [job.customer_errand_ref],
  );

  // The Customer errand is the canonical lifecycle record. A completed
  // errand immediately revokes messaging, even if Runner status lags.
  return errand.rows[0] ? job : null;
}

async function getConversationProfiles(
  job: JobAccessRow,
  runnerId: string,
) {
  const customerResult = await customerQuery<CustomerRow>(
    `SELECT
       u.id,
       u.full_name,
       u.phone,
       u.avatar_key,
       (
         SELECT AVG(r.score)::numeric(4, 2)
         FROM public.errand_ratings AS r
         WHERE r.reviewee_id = u.id
       ) AS rating
     FROM public.errands AS e
     JOIN public.users AS u ON u.id = e.customer_id
     WHERE e.id::text = $1
       AND u.role = 'customer'
     LIMIT 1`,
    [job.customer_errand_ref],
  );

  const runnerResult = await runnerQuery<RunnerRow>(
    `SELECT
       a.id,
       a.full_name,
       p.avatar_storage_key
     FROM public.runner_accounts AS a
     LEFT JOIN public.runner_profiles AS p
       ON p.runner_id = a.id
     WHERE a.id = $1::uuid
     LIMIT 1`,
    [runnerId],
  );

  const customer = customerResult.rows[0];
  const runner = runnerResult.rows[0];

  const source = job.source_projection ?? {};
  const customerName =
    customer?.full_name?.trim() ||
    safeText(source.customerName, 120) ||
    "Customer";
  const customerPhone =
    customer?.phone?.trim() ||
    safeText(source.customerPhone, 40) ||
    null;

  const [customerAvatarUrl, runnerAvatarUrl] = await Promise.all([
    customer?.avatar_key
      ? createR2ReadUrl(customer.avatar_key).catch(() => null)
      : Promise.resolve(null),
    runner?.avatar_storage_key
      ? createR2ReadUrl(runner.avatar_storage_key).catch(() => null)
      : Promise.resolve(null),
  ]);

  return {
    customer: {
      id: customer?.id ?? null,
      name: customerName,
      phone: customerPhone,
      rating:
        customer?.rating == null
          ? null
          : Number(customer.rating),
      avatarUrl: customerAvatarUrl,
    },
    runner: {
      id: runner?.id ?? runnerId,
      name: runner?.full_name?.trim() || "You",
      avatarUrl: runnerAvatarUrl,
    },
  };
}

async function getMessages(jobId: string) {
  const result = await runnerQuery<MessageRow>(
    `SELECT
       id,
       sender_type,
       sender_ref,
       sender_name,
       message,
       created_at,
       customer_read_at,
       runner_read_at
     FROM public.runner_job_messages
     WHERE job_id = $1::uuid
     ORDER BY created_at DESC, id DESC
     LIMIT 300`,
    [jobId],
  );

  return [...result.rows].reverse().map((row) => ({
    id: row.id,
    senderType: row.sender_type,
    senderRef: row.sender_ref,
    senderName: row.sender_name,
    message: row.message,
    createdAt: row.created_at,
    readAt:
      row.sender_type === "customer"
        ? row.runner_read_at
        : row.customer_read_at,
  }));
}

async function getRunnerUnreadCount(jobId: string): Promise<number> {
  const result = await runnerQuery<{
    unread_count: number | string;
  }>(
    `SELECT COUNT(*)::int AS unread_count
     FROM public.runner_job_messages
     WHERE job_id = $1::uuid
       AND sender_type = 'customer'
       AND runner_read_at IS NULL`,
    [jobId],
  );

  return Number(result.rows[0]?.unread_count ?? 0);
}

export async function GET(
  request: Request,
  context: RouteContext,
) {
  try {
    const auth = await authenticateRunner(request);
    if (auth.response) return auth.response;

    const { id } = await context.params;
    if (!validId(id)) {
      return errorResponse("A valid errand is required.", 400);
    }

    const job = await getAssignedJob(id, auth.runner.id);
if (!job) {
  return errorResponse(
    "We couldn't open this conversation right now.",
    403,
  );
}

if (new URL(request.url).searchParams.get("view") === "messages") {
  const [messages, unreadCount] = await Promise.all([
    getMessages(id),
    getRunnerUnreadCount(id),
  ]);

  return NextResponse.json(
    { messages, unreadCount },
    { headers: { "Cache-Control": "no-store, private" } },
  );
}

const [profiles, messages, unreadCount] = await Promise.all([
  getConversationProfiles(job, auth.runner.id),
  getMessages(id),
  getRunnerUnreadCount(id),
]);

return NextResponse.json(
  { conversation: profiles, messages, unreadCount },
  { headers: { "Cache-Control": "no-store, private" } },
);
  } catch (cause) {
    console.error(
      "[SaMi Runner messages] Read failed.",
      cause instanceof Error ? cause.message : "unknown error",
    );
    return errorResponse(
      "Messages could not be loaded. Check the messaging migration and try again.",
      503,
    );
  }
}

export async function POST(
  request: Request,
  context: RouteContext,
) {
  try {
    const auth = await authenticateRunner(request);
    if (auth.response) return auth.response;

    const { id } = await context.params;
    if (!validId(id)) {
      return errorResponse("A valid errand is required.", 400);
    }

    const job = await getAssignedJob(id, auth.runner.id);
if (!job) {
  return errorResponse(
    "We couldn't open this conversation right now.",
    403,
  );
}

    const payload: unknown = await request.json().catch(() => null);
    if (!isRecord(payload)) {
      return errorResponse("Enter a message before sending.", 400);
    }


    if (payload.action === "mark_read") {
  const marked = await runnerQuery<{ id: string }>(
    `UPDATE public.runner_job_messages
     SET runner_read_at = NOW()
     WHERE job_id = $1::uuid
       AND sender_type = 'customer'
       AND runner_read_at IS NULL
     RETURNING id`,
    [id],
  );

  return NextResponse.json(
    {
      success: true,
      markedCount: marked.rows.length,
      unreadCount: 0,
    },
    { headers: { "Cache-Control": "no-store, private" } },
  );
}

    const message = safeText(payload.message, 4000);
    if (!message) {
      return errorResponse("Enter a message before sending.", 400);
    }

    const clientMessageId = safeText(payload.clientMessageId, 100);
    if (!/^[A-Za-z0-9_-]{10,100}$/.test(clientMessageId)) {
      return errorResponse("A valid message request identifier is required.", 400);
    }

    const inserted = await runnerQuery<{
      id: string;
      sender_type: "runner";
      sender_ref: string;
      sender_name: string;
      message: string;
      created_at: string;
      customer_read_at: string | null;
      runner_read_at: string | null;
    }>(
      `INSERT INTO public.runner_job_messages (
         job_id,
         customer_errand_ref,
         runner_id,
         sender_type,
         sender_ref,
         sender_name,
         message,
         client_message_id
       )
       VALUES ($1::uuid, $2, $3::uuid, 'runner', $3, $4, $5, $6)
       ON CONFLICT (
         job_id,
         sender_type,
         sender_ref,
         client_message_id
       )
       WHERE client_message_id IS NOT NULL
       DO NOTHING
       RETURNING
         id, sender_type, sender_ref, sender_name, message, created_at,
         customer_read_at, runner_read_at`,
      [
        id,
        job.customer_errand_ref,
        auth.runner.id,
        auth.runner.full_name?.trim() || "Runner",
        message,
        clientMessageId,
      ],
    );

    let row = inserted.rows[0];
    if (!row) {
      const existing = await runnerQuery<{
        id: string;
        sender_type: "runner";
        sender_ref: string;
        sender_name: string;
        message: string;
        created_at: string;
        customer_read_at: string | null;
        runner_read_at: string | null;
      }>(
        `SELECT
           id, sender_type, sender_ref, sender_name, message, created_at,
           customer_read_at, runner_read_at
         FROM public.runner_job_messages
         WHERE job_id = $1::uuid
           AND sender_type = 'runner'
           AND sender_ref = $2
           AND client_message_id = $3
         LIMIT 1`,
        [id, auth.runner.id, clientMessageId],
      );
      row = existing.rows[0];
    }

    if (!row) {
      throw new Error("The message could not be confirmed after an idempotent retry.");
    }

    // Resolve the errand's Customer once and persist the message in the
    // Customer inbox. The sender is the Runner, not the inbox recipient.
    const customerResult = await customerQuery<{
      customer_id: string;
    }>(
      `SELECT customer_id
       FROM public.errands
       WHERE id::text = $1
       LIMIT 1`,
      [job.customer_errand_ref],
    );
    const customerId = customerResult.rows[0]?.customer_id;
    if (!customerId) {
      throw new Error("The Customer for this errand could not be found.");
    }

    await customerQuery(
      `INSERT INTO public.notifications (
         user_id,
         kind,
         title,
         body,
         href,
         entity_type,
         entity_id,
         source_message_id
       )
       VALUES (
         $1::uuid,
         'message',
         'New message',
         $2,
         $3,
         'errand',
         $4::uuid,
         $5::uuid
       )
       ON CONFLICT (source_message_id) DO NOTHING`,
      [
        customerId,
        `${row.sender_name?.trim() || "SaMi Runner"}: ${row.message}`.slice(0, 1000),
        `/(app)/errand/${job.customer_errand_ref}/messages`,
        job.customer_errand_ref,
        row.id,
      ],
    );

    after(async () => {
      try {
        await sendExpoPushToAccount({
          accountType: "customer",
          accountId: customerId,
          title: row.sender_name?.trim() || "SaMi Runner",
          body: row.message,
          data: {
            type: "errand_message",
            errandId: job.customer_errand_ref,
            jobId: id,
          },
        });
      } catch (cause) {
        console.error(
          "[SaMi Runner Push] Customer notification failed.",
          cause instanceof Error ? cause.message : "Unknown error",
        );
      }
    });
    return NextResponse.json(
      {
        message: {
          id: row.id,
          senderType: row.sender_type,
          senderRef: row.sender_ref,
          senderName: row.sender_name,
          message: row.message,
          createdAt: row.created_at,
        },
      },
      { headers: { "Cache-Control": "no-store, private" } },
    );
  } catch (cause) {
    console.error(
      "[SaMi Runner messages] Send failed.",
      cause instanceof Error ? cause.message : "unknown error",
    );
    return errorResponse(
      "Your message could not be sent. Please try again.",
      503,
    );
  }
}
