# SaMi Pesapal Phase 4.4 — test assertion correction

This is a narrowly scoped test-only correction for the Phase 4.3 validation result.

The IPN settlement regression test used a regular-expression literal containing unescaped parentheses to locate a literal function call. The assertion is changed to `String.includes`, which checks the exact source text without regex metacharacter interpretation.

## Apply

From the repository root (`C:\dev\sami-assist-web`), run:

```powershell
node .\sami-pesapal-phase-4.4\fix-pesapal-ipn-test-assertion.mjs
```

Then run:

```powershell
node --test tests/pesapal-ipn-verification.test.mjs tests/pesapal-checkout-release.test.mjs
npm test
```

This patch changes only `tests/pesapal-ipn-verification.test.mjs`. It does not modify application code, database migrations, provider configuration, or Git state. Do not apply migrations or enable Pesapal solely on the basis of this test correction; the application still needs a clean typecheck, test suite, code review, and Sandbox verification.
