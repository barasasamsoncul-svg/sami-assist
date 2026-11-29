
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";

import { authenticateRunner } from "@/apps/runner/server/auth";
import { query } from "@/apps/runner/server/db";
import {
  errorResponse,
  isRecord,
} from "@/apps/runner/server/http";
import { createR2UploadUrl } from "@/lib/storage/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_DOCUMENT_SIZE = 10 * 1024 * 1024;
const MAX_DOCUMENT_COUNT = 10;
const UPLOAD_URL_EXPIRY_SECONDS = 300;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const REQUIREMENT_KEY_PATTERN =
  /^[a-z0-9_-]{2,100}$/;

type StoredVehicleType =
  | "bicycle"
  | "motorcycle"
  | "car";

type SupportedDocument = {
  extension: "pdf" | "jpg" | "png" | "webp";
  contentType:
    | "application/pdf"
    | "image/jpeg"
    | "image/png"
    | "image/webp";
};

type DocumentInput = {
  requirementKey: string;
  contentType: SupportedDocument["contentType"];
  size: number | null;
};

type RequirementRow = {
  requirement_key: string;
  category_key: string | null;
  document_type: string;
  is_required: boolean;
  requires_expiry: boolean;
};

type ReplacementContextRow = {
  id: string;
  status: string;
  vehicle_id: string | null;
  vehicle_type: StoredVehicleType;
  vehicle_status: string;
  vehicle_is_active: boolean;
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

function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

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

function getSupportedDocument(
  contentType: string,
): SupportedDocument | null {
  switch (contentType.trim().toLowerCase()) {
    case "application/pdf":
      return {
        extension: "pdf",
        contentType: "application/pdf",
      };

    case "image/jpeg":
      return {
        extension: "jpg",
        contentType: "image/jpeg",
      };

    case "image/png":
      return {
        extension: "png",
        contentType: "image/png",
      };

    case "image/webp":
      return {
        extension: "webp",
        contentType: "image/webp",
      };

    default:
      return null;
  }
}

function parseDocuments(
  value: unknown,
): DocumentInput[] {
  if (value === undefined) {
    return [];
  }

  if (!Array.isArray(value)) {
    throw new Error(
      "The uploaded document information is invalid.",
    );
  }

  if (value.length > MAX_DOCUMENT_COUNT) {
    throw new Error(
      "You can upload up to 10 vehicle documents at a time.",
    );
  }

  const seenRequirements = new Set<string>();

  return value.map((item): DocumentInput => {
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
        "One of the selected document types is invalid.",
      );
    }

    if (seenRequirements.has(requirementKey)) {
      throw new Error(
        "A document type has been selected more than once.",
      );
    }

    seenRequirements.add(requirementKey);

    const rawContentType =
      typeof item.contentType === "string"
        ? item.contentType.trim().toLowerCase()
        : "";

    const supportedDocument =
      getSupportedDocument(rawContentType);

    if (!supportedDocument) {
      throw new Error(
        "Unsupported document format. Upload PDF, JPEG, PNG or WEBP.",
      );
    }

    let size: number | null = null;

    if (item.size !== undefined && item.size !== null) {
      if (
        typeof item.size !== "number" ||
        !Number.isSafeInteger(item.size) ||
        item.size <= 0 ||
        item.size > MAX_DOCUMENT_SIZE
      ) {
        throw new Error(
          "Each document must be larger than 0 bytes and no larger than 10 MB.",
        );
      }

      size = item.size;
    }

    return {
      requirementKey,
      contentType: supportedDocument.contentType,
      size,
    };
  });
}

async function getRunnerVehicleRequirements(
  runnerId: string,
  vehicleType: StoredVehicleType,
): Promise<RequirementRow[]> {
  const categoriesResult = await query<{
    category_key: string;
  }>(
    `SELECT category_key
     FROM public.runner_account_service_categories
     WHERE runner_id = $1`,
    [runnerId],
  );

  const categoryKeys = categoriesResult.rows.map(
    (row) => row.category_key,
  );

  if (categoryKeys.length === 0) {
    throw new Error(
      "RUNNER_SERVICE_CATEGORIES_MISSING",
    );
  }

  const requirementsResult =
    await query<RequirementRow>(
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

  return requirementsResult.rows;
}

async function validateRunnerCanChangeVehicle(
  runnerId: string,
): Promise<Response | null> {
  const activeJobResult = await query<{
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
     LIMIT 1`,
    [runnerId],
  );

  if (activeJobResult.rows.length > 0) {
    return errorResponse(
      "Finish your current errand before submitting vehicle documents.",
      409,
    );
  }

  const activeVehicleResult = await query<{
    id: string;
  }>(
    `SELECT id
     FROM public.runner_vehicles
     WHERE runner_id = $1
       AND is_active = true
       AND status = 'approved'
     LIMIT 1`,
    [runnerId],
  );

  if (!activeVehicleResult.rows[0]) {
    return errorResponse(
      "Your current approved vehicle could not be verified. Contact SaMi Support.",
      409,
    );
  }

  return null;
}

async function validateNewVehicleSubmission(
  runnerId: string,
  vehicleType: StoredVehicleType,
  documents: DocumentInput[],
): Promise<Response | null> {
  const eligibilityError =
    await validateRunnerCanChangeVehicle(runnerId);

  if (eligibilityError) {
    return eligibilityError;
  }

  const existingRequestResult = await query<{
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
     LIMIT 1`,
    [runnerId],
  );

  const existingRequest = existingRequestResult.rows[0];

  if (existingRequest) {
    return errorResponse(
      existingRequest.status === "changes_required"
        ? "Your previous vehicle replacement requires attention. Resolve that request before submitting another replacement."
        : "You already have a vehicle replacement awaiting review.",
      409,
    );
  }

  let requirements: RequirementRow[];

  try {
    requirements = await getRunnerVehicleRequirements(
      runnerId,
      vehicleType,
    );
  } catch (cause) {
    if (
      cause instanceof Error &&
      cause.message === "RUNNER_SERVICE_CATEGORIES_MISSING"
    ) {
      return errorResponse(
        "Your Runner service details could not be verified. Contact SaMi Support.",
        409,
      );
    }

    throw cause;
  }

  const requiredRequirements = requirements.filter(
    (item) => item.is_required,
  );

  if (
    vehicleType !== "bicycle" &&
    requiredRequirements.length === 0
  ) {
    console.error(
      "[SaMi Runner vehicle upload] No mandatory requirements configured.",
      {
        runnerId,
        vehicleType,
      },
    );

    return errorResponse(
      "Your vehicle document checklist could not be verified. Please try again later.",
      503,
    );
  }

  const requirementMap = new Map(
    requirements.map((item) => [
      item.requirement_key,
      item,
    ]),
  );

  for (const document of documents) {
    if (!requirementMap.has(document.requirementKey)) {
      return errorResponse(
        "One or more selected documents do not match your replacement vehicle requirements.",
        403,
      );
    }
  }

  const uploadedKeys = new Set(
    documents.map((item) => item.requirementKey),
  );

  const missingRequiredDocument =
    requiredRequirements.some(
      (requirement) =>
        !uploadedKeys.has(requirement.requirement_key),
    );

  if (missingRequiredDocument) {
    return errorResponse(
      "Upload all required documents for your replacement vehicle before submitting.",
      400,
    );
  }

  return null;
}

async function validateResubmission(
  runnerId: string,
  requestId: string,
  documents: DocumentInput[],
): Promise<
  | {
      response: Response;
      vehicleType: null;
    }
  | {
      response: null;
      vehicleType: StoredVehicleType;
    }
> {
  const eligibilityError =
    await validateRunnerCanChangeVehicle(runnerId);

  if (eligibilityError) {
    return {
      response: eligibilityError,
      vehicleType: null,
    };
  }

  const requestResult =
    await query<ReplacementContextRow>(
      `SELECT
         r.id,
         r.status,
         r.vehicle_id,
         v.vehicle_type,
         v.status AS vehicle_status,
         v.is_active AS vehicle_is_active
       FROM public.runner_vehicle_change_requests AS r
       INNER JOIN public.runner_vehicles AS v
         ON v.id = r.vehicle_id
       WHERE r.id = $1
         AND r.runner_id = $2
       LIMIT 1`,
      [
        requestId,
        runnerId,
      ],
    );

  const replacement = requestResult.rows[0];

  if (!replacement) {
    return {
      response: errorResponse(
        "Vehicle replacement request was not found.",
        404,
      ),
      vehicleType: null,
    };
  }

  if (
    replacement.status !== "changes_required" ||
    replacement.vehicle_status !== "changes_required" ||
    replacement.vehicle_is_active
  ) {
    return {
      response: errorResponse(
        "This replacement request is not awaiting corrected documents.",
        409,
      ),
      vehicleType: null,
    };
  }

  let requirements: RequirementRow[];

  try {
    requirements = await getRunnerVehicleRequirements(
      runnerId,
      replacement.vehicle_type,
    );
  } catch (cause) {
    if (
      cause instanceof Error &&
      cause.message === "RUNNER_SERVICE_CATEGORIES_MISSING"
    ) {
      return {
        response: errorResponse(
          "Your Runner service details could not be verified. Contact SaMi Support.",
          409,
        ),
        vehicleType: null,
      };
    }

    throw cause;
  }

  const requirementKeys = new Set(
    requirements.map((item) => item.requirement_key),
  );

  for (const document of documents) {
    if (!requirementKeys.has(document.requirementKey)) {
      return {
        response: errorResponse(
          "One or more selected documents do not match this vehicle's document requirements.",
          403,
        ),
        vehicleType: null,
      };
    }
  }

  return {
    response: null,
    vehicleType: replacement.vehicle_type,
  };
}

export async function POST(request: Request) {
  try {
    const auth = await authenticateRunner(request);

    if (auth.response) {
      return auth.response;
    }

    if (auth.runner.account_status !== "active") {
      return errorResponse(
        "Only active Runner accounts can submit vehicle documents.",
        403,
      );
    }

    if (auth.runner.verification_status !== "approved") {
      return errorResponse(
        "Only approved Runners can submit vehicle documents.",
        403,
      );
    }

    let body: unknown;

    try {
      body = await request.json();
    } catch {
      return errorResponse(
        "The vehicle upload request could not be read.",
      );
    }

    if (!isRecord(body)) {
      return errorResponse(
        "The vehicle upload request is invalid.",
      );
    }

    /*
     * Explicitly narrow requestId.
     * JSON properties are unknown until checked.
     */
    const hasRequestId =
      Object.prototype.hasOwnProperty.call(
        body,
        "requestId",
      );

    if (
      hasRequestId &&
      typeof body.requestId !== "string"
    ) {
      return errorResponse(
        "A valid vehicle replacement request ID is required.",
      );
    }

    const requestId =
      typeof body.requestId === "string"
        ? body.requestId.trim()
        : "";

    const isResubmission = requestId.length > 0;

    if (
      isResubmission &&
      !isUuid(requestId)
    ) {
      return errorResponse(
        "A valid vehicle replacement request ID is required.",
      );
    }

    const vehicleType = isResubmission
      ? null
      : normalizeVehicleType(body.vehicleType);

    if (!isResubmission && !vehicleType) {
      return errorResponse(
        "Choose Bike, Motorbike or Vehicle.",
      );
    }

    let documents: DocumentInput[];

    try {
      documents = parseDocuments(body.documents);
    } catch (cause) {
      return errorResponse(
        cause instanceof Error
          ? cause.message
          : "Check your selected vehicle documents.",
      );
    }

    if (
      isResubmission &&
      documents.length === 0
    ) {
      return errorResponse(
        "Select at least one corrected vehicle document.",
      );
    }

    let validatedVehicleType: StoredVehicleType;

    if (isResubmission) {
      const validation = await validateResubmission(
        auth.runner.id,
        requestId,
        documents,
      );

      if (validation.response) {
        return validation.response;
      }

      validatedVehicleType = validation.vehicleType;
    } else {
      validatedVehicleType = vehicleType!;

      const validationError =
        await validateNewVehicleSubmission(
          auth.runner.id,
          validatedVehicleType,
          documents,
        );

      if (validationError) {
        return validationError;
      }
    }

    const uploadBatchId = randomUUID();

    const uploads = await Promise.all(
      documents.map(async (document) => {
        const supportedDocument =
          getSupportedDocument(document.contentType);

        if (!supportedDocument) {
          throw new Error(
            "Unsupported vehicle document format.",
          );
        }

        const storageKey =
          `runners/${auth.runner.id}/vehicle-uploads/` +
          `${uploadBatchId}/` +
          `${document.requirementKey}/` +
          `${randomUUID()}.` +
          `${supportedDocument.extension}`;

        const signedUpload = await createR2UploadUrl({
          key: storageKey,
          contentType: supportedDocument.contentType,
          expiresInSeconds: UPLOAD_URL_EXPIRY_SECONDS,
        });

        return {
          requirementKey: document.requirementKey,
          storageKey,
          uploadUrl: signedUpload.url,
          headers: signedUpload.headers,
          expiresInSeconds: signedUpload.expiresInSeconds,
        };
      }),
    );

    return response({
      ok: true,
      uploadBatchId,
      requestId: isResubmission ? requestId : null,
      vehicleType: validatedVehicleType,
      uploads,
    });
  } catch (cause) {
    console.error(
      "[SaMi Runner vehicle upload URL] Failed.",
      cause instanceof Error
        ? cause.message
        : "Unknown error.",
    );

    return errorResponse(
      "Vehicle document upload could not be prepared. Please try again.",
      503,
    );
  }
}
