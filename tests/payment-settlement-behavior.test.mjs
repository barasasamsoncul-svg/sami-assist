import test from "node:test";
import assert from "node:assert/strict";

import {
  allocateRefundAcrossReceipts,
  summarizeReversalRows,
  classifyStkQueryResponse,
} from "../lib/payments/mpesa/settlement-math.mjs";

test("route-reduction refund allocation spans original receipts without reusing reserved amounts", () => {
  const result = allocateRefundAcrossReceipts([
    { paymentAttemptId: "attempt-new", receipt: "QWE123", amount: 300, reservedAmount: 100 },
    { paymentAttemptId: "attempt-old", receipt: "RTY456", amount: 150, reservedAmount: 0 },
  ], 250);

  assert.deepEqual(result.allocations, [
    { paymentAttemptId: "attempt-new", receipt: "QWE123", amount: 200 },
    { paymentAttemptId: "attempt-old", receipt: "RTY456", amount: 50 },
  ]);
  assert.equal(result.allocatedAmount, 250);
  assert.equal(result.unallocatedAmount, 0);
});

test("refund allocation reports any surplus that has no reversible receipt capacity", () => {
  const result = allocateRefundAcrossReceipts([
    { paymentAttemptId: "attempt-1", receipt: "QWE123", amount: 200, reservedAmount: 200 },
    { paymentAttemptId: "attempt-2", receipt: "RTY456", amount: 150, reservedAmount: 100 },
  ], 100);

  assert.deepEqual(result.allocations, [
    { paymentAttemptId: "attempt-2", receipt: "RTY456", amount: 50 },
  ]);
  assert.equal(result.allocatedAmount, 50);
  assert.equal(result.unallocatedAmount, 50);
});

test("multiple reversal rows are fully confirmed only when every required reversal succeeds", () => {
  const partial = summarizeReversalRows([
    { status: "succeeded", amount: 300 },
    { status: "submitted", amount: 100 },
  ]);
  assert.equal(partial.status, "partial");
  assert.equal(partial.confirmedAmount, 300);
  assert.equal(partial.outstandingAmount, 100);
  assert.equal(partial.reviewRequired, true);

  const failedAndPending = summarizeReversalRows([
    { status: "succeeded", amount: 200 },
    { status: "failed", amount: 50 },
    { status: "unknown", amount: 75 },
  ]);
  assert.equal(failedAndPending.status, "partial");
  assert.equal(failedAndPending.confirmedAmount, 200);
  assert.equal(failedAndPending.outstandingAmount, 125);
  assert.equal(failedAndPending.failedAmount, 50);
  assert.equal(failedAndPending.reviewRequired, true);

  const allConfirmed = summarizeReversalRows([
    { status: "succeeded", amount: 250 },
    { status: "succeeded", amount: 125 },
  ]);
  assert.equal(allConfirmed.status, "confirmed");
  assert.equal(allConfirmed.confirmedAmount, 375);
  assert.equal(allConfirmed.outstandingAmount, 0);
  assert.equal(allConfirmed.reviewRequired, false);
});

test("Safaricom STK query success is not treated as a paid receipt without callback metadata", () => {
  assert.deepEqual(
    classifyStkQueryResponse({ ResponseCode: "0", ResultCode: "0", ResultDesc: "The service request is processed successfully." }),
    {
      state: "success_requires_receipt",
      resultCode: 0,
      description: "The service request is processed successfully.",
    },
  );
});

test("Safaricom STK query definitive failures can unlock retry; unresolved replies cannot", () => {
  assert.equal(
    classifyStkQueryResponse({ ResponseCode: "0", ResultCode: "1032", ResultDesc: "Request cancelled by user." }).state,
    "failed",
  );
  assert.equal(
    classifyStkQueryResponse({ ResponseCode: "1", ResponseDescription: "Request failed." }).state,
    "pending",
  );
  assert.equal(
    classifyStkQueryResponse({ ResponseCode: "0", ResponseDescription: "Still processing." }).state,
    "pending",
  );
  assert.equal(
    classifyStkQueryResponse({ ResponseCode: "0", ResultCode: "4999", ResultDesc: "The transaction is still under processing." }).state,
    "pending",
  );
});
