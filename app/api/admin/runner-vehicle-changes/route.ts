
import { NextResponse } from "next/server";

import { authenticateAdmin } from "@/apps/admin/server/auth";
import { query as runnerQuery } from "@/apps/runner/server/db";
import { createR2ReadUrl } from "@/lib/storage/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const REQUEST_STATUSES = [
  "pending_review",
  "changes_required",
  "approved",
  "rejected",
  "cancelled",
] as const;

type RequestStatus = (typeof REQUEST_STATUSES)[number];

type VehicleChangeRequestRow = {
  id: string;
  runner_id: string;
  vehicle_id: string | null;
  vehicle_type: string;
  vehicle_model: string | null;
  vehicle_registration: string | null;
  status: RequestStatus;
  review_reason: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;

  runner_name: string | null;
  runner_email: string | null;
  runner_phone: string;
  runner_account_status: string;
  runner_verification_status: string;
  service_area: string | null;

  vehicle_status: string | null;
  vehicle_is_active: boolean | null;
};

type VehicleDocumentRow = {
  id: string;
  runner_id: string;
  vehicle_id: string | null;
  vehicle_change_request_id: string;

  document_type: string;
  category_key: string | null;
  category_label: string | null;

  requirement_key: string | null;
  requirement_title: string | null;
  requirement_instructions: string | null;
  requirement_is_required: boolean | null;
  requirement_requires_expiry: boolean | null;

  review_status: string;
  rejection_reason: string | null;

  storage_key: string | null;
  submitted_at: string;
  reviewed_at: string | null;
  valid_until: string | null;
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

function isRequestStatus(
  value: string,
): value is RequestStatus {
  return REQUEST_STATUSES.includes(
    value as RequestStatus,
  );
}

function getRequestedStatuses(
  request: Request,
): RequestStatus[] | null {
  const url = new URL(request.url);
  const filter = url.searchParams.get("status") ?? "open";

  if (filter === "open") {
    return [
      "pending_review",
      "changes_required",
    ];
  }

  if (filter === "all") {
    return [...REQUEST_STATUSES];
  }

  if (isRequestStatus(filter)) {
    return [filter];
  }

  return null;
}

function shapeVehicleDocument(
  document: VehicleDocumentRow,
  fileUrl: string | null,
) {
  return {
    id: document.id,
    runnerId: document.runner_id,
    vehicleId: document.vehicle_id,
    requestId: document.vehicle_change_request_id,

    documentType: document.document_type,
    categoryKey: document.category_key,
    categoryLabel: document.category_label,

    requirement: {
      key: document.requirement_key,
      title: document.requirement_title,
      instructions: document.requirement_instructions,
      required: document.requirement_is_required,
      requiresExpiry: document.requirement_requires_expiry,
    },

    reviewStatus: document.review_status,
    rejectionReason: document.rejection_reason,

    submittedAt: document.submitted_at,
    reviewedAt: document.reviewed_at,
    validUntil: document.valid_until,

    fileUrl,
    fileAvailable: Boolean(fileUrl),
  };
}

export async function GET(request: Request) {
  const auth = await authenticateAdmin(request);

  if (auth.response) {
    return auth.response;
  }

  const statuses = getRequestedStatuses(request);

  if (!statuses) {
    return response(
      {
        ok: false,
        error: "Invalid vehicle review status filter.",
      },
      400,
    );
  }

  try {
    const requestsResult =
      await runnerQuery<VehicleChangeRequestRow>(
        `SELECT
           change_request.id,
           change_request.runner_id,
           change_request.vehicle_id,
           change_request.vehicle_type,
           change_request.vehicle_model,
           change_request.vehicle_registration,
           change_request.status,
           change_request.review_reason,
           change_request.reviewed_by,
           change_request.reviewed_at,
           change_request.created_at,
           change_request.updated_at,

           account.full_name AS runner_name,
           account.email AS runner_email,
           account.phone_e164 AS runner_phone,
           account.account_status AS runner_account_status,
           account.verification_status AS runner_verification_status,

           profile.service_area,

           vehicle.status AS vehicle_status,
           vehicle.is_active AS vehicle_is_active

         FROM public.runner_vehicle_change_requests AS change_request

         INNER JOIN public.runner_accounts AS account
           ON account.id = change_request.runner_id

         LEFT JOIN public.runner_profiles AS profile
           ON profile.runner_id = change_request.runner_id

         LEFT JOIN public.runner_vehicles AS vehicle
           ON vehicle.id = change_request.vehicle_id
          AND vehicle.runner_id = change_request.runner_id

         WHERE change_request.status = ANY($1::text[])

         ORDER BY
           CASE
             WHEN change_request.status = 'pending_review'
               THEN 0
             WHEN change_request.status = 'changes_required'
               THEN 1
             ELSE 2
           END,
           change_request.created_at ASC

         LIMIT 100`,
        [statuses],
      );

    const requests = requestsResult.rows;

    if (requests.length === 0) {
      return response({
        ok: true,
        requests: [],
        total: 0,
        filter: statuses,
      });
    }

    const requestIds = requests.map(
      (item) => item.id,
    );

    const documentsResult =
      await runnerQuery<VehicleDocumentRow>(
        `SELECT
           document.id,
           document.runner_id,
           document.vehicle_id,
           document.vehicle_change_request_id,

           document.document_type,
           document.category_key,
           category.label AS category_label,

           document.requirement_key,
           requirement.title AS requirement_title,
           requirement.instructions AS requirement_instructions,
           requirement.is_required AS requirement_is_required,
           requirement.requires_expiry AS requirement_requires_expiry,

           document.review_status,
           document.rejection_reason,

           document.storage_key,
           document.submitted_at,
           document.reviewed_at,
           document.valid_until

         FROM public.runner_verification_documents AS document

         LEFT JOIN public.runner_onboarding_document_requirements AS requirement
           ON requirement.requirement_key = document.requirement_key

         LEFT JOIN public.runner_service_categories AS category
           ON category.category_key = document.category_key

         WHERE document.document_purpose = 'vehicle_update'
           AND document.vehicle_change_request_id = ANY($1::uuid[])

         ORDER BY
           document.submitted_at ASC,
           document.id ASC`,
        [requestIds],
      );

    const documentsByRequest = new Map<
      string,
      ReturnType<typeof shapeVehicleDocument>[]
    >();

    await Promise.all(
      documentsResult.rows.map(async (document) => {
        let fileUrl: string | null = null;

        if (document.storage_key) {
          try {
            fileUrl = await createR2ReadUrl(
              document.storage_key,
            );
          } catch (cause) {
            console.error(
              "[SaMi Admin vehicle review] Could not create document read URL.",
              {
                documentId: document.id,
                error:
                  cause instanceof Error
                    ? cause.message
                    : "Unknown storage error.",
              },
            );
          }
        }

        const shaped = shapeVehicleDocument(
          document,
          fileUrl,
        );

        const existing =
          documentsByRequest.get(
            document.vehicle_change_request_id,
          ) ?? [];

        existing.push(shaped);

        documentsByRequest.set(
          document.vehicle_change_request_id,
          existing,
        );
      }),
    );

    const shapedRequests = requests.map((item) => ({
      id: item.id,
      runnerId: item.runner_id,
      vehicleId: item.vehicle_id,

      status: item.status,
      reviewReason: item.review_reason,
      reviewedBy: item.reviewed_by,
      reviewedAt: item.reviewed_at,

      submittedAt: item.created_at,
      updatedAt: item.updated_at,

      vehicle: {
        type: item.vehicle_type,
        model: item.vehicle_model,
        registration: item.vehicle_registration,
        status: item.vehicle_status,
        isActive: item.vehicle_is_active ?? false,
      },

      runner: {
        id: item.runner_id,
        fullName: item.runner_name,
        email: item.runner_email,
        phone: item.runner_phone,
        accountStatus: item.runner_account_status,
        verificationStatus:
          item.runner_verification_status,
        serviceArea: item.service_area,
      },

      documents:
        documentsByRequest.get(item.id) ?? [],
    }));

    return response({
      ok: true,
      requests: shapedRequests,
      total: shapedRequests.length,
      filter: statuses,
    });
  } catch (cause) {
    console.error(
      "[SaMi Admin vehicle review] Queue retrieval failed.",
      cause instanceof Error
        ? cause.message
        : "Unknown database error.",
    );

    return response(
      {
        ok: false,
        error:
          "Vehicle replacement requests could not be loaded.",
      },
      503,
    );
  }
}
