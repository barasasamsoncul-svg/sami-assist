import "server-only";

import type { PoolClient } from "pg";
import { summarizeReversalRows } from "@/lib/payments/mpesa/settlement-math.mjs";

export async function getErrandRefundSummary(client: PoolClient, errandId: string) {
  const result = await client.query<{ status: string; amount: string | number }>(
    `SELECT status, amount::numeric(12,2)::text AS amount
     FROM public.mpesa_reversal_outbox
     WHERE errand_id = $1::uuid
     ORDER BY created_at ASC, id ASC`,
    [errandId],
  );
  return summarizeReversalRows(result.rows);
}

export function describeRefundSummary(summary: Awaited<ReturnType<typeof getErrandRefundSummary>>) {
  const money = (amount: number) => `KES ${amount.toLocaleString("en-KE", { maximumFractionDigits: 2 })}`;
  switch (summary.status) {
    case "confirmed":
      return `Safaricom confirmed all reversals totalling ${money(summary.totalAmount)}.`;
    case "partial":
      return `Safaricom confirmed ${money(summary.confirmedAmount)} of ${money(summary.totalAmount)}. ${money(summary.outstandingAmount)} is still outstanding or requires review.`;
    case "failed":
      return `Safaricom did not complete the ${money(summary.totalAmount)} reversal. SaMi support must reconcile this refund.`;
    case "pending":
      return `Your M-PESA reversal of ${money(summary.totalAmount)} is being processed. It is not confirmed yet.`;
    default:
      return "No confirmed M-PESA payment needed reversal.";
  }
}
