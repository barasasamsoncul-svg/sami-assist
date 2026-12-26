import { NextResponse } from "next/server";

import { authenticateRunner } from "@/apps/runner/server/auth";
import { query } from "@/apps/runner/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await authenticateRunner(request);
  if (auth.response) return auth.response;
  try {
    const [totals, transactions] = await Promise.all([
      query(
        `SELECT COALESCE(SUM(amount),0)::numeric(12,2)::text AS balance,
                COALESCE(SUM(amount),0)::numeric(12,2)::text AS total_earned,
                COUNT(*)::integer AS transaction_count
         FROM public.runner_wallet_transactions
         WHERE runner_id=$1::uuid`,
        [auth.runner.id],
      ),
      query(
        `SELECT t.id::text AS id, t.amount::numeric(12,2)::text AS amount,
                t.currency, t.description, t.created_at::text AS created_at,
                j.public_code, j.title
         FROM public.runner_wallet_transactions t
         JOIN public.runner_jobs j ON j.id=t.job_id
         WHERE t.runner_id=$1::uuid
         ORDER BY t.created_at DESC
         LIMIT 50`,
        [auth.runner.id],
      ),
    ]);
    return NextResponse.json({
      wallet: {
        balance: totals.rows[0]?.balance ?? "0.00",
        totalEarned: totals.rows[0]?.total_earned ?? "0.00",
        transactionCount: totals.rows[0]?.transaction_count ?? 0,
        currency: "KES",
        transactions: transactions.rows,
      },
    }, { headers: { "Cache-Control": "no-store, private" } });
  } catch (cause) {
    console.error("[SaMi Runner wallet] Load failed.", cause instanceof Error ? cause.message : "unknown");
    return NextResponse.json({ error: "Your wallet could not be loaded." }, { status: 503 });
  }
}
