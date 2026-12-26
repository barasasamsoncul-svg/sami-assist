import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Customer cancellation is real, Runner-locked, and stops before pickup handoff", () => {
  const api = read("../app/api/customer/errands/[id]/cancel/route.ts");
  const lifecycle = read("../app/api/customer/errands/[id]/lifecycle/route.ts");
  const screen = read("../apps/mobile/src/components/CustomerLiveTrackingScreen.tsx");

  assert.match(api, /WHERE customer_errand_ref = \$1\s+FOR UPDATE/);
  assert.match(api, /customer_errand_verification_codes/);
  assert.match(api, /pickup_verified_at/);
  assert.match(api, /UPDATE public\.runner_jobs[\s\S]*?status = 'cancelled'/);
  assert.match(api, /runner_job_cancellations/);
  assert.match(api, /runner_job_voice_call_state_outbox/);
  assert.match(api, /delivery_in_progress[\s\S]*?cannot be cancelled in the app/i);
  assert.match(lifecycle, /canCancelBeforePickup/);
  assert.match(screen, /onPress=\{cancelSearch\}/);
  assert.doesNotMatch(screen, /This preview does not cancel your delivery/);
});
