import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

const WATCH_TTL_SECONDS = 75;

function watchSecret(): string {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) {
    throw new Error("CRON_SECRET must be configured to sign native voice-call watch tokens.");
  }
  return secret;
}

function appOrigin(): string {
  const configured =
    process.env.SAMI_PUBLIC_APP_URL?.trim() ||
    process.env.VERCEL_URL?.trim() ||
    process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (!configured) {
    throw new Error("SAMI_PUBLIC_APP_URL or a Vercel deployment URL must be available to build native call-watch links.");
  }
  const normalized = configured.replace(/\/+$/, "");
  return normalized.includes("://") ? normalized : `https://${normalized}`;
}

export function createVoiceCallWatchUrl(callId: string): string {
  const expires = Math.floor(Date.now() / 1000) + WATCH_TTL_SECONDS;
  const unsigned = `${callId.toLowerCase()}.${expires}`;
  const signature = createHmac("sha256", watchSecret()).update(unsigned).digest("base64url");
  const url = new URL("/api/voice-call/native-watch", appOrigin());
  url.searchParams.set("callId", callId.toLowerCase());
  url.searchParams.set("expires", String(expires));
  url.searchParams.set("signature", signature);
  return url.toString();
}

export function verifyVoiceCallWatchToken(
  callId: string,
  expiresValue: string,
  signature: string,
): boolean {
  const expires = Number(expiresValue);
  const now = Math.floor(Date.now() / 1000);
  if (
    !Number.isSafeInteger(expires) ||
    expires < now ||
    expires > now + WATCH_TTL_SECONDS + 10 ||
    !/^[A-Za-z0-9_-]{40,60}$/.test(signature)
  ) {
    return false;
  }

  const expected = createHmac("sha256", watchSecret())
    .update(`${callId.toLowerCase()}.${expires}`)
    .digest();
  const supplied = Buffer.from(signature, "base64url");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
