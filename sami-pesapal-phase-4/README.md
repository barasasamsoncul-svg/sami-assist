# SaMi Pesapal Phase 4 — hosted checkout and verified settlement

This bundle is for the existing `feat/pesapal-payment-gateway` branch. It does not run Git commands, commit, push, change branches, or access your local repository directly.

## What this phase adds

- Customer `Online payment` now starts a Pesapal hosted checkout. The mobile app does not collect an M-PESA phone number or expose a card selector; payment details are entered on Pesapal's hosted page.
- Runtime provider selection: Vercel Preview and local Development use Pesapal Sandbox. Vercel Production uses Production. The provider must also be explicitly enabled in Admin for that environment.
- Each attempt is persisted before submitting the Pesapal order, with its environment, config version, merchant reference and IPN identifier.
- The Customer payment-status refresh invokes the same IPN verification route used by Pesapal, so a Customer can request a fresh authoritative status check.
- Only a server-verified successful transaction with matching tracking ID, merchant reference, amount, currency and confirmation code records the `payment_records` ledger row, sets the errand paid, and creates the existing Runner dispatch outbox event.
- The existing M-PESA callback/reversal implementation is retained. The Daraja checkout endpoint rejects new initial upfront checkouts but keeps its existing route-change path unchanged.
- Pesapal's return URL deep-links back to the errand tracking screen. The redirect itself is never treated as proof of payment.

## Scope deliberately not included

- Automated Pesapal refunds/reversals. The existing refund outbox is M-PESA/Daraja-specific. A Pesapal refund workflow must be implemented separately before enabling any automatic Pesapal refunds.
- Migrating existing M-PESA payment attempts or refunds.
- Additional route-change payments through Pesapal. Existing M-PESA route-change checkout remains in place for this release.
- An in-app Card choice. The SaMi app displays one provider-neutral `Online payment` option only. Payment instruments shown by the Pesapal hosted page depend on the methods enabled on the merchant's Pesapal account; keep that merchant configuration M-PESA-only during the initial rollout if Cards are not yet intended.
- Persistent Customer payment-default preferences and the per-errand override UX. Phase 1 prepared the preferences table, but this release keeps the existing intake selection behaviour; that preference UI/API still needs its own phase.
- A resume button for an abandoned hosted checkout. The app can continue polling the stored payment attempt and protect against duplicate charges, but reopening the same hosted Pesapal URL is not part of this phase. Do not start another payment while the attempt remains pending or under verification; contact SaMi support if it cannot be resolved.

## Installation

1. Confirm the terminal is at the repository root and on `feat/pesapal-payment-gateway`.
2. Ensure the Phase 3.2 correction was applied. It adds `provider_order_tracking_id` to the IPN route type.
3. Extract this ZIP into the repository root, preserving the `sami-pesapal-phase-4` folder.
4. Run:

```powershell
node .\sami-pesapal-phase-4\apply-pesapal-phase-4.mjs
```

The installer stages all generated and patched files in memory first. It writes them only after every source block has matched exactly once. If it stops with an `expected one exact match` error, no repository files have been changed; send the complete error and current file to ChatGPT so the patch can be adjusted to your branch head.

## Validation — before any migration

```powershell
npx next typegen
npx tsc --noEmit --pretty false
node --test tests/pesapal-ipn-verification.test.mjs tests/pesapal-checkout-release.test.mjs
npm test
```

Do not apply a database migration until type-checking and the tests pass.

## Sandbox deployment and database

Apply the new migration only to your intended Sandbox/Development database after the Preview deployment contains the Phase 4 code:

```powershell
npm run db:migrate
```

The migration marks the checkout release as technically ready but does **not** enable Pesapal. In Admin → Payments → Pesapal:

1. Save Sandbox credentials.
2. Test the connection.
3. Register the Sandbox IPN URL.
4. Enable Sandbox explicitly.

Preview deployments use Sandbox. Do not enable Production while validating. Do not apply this migration to Production as part of the Sandbox test.

## Sandbox acceptance test

1. In the deployed Preview app, create a new errand with `Online payment` selected.
2. Confirm the app opens the Pesapal hosted checkout.
3. Complete a Sandbox payment.
4. Confirm the Customer tracking screen changes to paid only after the IPN/status verification is processed.
5. Confirm exactly one `payment_records` service-payment row exists for the Pesapal attempt.
6. Confirm one `customer_runner_dispatch_outbox` row is created only after verified payment, then confirm Runner dispatch begins.
7. Repeat with a pending/abandoned Sandbox payment and confirm no payment ledger row or Runner dispatch is created.
8. Confirm a Cash errand still dispatches immediately and the Runner cash-collection flow is unchanged.

## Important operational boundary

Do not take real customer payments until the Sandbox acceptance test passes. This phase has not been tested against your live PostgreSQL instance or Pesapal merchant account from this workspace. It is a code bundle for you to apply and validate, not a claim that the integration is already production-proven.

### Installer compatibility note

This bundle includes a line-ending-safe installer. It normalizes source files in memory for exact-anchor validation and restores each existing file's original newline convention when writing. This supports Windows CRLF working trees without weakening the exact-match safeguards. All changes remain staged in memory until every patch anchor validates.
