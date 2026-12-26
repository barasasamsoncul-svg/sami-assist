import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth";
import { query as customerQuery } from "@/lib/db";
import { query as runnerQuery } from "@/apps/runner/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ id: string }> | { id: string };
};

function respond(message: string, status: number) {
  return NextResponse.json(
    { error: message },
    { status, headers: { "Cache-Control": "no-store, private" } },
  );
}

function validId(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export async function GET(request: Request, context: RouteContext) {
  const user = await getCurrentUser(request).catch(() => null);
  if (!user) return respond("Authentication is required.", 401);
  if (user.role !== "customer") return respond("Customer access is required.", 403);

  const { id } = await context.params;
  if (!validId(id)) return respond("A valid errand is required.", 400);

  try {
    const errandResult = await customerQuery<{
      id: string;
      public_code: string;
      status: string;
      service_fee_amount: number | string;
      currency: string | null;
      service_payment_method: string;
      payment_status: string;
      cash_due_amount: number | string | null;
    }>(
      `SELECT id::text AS id, public_code, status, service_fee_amount,
              currency, service_payment_method, payment_status, cash_due_amount
       FROM public.errands
       WHERE id = $1::uuid AND customer_id = $2::uuid
       LIMIT 1`,
      [id, user.id],
    );
    const errand = errandResult.rows[0];
    if (!errand) return respond("Errand not found.", 404);

    const runnerResult = await runnerQuery<{
      id: string;
      status: string;
      errand_stage: string;
    }>(
      `SELECT id::text AS id, status, errand_stage
       FROM public.runner_jobs
       WHERE customer_errand_ref = $1
       LIMIT 1`,
      [errand.id],
    );
    const runnerJob = runnerResult.rows[0] ?? null;
    if (!runnerJob) return respond("The Runner completion record could not be found.", 409);

    const amount = Number(errand.service_fee_amount);
    if (!Number.isFinite(amount) || amount < 0) {
      return respond("The saved service fee is invalid.", 409);
    }

    const cashDueAmount = errand.service_payment_method === "in_app"
      ? Math.max(0, Number(errand.cash_due_amount ?? 0))
      : amount;
    let cashCollectedAmount = 0;
    if (cashDueAmount > 0) {
      const cashResult = await customerQuery<{ amount: number | string }>(
        `SELECT COALESCE(SUM(amount), 0)::numeric AS amount
         FROM public.payment_records
         WHERE errand_id = $1::uuid
           AND record_type = 'service_payment'
           AND method = 'Cash'
           AND status IN ('recorded', 'reconciled')`,
        [errand.id],
      );
      cashCollectedAmount = Number(cashResult.rows[0]?.amount ?? 0);
    }

    const cashOutstandingAmount = Math.max(0, Math.round((cashDueAmount - cashCollectedAmount) * 100) / 100);
    const paymentConfirmed =
      amount <= 0 ||
      (errand.service_payment_method === "in_app"
        ? errand.payment_status === "paid" && cashOutstandingAmount <= 0.01
        : errand.service_payment_method === "cash" &&
          cashOutstandingAmount <= 0.01);

    const customerCompletionReady = ["completion_submitted", "completed"].includes(errand.status);
    const runnerCompleted =
      runnerJob.status === "completed" &&
      runnerJob.errand_stage === "delivery_arrived";
    const ratingSubmitted = runnerCompleted && paymentConfirmed && customerCompletionReady;

    const existingRating = runnerCompleted
      ? await runnerQuery<{ customer_ref: string }>(
          `SELECT customer_ref
           FROM public.runner_service_ratings
           WHERE job_id = $1::uuid
           LIMIT 1`,
          [runnerJob.id],
        )
      : null;
    if (existingRating?.rows[0] && existingRating.rows[0].customer_ref !== user.id) {
      return respond("This completion rating belongs to another Customer account.", 403);
    }

    return NextResponse.json({
      payment: {
        errandId: errand.id,
        publicCode: errand.public_code,
        amount,
        currency: errand.currency?.trim() || "KES",
        paymentMethod: errand.service_payment_method,
        paymentStatus: errand.payment_status,
        cashDueAmount,
        cashCollectedAmount,
        cashOutstandingAmount,
        paymentConfirmed,
      },
      runner: {
        status: runnerJob.status,
        errandStage: runnerJob.errand_stage,
        completed: runnerCompleted,
      },
      customerStatus: errand.status,
      ratingSubmitted: Boolean(existingRating?.rows[0]),
      readyForRating: ratingSubmitted,
    }, { headers: { "Cache-Control": "no-store, private" } });
  } catch (cause) {
    console.error(
      "[SaMi Customer completion payment] Load failed.",
      cause instanceof Error ? cause.message : "Unknown error",
    );
    return respond("Completion payment details could not be loaded.", 503);
  }
}
