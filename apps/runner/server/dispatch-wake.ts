import {
  RUNNER_DISPATCH_WAKE_TOPIC,
  runnerDispatchQueue,
} from "./dispatch-queue";

const QUEUE_MESSAGE_RETENTION_SECONDS = 24 * 60 * 60;

export async function scheduleAutomaticDispatchWake(
  errandId: string,
  wakeAt: string | null,
): Promise<void> {
  const wakeAtMs = wakeAt ? Date.parse(wakeAt) : Number.NaN;

  if (!Number.isFinite(wakeAtMs)) {
    throw new Error(
      "Automatic Runner dispatch requires a valid next-attempt timestamp.",
    );
  }

  const delaySeconds = Math.max(
    0,
    Math.ceil((wakeAtMs - Date.now()) / 1000),
  );

  await runnerDispatchQueue.send(
    RUNNER_DISPATCH_WAKE_TOPIC,
    {
      errandId,
      wakeAt: new Date(wakeAtMs).toISOString(),
    },
    {
      delaySeconds,
      retentionSeconds: QUEUE_MESSAGE_RETENTION_SECONDS,
      idempotencyKey:
        "runner-dispatch:" +
        errandId +
        ":" +
        Math.floor(wakeAtMs / 1000),
    },
  );
}
