import { after, NextResponse } from "next/server";

import { query as runnerQuery } from "@/apps/runner/server/db";
import { notifyVoiceCallClearedToParticipants } from "@/lib/notifications/voice-call-push";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

type ExpiredVoiceCall = {
  id: string;
  job_id: string;
  customer_errand_ref: string;
  customer_id: string;
  runner_id: string;
  caller_type: "customer" | "runner";
  caller_ref: string;
  status: "missed" | "failed";
};

function isAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;

  return (
    request.headers.get("authorization") === `Bearer ${secret}`
  );
}

async function handleRequest(request: Request) {
  if (!process.env.CRON_SECRET?.trim()) {
    return NextResponse.json(
      { ok: false, error: "CRON_SECRET is not configured." },
      { status: 503 },
    );
  }

  if (!isAuthorized(request)) {
    return NextResponse.json(
      { ok: false, error: "Unauthorized." },
      { status: 401 },
    );
  }

  try {
    const expired = await runnerQuery<ExpiredVoiceCall>(
      `UPDATE public.runner_job_voice_calls
       SET
         status = CASE
           WHEN status = 'ringing' THEN 'missed'
           ELSE 'failed'
         END,
         ended_at = COALESCE(ended_at, now()),
         updated_at = now()
       WHERE
         (status = 'ringing' AND created_at <= now() - interval '45 seconds')
         OR
         (status = 'active' AND updated_at <= now() - interval '3 minutes')
       RETURNING
         id,
         job_id,
         customer_errand_ref,
         customer_id,
         runner_id,
         caller_type,
         caller_ref,
         status`,
    );

    if (expired.rows.length > 0) {
      after(async () => {
        await Promise.allSettled(
          expired.rows.map((call) =>
            notifyVoiceCallClearedToParticipants({
              customerId: call.customer_id,
              runnerId: call.runner_id,
              callId: call.id,
              errandId: call.customer_errand_ref,
              jobId: call.job_id,
              callerType: call.caller_type,
              callerRef: call.caller_ref,
              status: call.status,
            }),
          ),
        );
      });
    }

    const missed = expired.rows.filter(
      (call) => call.status === "missed",
    ).length;
    const failed = expired.rows.length - missed;

    return NextResponse.json(
      {
        ok: true,
        expired: expired.rows.length,
        missed,
        failed,
      },
      {
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (cause) {
    console.error(
      "[SaMi Voice Call Expiry] Scheduled cleanup failed.",
      cause instanceof Error ? cause.message : "Unknown error",
    );

    return NextResponse.json(
      {
        ok: false,
        error: "Call status cleanup could not be completed.",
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
