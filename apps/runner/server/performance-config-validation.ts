export type OrderedTierThreshold = {
  tierKey: string;
  sortOrder: number;
  pointsRequired: number | null;
};

export type SubmittedTierThreshold = {
  tierKey: string;
  pointsRequired: number | null;
};

export function validateTierThresholdProgression(
  current: OrderedTierThreshold[],
  submitted: SubmittedTierThreshold[],
): string | null {
  const submittedByKey = new Map<string, number | null>();
  for (const item of submitted) {
    if (submittedByKey.has(item.tierKey)) {
      return `Tier ${item.tierKey} was submitted more than once.`;
    }
    submittedByKey.set(item.tierKey, item.pointsRequired);
  }

  const next = [...current]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((tier) => ({
      tierKey: tier.tierKey,
      pointsRequired: submittedByKey.has(tier.tierKey)
        ? submittedByKey.get(tier.tierKey)!
        : tier.pointsRequired,
    }));

  let previous: { tierKey: string; pointsRequired: number } | null = null;
  let hasGap = false;
  for (const tier of next) {
    if (tier.pointsRequired === null) {
      hasGap = true;
      continue;
    }
    if (hasGap) {
      return `${tier.tierKey} cannot be configured while a lower tier has no points threshold.`;
    }
    if (previous && tier.pointsRequired <= previous.pointsRequired) {
      return `${tier.tierKey} must require more points than ${previous.tierKey}.`;
    }
    previous = {
      tierKey: tier.tierKey,
      pointsRequired: tier.pointsRequired,
    };
  }

  for (const key of submittedByKey.keys()) {
    if (!current.some((tier) => tier.tierKey === key)) {
      return `Unknown tier: ${key}.`;
    }
  }
  return null;
}

export type SubmittedPointRuleKey = {
  eventType: unknown;
  severity: unknown;
};

export function findDuplicatePointRuleKey(
  rules: SubmittedPointRuleKey[],
): { eventType: string; severity: string } | null {
  const keys = new Set<string>();
  for (const rule of rules) {
    const eventType = String(rule.eventType);
    const severity = rule.severity === undefined ? "all" : String(rule.severity);
    const key = JSON.stringify([eventType, severity]);
    if (keys.has(key)) return { eventType, severity };
    keys.add(key);
  }
  return null;
}
