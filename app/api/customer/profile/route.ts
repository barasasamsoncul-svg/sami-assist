import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { createR2ReadUrl } from "@/lib/storage/r2";
import { query as runnerQuery } from "@/apps/runner/server/db";

export const runtime = "nodejs";

function error(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

function isNative(request: Request) {
  return (
    request.headers.get("x-sami-client") === "native" &&
    !request.headers.get("origin")
  );
}

async function customerFromRequest(request: Request) {
  if (!isNative(request)) {
    return { error: error("This endpoint is available through the SaMi app.", 403) };
  }

  const user = await getCurrentUser(request).catch(() => null);

  if (!user) {
    return { error: error("Sign in to continue.", 401) };
  }

  if (user.role !== "customer") {
    return { error: error("Only customer profiles are available here.", 403) };
  }

  return { user };
}

export async function GET(request: Request) {
  const auth = await customerFromRequest(request);
  if (auth.error) return auth.error;

  try {
    const result = await query<{
      id: string;
      full_name: string;
      email: string;
      phone: string | null;
      avatar_key: string | null;
      email_verified_at: string | null;
      phone_verified_at: string | null;
    }>(
      `SELECT
         id,
         full_name,
         email,
         phone,
         avatar_key,
         email_verified_at,
         phone_verified_at
       FROM public.users
       WHERE id = $1
         AND role = 'customer'
         AND is_active = true
       LIMIT 1`,
      [auth.user.id],
    );

    const profile = result.rows[0];

    if (!profile) {
      return error("Your customer profile could not be found.", 404);
    }
    
    let rating = {
  average: null as number | null,
  count: 0,
  available: false,
};

let cancellation = {
  rate: 0,
  cancelledCount: 0,
  acceptedCount: 0,
  available: false,
};

try {
  const customerErrands = await query<{ id: string }>(
    `SELECT id::text AS id
     FROM public.errands
     WHERE customer_id = $1::uuid`,
    [profile.id],
  );

  const errandRefs = customerErrands.rows.map((item) => item.id);

  if (errandRefs.length === 0) {
    rating = { average: 5, count: 0, available: true };
    cancellation = {
      rate: 0,
      cancelledCount: 0,
      acceptedCount: 0,
      available: true,
    };
  } else {
    const [ratingResult, cancellationResult] = await Promise.all([
      runnerQuery<{
        average: number | string;
        count: number | string;
      }>(
        `SELECT
           COALESCE(ROUND(AVG(recent.score)::numeric, 2), 5.00) AS average,
           COUNT(*)::int AS count
         FROM (
           SELECT score
           FROM public.runner_customer_ratings
           WHERE customer_errand_ref = ANY($1::text[])
           ORDER BY created_at DESC, id DESC
           LIMIT 50
         ) AS recent`,
        [errandRefs],
      ),

      runnerQuery<{
        accepted_count: number | string;
        cancelled_count: number | string;
      }>(
        `WITH recent_accepted_jobs AS (
           SELECT id
           FROM public.runner_jobs
           WHERE customer_errand_ref = ANY($1::text[])
             AND accepted_runner_id IS NOT NULL
             AND accepted_at IS NOT NULL
           ORDER BY accepted_at DESC, id DESC
           LIMIT 50
         )
         SELECT
           COUNT(DISTINCT jobs.id)::int AS accepted_count,
           COUNT(DISTINCT cancellations.job_id)
             FILTER (
               WHERE cancellations.cancelled_by = 'customer'
                 AND cancellations.cancellation_stage
                   IN ('accepted', 'in_progress')
             )::int AS cancelled_count
         FROM recent_accepted_jobs AS jobs
         LEFT JOIN public.runner_job_cancellations AS cancellations
           ON cancellations.job_id = jobs.id`,
        [errandRefs],
      ),
    ]);

    const ratingRow = ratingResult.rows[0];
    const cancellationRow = cancellationResult.rows[0];

    const acceptedCount = Number(cancellationRow?.accepted_count ?? 0);
    const cancelledCount = Number(cancellationRow?.cancelled_count ?? 0);

    rating = {
      average: Number(ratingRow?.average ?? 5),
      count: Number(ratingRow?.count ?? 0),
      available: true,
    };

    cancellation = {
      rate: acceptedCount > 0
        ? Number(((cancelledCount / acceptedCount) * 100).toFixed(1))
        : 0,
      cancelledCount,
      acceptedCount,
      available: true,
    };
  }
} catch (cause) {
  console.error(
    "[SaMi customer profile] Performance lookup failed.",
    cause instanceof Error ? cause.message : "unknown error",
  );
}

    const avatarUrl = profile.avatar_key
      ? await createR2ReadUrl(profile.avatar_key)
      : null;

    return NextResponse.json(
      {
        profile: {
          id: profile.id,
          full_name: profile.full_name,
          email: profile.email,
          phone: profile.phone,
          avatar_url: avatarUrl,
          email_verified: Boolean(profile.email_verified_at),
          phone_verified: Boolean(profile.phone_verified_at),
          email_verified_at: profile.email_verified_at,
          phone_verified_at: profile.phone_verified_at,
          rating,
          cancellation,
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (cause) {
    console.error(
      "[SaMi customer profile] Read failed.",
      cause instanceof Error ? cause.message : "unknown error",
    );
    return error("Your profile could not be loaded right now.", 503);
  }
}

export async function POST(request: Request) {
  const auth = await customerFromRequest(request);
  if (auth.error) return auth.error;

  const payload: unknown = await request.json().catch(() => null);

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return error("Invalid profile details.");
  }

  const suppliedName = (payload as Record<string, unknown>).fullName;

  if (typeof suppliedName !== "string") {
    return error("Enter your full name.");
  }

  const fullName = suppliedName.trim().replace(/\s+/g, " ");

  if (fullName.length < 2 || fullName.length > 120) {
    return error("Your name must be between 2 and 120 characters.");
  }

  try {
    const result = await query<{
      id: string;
      full_name: string;
      email: string;
      phone: string | null;
    }>(
      `UPDATE public.users
       SET full_name = $2,
           updated_at = now()
       WHERE id = $1
         AND role = 'customer'
         AND is_active = true
       RETURNING id, full_name, email, phone`,
      [auth.user.id, fullName],
    );

    const user = result.rows[0];

    if (!user) {
      return error("Your customer profile could not be found.", 404);
    }

    return NextResponse.json({
      ok: true,
      message: "Your profile has been updated.",
      user,
    });
  } catch (cause) {
    console.error(
      "[SaMi customer profile] Update failed.",
      cause instanceof Error ? cause.message : "unknown error",
    );
    return error("Your profile could not be updated right now.", 503);
  }
}