import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("route reductions synchronize final net payout and queue any M-PESA surplus", () => {
  const customerRoute = read("../app/api/customer/errands/[id]/route/route.ts");
  const runnerRoute = read("../app/api/runner/jobs/[id]/route-change/route.ts");
  const callback = read("../app/api/payments/mpesa/callback/route.ts");
  const completion = read("../app/api/runner/jobs/[id]/status/route.ts");
  const syncWorker = read("../app/api/internal/runner-payout-sync-recovery/route.ts");

  assert.ok(customerRoute.includes("queueMpesRefund"));
  assert.ok(customerRoute.includes("enqueueRunnerPayoutSync"));
  assert.ok(runnerRoute.includes("queueMpesRefund"));
  assert.ok(runnerRoute.includes("enqueueRunnerPayoutSync"));
  assert.ok(callback.includes("queueMpesRefund"));
  assert.ok(callback.includes("enqueueRunnerPayoutSync"));
  assert.ok(completion.includes("completionPayment.provider_earning_amount"));
  assert.ok(completion.includes("SET runner_payout_amount=$2, currency=$3"));
  assert.ok(syncWorker.includes("runner_wallet_transactions"));
  assert.ok(syncWorker.includes("revision"));
  assert.ok(syncWorker.includes("Runner job has not been projected yet"));
  assert.ok(syncWorker.includes("Completed in-app Runner job is not backed by a verified Customer payment"));
});

test("unresolved STK attempts are queried with Daraja and stay blocked until a final or manual result", () => {
  const checkout = read("../app/api/payments/mpesa/checkout/route.ts");
  const paymentStatus = read("../app/api/customer/errands/[id]/payment-status/route.ts");
  const reconciler = read("../lib/payments/mpesa/reconcile-stk-attempt.ts");
  const query = read("../lib/payments/mpesa/stk-query.ts");
  const worker = read("../app/api/internal/mpesa-stk-reconciliation/route.ts");
  const manual = read("../app/api/admin/payments/mpesa/reconcile/route.ts");

  assert.ok(checkout.includes('"verification_pending"'));
  assert.ok(checkout.includes("stkRequestStarted"));
  assert.ok(paymentStatus.includes("reconcileStkPaymentAttempt"));
  assert.ok(paymentStatus.includes("export async function POST"));
  assert.ok(query.includes("/mpesa/stkpushquery/v1/query"));
  assert.ok(reconciler.includes("success_requires_receipt"));
  assert.ok(reconciler.includes("manualReviewRequired: true"));
  assert.ok(worker.includes("reconcileStkPaymentAttempt"));
  assert.ok(manual.includes("verified_success"));
  assert.ok(manual.includes("verified_failed"));
});

test("partial refunds and unmatched reversal callbacks remain durable and require review", () => {
  const cancel = read("../app/api/customer/errands/[id]/cancel/route.ts");
  const callback = read("../app/api/payments/mpesa/reversal-callback/route.ts");
  const inbox = read("../lib/payments/mpesa/reversal-callback-inbox.ts");
  const worker = read("../app/api/internal/mpesa-reversal-recovery/route.ts");
  const summary = read("../lib/payments/mpesa/refund-summary.ts");
  const migration = read("../database/migrations/2026-12-27-sami-settlement-hardening.sql");

  assert.ok(cancel.includes('refundStatus'));
  assert.ok(cancel.includes('refundStatus === "partial"') || cancel.includes('refundUnallocatedAmount > 0.009'));
  assert.ok(callback.includes("persistUnmatchedReversalCallback"));
  assert.ok(inbox.includes("mpesa_reversal_callback_inbox"));
  assert.ok(worker.includes("processPendingReversalCallbacks"));
  assert.ok(summary.includes("summarizeReversalRows"));
  assert.ok(migration.includes("mpesa_reversal_callback_inbox"));
  assert.ok(migration.includes("payment_attempts_provider_receipt_unique"));
});


test("confirmed M-PESA reversals are counted once from the refund ledger", () => {
  const balanceSources = [
    "../app/api/customer/errands/[id]/route/route.ts",
    "../app/api/payments/mpesa/callback/route.ts",
    "../app/api/payments/mpesa/checkout/route.ts",
    "../app/api/admin/payments/mpesa/reconcile/route.ts",
    "../app/api/runner/jobs/[id]/route-change/route.ts",
    "../lib/payments/mpesa/reconcile-stk-attempt.ts",
  ];
  const duplicateOutboxDeduction =
    /-\s*COALESCE\(\(SELECT SUM\(amount\) FROM public\.mpesa_reversal_outbox[\s\S]*?status\s*(?:=|<>)\s*'[^']+'\),\s*0\)::numeric/;

  for (const path of balanceSources) {
    assert.doesNotMatch(read(path), duplicateOutboxDeduction, path);
  }

  const reversalInbox = read("../lib/payments/mpesa/reversal-callback-inbox.ts");
  assert.match(reversalInbox, /SET status='succeeded'/);
  assert.match(reversalInbox, /record_type, amount/);
  assert.match(reversalInbox, /'refund'/);
});

test("definitively failed reversals are released and safely requeued on idempotent retry", () => {
  const queue = read("../lib/payments/mpesa/refund-queue.ts");
  assert.equal((queue.match(/r\.status <> 'failed'/g) || []).length, 2);
  assert.match(queue, /ON CONFLICT \(idempotency_key\) DO UPDATE/);
  assert.match(queue, /WHERE public\.mpesa_reversal_outbox\.status = 'failed'/);
  assert.match(queue, /originator_conversation_id = NULL/);
  assert.match(queue, /conversation_id = NULL/);
});

test("Runner active jobs expose cash due and collect it before rating an in-app errand", () => {
  const jobs = read("../app/api/runner/jobs/route.ts");
  const api = read("../apps/runner/src/api.ts");
  const experience = read("../apps/runner/src/features/runner-dashboard/components/RunnerErrandExperience.tsx");
  assert.match(jobs, /e\.cash_due_amount/);
  assert.match(jobs, /cashDueAmount: nullableNumber\(customer\?\.cash_due_amount/);
  assert.match(api, /cashDueAmount\?: number \| null/);
  assert.match(experience, /paymentStatus === "paid" && Number\(currentJob\.cashDueAmount \?\? 0\) <= 0\.01/);
  assert.match(experience, /if \(paymentMethod === "in_app"\)/);
});

test("STK reconciliation maps the reconciler status into the worker response shape", () => {
  const worker = read("../app/api/internal/mpesa-stk-reconciliation/route.ts");
  assert.match(worker, /status: result\.attemptStatus/);
  assert.doesNotMatch(worker, /results\.push\(\{\s*attemptId: attempt\.id, \.\.\.result \}\)/);
});
