import { NextResponse } from "next/server";
import type { PoolClient } from "pg";

import {
  authenticateAdmin,
  isSameOrigin,
} from "@/apps/admin/server/auth";

import { databasePool } from "@/apps/runner/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Decision = "approved" | "rejected";

type RequestRow = {
  id: string;
  runner_id: string;
  vehicle_id: string | null;
  status: string;
};

type DocumentRow = {
  id: string;
  runner_id: string;
  vehicle_id: string | null;
  review_status: string;
  storage_key: string | null;
};

class ReviewError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "ReviewError";
  }
}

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

async function readBody(request: Request) {
  try {
    const body: unknown = await request.json();

    if (
      typeof body !== "object" ||
      body === null ||
      Array.isArray(body)
    ) {
      return null;
    }

    return body as Record<string, unknown>;
  } catch {
    return null;
  }
}

function readDecision(value: unknown): Decision | null {
  return value === "approved" || value === "rejected"
    ? value
    : null;
}

function readReason(value: unknown): string {
  return typeof value === "string"
    ? value.trim()
    : "";
}

type RouteContext = {
  params: Promise<{
    requestId: string;
    documentId: string;
  }>;
};

export async function POST(
  request: Request,
  { params }: RouteContext,
) {
  if (!isSameOrigin(request)) {
    return response(
      {
        ok: false,
        error: "Cross-origin review requests are not allowed.",
      },
      403,
    );
  }

  const { requestId, documentId } = await params;

  if (
    !UUID_PATTERN.test(requestId) ||
    !UUID_PATTERN.test(documentId)
  ) {
    return response(
      {
        ok: false,
        error: "Valid vehicle request and document IDs are required.",
      },
      400,
    );
  }

  const auth = await authenticateAdmin(request);

  if (auth.response) {
    return auth.response;
  }

  const body = await readBody(request);

  if (!body) {
    return response(
      {
        ok: false,
        error: "Invalid vehicle document review request.",
      },
      400,
    );
  }

  const decision = readDecision(body.decision);
  const reason = readReason(body.reason);

  if (!decision) {
    return response(
      {
        ok: false,
        error: "Choose approved or rejected.",
      },
      400,
    );
  }

  if (decision === "rejected" && reason.length < 10) {
    return response(
      {
        ok: false,
        error: "Provide a rejection reason of at least 10 characters.",
      },
      400,
    );
  }

  if (reason.length > 1000) {
    return response(
      {
        ok: false,
        error: "The review reason cannot exceed 1,000 characters.",
      },
      400,
    );
  }

  let client: PoolClient | null = null;

  try {
    client = await databasePool().connect();

    await client.query("BEGIN");

    // Lock the replacement request so two Admins cannot
    // independently review documents against a changing request.
    const requestResult = await client.query<RequestRow>(
      `SELECT
         id,
         runner_id,
         vehicle_id,
         status
       FROM public.runner_vehicle_change_requests
       WHERE id = $1
       LIMIT 1
       FOR UPDATE`,
      [requestId],
    );

    const vehicleRequest = requestResult.rows[0];

    if (!vehicleRequest) {
      throw new ReviewError(
        "Vehicle replacement request was not found.",
        404,
      );
    }

    if (
      !["pending_review", "changes_required"].includes(
        vehicleRequest.status,
      )
    ) {
      throw new ReviewError(
        "This vehicle replacement request is no longer open for document review.",
        409,
      );
    }

    if (!vehicleRequest.vehicle_id) {
      throw new ReviewError(
        "The replacement request has no linked vehicle record.",
        409,
      );
    }

    // The Runner must own the request, and the document must
    // belong to this exact vehicle replacement.
    const documentResult = await client.query<DocumentRow>(
      `SELECT
         id,
         runner_id,
         vehicle_id,
         review_status,
         storage_key
       FROM public.runner_verification_documents
       WHERE id = $1
         AND runner_id = $2
         AND document_purpose = 'vehicle_update'
         AND vehicle_change_request_id = $3
         AND vehicle_id = $4
       LIMIT 1
       FOR UPDATE`,
      [
        documentId,
        vehicleRequest.runner_id,
        requestId,
        vehicleRequest.vehicle_id,
      ],
    );

    const document = documentResult.rows[0];

    if (!document) {
      throw new ReviewError(
        "This document does not belong to the selected vehicle replacement request.",
        404,
      );
    }

    if (document.review_status !== "pending") {
      throw new ReviewError(
        "Only pending vehicle documents can receive a review decision.",
        409,
      );
    }

    // Preserve a permanent audit record of the Admin decision.
    await client.query(
      `INSERT INTO public.runner_admin_document_reviews (
         document_id,
         runner_id,
         admin_user_id,
         previous_review_status,
         new_review_status,
         rejection_reason
       )
       VALUES ($1, $2, $3, 'pending', $4, $5)`,
      [
        documentId,
        vehicleRequest.runner_id,
        auth.user.id,
        decision,
        decision === "rejected" ? reason : null,
      ],
    );

    // Keep the original R2 file and its storage key.
    // This preserves the evidence for future review and audit.
    const updatedResult = await client.query<{
      id: string;
      review_status: string;
      rejection_reason: string | null;
      reviewed_at: string;
    }>(
      `UPDATE public.runner_verification_documents
       SET
         review_status = $2,
         rejection_reason = $3,
         reviewed_at = now(),
         reviewed_by = $4
       WHERE id = $1
         AND runner_id = $5
         AND review_status = 'pending'
       RETURNING
         id,
         review_status,
         rejection_reason,
         reviewed_at`,
      [
        documentId,
        decision,
        decision === "rejected" ? reason : null,
        auth.user.id,
        vehicleRequest.runner_id,
      ],
    );

    const updatedDocument = updatedResult.rows[0];

    if (!updatedDocument) {
      throw new ReviewError(
        "The vehicle document changed during review. Refresh and try again.",
        409,
      );
    }

    let resultingRequestStatus = vehicleRequest.status;
    let resultingVehicleStatus = "pending_review";

    // IMPORTANT:
    // A rejected document automatically puts the entire replacement
    // request into changes_required. This makes the Runner's
    // correction workflow available without a second Admin action.
    if (decision === "rejected") {
      const vehicleResult = await client.query<{
        id: string;
      }>(
        `UPDATE public.runner_vehicles
         SET
           status = 'changes_required',
           is_active = false,
           updated_at = now()
         WHERE id = $1
           AND runner_id = $2
           AND status IN (
             'pending_review',
             'changes_required'
           )
           AND is_active = false
         RETURNING id`,
        [
          vehicleRequest.vehicle_id,
          vehicleRequest.runner_id,
        ],
      );

      if (!vehicleResult.rows[0]) {
        throw new ReviewError(
          "The replacement vehicle could not be moved into correction status. Refresh and try again.",
          409,
        );
      }

      const requestUpdate = await client.query<{
        id: string;
      }>(
        `UPDATE public.runner_vehicle_change_requests
         SET
           status = 'changes_required',
           review_reason = $2,
           reviewed_by = $3,
           reviewed_at = now(),
           updated_at = now()
         WHERE id = $1
           AND runner_id = $4
           AND status IN (
             'pending_review',
             'changes_required'
           )
         RETURNING id`,
        [
          requestId,
          reason,
          auth.user.id,
          vehicleRequest.runner_id,
        ],
      );

      if (!requestUpdate.rows[0]) {
        throw new ReviewError(
          "The replacement request could not be moved into correction status.",
          409,
        );
      }

      resultingRequestStatus = "changes_required";
      resultingVehicleStatus = "changes_required";
    }

    await client.query("COMMIT");

    return response({
      ok: true,
      requestId,

      requestStatus: resultingRequestStatus,
      vehicleStatus: resultingVehicleStatus,

      document: {
        id: updatedDocument.id,
        reviewStatus: updatedDocument.review_status,
        rejectionReason: updatedDocument.rejection_reason,
        reviewedAt: updatedDocument.reviewed_at,
        fileRetained: Boolean(document.storage_key),
      },

      decision,

      activeVehicleChanged: false,

      message:
        decision === "approved"
          ? "Vehicle document approved."
          : "Vehicle document rejected. The replacement request has been returned to the Runner for corrections. The existing approved vehicle remains active.",
    });
  } catch (cause) {
    if (client) {
      await client.query("ROLLBACK").catch(
        () => undefined,
      );
    }

    if (cause instanceof ReviewError) {
      return response(
        {
          ok: false,
          error: cause.message,
        },
        cause.status,
      );
    }

    console.error(
      "[SaMi Admin vehicle document review] Failed.",
      cause instanceof Error
        ? cause.message
        : "Unknown database error.",
    );

    return response(
      {
        ok: false,
        error: "Vehicle document review could not be completed.",
      },
      503,
    );
  } finally {
    client?.release();
  }
}