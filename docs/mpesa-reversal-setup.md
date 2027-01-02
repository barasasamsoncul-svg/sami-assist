# SaMi Daraja STK Push setup

This section configures the Customer's upfront M-PESA payment for SaMi's
errand-service fee. Seller goods and shopping costs remain separate.

## 1. Configure Vercel Preview (sandbox)

In Vercel, open the SaMi project and go to Settings → Environment Variables.
Add the following variables to the **Preview** environment:

| Variable | Value |
|---|---|
| `MPESA_ENV` | `sandbox` |
| `MPESA_TRANSACTION_TYPE` | `CustomerPayBillOnline` |
| `MPESA_SHORTCODE` | Safaricom sandbox shortcode |
| `MPESA_CONSUMER_KEY` | Sandbox application consumer key |
| `MPESA_CONSUMER_SECRET` | Sandbox application consumer secret |
| `MPESA_PASSKEY` | Sandbox STK Push passkey |
| `MPESA_CALLBACK_TOKEN` | Unique random secret, at least 32 characters |
| `MPESA_CALLBACK_URL` | Public HTTPS Preview callback URL |

The callback URL must end with:

`/api/payments/mpesa/callback`

For example:

`https://your-preview-domain.example/api/payments/mpesa/callback`

Use the sandbox credentials and shortcode issued for the Daraja application.
Do not substitute production credentials into Preview.

## 2. Configure Vercel Production (live)

Configure a separate set of environment variables under the **Production**
environment:

| Variable | Value |
|---|---|
| `MPESA_ENV` | `production` |
| `MPESA_TRANSACTION_TYPE` | `CustomerPayBillOnline` |
| `MPESA_SHORTCODE` | Approved live PayBill or Till shortcode |
| `MPESA_CONSUMER_KEY` | Live application consumer key |
| `MPESA_CONSUMER_SECRET` | Live application consumer secret |
| `MPESA_PASSKEY` | Live STK Push passkey |
| `MPESA_CALLBACK_TOKEN` | Separate production random secret, at least 32 characters |
| `MPESA_CALLBACK_URL` | Production HTTPS callback URL |

The production callback must end with:

`/api/payments/mpesa/callback`

Use `CustomerPayBillOnline` for the applicable PayBill configuration or
`CustomerBuyGoodsOnline` for an approved Buy Goods configuration. The
transaction type must match the shortcode and STK product provisioned
by Safaricom.

Do not copy sandbox credentials into Production. Do not enable live
payments until the live Daraja application and shortcode are approved
and tested.

## 3. Callback requirements

The callback endpoint must be publicly reachable over HTTPS.

- Do not protect the callback with an interactive login.
- Do not require a browser session for Safaricom's callback.
- Keep the callback token secret.
- Use a different callback token in Preview and Production.
- Do not expose any Daraja credential through a `NEXT_PUBLIC_` variable.
- Do not commit credentials to Git.

The checkout API adds the callback token to the callback URL. Safaricom
must be able to reach the endpoint and send the STK result.

## 4. Verify configuration

After setting the environment variables, deploy the relevant Vercel
environment so the deployment receives the new values.

Check:

`GET /api/payments/mpesa/status`

The response must show:

- `provider`: `mpesa`
- `configured`: `true`
- The correct environment (`sandbox` or `production`)
- An empty `missing` array

This status endpoint reports configuration completeness. It does not
prove that Safaricom credentials are valid or that a payment can succeed.

## 5. Sandbox end-to-end test

Before enabling live payments, verify the complete flow:

1. Customer selects M-PESA and enters the Kenyan phone number.
2. SaMi saves the errand and creates the payment attempt.
3. Daraja receives the STK Push request.
4. The Customer receives the prompt and enters their PIN.
5. Safaricom sends the callback to SaMi.
6. SaMi validates the callback and records the receipt.
7. The payment status becomes paid only after successful verification
   of the required amount.
8. The errand is released to Runner dispatch only when its service fee
   is fully paid and the errand is eligible for dispatch.
9. The Customer can view the updated payment status.
10. An unresolved or ambiguous payment appears in the Admin reconciliation
    queue rather than being treated as paid.

Also test a declined payment, a delayed callback, a repeated callback,
an incorrect amount, and an already-cancelled errand.

## 6. STK status recovery

The status endpoint and reconciliation worker use the same Daraja
environment and credentials as checkout.

Ensure the Daraja application has M-PESA Express Query enabled for the
selected environment. Keep the platform recovery schedule active so
unresolved STK attempts can be checked automatically.

A missing callback must not be treated as proof of payment. Successful
provider status without a verified receipt is held for operations review.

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
