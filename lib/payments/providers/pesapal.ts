import "server-only";

import { createHash } from "node:crypto";

import type { PaymentEnvironment } from "@/lib/payments/providers/contracts";
import {
  isPesapalPendingPaymentResponse,
  isPesapalTransactionStatusResponse,
} from "@/lib/payments/providers/pesapal-status.mjs";
export {
  isPesapalPendingPaymentResponse,
  isPesapalTransactionStatusResponse,
  normalizePesapalStatus,
} from "@/lib/payments/providers/pesapal-status.mjs";

const API_BASE_URL: Record<PaymentEnvironment, string> = {
  sandbox: "https://cybqa.pesapal.com/pesapalv3",
  production: "https://pay.pesapal.com/v3",
};

const REQUEST_TIMEOUT_MS = 15_000;
const TOKEN_REFRESH_SKEW_MS = 30_000;

type JsonObject = Record<string, unknown>;
type CachedToken = {
  token: string;
  expiresAt: number;
};

const tokenCache = new Map<string, CachedToken>();

export type PesapalCredentials = {
  environment: PaymentEnvironment;
  consumerKey: string;
  consumerSecret: string;
  ipnId?: string | null;
};

export type PesapalBillingAddress = {
  email_address?: string;
  phone_number?: string;
  country_code: string;
  first_name?: string;
  last_name?: string;
  line_1?: string;
  city?: string;
  state?: string;
  postal_code?: string;
};

export type PesapalOrderInput = {
  merchantReference: string;
  currency: string;
  amount: number;
  description: string;
  callbackUrl: string;
  cancellationUrl?: string;
  notificationId?: string;
  billingAddress: PesapalBillingAddress;
};

export type PesapalOrderResult = {
  orderTrackingId: string;
  merchantReference: string;
  redirectUrl: string;
};

export type PesapalTransactionStatus = {
  orderTrackingId: string;
  merchantReference: string;
  statusCode: 0 | 1 | 2 | 3;
  statusDescription: string;
  amount: number | null;
  currency: string | null;
  confirmationCode: string | null;
  paymentMethod: string | null;
  paymentAccount: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  apiStatus: string | null;
  raw: JsonObject;
};

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredText(value: unknown, field: string, maxLength = 500): string {
  if (typeof value !== "string") {
    throw new Error(`Pesapal returned an invalid ${field}.`);
  }
  const clean = value.trim().slice(0, maxLength);
  if (!clean) throw new Error(`Pesapal returned an empty ${field}.`);
  return clean;
}

function pesapalError(payload: unknown, fallback: string): string {
  if (!isObject(payload)) return fallback;
  const error = isObject(payload.error) ? payload.error : null;
  const candidates = [
    error?.message,
    error?.code,
    payload.message,
    payload.description,
  ];
  const message = candidates.find((value) => typeof value === "string" && value.trim());
  return typeof message === "string" ? message.trim().slice(0, 300) : fallback;
}

function apiBase(credentials: PesapalCredentials): string {
  if (!credentials.consumerKey.trim() || !credentials.consumerSecret.trim()) {
    throw new Error("Pesapal credentials are not configured for this environment.");
  }
  return API_BASE_URL[credentials.environment];
}

async function requestJson<T extends JsonObject>(
  url: string,
  init: RequestInit,
  fallbackMessage: string,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (cause) {
    if (cause instanceof Error && cause.name === "TimeoutError") {
      throw new Error("Pesapal did not respond before the request timed out.");
    }
    throw new Error("SaMi could not reach Pesapal. Check the provider connection and try again.");
  }

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok || !isObject(payload)) {
    throw new Error(fallbackMessage);
  }

  // Pesapal can return HTTP 200 with a body status of "500" on API errors.
  if (payload.status !== undefined && String(payload.status) !== "200") {
    throw new Error(pesapalError(payload, fallbackMessage));
  }

  return payload as T;
}

function tokenCacheKey(credentials: PesapalCredentials): string {
  return createHash("sha256")
    .update(credentials.environment)
    .update("\0")
    .update(credentials.consumerKey)
    .update("\0")
    .update(credentials.consumerSecret)
    .digest("hex");
}

async function getAccessToken(
  credentials: PesapalCredentials,
  forceRefresh = false,
): Promise<string> {
  const key = tokenCacheKey(credentials);
  const cached = tokenCache.get(key);
  if (!forceRefresh && cached && cached.expiresAt > Date.now() + TOKEN_REFRESH_SKEW_MS) {
    return cached.token;
  }

  const base = apiBase(credentials);
  const payload = await requestJson<JsonObject>(
    `${base}/api/Auth/RequestToken`,
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        consumer_key: credentials.consumerKey,
        consumer_secret: credentials.consumerSecret,
      }),
    },
    "Pesapal authentication failed. Check the credentials for the selected environment.",
  );

  const token = requiredText(payload.token, "authentication token", 8192);
  const expiryDate = typeof payload.expiryDate === "string"
    ? Date.parse(payload.expiryDate)
    : Number.NaN;
  const expiresAt = Number.isFinite(expiryDate)
    ? expiryDate
    : Date.now() + 4 * 60 * 1000;

  if (expiresAt <= Date.now()) {
    throw new Error("Pesapal returned an expired authentication token.");
  }

  tokenCache.set(key, { token, expiresAt });
  return token;
}

async function authenticatedRequest<T extends JsonObject>(
  credentials: PesapalCredentials,
  path: string,
  init: RequestInit,
  fallbackMessage: string,
): Promise<T> {
  const token = await getAccessToken(credentials);
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  headers.set("Authorization", `Bearer ${token}`);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  return requestJson<T>(`${apiBase(credentials)}${path}`, {
    ...init,
    headers,
  }, fallbackMessage);
}

function validatePublicHttpsUrl(value: string, field: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${field} must be a valid absolute URL.`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`${field} must use HTTPS.`);
  }
  return parsed.toString();
}

export async function testPesapalCredentials(
  credentials: PesapalCredentials,
): Promise<{ ok: true; environment: PaymentEnvironment; expiresAt: string }> {
  // This is an explicit Admin connection test: authenticate against Pesapal
  // again even when a still-cached token exists. A cached token proves only
  // that authentication succeeded earlier; it does not test current reachability.
  const token = await getAccessToken(credentials, true);
  const cached = tokenCache.get(tokenCacheKey(credentials));
  if (!cached || cached.token !== token) {
    throw new Error("Pesapal authentication could not be verified.");
  }
  return {
    ok: true,
    environment: credentials.environment,
    expiresAt: new Date(cached.expiresAt).toISOString(),
  };
}

export async function registerPesapalIpn(
  credentials: PesapalCredentials,
  input: { url: string; notificationType?: "GET" | "POST" },
): Promise<{ ipnId: string; url: string; notificationType: "GET" | "POST"; active: boolean }> {
  const url = validatePublicHttpsUrl(input.url, "The Pesapal IPN URL");
  const notificationType = input.notificationType ?? "GET";
  const payload = await authenticatedRequest<JsonObject>(
    credentials,
    "/api/URLSetup/RegisterIPN",
    {
      method: "POST",
      body: JSON.stringify({ url, ipn_notification_type: notificationType }),
    },
    "Pesapal could not register SaMi's payment notification URL.",
  );

  const ipnId = requiredText(payload.ipn_id, "IPN identifier", 100);
  const active = Number(payload.ipn_status) === 1;
  if (!active) {
    throw new Error("Pesapal returned an IPN registration that is not active.");
  }
  return { ipnId, url, notificationType, active };
}

export async function listPesapalIpns(
  credentials: PesapalCredentials,
): Promise<Array<{ ipnId: string; url: string; active: boolean; notificationType: string }>> {
  const token = await getAccessToken(credentials);
  const base = apiBase(credentials);
  let response: Response;
  try {
    response = await fetch(`${base}/api/URLSetup/GetIpnList`, {
      method: "GET",
      headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error("SaMi could not retrieve Pesapal's registered notification URLs.");
  }

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok || !Array.isArray(payload)) {
    throw new Error("Pesapal did not return a valid notification URL list.");
  }

  return payload.flatMap((item): Array<{ ipnId: string; url: string; active: boolean; notificationType: string }> => {
    if (!isObject(item)) return [];
    const ipnId = typeof item.ipn_id === "string" ? item.ipn_id.trim() : "";
    const url = typeof item.url === "string" ? item.url.trim() : "";
    if (!ipnId || !url) return [];
    const responseOk = (item.status === undefined || String(item.status) === "200") && item.error == null;
    return [{
      ipnId,
      url,
      // GetIpnList returns status/error per URL but does not return ipn_status.
      // Registration returns ipn_status=1; list success means the URL exists.
      active: responseOk,
      notificationType: typeof item.ipn_notification_type_description === "string"
        ? item.ipn_notification_type_description.trim().toUpperCase()
        : "unknown",
    }];
  });
}

export async function submitPesapalOrder(
  credentials: PesapalCredentials,
  input: PesapalOrderInput,
): Promise<PesapalOrderResult> {
  const merchantReference = requiredText(input.merchantReference, "merchant reference", 50);
  if (!/^[A-Za-z0-9._:-]{1,50}$/.test(merchantReference)) {
    throw new Error("The Pesapal merchant reference contains unsupported characters.");
  }
  if (!credentials.ipnId && !input.notificationId) {
    throw new Error("Pesapal IPN registration is required before accepting payments.");
  }
  const notificationId = requiredText(
    input.notificationId || credentials.ipnId,
    "IPN identifier",
    100,
  );
  const currency = requiredText(input.currency, "currency", 3).toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("A valid ISO currency code is required.");
  if (!Number.isFinite(input.amount) || input.amount <= 0 || input.amount > 100_000_000) {
    throw new Error("The Pesapal payment amount must be positive and within SaMi's allowed limit.");
  }
  const amount = Math.round(input.amount * 100) / 100;
  const description = requiredText(input.description, "order description", 100);
  const callbackUrl = validatePublicHttpsUrl(input.callbackUrl, "The Pesapal callback URL");
  const cancellationUrl = input.cancellationUrl
    ? validatePublicHttpsUrl(input.cancellationUrl, "The Pesapal cancellation URL")
    : undefined;

  const email = input.billingAddress.email_address?.trim();
  const phone = input.billingAddress.phone_number?.trim();
  if (!email && !phone) {
    throw new Error("Pesapal requires a customer email address or phone number.");
  }
  if (!input.billingAddress.country_code.trim()) {
    throw new Error("A customer billing country code is required.");
  }

  const payload = await authenticatedRequest<JsonObject>(
    credentials,
    "/api/Transactions/SubmitOrderRequest",
    {
      method: "POST",
      body: JSON.stringify({
        id: merchantReference,
        currency,
        amount,
        description,
        callback_url: callbackUrl,
        ...(cancellationUrl ? { cancellation_url: cancellationUrl } : {}),
        notification_id: notificationId,
        billing_address: input.billingAddress,
        redirect_mode: "TOP_WINDOW",
      }),
    },
    "Pesapal could not create the hosted checkout request.",
  );

  const orderTrackingId = requiredText(payload.order_tracking_id, "order tracking identifier", 200);
  const redirectUrl = validatePublicHttpsUrl(
    requiredText(payload.redirect_url, "hosted checkout URL", 2000),
    "The Pesapal hosted checkout URL",
  );
  const redirectHost = new URL(redirectUrl).hostname.toLowerCase();
  if (!["pay.pesapal.com", "cybqa.pesapal.com"].includes(redirectHost)) {
    throw new Error("Pesapal returned a checkout URL outside its approved payment domains.");
  }

  return { orderTrackingId, merchantReference, redirectUrl };
}

async function requestPesapalTransactionStatus(
  credentials: PesapalCredentials,
  orderTrackingId: string,
): Promise<JsonObject> {
  const token = await getAccessToken(credentials);
  const base = apiBase(credentials);
  let response: Response;
  try {
    response = await fetch(
      `${base}/api/Transactions/GetTransactionStatus?orderTrackingId=${encodeURIComponent(orderTrackingId)}`,
      {
        method: "GET",
        headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
        cache: "no-store",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
  } catch (cause) {
    if (cause instanceof Error && cause.name === "TimeoutError") {
      throw new Error("Pesapal did not respond before the transaction-status request timed out.");
    }
    throw new Error("SaMi could not reach Pesapal to verify the transaction status.");
  }

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok || !isObject(payload)) {
    throw new Error("Pesapal did not return a valid transaction-status response.");
  }

  // Pesapal documents status_code 0 as an invalid/unresolved result. Its
  // body status can be "500" for the normal Pending Payment response or for
  // an invalid tracking ID. Preserve both as status results so the verifier
  // distinguishes pending from needs-review; do not retry them as transport
  // failures forever.
  if (!isPesapalTransactionStatusResponse(payload)) {
    throw new Error(pesapalError(payload, "Pesapal could not verify the transaction status."));
  }

  return payload;
}

export async function getPesapalTransactionStatus(
  credentials: PesapalCredentials,
  orderTrackingIdValue: string,
): Promise<PesapalTransactionStatus> {
  const orderTrackingId = requiredText(orderTrackingIdValue, "order tracking identifier", 200);
  const payload = await requestPesapalTransactionStatus(credentials, orderTrackingId);

  const code = payload.status_code === null || payload.status_code === undefined
    ? Number.NaN
    : Number(payload.status_code);
  if (![0, 1, 2, 3].includes(code)) {
    throw new Error("Pesapal returned an unrecognised transaction status. Keep the payment pending for reconciliation.");
  }

  const error = isObject(payload.error) ? payload.error : null;
  const responseTrackingId = typeof payload.order_tracking_id === "string"
    ? payload.order_tracking_id.trim()
    : orderTrackingId;
  const amount = payload.amount === undefined || payload.amount === null
    ? null
    : Number(payload.amount);

  return {
    orderTrackingId: responseTrackingId,
    merchantReference: typeof payload.merchant_reference === "string"
      ? payload.merchant_reference.trim()
      : "",
    statusCode: code as 0 | 1 | 2 | 3,
    statusDescription: typeof payload.payment_status_description === "string"
      ? payload.payment_status_description.trim().slice(0, 500)
      : typeof payload.description === "string"
        ? payload.description.trim().slice(0, 500)
        : typeof error?.message === "string"
          ? error.message.trim().slice(0, 500)
          : "Pesapal transaction status received.",
    amount: Number.isFinite(amount) ? amount : null,
    currency: typeof payload.currency === "string" ? payload.currency.trim().toUpperCase() : null,
    confirmationCode: typeof payload.confirmation_code === "string" ? payload.confirmation_code.trim() : null,
    paymentMethod: typeof payload.payment_method === "string" ? payload.payment_method.trim().slice(0, 80) : null,
    paymentAccount: typeof payload.payment_account === "string" ? payload.payment_account.trim().slice(0, 120) : null,
    errorCode: typeof error?.code === "string" ? error.code.trim().slice(0, 120) : null,
    errorMessage: typeof error?.message === "string" ? error.message.trim().slice(0, 500) : null,
    apiStatus: typeof payload.status === "string" ? payload.status : null,
    raw: payload,
  };
}

