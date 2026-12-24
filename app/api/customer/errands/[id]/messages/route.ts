import { after, NextResponse } from "next/server";
import { sendExpoPushToAccount } from "@/lib/notifications/expo-push";

import { getCurrentUser } from "@/lib/auth";
import { query as customerQuery } from "@/lib/db";
import { query as runnerQuery } from "@/apps/runner/server/db";
import { errorResponse, isRecord } from "@/apps/runner/server/http";
import { createR2ReadUrl } from "@/lib/storage/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ id: string }>;
};

type RunnerJobRow = {
  id: string;
  runner_id: string;
  status: string;
};

type RunnerProfileRow = {
  id: string;
  full_name: string | null;
  phone_e164: string | null;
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

function error(message: string, status = 400) {
  return NextResponse.json(
    { error: message },
    { status, headers: { "Cache-Control": "no-store, private" } },
  );
}

function isNative(request: Request) {
  return (
    request.headers.get("x-sami-client") === "native" &&
    !request.headers.get("origin")
  );
}

function safeText(value: unknown, maxLength: number) {
  return typeof value === "string"
    ? value.trim().slice(0, maxLength)
    : "";
}

function validId(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

async function getCustomerAuth(request: Request) {
  if (!isNative(request)) {
    return {
      user: null,
      response: error(
        "This endpoint is available through the SaMi Customer app.",
        403,
      ),
    };
  }

  const user = await getCurrentUser(request).catch(() => null);
  if (!user || user.role !== "customer") {
    return {
      user: null,
      response: error("Sign in with your Customer account to continue.", 401),
    };
  }

  return { user, response: null };
}

async function getActiveRunnerJob(errandId: string, customerId: string) {
  const ownership = await customerQuery<{ id: string; status: string }>(
    `SELECT id, status
     FROM public.errands
     WHERE id::text = $1
       AND customer_id = $2::uuid
       AND status IN ('assigned', 'accepted', 'in_progress', 'completion_submitted')
     LIMIT 1`,
    [errandId, customerId],
  );

  // Communication is available only while both records represent an active
  // accepted errand. A completed Customer errand immediately revokes access,
  // even if the Runner projection is still catching up.
  if (!ownership.rows[0]) return null;

  const result = await runnerQuery<RunnerJobRow>(
    `SELECT
       id,
       accepted_runner_id AS runner_id,
       status
     FROM public.runner_jobs
     WHERE customer_errand_ref = $1
       AND status IN ('accepted', 'in_progress', 'completion_submitted')
       AND accepted_runner_id IS NOT NULL
     LIMIT 1`,
    [errandId],
  );

  return result.rows[0] ?? null;
}

export async function GET(
  request: Request,
  context: RouteContext,
) {
  try {
    const auth = await getCustomerAuth(request);
    if (auth.response) return auth.response;

    const { id } = await context.params;
    if (!validId(id)) return error("A valid errand is required.", 400);

    const job = await getActiveRunnerJob(id, auth.user!.id);
if (!job) {
  return error(
    "We couldn't open this conversation right now.",
    409,
  );
}
 
    if (new URL(request.url).searchParams.get("view") === "unread") {
  const unreadResult = await runnerQuery<{
    unread_count: number | string;
  }>(
    `SELECT COUNT(*)::int AS unread_count
     FROM public.runner_job_messages
     WHERE job_id = $1::uuid
       AND sender_type = 'runner'
       AND customer_read_at IS NULL`,
    [job.id],
  );

  return NextResponse.json(
    {
      unreadCount: Number(
        unreadResult.rows[0]?.unread_count ?? 0,
      ),
    },
    { headers: { "Cache-Control": "no-store, private" } },
  );
}

    if (new URL(request.url).searchParams.get("view") === "messages") {
      const [messageResult, unreadResult] = await Promise.all([
        runnerQuery<MessageRow>(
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
          [job.id],
        ),
        runnerQuery<{ unread_count: number | string }>(
          `SELECT COUNT(*)::int AS unread_count
           FROM public.runner_job_messages
           WHERE job_id = $1::uuid
             AND sender_type = 'runner'
             AND customer_read_at IS NULL`,
          [job.id],
        ),
      ]);

      return NextResponse.json(
        {
messages: [...messageResult.rows].reverse().map((row) => ({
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
})),
          unreadCount: Number(
            unreadResult.rows[0]?.unread_count ?? 0,
          ),
        },
        { headers: { "Cache-Control": "no-store, private" } },
      );
    }

    const [
  runnerResult,
  customerResult,
  messageResult,
  unreadResult,
] = await Promise.all([
      runnerQuery<RunnerProfileRow>(
        `SELECT
          a.id,
          a.full_name,
          a.phone_e164,
          p.avatar_storage_key
         FROM public.runner_accounts AS a
         LEFT JOIN public.runner_profiles AS p
           ON p.runner_id = a.id
         WHERE a.id = $1::uuid
         LIMIT 1`,
        [job.runner_id],
      ),
      customerQuery<{ full_name: string; avatar_key: string | null }>(
        `SELECT full_name, avatar_key
         FROM public.users
         WHERE id = $1::uuid
           AND role = 'customer'
         LIMIT 1`,
        [auth.user!.id],
      ),
      runnerQuery<MessageRow>(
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
        [job.id],
      ),
      runnerQuery<{ unread_count: number | string }>(
  `SELECT COUNT(*)::int AS unread_count
   FROM public.runner_job_messages
   WHERE job_id = $1::uuid
     AND sender_type = 'runner'
     AND customer_read_at IS NULL`,
  [job.id],
),
    ]);

    const runner = runnerResult.rows[0];
    const customer = customerResult.rows[0];

    const [runnerAvatarUrl, customerAvatarUrl] = await Promise.all([
      runner?.avatar_storage_key
        ? createR2ReadUrl(runner.avatar_storage_key).catch(() => null)
        : Promise.resolve(null),
      customer?.avatar_key
        ? createR2ReadUrl(customer.avatar_key).catch(() => null)
        : Promise.resolve(null),
    ]);

    return NextResponse.json(
      {
        conversation: {
          customer: {
            id: auth.user!.id,
            name: customer?.full_name || "You",
            avatarUrl: customerAvatarUrl,
          },
runner: {
  id: runner?.id ?? job.runner_id,
  name: runner?.full_name || "SaMi Runner",
  phone: runner?.phone_e164 ?? null,
  avatarUrl: runnerAvatarUrl,
},
        },
messages: [...messageResult.rows].reverse().map((row) => ({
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
})),
        unreadCount: Number(
          unreadResult.rows[0]?.unread_count ?? 0,
        ),
      },
      { headers: { "Cache-Control": "no-store, private" } },
    );
  } catch (cause) {
    console.error(
      "[SaMi Customer messages] Read failed.",
      cause instanceof Error ? cause.message : "unknown error",
    );
    return error(
      "The Runner conversation could not be loaded right now.",
      503,
    );
  }
}

export async function POST(
  request: Request,
  context: RouteContext,
) {
  try {
    const auth = await getCustomerAuth(request);
    if (auth.response) return auth.response;

    const { id } = await context.params;
    if (!validId(id)) return error("A valid errand is required.", 400);

    const job = await getActiveRunnerJob(id, auth.user!.id);
if (!job) {
  return error(
    "We couldn't open this conversation right now.",
    409,
  );
}

    const payload: unknown = await request.json().catch(() => null);

    if (!isRecord(payload)) {
      return error("Enter a message before sending.", 400);
    }

    // Mark incoming Runner messages as read.
    if (payload.action === "mark_read") {
      const marked = await runnerQuery<{ id: string }>(
        `UPDATE public.runner_job_messages
         SET customer_read_at = NOW()
         WHERE job_id = $1::uuid
           AND sender_type = 'runner'
           AND customer_read_at IS NULL
         RETURNING id`,
        [job.id],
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

    // Normal Customer message sending continues below.
    const message = safeText(payload.message, 4000);
    if (!message) return error("Enter a message before sending.", 4000);

    const clientMessageId = safeText(payload.clientMessageId, 100);
    if (!/^[A-Za-z0-9_-]{10,100}$/.test(clientMessageId)) {
      return error("A valid message request identifier is required.", 400);
    }

    const customer = await customerQuery<{ full_name: string }>(
      `SELECT full_name
       FROM public.users
       WHERE id = $1::uuid
         AND role = 'customer'
       LIMIT 1`,
      [auth.user!.id],
    );

    const inserted = await runnerQuery<MessageRow>(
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
       VALUES ($1::uuid, $2, $3::uuid, 'customer', $4, $5, $6, $7)
       ON CONFLICT (
         job_id,
         sender_type,
         sender_ref,
         client_message_id
       )
       WHERE client_message_id IS NOT NULL
       DO NOTHING
       RETURNING
         id,
         sender_type,
         sender_ref,
         sender_name,
         message,
         created_at,
         customer_read_at,
         runner_read_at`,
      [
        job.id,
        id,
        job.runner_id,
        auth.user!.id,
        customer.rows[0]?.full_name?.trim() || "Customer",
        message,
        clientMessageId,
      ],
    );

    let row = inserted.rows[0];
    if (!row) {
      // A previous request may have saved the message but failed before the
      // Customer inbox write completed. Return that same message and retry
      // the idempotent inbox insert below instead of creating a duplicate.
      const existing = await runnerQuery<MessageRow>(
        `SELECT
           id, sender_type, sender_ref, sender_name, message, created_at,
           customer_read_at, runner_read_at
         FROM public.runner_job_messages
         WHERE job_id = $1::uuid
           AND sender_type = 'customer'
           AND sender_ref = $2
           AND client_message_id = $3
         LIMIT 1`,
        [job.id, auth.user!.id, clientMessageId],
      );
      row = existing.rows[0];
    }

    if (!row) {
      throw new Error("The message could not be confirmed after an idempotent retry.");
    }

    // Runner inbox entries are stored in the Customer database and scoped
    // to the receiving Runner, never the Customer who sent the message.
    await customerQuery(
      `INSERT INTO public.runner_notifications (
         runner_id,
         kind,
         title,
         body,
         errand_id,
         runner_job_id,
         source_message_id
       )
       VALUES (
         $1::uuid,
         'message',
         'New message',
         $2,
         $3::uuid,
         $4::uuid,
         $5::uuid
       )
       ON CONFLICT (source_message_id) DO NOTHING`,
      [
        job.runner_id,
        `${row.sender_name?.trim() || "Customer"}: ${row.message}`.slice(0, 1000),
        id,
        job.id,
        row.id,
      ],
    );

    after(async () => {
  await sendExpoPushToAccount({
    accountType: "runner",
    accountId: job.runner_id,
    title: row.sender_name?.trim() || "Customer",
    body: row.message,
    data: {
      type: "errand_message",
      errandId: id,
      jobId: job.id,
    },
  });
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
  readAt: row.runner_read_at,
},
      },
      { headers: { "Cache-Control": "no-store, private" } },
    );
  } catch (cause) {
    console.error(
      "[SaMi Customer messages] Send failed.",
      cause instanceof Error ? cause.message : "unknown error",
    );
    return error("Your message could not be sent. Please try again.", 503);
  }
}
