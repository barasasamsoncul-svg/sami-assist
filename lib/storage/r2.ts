import "server-only";

import { randomUUID } from "node:crypto";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const AVATAR_URL_EXPIRY_SECONDS = 60 * 60;
const DEFAULT_UPLOAD_URL_EXPIRY_SECONDS = 300;
const MAX_UPLOAD_URL_EXPIRY_SECONDS = 900;

let client: S3Client | null = null;

function getStorageConfig() {
  const provider = process.env.SAMI_STORAGE_PROVIDER
    ?.trim()
    .toLowerCase();

  const bucket = process.env.SAMI_STORAGE_BUCKET?.trim();

  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey =
    process.env.R2_SECRET_ACCESS_KEY?.trim();

  let endpoint = process.env.R2_ENDPOINT?.trim();

  if (!endpoint && accountId) {
    endpoint = `https://${accountId}.r2.cloudflarestorage.com`;
  }

  if (provider !== "r2") {
    throw new Error(
      "SaMi storage provider is not configured for Cloudflare R2.",
    );
  }

  if (
    !bucket ||
    !accessKeyId ||
    !secretAccessKey ||
    !endpoint
  ) {
    throw new Error(
      "Cloudflare R2 storage configuration is incomplete.",
    );
  }

  if (!/^https:\/\//i.test(endpoint)) {
    endpoint = `https://${endpoint}`;
  }

  const parsedEndpoint = new URL(endpoint);

  if (parsedEndpoint.protocol !== "https:") {
    throw new Error(
      "Cloudflare R2 must use a secure HTTPS endpoint.",
    );
  }

  return {
    bucket,
    endpoint: parsedEndpoint.toString().replace(/\/+$/, ""),
    accessKeyId,
    secretAccessKey,
  };
}

function getR2() {
  const config = getStorageConfig();

  if (!client) {
    client = new S3Client({
      region: "auto",
      endpoint: config.endpoint,
      forcePathStyle: true,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  return {
    client,
    bucket: config.bucket,
  };
}

/* -------------------------------------------------------------------------- */
/* CUSTOMER AVATAR KEYS                                                       */
/* -------------------------------------------------------------------------- */

export function createCustomerAvatarKey(
  userId: string,
  extension: "jpg" | "png" | "webp",
) {
  return `customers/${userId}/avatars/${randomUUID()}.${extension}`;
}

export function isCustomerAvatarKey(
  userId: string,
  key: string,
) {
  return (
    key.startsWith(`customers/${userId}/avatars/`) &&
    !key.includes("..") &&
    !key.includes("\\")
  );
}

/* -------------------------------------------------------------------------- */
/* SERVER-SIDE UPLOAD                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Existing server-side upload.
 *
 * Keep this for small server-originated files. Runner document uploads
 * will use createR2UploadUrl() instead, so their bytes do not pass through
 * a Vercel Function.
 */
export async function uploadR2Object(input: {
  key: string;
  bytes: Uint8Array;
  contentType: string;
}) {
  const { client, bucket } = getR2();

  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: input.key,
      Body: input.bytes,
      ContentLength: input.bytes.byteLength,
      ContentType: input.contentType,
      CacheControl: "private, max-age=300",
    }),
  );
}

/* -------------------------------------------------------------------------- */
/* DIRECT-TO-R2 UPLOAD                                                        */
/* -------------------------------------------------------------------------- */

export type R2UploadUrlResult = {
  url: string;
  headers: {
    "Content-Type": string;
    "Cache-Control": string;
  };
  expiresInSeconds: number;
};

/**
 * Creates a short-lived signed PUT URL.
 *
 * The client uploads the file directly to R2. The file bytes never
 * pass through a SaMi or Vercel API request.
 *
 * Call this only from an authenticated server route after validating
 * the Runner and the requested document requirement.
 */
export async function createR2UploadUrl(input: {
  key: string;
  contentType: string;
  expiresInSeconds?: number;
}): Promise<R2UploadUrlResult> {
  const { client, bucket } = getR2();

  const requestedExpiry =
    input.expiresInSeconds ??
    DEFAULT_UPLOAD_URL_EXPIRY_SECONDS;

  if (
    !Number.isInteger(requestedExpiry) ||
    requestedExpiry < 60 ||
    requestedExpiry > MAX_UPLOAD_URL_EXPIRY_SECONDS
  ) {
    throw new Error(
      "The R2 upload URL expiry must be between 60 and 900 seconds.",
    );
  }

  const cacheControl = "private, max-age=300";

  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: input.key,
    ContentType: input.contentType,
    CacheControl: cacheControl,
  });

  const url = await getSignedUrl(
    client,
    command,
    {
      expiresIn: requestedExpiry,
    },
  );

  return {
    url,
    headers: {
      "Content-Type": input.contentType,
      "Cache-Control": cacheControl,
    },
    expiresInSeconds: requestedExpiry,
  };
}

/* -------------------------------------------------------------------------- */
/* OBJECT VERIFICATION                                                       */
/* -------------------------------------------------------------------------- */

export type R2ObjectMetadata = {
  contentLength: number;
  contentType: string | null;
  etag: string | null;
};

/**
 * Reads object metadata without downloading the file.
 *
 * The final document-submission route must use this to verify that
 * the uploaded object exists, is non-empty and does not exceed the
 * permitted document size.
 */
export async function getR2ObjectMetadata(
  key: string,
): Promise<R2ObjectMetadata> {
  const { client, bucket } = getR2();

  const result = await client.send(
    new HeadObjectCommand({
      Bucket: bucket,
      Key: key,
    }),
  );

  return {
    contentLength: result.ContentLength ?? 0,
    contentType: result.ContentType ?? null,
    etag: result.ETag ?? null,
  };
}

/**
 * Reads only the beginning of an R2 object.
 *
 * The final document-submission route can use this to validate the
 * file signature (PDF, JPEG, PNG or WEBP) rather than trusting the
 * file extension or client-supplied MIME type.
 */
export async function getR2ObjectPrefix(
  key: string,
  requestedByteCount = 12,
): Promise<Uint8Array> {
  if (
    !Number.isInteger(requestedByteCount) ||
    requestedByteCount < 1 ||
    requestedByteCount > 64
  ) {
    throw new Error(
      "The R2 object prefix length must be between 1 and 64 bytes.",
    );
  }

  const { client, bucket } = getR2();

  const result = await client.send(
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      Range: `bytes=0-${requestedByteCount - 1}`,
    }),
  );

  if (!result.Body) {
    return new Uint8Array();
  }

  const bytes = await result.Body.transformToByteArray();

  return new Uint8Array(
    bytes.slice(0, requestedByteCount),
  );
}

/* -------------------------------------------------------------------------- */
/* READ URL                                                                   */
/* -------------------------------------------------------------------------- */

export async function createR2ReadUrl(key: string) {
  const { client, bucket } = getR2();

  return getSignedUrl(
    client,
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
    }),
    {
      expiresIn: AVATAR_URL_EXPIRY_SECONDS,
    },
  );
}

/* -------------------------------------------------------------------------- */
/* DELETE                                                                      */
/* -------------------------------------------------------------------------- */

export async function deleteR2Object(key: string) {
  const { client, bucket } = getR2();

  await client.send(
    new DeleteObjectCommand({
      Bucket: bucket,
      Key: key,
    }),
  );
}