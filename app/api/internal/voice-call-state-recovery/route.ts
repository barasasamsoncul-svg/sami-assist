import { NextResponse } from "next/server";

import { databasePool as runnerDatabasePool } from "@/apps/runner/server/db";
import { enqueueVoiceCallState, type VoiceCallState } from "@/lib/notifications/voice-call-state-queue";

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
  let items: Array<{ id: string; call_id: string; status: VoiceCallState; attempt_count: number }> = [];
  try {
    await client.query("BEGIN");
    const result = await client.query<{ id: string; call_id: string; status: VoiceCallState; attempt_count: number }>(
      `WITH candidates AS (
         SELECT id
         FROM public.runner_job_voice_call_state_outbox
         WHERE delivered_at IS NULL
           AND available_at <= now()
           AND (
             delivery_status = 'pending'
             OR (
               delivery_status IN ('queued', 'processing')
               AND (locked_until IS NULL OR locked_until <= now())
             )
           )
         ORDER BY available_at ASC, created_at ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE public.runner_job_voice_call_state_outbox AS outbox
       SET delivery_status = 'queued',
           attempt_count = outbox.attempt_count + 1,
           locked_until = now() + interval '2 minutes',
           updated_at = now()
       FROM candidates
       WHERE outbox.id = candidates.id
       RETURNING outbox.id::text, outbox.call_id::text, outbox.status, outbox.attempt_count`,
      [BATCH_SIZE],
    );
    items = result.rows;
    await client.query("COMMIT");
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("[SaMi Call State] Recovery claim failed.", cause instanceof Error ? cause.message : "Unknown error");
    return NextResponse.json({ ok: false, error: "Call-state recovery could not run." }, { status: 503 });
  } finally {
    client.release();
  }

  let queued = 0;
  let failed = 0;
  for (const item of items) {
    try {
      // Recovery publishes the durable outbox row; no second insert is needed.
      await enqueueVoiceCallState(item.call_id, item.status, () => Promise.resolve(), item.attempt_count);
      queued += 1;
    } catch (cause) {
      failed += 1;
      await runnerDatabasePool().query(
        `UPDATE public.runner_job_voice_call_state_outbox
         SET delivery_status = 'pending',
             available_at = now() + interval '30 seconds',
             locked_until = NULL,
             last_error = $2,
             updated_at = now()
         WHERE id = $1::uuid
           AND delivered_at IS NULL`,
        [item.id, cause instanceof Error ? cause.message.slice(0, 1000) : "Queue publication failed."],
      ).catch(() => undefined);
    }
  }

  return NextResponse.json(
    { ok: true, claimed: items.length, queued, failed },
    { headers: { "Cache-Control": "no-store" } },
  );
}
