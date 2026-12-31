import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth";
import { databasePool, query } from "@/lib/db";
import { deleteR2Object, uploadR2Object } from "@/lib/storage/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
const MAX_COMBINED_BYTES = 16 * 1024 * 1024;

type IdentityType = "national_id" | "passport";
type ImageFormat = {
  extension: "jpg" | "png" | "webp";
  contentType: "image/jpeg" | "image/png" | "image/webp";
};

function error(message: string, status = 400) {
  return NextResponse.json(
    { ok: false, error: message },
    { status, headers: { "Cache-Control": "no-store, private" } },
  );
}

function response(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(
    body,
    { status, headers: { "Cache-Control": "no-store, private" } },
  );
}

function isNative(request: Request) {
  return (
    request.headers.get("x-sami-client") === "native" &&
    !request.headers.get("origin")
  );
}

type AuthenticatedCustomer = NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>;

async function authenticateCustomer(
  request: Request,
): Promise<{
  user: AuthenticatedCustomer | null;
  response: NextResponse | null;
}> {
  if (!isNative(request)) {
    return { user: null, response: error("This endpoint is available through the SaMi app.", 403) };
  }

  const user = await getCurrentUser(request).catch(() => null);
  if (!user) return { user: null, response: error("Sign in to continue.", 401) };
  if (user.role !== "customer") {
    return { user: null, response: error("Only Customer accounts can submit identity documents.", 403) };
  }
  return { user, response: null };
}

function isFile(value: FormDataEntryValue | null): value is File {
  return typeof File !== "undefined" && value instanceof File;
}

/** Detect the actual file format; never trust the supplied MIME type or filename. */
function detectImageFormat(bytes: Uint8Array): ImageFormat | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return { extension: "jpg", contentType: "image/jpeg" };
  }

  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { extension: "png", contentType: "image/png" };
  }

  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP"
  ) {
    return { extension: "webp", contentType: "image/webp" };
  }

  return null;
}

async function readImage(file: File) {
  if (file.size < 100 || file.size > MAX_DOCUMENT_BYTES) {
    throw new Error("Each identity image must be between 100 bytes and 10 MB.");
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength < 100 || bytes.byteLength > MAX_DOCUMENT_BYTES) {
    throw new Error("The selected identity image is empty or exceeds 10 MB.");
  }

  const format = detectImageFormat(bytes);
  if (!format) throw new Error("Use a valid JPEG, PNG or WebP image.");

  return { bytes, format };
}

export async function GET(request: Request) {
  const auth = await authenticateCustomer(request);
  if (auth.response || !auth.user) return auth.response ?? error("Sign in to continue.", 401);

  try {
    const result = await query<{
      id: string;
      identity_type: IdentityType;
      status: string;
      rejection_reason: string | null;
      submitted_at: Date | string;
      reviewed_at: Date | string | null;
    }>(
      [
        "SELECT id, identity_type, status, rejection_reason, submitted_at, reviewed_at",
        "FROM public.customer_identity_submissions",
        "WHERE customer_id = $1",
        "ORDER BY submitted_at DESC, id DESC",
        "LIMIT 1",
      ].join(" "),
      [auth.user.id],
    );

    const submission = result.rows[0] ?? null;
    return response({
      ok: true,
      identity: submission
        ? {
            id: submission.id,
            identityType: submission.identity_type,
            status: submission.status,
            rejectionReason: submission.rejection_reason,
            submittedAt: submission.submitted_at,
            reviewedAt: submission.reviewed_at,
          }
        : null,
    });
  } catch (cause) {
    console.error(
      "[SaMi customer identity] Status lookup failed.",
      cause instanceof Error ? cause.message : "unknown error",
    );
    return error("Identity verification status is temporarily unavailable.", 503);
  }
}

export async function POST(request: Request) {
  const auth = await authenticateCustomer(request);
  if (auth.response || !auth.user) return auth.response ?? error("Sign in to continue.", 401);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return error("Send identity documents using a multipart form upload.");
  }

  const identityTypeValue = form.get("identityType");
  if (identityTypeValue !== "national_id" && identityTypeValue !== "passport") {
    return error("Choose a Kenyan National ID or Passport.");
  }
  const identityType: IdentityType = identityTypeValue;

  let frontFile: File;
  let backFile: File | null = null;

  if (identityType === "national_id") {
    const front = form.get("fileFront");
    const back = form.get("fileBack");
    if (!isFile(front) || !isFile(back)) {
      return error("Upload both the front and back of your National ID.");
    }
    frontFile = front;
    backFile = back;
  } else {
    const passport = form.get("file");
    if (!isFile(passport)) return error("Upload the Passport bio-data page.");
    frontFile = passport;
  }

  let front: Awaited<ReturnType<typeof readImage>>;
  let back: Awaited<ReturnType<typeof readImage>> | null;
  try {
    const prepared = await Promise.all([
      readImage(frontFile),
      backFile ? readImage(backFile) : Promise.resolve(null),
    ]);
    front = prepared[0];
    back = prepared[1];
  } catch (cause) {
    return error(cause instanceof Error ? cause.message : "The identity image is invalid.", 415);
  }

  const combinedSize = front.bytes.byteLength + (back?.bytes.byteLength ?? 0);
  if (combinedSize > MAX_COMBINED_BYTES) {
    return error("The combined identity images must be 16 MB or smaller.");
  }

  const client = await databasePool().connect();
  const uploadedKeys: string[] = [];
  let transactionStarted = false;

  try {
    await client.query("BEGIN");
    transactionStarted = true;

    const customerResult = await client.query<{ id: string }>(
      [
        "SELECT id FROM public.users",
        "WHERE id = $1 AND role = 'customer' AND is_active = true",
        "LIMIT 1 FOR UPDATE",
      ].join(" "),
      [auth.user.id],
    );

    if (!customerResult.rows[0]) {
      await client.query("ROLLBACK");
      transactionStarted = false;
      return error("Your Customer account could not be found.", 404);
    }

    const latestResult = await client.query<{ status: string }>(
      [
        "SELECT status FROM public.customer_identity_submissions",
        "WHERE customer_id = $1",
        "ORDER BY submitted_at DESC, id DESC",
        "LIMIT 1 FOR UPDATE",
      ].join(" "),
      [auth.user.id],
    );

    const latestStatus = latestResult.rows[0]?.status;
    if (latestStatus === "pending") {
      await client.query("ROLLBACK");
      transactionStarted = false;
      return error("Your identity documents are already under review.", 409);
    }
    if (latestStatus === "approved") {
      await client.query("ROLLBACK");
      transactionStarted = false;
      return error("Your identity has already been verified. Contact SaMi Support if your details need correction.", 409);
    }

    const baseKey = "customers/" + auth.user.id + "/identity/" + identityType + "/";
    const frontKey = baseKey + randomUUID() + "." + front.format.extension;
    const backKey = back
      ? baseKey + randomUUID() + "." + back.format.extension
      : null;

    await uploadR2Object({
      key: frontKey,
      bytes: front.bytes,
      contentType: front.format.contentType,
    });
    uploadedKeys.push(frontKey);

    if (back && backKey) {
      await uploadR2Object({
        key: backKey,
        bytes: back.bytes,
        contentType: back.format.contentType,
      });
      uploadedKeys.push(backKey);
    }

    const saved = await client.query<{
      id: string;
      identity_type: IdentityType;
      status: string;
      submitted_at: Date | string;
    }>(
      [
        "INSERT INTO public.customer_identity_submissions",
        "(customer_id, identity_type, document_front_key, document_back_key, status, submitted_at, created_at, updated_at)",
        "VALUES ($1, $2, $3, $4, 'pending', now(), now(), now())",
        "RETURNING id, identity_type, status, submitted_at",
      ].join(" "),
      [auth.user.id, identityType, frontKey, backKey],
    );

    const submission = saved.rows[0];
    if (!submission) throw new Error("CUSTOMER_IDENTITY_SUBMISSION_NOT_CREATED");

    await client.query("COMMIT");
    transactionStarted = false;

    return response({
      ok: true,
      message: "Your identity documents have been submitted for review.",
      identity: {
        id: submission.id,
        identityType: submission.identity_type,
        status: submission.status,
        submittedAt: submission.submitted_at,
      },
    });
  } catch (cause) {
    if (transactionStarted) {
      await client.query("ROLLBACK").catch(() => undefined);
    }

    await Promise.all(
      uploadedKeys.map((key) =>
        deleteR2Object(key).catch((cleanupCause) => {
          console.error(
            "[SaMi customer identity] Failed upload cleanup.",
            cleanupCause instanceof Error ? cleanupCause.message : "unknown error",
          );
        }),
      ),
    );

    console.error(
      "[SaMi customer identity] Submission failed.",
      cause instanceof Error ? cause.message : "unknown error",
    );
    return error("Your identity documents could not be submitted. Please try again.", 503);
  } finally {
    client.release();
  }
}
