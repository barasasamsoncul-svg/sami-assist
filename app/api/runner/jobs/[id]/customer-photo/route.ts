import { NextResponse } from "next/server";

import { authenticateRunner } from "@/apps/runner/server/auth";
import { query as runnerQuery } from "@/apps/runner/server/db";
import { query as customerQuery } from "@/lib/db";
import {
  createR2ReadUrl,
  isCustomerAvatarKey,
} from "@/lib/storage/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

type RouteContext = {
  params: Promise<{ id: string }> | { id: string };
};

type ActiveJobAccess = {
  customer_errand_ref: string;
};

type CustomerAvatarRow = {
  customer_id: string;
  avatar_key: string | null;
};

const PHOTO_URL_TTL_MS = 60 * 60 * 1000;

function responseError(message: string, status: number) {
  return NextResponse.json(
    { error: message },
    {
      status,
      headers: { "Cache-Control": "no-store, private" },
    },
  );
}

function emptyPhotoResponse() {
  return NextResponse.json(
    { photoUrl: null, expiresAt: null },
    {
      headers: { "Cache-Control": "no-store, private" },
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

export async function GET(request: Request, context: RouteContext) {
  try {
    const auth = await authenticateRunner(request);
    if (auth.response) return auth.response;

    const { id: jobId } = await context.params;
    if (!isUuid(jobId)) {
      return responseError("A valid Runner job is required.", 400);
    }

    // Resolve only the active automatic-dispatch job belonging to this Runner.
    const jobResult = await runnerQuery<ActiveJobAccess>(
      `SELECT customer_errand_ref
       FROM public.runner_jobs
       WHERE id = $1::uuid
         AND accepted_runner_id = $2::uuid
         AND source_projection->>'source' = 'automatic_dispatch'
         AND status IN ('accepted', 'in_progress')
       LIMIT 1`,
      [jobId, auth.runner.id],
    );
    const job = jobResult.rows[0];
    if (!job?.customer_errand_ref) {
      return emptyPhotoResponse();
    }

    // The Customer profile image is returned only while this authenticated
    // Runner still owns the active errand.
    const profileResult = await customerQuery<CustomerAvatarRow>(
      `SELECT
         e.customer_id::text AS customer_id,
         u.avatar_key
       FROM public.errands AS e
       INNER JOIN public.users AS u
         ON u.id = e.customer_id
        AND u.role = 'customer'
        AND u.is_active = true
       WHERE e.id::text = $1
         AND e.status IN ('assigned', 'accepted', 'in_progress')
       LIMIT 1`,
      [job.customer_errand_ref],
    );
    const profile = profileResult.rows[0];
    if (!profile?.customer_id || !profile.avatar_key) {
      return emptyPhotoResponse();
    }

    // Only sign an avatar stored under this Customer's own namespace.
    if (!isCustomerAvatarKey(profile.customer_id, profile.avatar_key)) {
      return responseError("The Customer profile photo could not be verified.", 502);
    }

    const photoUrl = await createR2ReadUrl(profile.avatar_key);
    return NextResponse.json(
      {
        photoUrl,
        expiresAt: new Date(Date.now() + PHOTO_URL_TTL_MS).toISOString(),
      },
      {
        headers: { "Cache-Control": "no-store, private" },
      },
    );
  } catch (cause) {
    console.error(
      "[Runner Customer profile photo]",
      cause instanceof Error ? cause.message : "Unknown profile photo error.",
    );
    return responseError("Could not retrieve the Customer profile photo.", 503);
  }
}
