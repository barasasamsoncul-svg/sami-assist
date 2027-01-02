export function isPesapalPendingPaymentResponse(payload: unknown): boolean;
export function normalizePesapalStatus(
  statusCode: 0 | 1 | 2 | 3,
  errorMessage?: string | null,
): "pending" | "succeeded" | "failed" | "reversed" | "unknown";

export function isPesapalTransactionStatusResponse(payload: unknown): boolean;
