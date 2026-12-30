import { NextResponse } from "next/server";

import { authenticateAdmin, isSameOrigin } from "@/apps/admin/server/auth";
import { databasePool as runnerDatabasePool, query as runnerQuery } from "@/apps/runner/server/db";
import { DEFAULT_CUSTOMER_REPUTATION_POLICY } from "@/apps/runner/server/customer-reputation.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const response = (body: object, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store, private" },
  });

const POLICY_KEYS = [
  "rating_1", "rating_2", "rating_3", "rating_4", "rating_5",
  "customer_cancellation",
] as const;

function hasAtMostTwoDecimalPlaces(value: number): boolean {
  return Math.abs(value - Number(value.toFixed(2))) < 1e-9;
}

function parsePolicyRows(rows: Array<{ policy_key: string; adjustment: string | number }>) {
  const ratingDeltas: Record<1 | 2 | 3 | 4 | 5, number> = {
    ...DEFAULT_CUSTOMER_REPUTATION_POLICY.ratingDeltas,
  };
  let cancellationDelta: number = DEFAULT_CUSTOMER_REPUTATION_POLICY.cancellationDelta;
  for (const row of rows) {
    const value = Number(row.adjustment);
    if (!Number.isFinite(value)) continue;
    if (row.policy_key.startsWith("rating_")) {
      const score = Number(row.policy_key.slice(-1)) as 1 | 2 | 3 | 4 | 5;
      if (score >= 1 && score <= 5) ratingDeltas[score] = value;
    } else if (row.policy_key === "customer_cancellation") {
      cancellationDelta = value;
    }
  }
  return { ratingDeltas, cancellationDelta };
}

export async function GET(request: Request) {
  const auth = await authenticateAdmin(request);
  if (auth.response) return auth.response;
  try {
    const result = await runnerQuery<{ policy_key: string; adjustment: string | number }>(
      `SELECT policy_key, adjustment
       FROM public.runner_customer_reputation_policy
       ORDER BY policy_key`,
    );
    return response({ ok: true, policy: parsePolicyRows(result.rows), storageReady: true });
  } catch (cause) {
    if (cause && typeof cause === "object" && (cause as { code?: unknown }).code === "42P01") {
      return response({ ok: true, policy: DEFAULT_CUSTOMER_REPUTATION_POLICY, storageReady: false });
    }
    console.error("[SaMi admin Customer reputation policy] Load failed.", cause);
    return response({ ok: false, error: "Customer reputation policy could not be loaded." }, 503);
  }
}

export async function PATCH(request: Request) {
  if (!isSameOrigin(request)) return response({ ok: false, error: "Invalid request origin." }, 403);
  const auth = await authenticateAdmin(request);
  if (auth.response) return auth.response;

  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return response({ ok: false, error: "Customer reputation policy is required." }, 400);
  }
  const value = body as Record<string, unknown>;
  const deltas = value.ratingDeltas;
  const cancellationDelta = value.cancellationDelta;
  if (!deltas || typeof deltas !== "object" || Array.isArray(deltas)) {
    return response({ ok: false, error: "All five star-rating adjustments are required." }, 400);
  }

  const raw = deltas as Record<string, unknown>;
  const adjustments: Record<string, number> = {};
  for (const score of [1, 2, 3, 4, 5] as const) {
    const delta = raw[String(score)];
    if (typeof delta !== "number" || !Number.isFinite(delta) || delta < -5 || delta > 5 ||
        !hasAtMostTwoDecimalPlaces(delta)) {
      return response({ ok: false, error: `The ${score}-star adjustment must be between -5.00 and 5.00 with at most two decimal places.` }, 400);
    }
    adjustments[`rating_${score}`] = delta;
  }

  if (adjustments.rating_1 > 0 || adjustments.rating_2 > 0 ||
      adjustments.rating_3 !== 0 || adjustments.rating_4 < 0 || adjustments.rating_5 < 0) {
    return response({ ok: false, error: "One- and two-star ratings must not increase reputation, three stars must remain neutral, and four- and five-star ratings must not decrease it." }, 400);
  }
  if (typeof cancellationDelta !== "number" || !Number.isFinite(cancellationDelta) ||
      cancellationDelta > 0 || cancellationDelta < -5 ||
      !hasAtMostTwoDecimalPlaces(cancellationDelta)) {
    return response({ ok: false, error: "The Customer cancellation adjustment must be between -5.00 and 0.00 with at most two decimal places." }, 400);
  }
  adjustments.customer_cancellation = cancellationDelta;

  const client = await runnerDatabasePool().connect();
  try {
    await client.query("BEGIN");
    for (const policyKey of POLICY_KEYS) {
      await client.query(
        `INSERT INTO public.runner_customer_reputation_policy (policy_key, adjustment, updated_at)
         VALUES ($1, $2, now())
         ON CONFLICT (policy_key) DO UPDATE
         SET adjustment = EXCLUDED.adjustment, updated_at = now()`,
        [policyKey, adjustments[policyKey]],
      );
    }
    await client.query("COMMIT");
    return response({
      ok: true,
      message: "Customer reputation policy saved. Existing ledger entries were not changed.",
      policy: {
        ratingDeltas: {
          1: adjustments.rating_1, 2: adjustments.rating_2, 3: adjustments.rating_3,
          4: adjustments.rating_4, 5: adjustments.rating_5,
        },
        cancellationDelta: adjustments.customer_cancellation,
      },
    });
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("[SaMi admin Customer reputation policy] Save failed.", cause);
    return response({ ok: false, error: "Customer reputation policy could not be saved. Apply the Runner database migration and retry." }, 503);
  } finally {
    client.release();
  }
}
