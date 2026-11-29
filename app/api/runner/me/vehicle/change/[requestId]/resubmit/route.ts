
import { NextResponse } from "next/server";
import type { PoolClient } from "pg";

import { authenticateRunner } from "@/apps/runner/server/auth";
import { databasePool } from "@/apps/runner/server/db";
import { errorResponse, isRecord } from "@/apps/runner/server/http";
import {
  deleteR2Object,
  getR2ObjectMetadata,
  getR2ObjectPrefix,
} from "@/lib/storage/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_DOCUMENT_SIZE = 10 * 1024 * 1024;
const MAX_DOCUMENT_COUNT = 10;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const REQUIREMENT_KEY_PATTERN =
  /^[a-z0-9_-]{2,100}$/;

type SupportedDocument = {
  extension: "pdf" | "jpg" | "png" | "webp";
  contentType: string;
};

type RequirementRow = {
  requirement_key: string;
  category_key: string | null;
  document_type: string;
  title: string;
  is_required: boolean;
  requires_expiry: boolean;
};

type ExistingDocumentRow = {
  requirement_key: string | null;
  review_status: string;
  valid_until: string | null;
};

type ParsedUpload = {
  requirementKey: string;
  storageKey: string;
  validUntil: string | null;
  uploadBatchId: string;
};

type VerifiedUpload = ParsedUpload & {
  format: SupportedDocument;
  size: number;
};

type ReplacementRow = {
  id: string;
  runner_id: string;
  vehicle_id: string | null;
  status: string;
};

type VehicleRow = {
  id: string;
  vehicle_type: string;
  status: string;
  is_active: boolean;
};

function response(
  body: Record<string, unknown>,
  status = 200,
) {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store, private",
    },
  });
}

/* -------------------------------------------------------------------------- */
/* DATE VALIDATION                                                            */
/* -------------------------------------------------------------------------- */

function isValidDateOnly(value: string): boolean {
  const parts = value.split("-");

  if (
    parts.length !== 3 ||
    parts[0].length !== 4 ||
    parts[1].length !== 2 ||
    parts[2].length !== 2 ||
    parts.some((part) => !/^[0-9]+$/.test(part))
  ) {
    return false;
  }

  const [yearText, monthText, dayText] = parts;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);

  const date = new Date(
    Date.UTC(year, month - 1, day),
  );

  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function todayInNairobi(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());

  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value]),
  );

  return `${values.year}-${values.month}-${values.day}`;
}

function isCurrentExpiryDate(
  value: string | null,
): boolean {
  return Boolean(
    value &&
    isValidDateOnly(value) &&
    value >= todayInNairobi(),
  );
}

/* -------------------------------------------------------------------------- */
/* STAGED R2 STORAGE KEY VALIDATION                                           */
/* -------------------------------------------------------------------------- */

/**
 * Expected key:
 *
 * runners/{runnerId}/vehicle-uploads/{batchId}/{requirementKey}/{fileId}.{ext}
 *
 * The Runner ID, batch ID, requirement key, file UUID and extension
 * are checked before any R2 object is accessed.
 */
function parseStagedStorageKey(
  runnerId: string,
  storageKey: string,
  expectedRequirementKey: string,
): string | null {
  if (
    storageKey.length > 500 ||
    storageKey.includes("..") ||
    storageKey.includes("\\")
  ) {
    return null;
  }

  const prefix =
    `runners/${runnerId}/vehicle-uploads/`;

  if (!storageKey.startsWith(prefix)) {
    return null;
  }

  const remaining = storageKey.slice(prefix.length);
  const segments = remaining.split("/");

  if (segments.length !== 3) {
    return null;
  }

  const [batchId, requirementKey, filename] =
    segments;

  if (
    !UUID_PATTERN.test(batchId) ||
    requirementKey !== expectedRequirementKey ||
    !REQUIREMENT_KEY_PATTERN.test(requirementKey)
  ) {
    return null;
  }

  const filenameMatch =
    /^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.(pdf|jpg|png|webp)$/i.exec(
      filename,
    );

  if (!filenameMatch || !UUID_PATTERN.test(filenameMatch[1])) {
    return null;
  }

  return batchId;
}

/* -------------------------------------------------------------------------- */
/* JSON REQUEST PARSING                                                       */
/* -------------------------------------------------------------------------- */

function parseUploads(
  body: Record<string, unknown>,
  runnerId: string,
): ParsedUpload[] {
  if (!Array.isArray(body.documents)) {
    throw new Error(
      "The corrected vehicle document information is invalid.",
    );
  }

  const documents = body.documents;

  if (
    documents.length < 1 ||
    documents.length > MAX_DOCUMENT_COUNT
  ) {
    throw new Error(
      "Select between 1 and 10 corrected vehicle documents.",
    );
  }

  const seenRequirements = new Set<string>();
  const seenStorageKeys = new Set<string>();

  let uploadBatchId: string | null = null;

  const uploads: ParsedUpload[] = [];

  for (const item of documents) {
    if (!isRecord(item)) {
      throw new Error(
        "One of the corrected vehicle documents is invalid.",
      );
    }

    const requirementKey =
      typeof item.requirementKey === "string"
        ? item.requirementKey.trim()
        : "";

    if (!REQUIREMENT_KEY_PATTERN.test(requirementKey)) {
      throw new Error(
        "One of the vehicle document requirement types is invalid.",
      );
    }

    if (seenRequirements.has(requirementKey)) {
      throw new Error(
        "A vehicle document requirement has been selected more than once.",
      );
    }

    seenRequirements.add(requirementKey);

    const storageKey =
      typeof item.storageKey === "string"
        ? item.storageKey.trim()
        : "";

    if (!storageKey) {
      throw new Error(
        "A corrected vehicle document is missing its storage reference.",
      );
    }

    if (seenStorageKeys.has(storageKey)) {
      throw new Error(
        "The same vehicle document cannot be submitted more than once.",
      );
    }

    seenStorageKeys.add(storageKey);

    const batchId = parseStagedStorageKey(
      runnerId,
      storageKey,
      requirementKey,
    );

    if (!batchId) {
      throw new Error(
        "One of the corrected vehicle document storage references is invalid.",
      );
    }

    if (
      uploadBatchId !== null &&
      uploadBatchId !== batchId
    ) {
      throw new Error(
        "Documents from different upload sessions cannot be submitted together.",
      );
    }

    uploadBatchId = batchId;

    if (
      item.validUntil !== undefined &&
      item.validUntil !== null &&
      typeof item.validUntil !== "string"
    ) {
      throw new Error(
        "Enter a valid document expiry date.",
      );
    }

    const validUntil =
      typeof item.validUntil === "string"
        ? item.validUntil.trim() || null
        : null;

    if (
      validUntil &&
      !isValidDateOnly(validUntil)
    ) {
      throw new Error(
        "Enter expiry dates in YYYY-MM-DD format.",
      );
    }

    if (
      validUntil &&
      !isCurrentExpiryDate(validUntil)
    ) {
      throw new Error(
        "A vehicle document expiry date cannot be in the past.",
      );
    }

    uploads.push({
      requirementKey,
      storageKey,
      validUntil,
      uploadBatchId: batchId,
    });
  }

  return uploads;
}

/* -------------------------------------------------------------------------- */
/* R2 FILE SIGNATURE VALIDATION                                               */
/* -------------------------------------------------------------------------- */

function detectDocumentFormat(
  bytes: Uint8Array,
): SupportedDocument | null {
  // PDF
  if (
    bytes.length >= 5 &&
    String.fromCharCode(...bytes.subarray(0, 5)) === "%PDF-"
  ) {
    return {
      extension: "pdf",
      contentType: "application/pdf",
    };
  }

  // JPEG
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return {
      extension: "jpg",
      contentType: "image/jpeg",
    };
  }

  // PNG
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
    return {
      extension: "png",
      contentType: "image/png",
    };
  }

  // WEBP
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP"
  ) {
    return {
      extension: "webp",
      contentType: "image/webp",
    };
  }

  return null;
}

async function verifyUploads(
  uploads: ParsedUpload[],
): Promise<VerifiedUpload[]> {
  const verified: VerifiedUpload[] = [];

  for (const upload of uploads) {
    const metadata = await getR2ObjectMetadata(
      upload.storageKey,
    );

    const size = metadata.contentLength;

    if (
      typeof size !== "number" ||
      size <= 0 ||
      size > MAX_DOCUMENT_SIZE
    ) {
      throw new Error(
        "One of your corrected documents is empty or exceeds the 10 MB limit.",
      );
    }

    const actualContentType = metadata.contentType
      ?.split(";")[0]
      .trim()
      .toLowerCase();

    if (!actualContentType) {
      throw new Error(
        "The type of one of your corrected documents could not be verified.",
      );
    }

    const prefix = await getR2ObjectPrefix(
      upload.storageKey,
      12,
    );

    const format = detectDocumentFormat(prefix);

    if (!format) {
      throw new Error(
        "One of your corrected documents is not a supported PDF, JPEG, PNG or WEBP file.",
      );
    }

    const extension = upload.storageKey
      .split(".")
      .pop()
      ?.toLowerCase();

    if (
      format.extension !== extension ||
      format.contentType !== actualContentType
    ) {
      throw new Error(
        "One of your corrected documents does not match its actual file type.",
      );
    }

    verified.push({
      ...upload,
      format,
      size,
    });
  }

  return verified;
}

/* -------------------------------------------------------------------------- */
/* R2 CLEANUP                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Deletes staged files that have not been committed to a document row.
 * Files already referenced by the database are preserved.
 */
async function cleanupUnreferencedUploads(
  storageKeys: string[],
): Promise<void> {
  if (storageKeys.length === 0) {
    return;
  }

  try {
    const referencedResult =
      await databasePool().query<{
        storage_key: string;
      }>(
        `SELECT storage_key
         FROM public.runner_verification_documents
         WHERE storage_key = ANY($1::text[])`,
        [storageKeys],
      );

    const referencedKeys = new Set(
      referencedResult.rows.map(
        (row) => row.storage_key,
      ),
    );

    const unusedKeys = storageKeys.filter(
      (key) => !referencedKeys.has(key),
    );

    await Promise.all(
      unusedKeys.map((key) =>
        deleteR2Object(key).catch((cause) => {
          console.error(
            "[SaMi Runner vehicle resubmission] Staged R2 cleanup failed.",
            cause instanceof Error
              ? cause.message
              : "Unknown storage error.",
          );
        }),
      ),
    );
  } catch (cause) {
    console.error(
      "[SaMi Runner vehicle resubmission] Could not check staged R2 references.",
      cause instanceof Error
        ? cause.message
        : "Unknown cleanup error.",
    );
  }
}

/* -------------------------------------------------------------------------- */
/* TRANSACTION HELPERS                                                        */
/* -------------------------------------------------------------------------- */

async function rollback(
  client: PoolClient,
  transactionStarted: boolean,
): Promise<void> {
  if (transactionStarted) {
    await client.query("ROLLBACK").catch(
      () => undefined,
    );
  }
}

async function rejectTransaction(
  client: PoolClient,
  transactionStarted: boolean,
  storageKeys: string[],
  message: string,
  status = 400,
): Promise<Response> {
  await rollback(client, transactionStarted);

  await cleanupUnreferencedUploads(storageKeys);

  return errorResponse(message, status);
}

/* -------------------------------------------------------------------------- */
/* RESUBMIT CORRECTED VEHICLE DOCUMENTS                                       */
/* -------------------------------------------------------------------------- */

export async function POST(
  request: Request,
  { params }: {
    params: Promise<{
      requestId: string;
    }>;
  },
) {
  const auth = await authenticateRunner(request);

  if (auth.response) {
    return auth.response;
  }

  if (
    auth.runner.account_status !== "active" ||
    auth.runner.verification_status !== "approved"
  ) {
    return errorResponse(
      "Vehicle document resubmission is available only to active, approved Runners.",
      403,
    );
  }

  const { requestId } = await params;

  if (!UUID_PATTERN.test(requestId)) {
    return errorResponse(
      "A valid vehicle replacement request ID is required.",
      400,
    );
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return errorResponse(
      "Your corrected vehicle document references could not be read.",
    );
  }

  if (!isRecord(body)) {
    return errorResponse(
      "Your corrected vehicle document submission is invalid.",
    );
  }

  let parsedUploads: ParsedUpload[];

  try {
    parsedUploads = parseUploads(
      body,
      auth.runner.id,
    );
  } catch (cause) {
    return errorResponse(
      cause instanceof Error
        ? cause.message
        : "Check your corrected vehicle documents.",
    );
  }

  const stagedStorageKeys = parsedUploads.map(
    (upload) => upload.storageKey,
  );

  let preparedUploads: VerifiedUpload[];

  try {
    preparedUploads = await verifyUploads(
      parsedUploads,
    );
  } catch (cause) {
    await cleanupUnreferencedUploads(
      stagedStorageKeys,
    );

    console.error(
      "[SaMi Runner vehicle resubmission] R2 object verification failed.",
      cause instanceof Error
        ? cause.message
        : "Unknown storage error.",
    );

    return errorResponse(
      cause instanceof Error
        ? cause.message
        : "One or more corrected vehicle documents could not be verified. Upload them again.",
      415,
    );
  }

  let client: PoolClient | null = null;
  let transactionStarted = false;

  try {
    client = await databasePool().connect();

    await client.query("BEGIN");
    transactionStarted = true;

    // Lock the Runner account before changing the request.
    const accountResult = await client.query<{
      account_status: string;
      verification_status: string;
    }>(
      `SELECT
         account_status,
         verification_status
       FROM public.runner_accounts
       WHERE id = $1
       LIMIT 1
       FOR UPDATE`,
      [auth.runner.id],
    );

    const account = accountResult.rows[0];

    if (!account) {
      return await rejectTransaction(
        client,
        transactionStarted,
        stagedStorageKeys,
        "Runner account not found.",
        404,
      );
    }

    if (
      account.account_status !== "active" ||
      account.verification_status !== "approved"
    ) {
      return await rejectTransaction(
        client,
        transactionStarted,
        stagedStorageKeys,
        "Vehicle resubmission is available only to active, approved Runners.",
        403,
      );
    }

    // The Runner must not be resubmitting vehicle documents
    // while an errand is actively assigned to them.
    const activeJobResult = await client.query<{
      id: string;
    }>(
      `SELECT id
       FROM public.runner_jobs
       WHERE accepted_runner_id = $1
         AND status IN (
           'accepted',
           'in_progress',
           'completion_submitted'
         )
       LIMIT 1
       FOR UPDATE`,
      [auth.runner.id],
    );

    if (activeJobResult.rows.length > 0) {
      return await rejectTransaction(
        client,
        transactionStarted,
        stagedStorageKeys,
        "Finish your current errand before resubmitting vehicle documents.",
        409,
      );
    }

    // Lock the original request. No new request is created.
    const requestResult =
      await client.query<ReplacementRow>(
        `SELECT
           id,
           runner_id,
           vehicle_id,
           status
         FROM public.runner_vehicle_change_requests
         WHERE id = $1
           AND runner_id = $2
         LIMIT 1
         FOR UPDATE`,
        [
          requestId,
          auth.runner.id,
        ],
      );

    const replacement = requestResult.rows[0];

    if (!replacement) {
      return await rejectTransaction(
        client,
        transactionStarted,
        stagedStorageKeys,
        "Vehicle replacement request was not found.",
        404,
      );
    }

    if (replacement.status !== "changes_required") {
      return await rejectTransaction(
        client,
        transactionStarted,
        stagedStorageKeys,
        "This replacement request is not awaiting corrected documents.",
        409,
      );
    }

    if (!replacement.vehicle_id) {
      return await rejectTransaction(
        client,
        transactionStarted,
        stagedStorageKeys,
        "The replacement vehicle is not linked to this request.",
        409,
      );
    }

    // Verify and lock the replacement vehicle.
    const vehicleResult =
      await client.query<VehicleRow>(
        `SELECT
           id,
           vehicle_type,
           status,
           is_active
         FROM public.runner_vehicles
         WHERE id = $1
           AND runner_id = $2
         LIMIT 1
         FOR UPDATE`,
        [
          replacement.vehicle_id,
          auth.runner.id,
        ],
      );

    const vehicle = vehicleResult.rows[0];

    if (
      !vehicle ||
      vehicle.status !== "changes_required" ||
      vehicle.is_active
    ) {
      return await rejectTransaction(
        client,
        transactionStarted,
        stagedStorageKeys,
        "This replacement vehicle is no longer awaiting corrections.",
        409,
      );
    }

    // Keep the original approved active vehicle intact.
    const activeVehicleResult = await client.query<{
      id: string;
    }>(
      `SELECT id
       FROM public.runner_vehicles
       WHERE runner_id = $1
         AND status = 'approved'
         AND is_active = true
       LIMIT 1
       FOR UPDATE`,
      [auth.runner.id],
    );

    if (!activeVehicleResult.rows[0]) {
      return await rejectTransaction(
        client,
        transactionStarted,
        stagedStorageKeys,
        "Your current approved vehicle could not be verified. Contact SaMi Support.",
        409,
      );
    }

    // Retrieve the Runner's actual service categories.
    const categoriesResult = await client.query<{
      category_key: string;
    }>(
      `SELECT category_key
       FROM public.runner_account_service_categories
       WHERE runner_id = $1`,
      [auth.runner.id],
    );

    const categoryKeys = categoriesResult.rows.map(
      (item) => item.category_key,
    );

    if (categoryKeys.length === 0) {
      return await rejectTransaction(
        client,
        transactionStarted,
        stagedStorageKeys,
        "Your Runner service details could not be verified. Contact SaMi Support.",
        409,
      );
    }

    // Read the configured requirements for this exact vehicle type
    // and the Runner's selected service categories.
    const requirementsResult =
      await client.query<RequirementRow>(
        `SELECT
           requirement_key,
           category_key,
           document_type,
           title,
           is_required,
           requires_expiry
         FROM public.runner_onboarding_document_requirements
         WHERE is_active = true
           AND vehicle_type = $1
           AND (
             category_key IS NULL
             OR category_key = ANY($2::text[])
           )
         ORDER BY
           category_key NULLS FIRST,
           display_order,
           requirement_key
         FOR SHARE`,
        [
          vehicle.vehicle_type,
          categoryKeys,
        ],
      );

    const requirements = requirementsResult.rows;

    if (
      vehicle.vehicle_type !== "bicycle" &&
      !requirements.some(
        (item) => item.is_required,
      )
    ) {
      return await rejectTransaction(
        client,
        transactionStarted,
        stagedStorageKeys,
        "The required vehicle document checklist could not be verified.",
        503,
      );
    }

    const requirementMap = new Map(
      requirements.map((item) => [
        item.requirement_key,
        item,
      ]),
    );

    // Verify each submitted requirement and its expiry rules.
    for (const upload of preparedUploads) {
      const requirement = requirementMap.get(
        upload.requirementKey,
      );

      if (!requirement) {
        return await rejectTransaction(
          client,
          transactionStarted,
          stagedStorageKeys,
          "One or more selected documents do not match this vehicle's document requirements.",
          403,
        );
      }

      if (
        requirement.requires_expiry &&
        !upload.validUntil
      ) {
        return await rejectTransaction(
          client,
          transactionStarted,
          stagedStorageKeys,
          `Enter the expiry date for ${requirement.title}.`,
          400,
        );
      }

      if (
        requirement.requires_expiry &&
        upload.validUntil &&
        !isCurrentExpiryDate(upload.validUntil)
      ) {
        return await rejectTransaction(
          client,
          transactionStarted,
          stagedStorageKeys,
          `The ${requirement.title} expiry date is invalid or in the past.`,
          400,
        );
      }

      if (
        !requirement.requires_expiry &&
        upload.validUntil
      ) {
        return await rejectTransaction(
          client,
          transactionStarted,
          stagedStorageKeys,
          `An expiry date is not required for ${requirement.title}.`,
          400,
        );
      }
    }

    // Determine the latest existing document for each requirement.
    // Corrected submissions supersede earlier rejected versions.
    const existingDocumentsResult =
      await client.query<ExistingDocumentRow>(
        `SELECT
           requirement_key,
           review_status,
           valid_until::text AS valid_until
         FROM public.runner_verification_documents
         WHERE runner_id = $1
           AND vehicle_id = $2
           AND vehicle_change_request_id = $3
           AND document_purpose = 'vehicle_update'
         ORDER BY
           requirement_key ASC,
           submitted_at DESC NULLS LAST,
           id DESC
         FOR UPDATE`,
        [
          auth.runner.id,
          vehicle.id,
          requestId,
        ],
      );

    const latestByRequirement =
      new Map<string, ExistingDocumentRow>();

    for (const document of existingDocumentsResult.rows) {
      if (
        !document.requirement_key ||
        latestByRequirement.has(document.requirement_key)
      ) {
        continue;
      }

      latestByRequirement.set(
        document.requirement_key,
        document,
      );
    }

    const uploadedRequirementKeys = new Set(
      preparedUploads.map(
        (item) => item.requirementKey,
      ),
    );

    // Every mandatory requirement must either already have
    // an approved current document or be included in this correction.
    for (const requirement of requirements) {
      if (!requirement.is_required) {
        continue;
      }

      const existing = latestByRequirement.get(
        requirement.requirement_key,
      );

      const existingIsValid =
        existing?.review_status === "approved" &&
        (
          !requirement.requires_expiry ||
          isCurrentExpiryDate(existing.valid_until)
        );

      if (
        !existingIsValid &&
        !uploadedRequirementKeys.has(
          requirement.requirement_key,
        )
      ) {
        return await rejectTransaction(
          client,
          transactionStarted,
          stagedStorageKeys,
          `Submit a corrected ${requirement.title} before resubmitting.`,
          400,
        );
      }
    }

    // Save the verified staged R2 references against the original
    // replacement vehicle and request.
    const savedDocuments: Array<{
      id: string;
      requirementKey: string;
      reviewStatus: string;
      validUntil: string | null;
    }> = [];

    for (const upload of preparedUploads) {
      const requirement = requirementMap.get(
        upload.requirementKey,
      );

      if (!requirement) {
        throw new Error(
          "VEHICLE_REQUIREMENT_NOT_FOUND",
        );
      }

      const documentResult =
        await client.query<{
          id: string;
          review_status: string;
          valid_until: string | null;
        }>(
          `INSERT INTO public.runner_verification_documents (
             runner_id,
             document_type,
             storage_key,
             category_key,
             requirement_key,
             review_status,
             submitted_at,
             valid_until,
             document_purpose,
             vehicle_id,
             vehicle_change_request_id
           )
           VALUES (
             $1,
             $2,
             $3,
             $4,
             $5,
             'pending',
             now(),
             $6,
             'vehicle_update',
             $7,
             $8
           )
           RETURNING
             id,
             review_status,
             valid_until::text AS valid_until`,
          [
            auth.runner.id,
            requirement.document_type,
            upload.storageKey,
            requirement.category_key,
            requirement.requirement_key,
            upload.validUntil,
            vehicle.id,
            requestId,
          ],
        );

      const savedDocument = documentResult.rows[0];

      if (!savedDocument) {
        throw new Error(
          "VEHICLE_DOCUMENT_CREATE_FAILED",
        );
      }

      savedDocuments.push({
        id: savedDocument.id,
        requirementKey: requirement.requirement_key,
        reviewStatus: savedDocument.review_status,
        validUntil: savedDocument.valid_until,
      });
    }

    // Reopen the original replacement request for Admin review.
    const updatedRequest =
      await client.query<{ id: string }>(
        `UPDATE public.runner_vehicle_change_requests
         SET
           status = 'pending_review',
           review_reason = NULL,
           reviewed_by = NULL,
           reviewed_at = NULL,
           updated_at = now()
         WHERE id = $1
           AND runner_id = $2
           AND status = 'changes_required'
         RETURNING id`,
        [
          requestId,
          auth.runner.id,
        ],
      );

    if (!updatedRequest.rows[0]) {
      throw new Error(
        "VEHICLE_REQUEST_REOPEN_FAILED",
      );
    }

    // Reopen the same inactive replacement vehicle.
    const updatedVehicle =
      await client.query<{ id: string }>(
        `UPDATE public.runner_vehicles
         SET
           status = 'pending_review',
           updated_at = now()
         WHERE id = $1
           AND runner_id = $2
           AND status = 'changes_required'
           AND is_active = false
         RETURNING id`,
        [
          vehicle.id,
          auth.runner.id,
        ],
      );

    if (!updatedVehicle.rows[0]) {
      throw new Error(
        "VEHICLE_REOPEN_FAILED",
      );
    }

    await client.query("COMMIT");
    transactionStarted = false;

    return response({
      ok: true,
      message:
        "Your corrected vehicle documents have been submitted. Your existing approved vehicle remains active while Operations reviews the updates.",
      requestId,
      vehicleId: vehicle.id,
      vehicleStatus: "pending_review",
      vehicleIsActive: false,
      documents: savedDocuments,
    });
  } catch (cause) {
    if (client) {
      await rollback(
        client,
        transactionStarted,
      );
    }

    await cleanupUnreferencedUploads(
      stagedStorageKeys,
    );

    const databaseError: {
      code?: unknown;
    } =
      cause !== null && typeof cause === "object"
        ? (cause as { code?: unknown })
        : {};

    if (databaseError.code === "23505") {
      return errorResponse(
        "A corrected vehicle document or request is already recorded.",
        409,
      );
    }

    const knownErrors: Record<string, string> = {
      VEHICLE_REQUIREMENT_NOT_FOUND:
        "A vehicle document requirement could not be verified.",
      VEHICLE_DOCUMENT_CREATE_FAILED:
        "A corrected document could not be saved.",
      VEHICLE_REQUEST_REOPEN_FAILED:
        "The replacement request could not be reopened.",
      VEHICLE_REOPEN_FAILED:
        "The replacement vehicle could not be reopened for review.",
    };

    const message =
      cause instanceof Error
        ? knownErrors[cause.message]
        : undefined;

    console.error(
      "[SaMi Runner vehicle resubmission] Failed.",
      cause instanceof Error
        ? cause.message
        : "Unknown database error.",
    );

    return errorResponse(
      message ||
        "Your corrected vehicle documents could not be submitted. Try again.",
      503,
    );
  } finally {
    client?.release();
  }
}
