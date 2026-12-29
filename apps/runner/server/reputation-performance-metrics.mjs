export function nullableMetric(value) {
  if (value === null || value === undefined) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

export function percentageRate(numerator, denominator) {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) return null;
  return Number((numerator / denominator * 100).toFixed(2));
}

export function isQuarterlyPromotionEligible(points, pointsRequired, cancellationRate, maximumCancellationRate, sampleSize) {
  return Number.isFinite(points) &&
    Number.isFinite(pointsRequired) &&
    Number.isFinite(cancellationRate) &&
    Number.isFinite(maximumCancellationRate) &&
    Number.isInteger(sampleSize) &&
    sampleSize > 0 &&
    points >= pointsRequired &&
    cancellationRate <= maximumCancellationRate;
}

export function applyRatingDelta(baseRating, delta) {
  if (!Number.isFinite(baseRating) || !Number.isFinite(delta)) throw new TypeError("Rating values must be finite numbers.");
  return Number(Math.max(0, Math.min(5, baseRating + delta)).toFixed(2));
}

export function acceptanceMetrics(offers) {
  const decisions = offers.filter((offer) =>
    ["accepted", "declined", "expired"].includes(offer.status)
  );
  const acceptedCount = decisions.filter((offer) => offer.status === "accepted").length;
  const declinedCount = decisions.filter((offer) => offer.status === "declined").length;
  const expiredCount = decisions.filter((offer) => offer.status === "expired").length;

  // Acceptance is a capped 100-point balance, not an accepted/decided ratio.
  // Every acceptance restores one point; a decline or expiry removes one.
  const rate = Math.max(0, Math.min(100, 100 + acceptedCount - declinedCount - expiredCount));
  return {
    sampleSize: decisions.length,
    acceptedCount,
    declinedCount,
    expiredCount,
    rate,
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

// Provisional only: these deterministic tie-breaks are not an approved weighted
// dispatch model. Replace them only after Operations approves relative weights.
export function compareDispatchCandidates(a, b) {
  return (b.tierOrder - a.tierOrder) ||
    (b.performancePoints - a.performancePoints) ||
    (b.acceptanceRate - a.acceptanceRate) ||
    (a.cancellationRate - b.cancellationRate) ||
    (b.ratingAverage - a.ratingAverage) ||
    (a.distanceMeters - b.distanceMeters);
}
