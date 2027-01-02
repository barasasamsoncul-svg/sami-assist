/**
 * @typedef {"verified_pending"|"verified_success"|"verified_failed"|"verified_reversed"|"needs_review"} PesapalVerificationOutcome
 * @typedef {{orderTrackingId:string,merchantReference:string,amount:number,currency:string}} ExpectedPesapalPayment
 * @typedef {{outcome:PesapalVerificationOutcome,reason:string}} PesapalVerification
 */

function cents(value) {
  return Math.round((value + Number.EPSILON) * 100);
}

/**
 * Classifies a provider status response against the values saved by SaMi.
 * An IPN is only a hint to perform this query; no notification field can
 * independently settle or dispatch an errand.
 * @param {ExpectedPesapalPayment} expected
 * @param {{orderTrackingId:string,merchantReference:string,statusCode:number,statusDescription:string,amount:number|null,currency:string|null,confirmationCode:string|null,errorMessage:string|null}} actual
 * @returns {PesapalVerification}
 */
export function verifyPesapalTransaction(expected, actual) {
  const isDocumentedPending = actual.statusCode === 0 && /pending\s+payment/i.test(actual.errorMessage || "");

  // Pesapal's documented Pending Payment error payload can omit the merchant
  // reference, amount and currency entirely. It is still a non-payment result;
  // validate any correlation/amount fields that are present, but do not turn
  // this known pending response into a false manual-review incident.
  if (!expected.orderTrackingId || (actual.orderTrackingId && actual.orderTrackingId !== expected.orderTrackingId)) {
    return { outcome: "needs_review", reason: "The Pesapal order tracking ID did not match the saved payment attempt." };
  }
  if (!isDocumentedPending && (!expected.merchantReference || actual.merchantReference !== expected.merchantReference)) {
    return { outcome: "needs_review", reason: "The Pesapal merchant reference did not match the saved payment attempt." };
  }
  if (isDocumentedPending && actual.merchantReference && actual.merchantReference !== expected.merchantReference) {
    return { outcome: "needs_review", reason: "The Pesapal merchant reference did not match the saved payment attempt." };
  }

  // If Pesapal supplies amount or currency, it must agree with the original attempt.
  if (actual.amount !== null && cents(actual.amount) !== cents(expected.amount)) {
    return { outcome: "needs_review", reason: "The Pesapal transaction amount did not match the saved payment amount." };
  }
  if (actual.currency !== null && actual.currency.toUpperCase() !== expected.currency.toUpperCase()) {
    return { outcome: "needs_review", reason: "The Pesapal transaction currency did not match the saved payment currency." };
  }

  if (actual.statusCode === 0) {
    if (isDocumentedPending) {
      return { outcome: "verified_pending", reason: "Pesapal reports that the Customer has not completed payment yet." };
    }
    return { outcome: "needs_review", reason: "Pesapal returned status code 0 without the documented Pending Payment response." };
  }

  if (actual.statusCode === 1) {
    if (actual.amount === null || actual.currency === null) {
      return { outcome: "needs_review", reason: "Pesapal completed the transaction but did not return the amount and currency needed for reconciliation." };
    }
    if (!actual.confirmationCode) {
      return { outcome: "needs_review", reason: "Pesapal completed the transaction without a confirmation code." };
    }
    return { outcome: "verified_success", reason: "Pesapal confirmed the transaction as completed and its reference, amount and currency match." };
  }

  if (actual.statusCode === 2) {
    return { outcome: "verified_failed", reason: actual.statusDescription || "Pesapal confirmed that the transaction failed." };
  }

  if (actual.statusCode === 3) {
    return { outcome: "verified_reversed", reason: "Pesapal reports that the transaction was reversed; operations reconciliation is required." };
  }

  return { outcome: "needs_review", reason: "Pesapal returned an unsupported transaction status." };
}

/**
 * Prevent a later contradictory provider response from silently rewriting a
 * terminal local payment result. Manual/verification-pending attempts remain
 * under operations review until the settlement phase implements reconciliation.
 * @param {string} currentStatus
 * @param {PesapalVerificationOutcome} outcome
 * @returns {PesapalVerification}
 */
export function protectPesapalTerminalAttempt(currentStatus, outcome) {
  if (currentStatus === "failed" && outcome !== "verified_failed") {
    return {
      outcome: "needs_review",
      reason: "Pesapal returned a result inconsistent with an attempt SaMi had already marked failed.",
    };
  }
  if (currentStatus === "succeeded" && outcome !== "verified_success") {
    return {
      outcome: "needs_review",
      reason: "Pesapal returned a result inconsistent with an attempt SaMi had already marked successful; finance reconciliation is required.",
    };
  }
  return {
    outcome,
    reason: "The provider result is consistent with the attempt's current state.",
  };
}
