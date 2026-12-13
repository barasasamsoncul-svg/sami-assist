import "server-only";

import { after } from "next/server";

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

export function scheduleRunnerIntegrationWake(
  customerErrandRef: string,
  baseUrl: string,
): void {
  const errandRef = customerErrandRef.trim();

  if (!isUuid(errandRef)) {
    console.error(
      "[SaMi Runner integration wake] Invalid Customer errand reference.",
    );
    return;
  }

  after(async () => {
    const cronSecret = process.env.CRON_SECRET?.trim();

    if (!cronSecret) {
      console.error(
        "[SaMi Runner integration wake] CRON_SECRET is missing.",
        { customerErrandRef: errandRef },
      );
      return;
    }

    try {
      const integrationUrl = new URL(
        "/api/internal/runner-integration",
        baseUrl,
      );

      const response = await fetch(integrationUrl, {
        method: "POST",

        headers: {
          Authorization: `Bearer ${cronSecret}`,
          "Content-Type": "application/json",
        },

        body: JSON.stringify({
          customerErrandRef: errandRef,
        }),

        cache: "no-store",
      });

      const responseBody = await response.text();

      if (!response.ok) {
        console.error(
          "[SaMi Runner integration wake] Consumer request failed.",
          {
            customerErrandRef: errandRef,
            status: response.status,
            response: responseBody.slice(0, 500),
          },
        );
      }
    } catch (cause) {
      console.error(
        "[SaMi Runner integration wake] Could not trigger the consumer.",
        {
          customerErrandRef: errandRef,
          message:
            cause instanceof Error
              ? cause.message
              : "Unknown integration wake error.",
        },
      );
    }
  });
}