
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import type { PoolClient } from "pg";

import { authenticateRunner } from "@/apps/runner/server/auth";
import { databasePool, query } from "@/apps/runner/server/db";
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
  "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";

const REQUIREMENT_KEY_PATTERN =
  /^[a-z0-9_-]{2,100}$/;

type StoredVehicleType =
  | "bicycle"
  | "motorcycle"
  | "car";

type SupportedDocument = {
  extension: "pdf" | "jpg" | "png" | "webp";
  contentType: string;
};

type VehicleRequirement = {
  requirement_key: string;
  category_key: string | null;
  document_type: string;
  is_required: boolean;
  requires_expiry: boolean;
};

type ParsedSubmission = {
  vehicleType: StoredVehicleType;
  vehicleModel: string | null;
  vehicleRegistration: string | null;
  uploads: Array<{
    requirementKey: string;
    storageKey: string;
    validUntil: string | null;
  }>;
};

type VerifiedUpload = {
  requirementKey: string;
  storageKey: string;
  validUntil: string | null;
  format: SupportedDocument;
  size: number;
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
/* VEHICLE VALIDATION                                                         */
/* -------------------------------------------------------------------------- */

function normalizeVehicleType(
  value: unknown,
): StoredVehicleType | null {
  if (typeof value !== "string") {
    return null;
  }

  switch (value.trim().toLowerCase()) {
    case "bike":
    case "bicycle":
      return "bicycle";

    case "motorbike":
    case "motorcycle":
      return "motorcycle";

    case "vehicle":
    case "car":
      return "car";

    default:
      return null;
  }
}

function compactRegistration(value: string): string {
  return value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function formatRegistration(
  value: string,
  vehicleType: StoredVehicleType,
): string {
  const compact = compactRegistration(value);

  if (vehicleType === "motorcycle") {
    return compact.length > 4
      ? `${compact.slice(0, 4)} ${compact.slice(4)}`
      : compact;
  }

  if (vehicleType === "car") {
    return compact.length > 3
      ? `${compact.slice(0, 3)} ${compact.slice(3)}`
      : compact;
  }

  return "";
}

function validRegistration(
  value: string,
  vehicleType: StoredVehicleType,
): boolean {
  const compact = compactRegistration(value);

  if (vehicleType === "motorcycle") {
    return /^KM[A-HJ-NP-Z]{2}[0-9]{3}[A-HJ-NP-Z]$/.test(
      compact,
    );
  }

  if (vehicleType === "car") {
    return /^K[A-HJ-NP-Z]{2}[0-9]{3}[A-HJ-NP-Z]$/.test(
      compact,
    );
  }

  return true;
}

function registrationError(
  vehicleType: StoredVehicleType,
): string {
  return vehicleType === "motorcycle"
    ? "Enter a valid Kenyan motorcycle registration number, for example KMFQ 314F."
    : "Enter a valid Kenyan vehicle registration number, for example KEA 123A.";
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

function isCurrentExpiryDate(value: string): boolean {
  return (
    isValidDateOnly(value) &&
    value >= todayInNairobi()
  );
}

/* -------------------------------------------------------------------------- */
/* FILE SIGNATURE VALIDATION                                                  */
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

/* -------------------------------------------------------------------------- */
/* STAGED STORAGE KEY VALIDATION                                              */
/* -------------------------------------------------------------------------- */

function validateStagedStorageKey(
  runnerId: string,
  storageKey: string,
  requirementKey: string,
): string | null {
  if (
    storageKey.length > 500 ||
    storageKey.includes("..") ||
    storageKey.includes("\\")
  ) {
    return null;
  }

  const pattern = new RegExp(
    `^runners/${runnerId}/vehicle-uploads/(${UUID_PATTERN})/(${REQUIREMENT_KEY_PATTERN.source.replace(/^\^|\$$/g, "")})/(${UUID_PATTERN})\\.(pdf|jpg|png|webp)$`,
    "i",
  );

  const match = pattern.exec(storageKey);

  if (!match) {
    return null;
  }

  if (
    match[2] !== requirementKey ||
    !/^[0-9a-f-]{36}$/i.test(match[1])
  ) {
    return null;
  }

  return match[1];
}

/* -------------------------------------------------------------------------- */
/* JSON SUBMISSION PARSING                                                    */
/* -------------------------------------------------------------------------- */

function parseSubmission(
  body: Record<string, unknown>,
  runnerId: string,
): ParsedSubmission {
  if (
    Object.prototype.hasOwnProperty.call(
      body,
      "requestId",
    )
  ) {
    throw new Error(
      "Use the vehicle document resubmission process for an existing request.",
    );
  }

  const vehicleType = normalizeVehicleType(
    body.vehicleType,
  );

  if (!vehicleType) {
    throw new Error(
      "Choose Bike, Motorbike or Vehicle.",
    );
  }

  const vehicleModel =
    typeof body.vehicleModel === "string"
      ? body.vehicleModel
          .trim()
          .replace(/\s+/g, " ")
          .slice(0, 120)
      : "";

  const rawRegistration =
    typeof body.vehicleRegistration === "string"
      ? body.vehicleRegistration
      : "";

  if (
    vehicleType !== "bicycle" &&
    vehicleModel.length < 2
  ) {
    throw new Error(
      "Enter your vehicle make and model.",
    );
  }

  if (
    vehicleType !== "bicycle" &&
    !validRegistration(rawRegistration, vehicleType)
  ) {
    throw new Error(
      registrationError(vehicleType),
    );
  }

  const documentsValue = body.documents;

  if (!Array.isArray(documentsValue)) {
    throw new Error(
      "The selected vehicle documents are invalid.",
    );
  }

  if (documentsValue.length > MAX_DOCUMENT_COUNT) {
    throw new Error(
      "You can submit up to 10 vehicle documents at a time.",
    );
  }

  const seenRequirementKeys = new Set<string>();
  const seenStorageKeys = new Set<string>();
  const uploads: ParsedSubmission["uploads"] = [];

  let uploadBatchId: string | null = null;

  for (const item of documentsValue) {
    if (!isRecord(item)) {
      throw new Error(
        "One of the selected vehicle documents is invalid.",
      );
    }

    const requirementKey =
      typeof item.requirementKey === "string"
        ? item.requirementKey.trim()
        : "";

    if (!REQUIREMENT_KEY_PATTERN.test(requirementKey)) {
      throw new Error(
        "One of the document requirement types is invalid.",
      );
    }

    if (seenRequirementKeys.has(requirementKey)) {
      throw new Error(
        "A vehicle document requirement has been selected more than once.",
      );
    }

    seenRequirementKeys.add(requirementKey);

    const storageKey =
      typeof item.storageKey === "string"
        ? item.storageKey.trim()
        : "";

    if (!storageKey) {
      throw new Error(
        "A vehicle document is missing its storage reference.",
      );
    }

    if (seenStorageKeys.has(storageKey)) {
      throw new Error(
        "The same vehicle document cannot be submitted more than once.",
      );
    }

    seenStorageKeys.add(storageKey);

    const batchId = validateStagedStorageKey(
      runnerId,
      storageKey,
      requirementKey,
    );

    if (!batchId) {
      throw new Error(
        "One of the vehicle document storage references is invalid.",
      );
    }

    if (uploadBatchId && uploadBatchId !== batchId) {
      throw new Error(
        "Documents from different upload sessions cannot be submitted together.",
      );
    }

    uploadBatchId = batchId;

    if (
      item.validUntil !== null &&
      typeof item.validUntil !== "string"
    ) {
      throw new Error(
        "Enter a valid vehicle document expiry date.",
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
    });
  }

  return {
    vehicleType,
    vehicleModel:
      vehicleType === "bicycle"
        ? null
        : vehicleModel,
    vehicleRegistration:
      vehicleType === "bicycle"
        ? null
        : formatRegistration(
            rawRegistration,
            vehicleType,
          ),
    uploads,
  };
}

/* -------------------------------------------------------------------------- */
/* VERIFY OBJECTS STORED IN R2                                                */
/* -------------------------------------------------------------------------- */

async function verifyStagedUploads(
  uploads: ParsedSubmission["uploads"],
): Promise<VerifiedUpload[]> {
  const verified: VerifiedUpload[] = [];

  for (const upload of uploads) {
    const metadata = await getR2ObjectMetadata(
      upload.storageKey,
    );

    const actualSize = metadata.contentLength;
    const actualContentType = metadata.contentType
      ?.split(";")[0]
      .trim()
      .toLowerCase();

    if (
      typeof actualSize !== "number" ||
      actualSize <= 0 ||
      actualSize > MAX_DOCUMENT_SIZE
    ) {
      throw new Error(
        "One of your uploaded vehicle documents is empty or exceeds the 10 MB limit.",
      );
    }

    if (!actualContentType) {
      throw new Error(
        "The type of one of your uploaded vehicle documents could not be verified.",
      );
    }

    const signature = await getR2ObjectPrefix(
      upload.storageKey,
      12,
    );

    const detectedFormat =
      detectDocumentFormat(signature);

    if (!detectedFormat) {
      throw new Error(
        "One of your uploaded documents is not a supported PDF, JPEG, PNG or WEBP file.",
      );
    }

    const extension = upload.storageKey
      .split(".")
      .pop()
      ?.toLowerCase();

    if (
      detectedFormat.extension !== extension ||
      detectedFormat.contentType !== actualContentType
    ) {
      throw new Error(
        "One of your uploaded documents does not match its declared file type.",
      );
    }

    verified.push({
      ...upload,
      format: detectedFormat,
      size: actualSize,
    });
  }

  return verified;
}

/* -------------------------------------------------------------------------- */
/* REQUIREMENT VALIDATION                                                     */
/* -------------------------------------------------------------------------- */

async function getRunnerCategories(
  runnerId: string,
): Promise<string[]> {
  const result = await query<{
    category_key: string;
  }>(
    `SELECT category_key
     FROM public.runner_account_service_categories
     WHERE runner_id = $1`,
    [runnerId],
  );

  return result.rows.map(
    (row) => row.category_key,
  );
}

async function getVehicleRequirements(
  runnerId: string,
  vehicleType: StoredVehicleType,
): Promise<VehicleRequirement[]> {
  const categoryKeys = await getRunnerCategories(
    runnerId,
  );

  if (categoryKeys.length === 0) {
    throw new Error(
      "RUNNER_SERVICE_CATEGORIES_MISSING",
    );
  }

  const result = await query<VehicleRequirement>(
    `SELECT
       requirement_key,
       category_key,
       document_type,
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
       requirement_key`,
    [
      vehicleType,
      categoryKeys,
    ],
  );

  return result.rows;
}

function validateRequiredDocuments(
  requirements: VehicleRequirement[],
  uploads: VerifiedUpload[],
  vehicleType: StoredVehicleType,
): string | null {
  const requiredRequirements =
    requirements.filter(
      (requirement) => requirement.is_required,
    );

  if (
    vehicleType !== "bicycle" &&
    requiredRequirements.length === 0
  ) {
    return "VEHICLE_REQUIREMENTS_NOT_CONFIGURED";
  }

  const requirementMap = new Map(
    requirements.map((requirement) => [
      requirement.requirement_key,
      requirement,
    ]),
  );

  for (const upload of uploads) {
    if (!requirementMap.has(upload.requirementKey)) {
      return "VEHICLE_REQUIREMENT_NOT_ALLOWED";
    }
  }

  const uploadedKeys = new Set(
    uploads.map((upload) => upload.requirementKey),
  );

  const missingRequirement =
    requiredRequirements.find(
      (requirement) =>
        !uploadedKeys.has(requirement.requirement_key),
    );

  if (missingRequirement) {
    return "VEHICLE_REQUIRED_DOCUMENT_MISSING";
  }

  for (const upload of uploads) {
    const requirement = requirementMap.get(
      upload.requirementKey,
    );

    if (!requirement) {
      continue;
    }

    if (
      requirement.requires_expiry &&
      !upload.validUntil
    ) {
      return `VEHICLE_EXPIRY_REQUIRED:${requirement.document_type}`;
    }

    if (
      requirement.requires_expiry &&
      upload.validUntil &&
      !isCurrentExpiryDate(upload.validUntil)
    ) {
      return "VEHICLE_EXPIRY_INVALID";
    }

    if (
      !requirement.requires_expiry &&
      upload.validUntil
    ) {
      return "VEHICLE_EXPIRY_NOT_ALLOWED";
    }
  }

  return null;
}

/* -------------------------------------------------------------------------- */
/* SAFE CLEANUP OF UNREFERENCED STAGED FILES                                  */
/* -------------------------------------------------------------------------- */

/**
 * Deletes only staged objects that are not referenced by a saved
 * verification document. This prevents a retry from deleting a file
 * that was already committed by an earlier successful request.
 */
async function cleanupUnreferencedUploads(
  storageKeys: string[],
): Promise<void> {
  if (storageKeys.length === 0) {
    return;
  }

  try {
    const referencedResult = await query<{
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
            "[SaMi Runner vehicle change] Staged R2 cleanup failed.",
            cause instanceof Error
              ? cause.message
              : "Unknown storage error.",
          );
        }),
      ),
    );
  } catch (cause) {
    console.error(
      "[SaMi Runner vehicle change] Could not check staged R2 references.",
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
/* SUBMIT VEHICLE REPLACEMENT                                                 */
/* -------------------------------------------------------------------------- */

export async function POST(request: Request) {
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
      "This Runner account cannot submit a vehicle replacement.",
      403,
    );
  }

  if (auth.runner.verification_status !== "approved") {
    return errorResponse(
      "Only approved Runners can submit a vehicle replacement.",
      403,
    );
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return errorResponse(
      "Your vehicle details and document references could not be read.",
    );
  }

  if (!isRecord(body)) {
    return errorResponse(
      "Your vehicle submission is invalid.",
    );
  }

  let parsed: ParsedSubmission;

  try {
    parsed = parseSubmission(
      body,
      auth.runner.id,
    );
  } catch (cause) {
    return errorResponse(
      cause instanceof Error
        ? cause.message
        : "Check your vehicle details and selected documents.",
    );
  }

  const stagedStorageKeys = parsed.uploads.map(
    (upload) => upload.storageKey,
  );

  let verifiedUploads: VerifiedUpload[];

  try {
    verifiedUploads = await verifyStagedUploads(
      parsed.uploads,
    );
  } catch (cause) {
    await cleanupUnreferencedUploads(
      stagedStorageKeys,
    );

    console.error(
      "[SaMi Runner vehicle change] R2 object verification failed.",
      cause instanceof Error
        ? cause.message
        : "Unknown storage error.",
    );

    return errorResponse(
      cause instanceof Error &&
      !cause.message.includes("Unknown")
        ? cause.message
        : "One or more vehicle documents could not be verified in storage. Upload them again.",
      415,
    );
  }

  let requirements: VehicleRequirement[];

  try {
    requirements = await getVehicleRequirements(
      auth.runner.id,
      parsed.vehicleType,
    );
  } catch (cause) {
    await cleanupUnreferencedUploads(
      stagedStorageKeys,
    );

    if (
      cause instanceof Error &&
      cause.message === "RUNNER_SERVICE_CATEGORIES_MISSING"
    ) {
      return errorResponse(
        "Your Runner service details could not be verified. Contact SaMi Support.",
        409,
      );
    }

    console.error(
      "[SaMi Runner vehicle change] Requirements lookup failed.",
      cause instanceof Error
        ? cause.message
        : "Unknown error.",
    );

    return errorResponse(
      "Your vehicle document requirements could not be verified. Please try again.",
      503,
    );
  }

  const requirementError = validateRequiredDocuments(
    requirements,
    verifiedUploads,
    parsed.vehicleType,
  );

  if (requirementError) {
    await cleanupUnreferencedUploads(
      stagedStorageKeys,
    );

    if (
      requirementError ===
      "VEHICLE_REQUIREMENTS_NOT_CONFIGURED"
    ) {
      return errorResponse(
        "Your vehicle document checklist could not be verified. Please try again later.",
        503,
      );
    }

    if (
      requirementError ===
      "VEHICLE_REQUIREMENT_NOT_ALLOWED"
    ) {
      return errorResponse(
        "One or more selected documents do not match your replacement vehicle requirements.",
        403,
      );
    }

    if (
      requirementError ===
      "VEHICLE_REQUIRED_DOCUMENT_MISSING"
    ) {
      return errorResponse(
        "Upload all required documents for your replacement vehicle before submitting.",
        400,
      );
    }

    if (
      requirementError.startsWith(
        "VEHICLE_EXPIRY_REQUIRED:",
      )
    ) {
      const documentType =
        requirementError.split(":")[1] || "document";

      return errorResponse(
        `Enter the expiry date for ${documentType.replace(/_/g, " ")}.`,
        400,
      );
    }

    if (
      requirementError === "VEHICLE_EXPIRY_INVALID"
    ) {
      return errorResponse(
        "One of your vehicle documents has an expired or invalid expiry date.",
        400,
      );
    }

    if (
      requirementError === "VEHICLE_EXPIRY_NOT_ALLOWED"
    ) {
      return errorResponse(
        "An expiry date was provided for a document that does not require one.",
        400,
      );
    }

    return errorResponse(
      "Your vehicle documents could not be validated.",
      400,
    );
  }

  const requirementMap = new Map(
    requirements.map((requirement) => [
      requirement.requirement_key,
      requirement,
    ]),
  );

  let client: PoolClient | null = null;
  let transactionStarted = false;

  try {
    client = await databasePool().connect();

    await client.query("BEGIN");
    transactionStarted = true;

    // Serialize replacement submissions for this Runner account.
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
      ["suspended", "closed"].includes(
        account.account_status,
      )
    ) {
      return await rejectTransaction(
        client,
        transactionStarted,
        stagedStorageKeys,
        "This Runner account cannot submit a vehicle replacement.",
        403,
      );
    }

    if (account.verification_status !== "approved") {
      return await rejectTransaction(
        client,
        transactionStarted,
        stagedStorageKeys,
        "Only approved Runners can submit a vehicle replacement.",
        403,
      );
    }

    // A Runner must finish any active errand first.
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
        "Finish your current errand before submitting a vehicle replacement.",
        409,
      );
    }

    // Preserve the existing approved active vehicle while this
    // replacement is pending review.
    const activeVehicleResult = await client.query<{
      id: string;
    }>(
      `SELECT id
       FROM public.runner_vehicles
       WHERE runner_id = $1
         AND is_active = true
         AND status = 'approved'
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

    // Prevent simultaneous unresolved replacement requests.
    const existingRequestResult = await client.query<{
      id: string;
      status: string;
    }>(
      `SELECT id, status
       FROM public.runner_vehicle_change_requests
       WHERE runner_id = $1
         AND status IN (
           'pending_review',
           'changes_required'
         )
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [auth.runner.id],
    );

    const existingRequest = existingRequestResult.rows[0];

    if (existingRequest) {
      return await rejectTransaction(
        client,
        transactionStarted,
        stagedStorageKeys,
        existingRequest.status === "changes_required"
          ? "Your previous vehicle replacement requires attention. Resolve that request before submitting another replacement."
          : "You already have a vehicle replacement awaiting review.",
        409,
      );
    }

    // Historical inactive registrations belonging to other Runners
    // do not reserve a registration forever. An inactive vehicle
    // belonging to this Runner must still use Reactivate.
    if (parsed.vehicleRegistration) {
      const compactPlate = compactRegistration(
        parsed.vehicleRegistration,
      );

      const duplicateResult = await client.query<{
        runner_id: string;
        status: string;
      }>(
        `SELECT runner_id, status
         FROM public.runner_vehicles
         WHERE regexp_replace(
           upper(btrim(vehicle_registration)),
           '[^A-Z0-9]',
           '',
           'g'
         ) = $1
           AND status <> 'rejected'
           AND (
             status IN (
               'pending_review',
               'changes_required',
               'approved'
             )
             OR runner_id = $2
           )
         LIMIT 1`,
        [
          compactPlate,
          auth.runner.id,
        ],
      );

      const duplicate = duplicateResult.rows[0];

      if (duplicate) {
        return await rejectTransaction(
          client,
          transactionStarted,
          stagedStorageKeys,
          duplicate.runner_id === auth.runner.id
            ? duplicate.status === "inactive"
              ? "This vehicle is already saved in your vehicle list. Use the Reactivate option instead of registering it again."
              : "This vehicle is already recorded in your SaMi Runner account."
            : "This vehicle registration is already registered to another SaMi Runner.",
          409,
        );
      }
    }

    // Create the replacement as pending and inactive.
    // The current approved active vehicle is not modified.
    const vehicleResult = await client.query<{
      id: string;
    }>(
      `INSERT INTO public.runner_vehicles (
         runner_id,
         vehicle_type,
         vehicle_model,
         vehicle_registration,
         status,
         is_active
       )
       VALUES ($1, $2, $3, $4, 'pending_review', false)
       RETURNING id`,
      [
        auth.runner.id,
        parsed.vehicleType,
        parsed.vehicleModel,
        parsed.vehicleRegistration,
      ],
    );

    const vehicleId = vehicleResult.rows[0]?.id;

    if (!vehicleId) {
      throw new Error(
        "RUNNER_VEHICLE_CREATE_FAILED",
      );
    }

    // Create the linked replacement review request.
    const requestResult = await client.query<{
      id: string;
    }>(
      `INSERT INTO public.runner_vehicle_change_requests (
         runner_id,
         vehicle_id,
         vehicle_type,
         vehicle_model,
         vehicle_registration,
         status
       )
       VALUES ($1, $2, $3, $4, $5, 'pending_review')
       RETURNING id`,
      [
        auth.runner.id,
        vehicleId,
        parsed.vehicleType,
        parsed.vehicleModel,
        parsed.vehicleRegistration,
      ],
    );

    const changeRequestId = requestResult.rows[0]?.id;

    if (!changeRequestId) {
      throw new Error(
        "RUNNER_VEHICLE_CHANGE_REQUEST_CREATE_FAILED",
      );
    }

    // The files are already in R2. Save only their verified keys
    // and metadata in the database.
    const savedDocuments: Array<{
      id: string;
      requirementKey: string;
      reviewStatus: string;
      validUntil: string | null;
    }> = [];

    for (const upload of verifiedUploads) {
      const requirement = requirementMap.get(
        upload.requirementKey,
      );

      if (!requirement) {
        throw new Error(
          "RUNNER_VEHICLE_REQUIREMENT_NOT_FOUND",
        );
      }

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
          upload.storageKey,
          requirement.category_key,
          requirement.requirement_key,
          upload.validUntil,
          vehicleId,
          changeRequestId,
        ],
      );

      const savedDocument = documentResult.rows[0];

      if (!savedDocument) {
        throw new Error(
          "RUNNER_VEHICLE_DOCUMENT_CREATE_FAILED",
        );
      }

      savedDocuments.push({
        id: savedDocument.id,
        requirementKey: requirement.requirement_key,
        reviewStatus: savedDocument.review_status,
        validUntil: savedDocument.valid_until,
      });
    }

    await client.query("COMMIT");
    transactionStarted = false;

    return response({
      ok: true,
      message:
        "Your replacement vehicle and documents have been submitted for review. Your current approved vehicle remains active.",
      requestId: changeRequestId,
      vehicleId,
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
        "This vehicle registration or replacement request is already recorded.",
        409,
      );
    }

    console.error(
      "[SaMi Runner vehicle change] Submission failed.",
      cause instanceof Error
        ? cause.message
        : "Unknown database error.",
    );

    return errorResponse(
      "Your vehicle replacement could not be submitted. Please try again.",
      503,
    );
  } finally {
    client?.release();
  }
}
