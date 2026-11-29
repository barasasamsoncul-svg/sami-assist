
import { fetch as expoFetch } from "expo/fetch";
import { File as ExpoFile } from "expo-file-system";

import {
  apiRequest,
} from "@/api";

import type {
  RunnerDocumentFile,
  RunnerDocumentReviewStatus,
  RunnerVehicleType,
} from "@/api";

const VEHICLE_MANAGEMENT_PATH = "/api/runner/me/vehicle";
const VEHICLE_CHANGE_PATH = "/api/runner/me/vehicle/change";
const VEHICLE_UPLOAD_URL_PATH =
  `${VEHICLE_CHANGE_PATH}/upload-url`;
const VEHICLE_REACTIVATE_PATH =
  "/api/runner/me/vehicle/reactivate";

const MAX_DOCUMENT_SIZE = 10 * 1024 * 1024;
const MAX_DOCUMENT_COUNT = 10;

/* -------------------------------------------------------------------------- */
/* VEHICLE TYPES                                                              */
/* -------------------------------------------------------------------------- */

export type RunnerVehicleDocument = {
  id: string;
  vehicleId: string | null;
  documentType: string;
  requirementKey: string | null;
  reviewStatus: RunnerDocumentReviewStatus | string;
  rejectionReason: string | null;
  submittedAt: string;
  reviewedAt: string | null;
  validUntil: string | null;
};

export type RunnerManagedVehicle = {
  id: string;
  vehicleType: RunnerVehicleType | string;
  storedVehicleType: string;
  vehicleLabel: string;
  vehicleModel: string | null;
  vehicleRegistration: string | null;
  status: string;
  isActive: boolean;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  documents: RunnerVehicleDocument[];
  canReactivate: boolean;
  reactivationBlockReason: string | null;
};

export type RunnerVehicleRequirement = {
  key: string;
  categoryKey: string | null;
  vehicleType: string;
  storedVehicleType: string;
  documentType: string;
  title: string;
  instructions: string;
  required: boolean;
  requiresExpiry: boolean;
  displayOrder: number;
};

export type RunnerVehicleReplacementRequest = {
  id: string;
  vehicleId: string | null;
  vehicleType: string;
  storedVehicleType: string;
  vehicleLabel: string;
  vehicleModel: string | null;
  vehicleRegistration: string | null;
  status: string;
  reviewReason: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
  documents: RunnerVehicleDocument[];
};

export type RunnerVehicleManagementData = {
  ok: boolean;

  runner: {
    id: string;
    accountStatus: string;
    verificationStatus: string;
    serviceArea: string | null;
    selectedCategories: string[];
  };

  activeVehicle: RunnerManagedVehicle | null;
  savedVehicles: RunnerManagedVehicle[];
  pendingReplacement: RunnerVehicleReplacementRequest | null;
  replacementRequests: RunnerVehicleReplacementRequest[];
  replacementRequirements: RunnerVehicleRequirement[];

  replacementEligibility: {
    canSubmit: boolean;
    hasActiveVehicle: boolean;
    hasOpenReplacement: boolean;
    hasActiveErrand: boolean;
    activeErrandStatus: string | null;
    blockReason: string | null;
  };

  reactivationEligibility: {
    hasActiveErrand: boolean;
    activeErrandStatus: string | null;
    eligibleVehicleIds: string[];
  };
};

/* -------------------------------------------------------------------------- */
/* VEHICLE SUBMISSION TYPES                                                   */
/* -------------------------------------------------------------------------- */

export type RunnerVehicleChangeInput = {
  vehicleType: RunnerVehicleType;
  vehicleModel?: string | null;
  vehicleRegistration?: string | null;

  documents: Array<{
    requirementKey: string;
    file: RunnerDocumentFile;
    validUntil?: string | null;
  }>;
};

export type RunnerVehicleChangeResult = {
  ok: boolean;
  message: string;
  requestId: string;
  vehicleId: string;
  vehicleStatus: "pending_review";
  vehicleIsActive: false;

  documents: Array<{
    id: string;
    requirementKey: string;
    reviewStatus: RunnerDocumentReviewStatus | string;
    validUntil: string | null;
  }>;
};

/* -------------------------------------------------------------------------- */
/* VEHICLE DOCUMENT RESUBMISSION TYPES                                        */
/* -------------------------------------------------------------------------- */

export type RunnerVehicleResubmissionInput = {
  documents: Array<{
    requirementKey: string;
    file: RunnerDocumentFile;
    validUntil?: string | null;
  }>;
};

export type RunnerVehicleResubmissionResult = {
  ok: boolean;
  message: string;
  requestId: string;
  vehicleId: string;
  vehicleStatus: "pending_review";
  vehicleIsActive: false;

  documents: Array<{
    id: string;
    requirementKey: string;
    reviewStatus: RunnerDocumentReviewStatus | string;
    validUntil: string | null;
  }>;
};

/* -------------------------------------------------------------------------- */
/* VEHICLE REACTIVATION TYPES                                                 */
/* -------------------------------------------------------------------------- */

export type RunnerVehicleReactivationResult = {
  ok: boolean;
  message: string;

  activeVehicle: {
    id: string;
    vehicleType: string;
    vehicleModel: string | null;
    vehicleRegistration: string | null;
    status: "approved";
    isActive: true;
  };

  previousVehicleId: string | null;
};

/* -------------------------------------------------------------------------- */
/* GENERAL VALIDATION                                                         */
/* -------------------------------------------------------------------------- */

function isRecord(
  value: unknown,
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function isRequirementKey(value: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{0,79}$/.test(value);
}

function getResponseError(
  payload: unknown,
  fallback: string,
): string {
  if (
    isRecord(payload) &&
    typeof payload.error === "string"
  ) {
    return payload.error;
  }

  return fallback;
}

/* -------------------------------------------------------------------------- */
/* DATE VALIDATION                                                            */
/* -------------------------------------------------------------------------- */

function isValidDateOnly(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);

  if (!match) {
    return false;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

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
/* VEHICLE RESPONSE VALIDATION                                                */
/* -------------------------------------------------------------------------- */

function assertVehicleManagementResponse(
  value: unknown,
): asserts value is RunnerVehicleManagementData {
  if (!isRecord(value) || value.ok !== true) {
    throw new Error(
      "The Runner server returned an invalid vehicle response.",
    );
  }

  if (
    !isRecord(value.runner) ||
    typeof value.runner.id !== "string" ||
    typeof value.runner.accountStatus !== "string" ||
    typeof value.runner.verificationStatus !== "string" ||
    !Array.isArray(value.runner.selectedCategories) ||
    !Array.isArray(value.savedVehicles) ||
    !Array.isArray(value.replacementRequests) ||
    !Array.isArray(value.replacementRequirements) ||
    !isRecord(value.replacementEligibility) ||
    !isRecord(value.reactivationEligibility)
  ) {
    throw new Error(
      "The Runner server returned incomplete vehicle information. Refresh and try again.",
    );
  }

  if (
    typeof value.replacementEligibility.canSubmit !== "boolean" ||
    typeof value.replacementEligibility.hasActiveVehicle !== "boolean" ||
    typeof value.replacementEligibility.hasOpenReplacement !== "boolean" ||
    typeof value.replacementEligibility.hasActiveErrand !== "boolean" ||
    typeof value.reactivationEligibility.hasActiveErrand !== "boolean" ||
    !Array.isArray(value.reactivationEligibility.eligibleVehicleIds)
  ) {
    throw new Error(
      "The Runner server returned incomplete vehicle eligibility information. Refresh and try again.",
    );
  }

  if (
    value.activeVehicle !== null &&
    !isRecord(value.activeVehicle)
  ) {
    throw new Error(
      "The Runner server returned an invalid active vehicle.",
    );
  }

  if (
    value.pendingReplacement !== null &&
    !isRecord(value.pendingReplacement)
  ) {
    throw new Error(
      "The Runner server returned an invalid replacement request.",
    );
  }
}

/* -------------------------------------------------------------------------- */
/* DIRECT-TO-R2 DOCUMENT PREPARATION                                          */
/* -------------------------------------------------------------------------- */

type SupportedDocumentContentType =
  | "application/pdf"
  | "image/jpeg"
  | "image/png"
  | "image/webp";

type PreparedVehicleDocument = {
  requirementKey: string;
  nativeFile: ExpoFile;
  contentType: SupportedDocumentContentType;
  size: number;
  validUntil: string | null;
};

type VehicleUploadUrl = {
  requirementKey: string;
  storageKey: string;
  uploadUrl: string;
  headers: Record<string, string>;
};

type FinalVehicleDocument = {
  requirementKey: string;
  storageKey: string;
  validUntil: string | null;
};

function contentTypeFromExtension(
  filename: string,
): SupportedDocumentContentType | null {
  const extension =
    filename.split(".").pop()?.trim().toLowerCase();

  switch (extension) {
    case "pdf":
      return "application/pdf";

    case "jpg":
    case "jpeg":
      return "image/jpeg";

    case "png":
      return "image/png";

    case "webp":
      return "image/webp";

    default:
      return null;
  }
}

function normalizeContentType(
  value: string,
): SupportedDocumentContentType | null {
  const contentType = value
    .split(";")[0]
    .trim()
    .toLowerCase();

  switch (contentType) {
    case "application/pdf":
    case "application/x-pdf":
      return "application/pdf";

    case "image/jpeg":
    case "image/jpg":
      return "image/jpeg";

    case "image/png":
      return "image/png";

    case "image/webp":
      return "image/webp";

    default:
      return null;
  }
}

function prepareVehicleDocument(
  document: {
    requirementKey: string;
    file: RunnerDocumentFile;
    validUntil?: string | null;
  },
): PreparedVehicleDocument {
  const requirementKey =
    document.requirementKey.trim();

  if (!isRequirementKey(requirementKey)) {
    throw new Error(
      "A vehicle document has an invalid requirement type.",
    );
  }

  if (!document.file?.uri?.trim()) {
    throw new Error(
      "Select a file for each vehicle document.",
    );
  }

  let nativeFile: ExpoFile;

  try {
    nativeFile = new ExpoFile(document.file.uri);
  } catch {
    throw new Error(
      "The selected document could not be opened. Select it again.",
    );
  }

  if (!nativeFile.exists) {
    throw new Error(
      "The selected document is no longer available. Select it again.",
    );
  }

  if (
    nativeFile.size <= 0 ||
    nativeFile.size > MAX_DOCUMENT_SIZE
  ) {
    throw new Error(
      "Each vehicle document must be larger than 0 bytes and no larger than 10 MB.",
    );
  }

  const contentType =
    normalizeContentType(document.file.mimeType || "") ??
    normalizeContentType(nativeFile.type || "") ??
    contentTypeFromExtension(
      nativeFile.name || document.file.name || "",
    );

  if (!contentType) {
    throw new Error(
      "Unsupported document format. Upload PDF, JPEG, PNG or WEBP.",
    );
  }

  const rawValidUntil =
    document.validUntil?.trim() ?? "";

  if (
    rawValidUntil &&
    !isValidDateOnly(rawValidUntil)
  ) {
    throw new Error(
      "Enter document expiry dates in YYYY-MM-DD format.",
    );
  }

  if (
    rawValidUntil &&
    !isCurrentExpiryDate(rawValidUntil)
  ) {
    throw new Error(
      "A vehicle document expiry date cannot be in the past.",
    );
  }

  return {
    requirementKey,
    nativeFile,
    contentType,
    size: nativeFile.size,
    validUntil: rawValidUntil || null,
  };
}

function prepareVehicleDocuments(
  documents: Array<{
    requirementKey: string;
    file: RunnerDocumentFile;
    validUntil?: string | null;
  }>,
  options: {
    allowEmpty: boolean;
  },
): PreparedVehicleDocument[] {
  if (
    !Array.isArray(documents) ||
    documents.length > MAX_DOCUMENT_COUNT ||
    (!options.allowEmpty && documents.length === 0)
  ) {
    throw new Error(
      options.allowEmpty
        ? "You can upload up to 10 vehicle documents at a time."
        : "Select between 1 and 10 corrected vehicle documents.",
    );
  }

  const seenRequirements = new Set<string>();

  return documents.map((document) => {
    const prepared = prepareVehicleDocument(document);

    if (seenRequirements.has(prepared.requirementKey)) {
      throw new Error(
        "A vehicle document requirement has been selected more than once.",
      );
    }

    seenRequirements.add(prepared.requirementKey);

    return prepared;
  });
}

/* -------------------------------------------------------------------------- */
/* SIGNED UPLOAD URL RESPONSE VALIDATION                                      */
/* -------------------------------------------------------------------------- */

function parseVehicleUploadUrls(
  value: unknown,
  expectedRequestId: string | null,
  expectedRequirements: Set<string>,
): VehicleUploadUrl[] {
  if (
    !isRecord(value) ||
    value.ok !== true ||
    !Array.isArray(value.uploads)
  ) {
    throw new Error(
      "SaMi did not return valid document upload instructions. Try again.",
    );
  }

  if (
    expectedRequestId === null &&
    value.requestId !== null
  ) {
    throw new Error(
      "The server returned an unexpected vehicle request.",
    );
  }

  if (
    expectedRequestId !== null &&
    value.requestId !== expectedRequestId
  ) {
    throw new Error(
      "The server returned a different vehicle replacement request.",
    );
  }

  if (value.uploads.length !== expectedRequirements.size) {
    throw new Error(
      "The server did not prepare every selected document for upload.",
    );
  }

  const seenRequirements = new Set<string>();

  const uploads = value.uploads.map((item): VehicleUploadUrl => {
    if (!isRecord(item)) {
      throw new Error(
        "The server returned an invalid document upload instruction.",
      );
    }

    const requirementKey =
      typeof item.requirementKey === "string"
        ? item.requirementKey
        : "";

    const storageKey =
      typeof item.storageKey === "string"
        ? item.storageKey
        : "";

    const uploadUrl =
      typeof item.uploadUrl === "string"
        ? item.uploadUrl
        : "";

    if (
      !expectedRequirements.has(requirementKey) ||
      seenRequirements.has(requirementKey)
    ) {
      throw new Error(
        "The server returned an unexpected document requirement.",
      );
    }

    if (
      !storageKey.startsWith("runners/") ||
      !storageKey.includes("/vehicle-uploads/") ||
      !storageKey.includes(`/${requirementKey}/`) ||
      storageKey.includes("..") ||
      storageKey.includes("\\")
    ) {
      throw new Error(
        "The server returned an invalid document storage location.",
      );
    }

    if (!/^https:\/\//i.test(uploadUrl)) {
      throw new Error(
        "The server returned an insecure document upload URL.",
      );
    }

    if (!isRecord(item.headers)) {
      throw new Error(
        "The server returned incomplete document upload headers.",
      );
    }

    const headers: Record<string, string> = {};

    for (const [name, headerValue] of Object.entries(item.headers)) {
      if (typeof headerValue !== "string") {
        throw new Error(
          "The server returned invalid document upload headers.",
        );
      }

      headers[name] = headerValue;
    }

    const hasContentType = Object.keys(headers).some(
      (name) => name.toLowerCase() === "content-type",
    );

    if (!hasContentType) {
      throw new Error(
        "The document upload instructions are missing the required content type.",
      );
    }

    seenRequirements.add(requirementKey);

    return {
      requirementKey,
      storageKey,
      uploadUrl,
      headers,
    };
  });

  if (seenRequirements.size !== expectedRequirements.size) {
    throw new Error(
      "The server did not prepare every selected document.",
    );
  }

  return uploads;
}

/* -------------------------------------------------------------------------- */
/* DIRECT R2 FILE UPLOAD                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Upload one document directly to Cloudflare R2.
 *
 * The presigned URL already authorizes this upload.
 * Do not attach the Runner session token to this request.
 * Do not send the file through a SaMi/Vercel API route.
 */
async function uploadVehicleFileToR2(
  document: PreparedVehicleDocument,
  upload: VehicleUploadUrl,
): Promise<void> {
  let uploadResponse: Response;

  try {
    uploadResponse = await expoFetch(
      upload.uploadUrl,
      {
        method: "PUT",
        headers: upload.headers,
        body: document.nativeFile,
      },
    );
  } catch {
    throw new Error(
      "Could not upload a vehicle document. Check your connection and try again.",
    );
  }

  if (!uploadResponse.ok) {
    throw new Error(
      `A vehicle document could not be uploaded (HTTP ${uploadResponse.status}). Select the document again and retry.`,
    );
  }
}

/* -------------------------------------------------------------------------- */
/* COMPLETE DIRECT-UPLOAD WORKFLOW                                            */
/* -------------------------------------------------------------------------- */

/**
 * Requests signed upload URLs, uploads document bytes directly to R2,
 * and returns metadata for the final SaMi submission endpoint.
 *
 * Only small JSON requests pass through Vercel.
 */
async function uploadVehicleDocumentsDirectly(input: {
  vehicleType?: RunnerVehicleType;
  requestId?: string;
  documents: Array<{
    requirementKey: string;
    file: RunnerDocumentFile;
    validUntil?: string | null;
  }>;
}): Promise<FinalVehicleDocument[]> {
  const isResubmission = Boolean(input.requestId);

  const preparedDocuments = prepareVehicleDocuments(
    input.documents,
    {
      allowEmpty: !isResubmission,
    },
  );

  const expectedRequirements = new Set(
    preparedDocuments.map(
      (document) => document.requirementKey,
    ),
  );

  const uploadRequestBody: Record<string, unknown> = {
    documents: preparedDocuments.map((document) => ({
      requirementKey: document.requirementKey,
      contentType: document.contentType,
      size: document.size,
    })),
  };

  if (isResubmission) {
    uploadRequestBody.requestId = input.requestId;
  } else {
    uploadRequestBody.vehicleType = input.vehicleType;
  }

  const uploadUrlResponse: unknown =
    await apiRequest<unknown>(
      VEHICLE_UPLOAD_URL_PATH,
      {
        method: "POST",
        body: uploadRequestBody,
      },
    );

  const uploadUrls = parseVehicleUploadUrls(
    uploadUrlResponse,
    input.requestId ?? null,
    expectedRequirements,
  );

  const uploadByRequirement = new Map(
    uploadUrls.map((upload) => [
      upload.requirementKey,
      upload,
    ]),
  );

  /*
   * Upload sequentially.
   * This prevents multiple large transfers from starting when
   * one document has already failed.
   */
  const finalDocuments: FinalVehicleDocument[] = [];

  for (const document of preparedDocuments) {
    const upload = uploadByRequirement.get(
      document.requirementKey,
    );

    if (!upload) {
      throw new Error(
        "A document upload instruction could not be matched.",
      );
    }

    await uploadVehicleFileToR2(
      document,
      upload,
    );

    finalDocuments.push({
      requirementKey: document.requirementKey,
      storageKey: upload.storageKey,
      validUntil: document.validUntil,
    });
  }

  return finalDocuments;
}

/* -------------------------------------------------------------------------- */
/* GET RUNNER VEHICLES                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Read-only vehicle management endpoint.
 *
 * Returns:
 * - Currently active vehicle.
 * - Previously approved and saved vehicles.
 * - Vehicle document history.
 * - Document review and expiry information.
 * - Replacement requests and their review state.
 * - Configured replacement document requirements.
 * - Replacement and reactivation eligibility.
 */
export async function getRunnerVehicles(): Promise<RunnerVehicleManagementData> {
  const result: unknown = await apiRequest<unknown>(
    VEHICLE_MANAGEMENT_PATH,
  );

  assertVehicleManagementResponse(result);

  return result;
}

/* -------------------------------------------------------------------------- */
/* VEHICLE SUBMISSION RESPONSE VALIDATION                                     */
/* -------------------------------------------------------------------------- */

function assertVehicleSubmissionResult(
  value: unknown,
  expectedRequestId: string | null,
  expectedDocumentCount: number,
  expectedRequirementKeys: Set<string>,
  operationName: string,
): asserts value is RunnerVehicleChangeResult {
  if (
    !isRecord(value) ||
    value.ok !== true ||
    typeof value.message !== "string" ||
    typeof value.requestId !== "string" ||
    !isUuid(value.requestId) ||
    (expectedRequestId !== null &&
      value.requestId !== expectedRequestId) ||
    typeof value.vehicleId !== "string" ||
    !isUuid(value.vehicleId) ||
    value.vehicleStatus !== "pending_review" ||
    value.vehicleIsActive !== false ||
    !Array.isArray(value.documents) ||
    value.documents.length !== expectedDocumentCount
  ) {
    throw new Error(
      `The server did not confirm the ${operationName} and every document. Refresh your vehicle information before trying again.`,
    );
  }

  const uploadedKeys = new Set<string>();

  for (const item of value.documents) {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      !isUuid(item.id) ||
      typeof item.requirementKey !== "string" ||
      item.reviewStatus !== "pending" ||
      !expectedRequirementKeys.has(item.requirementKey) ||
      uploadedKeys.has(item.requirementKey) ||
      !(
        item.validUntil === null ||
        typeof item.validUntil === "string"
      )
    ) {
      throw new Error(
        `The server returned an incomplete ${operationName} document confirmation. Refresh your vehicle information.`,
      );
    }

    uploadedKeys.add(item.requirementKey);
  }

  if (uploadedKeys.size !== expectedDocumentCount) {
    throw new Error(
      `The server did not confirm every ${operationName} document. Refresh your vehicle information.`,
    );
  }
}

/* -------------------------------------------------------------------------- */
/* SUBMIT VEHICLE REPLACEMENT                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Submits a replacement vehicle.
 *
 * Document bytes go directly to R2.
 * Only vehicle details and document metadata go through Vercel.
 *
 * An empty document list is allowed for a bicycle if the configured
 * server-side checklist does not require vehicle documents.
 *
 * The existing active vehicle remains active until approval.
 */
export async function submitRunnerVehicleChange(
  input: RunnerVehicleChangeInput,
): Promise<RunnerVehicleChangeResult> {
  if (
    input.vehicleType !== "bike" &&
    input.vehicleType !== "motorbike" &&
    input.vehicleType !== "vehicle"
  ) {
    throw new Error(
      "Choose Bike, Motorbike or Vehicle.",
    );
  }

  if (input.vehicleType !== "bike") {
    if ((input.vehicleModel?.trim().length ?? 0) < 2) {
      throw new Error(
        "Enter your replacement vehicle make and model.",
      );
    }

    const registration =
      input.vehicleRegistration?.trim() ?? "";

    if (!registration) {
      throw new Error(
        "Enter your replacement vehicle registration number.",
      );
    }
  }

  const finalDocuments =
    await uploadVehicleDocumentsDirectly({
      vehicleType: input.vehicleType,
      documents: input.documents,
    });

  const expectedRequirements = new Set(
    finalDocuments.map(
      (document) => document.requirementKey,
    ),
  );

  const result: unknown = await apiRequest<unknown>(
    VEHICLE_CHANGE_PATH,
    {
      method: "POST",
      body: {
        vehicleType: input.vehicleType,
        vehicleModel:
          input.vehicleModel?.trim() || null,
        vehicleRegistration:
          input.vehicleRegistration
            ?.trim()
            .toUpperCase() || null,
        documents: finalDocuments,
      },
    },
  );

  assertVehicleSubmissionResult(
    result,
    null,
    finalDocuments.length,
    expectedRequirements,
    "replacement vehicle submission",
  );

  return result;
}

/* -------------------------------------------------------------------------- */
/* RESUBMIT CORRECTED VEHICLE DOCUMENTS                                       */
/* -------------------------------------------------------------------------- */

/**
 * Resubmits corrected or missing documents for an existing
 * vehicle replacement request.
 *
 * It does not create a new vehicle or replacement request.
 * The original request and vehicle remain linked.
 *
 * Already approved/current documents should not be resubmitted.
 * The server verifies that all mandatory requirements are satisfied.
 */
export async function resubmitRunnerVehicleChange(
  requestId: string,
  input: RunnerVehicleResubmissionInput,
): Promise<RunnerVehicleResubmissionResult> {
  const normalizedRequestId = requestId.trim();

  if (!isUuid(normalizedRequestId)) {
    throw new Error(
      "Select a valid vehicle replacement request.",
    );
  }

  const finalDocuments =
    await uploadVehicleDocumentsDirectly({
      requestId: normalizedRequestId,
      documents: input.documents,
    });

  const expectedRequirements = new Set(
    finalDocuments.map(
      (document) => document.requirementKey,
    ),
  );

  const endpoint =
    `${VEHICLE_CHANGE_PATH}/` +
    `${encodeURIComponent(normalizedRequestId)}/resubmit`;

  const result: unknown = await apiRequest<unknown>(
    endpoint,
    {
      method: "POST",
      body: {
        documents: finalDocuments,
      },
    },
  );

  assertVehicleSubmissionResult(
    result,
    normalizedRequestId,
    finalDocuments.length,
    expectedRequirements,
    "vehicle document resubmission",
  );

  return result as RunnerVehicleResubmissionResult;
}

/* -------------------------------------------------------------------------- */
/* REACTIVATE SAVED VEHICLE                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Reactivates one explicitly selected, previously approved vehicle.
 *
 * The server verifies:
 * - Vehicle ownership.
 * - Previous vehicle approval.
 * - Required document approvals.
 * - Document expiry dates.
 * - Active errand restrictions.
 * - Open replacement request restrictions.
 *
 * Availability is not changed by this operation.
 */
export async function reactivateRunnerVehicle(
  vehicleId: string,
): Promise<RunnerVehicleReactivationResult> {
  const normalizedVehicleId = vehicleId.trim();

  if (!isUuid(normalizedVehicleId)) {
    throw new Error(
      "Select a valid saved vehicle to reactivate.",
    );
  }

  const result =
    await apiRequest<RunnerVehicleReactivationResult>(
      VEHICLE_REACTIVATE_PATH,
      {
        method: "POST",
        body: {
          vehicleId: normalizedVehicleId,
        },
      },
    );

  if (
    result?.ok !== true ||
    result.activeVehicle?.id !== normalizedVehicleId ||
    result.activeVehicle.isActive !== true ||
    result.activeVehicle.status !== "approved"
  ) {
    throw new Error(
      "The server did not confirm vehicle reactivation. Refresh your vehicle information.",
    );
  }

  return result;
}
