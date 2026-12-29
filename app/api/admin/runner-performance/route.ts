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
                maximum_cancellation_rate, is_active, purpose, benefits,
                minimum_acceptance_score, minimum_rating,
                minimum_completed_errands, dispatch_distance_credit_meters,
                support_priority, support_response_target_minutes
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
           GREATEST(0, LEAST(100,
             100
               + COALESCE(decisions.accepted_count, 0)
               - COALESCE(decisions.declined_count, 0)
               - COALESCE(decisions.expired_count, 0)
           ))::int AS acceptance_score,
           COALESCE(current_tier.tier_key, 'silver') AS current_tier_key,
           COALESCE(current_tier.label, 'Silver') AS current_tier_label,
           current_tier.points_required AS current_tier_points,
           COALESCE(performance_points.points, 0)::int AS performance_points,
           next_tier.label AS next_tier_label,
           next_tier.points_required AS next_tier_points,
           COALESCE(cancellation.sample_size, 0)::int AS cancellation_sample_size,
           CASE WHEN cancellation.sample_size = 0 THEN NULL
             ELSE ROUND(cancellation.cancellation_count::numeric
               / cancellation.sample_size * 100, 2)
           END AS cancellation_rate
         FROM public.runner_accounts AS account
         LEFT JOIN LATERAL (
           SELECT
             COUNT(*)::int AS sample_size,
             COUNT(*) FILTER (WHERE offer.offer_status = 'accepted')::int AS accepted_count,
             COUNT(*) FILTER (WHERE offer.offer_status = 'declined')::int AS declined_count,
             COUNT(*) FILTER (WHERE offer.offer_status = 'expired')::int AS expired_count
           FROM (
             SELECT offer.offer_status
             FROM public.runner_job_offers AS offer
             WHERE offer.runner_id = account.id
               AND offer.offer_status IN ('accepted', 'declined', 'expired')
             ORDER BY COALESCE(offer.responded_at, offer.expires_at, offer.created_at) DESC,
                      offer.created_at DESC, offer.id DESC
             LIMIT 100
           ) AS offer
         ) AS decisions ON true
         LEFT JOIN LATERAL (
           SELECT history.tier_after_key
           FROM public.runner_performance_tier_history AS history
           WHERE history.runner_id = account.id
           ORDER BY history.period_end DESC, history.evaluated_at DESC
           LIMIT 1
         ) AS latest_tier ON true
         LEFT JOIN public.runner_performance_tiers AS current_tier
           ON current_tier.tier_key = COALESCE(latest_tier.tier_after_key, 'silver')
         LEFT JOIN LATERAL (
           SELECT candidate.label, candidate.points_required
           FROM public.runner_performance_tiers AS candidate
           WHERE candidate.is_active = true
             AND candidate.sort_order > current_tier.sort_order
           ORDER BY candidate.sort_order ASC
           LIMIT 1
         ) AS next_tier ON true
         LEFT JOIN LATERAL (
           SELECT COALESCE(SUM(event.points), 0)::int AS points
           FROM public.runner_performance_point_events AS event
           WHERE event.runner_id = account.id
             AND event.period_start = date_trunc('quarter', now())::date
         ) AS performance_points ON true
         LEFT JOIN LATERAL (
           SELECT
             COUNT(*)::int AS sample_size,
             COUNT(*) FILTER (WHERE recent.runner_cancelled)::int AS cancellation_count
           FROM (
             SELECT
               history_jobs.id,
               (runner_cancellation.id IS NOT NULL) AS runner_cancelled
             FROM public.runner_jobs AS history_jobs
             LEFT JOIN LATERAL (
               SELECT cancellation.id, cancellation.created_at
               FROM public.runner_job_cancellations AS cancellation
               WHERE cancellation.job_id = history_jobs.id
                 AND cancellation.runner_id = account.id
                 AND cancellation.cancelled_by = 'runner'
                 AND cancellation.cancellation_stage IN ('accepted', 'in_progress')
               ORDER BY cancellation.created_at DESC, cancellation.id DESC
               LIMIT 1
             ) AS runner_cancellation ON true
             WHERE history_jobs.accepted_runner_id = account.id
               AND history_jobs.accepted_at IS NOT NULL
               AND (history_jobs.status = 'completed' OR runner_cancellation.id IS NOT NULL)
             ORDER BY COALESCE(
               history_jobs.completed_at,
               runner_cancellation.created_at,
               history_jobs.updated_at
             ) DESC, history_jobs.id DESC
             LIMIT 100
           ) AS recent
         ) AS cancellation ON true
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
      (tier.isActive !== undefined && typeof tier.isActive !== "boolean") ||
      typeof tier.maximumCancellationRate !== "number" ||
      !Number.isFinite(tier.maximumCancellationRate) ||
      tier.maximumCancellationRate < 0 ||
      tier.maximumCancellationRate > 100 ||
      (tier.purpose !== undefined &&
        (typeof tier.purpose !== "string" || tier.purpose.trim().length > 500)) ||
      (tier.benefits !== undefined &&
        (!Array.isArray(tier.benefits) ||
          tier.benefits.length > 12 ||
          tier.benefits.some((benefit) => typeof benefit !== "string" || benefit.trim().length < 2 || benefit.trim().length > 180))) ||
      (tier.minimumAcceptanceScore !== undefined && tier.minimumAcceptanceScore !== null &&
        (typeof tier.minimumAcceptanceScore !== "number" || !Number.isFinite(tier.minimumAcceptanceScore) || tier.minimumAcceptanceScore < 0 || tier.minimumAcceptanceScore > 100)) ||
      (tier.minimumRating !== undefined && tier.minimumRating !== null &&
        (typeof tier.minimumRating !== "number" || !Number.isFinite(tier.minimumRating) || tier.minimumRating < 0 || tier.minimumRating > 5)) ||
      (tier.minimumCompletedErrands !== undefined && tier.minimumCompletedErrands !== null &&
        (!Number.isInteger(tier.minimumCompletedErrands) || Number(tier.minimumCompletedErrands) < 0)) ||
      (tier.dispatchDistanceCreditMeters !== undefined &&
        (!Number.isInteger(tier.dispatchDistanceCreditMeters) || Number(tier.dispatchDistanceCreditMeters) < 0 || Number(tier.dispatchDistanceCreditMeters) > 2147483647)) ||
      (tier.supportPriority !== undefined &&
        (!Number.isInteger(tier.supportPriority) || Number(tier.supportPriority) < 0 || Number(tier.supportPriority) > 32767)) ||
      (tier.supportResponseTargetMinutes !== undefined && tier.supportResponseTargetMinutes !== null &&
        (!Number.isInteger(tier.supportResponseTargetMinutes) || Number(tier.supportResponseTargetMinutes) < 1 || Number(tier.supportResponseTargetMinutes) > 2147483647))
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
      (rule.eventType === "errand_completed" &&
        (severity !== "all" || Number(rule.points) !== 100 || rule.isActive === false)) ||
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
      is_active: boolean;
    }>(
      `SELECT tier_key, sort_order, points_required, is_active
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
      const currentTier = currentTiers.rows.find((tier) => tier.tier_key === item.tierKey);
      if (!currentTier) {
        await client.query("ROLLBACK");
        return response({ ok: false, error: `Unknown tier: ${String(item.tierKey)}.` }, 404);
      }
      if (currentTier.sort_order === 0 && item.isActive === false) {
        await client.query("ROLLBACK");
        return response({ ok: false, error: "The base Silver tier must remain active." }, 400);
      }
      const result = await client.query(
        `UPDATE public.runner_performance_tiers
         SET points_required = $2,
             maximum_cancellation_rate = $3,
             is_active = COALESCE($4::boolean, is_active),
             purpose = COALESCE($5::text, purpose),
             benefits = COALESCE($6::jsonb, benefits),
             minimum_acceptance_score = $7,
             minimum_rating = $8,
             minimum_completed_errands = $9,
             dispatch_distance_credit_meters = $10,
             support_priority = $11,
             support_response_target_minutes = $12,
             updated_at = now()
         WHERE tier_key = $1
         RETURNING tier_key`,
        [
          item.tierKey,
          item.pointsRequired,
          item.maximumCancellationRate,
          item.isActive === undefined ? null : item.isActive,
          item.purpose === undefined ? null : String(item.purpose).trim(),
          item.benefits === undefined ? null : JSON.stringify((item.benefits as string[]).map((benefit) => benefit.trim())),
          item.minimumAcceptanceScore === undefined ? null : item.minimumAcceptanceScore,
          item.minimumRating === undefined ? null : item.minimumRating,
          item.minimumCompletedErrands === undefined ? null : item.minimumCompletedErrands,
          item.dispatchDistanceCreditMeters === undefined ? null : item.dispatchDistanceCreditMeters,
          item.supportPriority === undefined ? null : item.supportPriority,
          item.supportResponseTargetMinutes === undefined ? null : item.supportResponseTargetMinutes,
        ],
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
