import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto";

export type StoredErrandVerificationCode = {
  hash: string;
  encrypted: string;
  iv: string;
  authTag: string;
};

export type ErrandVerificationCodes = {
  pickupCode: string;
  dropoffCode: string;
  pickup: StoredErrandVerificationCode;
  dropoff: StoredErrandVerificationCode;
};

function getKeys() {
  const secret = process.env.ERRAND_VERIFICATION_SECRET?.trim() ?? "";

  if (!/^[a-fA-F0-9]{64}$/.test(secret)) {
    throw new Error(
      "ERRAND_VERIFICATION_SECRET must be a 32-byte hexadecimal key.",
    );
  }

  const masterKey = Buffer.from(secret, "hex");

  return {
    encryptionKey: createHash("sha256")
      .update("sami:errand-verification:encryption:v1")
      .update(masterKey)
      .digest(),

    hashKey: createHash("sha256")
      .update("sami:errand-verification:hash:v1")
      .update(masterKey)
      .digest(),
  };
}

function createOneCode(
  errandId: string,
  encryptionKey: Buffer,
  hashKey: Buffer,
) {
  const code = randomInt(0, 1_000_000)
    .toString()
    .padStart(6, "0");

  const iv = randomBytes(12);

  const cipher = createCipheriv(
    "aes-256-gcm",
    encryptionKey,
    iv,
  );

  cipher.setAAD(Buffer.from(errandId, "utf8"));

  const encrypted = Buffer.concat([
    cipher.update(code, "utf8"),
    cipher.final(),
  ]);

  const hash = createHmac("sha256", hashKey)
    .update(code)
    .digest("hex");

  return {
    code,
    stored: {
      hash,
      encrypted: encrypted.toString("base64"),
      iv: iv.toString("base64"),
      authTag: cipher.getAuthTag().toString("base64"),
    },
  };
}

export function createErrandVerificationCodes(
  errandId: string,
): ErrandVerificationCodes {
  const { encryptionKey, hashKey } = getKeys();

  const pickup = createOneCode(
    errandId,
    encryptionKey,
    hashKey,
  );

  const dropoff = createOneCode(
    errandId,
    encryptionKey,
    hashKey,
  );

  return {
    pickupCode: pickup.code,
    dropoffCode: dropoff.code,
    pickup: pickup.stored,
    dropoff: dropoff.stored,
  };
}

export function decryptErrandVerificationCode(
  errandId: string,
  stored: StoredErrandVerificationCode,
): string {
  const { encryptionKey } = getKeys();

  const decipher = createDecipheriv(
    "aes-256-gcm",
    encryptionKey,
    Buffer.from(stored.iv, "base64"),
  );

  decipher.setAAD(Buffer.from(errandId, "utf8"));

  decipher.setAuthTag(
    Buffer.from(stored.authTag, "base64"),
  );

  return Buffer.concat([
    decipher.update(
      Buffer.from(stored.encrypted, "base64"),
    ),
    decipher.final(),
  ]).toString("utf8");
}

export function verifyErrandVerificationCode(
  submittedCode: string,
  storedHash: string,
): boolean {
  if (
    !/^\d{6}$/.test(submittedCode) ||
    !/^[a-fA-F0-9]{64}$/.test(storedHash)
  ) {
    return false;
  }

  const { hashKey } = getKeys();

  const actual = createHmac("sha256", hashKey)
    .update(submittedCode)
    .digest();

  const expected = Buffer.from(storedHash, "hex");

  return (
    expected.length === actual.length &&
    timingSafeEqual(actual, expected)
  );
}