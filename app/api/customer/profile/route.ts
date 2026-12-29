import { NextResponse } from "next/server";
import { percentageRate } from "@/apps/runner/server/reputation-performance-metrics.mjs";
import { DEFAULT_CUSTOMER_REPUTATION_POLICY } from "@/apps/runner/server/customer-reputation.mjs";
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
    
    let rating: {
      score: number;
      count: number;
      deduction: number;
      policy: {
        ratingDeltas: Record<1 | 2 | 3 | 4 | 5, number>;
        cancellationDelta: number;
      };
      available: boolean;
    } = {
      score: 5,
      count: 0,
      deduction: 0,
      policy: {
        ratingDeltas: { ...DEFAULT_CUSTOMER_REPUTATION_POLICY.ratingDeltas },
        cancellationDelta: DEFAULT_CUSTOMER_REPUTATION_POLICY.cancellationDelta,
      },
      available: true,
    };
    let cancellation = {
      rate: 0,
      cancelledCount: 0,
      errandCount: 0,
      available: true,
    };

    try {
      const customerErrands = await query<{
        id: string;
        status: string;
        customer_cancelled: boolean;
      }>(
        `SELECT
           e.id::text AS id,
           e.status,
           EXISTS (
             SELECT 1
             FROM public.errand_events AS event
             WHERE event.errand_id = e.id
               AND event.event_type = 'customer_cancelled'
           ) AS customer_cancelled
         FROM public.errands AS e
         WHERE e.customer_id = $1::uuid`,
        [profile.id],
      );
      const errandRefs = customerErrands.rows.map((item) => item.id);
      // Only completed errands and Customer-attributable cancellations belong
      // in this metric. Runner, SaMi and Admin cancellations are excluded.
      const finalizedErrandRefs = customerErrands.rows
        .filter((item) =>
          item.status === "completed" ||
          (item.status === "cancelled" && item.customer_cancelled)
        )
        .map((item) => item.id);

      const [feedbackResult, reputationResult, cancellationResult, policyResult] =
        await Promise.all([
          runnerQuery<{ count: number | string }>(
            `SELECT COUNT(*)::int AS count
             FROM public.runner_customer_ratings
             WHERE customer_errand_ref = ANY($1::text[])`,
            [errandRefs],
          ),
          runnerQuery<{ current_score: number | string }>(
            `SELECT current_score
             FROM public.runner_customer_reputation_balances
             WHERE customer_ref = $1
             LIMIT 1`,
            [profile.id],
          ),
          runnerQuery<{ cancelled_count: number | string }>(
            `SELECT COUNT(DISTINCT source_ref)::int AS cancelled_count
             FROM public.runner_reputation_events
             WHERE subject_type = 'customer'
               AND subject_ref = $1
               AND event_type = 'customer_cancellation'
               AND source_ref = ANY($2::text[])`,
            [profile.id, finalizedErrandRefs],
          ),
          runnerQuery<{ policy_key: string; adjustment: number | string }>(
            `SELECT policy_key, adjustment
             FROM public.runner_customer_reputation_policy`,
          ),
        ]);

      const feedback = feedbackResult.rows[0];
      const policy: {
        ratingDeltas: Record<1 | 2 | 3 | 4 | 5, number>;
        cancellationDelta: number;
      } = {
        ratingDeltas: { ...DEFAULT_CUSTOMER_REPUTATION_POLICY.ratingDeltas },
        cancellationDelta: DEFAULT_CUSTOMER_REPUTATION_POLICY.cancellationDelta,
      };
      for (const row of policyResult.rows) {
        const adjustment = Number(row.adjustment);
        if (!Number.isFinite(adjustment)) continue;
        if (/^rating_[1-5]$/.test(row.policy_key)) {
          const score = Number(row.policy_key.slice(-1)) as 1 | 2 | 3 | 4 | 5;
          policy.ratingDeltas[score] = adjustment;
        } else if (row.policy_key === "customer_cancellation") {
          policy.cancellationDelta = adjustment;
        }
      }
      const currentScore = Number(reputationResult.rows[0]?.current_score ?? 5);
      const deduction = Math.max(0, 5 - currentScore);
      const errandCount = finalizedErrandRefs.length;
      const cancelledCount = Number(cancellationResult.rows[0]?.cancelled_count ?? 0);

      rating = {
        score: Number(currentScore.toFixed(2)),
        count: Number(feedback?.count ?? 0),
        deduction: Number(deduction.toFixed(2)),
        policy,
        available: true,
      };

      cancellation = {
        rate: percentageRate(cancelledCount, errandCount) ?? 0,
        cancelledCount,
        errandCount,
        available: true,
      };
    } catch (cause) {
      console.error(
        "[SaMi customer profile] Reputation lookup failed.",
        cause instanceof Error ? cause.message : "unknown error",
      );
      rating.available = false;
      cancellation.available = false;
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