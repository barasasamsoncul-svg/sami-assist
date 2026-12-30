export const VERIFIED_ISSUE_SEVERITIES = Object.freeze(["minor", "moderate", "serious", "critical"]);

function hasAtMostTwoDecimalPlaces(value) {
  return Math.abs(value - Number(value.toFixed(2))) < 1e-9;
}

export function validateVerifiedIssueReputationPolicies(policies) {
  if (!Array.isArray(policies) || policies.length !== VERIFIED_ISSUE_SEVERITIES.length) {
    return "All four verified-issue severity rules are required.";
  }
  const seen = new Set();
  for (const policy of policies) {
    if (!policy || typeof policy !== "object" || Array.isArray(policy)) {
      return "Invalid verified-issue severity rule.";
    }
    const { severity, deductionAmount, isActive } = policy;
    if (!VERIFIED_ISSUE_SEVERITIES.includes(severity)) return "Choose a valid verified-issue severity.";
    if (seen.has(severity)) return `The ${severity} severity rule was submitted more than once.`;
    seen.add(severity);
    const amount = Number(deductionAmount);
    if (!Number.isFinite(amount) || amount < 0 || amount > 5 ||
        !hasAtMostTwoDecimalPlaces(amount) || typeof isActive !== "boolean") {
      return `The ${severity} deduction must be between 0.00 and 5.00 with at most two decimal places, and its active state must be explicit.`;
    }
  }
  return null;
}
