const roundKes = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

export function allocateRefundAcrossReceipts(receipts, requestedAmount) {
  let remaining = Math.max(0, roundKes(requestedAmount));
  const allocations = [];

  for (const receipt of receipts) {
    if (remaining <= 0.009) break;
    const original = Math.max(0, roundKes(receipt.amount));
    const reserved = Math.max(0, roundKes(receipt.reservedAmount ?? 0));
    const available = Math.max(0, roundKes(original - reserved));
    const amount = Math.floor(Math.min(available, remaining) + 0.000001);
    if (amount < 1) continue;

    allocations.push({
      paymentAttemptId: String(receipt.paymentAttemptId),
      receipt: String(receipt.receipt),
      amount,
    });
    remaining = Math.max(0, roundKes(remaining - amount));
  }

  return {
    allocations,
    allocatedAmount: roundKes(allocations.reduce((total, item) => total + item.amount, 0)),
    unallocatedAmount: roundKes(remaining),
  };
}

export function summarizeReversalRows(rows) {
  const totalCount = rows.length;
  if (!totalCount) {
    return {
      status: "not_required",
      totalAmount: 0,
      confirmedAmount: 0,
      outstandingAmount: 0,
      failedAmount: 0,
      reviewRequired: false,
    };
  }

  let totalAmount = 0;
  let confirmedAmount = 0;
  let outstandingAmount = 0;
  let failedAmount = 0;
  let confirmedCount = 0;
  let failedCount = 0;
  let pendingCount = 0;

  for (const row of rows) {
    const amount = Math.max(0, Number(row.amount) || 0);
    totalAmount += amount;
    if (row.status === "succeeded") {
      confirmedCount += 1;
      confirmedAmount += amount;
    } else if (row.status === "failed") {
      failedCount += 1;
      failedAmount += amount;
      outstandingAmount += amount;
    } else {
      pendingCount += 1;
      outstandingAmount += amount;
    }
  }

  totalAmount = roundKes(totalAmount);
  confirmedAmount = roundKes(confirmedAmount);
  outstandingAmount = roundKes(outstandingAmount);
  failedAmount = roundKes(failedAmount);

  let status = "pending";
  if (confirmedCount === totalCount && confirmedAmount + 0.009 >= totalAmount) {
    status = "confirmed";
  } else if (failedCount > 0 && (confirmedCount > 0 || pendingCount > 0)) {
    status = "partial";
  } else if (failedCount > 0) {
    status = "failed";
  } else if (confirmedCount > 0) {
    status = "partial";
  }

  return {
    status,
    totalAmount,
    confirmedAmount,
    outstandingAmount,
    failedAmount,
    reviewRequired: status !== "confirmed",
  };
}

export function classifyStkQueryResponse(payload) {
  const responseCode = String(payload?.ResponseCode ?? "");
  const rawResultCode = payload?.ResultCode;
  if (responseCode !== "0" || rawResultCode === undefined || rawResultCode === null || rawResultCode === "") {
    return { state: "pending", resultCode: null, description: String(payload?.ResponseDescription ?? payload?.ResponseDesc ?? "Safaricom has not returned a final STK result.") };
  }

  const resultCode = Number(rawResultCode);
  if (!Number.isInteger(resultCode)) {
    return { state: "pending", resultCode: null, description: String(payload?.ResultDesc ?? "Safaricom returned an unrecognised STK result.") };
  }

  if (resultCode === 0) {
    return { state: "success_requires_receipt", resultCode, description: String(payload?.ResultDesc ?? "Safaricom reports STK processing succeeded; waiting for the receipt callback or operations reconciliation.") };
  }

  // Daraja can return 4999 in HTTP 200 while the handset prompt is still
  // being processed. It is not a final cancellation/failure result.
  if (resultCode === 4999) {
    return { state: "pending", resultCode, description: String(payload?.ResultDesc ?? "Safaricom is still processing the STK request.") };
  }

  return { state: "failed", resultCode, description: String(payload?.ResultDesc ?? "Safaricom confirms the STK payment did not complete.") };
}
