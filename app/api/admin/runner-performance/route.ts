import {
  findDuplicatePointRuleKey,
  validateTierThresholdProgression,
} from "@/apps/runner/server/performance-config-validation";

import { NextResponse } from "next/server";

import {
  authenticateAdmin,
  isSameOrigin,
} from "@/apps/admin/server/auth";
import { databasePool, query as runnerQuery } from "@/apps/runner/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const response = (body: object, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store, private" },
  });

export async function GET(request: Request) {
  const auth = await authenticateAdmin(request);
  if (auth.response) return auth.response;

  try {
    const [tiers, rules, runnerMetrics] = await Promise.all([
      runnerQuery(
        `SELECT tier_key, label, sort_order, points_required,
                maximum_cancellation_rate, is_active
         FROM public.runner_performance_tiers
         ORDER BY sort_order ASC`,
      ),
      runnerQuery(
        `SELECT event_type, severity, label, points, qualification_threshold_percent, is_active
         FROM public.runner_performance_point_rules
         ORDER BY event_type ASC, severity ASC`,
      ),
      runnerQuery(
        `SELECT
           account.id::text AS runner_id,
           COALESCE(NULLIF(trim(account.full_name), ''), 'Runner') AS runner_name,
           account.account_status,
           COALESCE(decisions.sample_size, 0)::int AS decision_count,
           COALESCE(decisions.accepted_count, 0)::int AS accepted_count,
           COALESCE(decisions.declined_count, 0)::int AS declined_count,
           COALESCE(decisions.expired_count, 0)::int AS expired_count,
           GREATEST(
             0,
             LEAST(
               100,
               100
                 + COALESCE(decisions.accepted_count, 0)
                 - COALESCE(decisions.declined_count, 0)
                 - COALESCE(decisions.expired_count, 0)
             )
           )::int AS acceptance_score
         FROM public.runner_accounts AS account
         LEFT JOIN LATERAL (
           SELECT
             COUNT(*)::int AS sample_size,
             COUNT(*) FILTER (WHERE offer.offer_status = 'accepted')::int AS accepted_count,
             COUNT(*) FILTER (WHERE offer.offer_status = 'declined')::int AS declined_count,
             COUNT(*) FILTER (WHERE offer.offer_status = 'expired')::int AS expired_count
           FROM public.runner_job_offers AS offer
           WHERE offer.runner_id = account.id
             AND offer.offer_status IN ('accepted', 'declined', 'expired')
         ) AS decisions ON true
         WHERE account.account_status <> 'closed'
         ORDER BY runner_name ASC, account.id
         LIMIT 500`,
      ),
    ]);
    return response({
      ok: true,
      tiers: tiers.rows,
      pointRules: rules.rows,
      runnerMetrics: runnerMetrics.rows,
    });
  } catch (cause) {
    console.error("[SaMi admin performance config] Load failed.", cause);
    return response({ ok: false, error: "Performance configuration could not be loaded." }, 503);
  }
}

export async function PATCH(request: Request) {
  if (!isSameOrigin(request)) {
    return response({ ok: false, error: "Invalid request origin." }, 403);
  }

  const auth = await authenticateAdmin(request);
  if (auth.response) return auth.response;

  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return response({ ok: false, error: "Performance settings are required." }, 400);
  }

  const value = body as Record<string, unknown>;
  const tiers = value.tiers === undefined ? [] : value.tiers;
  const pointRules = value.pointRules === undefined ? [] : value.pointRules;

  if (!Array.isArray(tiers) || !Array.isArray(pointRules)) {
    return response({ ok: false, error: "Tier and point-rule settings must be arrays." }, 400);
  }
  if (tiers.length > 10 || pointRules.length > 20) {
    return response({ ok: false, error: "Too many performance settings were submitted." }, 400);
  }

  for (const item of tiers) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return response({ ok: false, error: "Invalid tier configuration." }, 400);
    }
    const tier = item as Record<string, unknown>;
    if (
      typeof tier.tierKey !== "string" ||
      !/^[a-z][a-z0-9_-]{1,39}$/.test(tier.tierKey) ||
      (tier.pointsRequired !== null &&
        (!Number.isInteger(tier.pointsRequired) || Number(tier.pointsRequired) < 0)) ||
      typeof tier.maximumCancellationRate !== "number" ||
      !Number.isFinite(tier.maximumCancellationRate) ||
      tier.maximumCancellationRate < 0 ||
      tier.maximumCancellationRate > 4
    ) {
      return response({ ok: false, error: "Each tier needs a valid key and non-negative point threshold." }, 400);
    }
  }

  for (const item of pointRules) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return response({ ok: false, error: "Invalid point rule." }, 400);
    }
  }
  const duplicatePointRule = findDuplicatePointRuleKey(
    (pointRules as Array<Record<string, unknown>>).map((rule) => ({
      eventType: rule.eventType,
      severity: rule.severity,
    })),
  );
  if (duplicatePointRule) {
    return response({
      ok: false,
      error: `Duplicate point rule submitted for ${duplicatePointRule.eventType} / ${duplicatePointRule.severity}.`,
    }, 400);
  }

  const allowedPointEvents = new Set([
    "errand_completed",
    "positive_customer_rating",
    "acceptance_rate_qualified",
    "low_cancellation_rate",
    "verified_complaint",
    "verified_general_issue",
    "verified_behaviour",
    "good_behaviour",
  ]);
  const severityEvents = new Set([
    "verified_complaint",
    "verified_general_issue",
    "verified_behaviour",
  ]);
  const allowedSeverities = new Set(["all", "minor", "moderate", "serious", "critical"]);
  const qualificationEvents = new Set([
    "acceptance_rate_qualified",
    "low_cancellation_rate",
  ]);
  const positivePointEvents = new Set([
    "errand_completed",
    "positive_customer_rating",
    "acceptance_rate_qualified",
    "low_cancellation_rate",
    "good_behaviour",
  ]);
  const deductionPointEvents = new Set([
    "verified_complaint",
    "verified_general_issue",
    "verified_behaviour",
  ]);
  for (const item of pointRules) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return response({ ok: false, error: "Invalid point rule." }, 400);
    }
    const rule = item as Record<string, unknown>;
    const severity = rule.severity === undefined ? "all" : rule.severity;
    if (
      typeof rule.eventType !== "string" ||
      !allowedPointEvents.has(rule.eventType) ||
      typeof severity !== "string" ||
      !allowedSeverities.has(severity) ||
      (!severityEvents.has(String(rule.eventType)) && severity !== "all") ||
      typeof rule.label !== "string" ||
      rule.label.trim().length < 2 ||
      rule.label.trim().length > 100 ||
      !Number.isInteger(rule.points) ||
      Number(rule.points) < -100000 ||
      Number(rule.points) > 100000 ||
      (rule.isActive !== undefined && typeof rule.isActive !== "boolean") ||
      (rule.qualificationThresholdPercent !== null &&
        rule.qualificationThresholdPercent !== undefined &&
        (typeof rule.qualificationThresholdPercent !== "number" ||
          !Number.isFinite(rule.qualificationThresholdPercent) ||
          rule.qualificationThresholdPercent < 0 ||
          rule.qualificationThresholdPercent > 100)) ||
      (qualificationEvents.has(String(rule.eventType)) &&
        (typeof rule.qualificationThresholdPercent !== "number" ||
          !Number.isFinite(rule.qualificationThresholdPercent) ||
          rule.qualificationThresholdPercent < 0 ||
          rule.qualificationThresholdPercent > 100)) ||
      (rule.isActive !== false && positivePointEvents.has(String(rule.eventType)) && Number(rule.points) <= 0) ||
      (rule.isActive !== false && deductionPointEvents.has(String(rule.eventType)) && Number(rule.points) >= 0)
    ) {
      return response({ ok: false, error: "A point rule has an invalid event, label, point value or active state." }, 400);
    }
  }

  const client = await databasePool().connect();
  try {
    await client.query("BEGIN");

    const currentTiers = await client.query<{
      tier_key: string;
      sort_order: number;
      points_required: number | null;
    }>(
      `SELECT tier_key, sort_order, points_required
       FROM public.runner_performance_tiers
       ORDER BY sort_order ASC
       FOR UPDATE`,
    );
    const tierValidationError = validateTierThresholdProgression(
      currentTiers.rows.map((tier) => ({
        tierKey: tier.tier_key,
        sortOrder: tier.sort_order,
        pointsRequired: tier.points_required,
      })),
      (tiers as Array<Record<string, unknown>>).map((tier) => ({
        tierKey: String(tier.tierKey),
        pointsRequired: tier.pointsRequired as number | null,
      })),
    );
    if (tierValidationError) {
      await client.query("ROLLBACK");
      return response({ ok: false, error: tierValidationError }, 400);
    }

    for (const item of tiers as Array<Record<string, unknown>>) {
      const result = await client.query(
        `UPDATE public.runner_performance_tiers
         SET points_required = $2,
             maximum_cancellation_rate = $3,
             updated_at = now()
         WHERE tier_key = $1
         RETURNING tier_key`,
        [item.tierKey, item.pointsRequired, item.maximumCancellationRate],
      );
      if (!result.rows[0]) {
        await client.query("ROLLBACK");
        return response({ ok: false, error: `Unknown tier: ${String(item.tierKey)}.` }, 404);
      }
    }

    for (const item of pointRules as Array<Record<string, unknown>>) {
      await client.query(
        `INSERT INTO public.runner_performance_point_rules
           (event_type, severity, label, points, qualification_threshold_percent, is_active, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, now())
         ON CONFLICT (event_type, severity) DO UPDATE SET
           label = EXCLUDED.label,
           points = EXCLUDED.points,
           qualification_threshold_percent = EXCLUDED.qualification_threshold_percent,
           is_active = EXCLUDED.is_active,
           updated_at = now()`,
        [
          item.eventType,
          item.severity ?? "all",
          String(item.label).trim(),
          item.points,
          item.qualificationThresholdPercent ?? null,
          item.isActive !== false,
        ],
      );
    }

    await client.query("COMMIT");
    return response({ ok: true, message: "Performance configuration saved." });
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("[SaMi admin performance config] Save failed.", cause);
    return response({ ok: false, error: "Performance configuration could not be saved." }, 503);
  } finally {
    client.release();
  }
}
