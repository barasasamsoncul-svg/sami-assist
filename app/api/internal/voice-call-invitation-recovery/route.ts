import { NextResponse } from "next/server";

import { databasePool as runnerDatabasePool } from "@/apps/runner/server/db";
import { enqueueVoiceCallInvitation } from "@/lib/notifications/voice-call-invitation-queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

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

  try {
    const pending = await runnerDatabasePool().query<{
      call_id: string;
      caller_name: string;
    }>(
      `SELECT DISTINCT ON (delivery.call_id)
         delivery.call_id::text AS call_id,
         delivery.caller_name
       FROM public.runner_job_voice_call_deliveries AS delivery
       JOIN public.runner_job_voice_calls AS call
         ON call.id = delivery.call_id
       JOIN public.runner_jobs AS job
         ON job.id = call.job_id
       WHERE delivery.delivered_at IS NULL
         AND delivery.available_at <= now()
         AND (
           delivery.status IN ('pending', 'failed')
           OR (
             delivery.status = 'processing'
             AND (delivery.locked_until IS NULL OR delivery.locked_until <= now())
           )
         )
         AND call.status = 'ringing'
         AND job.status IN ('accepted', 'in_progress')
       ORDER BY delivery.call_id, delivery.updated_at ASC
       LIMIT 40`,
    );

    let queued = 0;
    let failed = 0;
    for (const item of pending.rows) {
      try {
        await enqueueVoiceCallInvitation(item.call_id, item.caller_name);
        queued += 1;
      } catch (cause) {
        failed += 1;
        console.error(
          "[SaMi Voice Call] Invitation recovery publication failed.",
          cause instanceof Error ? cause.message : "Unknown error",
        );
      }
    }

    return NextResponse.json(
      { ok: true, inspected: pending.rows.length, queued, failed },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (cause) {
    console.error(
      "[SaMi Voice Call] Invitation recovery failed.",
      cause instanceof Error ? cause.message : "Unknown error",
    );
    return NextResponse.json({ ok: false, error: "Invitation recovery could not run." }, { status: 503 });
  }
}
