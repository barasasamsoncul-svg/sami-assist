import { apiRequest } from "@/api";

export type RunnerErrandAction =
  | "start"
  | "arrived"
  | "start_delivery"
  | "submit_completion";

  export type RunnerCustomerRating = {
  score: number;
  reason: string | null;
};

export type RunnerErrandActionResult = {
  ok: boolean;
  message: string;
  status: string;
  errandStage: string;
  pickupArrivedAt: string | null;
  deliveryStartedAt: string | null;
  deliveryArrivedAt: string | null;
};

export async function updateRunnerErrandStage(
  jobId: string,
  action: RunnerErrandAction,
  rating?: RunnerCustomerRating,
): Promise<RunnerErrandActionResult> {
  const normalizedId = jobId.trim();

  if (!normalizedId) {
    throw new Error("A valid Runner errand is required.");
  }

  return apiRequest<RunnerErrandActionResult>(
    "/api/runner/jobs/" +
      encodeURIComponent(normalizedId) +
      "/status",
    {
      method: "POST",
     body: {
  action,
  ...(rating
    ? {
        rating: rating.score,
        reason: rating.reason,
      }
    : {}),
},
    },
  );
}
export type RunnerVerificationPhase = "pickup" | "dropoff";

export type RunnerVerificationResult = {
  ok: true;
  verified: true;
  alreadyVerified: boolean;
  phase: RunnerVerificationPhase;
  message: string;
};

export async function verifyRunnerErrandCode(
  jobId: string,
  phase: RunnerVerificationPhase,
  code: string,
): Promise<RunnerVerificationResult> {
  const normalizedId = jobId.trim();
  const normalizedCode = code.trim();

  if (!normalizedId) {
    throw new Error("A valid Runner errand is required.");
  }

  if (!/^\d{4}$/.test(normalizedCode)) {
    throw new Error("Enter the four-digit verification code.");
  }

  return apiRequest<RunnerVerificationResult>(
    "/api/runner/jobs/" +
      encodeURIComponent(normalizedId) +
      "/verification-code",
    {
      method: "POST",
      body: {
        phase,
        code: normalizedCode,
      },
    },
  );
}