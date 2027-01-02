import "server-only";

export type PaymentEnvironment = "sandbox" | "production";
export type PaymentProviderName = "mpesa" | "pesapal";

export type NormalizedPaymentStatus =
  | "pending"
  | "succeeded"
  | "failed"
  | "reversed"
  | "unknown";

export type ProviderPaymentStatus = {
  provider: PaymentProviderName;
  environment: PaymentEnvironment;
  trackingId: string;
  merchantReference: string;
  status: NormalizedPaymentStatus;
  providerStatusCode: number | null;
  statusDescription: string;
  amount: number | null;
  currency: string | null;
  confirmationCode: string | null;
  paymentMethod: string | null;
  paymentAccount: string | null;
};
