import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Pesapal hosted checkout creates a server-side attempt before provider submission", () => {
  const route = read("../app/api/payments/pesapal/checkout/route.ts");
  assert.match(route, /getCurrentUser\(request\)/);
  assert.match(route, /loadEnabledPesapalConfig\(\)/);
  assert.match(route, /INSERT INTO public\.payment_attempts/);
  assert.match(route, /provider='pesapal'/);
  assert.match(route, /provider_order_tracking_id/);
  assert.match(route, /submitPesapalOrder\(/);
  assert.match(route, /redirectUrl: order\.redirectUrl/);
  assert.match(route, /phone_number/);
  assert.match(route, /provider_config_version/);
});

test("Pesapal runtime is pinned to Sandbox on Preview and Production only on Production", () => {
  const config = read("../lib/payments/providers/pesapal-runtime-config.ts");
  assert.match(config, /deployment === "production"\) return "production"/);
  assert.match(config, /deployment === "preview" \|\| deployment === "development"\) return "sandbox"/);
  assert.match(config, /row\.enabled/);
  assert.match(config, /row\.checkout_flow_ready_at/);
  assert.match(config, /row\.last_test_status !== "succeeded"/);
  assert.match(config, /decryptPaymentProviderSecret/);
});

test("Pesapal IPN is the only path that records online settlement and releases Runner dispatch", () => {
  const ipn = read("../app/api/payments/pesapal/ipn/route.ts");
  const status = ipn.indexOf('if (effectiveOutcome === "verified_success" && attemptStatus === "succeeded")');
  const ledger = ipn.indexOf("INSERT INTO public.payment_records", status);
  const errandPaid = ipn.indexOf("payment_status='paid'", status);
  const dispatch = ipn.indexOf("INSERT INTO public.customer_runner_dispatch_outbox", status);
  assert.ok(status >= 0 && ledger > status && errandPaid > ledger && dispatch > errandPaid);
  assert.match(ipn, /getPesapalTransactionStatus\(credentials, notification\.orderTrackingId\)/);
  assert.match(ipn, /verifyPesapalTransaction\(/);
  assert.match(ipn, /Math\.abs\(Number\(current\.amount\) - Number\(paidErrand\.service_fee_amount\)\) <= 0\.01/);
  assert.match(ipn, /paymentProvider: "pesapal"/);
  assert.match(ipn, /alreadySettledByThisAttempt/);
  assert.match(ipn, /alreadySettledByThisAttempt/);
  assert.ok(ipn.includes("Authorization: `Bearer ${secret}`"));
});

test("Customer status refresh replays the same IPN verification path and keeps Daraja reconciliation", () => {
  const route = read("../app/api/customer/errands/[id]/payment-status/route.ts");
  assert.match(route, /if \(attempt\.provider === "pesapal"\)/);
  assert.match(route, /\/api\/payments\/pesapal\/ipn/);
  assert.match(route, /reconcileStkPaymentAttempt\(attempt\.id\)/);
});

test("dispatch availability follows enabled Pesapal config; Cash remains available", () => {
  const route = read("../app/api/dispatch/route.ts");
  assert.match(route, /loadEnabledPesapalConfig\(\)/);
  assert.match(route, /paymentMethods: \{ cash: true, pesapalInApp \}/);
});

test("new initial online charges no longer start Daraja STK; route-change checkout is left intact", () => {
  const route = read("../app/api/payments/mpesa/checkout/route.ts");
  assert.match(route, /if \(!routeChangeId\) return fail\("New upfront online payments use Pesapal/);
  assert.match(route, /if \(routeChangeId\)/);
});

test("Customer UI opens Pesapal hosted checkout and does not expose a card selector or Daraja phone prompt", () => {
  const intake = read("../apps/mobile/src/components/PickupDeliveryIntakeScreen.tsx");
  assert.match(intake, /\/api\/payments\/pesapal\/checkout/);
  assert.match(intake, /Linking\.openURL\(checkout\.redirectUrl\)/);
  assert.match(intake, /Online payment/);
  assert.doesNotMatch(intake, /M-PESA payment number/);
  assert.doesNotMatch(intake, /Card payment/);
});

test("callback returns to the Customer errand tracking screen without treating redirect as proof of payment", () => {
  const route = read("../app/api/payments/pesapal/return/route.ts");
  assert.match(route, /sami:\/\/errand\/\$\{errandId\}\/tracking/);
  assert.match(route, /Your payment is not complete until SaMi verifies it/);
});

test("checkout release migration marks code readiness but does not enable provider environments", () => {
  const migration = read("../database/migrations/2027-01-02-sami-pesapal-zz-checkout-release.sql");
  assert.match(migration, /checkout_flow_ready_at = COALESCE/);
  assert.doesNotMatch(migration, /SET enabled\s*=\s*true/i);
});
