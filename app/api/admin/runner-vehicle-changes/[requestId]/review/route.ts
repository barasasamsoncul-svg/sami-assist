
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

type Decision =
  | "approved"
  | "rejected"
  | "changes_required";

type RequestRow = {
  id: string;
  runner_id: string;
  vehicle_id: string | null;
  vehicle_type: string;
  status: string;
};

type AccountRow = {
  account_status: string;
  verification_status: string;
};

type VehicleRow = {
  id: string;
  vehicle_type: string;
  vehicle_model: string | null;
  vehicle_registration: string | null;
  status: string;
  is_active: boolean;
};

type RequirementRow = {
  requirement_key: string;
  title: string;
  is_required: boolean;
  requires_expiry: boolean;
};

type DocumentRow = {
  id: string;
  requirement_key: string | null;
  review_status: string;
  valid_until: string | null;
};

type ActiveJobRow = {
  id: string;
  status: string;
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
  return NextResponse.json(
    body,
    {
      status,
      headers: {
        "Cache-Control": "no-store, private",
      },
    },
  );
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
  if (
    value === "approved" ||
    value === "rejected" ||
    value === "changes_required"
  ) {
    return value;
  }

  return null;
}

function readReason(value: unknown): string {
  return typeof value === "string"
    ? value.trim()
    : "";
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
    value && value >= todayInNairobi(),
  );
}

export async function POST(
  request: Request,
  { params }: {
    params: Promise<{
      requestId: string;
    }>;
  },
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

  const { requestId } = await params;

  if (!UUID_PATTERN.test(requestId)) {
    return response(
      {
        ok: false,
        error: "A valid vehicle replacement request ID is required.",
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
        error: "Invalid vehicle review request.",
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
        error: "Choose approved, rejected or changes_required.",
      },
      400,
    );
  }

  if (
    decision !== "approved" &&
    reason.length < 10
  ) {
    return response(
      {
        ok: false,
        error: "Provide an explanation of at least 10 characters.",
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

    // First resolve the Runner ID. It is immutable on the
    // replacement request and lets us lock in a consistent order.
    const initialRequest = await client.query<{
      runner_id: string;
    }>(
      `SELECT runner_id
       FROM public.runner_vehicle_change_requests
       WHERE id = $1
       LIMIT 1`,
      [requestId],
    );

    const runnerId = initialRequest.rows[0]?.runner_id;

    if (!runnerId) {
      throw new ReviewError(
        "Vehicle replacement request was not found.",
        404,
      );
    }

    // Lock the Runner account before the request.
    // This serializes approval against Runner vehicle submissions
    // and other account-level vehicle operations.
    const accountResult = await client.query<AccountRow>(
      `SELECT
         account_status,
         verification_status
       FROM public.runner_accounts
       WHERE id = $1
       LIMIT 1
       FOR UPDATE`,
      [runnerId],
    );

    const account = accountResult.rows[0];

    if (!account) {
      throw new ReviewError(
        "Runner account was not found.",
        404,
      );
    }

    if (
      account.account_status !== "active" ||
      account.verification_status !== "approved"
    ) {
      throw new ReviewError(
        "Only an active, approved Runner can complete a vehicle replacement.",
        409,
      );
    }

    // Lock and re-read the replacement request.
    const requestResult =
      await client.query<RequestRow>(
        `SELECT
           id,
           runner_id,
           vehicle_id,
           vehicle_type,
           status
         FROM public.runner_vehicle_change_requests
         WHERE id = $1
           AND runner_id = $2
         LIMIT 1
         FOR UPDATE`,
        [requestId, runnerId],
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
        "This vehicle replacement request has already been closed.",
        409,
      );
    }

    if (!vehicleRequest.vehicle_id) {
      throw new ReviewError(
        "The replacement request has no linked vehicle record.",
        409,
      );
    }

    // Ensure the Runner does not change vehicles while
    // completing an active errand.
    const activeJobResult =
      await client.query<ActiveJobRow>(
        `SELECT
           id,
           status
         FROM public.runner_jobs
         WHERE accepted_runner_id = $1
           AND status IN (
             'accepted',
             'in_progress',
             'completion_submitted'
           )
         ORDER BY accepted_at DESC
         LIMIT 1
         FOR UPDATE`,
        [runnerId],
      );

    if (activeJobResult.rows.length > 0) {
      throw new ReviewError(
        "The Runner has an active errand. Complete it before approving or switching vehicles.",
        409,
      );
    }

    // Lock the replacement vehicle and confirm ownership.
    const vehicleResult =
      await client.query<VehicleRow>(
        `SELECT
           id,
           vehicle_type,
           vehicle_model,
           vehicle_registration,
           status,
           is_active
         FROM public.runner_vehicles
         WHERE id = $1
           AND runner_id = $2
         LIMIT 1
         FOR UPDATE`,
        [
          vehicleRequest.vehicle_id,
          runnerId,
        ],
      );

    const vehicle = vehicleResult.rows[0];

    if (!vehicle) {
      throw new ReviewError(
        "The replacement vehicle could not be found.",
        404,
      );
    }

    if (
      vehicle.is_active ||
      !["pending_review", "changes_required"].includes(
        vehicle.status,
      )
    ) {
      throw new ReviewError(
        "The replacement vehicle is not awaiting approval.",
        409,
      );
    }

    // A request-level decision requiring changes or rejection
    // must not modify the currently active vehicle.
    if (decision !== "approved") {
      await client.query(
        `INSERT INTO public.runner_admin_vehicle_change_reviews (
           vehicle_change_request_id,
           vehicle_id,
           runner_id,
           admin_user_id,
           decision,
           reason
         )
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          requestId,
          vehicle.id,
          runnerId,
          auth.user.id,
          decision,
          reason,
        ],
      );

      if (decision === "rejected") {
        // Preserve a separate audit entry for every document
        // that is rejected as part of this request.
        const pendingDocumentsResult =
          await client.query<DocumentRow>(
            `SELECT
               id,
               requirement_key,
               review_status,
               valid_until::text AS valid_until
             FROM public.runner_verification_documents
             WHERE runner_id = $1
               AND vehicle_id = $2
               AND vehicle_change_request_id = $3
               AND document_purpose = 'vehicle_update'
               AND review_status = 'pending'
             FOR UPDATE`,
            [
              runnerId,
              vehicle.id,
              requestId,
            ],
          );

        for (const document of pendingDocumentsResult.rows) {
          await client.query(
            `INSERT INTO public.runner_admin_document_reviews (
               document_id,
               runner_id,
               admin_user_id,
               previous_review_status,
               new_review_status,
               rejection_reason
             )
             VALUES ($1, $2, $3, 'pending', 'rejected', $4)`,
            [
              document.id,
              runnerId,
              auth.user.id,
              reason,
            ],
          );
        }

        await client.query(
          `UPDATE public.runner_verification_documents
           SET
             review_status = 'rejected',
             rejection_reason = $4,
             reviewed_at = now(),
             reviewed_by = $5
           WHERE runner_id = $1
             AND vehicle_id = $2
             AND vehicle_change_request_id = $3
             AND document_purpose = 'vehicle_update'
             AND review_status = 'pending'`,
          [
            runnerId,
            vehicle.id,
            requestId,
            reason,
            auth.user.id,
          ],
        );

        await client.query(
          `UPDATE public.runner_vehicles
           SET
             status = 'rejected',
             is_active = false,
             updated_at = now()
           WHERE id = $1
             AND runner_id = $2`,
          [vehicle.id, runnerId],
        );
      } else {
        await client.query(
          `UPDATE public.runner_vehicles
           SET
             status = 'changes_required',
             is_active = false,
             updated_at = now()
           WHERE id = $1
             AND runner_id = $2`,
          [vehicle.id, runnerId],
        );
      }

      await client.query(
        `UPDATE public.runner_vehicle_change_requests
         SET
           status = $2,
           review_reason = $3,
           reviewed_by = $4,
           reviewed_at = now(),
           updated_at = now()
         WHERE id = $1`,
        [
          requestId,
          decision,
          reason,
          auth.user.id,
        ],
      );

      await client.query("COMMIT");

      return response({
        ok: true,
        requestId,
        decision,
        activeVehicleChanged: false,
        message:
          decision === "rejected"
            ? "Vehicle replacement rejected. The Runner's existing vehicle remains active."
            : "Changes requested. The Runner's existing vehicle remains active.",
      });
    }

    // ─────────────────────────────────────────────────────
    // APPROVAL VALIDATION
    // ─────────────────────────────────────────────────────

    const categoryResult = await client.query<{
      category_key: string;
    }>(
      `SELECT category_key
       FROM public.runner_account_service_categories
       WHERE runner_id = $1
       ORDER BY category_key`,
      [runnerId],
    );

    const categoryKeys = categoryResult.rows.map(
      (item) => item.category_key,
    );

    if (categoryKeys.length === 0) {
      throw new ReviewError(
        "The Runner's service categories could not be verified.",
        409,
      );
    }

    const requirementsResult =
      await client.query<RequirementRow>(
        `SELECT
           requirement_key,
           title,
           is_required,
           requires_expiry
         FROM public.runner_onboarding_document_requirements
         WHERE is_active = true
           AND is_required = true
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

    const requiredRequirements =
      requirementsResult.rows;

    if (
      vehicle.vehicle_type !== "bicycle" &&
      requiredRequirements.length === 0
    ) {
      throw new ReviewError(
        "The mandatory document checklist for this vehicle is not configured. Contact Operations.",
        409,
      );
    }

    const documentsResult =
      await client.query<DocumentRow>(
        `SELECT
           id,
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
           submitted_at DESC,
           id DESC
         FOR UPDATE`,
        [
          runnerId,
          vehicle.id,
          requestId,
        ],
      );

    // Keep only the most recently submitted document for each
    // requirement. Older versions must not override a newer one.
    const latestByRequirement =
      new Map<string, DocumentRow>();

    for (const document of documentsResult.rows) {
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

    // Validate every mandatory document.
    for (const requirement of requiredRequirements) {
      const document = latestByRequirement.get(
        requirement.requirement_key,
      );

      if (!document) {
        throw new ReviewError(
          `The required ${requirement.title} has not been submitted.`,
          409,
        );
      }

      if (document.review_status !== "approved") {
        throw new ReviewError(
          `The ${requirement.title} must be approved before this vehicle can be activated.`,
          409,
        );
      }

      if (
        requirement.requires_expiry &&
        !isCurrentExpiryDate(document.valid_until)
      ) {
        throw new ReviewError(
          `The ${requirement.title} is expired or has no recorded expiry date.`,
          409,
        );
      }
    }

    // All submitted documents, including optional documents,
    // must have an approved review decision.
    for (const document of latestByRequirement.values()) {
      if (document.review_status !== "approved") {
        throw new ReviewError(
          "All submitted vehicle documents must be approved before activating this replacement.",
          409,
        );
      }
    }

    // ─────────────────────────────────────────────────────
    // VEHICLE ACTIVATION
    // ─────────────────────────────────────────────────────

    // Lock the Runner's existing active vehicle.
    const activeVehiclesResult =
      await client.query<{ id: string }>(
        `SELECT id
         FROM public.runner_vehicles
         WHERE runner_id = $1
           AND is_active = true
         FOR UPDATE`,
        [runnerId],
      );

    if (activeVehiclesResult.rows.length > 1) {
      throw new ReviewError(
        "Multiple active vehicles were detected. Resolve the vehicle records before proceeding.",
        409,
      );
    }

    const previousVehicleId =
      activeVehiclesResult.rows[0]?.id ?? null;

    // Deactivate the current vehicle first to satisfy
    // the one-active-vehicle-per-Runner unique index.
    if (previousVehicleId) {
      await client.query(
        `UPDATE public.runner_vehicles
         SET
           status = 'inactive',
           is_active = false,
           updated_at = now()
         WHERE id = $1
           AND runner_id = $2`,
        [
          previousVehicleId,
          runnerId,
        ],
      );
    }

    // Activate the replacement.
    const activatedResult =
      await client.query<VehicleRow>(
        `UPDATE public.runner_vehicles
         SET
           status = 'approved',
           is_active = true,
           approved_at = now(),
           updated_at = now()
         WHERE id = $1
           AND runner_id = $2
           AND status IN ('pending_review', 'changes_required')
           AND is_active = false
         RETURNING
           id,
           vehicle_type,
           vehicle_model,
           vehicle_registration,
           status,
           is_active`,
        [
          vehicle.id,
          runnerId,
        ],
      );

    const activatedVehicle = activatedResult.rows[0];

    if (!activatedVehicle) {
      throw new ReviewError(
        "The replacement vehicle could not be activated.",
        409,
      );
    }

    // Keep legacy dispatch profile data in sync with the
    // newly active vehicle.
    const profileResult = await client.query<{
      runner_id: string;
    }>(
      `UPDATE public.runner_profiles
       SET
         vehicle_type = $2,
         vehicle_model = $3,
         vehicle_registration = $4,
         updated_at = now()
       WHERE runner_id = $1
       RETURNING runner_id`,
      [
        runnerId,
        activatedVehicle.vehicle_type,
        activatedVehicle.vehicle_model,
        activatedVehicle.vehicle_registration,
      ],
    );

    if (!profileResult.rows[0]) {
      throw new ReviewError(
        "The Runner vehicle profile could not be synchronized.",
        409,
      );
    }

    // Record the Admin's approval.
    await client.query(
      `INSERT INTO public.runner_admin_vehicle_change_reviews (
         vehicle_change_request_id,
         vehicle_id,
         runner_id,
         admin_user_id,
         decision,
         reason
       )
       VALUES ($1, $2, $3, $4, 'approved', NULL)`,
      [
        requestId,
        vehicle.id,
        runnerId,
        auth.user.id,
      ],
    );

    await client.query(
      `UPDATE public.runner_vehicle_change_requests
       SET
         status = 'approved',
         review_reason = NULL,
         reviewed_by = $2,
         reviewed_at = now(),
         updated_at = now()
       WHERE id = $1`,
      [
        requestId,
        auth.user.id,
      ],
    );

    await client.query("COMMIT");

    return response({
      ok: true,
      requestId,
      decision: "approved",
      activeVehicleChanged: true,
      activeVehicle: {
        id: activatedVehicle.id,
        vehicleType: activatedVehicle.vehicle_type,
        vehicleModel: activatedVehicle.vehicle_model,
        vehicleRegistration:
          activatedVehicle.vehicle_registration,
        status: activatedVehicle.status,
        isActive: activatedVehicle.is_active,
      },
      previousVehicleId,
      message:
        "Vehicle replacement approved. The new vehicle is now active and the previous vehicle has been saved in history.",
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
      "[SaMi Admin vehicle replacement decision] Failed.",
      cause instanceof Error
        ? cause.message
        : "Unknown database error.",
    );

    return response(
      {
        ok: false,
        error: "Vehicle replacement decision could not be completed.",
      },
      503,
    );
  } finally {
    client?.release();
  }
}
