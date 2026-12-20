import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth";

import {
  databasePool as customerDatabasePool,
} from "@/lib/db";

import {
  databasePool as runnerDatabasePool,
} from "@/apps/runner/server/db";

import {
  createR2ReadUrl,
} from "@/lib/storage/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

type RouteContext = {
  params: Promise<{ id: string }> | { id: string };
};

type CustomerErrandAccess = {
  id: string;
  status: string;
  provider_id: string | null;
  runner_ref: string | null;
  runner_job_status: string | null;
};

type RunnerPhotoRow = {
  storage_key: string;
};

const PROFILE_VISIBLE_STATUSES = new Set([
  "accepted",
  "in_progress",
  "completion_submitted",
]);

const PHOTO_URL_TTL_MS = 60 * 60 * 1000;

function respond(message: string, status: number) {
  return NextResponse.json(
    { error: message },
    {
      status,
      headers: {
        "Cache-Control": "no-store, private",
      },
    },
  );
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function emptyPhotoResponse() {
  return NextResponse.json(
    {
      photoUrl: null,
      expiresAt: null,
    },
    {
      headers: {
        "Cache-Control": "no-store, private",
      },
    },
  );
}

export async function GET(
  request: Request,
  context: RouteContext,
) {
  try {
    const user = await getCurrentUser(request);

    if (!user) {
      return respond(
        "Authentication is required.",
        401,
      );
    }

    if (user.role !== "customer") {
      return respond(
        "Customer access is required.",
        403,
      );
    }

    const params = await context.params;
    const errandId = params?.id;

    if (!isUuid(errandId)) {
      return respond(
        "Invalid errand identifier.",
        400,
      );
    }

    // Verify ownership and active Runner profile access
    // in the Customer database first.
    const customerResult =
      await customerDatabasePool().query<CustomerErrandAccess>(
        `SELECT
           e.id::text AS id,
           e.status,
           e.provider_id::text AS provider_id,
           p.runner_ref,
           p.runner_job_status

         FROM public.errands AS e

         LEFT JOIN public.customer_runner_assignment_projection AS p
           ON p.errand_id = e.id

         WHERE e.id = $1::uuid
           AND e.customer_id = $2

         LIMIT 1`,
        [
          errandId,
          user.id,
        ],
      );

    const errand = customerResult.rows[0];

    if (!errand) {
      return respond(
        "Errand not found.",
        404,
      );
    }

    // Do not expose automatic Runner photos through
    // a legacy Customer-provider assignment.
    if (errand.provider_id !== null) {
      return emptyPhotoResponse();
    }

    // Only show the photo during an active accepted assignment.
    if (
      !isUuid(errand.runner_ref) ||
      !PROFILE_VISIBLE_STATUSES.has(errand.status) ||
      !PROFILE_VISIBLE_STATUSES.has(
        errand.runner_job_status ?? "",
      )
    ) {
      return emptyPhotoResponse();
    }

    // Retrieve only the approved onboarding profile photo
    // belonging to this exact accepted Runner and errand.
    const runnerResult =
      await runnerDatabasePool().query<RunnerPhotoRow>(
        `SELECT
           d.storage_key

         FROM public.runner_jobs AS j

         INNER JOIN public.runner_accounts AS a
           ON a.id = j.accepted_runner_id

         INNER JOIN public.runner_verification_documents AS d
           ON d.runner_id = a.id

         WHERE j.customer_errand_ref = $1
           AND j.accepted_runner_id = $2::uuid

           AND j.source_projection->>'source'
             = 'automatic_dispatch'

           AND j.status IN (
             'accepted',
             'in_progress',
             'completion_submitted'
           )

           AND a.verification_status = 'approved'

           AND d.document_type = 'profile_photo'
           AND d.requirement_key = 'identity_profile_photo'
           AND d.review_status = 'approved'
           AND d.storage_key IS NOT NULL

         ORDER BY
           d.reviewed_at DESC NULLS LAST,
           d.submitted_at DESC,
           d.id DESC

         LIMIT 1`,
        [
          errand.id,
          errand.runner_ref,
        ],
      );

    const photo = runnerResult.rows[0];

    if (!photo?.storage_key) {
      return emptyPhotoResponse();
    }

    // Enforce the expected Runner-specific storage location.
    const expectedPrefix =
      `runners/${errand.runner_ref}/verification/identity_profile_photo/`;

    if (
      !photo.storage_key.startsWith(expectedPrefix) ||
      photo.storage_key.includes("..") ||
      photo.storage_key.includes("\\")
    ) {
      return respond(
        "The Runner profile photo could not be verified.",
        502,
      );
    }

    // Generate a private, temporary R2 read URL.
    const photoUrl = await createR2ReadUrl(
      photo.storage_key,
    );

    return NextResponse.json(
      {
        photoUrl,
        expiresAt: new Date(
          Date.now() + PHOTO_URL_TTL_MS,
        ).toISOString(),
      },
      {
        headers: {
          "Cache-Control": "no-store, private",
        },
      },
    );
  } catch (cause) {
    console.error(
      "[Customer Runner profile photo]",
      cause instanceof Error
        ? cause.message
        : "Unknown profile photo error.",
    );

    return respond(
      "Could not retrieve the Runner profile photo.",
      503,
    );
  }
}