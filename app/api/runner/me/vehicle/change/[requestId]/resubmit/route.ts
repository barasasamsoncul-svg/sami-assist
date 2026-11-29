
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import type { PoolClient } from "pg";

import { authenticateRunner } from "@/apps/runner/server/auth";
import { databasePool } from "@/apps/runner/server/db";
import { errorResponse } from "@/apps/runner/server/http";
import {
  deleteR2Object,
  uploadR2Object,
} from "@/lib/storage/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MAX_DOCUMENT_SIZE = 10 * 1024 * 1024;
const MAX_DOCUMENT_COUNT = 10;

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

type PreparedUpload = {
  requirementKey: string;
  file: File;
  bytes: Uint8Array;
  format: SupportedDocument;
  validUntil: string | null;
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

function isCurrentExpiryDate(value: string | null): boolean {
  return Boolean(
    value &&
    isValidDateOnly(value) &&
    value >= todayInNairobi(),
  );
}

function isFileValue(
  value: FormDataEntryValue | null,
): value is File {
  return (
    typeof File !== "undefined" &&
    value instanceof File
  );
}

function detectDocumentFormat(
  bytes: Uint8Array,
): SupportedDocument | null {
  if (
    bytes.length >= 5 &&
    String.fromCharCode(...bytes.subarray(0, 5)) === "%PDF-"
  ) {
    return {
      extension: "pdf",
      contentType: "application/pdf",
    };
  }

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

async function prepareUploads(
  formData: FormData,
): Promise<PreparedUpload[]> {
  const requirementValues =
    formData.getAll("requirementKey");

  const fileValues = formData.getAll("file");
  const expiryValues = formData.getAll("validUntil");

  if (fileValues.length === 0) {
    throw new Error(
      "Select at least one corrected vehicle document.",
    );
  }

  if (
    requirementValues.length !== fileValues.length
  ) {
    throw new Error(
      "Each uploaded document must have a matching document type.",
    );
  }

  if (
    expiryValues.length !== 0 &&
    expiryValues.length !== fileValues.length
  ) {
    throw new Error(
      "Each uploaded document must have a matching expiry-date entry.",
    );
  }

  if (fileValues.length > MAX_DOCUMENT_COUNT) {
    throw new Error(
      "You can upload up to 10 vehicle documents at a time.",
    );
  }

  const seenKeys = new Set<string>();
  const uploads: PreparedUpload[] = [];

  for (let index = 0; index < fileValues.length; index += 1) {
    const keyValue = requirementValues[index];

    if (
      typeof keyValue !== "string" ||
      !/^[a-z0-9_-]{2,100}$/.test(keyValue.trim())
    ) {
      throw new Error(
        "One of the vehicle document types is invalid.",
      );
    }

    const requirementKey = keyValue.trim();

    if (seenKeys.has(requirementKey)) {
      throw new Error(
        "A document type has been selected more than once.",
      );
    }

    seenKeys.add(requirementKey);

    const fileValue = fileValues[index];

    if (!isFileValue(fileValue)) {
      throw new Error(
        "Select a valid file for every corrected document.",
      );
    }

    if (
      fileValue.size <= 0 ||
      fileValue.size > MAX_DOCUMENT_SIZE
    ) {
      throw new Error(
        "Each document must be larger than 0 bytes and no larger than 10 MB.",
      );
    }

    const bytes = new Uint8Array(
      await fileValue.arrayBuffer(),
    );

    if (
      bytes.length === 0 ||
      bytes.length > MAX_DOCUMENT_SIZE
    ) {
      throw new Error(
        "One of the selected documents is empty or exceeds the 10 MB limit.",
      );
    }

    const format = detectDocumentFormat(bytes);

    if (!format) {
      throw new Error(
        "Unsupported document format. Upload PDF, JPEG, PNG or WEBP.",
      );
    }

    const expiryValue =
      expiryValues.length > 0
        ? expiryValues[index]
        : null;

    if (
      expiryValue !== null &&
      typeof expiryValue !== "string"
    ) {
      throw new Error(
        "Enter a valid document expiry date.",
      );
    }

    const validUntil =
      typeof expiryValue === "string"
        ? expiryValue.trim() || null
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
      file: fileValue,
      bytes,
      format,
      validUntil,
    });
  }

  return uploads;
}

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
    ["suspended", "closed"].includes(
      auth.runner.account_status,
    )
  ) {
    return errorResponse(
      "This Runner account cannot resubmit vehicle documents.",
      403,
    );
  }

  if (auth.runner.verification_status !== "approved") {
    return errorResponse(
      "Only approved Runners can resubmit vehicle documents.",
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

  let formData: FormData;

  try {
    formData = await request.formData();
  } catch {
    return errorResponse(
      "Your corrected vehicle documents could not be read.",
    );
  }

  let preparedUploads: PreparedUpload[];

  try {
    preparedUploads = await prepareUploads(formData);
  } catch (cause) {
    return errorResponse(
      cause instanceof Error
        ? cause.message
        : "Check your corrected vehicle documents.",
      415,
    );
  }

  let client: PoolClient | null = null;
  let transactionStarted = false;

  const uploadedStorageKeys: string[] = [];

  try {
    client = await databasePool().connect();

    await client.query("BEGIN");
    transactionStarted = true;

    // Lock the Runner account first.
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
      throw new Error("RUNNER_ACCOUNT_NOT_FOUND");
    }

    if (
      account.account_status !== "active" ||
      account.verification_status !== "approved"
    ) {
      return responseAfterRollback(
        client,
        () =>
          errorResponse(
            "Vehicle resubmission is available only to active, approved Runners.",
            403,
          ),
        transactionStarted,
      );
    }

    // The Runner must not be resubmitting documents while
    // an errand is actively assigned to them.
    const activeJobResult = await client.query<{ id: string }>(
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
      return responseAfterRollback(
        client,
        () =>
          errorResponse(
            "Finish your current errand before resubmitting vehicle documents.",
            409,
          ),
        transactionStarted,
      );
    }

    // Lock the existing request. A new request is not created.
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
        [requestId, auth.runner.id],
      );

    const replacement = requestResult.rows[0];

    if (!replacement) {
      return responseAfterRollback(
        client,
        () =>
          errorResponse(
            "Vehicle replacement request was not found.",
            404,
          ),
        transactionStarted,
      );
    }

    if (replacement.status !== "changes_required") {
      return responseAfterRollback(
        client,
        () =>
          errorResponse(
            "This replacement request is not awaiting corrected documents.",
            409,
          ),
        transactionStarted,
      );
    }

    if (!replacement.vehicle_id) {
      throw new Error("REPLACEMENT_VEHICLE_NOT_LINKED");
    }

    // The replacement vehicle must still belong to this Runner
    // and remain inactive while awaiting review.
    const vehicleResult = await client.query<VehicleRow>(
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
      throw new Error("REPLACEMENT_VEHICLE_NOT_RESUBMITTABLE");
    }

    // Keep the original active vehicle intact.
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
      return responseAfterRollback(
        client,
        () =>
          errorResponse(
            "Your current approved vehicle could not be verified. Contact SaMi Support.",
            409,
          ),
        transactionStarted,
      );
    }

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
      throw new Error("RUNNER_SERVICE_CATEGORIES_MISSING");
    }

    // Retrieve the exact configured checklist for this vehicle.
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

    const requirementMap = new Map(
      requirementsResult.rows.map((item) => [
        item.requirement_key,
        item,
      ]),
    );

    if (
      vehicle.vehicle_type !== "bicycle" &&
      !requirementsResult.rows.some(
        (item) => item.is_required,
      )
    ) {
      throw new Error("VEHICLE_REQUIREMENTS_NOT_CONFIGURED");
    }

    for (const upload of preparedUploads) {
      const requirement = requirementMap.get(
        upload.requirementKey,
      );

      if (!requirement) {
        return responseAfterRollback(
          client,
          () =>
            errorResponse(
              "One or more selected documents do not match this vehicle's document requirements.",
              403,
            ),
          transactionStarted,
        );
      }

      if (
        requirement.requires_expiry &&
        !upload.validUntil
      ) {
        return responseAfterRollback(
          client,
          () =>
            errorResponse(
              `Enter the expiry date for ${requirement.title}.`,
              400,
            ),
          transactionStarted,
        );
      }

      if (
        !requirement.requires_expiry &&
        upload.validUntil
      ) {
        return responseAfterRollback(
          client,
          () =>
            errorResponse(
              `An expiry date is not required for ${requirement.title}.`,
              400,
            ),
          transactionStarted,
        );
      }
    }

    // Determine the latest existing document for every requirement.
    // Corrected submissions will supersede earlier rejected versions.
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
    for (const requirement of requirementsResult.rows) {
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
        return responseAfterRollback(
          client,
          () =>
            errorResponse(
              `Submit a corrected ${requirement.title} before resubmitting.`,
              400,
            ),
          transactionStarted,
        );
      }
    }

    // Upload new files against the original vehicle and request.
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
        throw new Error("VEHICLE_REQUIREMENT_NOT_FOUND");
      }

      const storageKey =
        `runners/${auth.runner.id}/vehicles/${vehicle.id}/` +
        `${requirement.requirement_key}/` +
        `${randomUUID()}.${upload.format.extension}`;

      await uploadR2Object({
        key: storageKey,
        bytes: upload.bytes,
        contentType: upload.format.contentType,
      });

      uploadedStorageKeys.push(storageKey);

      const documentResult = await client.query<{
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
          storageKey,
          requirement.category_key,
          requirement.requirement_key,
          upload.validUntil,
          vehicle.id,
          requestId,
        ],
      );

      const savedDocument = documentResult.rows[0];

      if (!savedDocument) {
        throw new Error("VEHICLE_DOCUMENT_CREATE_FAILED");
      }

      savedDocuments.push({
        id: savedDocument.id,
        requirementKey: requirement.requirement_key,
        reviewStatus: savedDocument.review_status,
        validUntil: savedDocument.valid_until,
      });
    }

    // Reopen the original request for Admin review.
    const updatedRequest = await client.query<{ id: string }>(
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
      [requestId, auth.runner.id],
    );

    if (!updatedRequest.rows[0]) {
      throw new Error("VEHICLE_REQUEST_REOPEN_FAILED");
    }

    await client.query(
      `UPDATE public.runner_vehicles
       SET
         status = 'pending_review',
         updated_at = now()
       WHERE id = $1
         AND runner_id = $2
         AND status = 'changes_required'
         AND is_active = false`,
      [vehicle.id, auth.runner.id],
    );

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
    if (client && transactionStarted) {
      await client.query("ROLLBACK").catch(
        () => undefined,
      );

      transactionStarted = false;
    }

    // Remove newly uploaded files if the database transaction fails.
    await Promise.all(
      uploadedStorageKeys.map((key) =>
        deleteR2Object(key).catch((cleanupCause) => {
          console.error(
            "[SaMi Runner vehicle resubmission] R2 cleanup failed.",
            cleanupCause instanceof Error
              ? cleanupCause.message
              : "Unknown storage error.",
          );
        }),
      ),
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
      RUNNER_ACCOUNT_NOT_FOUND:
        "Runner account not found.",
      REPLACEMENT_VEHICLE_NOT_LINKED:
        "The replacement vehicle is not linked to this request.",
      REPLACEMENT_VEHICLE_NOT_RESUBMITTABLE:
        "This replacement vehicle is no longer awaiting corrections.",
      RUNNER_SERVICE_CATEGORIES_MISSING:
        "Your Runner service details could not be verified.",
      VEHICLE_REQUIREMENTS_NOT_CONFIGURED:
        "The required vehicle document checklist could not be verified.",
      VEHICLE_REQUIREMENT_NOT_FOUND:
        "A vehicle document requirement could not be verified.",
      VEHICLE_DOCUMENT_CREATE_FAILED:
        "A corrected document could not be saved.",
      VEHICLE_REQUEST_REOPEN_FAILED:
        "The replacement request could not be reopened.",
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

// Ensures early validation returns release the transaction safely.
async function responseAfterRollback(
  client: PoolClient,
  createResponse: () => Response,
  transactionStarted: boolean,
): Promise<Response> {
  if (transactionStarted) {
    await client.query("ROLLBACK").catch(
      () => undefined,
    );
  }

  return createResponse();
}
