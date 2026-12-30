export async function getErrandRefundSummary() {
  return {
    status: "none",
    reviewRequired: false,
    confirmedAmount: 0,
    outstandingAmount: 0,
  };
}

export function describeRefundSummary() {
  return "No refund is due.";
}
