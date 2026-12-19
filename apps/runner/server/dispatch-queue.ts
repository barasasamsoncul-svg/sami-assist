import { Queue } from "@vercel/queue";

export const RUNNER_DISPATCH_WAKE_TOPIC =
  "sami-runner-dispatch-wake";

export const runnerDispatchQueue = new Queue({
  routing: "pin",
});
