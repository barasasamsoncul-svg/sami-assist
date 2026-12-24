import { NextResponse } from "next/server";

import { databasePool as runnerDatabasePool } from "@/apps/runner/server/db";
import { enqueueMessageNotification } from "@/lib/notifications/message-notification-queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BATCH_SIZE = 20;

function isAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  return Boolean(secret && request.headers.get("authorization") === `Bearer ${secret}`);
}

export async function POST(request: Request) {
  if (!process.env.CRON_SECRET?.trim()) {
    return NextResponse.json({ ok: false, error: "CRON_SECRET is not configured." }, { status: 503 });
  }
  if (!isAuthorized(request)) {
    return NextResponse.json({ ok: false, error: "Unauthorized." }, { status: 401 });
  }

  const client = await runnerDatabasePool().connect();
  let items: string[] = [];
  try {
    await client.query("BEGIN");
    const result = await client.query<{ message_id: string }>(
      `WITH candidates AS (
         SELECT message_id
         FROM public.runner_job_message_notification_outbox
         WHERE delivered_at IS NULL
           AND available_at <= now()
           AND (
             status = 'pending'
             OR (
               status IN ('queued', 'processing')
               AND (locked_until IS NULL OR locked_until <= now())
             )
           )
         ORDER BY available_at ASC, created_at ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE public.runner_job_message_notification_outbox AS outbox
       SET status = 'queued',
           locked_until = now() + interval '2 minutes',
           updated_at = now()
       FROM candidates
       WHERE outbox.message_id = candidates.message_id
       RETURNING outbox.message_id::text AS message_id`,
      [BATCH_SIZE],
    );
    items = result.rows.map((row) => row.message_id);
    await client.query("COMMIT");
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("[SaMi Message Notifications] Recovery claim failed.", cause instanceof Error ? cause.message : "Unknown error");
    return NextResponse.json({ ok: false, error: "Message notification recovery could not run." }, { status: 503 });
  } finally {
    client.release();
  }

  let queued = 0;
  let failed = 0;
  for (const messageId of items) {
    try {
      await enqueueMessageNotification(messageId);
      queued += 1;
    } catch (cause) {
      failed += 1;
      await runnerDatabasePool().query(
        `UPDATE public.runner_job_message_notification_outbox
         SET status = 'pending',
             available_at = now() + interval '30 seconds',
             locked_until = NULL,
             last_error = $2,
             updated_at = now()
         WHERE message_id = $1::uuid
           AND delivered_at IS NULL`,
        [messageId, cause instanceof Error ? cause.message.slice(0, 1000) : "Queue publication failed."],
      ).catch(() => undefined);
    }
  }

  return NextResponse.json(
    { ok: true, claimed: items.length, queued, failed },
    { headers: { "Cache-Control": "no-store" } },
  );
}
