import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { verifyPesapalTransaction } from "../lib/payments/providers/pesapal-verification.mjs";
import {
  isPesapalPendingPaymentResponse,
  isPesapalTransactionStatusResponse,
  normalizePesapalStatus,
} from "../lib/payments/providers/pesapal-status.mjs";
import { protectPesapalTerminalAttempt } from "../lib/payments/providers/pesapal-verification.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

const expected = {
  orderTrackingId: "track-abc-123",
  merchantReference: "SAMI-ERRAND-ATTEMPT-001",
  amount: 325.5,
  currency: "KES",
};

function status(overrides = {}) {
  return {
    orderTrackingId: expected.orderTrackingId,
    merchantReference: expected.merchantReference,
    statusCode: 1,
    statusDescription: "Completed",
    amount: 325.5,
    currency: "KES",
    confirmationCode: "PESAPAL-REF-9001",
    paymentMethod: "M-PESA",
    paymentAccount: "2547XXXXXXX",
    errorCode: null,
    errorMessage: null,
    apiStatus: "200",
    raw: {},
    ...overrides,
  };
}

test("Pesapal status code 0 with the exact Pending Payment error is pending, not a hard API failure", () => {
  assert.equal(isPesapalPendingPaymentResponse({
    status: "500",
    status_code: 0,
    error: { code: "payment_details_not_found", message: "Pending Payment" },
  }), true);
  assert.equal(normalizePesapalStatus(0, "Pending Payment"), "pending");
  assert.equal(isPesapalTransactionStatusResponse({ status: "500", status_code: 0, error: { message: "Pending Payment" } }), true);
  assert.equal(verifyPesapalTransaction(expected, status({
    statusCode: 0,
    errorMessage: "Pending Payment",
    merchantReference: "",
    amount: null,
    currency: null,
    confirmationCode: null,
  })).outcome, "verified_pending");
});

test("other Pesapal status code 0 responses are unknown and cannot settle an errand", () => {
  assert.equal(isPesapalPendingPaymentResponse({
    status: "500",
    status_code: 0,
    error: { code: "invalid_order_tracking_id", message: "Invalid order id" },
  }), false);
  assert.equal(normalizePesapalStatus(0, "Invalid order id"), "unknown");
  assert.equal(isPesapalTransactionStatusResponse({ status: "500", status_code: 0, error: { message: "Invalid order id" } }), true);
  assert.equal(isPesapalTransactionStatusResponse({ status: "500", status_code: 2, error: { message: "Authentication failed" } }), false);
  assert.equal(verifyPesapalTransaction(expected, status({
    statusCode: 0,
    errorMessage: "Invalid order id",
    confirmationCode: null,
  })).outcome, "needs_review");
});

test("completed Pesapal payment requires exact tracking ID, merchant reference, amount, currency and confirmation code", () => {
  assert.deepEqual(verifyPesapalTransaction(expected, status()), {
    outcome: "verified_success",
    reason: "Pesapal confirmed the transaction as completed and its reference, amount and currency match.",
  });
  assert.equal(verifyPesapalTransaction(expected, status({ confirmationCode: null })).outcome, "needs_review");
  assert.equal(verifyPesapalTransaction(expected, status({ amount: 325.49 })).outcome, "needs_review");
  assert.equal(verifyPesapalTransaction(expected, status({ currency: "USD" })).outcome, "needs_review");
  assert.equal(verifyPesapalTransaction(expected, status({ orderTrackingId: "another-tracking-id" })).outcome, "needs_review");
  assert.equal(verifyPesapalTransaction(expected, status({ merchantReference: "OTHER-ORDER" })).outcome, "needs_review");
});

test("verified pending, failed and reversed results stay distinct", () => {
  assert.equal(verifyPesapalTransaction(expected, status({
    statusCode: 0,
    statusDescription: "INVALID",
    errorMessage: "Pending Payment",
    confirmationCode: null,
  })).outcome, "verified_pending");
  assert.equal(verifyPesapalTransaction(expected, status({
    statusCode: 2,
    statusDescription: "Failed",
    confirmationCode: null,
  })).outcome, "verified_failed");
  assert.equal(verifyPesapalTransaction(expected, status({
    statusCode: 3,
    statusDescription: "Reversed",
    confirmationCode: null,
  })).outcome, "verified_reversed");
  assert.equal(normalizePesapalStatus(1), "succeeded");
  assert.equal(normalizePesapalStatus(2), "failed");
  assert.equal(normalizePesapalStatus(3), "reversed");
});

test("public IPN accepts GET and POST, but queries Pesapal status before recording provider state", () => {
  const route = read("../app/api/payments/pesapal/ipn/route.ts");
  assert.match(route, /export async function GET\(request: Request\)/);
  assert.match(route, /export async function POST\(request: Request\)/);
  assert.match(route, /OrderTrackingId/);
  assert.match(route, /OrderMerchantReference/);
  assert.match(route, /OrderNotificationType/);
  assert.match(route, /getPesapalTransactionStatus\(credentials, notification\.orderTrackingId\)/);
  assert.match(route, /verifyPesapalTransaction\(/);
  assert.match(route, /pesapal_ipn_inbox/);
  assert.doesNotMatch(route, /MPESA_CALLBACK_TOKEN|x-pesapal-signature/i);
});

test("Pesapal IPN verifies the provider status before settlement and dispatch release", () => {
  const route = read("../app/api/payments/pesapal/ipn/route.ts");
  const settlement = route.indexOf('if (effectiveOutcome === "verified_success" && attemptStatus === "succeeded")');
  const ledger = route.indexOf("INSERT INTO public.payment_records", settlement);
  const paid = route.indexOf("payment_status='paid'", settlement);
  const dispatch = route.indexOf("INSERT INTO public.customer_runner_dispatch_outbox", settlement);
  assert.ok(settlement > 0 && ledger > settlement && paid > ledger && dispatch > paid);
  assert.ok(route.includes("getPesapalTransactionStatus(credentials, notification.orderTrackingId)"));
  assert.match(route, /verifyPesapalTransaction\(/);
  assert.match(route, /provider_order_tracking_id, provider_status_code/);
  assert.match(route, /paymentProvider: "pesapal"/);
  assert.match(route, /alreadySettledByThisAttempt/);
});

test("IPN status verification is bound to the configured environment and credential version", () => {
  const route = read("../app/api/payments/pesapal/ipn/route.ts");
  assert.match(route, /provider_environment, provider_config_version/);
  assert.match(route, /attempt\.provider_config_version/);
  assert.match(route, /attempt\.provider_ipn_notification_id/);
  assert.match(route, /attempt\.provider_merchant_reference/);
  assert.match(route, /attempt\.provider_merchant_reference !== notification\.orderMerchantReference/);
});

test("migration persists merchant correlation, durable IPN inbox and checkout activation gate", () => {
  const migration = read("../database/migrations/2027-01-02-sami-pesapal-z-ipn-verification.sql");
  assert.match(migration, /ADD COLUMN IF NOT EXISTS provider_merchant_reference/);
  assert.match(migration, /payment_attempts_pesapal_merchant_reference_unique/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.pesapal_ipn_inbox/);
  assert.match(migration, /verified_pending/);
  assert.match(migration, /verified_success/);
  assert.match(migration, /verified_reversed/);
  assert.match(migration, /checkout_flow_ready_at/);
  assert.match(migration, /enabled = false OR checkout_flow_ready_at IS NOT NULL/);
});

test("Admin IPN registration is same-origin, audited and activation remains locked until checkout release", () => {
  const route = read("../app/api/admin/payments/providers/pesapal/route.ts");
  const page = read("../apps/admin/features/payments/PaymentProvidersPage.tsx");
  assert.match(route, /action === "register_ipn"/);
  assert.match(route, /registerPesapalIpn\(credentials/);
  assert.match(route, /'ipn_registered'/);
  assert.match(route, /row\.checkout_flow_ready_at/);
  assert.match(route, /Credentials cannot be replaced while this environment has unresolved Pesapal payment attempts/);
  assert.doesNotMatch(route, /SET enabled=\$2, config_version=config_version\+1/);
  assert.match(page, /"register_ipn"/);
  assert.match(page, /Register IPN URL/);
  assert.match(page, /checkoutFlowReady/);
});


test("contradictory provider results never silently rewrite terminal local payment states", () => {
  assert.equal(protectPesapalTerminalAttempt("failed", "verified_failed").outcome, "verified_failed");
  assert.equal(protectPesapalTerminalAttempt("failed", "verified_success").outcome, "needs_review");
  assert.equal(protectPesapalTerminalAttempt("failed", "verified_pending").outcome, "needs_review");
  assert.equal(protectPesapalTerminalAttempt("succeeded", "verified_success").outcome, "verified_success");
  assert.equal(protectPesapalTerminalAttempt("succeeded", "verified_reversed").outcome, "needs_review");
  assert.equal(protectPesapalTerminalAttempt("succeeded", "verified_failed").outcome, "needs_review");
});

test("IPN body parsing is byte-bounded and provider account values are redacted before persistence", () => {
  const route = read("../app/api/payments/pesapal/ipn/route.ts");
  assert.match(route, /readBoundedBody/);
  assert.match(route, /MAX_NOTIFICATION_BYTES/);
  assert.match(route, /reader\.cancel/);
  assert.match(route, /maskPaymentAccount/);
  assert.match(route, /redactRawProviderPayload/);
  assert.match(route, /FOR SHARE/);
  assert.match(route, /provider_order_tracking_id/);
});

test("Admin IPN registration reuses an existing active URL rather than registering duplicates", () => {
  const route = read("../app/api/admin/payments/providers/pesapal/route.ts");
  assert.match(route, /listPesapalIpns\(credentials\)/);
  assert.match(route, /const reusable = sameUrl\.find/);
  assert.match(route, /SaMi did not create a duplicate/);
  assert.match(route, /hostnameForIpCheck/);
});


test("migration disables any premature provider activation before enforcing the checkout-ready constraint", () => {
  const migration = read("../database/migrations/2027-01-02-sami-pesapal-z-ipn-verification.sql");
  assert.match(migration, /UPDATE public\.payment_provider_configs[\s\S]*enabled = false[\s\S]*checkout_flow_ready_at IS NULL/);
  assert.ok(migration.includes("checkout_release_not_ready"));
});


test("shared database migration filename sorts after the Pesapal provider foundation", () => {
  const names = [
    "2027-01-02-sami-pesapal-z-ipn-verification.sql",
    "2027-01-02-sami-pesapal-payment-provider-foundation.sql",
  ].sort((a, b) => a.localeCompare(b));
  assert.deepEqual(names, [
    "2027-01-02-sami-pesapal-payment-provider-foundation.sql",
    "2027-01-02-sami-pesapal-z-ipn-verification.sql",
  ]);
});


test("IPN rechecks tracking ID, merchant reference, amount and currency against the locked attempt", () => {
  const route = read("../app/api/payments/pesapal/ipn/route.ts");
  assert.match(route, /SELECT id::text AS id,[\s\S]*provider_order_tracking_id[\s\S]*FOR UPDATE/);
  assert.match(route, /orderTrackingId: current\.provider_order_tracking_id/);
  assert.match(route, /merchantReference: current\.provider_merchant_reference/);
  assert.match(route, /amount: Number\(current\.amount\)/);
  assert.match(route, /currency: String\(current\.currency/);
});


test("Pesapal GetIpnList status and error fields are interpreted using the documented response schema", () => {
  const provider = read("../lib/payments/providers/pesapal.ts");
  assert.match(provider, /isPesapalTransactionStatusResponse\(payload\)/);
  assert.match(provider, /item\.status === undefined \|\| String\(item\.status\) === "200"/);
  assert.match(provider, /item\.error == null/);
  assert.match(provider, /GetIpnList returns status\/error per URL but does not return ipn_status/);
});


test("IPN route imports the JavaScript verifier through its declaration-backed module extension", () => {
  const route = read("../app/api/payments/pesapal/ipn/route.ts");
  const declaration = read("../lib/payments/providers/pesapal-verification.d.mts");
  assert.match(route, /pesapal-verification\.mjs/);
  assert.match(declaration, /export function protectPesapalTerminalAttempt/);
});


test("AttemptRow declares the persisted Pesapal tracking ID used by lookup and locked verification", () => {
  const route = read("../app/api/payments/pesapal/ipn/route.ts");
  assert.match(route, /type AttemptRow = \{[\s\S]*?provider_order_tracking_id: string \| null;/);
  assert.match(route, /provider_order_tracking_id: string \| null;[\s\S]*?\};/);
  assert.match(route, /SELECT id::text AS id,[\s\S]*?provider_order_tracking_id[\s\S]*?FROM public\.payment_attempts/);
});
