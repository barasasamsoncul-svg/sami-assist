import { NextResponse } from "next/server";

import { databasePool } from "@/apps/runner/server/db";
import { percentageRate, selectQuarterlyPerformanceTier } from "@/apps/runner/server/reputation-performance-metrics.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  return Boolean(secret && request.headers.get("authorization") === `Bearer ${secret}`);
}

export async function POST(request: Request) {
  if (!process.env.CRON_SECRET?.trim()) {
    return NextResponse.json({ ok: false, error: "CRON_SECRET is not configured." }, { status: 503 });
  }
  if (!authorized(request)) {
    return NextResponse.json({ ok: false, error: "Unauthorized." }, { status: 401 });
  }

  const pool = databasePool();
  const periodResult = await pool.query<{
    period_start: string;
    period_end: string;
  }>(
    `SELECT
       (date_trunc('quarter', now()) - interval '3 months')::date::text AS period_start,
       date_trunc('quarter', now())::date::text AS period_end`,
  );
  const periodStart = periodResult.rows[0].period_start;
  const periodEnd = periodResult.rows[0].period_end;

  const pendingAssessment = await pool.query<{ count: number | string }>(
    `SELECT COUNT(*)::int AS count
     FROM public.runner_accounts AS a
     WHERE a.account_status IN ('active', 'pending_verification', 'restricted')
       AND NOT EXISTS (
         SELECT 1
         FROM public.runner_performance_tier_history AS h
         WHERE h.runner_id = a.id
           AND h.period_start = $1::date
       )`,
    [periodStart],
  );

  if (Number(pendingAssessment.rows[0]?.count ?? 0) === 0) {
    return NextResponse.json(
      {
        ok: true,
        skipped: true,
        reason: "The previous three-month period has already been evaluated.",
        periodStart,
        periodEnd,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  const runners = await pool.query<{ id: string }>(
    `SELECT id::text AS id
     FROM public.runner_accounts
     WHERE account_status IN ('active', 'pending_verification', 'restricted')
       AND NOT EXISTS (
         SELECT 1
         FROM public.runner_performance_tier_history AS h
         WHERE h.runner_id = runner_accounts.id
           AND h.period_start = $1::date
       )
     ORDER BY id ASC`,
    [periodStart],
  );

  const totals = {
    periodStart,
    periodEnd,
    assessed: 0,
    promoted: 0,
    demoted: 0,
    unchanged: 0,
    failed: 0,
  };

  for (const runner of runners.rows) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const pointsResult = await client.query<{ points: number | string }>(
        `SELECT COALESCE(SUM(points), 0)::int AS points
         FROM public.runner_performance_point_events
         WHERE runner_id = $1::uuid
           AND period_start = $2::date`,
        [runner.id, periodStart],
      );
      let points = Number(pointsResult.rows[0]?.points ?? 0);

      const cancellationResult = await client.query<{
        sample_size: number | string;
        cancellation_count: number | string;
      }>(
        `SELECT
           COUNT(*)::int AS sample_size,
           COUNT(*) FILTER (WHERE recent.runner_cancelled)::int AS cancellation_count
         FROM (
           SELECT
             j.id,
             (runner_cancellation.id IS NOT NULL) AS runner_cancelled
           FROM public.runner_jobs AS j
           LEFT JOIN LATERAL (
             SELECT c.id, c.created_at
             FROM public.runner_job_cancellations AS c
             WHERE c.job_id = j.id
               AND c.runner_id = $1::uuid
               AND c.cancelled_by = 'runner'
               AND c.cancellation_stage IN ('accepted', 'in_progress')
             ORDER BY c.created_at DESC, c.id DESC
             LIMIT 1
           ) AS runner_cancellation ON true
           WHERE j.accepted_runner_id = $1::uuid
             AND j.accepted_at IS NOT NULL
             AND (j.status = 'completed' OR runner_cancellation.id IS NOT NULL)
           ORDER BY
             COALESCE(j.completed_at, runner_cancellation.created_at, j.updated_at) DESC,
             j.id DESC
           LIMIT 100
         ) AS recent`,
        [runner.id],
      );
      const sampleSize = Number(cancellationResult.rows[0]?.sample_size ?? 0);
      const cancellationCount = Number(cancellationResult.rows[0]?.cancellation_count ?? 0);
      const cancellationRate = percentageRate(cancellationCount, sampleSize) ?? 0;

      // Quarterly qualification uses the same lifetime 100-point score
      // consumed by Runner profile and automatic dispatch.
      const acceptanceResult = await client.query<{
        sample_size: number | string;
        acceptance_score: number | string;
      }>(
        `SELECT
           COUNT(*)::int AS sample_size,
           GREATEST(
             0,
             LEAST(
               100,
               100
                 + COUNT(*) FILTER (WHERE offer_status = 'accepted')
                 - COUNT(*) FILTER (WHERE offer_status = 'declined')
                 - COUNT(*) FILTER (WHERE offer_status = 'expired')
             )
           )::numeric(5,2) AS acceptance_score
         FROM (
           SELECT offer_status
           FROM public.runner_job_offers
           WHERE runner_id = $1::uuid
             AND offer_status IN ('accepted', 'declined', 'expired')
           ORDER BY COALESCE(responded_at, expires_at, created_at) DESC,
                    created_at DESC, id DESC
           LIMIT 100
         ) AS recent_offers`,
        [runner.id],
      );
      const acceptanceSampleSize = Number(acceptanceResult.rows[0]?.sample_size ?? 0);
      const acceptanceRate = Number(acceptanceResult.rows[0]?.acceptance_score ?? 100);

      const ratingResult = await client.query<{
        rating_average: number | string;
        rating_count: number | string;
      }>(
        `SELECT
           GREATEST(
             0,
             LEAST(5, COALESCE(ratings.average_rating, 5.00) + COALESCE(reputation.rating_delta, 0))
           )::numeric(4,2) AS rating_average,
           COALESCE(ratings.rating_count, 0)::int AS rating_count
         FROM (
           SELECT AVG(score)::numeric(4,2) AS average_rating, COUNT(*)::int AS rating_count
           FROM public.runner_service_ratings
           WHERE runner_id = $1::uuid
         ) AS ratings
         CROSS JOIN (
           SELECT COALESCE(SUM(delta), 0)::numeric(8,2) AS rating_delta
           FROM public.runner_reputation_events
           WHERE subject_type = 'runner' AND subject_ref = $1::text
         ) AS reputation`,
        [runner.id],
      );
      const ratingAverage = Number(ratingResult.rows[0]?.rating_average ?? 5);
      const ratingCount = Number(ratingResult.rows[0]?.rating_count ?? 0);

      const completedResult = await client.query<{ completed_count: number | string }>(
        `SELECT COUNT(*)::int AS completed_count
         FROM public.runner_jobs
         WHERE accepted_runner_id = $1::uuid
           AND status = 'completed'
           AND completed_at >= $2::date
           AND completed_at < $3::date`,
        [runner.id, periodStart, periodEnd],
      );
      const completedErrands = Number(completedResult.rows[0]?.completed_count ?? 0);

      if (sampleSize > 0 || acceptanceSampleSize > 0) {
        const qualificationRules = await client.query<{
          event_type: string;
          points: number | string;
          qualification_threshold_percent: number | string | null;
        }>(
          `SELECT event_type, points, qualification_threshold_percent
           FROM public.runner_performance_point_rules
           WHERE is_active = true
             AND severity = 'all'
             AND points <> 0
             AND event_type IN ('acceptance_rate_qualified', 'low_cancellation_rate')
             AND qualification_threshold_percent IS NOT NULL`,
        );

        for (const rule of qualificationRules.rows) {
          const threshold = Number(rule.qualification_threshold_percent);
          const qualifies = rule.event_type === "acceptance_rate_qualified"
            ? acceptanceRate !== null && acceptanceRate >= threshold
            : sampleSize > 0 && cancellationRate <= threshold;
          if (!qualifies) continue;

          await client.query(
            `INSERT INTO public.runner_performance_point_events (
               runner_id,
               event_type,
               points,
               source_type,
               source_ref,
               period_start,
               description
             )
             VALUES ($1::uuid, $2, $3, 'quarterly_performance', $4, $5::date, $6)
             ON CONFLICT (runner_id, source_type, source_ref) DO NOTHING`,
            [
              runner.id,
              rule.event_type,
              Number(rule.points),
              `${periodStart}:${rule.event_type}`,
              periodStart,
              rule.event_type === "acceptance_rate_qualified"
                ? `Quarterly acceptance rate met the configured ${threshold}% requirement.`
                : `Quarterly Runner cancellation rate met the configured maximum of ${threshold}%.`,
            ],
          );
        }

        const updatedPoints = await client.query<{ points: number | string }>(
          `SELECT COALESCE(SUM(points), 0)::int AS points
           FROM public.runner_performance_point_events
           WHERE runner_id = $1::uuid
             AND period_start = $2::date`,
          [runner.id, periodStart],
        );
        points = Number(updatedPoints.rows[0]?.points ?? 0);
      }

      const currentResult = await client.query<{
        tier_key: string;
        sort_order: number;
      }>(
        `SELECT tier_key, sort_order
         FROM public.runner_performance_tiers
         WHERE tier_key = COALESCE(
           (
             SELECT tier_after_key
             FROM public.runner_performance_tier_history
             WHERE runner_id = $1::uuid
               AND period_end <= $2::date
             ORDER BY period_end DESC, evaluated_at DESC
             LIMIT 1
           ),
           'silver'
         )
         LIMIT 1`,
        [runner.id, periodStart],
      );
      const currentTier = currentResult.rows[0];
      if (!currentTier) {
        await client.query("ROLLBACK");
        totals.failed += 1;
        continue;
      }

      // The new tier is based on the highest active threshold reached in
      // THIS period. Prior tier is only the comparison baseline; it does not
      // change the points needed to retain or reach any tier.
      const tiersResult = await client.query<{
        tier_key: string;
        label: string;
        sort_order: number;
        points_required: number | null;
        maximum_cancellation_rate: number | string;
        is_active: boolean;
        minimum_acceptance_score: number | string | null;
        minimum_rating: number | string | null;
        minimum_completed_errands: number | null;
      }>(
        `SELECT tier_key, label, sort_order, points_required,
                maximum_cancellation_rate, is_active,
                minimum_acceptance_score, minimum_rating,
                minimum_completed_errands
         FROM public.runner_performance_tiers
         ORDER BY sort_order ASC`,
      );

      const selection = selectQuarterlyPerformanceTier(
        tiersResult.rows.map((tier) => ({
          tierKey: tier.tier_key,
          label: tier.label,
          sortOrder: Number(tier.sort_order),
          pointsRequired: tier.points_required === null ? null : Number(tier.points_required),
          maximumCancellationRate: Number(tier.maximum_cancellation_rate),
          isActive: tier.is_active,
          isCurrent: tier.tier_key === currentTier.tier_key,
          minimumAcceptanceScore: tier.minimum_acceptance_score === null ? null : Number(tier.minimum_acceptance_score),
          minimumRating: tier.minimum_rating === null ? null : Number(tier.minimum_rating),
          minimumCompletedErrands: tier.minimum_completed_errands === null ? null : Number(tier.minimum_completed_errands),
        })),
        {
          points,
          acceptanceScore: acceptanceRate,
          acceptanceSampleSize,
          ratingAverage,
          ratingCount,
          cancellationRate: sampleSize > 0 ? cancellationRate : null,
          cancellationSampleSize: sampleSize,
          completedErrands,
        },
      );

      const tierAfter = selection.tier.tierKey;
      const tierAfterOrder = Number(selection.tier.sortOrder);
      const promoted = tierAfterOrder > Number(currentTier.sort_order);
      const demoted = tierAfterOrder < Number(currentTier.sort_order);
      const changeType = promoted ? "promoted" : demoted ? "demoted" : "unchanged";
      const qualificationDetails = {
        periodStart,
        periodEnd,
        pointsEarned: points,
        requiredPointsForSelectedTier: selection.tier.pointsRequired,
        acceptanceScore: acceptanceRate,
        acceptanceSampleSize,
        ratingAverage,
        ratingCount,
        cancellationRate: sampleSize > 0 ? cancellationRate : null,
        cancellationSampleSize: sampleSize,
        completedTrips: completedErrands,
        selectedTier: selection.tier.tierKey,
        tierEvaluations: selection.evaluations,
      };

      const inserted = await client.query(
        `INSERT INTO public.runner_performance_tier_history (
           runner_id,
           period_start,
           period_end,
           points_earned,
           cancellation_rate,
           tier_before_key,
           tier_after_key,
           promoted,
           change_type,
           qualification_details
         )
         VALUES ($1::uuid, $2::date, $3::date, $4, $5, $6, $7, $8, $9, $10::jsonb)
         ON CONFLICT (runner_id, period_start) DO NOTHING
         RETURNING id`,
        [
          runner.id,
          periodStart,
          periodEnd,
          points,
          cancellationRate,
          currentTier.tier_key,
          tierAfter,
          promoted,
          changeType,
          JSON.stringify(qualificationDetails),
        ],
      );

      await client.query("COMMIT");
      if (inserted.rows[0]) {
        totals.assessed += 1;
        if (promoted) totals.promoted += 1;
        else if (demoted) totals.demoted += 1;
        else totals.unchanged += 1;
      }
    } catch (cause) {
      await client.query("ROLLBACK").catch(() => undefined);
      totals.failed += 1;
      console.error(
        "[SaMi runner performance] Quarterly evaluation failed.",
        { runnerId: runner.id, message: cause instanceof Error ? cause.message : "Unknown error" },
      );
    } finally {
      client.release();
    }
  }

  return NextResponse.json(
    { ok: true, ...totals },
    { headers: { "Cache-Control": "no-store" } },
  );
}
