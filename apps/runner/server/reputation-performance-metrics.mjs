export function nullableMetric(value) {
  if (value === null || value === undefined) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

export function percentageRate(numerator, denominator) {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) return null;
  return Number((numerator / denominator * 100).toFixed(2));
}

export function evaluateTierQualification({
  points,
  pointsRequired,
  acceptanceScore,
  minimumAcceptanceScore,
  ratingAverage,
  minimumRating,
  cancellationRate,
  maximumCancellationRate,
  cancellationSampleSize,
  completedErrands,
  minimumCompletedErrands,
}) {
  const failures = [];
  if (!Number.isFinite(points) || !Number.isFinite(pointsRequired) || points < pointsRequired) {
    failures.push("Required quarterly performance points have not been reached.");
  }
  if (!Number.isFinite(acceptanceScore) || acceptanceScore < minimumAcceptanceScore) {
    failures.push(`Acceptance score must be at least ${minimumAcceptanceScore}/100.`);
  }
  if (!Number.isFinite(ratingAverage) || ratingAverage < minimumRating) {
    failures.push(`Customer rating must be at least ${Number(minimumRating).toFixed(2)}/5.`);
  }
  if (!Number.isFinite(cancellationRate) ||
      !Number.isFinite(maximumCancellationRate) ||
      !Number.isInteger(cancellationSampleSize) ||
      cancellationSampleSize <= 0 ||
      cancellationRate > maximumCancellationRate) {
    failures.push(`Runner cancellation rate must be no higher than ${Number(maximumCancellationRate).toFixed(2)}% and must have eligible outcomes.`);
  }
  if (!Number.isInteger(completedErrands) ||
      !Number.isInteger(minimumCompletedErrands) ||
      completedErrands < minimumCompletedErrands) {
    failures.push(`At least ${minimumCompletedErrands} completed errands are required in the period.`);
  }
  return { eligible: failures.length === 0, failures };
}

export function isQuarterlyPromotionEligible(
  points,
  pointsRequired,
  cancellationRate,
  maximumCancellationRate,
  cancellationSampleSize,
  acceptanceScore = 100,
  minimumAcceptanceScore = 0,
  ratingAverage = 5,
  minimumRating = 0,
  completedErrands = cancellationSampleSize,
  minimumCompletedErrands = 0,
) {
  return evaluateTierQualification({
    points,
    pointsRequired,
    acceptanceScore,
    minimumAcceptanceScore,
    ratingAverage,
    minimumRating,
    cancellationRate,
    maximumCancellationRate,
    cancellationSampleSize,
    completedErrands,
    minimumCompletedErrands,
  }).eligible;
}

export function selectQuarterlyPerformanceTier(tiers, metrics) {
  if (!Array.isArray(tiers) || tiers.length === 0) {
    throw new TypeError("At least one performance tier is required.");
  }
  const ordered = [...tiers].sort((a, b) => Number(a.sortOrder) - Number(b.sortOrder));
  const evaluations = ordered.map((tier) => {
    const failures = [];
    const threshold = tier.pointsRequired === null || tier.pointsRequired === undefined
      ? (Number(tier.sortOrder) === 0 ? 0 : null)
      : Number(tier.pointsRequired);

    if (threshold === null || !Number.isFinite(threshold)) {
      failures.push("This tier has no configured quarterly points threshold.");
    } else if (!Number.isFinite(metrics.points) || metrics.points < threshold) {
      failures.push(`Requires ${threshold} quarterly points; earned ${metrics.points}.`);
    }

    if (Number(tier.sortOrder) > 0) {
      if (
        !Number.isFinite(metrics.cancellationRate) ||
        !Number.isFinite(Number(tier.maximumCancellationRate)) ||
        !Number.isInteger(metrics.cancellationSampleSize) ||
        metrics.cancellationSampleSize <= 0 ||
        metrics.cancellationRate > Number(tier.maximumCancellationRate)
      ) {
        failures.push(
          `Runner cancellation rate must be available and no higher than ${Number(tier.maximumCancellationRate).toFixed(2)}%.`,
        );
      }
    }

    if (
      tier.minimumAcceptanceScore !== null &&
      tier.minimumAcceptanceScore !== undefined &&
      (
        !Number.isInteger(metrics.acceptanceSampleSize) ||
        metrics.acceptanceSampleSize <= 0 ||
        !Number.isFinite(metrics.acceptanceScore) ||
        metrics.acceptanceScore < Number(tier.minimumAcceptanceScore)
      )
    ) {
      failures.push(`Acceptance score must be at least ${Number(tier.minimumAcceptanceScore)}/100.`);
    }
    if (
      tier.minimumRating !== null &&
      tier.minimumRating !== undefined &&
      (!Number.isFinite(metrics.ratingAverage) ||
        (Number.isFinite(metrics.ratingCount) && metrics.ratingCount <= 0) ||
        metrics.ratingAverage < Number(tier.minimumRating))
    ) {
      failures.push(`Customer rating must be at least ${Number(tier.minimumRating).toFixed(2)}/5.`);
    }
    if (
      tier.minimumCompletedErrands !== null &&
      tier.minimumCompletedErrands !== undefined &&
      (!Number.isFinite(metrics.completedErrands) ||
        metrics.completedErrands < Number(tier.minimumCompletedErrands))
    ) {
      failures.push(`At least ${Number(tier.minimumCompletedErrands)} completed trips are required.`);
    }

    return {
      tierKey: tier.tierKey,
      sortOrder: Number(tier.sortOrder),
      eligible: failures.length === 0,
      failures,
    };
  });

  const eligibleTierKeys = new Set(evaluations.filter((item) => item.eligible).map((item) => item.tierKey));
  const eligibleTiers = ordered.filter((tier) =>
    (tier.isActive === true || tier.isCurrent === true) &&
    eligibleTierKeys.has(tier.tierKey)
  );
  const selected = eligibleTiers.at(-1);
  if (!selected) {
    throw new Error("No active base performance tier is eligible for this period.");
  }

  return {
    tier: selected,
    evaluations,
    selectedTierKey: selected.tierKey,
  };
}

export function applyRatingDelta(baseRating, delta) {
  if (!Number.isFinite(baseRating) || !Number.isFinite(delta)) throw new TypeError("Rating values must be finite numbers.");
  return Number(Math.max(0, Math.min(5, baseRating + delta)).toFixed(2));
}

export function acceptanceMetrics(offers) {
  const decisions = offers
    .filter((offer) => ["accepted", "declined", "expired"].includes(offer.status))
    .sort((a, b) => {
      const aTime = new Date(a.outcomeAt ?? a.respondedAt ?? a.createdAt ?? 0).getTime();
      const bTime = new Date(b.outcomeAt ?? b.respondedAt ?? b.createdAt ?? 0).getTime();
      return bTime - aTime;
    })
    .slice(0, 100);
  const acceptedCount = decisions.filter((offer) => offer.status === "accepted").length;
  const declinedCount = decisions.filter((offer) => offer.status === "declined").length;
  const expiredCount = decisions.filter((offer) => offer.status === "expired").length;
  const score = Math.max(0, Math.min(100, 100 + acceptedCount - declinedCount - expiredCount));
  return {
    sampleSize: decisions.length,
    acceptedCount,
    declinedCount,
    expiredCount,
    rate: score,
  };
}

export function runnerCancellationMetrics(outcomes) {
  const eligible = outcomes
    .filter((outcome) => outcome.status === "completed" || outcome.status === "runner_cancelled")
    .sort((a, b) => new Date(b.outcomeAt).getTime() - new Date(a.outcomeAt).getTime())
    .slice(0, 100);
  const cancelled = eligible.filter((outcome) => outcome.status === "runner_cancelled").length;
  return { sampleSize: eligible.length, cancellationCount: cancelled, rate: percentageRate(cancelled, eligible.length) };
}

export function customerCancellationMetrics(errands) {
  const eligible = errands.filter((errand) =>
    errand.status === "completed" ||
    (errand.status === "cancelled" && errand.cancelledBy === "customer")
  );
  const cancelled = eligible.filter((errand) =>
    errand.status === "cancelled" && errand.cancelledBy === "customer"
  ).length;
  return {
    sampleSize: eligible.length,
    cancellationCount: cancelled,
    rate: percentageRate(cancelled, eligible.length),
  };
}

export function isRunnerCancellationRetry(jobStatus, priorCancellation) {
  return jobStatus === "cancelled" && Boolean(priorCancellation);
}

export function isReversibleReputationEvent(eventType) {
  return ["runner_customer_rating", "customer_cancellation", "verified_complaint", "verified_general_issue", "verified_behaviour"].includes(eventType);
}

export function reputationIncidentKey(subjectType, sourceType, sourceRef) {
  return [subjectType, sourceType, sourceRef].join(":");
}

export function compareDispatchCandidates(a, b) {
  const effectiveDistance = (candidate) =>
    Math.max(0, candidate.distanceMeters - (candidate.tierDistanceCreditMeters ?? 0));
  return (effectiveDistance(a) - effectiveDistance(b)) ||
    (b.acceptanceScore - a.acceptanceScore) ||
    (a.cancellationRate - b.cancellationRate) ||
    (b.ratingAverage - a.ratingAverage) ||
    (a.distanceMeters - b.distanceMeters);
}
