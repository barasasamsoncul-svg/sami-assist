import type { PesapalTransactionStatus } from "./pesapal";

export type PesapalVerificationOutcome =
  | "verified_pending"
  | "verified_success"
  | "verified_failed"
  | "verified_reversed"
  | "needs_review";

export type ExpectedPesapalPayment = {
  orderTrackingId: string;
  merchantReference: string;
  amount: number;
  currency: string;
};

export type PesapalVerification = {
  outcome: PesapalVerificationOutcome;
  reason: string;
};

export function verifyPesapalTransaction(
  expected: ExpectedPesapalPayment,
  actual: PesapalTransactionStatus,
): PesapalVerification;

export function protectPesapalTerminalAttempt(
  currentStatus: string,
  outcome: PesapalVerificationOutcome,
): PesapalVerification;
