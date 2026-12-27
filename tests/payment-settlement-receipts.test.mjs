import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("new in-app requests are held until the verified full M-PESA callback releases dispatch", () => {
  const create = read("../app/api/dispatch/route.ts");
  const callback = read("../app/api/payments/mpesa/callback/route.ts");
  const status = read("../app/api/customer/errands/[id]/payment-status/route.ts");
  const errandDetails = read("../apps/mobile/app/(app)/errand/[id].tsx");
const cancellationApi = read(
  "../apps/mobile/src/features/errands/customer-lifecycle-api.ts",
);
const lifecycle = read(
  "../apps/mobile/src/features/errands/useCustomerErrandLifecycle.ts",
);
const trackingScreen = read(
  "../apps/mobile/src/components/CustomerLiveTrackingScreen.tsx",
);
  assert.match(create, /if \(servicePaymentMethod === "cash"\)\s*\{[\s\S]*customer_runner_dispatch_outbox/);
  assert.match(create, /if \(servicePaymentMethod === "cash"\)\s*\{[\s\S]*after\(async \(\) =>/);
  assert.ok(callback.includes("fullyPaid && errand.status === \"requested\" && !attempt.route_change_id"));
  assert.ok(callback.includes("paymentConfirmed: true"));
  assert.ok(callback.includes("status === \"cancelled\""));
  const lateCancelledPayment = callback.slice(
    callback.indexOf('if (errand.status === "cancelled")'),
    callback.indexOf("const callbackRouteChangeId"),
  );
  assert.ok(lateCancelledPayment.includes('errand.service_payment_method !== "in_app"'));
  assert.ok(lateCancelledPayment.includes("SET status='succeeded'"));
  assert.ok(lateCancelledPayment.includes("INSERT INTO payment_records"));
  assert.ok(lateCancelledPayment.includes("queueMpesRefund"));
  assert.ok(status.includes('errand.payment_status === "paid"'));
  assert.ok(!create.includes("In-app payment is selected"));
  assert.ok(create.includes("Customer must complete upfront M-PESA before operations can assign"));
  assert.ok(create.includes("Customer must complete upfront M-PESA before a Runner can accept"));
  assert.ok(create.includes("(e.service_payment_method <> 'in_app' OR e.payment_status='paid')"));
  const checkout = read("../app/api/payments/mpesa/checkout/route.ts");
  const runnerDispatch = read("../app/api/internal/runner-dispatch/route.ts");
  assert.ok(checkout.includes("errand.status !== \"requested\" || errand.provider_id !== null"));
  assert.ok(checkout.includes("!routeChangeId"));
  assert.ok(runnerDispatch.includes("errand.payment_status !== \"paid\""));
  assert.ok(runnerDispatch.includes("Blocked from Runner dispatch until the full upfront M-PESA"));
 const activeStatuses =
  errandDetails.match(
    /const ACTIVE_STATUSES = new Set\(\[([\s\S]*?)\]\);/,
  )?.[1] ?? "";

assert.match(activeStatuses, /"requested"/);
assert.ok(
 errandDetails.includes("ACTIVE_STATUSES.has(errand.status)"),
);
});

test("M-PESA cancellation reverses all verified successful STK receipts, and only Safaricom success records a refund", () => {
  const cancel = read("../app/api/customer/errands/[id]/cancel/route.ts");
  const dispatch = read("../app/api/dispatch/route.ts");
  const cancellationApi = read(
  "../apps/mobile/src/features/errands/customer-lifecycle-api.ts",
);
const lifecycle = read(
  "../apps/mobile/src/features/errands/useCustomerErrandLifecycle.ts",
);
const trackingScreen = read(
  "../apps/mobile/src/components/CustomerLiveTrackingScreen.tsx",
);
  const reversal = read("../app/api/internal/mpesa-reversal-recovery/route.ts");
  const callback = read("../app/api/payments/mpesa/reversal-callback/route.ts");
  const reversalInbox = read("../lib/payments/mpesa/reversal-callback-inbox.ts");
  const migration = read("../database/migrations/2026-12-26-sami-settlement-receipts.sql");
  assert.ok(cancel.includes("queueAllRemainingMpesRefunds"));
  assert.ok(cancel.includes("getErrandRefundSummary"));
  const refundQueue = read("../lib/payments/mpesa/refund-queue.ts");
  assert.ok(refundQueue.includes("ON CONFLICT (idempotency_key) DO UPDATE"));
  assert.ok(refundQueue.includes("WHERE public.mpesa_reversal_outbox.status = 'failed'"));
  assert.ok(refundQueue.includes("reservedAmount"));
  assert.ok(cancel.includes('(!runnerJob || runnerJob.status === "cancelled")'));
  assert.ok(cancel.includes("refundUnallocatedAmount > 0.009"));
  const refundSummary = read("../lib/payments/mpesa/refund-summary.ts");
  assert.ok(refundSummary.includes("summarizeReversalRows"));
assert.ok(
  cancellationApi.includes(
    'const CUSTOMER_ERRAND_API = "/api/customer/errands"',
  ),
);
assert.ok(
  cancellationApi.includes("`${errandEndpoint(errandId)}/cancel`"),
);
assert.ok(cancellationApi.includes("refundMessage: string"));
assert.ok(lifecycle.includes("return result;"));
assert.ok(trackingScreen.includes("actionResult?.refundMessage"));
  assert.ok(dispatch.includes("queueAllRemainingMpesRefunds"));
  assert.ok(dispatch.includes("/api/internal/mpesa-reversal-recovery"));
  assert.ok(cancel.includes("mpesa-reversal-recovery"));
  assert.ok(reversal.includes("/mpesa/reversal/v1/request"));
  assert.ok(reversal.includes("SecurityCredential"));
  assert.ok(reversal.includes("status='unknown'"));
  assert.ok(reversalInbox.includes("if (resultCode === 0)"));
  assert.ok(reversalInbox.includes("SET status='succeeded'"));
  assert.ok(reversalInbox.includes("record_type, amount"));
  assert.ok(reversalInbox.includes("recorded_by, runner_ref, record_type"));
  assert.ok(reversalInbox.includes("VALUES ($1::uuid, NULL, 'safaricom-reversal'"));
  assert.ok(!reversalInbox.includes("reversal.customer_id"));
  const hardeningMigration = read("../database/migrations/2026-12-27-sami-settlement-hardening.sql");
  assert.ok(migration.includes("UNIQUE (payment_attempt_id)"));
  assert.ok(hardeningMigration.includes("DROP CONSTRAINT IF EXISTS mpesa_reversal_outbox_payment_attempt_id_key"));
  assert.ok(hardeningMigration.includes("mpesa_reversal_outbox_idempotency_unique"));
});

test("Runner wallet posts the net payout once only after an upfront in-app payment is verified", () => {
  const status = read("../app/api/runner/jobs/[id]/status/route.ts");
  const migration = read("../apps/runner/database/migrations/2026-12-26-runner-wallet-ledger.sql");
  const api = read("../app/api/runner/wallet/route.ts");
  const screen = read("../apps/runner/app/(app)/runner-section.tsx");
  assert.ok(status.includes('completionPayment?.service_payment_method === "in_app"'));
  assert.ok(status.includes('completionPayment.payment_status === "paid"'));
  assert.ok(status.includes("completionPayment.provider_earning_amount"));
  assert.ok(status.includes("SET runner_payout_amount=$2, currency=$3"));
  assert.ok(status.includes("ON CONFLICT (job_id, transaction_type) DO UPDATE"));
  assert.ok(migration.includes("UNIQUE (job_id, transaction_type)"));
  assert.ok(api.includes("runner_wallet_transactions"));
  assert.ok(screen.includes('apiRequest<{ wallet: NonNullable<typeof wallet> }>("/api/runner/wallet")'));
  assert.ok(!screen.includes("Your earnings total and payout history will appear here when the Runner earnings service is connected."));
});

test("cash payment due notification is queued at destination arrival and routes to Customer payment screen", () => {
  const integration = read("../app/api/internal/runner-integration/route.ts");
  const delivery = read("../app/api/internal/payment-due-notification-recovery/route.ts");
  const push = read("../apps/mobile/src/features/notifications/CustomerNotificationNavigation.tsx");
  const inbox = read("../apps/mobile/app/(app)/notifications.tsx");
  assert.ok(integration.includes('snapshot.errand_stage === "delivery_arrived"'));
  assert.ok(integration.includes("'payment_due'"));
  assert.ok(integration.includes("customer_notification_delivery_outbox"));
  assert.ok(integration.includes("errand_payment_due"));
  assert.ok(delivery.includes("sendExpoPushToAccount"));
  assert.ok(push.includes('data?.type === "errand_payment_due"'));
  assert.ok(push.includes('pathname: "/(app)/errand/[id]/completion-payment"'));
  assert.ok(inbox.includes('item.kind === "payment_due"'));
});

test("completion creates one automatic PDF receipt email and supports manual resend/download", () => {
  const integration = read("../app/api/internal/runner-integration/route.ts");
  const route = read("../app/api/customer/errands/[id]/receipt/route.ts");
  const service = read("../lib/receipts/service.ts");
  const pdf = read("../lib/receipts/pdf.ts");
  const sender = read("../lib/email/send-receipt.ts");
 const ui = read("../apps/mobile/app/(app)/errand/[id].tsx");
  assert.ok(integration.includes("receipt_email_outbox"));
  assert.ok(integration.includes("idempotency_key"));
  assert.ok(route.includes('"Content-Type": "application/pdf"'));
  assert.ok(route.includes("kind='manual_resend'"));
  assert.ok(service.includes("Goods purchased from a seller are separate."));
  assert.ok(!service.includes("e.discount_amount"));
  assert.ok(pdf.includes("%PDF-1.4"));
  assert.ok(sender.includes('contentType: "application/pdf"'));
  assert.ok(ui.includes('label: "Resend by email"'));
assert.ok(ui.includes('label: "Download receipt"'));
assert.ok(ui.includes('import * as FileSystem from "expo-file-system/legacy"'));
assert.ok(ui.includes("FileSystem.downloadAsync("));
assert.ok(ui.includes("async function resendReceipt()"));
assert.ok(ui.includes('method: "POST"'));
});

test("platform recovery includes receipt, reversal and payment push retry workers", () => {
  const route = read("../app/api/internal/platform-recovery/route.ts");
  assert.ok(route.includes("recoverReceiptEmails"));
  assert.ok(route.includes("recoverMpesReversals"));
  assert.ok(route.includes("recoverPaymentDueNotifications"));
});

test("M-PESA is never initiated at the end of a trip", () => {
  const screen = read("../apps/mobile/app/(app)/errand/[id]/completion-payment.tsx");
  assert.ok(!screen.includes("/api/payments/mpesa/checkout"));
  assert.ok(!screen.includes("startMpesPayment"));
  assert.ok(screen.includes("Upfront M-PESA payment was not confirmed"));
  assert.ok(screen.includes("Pay your Runner in cash"));
});
