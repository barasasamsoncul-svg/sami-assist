/** True only for Pesapal's documented HTTP-success/body-500 pending case. */
export function isPesapalPendingPaymentResponse(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  if (String(payload.status ?? "") !== "500" || Number(payload.status_code) !== 0) return false;
  const error = payload.error && typeof payload.error === "object" && !Array.isArray(payload.error)
    ? payload.error
    : null;
  return typeof error?.message === "string" && /pending\s+payment/i.test(error.message);
}

/**
 * Pesapal documents status_code 0 as an invalid/unresolved result. The API can
 * return it with body status "500" for both Pending Payment and an invalid
 * tracking ID. Preserve either response for classification: Pending Payment
 * remains pending; other status_code 0 errors go to manual review rather than
 * triggering an endless provider retry loop.
 */
export function isPesapalTransactionStatusResponse(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  if (String(payload.status ?? "") === "200") return true;
  return String(payload.status ?? "") === "500" && Number(payload.status_code) === 0;
}

/** Converts the Pesapal code without mistaking every code 0 for pending. */
export function normalizePesapalStatus(statusCode, errorMessage = null) {
  switch (statusCode) {
    case 1: return "succeeded";
    case 2: return "failed";
    case 3: return "reversed";
    default: return /pending\s+payment/i.test(errorMessage || "") ? "pending" : "unknown";
  }
}
