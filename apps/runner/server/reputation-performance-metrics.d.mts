export function nullableMetric(value: number | string | null | undefined): number | null;
export type OfferDecision = { status: string; decidedAt: string | number | Date };
export type RunnerOutcome = { status: string; outcomeAt: string | number | Date };
export type CustomerOutcome = { status: string; cancelledBy?: string };
export type DispatchCandidate = {
  id: string;
  distanceMeters: number;
  tierDistanceCreditMeters?: number;
  acceptanceScore: number;
  cancellationRate: number;
  ratingAverage: number;
};
export type QuarterlyPerformanceTier = {
  tierKey: string;
  label?: string;
  sortOrder: number;
  pointsRequired: number | null;
  maximumCancellationRate: number;
  isActive: boolean;
  isCurrent?: boolean;
  minimumAcceptanceScore?: number | null;
  minimumRating?: number | null;
  minimumCompletedErrands?: number | null;
};
export type QuarterlyPerformanceMetrics = {
  points: number;
  acceptanceScore: number;
  acceptanceSampleSize: number;
  ratingAverage: number;
  ratingCount?: number;
  cancellationRate: number | null;
  cancellationSampleSize: number;
  completedErrands: number;
};
export type QuarterlyTierEvaluation = {
  tierKey: string;
  sortOrder: number;
  eligible: boolean;
  failures: string[];
};
export function selectQuarterlyPerformanceTier(
  tiers: QuarterlyPerformanceTier[],
  metrics: QuarterlyPerformanceMetrics,
): {
  tier: QuarterlyPerformanceTier;
  evaluations: QuarterlyTierEvaluation[];
  selectedTierKey: string;
};
export function percentageRate(numerator: number, denominator: number): number | null;
export function isQuarterlyPromotionEligible(points: number, pointsRequired: number, cancellationRate: number, maximumCancellationRate: number, sampleSize: number): boolean;
export function applyRatingDelta(baseRating: number, delta: number): number;
export function acceptanceMetrics(offers: OfferDecision[]): { sampleSize: number; acceptedCount: number; rate: number };
export function runnerCancellationMetrics(outcomes: RunnerOutcome[]): { sampleSize: number; cancellationCount: number; rate: number | null };
export function customerCancellationMetrics(errands: CustomerOutcome[]): { sampleSize: number; cancellationCount: number; rate: number | null };
export function isRunnerCancellationRetry(jobStatus: string, priorCancellation: unknown): boolean;
export function isReversibleReputationEvent(eventType: string): boolean;
export function reputationIncidentKey(subjectType: string, sourceType: string, sourceRef: string): string;
export function compareDispatchCandidates(a: DispatchCandidate, b: DispatchCandidate): number;
