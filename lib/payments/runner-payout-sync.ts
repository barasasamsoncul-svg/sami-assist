import "server-only";

import type { PoolClient } from "pg";

export async function enqueueRunnerPayoutSync(
  client: PoolClient,
  input: { errandId: string; payoutAmount: number; currency: string },
) {
  const payoutAmount = Number(input.payoutAmount);
  if (!Number.isFinite(payoutAmount) || payoutAmount < 0) {
    throw new Error("The revised Runner net payout is invalid.");
  }
  await client.query(
    `INSERT INTO public.runner_job_payout_sync_outbox
      (errand_id, payout_amount, currency, status, revision)
     VALUES ($1::uuid,$2,$3,'queued',1)
     ON CONFLICT (errand_id) DO UPDATE
     SET payout_amount=EXCLUDED.payout_amount,
         currency=EXCLUDED.currency,
         status='queued',
         revision=public.runner_job_payout_sync_outbox.revision+1,
         attempt_count=0,
         available_at=now(),
         locked_until=NULL,
         last_error=NULL,
         updated_at=now()
     WHERE public.runner_job_payout_sync_outbox.payout_amount IS DISTINCT FROM EXCLUDED.payout_amount
        OR public.runner_job_payout_sync_outbox.currency IS DISTINCT FROM EXCLUDED.currency
        OR public.runner_job_payout_sync_outbox.status <> 'queued'`,
    [input.errandId, payoutAmount, input.currency.trim().slice(0, 3) || "KES"],
  );
}
