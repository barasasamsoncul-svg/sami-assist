import "server-only";

import type { PoolClient } from "pg";
import { allocateRefundAcrossReceipts } from "@/lib/payments/mpesa/settlement-math.mjs";

export async function queueMpesRefund(
  client: PoolClient,
  input: {
    errandId: string;
    customerId: string;
    amount: number;
    idempotencyPrefix: string;
    reason: string;
  },
) {
  const requestedAmount = Math.max(0, Math.floor(Number(input.amount) + 0.000001));
  if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) {
    return { queuedCount: 0, allocatedAmount: 0, unallocatedAmount: 0 };
  }

  const sources = await client.query<{
    paymentAttemptId: string;
    receipt: string;
    amount: string | number;
    reservedAmount: string | number;
  }>(
    `SELECT p.id::text AS "paymentAttemptId",
            p.provider_receipt AS receipt,
            p.amount::numeric(12,2)::text AS amount,
            COALESCE((
              SELECT SUM(r.amount)
              FROM public.mpesa_reversal_outbox r
              WHERE r.payment_attempt_id = p.id
         AND r.status <> 'failed'
            ),0)::numeric(12,2)::text AS "reservedAmount"
     FROM public.payment_attempts p
      WHERE p.errand_id = $1::uuid
       AND p.provider = 'mpesa'
       AND p.status = 'succeeded'
       AND NULLIF(BTRIM(p.provider_receipt), '') IS NOT NULL
     ORDER BY p.created_at DESC, p.id DESC
     FOR UPDATE OF p`,
    [input.errandId],
  );

  const allocation = allocateRefundAcrossReceipts(sources.rows, requestedAmount);
  let queuedCount = 0;
  for (const item of allocation.allocations) {
    const result = await client.query(
      `INSERT INTO public.mpesa_reversal_outbox
        (errand_id, payment_attempt_id, customer_id, original_receipt, amount, idempotency_key)
       VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6)
       ON CONFLICT (idempotency_key) DO UPDATE
       SET status = 'queued',
           attempt_count = 0,
           available_at = now(),
           originator_conversation_id = NULL,
           conversation_id = NULL,
           request_payload = '{}'::jsonb,
           response_payload = '{}'::jsonb,
           result_payload = '{}'::jsonb,
           submitted_at = NULL,
           completed_at = NULL,
           last_error = NULL,
           updated_at = now()
       WHERE public.mpesa_reversal_outbox.status = 'failed'
       RETURNING id`,
      [
        input.errandId,
        item.paymentAttemptId,
        input.customerId,
        item.receipt,
        item.amount,
        `${input.idempotencyPrefix}:${item.paymentAttemptId}`,
      ],
    );
    queuedCount += Number(result.rowCount ?? 0);
  }

  return {
    queuedCount,
    allocatedAmount: allocation.allocatedAmount,
    unallocatedAmount: allocation.unallocatedAmount,
  };
}

export async function queueAllRemainingMpesRefunds(
  client: PoolClient,
  input: {
    errandId: string;
    customerId: string;
    idempotencyPrefix: string;
    reason: string;
  },
) {
  const available = await client.query<{ amount: string | number }>(
    `SELECT COALESCE(SUM(GREATEST(p.amount - COALESCE(reserved.total,0),0)),0)::numeric(12,2)::text AS amount
     FROM public.payment_attempts p
     LEFT JOIN LATERAL (
       SELECT SUM(r.amount) AS total
       FROM public.mpesa_reversal_outbox r
       WHERE r.payment_attempt_id = p.id
         AND r.status <> 'failed'
     ) reserved ON true
     WHERE p.errand_id = $1::uuid
       AND p.provider = 'mpesa'
       AND p.status = 'succeeded'
       AND NULLIF(BTRIM(p.provider_receipt), '') IS NOT NULL`,
    [input.errandId],
  );
  const amount = Number(available.rows[0]?.amount ?? 0);
  return queueMpesRefund(client, {
    ...input,
    amount,
  });
}
