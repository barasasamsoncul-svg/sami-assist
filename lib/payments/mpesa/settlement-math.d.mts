export type RefundReceipt = {
  paymentAttemptId: string;
  receipt: string;
  amount: number | string;
  reservedAmount?: number | string;
};

export type RefundAllocation = {
  paymentAttemptId: string;
  receipt: string;
  amount: number;
};

export function allocateRefundAcrossReceipts(
  receipts: RefundReceipt[],
  requestedAmount: number | string,
): {
  allocations: RefundAllocation[];
  allocatedAmount: number;
  unallocatedAmount: number;
};

export function summarizeReversalRows(rows: Array<{
  status: string;
  amount: number | string;
}>): {
  status: "not_required" | "pending" | "partial" | "failed" | "confirmed";
  totalAmount: number;
  confirmedAmount: number;
  outstandingAmount: number;
  failedAmount: number;
  reviewRequired: boolean;
};

export function classifyStkQueryResponse(payload: Record<string, unknown>): {
  state: "pending" | "success_requires_receipt" | "failed";
  resultCode: number | null;
  description: string;
};
