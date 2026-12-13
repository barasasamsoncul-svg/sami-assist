import { after } from "next/server";

const WAKE_SAFETY_BUFFER_MS = 750;

function wait(milliseconds: number): Promise<void> {
  if (milliseconds <= 0) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

export function scheduleAutomaticDispatchWake(
  errandId: string,
  wakeAt: string | null,
  baseUrl: string,
): void {
  const wakeAtMs = wakeAt
    ? Date.parse(wakeAt)
    : Number.NaN;

  if (!Number.isFinite(wakeAtMs)) {
    console.error(
      "[SaMi dispatch wake] Invalid wake-up timestamp.",
      { errandId },
    );
    return;
  }

  after(async () => {
    const delayMs = Math.max(
      0,
      wakeAtMs - Date.now() + WAKE_SAFETY_BUFFER_MS,
    );

    await wait(delayMs);

    const cronSecret = process.env.CRON_SECRET?.trim();

    if (!cronSecret) {
      console.error(
        "[SaMi dispatch wake] CRON_SECRET is missing.",
        { errandId },
      );
      return;
    }

    try {
      const dispatchUrl = new URL(
        "/api/internal/runner-dispatch",
        baseUrl,
      );

      const response = await fetch(dispatchUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cronSecret}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          errandId,
        }),
        cache: "no-store",
      });

      if (!response.ok) {
        console.error(
          "[SaMi dispatch wake] Follow-up request failed.",
          {
            errandId,
            status: response.status,
          },
        );
      }
    } catch (cause) {
      console.error(
        "[SaMi dispatch wake] Could not trigger dispatch.",
        {
          errandId,
          message:
            cause instanceof Error
              ? cause.message
              : "Unknown error.",
        },
      );
    }
  });
}