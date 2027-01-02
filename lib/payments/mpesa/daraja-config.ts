import "server-only";

export type DarajaEnvironment = "sandbox" | "production";

export type DarajaTransactionType =
  | "CustomerPayBillOnline"
  | "CustomerBuyGoodsOnline";

export type DarajaConfig = {
  environment: DarajaEnvironment | null;
  apiBaseUrl: string | null;
  shortcode: string;
  consumerKey: string;
  consumerSecret: string;
  passkey: string;
  callbackToken: string;
  callbackUrl: string;
  transactionType: DarajaTransactionType;
  configured: boolean;
  missing: string[];
};

type DarajaConfigOptions = {
  requireCallbackToken?: boolean;
};

export function getDarajaConfig(
  options: DarajaConfigOptions = {},
): DarajaConfig {
  const requireCallbackToken = options.requireCallbackToken !== false;

  const environmentValue = process.env.MPESA_ENV?.trim().toLowerCase();

  const environment: DarajaEnvironment | null =
    environmentValue === "sandbox" || environmentValue === "production"
      ? environmentValue
      : null;

  const shortcode = process.env.MPESA_SHORTCODE?.trim() ?? "";
  const consumerKey = process.env.MPESA_CONSUMER_KEY?.trim() ?? "";
  const consumerSecret = process.env.MPESA_CONSUMER_SECRET?.trim() ?? "";
  const passkey = process.env.MPESA_PASSKEY?.trim() ?? "";
  const callbackToken = process.env.MPESA_CALLBACK_TOKEN?.trim() ?? "";
  const callbackUrl = process.env.MPESA_CALLBACK_URL?.trim() ?? "";

  const transactionTypeValue =
    process.env.MPESA_TRANSACTION_TYPE?.trim() ||
    "CustomerPayBillOnline";

  const missing: string[] = [];

  if (!environment) {
    missing.push("MPESA_ENV (sandbox or production)");
  }

  if (!shortcode) missing.push("MPESA_SHORTCODE");
  if (!consumerKey) missing.push("MPESA_CONSUMER_KEY");
  if (!consumerSecret) missing.push("MPESA_CONSUMER_SECRET");
  if (!passkey) missing.push("MPESA_PASSKEY");

  if (requireCallbackToken && !callbackToken) {
    missing.push("MPESA_CALLBACK_TOKEN");
  }

  const validTransactionType =
    transactionTypeValue === "CustomerPayBillOnline" ||
    transactionTypeValue === "CustomerBuyGoodsOnline";

  if (!validTransactionType) {
    missing.push(
      "MPESA_TRANSACTION_TYPE (CustomerPayBillOnline or CustomerBuyGoodsOnline)",
    );
  }

  const transactionType: DarajaTransactionType =
    transactionTypeValue === "CustomerBuyGoodsOnline"
      ? "CustomerBuyGoodsOnline"
      : "CustomerPayBillOnline";

  const apiBaseUrl =
    environment === "production"
      ? "https://api.safaricom.co.ke"
      : environment === "sandbox"
        ? "https://sandbox.safaricom.co.ke"
        : null;

  return {
    environment,
    apiBaseUrl,
    shortcode,
    consumerKey,
    consumerSecret,
    passkey,
    callbackToken,
    callbackUrl,
    transactionType,
    configured: missing.length === 0,
    missing,
  };
}