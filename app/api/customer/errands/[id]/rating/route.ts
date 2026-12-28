import { NextResponse } from "next/server";
import type { PoolClient } from "pg";

import { getCurrentUser } from "@/lib/auth";
import { databasePool as customerDatabasePool, query as customerQuery } from "@/lib/db";
import { databasePool as runnerDatabasePool, query as runnerQuery } from "@/apps/runner/server/db";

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function loadRatingContext(errandId: string, customerId: string) {
  const errandResult = await customerQuery<{
    id: string;
    status: string;
    service_fee_amount: number | string;
    service_payment_method: string;
    payment_status: string;
  }>(
    `SELECT id::text AS id, status, service_fee_amount,
            service_payment_method, payment_status
     FROM public.errands
     WHERE id = $1::uuid AND customer_id = $2::uuid
     LIMIT 1`,
    [errandId, customerId],
  );
  const errand = errandResult.rows[0];
  if (!errand) return null;

  const runnerResult = await runnerQuery<{
    id: string;
    runner_id: string;
    status: string;
    errand_stage: string;
  }>(
    `SELECT id::text AS id, accepted_runner_id::text AS runner_id,
            status, errand_stage
     FROM public.runner_jobs
     WHERE customer_errand_ref = $1
     LIMIT 1`,
    [errand.id],
  );
  const runnerJob = runnerResult.rows[0] ?? null;
  if (!runnerJob) return { errand, runnerJob: null, paymentConfirmed: false };

  let paymentConfirmed = false;
  const amount = Number(errand.service_fee_amount);
  if (Number.isFinite(amount) && amount >= 0) {
    if (amount <= 0) {
      paymentConfirmed = true;
    } else if (errand.service_payment_method === "in_app") {
      paymentConfirmed = errand.payment_status === "paid";
    } else if (errand.service_payment_method === "cash") {
      const cashResult = await customerQuery<{ amount: number | string }>(
        `SELECT COALESCE(SUM(amount), 0)::numeric AS amount
         FROM public.payment_records
         WHERE errand_id = $1::uuid
           AND record_type = 'service_payment'
           AND method = 'Cash'
           AND status IN ('recorded', 'reconciled')`,
        [errand.id],
      );
      paymentConfirmed = Number(cashResult.rows[0]?.amount ?? 0) + 0.01 >= amount;
    }
  }

  return { errand, runnerJob, paymentConfirmed };
}

export async function GET(request: Request, context: RouteContext) {
  const user = await getCurrentUser(request).catch(() => null);
  if (!user) return respond("Authentication is required.", 401);
  if (user.role !== "customer") return respond("Customer access is required.", 403);

  const { id } = await context.params;
  if (!validId(id)) return respond("A valid errand is required.", 400);

  try {
    const data = await loadRatingContext(id, user.id);
    if (!data) return respond("Errand not found.", 404);
    if (!data.runnerJob) return respond("The Runner completion record could not be found.", 409);

    const [reasonsResult, ratingResult] = await Promise.all([
      runnerQuery<{ id: string; label: string; sort_order: number }>(
        `SELECT id::text AS id, label, sort_order
         FROM public.runner_service_rating_reasons
         WHERE is_active = true
         ORDER BY sort_order ASC, created_at ASC`,
      ),
      runnerQuery<{
        score: number;
        reason: string | null;
        comment: string | null;
        customer_ref: string;
      }>(
        `SELECT score, reason, comment, customer_ref
         FROM public.runner_service_ratings
         WHERE job_id = $1::uuid
         LIMIT 1`,
        [data.runnerJob.id],
      ),
    ]);

    const existing = ratingResult.rows[0] ?? null;
    if (existing && existing.customer_ref !== user.id) {
      return respond("This rating belongs to another Customer account.", 403);
    }

    const canRate =
      data.runnerJob.status === "completed" &&
      data.runnerJob.errand_stage === "delivery_arrived" &&
      data.paymentConfirmed &&
      ["completion_submitted", "completed"].includes(data.errand.status);

    return NextResponse.json({
      canRate,
      alreadyRated: Boolean(existing),
      rating: existing ? {
        score: Number(existing.score),
        reason: existing.reason,
        comment: existing.comment,
      } : null,
      reasons: reasonsResult.rows,
      paymentConfirmed: data.paymentConfirmed,
      customerStatus: data.errand.status,
      runnerStatus: data.runnerJob.status,
    }, { headers: { "Cache-Control": "no-store, private" } });
  } catch (cause) {
    console.error(
      "[SaMi Customer runner rating] Load failed.",
      cause instanceof Error ? cause.message : "Unknown error",
    );
    return respond("Runner rating details could not be loaded.", 503);
  }
}

export async function POST(request: Request, context: RouteContext) {
  const user = await getCurrentUser(request).catch(() => null);
  if (!user) return respond("Authentication is required.", 401);
  if (user.role !== "customer") return respond("Customer access is required.", 403);

  const { id } = await context.params;
  if (!validId(id)) return respond("A valid errand is required.", 400);

  const body: unknown = await request.json().catch(() => null);
  if (!isRecord(body)) return respond("Rating details are required.", 400);

  const score = body.score;
  const reasonId = body.reasonId;
  const comment = typeof body.comment === "string" ? body.comment.trim() : "";
  if (typeof score !== "number" || !Number.isInteger(score) || score < 1 || score > 5) {
    return respond("Choose a rating from 1 to 5 stars.", 400);
  }
  if (comment.length > 1200) return respond("Your comment cannot exceed 1,200 characters.", 400);

  let normalizedReasonId: string | null = null;
  if (score < 3) {
    if (reasonId !== undefined && reasonId !== null && typeof reasonId !== "string") {
      return respond("Choose a valid rating reason.", 400);
    }
    if (typeof reasonId === "string" && reasonId.trim()) {
      if (!validId(reasonId.trim())) return respond("Choose a valid rating reason.", 400);
      normalizedReasonId = reasonId.trim();
    }
    if (!normalizedReasonId) {
      return respond("Choose a reason for ratings below 3 stars.", 400);
    }
  } else if (reasonId !== undefined && reasonId !== null && reasonId !== "") {
    return respond("Rating reasons are only used for ratings below 3 stars.", 400);
  }

  let runnerClient: PoolClient | null = null;
  let customerClient: PoolClient | null = null;
  let runnerTransactionOpen = false;
  let customerTransactionOpen = false;
  let runnerCommitted = false;

  const rollback = async (client: PoolClient | null) => {
    if (client) await client.query("ROLLBACK").catch(() => undefined);
  };

  try {
    // Match Runner status transitions: lock Runner job before Customer errand.
    runnerClient = await runnerDatabasePool().connect();
    await runnerClient.query("BEGIN");
    runnerTransactionOpen = true;

    const jobResult = await runnerClient.query<{
      id: string;
      runner_id: string;
      status: string;
      errand_stage: string;
    }>(
      `SELECT id::text AS id,
              accepted_runner_id::text AS runner_id,
              status, errand_stage
       FROM public.runner_jobs
       WHERE customer_errand_ref = $1
       FOR UPDATE`,
      [id],
    );
    const job = jobResult.rows[0];
    if (!job || !job.runner_id || job.status !== "completed" || job.errand_stage !== "delivery_arrived") {
      await rollback(runnerClient);
      runnerTransactionOpen = false;
      return respond("The Runner must finish the delivery before it can be rated.", 409);
    }

    customerClient = await customerDatabasePool().connect();
    await customerClient.query("BEGIN");
    customerTransactionOpen = true;

    const errandResult = await customerClient.query<{
      id: string;
      public_code: string;
      status: string;
      service_fee_amount: number | string;
      service_payment_method: string;
      payment_status: string;
    }>(
      `SELECT id::text AS id, public_code, status, service_fee_amount,
              service_payment_method, payment_status
       FROM public.errands
       WHERE id = $1::uuid AND customer_id = $2::uuid
       FOR UPDATE`,
      [id, user.id],
    );
    const errand = errandResult.rows[0];
    if (!errand) {
      await rollback(customerClient);
      customerTransactionOpen = false;
      await rollback(runnerClient);
      runnerTransactionOpen = false;
      return respond("Errand not found.", 404);
    }
    if (!["completion_submitted", "completed"].includes(errand.status)) {
      await rollback(customerClient);
      customerTransactionOpen = false;
      await rollback(runnerClient);
      runnerTransactionOpen = false;
      return respond("The Runner completion has not reached your account yet. Refresh and try again.", 409);
    }

    const amount = Number(errand.service_fee_amount);
    let paymentConfirmed = false;
    if (amount <= 0) {
      paymentConfirmed = true;
    } else if (errand.service_payment_method === "in_app") {
      paymentConfirmed = errand.payment_status === "paid";
    } else if (errand.service_payment_method === "cash") {
      const cashResult = await customerClient.query<{ amount: number | string }>(
        `SELECT COALESCE(SUM(amount), 0)::numeric AS amount
         FROM public.payment_records
         WHERE errand_id = $1::uuid
           AND record_type = 'service_payment'
           AND method = 'Cash'
           AND status IN ('recorded', 'reconciled')`,
        [errand.id],
      );
      paymentConfirmed = Number(cashResult.rows[0]?.amount ?? 0) + 0.01 >= amount;
    }
    if (!paymentConfirmed) {
      await rollback(customerClient);
      customerTransactionOpen = false;
      await rollback(runnerClient);
      runnerTransactionOpen = false;
      return respond("Payment must be confirmed before you rate the Runner.", 409);
    }

    const existingResult = await runnerClient.query<{
      customer_ref: string;
      score: number;
      reason: string | null;
      comment: string | null;
    }>(
      `SELECT customer_ref, score, reason, comment
       FROM public.runner_service_ratings
       WHERE job_id = $1::uuid
       FOR UPDATE`,
      [job.id],
    );
    const existing = existingResult.rows[0] ?? null;
    if (existing && existing.customer_ref !== user.id) {
      await rollback(customerClient);
      customerTransactionOpen = false;
      await rollback(runnerClient);
      runnerTransactionOpen = false;
      return respond("This errand has already been rated by another Customer account.", 409);
    }

    let selectedReason: string | null = existing?.reason ?? null;
    if (!existing && normalizedReasonId) {
      const reasonResult = await runnerClient.query<{ label: string }>(
        `SELECT label FROM public.runner_service_rating_reasons
         WHERE id = $1::uuid AND is_active = true
         LIMIT 1`,
        [normalizedReasonId],
      );
      selectedReason = reasonResult.rows[0]?.label ?? null;
      if (!selectedReason) {
        await rollback(customerClient);
        customerTransactionOpen = false;
        await rollback(runnerClient);
        runnerTransactionOpen = false;
        return respond("That rating reason is no longer available. Refresh and select another.", 409);
      }
    }

    if (!existing) {
      await runnerClient.query(
        `INSERT INTO public.runner_service_ratings
           (job_id, customer_errand_ref, runner_id, customer_ref, score, reason, comment)
         VALUES ($1::uuid, $2, $3::uuid, $4, $5, $6, $7)`,
        [job.id, errand.id, job.runner_id, user.id, score, selectedReason, comment || null],
      );

      if (score >= 4) {
        await runnerClient.query(
          `INSERT INTO public.runner_performance_point_events (
             runner_id,
             job_id,
             event_type,
             points,
             source_type,
             source_ref,
             period_start,
             description
           )
           SELECT
             $1::uuid,
             $2::uuid,
             rule.event_type,
             rule.points,
             'runner_service_rating',
             $2::text,
             date_trunc('quarter', now())::date,
             'Received a positive Customer rating for a completed errand.'
           FROM public.runner_performance_point_rules AS rule
           WHERE rule.event_type = 'positive_customer_rating'
             AND rule.is_active = true
             AND rule.points <> 0
           ON CONFLICT (runner_id, source_type, source_ref) DO NOTHING`,
          [job.runner_id, job.id],
        );
      }
    }

    // Award configured completion points only at Customer confirmation.
    // This route finalizes the Customer errand; Runner completion submission alone
    // is not sufficient because the Customer can still dispute the completion.
    await runnerClient.query(
      `INSERT INTO public.runner_performance_point_events (
         runner_id,
         job_id,
         event_type,
         points,
         source_type,
         source_ref,
         period_start,
         description
       )
       SELECT
         $1::uuid,
         $2::uuid,
         rule.event_type,
         rule.points,
         'runner_job_completed',
         $2::text,
         date_trunc('quarter', now())::date,
         'Customer confirmed completion of the SaMi errand.'
       FROM public.runner_performance_point_rules AS rule
       WHERE rule.event_type = 'errand_completed'
         AND rule.is_active = true
         AND rule.points <> 0
       ON CONFLICT (runner_id, source_type, source_ref) DO NOTHING`,
      [job.runner_id, job.id],
    );

    const aggregate = await runnerClient.query<{
      average: number | string;
      count: number | string;
    }>(
      `SELECT COALESCE(AVG(score), 0)::numeric(4,2) AS average,
              COUNT(*)::int AS count
       FROM public.runner_service_ratings
       WHERE runner_id = $1::uuid`,
      [job.runner_id],
    );
    const average = Number(aggregate.rows[0]?.average ?? 0);
    const count = Number(aggregate.rows[0]?.count ?? 0);

    await customerClient.query(
      `UPDATE public.customer_runner_assignment_projection
       SET runner_rating_average = $2,
           runner_rating_count = $3,
           updated_at = now()
       WHERE runner_ref = $1`,
      [job.runner_id, average, count],
    );

    if (errand.status !== "completed") {
      await customerClient.query(
        `UPDATE public.errands
         SET status = 'completed',
             version = version + 1,
             updated_at = now()
         WHERE id = $1::uuid AND customer_id = $2::uuid
           AND status = 'completion_submitted'`,
        [errand.id, user.id],
      );
      await customerClient.query(
        `INSERT INTO public.errand_events
           (errand_id, actor_id, event_type, from_status, to_status, note, metadata)
         VALUES ($1::uuid, $2::uuid, 'customer_rated_runner', 'completion_submitted', 'completed',
                 'Customer rated the Runner and confirmed completion.', $3::jsonb)`,
        [
          errand.id,
          user.id,
          JSON.stringify({
            runnerRef: job.runner_id,
            score: existing?.score ?? score,
            reason: selectedReason,
            comment: existing?.comment ?? (comment || null),
          }),
        ],
      );
    }

    // The Runner-side rating is canonical. If the Customer commit fails,
    // a retry finds the existing rating and finishes the Customer update.
    await runnerClient.query("COMMIT");
    runnerTransactionOpen = false;
    runnerCommitted = true;
    await customerClient.query("COMMIT");
    customerTransactionOpen = false;

    return NextResponse.json({
      ok: true,
      alreadyRated: Boolean(existing),
      rating: {
        score: Number(existing?.score ?? score),
        reason: selectedReason,
        comment: existing?.comment ?? (comment || null),
      },
      message: existing
        ? "Your Runner rating was already saved. Delivery completion is confirmed."
        : "Thank you. Your Runner rating has been saved and the delivery is complete.",
    }, { headers: { "Cache-Control": "no-store, private" } });
  } catch (cause) {
    if (customerTransactionOpen) await rollback(customerClient);
    if (runnerTransactionOpen) await rollback(runnerClient);
    console.error(
      "[SaMi Customer runner rating] Save failed.",
      cause instanceof Error ? cause.message : "Unknown error",
      { runnerCommitted },
    );
    return respond("Your rating could not be saved. Please try again.", 503);
  } finally {
    customerClient?.release();
    runnerClient?.release();
  }
}
