# SaMi M-PESA reversal deployment setup

The cancellation path queues one reversal for each successful M-PESA STK service-fee payment. The reversal worker calls Daraja and stores the submission result. A refund is **not** marked as completed until Safaricom calls the reversal ResultURL with a successful result.

## Vercel environment variables

Keep all credentials in Vercel encrypted environment variables. Never commit them to Git or place the encrypted SecurityCredential in application source.

Existing Daraja checkout variables (reuse the same business account):
- `MPESA_ENV`: `sandbox` or `production`.
- `MPESA_SHORTCODE`: SaMi PayBill/Till shortcode receiving the upfront service-fee payment.
- `MPESA_CONSUMER_KEY`
- `MPESA_CONSUMER_SECRET`

Required reversal variables:
- `MPESA_REVERSAL_INITIATOR`: Safaricom-approved reversal initiator name.
- `MPESA_REVERSAL_SECURITY_CREDENTIAL`: the Safaricom-certificate-encrypted security credential for that initiator and environment.
- `MPESA_REVERSAL_CALLBACK_TOKEN`: independent random secret with at least 32 characters.
- `MPESA_REVERSAL_RECEIVER_IDENTIFIER_TYPE`: optional Daraja receiver identifier type; defaults to `4` (shortcode).

The application uses `APP_URL` to build the public callback URLs, with the active Vercel deployment URL as a fallback. Set `APP_URL` to the production SaMi origin for production. Allow Safaricom to reach:
- `/api/payments/mpesa/reversal-callback?token=<MPESA_REVERSAL_CALLBACK_TOKEN>`
- `/api/payments/mpesa/reversal-callback?token=<MPESA_REVERSAL_CALLBACK_TOKEN>&timeout=1`

## Operational behavior

- A cancellation queues reversal requests for every successful M-PESA attempt on the errand. Cash errands do not create M-PESA reversals.
- Reversal submission is attempted immediately after cancellation and retried by the existing platform-recovery schedule.
- Daraja submission acceptance is not a refund confirmation. Only a successful ResultURL callback inserts the refund record.
- Ambiguous timeouts are marked `unknown` for reconciliation and are not automatically re-submitted, to avoid reversing the same receipt twice.
- A Daraja failure result is retained as `failed`; operations must review and resolve it.
- Test the complete cancellation/reversal callback against the Safaricom sandbox using sandbox credentials before enabling production.

## Database migrations

The Customer migration is under `database/migrations`; the Runner wallet migration is under `apps/runner/database/migrations`. Both are applied by the existing production migration workflow when the change is promoted through the production branch and the corresponding migration URL secrets are configured.


## STK Push recovery and operations reconciliation

Automatic STK recovery uses Daraja's M-PESA Express Query endpoint. It reuses the existing checkout credentials:
- `MPESA_ENV`
- `MPESA_SHORTCODE`
- `MPESA_CONSUMER_KEY`
- `MPESA_CONSUMER_SECRET`
- `MPESA_PASSKEY`

Confirm the Daraja application is enabled for M-PESA Express Query in the selected environment. No additional API secret is required.

The recovery worker queries unresolved attempts through the existing platform-recovery schedule. A query result of `ResultCode=4999` is still processing and must not unlock another payment. A confirmed non-zero final ResultCode marks the attempt failed and permits a retry. A result of `ResultCode=0` without the receipt callback is not sufficient to mark payment paid; it moves to manual reconciliation instead.

Customers can use **Check M-PESA status** on the errand details screen. A pending or verification-pending attempt remains blocked from a second checkout.

Admins can review these attempts in **Admin → Errands → M-PESA payments requiring reconciliation**. Only after comparing the receipt and exact amount with Safaricom or the business statement should the Admin choose:
- **Verified paid** to save the original receipt and settle/dispatch an eligible errand.
- **Verified failed** to record a confirmed failure and make a new checkout eligible.

Every decision requires an operations note and is written to the errand event history. The reconciliation endpoint accepts only the isolated SaMi Admin session and same-origin requests.
