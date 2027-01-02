# SaMi Pesapal Phase 4.2 — IPN request-scope correction

This is a focused correction for the Phase 4 TypeScript error:

`app/api/payments/pesapal/ipn/route.ts(...): error TS2552: Cannot find name 'request'.`

The Phase 4 dispatch-wake block runs inside `processNotification`, which is a helper and does not have a `request` variable in scope. This correction passes the request origin explicitly from both route handlers and uses that origin only as the fallback when `APP_URL` is not configured.

## Apply

From the repository root, extract this ZIP into the repository root, then run:

```powershell
node .\sami-pesapal-phase-4.2\fix-pesapal-ipn-request-scope.mjs
```

The script normalizes line endings for exact matching, validates all four anchors before writing, restores the file's original newline convention, and does not run Git commands. If any anchor differs, it stops without writing.

Then run:

```powershell
npx tsc --noEmit --pretty false
```

Do not apply the database migration or enable Pesapal until TypeScript and the test suite pass.
