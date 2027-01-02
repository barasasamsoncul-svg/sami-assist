import "server-only";

import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";

const ENCRYPTION_ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

function normalizeKeyVersion(value: string): string {
  const normalized = value.trim().toLowerCase().replace(/^v/, "");
  if (!/^\d{1,3}$/.test(normalized)) {
    throw new Error("The SaMi integration encryption key version is invalid.");
  }
  return `v${normalized}`;
}

function getKey(version: string): Buffer {
  const normalizedVersion = normalizeKeyVersion(version);
  const suffix = normalizedVersion.slice(1).toUpperCase();
  const environmentName = `SAMI_INTEGRATION_ENCRYPTION_KEY_${suffix}`;
  const raw = process.env[environmentName]?.trim();

  if (!raw) {
    throw new Error(`The server encryption key ${environmentName} is not configured.`);
  }

  let key: Buffer;
  if (/^[a-f0-9]{64}$/i.test(raw)) {
    key = Buffer.from(raw, "hex");
  } else {
    const base64 = raw.replace(/-/g, "+").replace(/_/g, "/");
    key = Buffer.from(base64, "base64");
  }

  if (key.length !== 32) {
    throw new Error(`${environmentName} must encode exactly 32 bytes (256 bits).`);
  }

  return key;
}

function currentKeyVersion(): string {
  return normalizeKeyVersion(
    process.env.SAMI_INTEGRATION_ENCRYPTION_KEY_VERSION || "1",
  );
}

function additionalAuthenticatedData(context: string, version: string): Buffer {
  const cleanContext = context.trim();
  if (!cleanContext || cleanContext.length > 160) {
    throw new Error("A valid encryption context is required.");
  }
  return Buffer.from(`sami:payment-provider:${version}:${cleanContext}`, "utf8");
}

/**
 * Encrypt one provider secret using AES-256-GCM.
 * The context should include provider, environment and field name, e.g.
 * "pesapal:sandbox:consumer-secret". That prevents ciphertext from being
 * copied between credentials/environments without authentication failing.
 *
 * Envelope: <key-version>.<iv-base64url>.<tag-base64url>.<ciphertext-base64url>
 */
export function encryptPaymentProviderSecret(
  plaintext: string,
  context: string,
): string {
  if (!plaintext || plaintext.length > 8192) {
    throw new Error("The payment-provider secret is empty or exceeds the allowed size.");
  }

  const version = currentKeyVersion();
  const key = getKey(version);
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ENCRYPTION_ALGORITHM, key, iv);
  cipher.setAAD(additionalAuthenticatedData(context, version));

  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return [
    version,
    iv.toString("base64url"),
    authTag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

/** Decrypt only on the server. Never return the result to browser/mobile code. */
export function decryptPaymentProviderSecret(
  envelope: string,
  context: string,
): string {
  const parts = envelope.split(".");
  if (parts.length !== 4) {
    throw new Error("The stored payment-provider credential has an invalid envelope.");
  }

  const [version, encodedIv, encodedTag, encodedCiphertext] = parts;
  if (!version || !encodedIv || !encodedTag || encodedCiphertext === undefined) {
    throw new Error("The stored payment-provider credential is incomplete.");
  }

  const normalizedVersion = normalizeKeyVersion(version);
  const iv = Buffer.from(encodedIv, "base64url");
  const authTag = Buffer.from(encodedTag, "base64url");
  const ciphertext = Buffer.from(encodedCiphertext, "base64url");

  if (iv.length !== IV_LENGTH || authTag.length !== AUTH_TAG_LENGTH || ciphertext.length === 0) {
    throw new Error("The stored payment-provider credential is malformed.");
  }

  try {
    const decipher = createDecipheriv(
      ENCRYPTION_ALGORITHM,
      getKey(normalizedVersion),
      iv,
    );
    decipher.setAAD(additionalAuthenticatedData(context, normalizedVersion));
    decipher.setAuthTag(authTag);

    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new Error("The stored payment-provider credential could not be decrypted. Check the encryption key and context.");
  }
}
