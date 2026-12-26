import { NextResponse } from "next/server";

import { databasePool as customerDatabasePool } from "@/lib/db";
import { databasePool as runnerDatabasePool } from "@/apps/runner/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  return Boolean(secret && request.headers.get("authorization") === `Bearer ${secret}`);
}

type QueueRow = {
  id: string;
  errand_id: string;
  payout_amount: string;
  currency: string;
  revision: number;
  attempt_count: number;
};

export async function POST(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });

  const results: Array<{ errandId: string; status: string; error?: string }> = [];
  for (let index = 0; index < 10; index += 1) {
    const claimClient = await customerDatabasePool().connect();
    let item: QueueRow | null = null;
    try {
      await claimClient.query("BEGIN");
      const selected = await claimClient.query<QueueRow>(
        `SELECT id::text AS id, errand_id::text AS errand_id,
                payout_amount::numeric(12,2)::text AS payout_amount,
                currency, revision, attempt_count
         FROM public.runner_job_payout_sync_outbox
         WHERE available_at <= now()
           AND (status='queued' OR (status='processing' AND locked_until < now()))
         ORDER BY updated_at ASC, created_at ASC
         LIMIT 1
         FOR UPDATE SKIP LOCKED`,
      );
      item = selected.rows[0] ?? null;
      if (!item) {
        await claimClient.query("COMMIT");
        break;
      }
      await claimClient.query(
        `UPDATE public.runner_job_payout_sync_outbox
         SET status='processing', locked_until=now()+interval '5 minutes',
             attempt_count=attempt_count+1, updated_at=now()
         WHERE id=$1::uuid AND revision=$2`,
        [item.id, item.revision],
      );
      await claimClient.query("COMMIT");
    } catch (cause) {
      await claimClient.query("ROLLBACK").catch(() => undefined);
      results.push({ errandId: item?.errand_id ?? "unknown", status: "error", error: cause instanceof Error ? cause.message : "Could not claim payout sync." });
      break;
    } finally {
      claimClient.release();
    }

    if (!item) break;

    try {
      const client = await runnerDatabasePool().connect();
      try {
        await client.query("BEGIN");
        const jobResult = await client.query<{
          id: string;
          status: string;
          accepted_runner_id: string | null;
          runner_payout_amount: string | number | null;
        }>(
          `SELECT id::text AS id, status, accepted_runner_id::text AS accepted_runner_id,
                  runner_payout_amount
           FROM public.runner_jobs
           WHERE customer_errand_ref=$1
           FOR UPDATE`,
          [item.errand_id],
        );
        const job = jobResult.rows[0];
        if (!job) {
          throw new Error("Runner job has not been projected yet; payout synchronization remains queued.");
        }
        if (job.status === "completed" && !job.accepted_runner_id) {
          throw new Error("Completed Runner job has no accepted runner; payout requires operations review.");
        }
        if (job && job.status !== "cancelled") {
          const customerState = await customerDatabasePool().query(
            "SELECT service_payment_method, payment_status, cash_due_provider_earning_amount FROM public.errands WHERE id=$1::uuid LIMIT 1",
            [item.errand_id],
          );
          const errand = customerState.rows[0];
          if (!errand) throw new Error("Runner job is missing its Customer errand projection.");
          if (job.status === "completed" && errand.service_payment_method === "in_app" && errand.payment_status !== "paid") {
            throw new Error("Completed in-app Runner job is not backed by a verified Customer payment.");
          }
          const cashPaidEarning =
            errand.service_payment_method === "in_app" && errand.payment_status === "paid"
              ? Number(errand.cash_due_provider_earning_amount ?? 0)
              : 0;
          const walletPayout = Math.max(
            0,
            Math.round((Number(item.payout_amount) - cashPaidEarning) * 100) / 100,
          );
          await client.query(
            `UPDATE public.runner_jobs
             SET runner_payout_amount=$2, currency=$3, updated_at=now()
             WHERE id=$1::uuid`,
            [job.id, walletPayout, item.currency],
          );

          if (job.status === "completed" && job.accepted_runner_id) {
            if (errand.service_payment_method === "in_app" && errand.payment_status === "paid" && walletPayout > 0) {
              await client.query(
                `INSERT INTO public.runner_wallet_transactions
                  (runner_id,job_id,customer_errand_ref,transaction_type,amount,currency,description)
                 VALUES ($1::uuid,$2::uuid,$3,'service_earning',$4,$5,
                   'Completed in-app errand - reconciled final net payout after route change')
                 ON CONFLICT (job_id,transaction_type) DO UPDATE
                 SET amount=EXCLUDED.amount, currency=EXCLUDED.currency,
                     description=EXCLUDED.description`,
                [job.accepted_runner_id, job.id, item.errand_id, walletPayout, item.currency],
              );
            }
          }

          await client.query(
            `INSERT INTO public.runner_job_events
              (job_id,runner_id,event_type,from_status,to_status,note,metadata)
             VALUES ($1::uuid,NULL,'runner_payout_synchronized',$2,$2,
               'Final approved Runner net payout synchronized from the Customer errand.',
               $3::jsonb)`,
            [job.id, job.status, JSON.stringify({ payoutAmount: Number(item.payout_amount), currency: item.currency, revision: item.revision })],
          );
        }
        await client.query("COMMIT");
      } catch (cause) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw cause;
      } finally {
        client.release();
      }

      const marked = await customerDatabasePool().query(
        `UPDATE public.runner_job_payout_sync_outbox
         SET status='delivered', locked_until=NULL, synced_at=now(),
             last_error=NULL, updated_at=now()
         WHERE id=$1::uuid AND revision=$2 AND status='processing'`,
        [item.id, item.revision],
      );
      results.push({ errandId: item.errand_id, status: marked.rowCount ? "delivered" : "superseded" });
    } catch (cause) {
      const attempts = item.attempt_count + 1;
      await customerDatabasePool().query(
        `UPDATE public.runner_job_payout_sync_outbox
         SET status=$3, locked_until=NULL,
             available_at=now()+($2::integer*interval '1 second'),
             last_error=$4, updated_at=now()
         WHERE id=$1::uuid AND revision=$5 AND status='processing'`,
        [
          item.id,
          Math.min(3600, 30 * 2 ** Math.min(attempts, 6)),
          attempts >= 8 ? "failed" : "queued",
          cause instanceof Error ? cause.message.slice(0, 1000) : "Payout synchronization failed.",
          item.revision,
        ],
      );
      results.push({ errandId: item.errand_id, status: attempts >= 8 ? "failed" : "queued", error: cause instanceof Error ? cause.message : "Payout synchronization failed." });
    }
  }

  const failed = results.some((item) => item.status === "failed" || item.status === "error");
  return NextResponse.json(
    { ok: !failed, results },
    { status: failed ? 503 : 200, headers: { "Cache-Control": "no-store" } },
  );
}
