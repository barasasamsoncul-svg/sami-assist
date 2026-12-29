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
