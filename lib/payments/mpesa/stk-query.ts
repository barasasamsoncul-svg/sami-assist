import "server-only";

import { classifyStkQueryResponse } from "@/lib/payments/mpesa/settlement-math.mjs";

function nairobiTimestamp(): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return map.year + map.month + map.day + map.hour + map.minute + map.second;
}

type CachedToken = { cacheKey: string; value: string; expiresAt: number };
let cachedToken: CachedToken | null = null;

async function getDarajaToken(base: string, consumerKey: string, consumerSecret: string) {
  const cacheKey = base + "|" + consumerKey;
  if (cachedToken && cachedToken.cacheKey === cacheKey && cachedToken.expiresAt > Date.now() + 30000) {
    return cachedToken.value;
  }

  const tokenResponse = await fetch(
    base + "/oauth/v1/generate?grant_type=client_credentials",
    {
      headers: {
        Authorization: "Basic " + Buffer.from(consumerKey + ":" + consumerSecret).toString("base64"),
      },
      cache: "no-store",
      signal: AbortSignal.timeout(12000),
    },
  );
  const tokenBody = await tokenResponse.json().catch(() => ({})) as Record<string, unknown>;
  if (!tokenResponse.ok || typeof tokenBody.access_token !== "string") {
    throw new Error("Safaricom OAuth could not authorize STK status reconciliation.");
  }
  const lifetimeSeconds = Number(tokenBody.expires_in ?? 3600);
  cachedToken = {
    cacheKey,
    value: tokenBody.access_token,
    expiresAt: Date.now() + Math.max(60, lifetimeSeconds - 60) * 1000,
  };
  return tokenBody.access_token;
}

export async function queryStkPushStatus(checkoutRequestId: string) {
  const environment = process.env.MPESA_ENV === "production" ? "production" : "sandbox";
  const shortcode = process.env.MPESA_SHORTCODE?.trim() || "";
  const consumerKey = process.env.MPESA_CONSUMER_KEY?.trim() || "";
  const consumerSecret = process.env.MPESA_CONSUMER_SECRET?.trim() || "";
  const passkey = process.env.MPESA_PASSKEY?.trim() || "";
  const missing = [
    ["MPESA_SHORTCODE", shortcode],
    ["MPESA_CONSUMER_KEY", consumerKey],
    ["MPESA_CONSUMER_SECRET", consumerSecret],
    ["MPESA_PASSKEY", passkey],
  ].filter(([, value]) => !value).map(([name]) => name);
  if (missing.length) throw new Error("M-PESA STK query is not configured: " + missing.join(", "));

  const base = environment === "production"
    ? "https://api.safaricom.co.ke"
    : "https://sandbox.safaricom.co.ke";
  const accessToken = await getDarajaToken(base, consumerKey, consumerSecret);

  const timestamp = nairobiTimestamp();
  const password = Buffer.from(shortcode + passkey + timestamp).toString("base64");
  const response = await fetch(base + "/mpesa/stkpushquery/v1/query", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + accessToken,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      BusinessShortCode: shortcode,
      Password: password,
      Timestamp: timestamp,
      CheckoutRequestID: checkoutRequestId,
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    return {
      ...classifyStkQueryResponse({}),
      payload,
      httpStatus: response.status,
    };
  }
  return {
    ...classifyStkQueryResponse(payload),
    payload,
    httpStatus: response.status,
  };
}
