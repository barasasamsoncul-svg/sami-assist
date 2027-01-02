# SaMi Pesapal Phase 4.3 — Test Corrections

This is a focused test-only correction for the Phase 4 integration.

It fixes:
1. A malformed regular-expression literal generated in `tests/pesapal-ipn-verification.test.mjs` because the escape character was lost inside the Phase 4 installer template string.
2. Two stale assertions that still expected `Upfront M-PESA payment was not confirmed`, even though Phase 4 intentionally changed the Customer completion screen copy to the provider-neutral `Upfront online payment was not confirmed`.

The installer validates exactly one occurrence of each expected source fragment in all three files before writing any of them. It preserves each file's existing line-ending convention and runs no Git commands.

## Apply

Extract this folder into the SaMi repository root, then run:

```powershell
node .\sami-pesapal-phase-4.3\fix-pesapal-phase-4-tests.mjs
```

Then run:

```powershell
node --test tests/pesapal-ipn-verification.test.mjs tests/pesapal-checkout-release.test.mjs
npm test
npx tsc --noEmit --pretty false
git diff --check
```

This patch does not modify application code or database migrations. Do not apply the Pesapal checkout migration or enable either provider environment until the full validation set passes and the rollout plan is reviewed.
