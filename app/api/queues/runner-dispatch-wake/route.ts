import { runnerDispatchQueue } from "@/apps/runner/server/dispatch-queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type DispatchWakeMessage = {
  errandId?: unknown;
  wakeAt?: unknown;
};

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

export const POST = runnerDispatchQueue.handleCallback(
  async (message: DispatchWakeMessage) => {
    if (
      !message ||
      !isUuid(message.errandId) ||
      typeof message.wakeAt !== "string" ||
      !Number.isFinite(Date.parse(message.wakeAt))
    ) {
      throw new Error("The Runner dispatch queue message is invalid.");
    }

    const cronSecret = process.env.CRON_SECRET?.trim();

    if (!cronSecret) {
      throw new Error("CRON_SECRET is not configured for Runner dispatch.");
    }

    const configuredBaseUrl =
      process.env.APP_URL?.trim() ||
      (process.env.VERCEL_URL
        ? "https://" + process.env.VERCEL_URL.trim()
        : "");

    if (!configuredBaseUrl) {
      throw new Error(
        "No deployment URL is available for the Runner dispatch queue consumer.",
      );
    }

    const dispatchUrl = new URL(
      "/api/internal/runner-dispatch",
      configuredBaseUrl,
    );

    const response = await fetch(dispatchUrl, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + cronSecret,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ errandId: message.errandId }),
      cache: "no-store",
    });

    if (!response.ok) {
      const responseBody = await response.text().catch(() => "");
      throw new Error(
        "Runner dispatch processing failed (" +
          response.status +
          "): " +
          responseBody.slice(0, 500),
      );
    }
  },
);
