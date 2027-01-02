import { NextResponse } from "next/server";

import { query as customerQuery } from "@/lib/db";
import { reconcileStkPaymentAttempt } from "@/lib/payments/mpesa/reconcile-stk-attempt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  return Boolean(secret && request.headers.get("authorization") === `Bearer ${secret}`);
}

export async function POST(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });

  const candidates = await customerQuery<{ id: string }>(
    `SELECT id::text AS id
     FROM public.payment_attempts
     WHERE provider='mpesa'
  AND status IN ('initiating','pending','verification_pending')
  AND created_at <= now() - interval '90 seconds'
       AND (last_status_checked_at IS NULL OR last_status_checked_at <= now() - interval '60 seconds')
     ORDER BY COALESCE(last_status_checked_at, created_at) ASC, created_at ASC
     LIMIT 3`,
  );

  const results: Array<{ attemptId: string; status: string; manualReviewRequired: boolean; description: string }> = [];
  for (const attempt of candidates.rows) {
    try {
      const result = await reconcileStkPaymentAttempt(attempt.id);
      results.push({
        attemptId: attempt.id,
        status: result.attemptStatus,
        manualReviewRequired: result.manualReviewRequired,
        description: result.description,
      });
    } catch (cause) {
      results.push({
        attemptId: attempt.id,
        status: "pending",
        manualReviewRequired: false,
        description: cause instanceof Error ? cause.message : "STK reconciliation failed.",
      });
    }
  }

  return NextResponse.json(
    { ok: results.every((item) => !item.manualReviewRequired), results },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}
