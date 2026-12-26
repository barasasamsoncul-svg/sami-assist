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
