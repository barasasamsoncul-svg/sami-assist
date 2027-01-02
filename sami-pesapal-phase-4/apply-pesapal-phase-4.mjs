import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const bundleRoot = dirname(fileURLToPath(import.meta.url));
const repoRoot = process.cwd();

const stagedWrites = new Map();
const sourceNewlines = new Map();
function read(path) {
  if (stagedWrites.has(path)) return stagedWrites.get(path);
  const original = readFileSync(resolve(repoRoot, path), "utf8");
  // Exact patch anchors are authored with LF. Normalize Windows CRLF (and
  // legacy CR) for matching, then restore each existing file's original
  // newline convention at the final write stage.
  sourceNewlines.set(path, original.includes("\r\n") ? "\r\n" : original.includes("\r") ? "\r" : "\n");
  return original.replace(/\r\n?/g, "\n");
}
function write(path, content) {
  stagedWrites.set(path, content);
}
function copyFromBundle(source, target) {
  stagedWrites.set(target, readFileSync(resolve(bundleRoot, source), "utf8"));
}
function replaceExactly(source, oldValue, newValue, label) {
  const count = source.split(oldValue).length - 1;
  if (count !== 1) throw new Error(`${label}: expected one exact match, found ${count}. No more files were changed after this failure.`);
  return source.replace(oldValue, newValue);
}
function replaceRegexExactly(source, pattern, replacement, label) {
  const matches = [...source.matchAll(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`))];
  if (matches.length !== 1) throw new Error(`${label}: expected one matching block, found ${matches.length}.`);
  return source.replace(pattern, replacement);
}

// Copy the new server-side endpoints/helper first. The user runs this only from
// the root of the existing feat/pesapal-payment-gateway working tree.
copyFromBundle("lib/payments/providers/pesapal-runtime-config.ts", "lib/payments/providers/pesapal-runtime-config.ts");
copyFromBundle("app/api/payments/pesapal/checkout/route.ts", "app/api/payments/pesapal/checkout/route.ts");
copyFromBundle("app/api/payments/pesapal/return/route.ts", "app/api/payments/pesapal/return/route.ts");
copyFromBundle("database/migrations/2027-01-02-sami-pesapal-zz-checkout-release.sql", "database/migrations/2027-01-02-sami-pesapal-zz-checkout-release.sql");
copyFromBundle("tests/pesapal-checkout-release.test.mjs", "tests/pesapal-checkout-release.test.mjs");

// IPN: turn a verified Pesapal success into the canonical payment ledger entry
// and release the existing durable Runner dispatch outbox. Verification still
// uses the existing locked attempt + config-version correlation checks.
{
  let source = read("app/api/payments/pesapal/ipn/route.ts");
  source = replaceExactly(
    source,
    "  provider_order_tracking_id: string | null;\n};",
    "  provider_order_tracking_id: string | null;\n  provider_status_code: number | null;\n};",
    "IPN provider status-code type",
  );
  const trackingSelect = "              provider_order_tracking_id\n       FROM public.payment_attempts";
  if (source.split(trackingSelect).length - 1 !== 2) throw new Error("IPN attempt queries: expected two provider tracking selects.");
  source = source.replaceAll(trackingSelect, "              provider_order_tracking_id, provider_status_code\n       FROM public.payment_attempts");
  source = replaceExactly(
    source,
    `    const lockedVerification = verifyPesapalTransaction({
      orderTrackingId: current.provider_order_tracking_id || notification.orderTrackingId,
      merchantReference: current.provider_merchant_reference || "",
      amount: Number(current.amount),
      currency: String(current.currency || "KES").trim(),
    }, providerStatus);
    const terminalProtection = protectPesapalTerminalAttempt(current.status, lockedVerification.outcome);`,
    `    const verifiedStatus = verifyPesapalTransaction({
      orderTrackingId: current.provider_order_tracking_id || notification.orderTrackingId,
      merchantReference: current.provider_merchant_reference || "",
      amount: Number(current.amount),
      currency: String(current.currency || "KES").trim(),
    }, providerStatus);
    const lockedVerification = current.provider_status_code === 3 && verifiedStatus.outcome === "verified_success"
      ? { outcome: "needs_review" as const, reason: "Pesapal previously reported that this transaction was reversed; the contradictory completed status requires finance reconciliation." }
      : verifiedStatus;
    const terminalProtection = protectPesapalTerminalAttempt(current.status, lockedVerification.outcome);`,
    "IPN previous-reversal guard",
  );
  source = replaceExactly(
    source,
    "  const client = await databasePool().connect();\n  try {\n    await client.query(\"BEGIN\");",
    "  const client = await databasePool().connect();\n  let shouldWakeDispatch = false;\n  try {\n    await client.query(\"BEGIN\");",
    "IPN dispatch wake state",
  );

  const oldStatus = `    const attemptStatus = current.status === "succeeded" || current.status === "failed" || current.status === "verification_pending"
      ? current.status
      : effectiveOutcome === "verified_failed"
        ? "failed"
        : effectiveOutcome === "needs_review" || effectiveOutcome === "verified_reversed"
          ? "verification_pending"
          : "pending";

    await client.query(
      \`UPDATE public.payment_attempts
       SET status=$2,
           provider_status_code=$3,
           provider_confirmation_code=COALESCE(NULLIF($4,''),provider_confirmation_code),
           provider_payment_method=COALESCE(NULLIF($5,''),provider_payment_method),
           provider_payment_account=COALESCE(NULLIF($6,''),provider_payment_account),
           provider_result_description=$7,
           status_check_count=status_check_count+1,
           last_status_checked_at=now(),
           status_check_payload=$8::jsonb,
           updated_at=now()
       WHERE id=$1::uuid\`,
      [
        attempt.id,
        attemptStatus,
        providerStatus.statusCode,
        providerStatus.confirmationCode || "",
        providerStatus.paymentMethod || "",
        maskPaymentAccount(providerStatus.paymentAccount) || "",
        effectiveReason.slice(0, 500),
        JSON.stringify(providerPayload),
      ],
    );
    await client.query(
      \`UPDATE public.pesapal_ipn_inbox
       SET verification_status=$2, provider_status_code=$3,
           provider_status_payload=$4::jsonb, last_error=$5,
           attempt_count=attempt_count+1, verified_at=now(), updated_at=now()
       WHERE id=$1::uuid\`,
      [inboxId, effectiveOutcome, providerStatus.statusCode, JSON.stringify(providerPayload), effectiveOutcome === "needs_review" ? effectiveReason : null],
    );
    await client.query("COMMIT");

    // This phase only verifies and durably records provider state. It does not
    // mark an errand paid or dispatch a Runner. The settlement/release worker is
    // added with the checkout integration phase after these records are tested.
    return acknowledgement(notification, 200, \`Pesapal status verified: \${effectiveOutcome}.\`);`;

  const newStatus = `    const attemptStatus = current.status === "succeeded" || current.status === "failed"
      ? current.status
      : current.status === "verification_pending" && effectiveOutcome === "verified_pending"
        ? "verification_pending"
        : effectiveOutcome === "verified_success"
          ? "succeeded"
          : effectiveOutcome === "verified_failed"
            ? "failed"
            : effectiveOutcome === "needs_review" || effectiveOutcome === "verified_reversed"
              ? "verification_pending"
              : "pending";

    await client.query(
      \`UPDATE public.payment_attempts
       SET status=$2,
           provider_status_code=$3,
           provider_confirmation_code=COALESCE(NULLIF($4,''),provider_confirmation_code),
           provider_receipt=COALESCE(NULLIF($4,''),provider_receipt),
           provider_payment_method=COALESCE(NULLIF($5,''),provider_payment_method),
           provider_payment_account=COALESCE(NULLIF($6,''),provider_payment_account),
           provider_result_description=$7,
           status_check_count=status_check_count+1,
           last_status_checked_at=now(),
           status_check_payload=$8::jsonb,
           updated_at=now()
       WHERE id=$1::uuid\`,
      [
        attempt.id,
        attemptStatus,
        providerStatus.statusCode,
        providerStatus.confirmationCode || "",
        providerStatus.paymentMethod || "",
        maskPaymentAccount(providerStatus.paymentAccount) || "",
        effectiveReason.slice(0, 500),
        JSON.stringify(providerPayload),
      ],
    );

    if (effectiveOutcome === "verified_success" && attemptStatus === "succeeded") {
      const errandResult = await client.query<{
        status: string;
        provider_id: string | null;
        service_payment_method: string;
        payment_status: string;
        payment_method: string | null;
        payment_reference: string | null;
        app_payment_reference: string | null;
        service_fee_amount: string | number;
        public_code: string;
      }>(
        \`SELECT status, provider_id::text AS provider_id,
                service_payment_method, payment_status, payment_method,
                payment_reference, app_payment_reference,
                service_fee_amount, public_code
         FROM public.errands WHERE id=$1::uuid FOR UPDATE\`,
        [attempt.errand_id],
      );
      const paidErrand = errandResult.rows[0];
      const confirmation = providerStatus.confirmationCode || notification.orderTrackingId;
      const alreadySettledByThisAttempt = current.status === "succeeded" &&
        paidErrand?.payment_status === "paid" &&
        paidErrand.payment_method === "Pesapal" &&
        (paidErrand.payment_reference === confirmation ||
         paidErrand.app_payment_reference === notification.orderTrackingId);
      if (alreadySettledByThisAttempt) {
        await client.query(
          \`UPDATE public.pesapal_ipn_inbox
           SET verification_status='verified_success', provider_status_code=$2,
               provider_status_payload=$3::jsonb, last_error=NULL,
               attempt_count=attempt_count+1, verified_at=now(), updated_at=now()
           WHERE id=$1::uuid\`,
          [inboxId, providerStatus.statusCode, JSON.stringify(providerPayload)],
        );
        await client.query("COMMIT");
        return acknowledgement(notification, 200, "Pesapal payment was already verified and settled.");
      }
      const amountMatches = Boolean(paidErrand) &&
        Math.abs(Number(current.amount) - Number(paidErrand.service_fee_amount)) <= 0.01;
      const canRelease = Boolean(paidErrand) &&
        paidErrand.status === "requested" &&
        paidErrand.provider_id === null &&
        paidErrand.service_payment_method === "in_app" &&
        paidErrand.payment_status !== "paid" && amountMatches;
      await client.query(
        \`INSERT INTO public.payment_records
          (errand_id, recorded_by, record_type, amount, currency, method,
           reference, status, notes, idempotency_key)
         VALUES ($1::uuid,$2::uuid,'service_payment',$3,'KES','Pesapal',
                 $4,'recorded',$5,$6)
         ON CONFLICT (errand_id,idempotency_key) DO NOTHING\`,
        [
          attempt.errand_id,
          attempt.customer_id,
          Number(current.amount),
          confirmation,
          canRelease
            ? "Confirmed by Pesapal after authoritative server-side transaction verification."
            : "Confirmed by Pesapal but the errand was not eligible for automatic Runner release; operations review required.",
          \`pesapal-\${notification.orderTrackingId}\`,
        ],
      );

      if (canRelease) {
        await client.query(
          \`UPDATE public.errands
           SET payment_status='paid', payment_method='Pesapal',
               payment_reference=$2, app_payment_reference=$3,
               app_payment_checkout_status='succeeded',
               paid_at=COALESCE(paid_at,now()),
               version=version+1, updated_at=now()
           WHERE id=$1::uuid AND service_payment_method='in_app'\`,
          [attempt.errand_id, confirmation, notification.orderTrackingId],
        );
        await client.query(
          \`INSERT INTO public.customer_runner_dispatch_outbox
            (errand_id,event_type,payload)
           VALUES ($1::uuid,'dispatch_requested',$2::jsonb)
           ON CONFLICT (errand_id) DO NOTHING\`,
          [attempt.errand_id, JSON.stringify({
            customerErrandRef: attempt.errand_id,
            publicCode: paidErrand!.public_code,
            eventType: "dispatch_requested",
            paymentConfirmed: true,
            paymentProvider: "pesapal",
          })],
        );
        shouldWakeDispatch = true;
        await client.query(
          \`INSERT INTO public.errand_events
            (errand_id,actor_id,event_type,from_status,to_status,note,metadata)
           VALUES ($1::uuid,$2::uuid,'service_payment_succeeded',$3,$3,
             'Pesapal confirmed the upfront SaMi service fee. The errand has been released to Runner dispatch.',$4::jsonb)\`,
          [attempt.errand_id, attempt.customer_id, paidErrand!.status, JSON.stringify({
            provider: "pesapal", paymentAttemptId: attempt.id,
            orderTrackingId: notification.orderTrackingId,
            merchantReference: notification.orderMerchantReference,
            confirmationCode: confirmation, amount: Number(current.amount),
          })],
        );
        await client.query(
          \`INSERT INTO public.notifications(user_id,kind,title,body,href,entity_type,entity_id)
           VALUES ($1::uuid,'payment','Online payment confirmed',$2,'/','errand',$3::uuid)\`,
          [attempt.customer_id, paidErrand!.public_code + " · Pesapal confirmed your service-fee payment.", attempt.errand_id],
        );
      } else {
        await client.query(
          \`UPDATE public.errands
           SET app_payment_checkout_status='verification_pending',
               version=version+1, updated_at=now()
           WHERE id=$1::uuid AND payment_status<>'paid'\`,
          [attempt.errand_id],
        );
        await client.query(
          \`INSERT INTO public.errand_events
            (errand_id,actor_id,event_type,from_status,to_status,note,metadata)
           SELECT $1::uuid,$2::uuid,'pesapal_payment_review_required',e.status,e.status,
             'Pesapal confirmed a payment, but the errand was not eligible for automatic Runner release. Operations must reconcile the payment.',$3::jsonb
           FROM public.errands e WHERE e.id=$1::uuid\`,
          [attempt.errand_id, attempt.customer_id, JSON.stringify({
            provider: "pesapal", paymentAttemptId: attempt.id,
            orderTrackingId: notification.orderTrackingId,
            confirmationCode: confirmation,
            reason: !paidErrand ? "errand_missing" : !amountMatches ? "amount_mismatch" : "errand_not_dispatchable",
          })],
        );
        await client.query(
          \`INSERT INTO public.notifications(user_id,kind,title,body,href,entity_type,entity_id)
           SELECT u.id,'payment_review','Pesapal payment needs review',$2,'/admin/payments','errand',$3::uuid
           FROM public.users u WHERE u.role='admin' AND u.is_active=true\`,
          [attempt.customer_id, (paidErrand?.public_code || "SaMi errand") + " · Pesapal confirmed funds but automatic dispatch was blocked. Review the payment before taking another payment.", attempt.errand_id],
        );
      }
    } else if (effectiveOutcome === "verified_failed" && attemptStatus === "failed") {
      await client.query(
        \`UPDATE public.errands
         SET payment_status='unpaid', app_payment_checkout_status='failed',
             version=version+1, updated_at=now()
         WHERE id=$1::uuid AND payment_status<>'paid'\`,
        [attempt.errand_id],
      );
      await client.query(
        \`INSERT INTO public.errand_events
          (errand_id,actor_id,event_type,from_status,to_status,note,metadata)
         SELECT $1::uuid,$2::uuid,'service_payment_failed',e.status,e.status,$3,$4::jsonb
         FROM public.errands e WHERE e.id=$1::uuid\`,
        [attempt.errand_id, attempt.customer_id, "Pesapal confirmed that the hosted payment failed.", JSON.stringify({ provider: "pesapal", paymentAttemptId: attempt.id, orderTrackingId: notification.orderTrackingId, statusCode: providerStatus.statusCode })],
      );
    } else if (effectiveOutcome === "needs_review" || effectiveOutcome === "verified_reversed") {
      await client.query(
        \`UPDATE public.errands
         SET app_payment_checkout_status='verification_pending',
             version=version+1, updated_at=now()
         WHERE id=$1::uuid AND payment_status<>'paid'\`,
        [attempt.errand_id],
      );
      await client.query(
        \`INSERT INTO public.notifications(user_id,kind,title,body,href,entity_type,entity_id)
         SELECT admin.id,'payment_review','Pesapal payment needs operations review',$2,
                '/admin/payments','errand',$3::uuid
         FROM public.users admin
         WHERE admin.role='admin' AND admin.is_active=true
           AND NOT EXISTS (
             SELECT 1 FROM public.notifications n
             WHERE n.user_id=admin.id AND n.kind='payment_review'
               AND n.entity_type='errand' AND n.entity_id=$3::uuid
               AND n.body LIKE '%' || $4 || '%'
           )\`,
        [attempt.customer_id, \`Errand \${attempt.errand_id} · \${effectiveReason}\`, attempt.errand_id, notification.orderTrackingId],
      );
    }

    await client.query(
      \`UPDATE public.pesapal_ipn_inbox
       SET verification_status=$2, provider_status_code=$3,
           provider_status_payload=$4::jsonb, last_error=$5,
           attempt_count=attempt_count+1, verified_at=now(), updated_at=now()
       WHERE id=$1::uuid\`,
      [inboxId, effectiveOutcome, providerStatus.statusCode, JSON.stringify(providerPayload), effectiveOutcome === "needs_review" ? effectiveReason : null],
    );
    await client.query("COMMIT");

    if (shouldWakeDispatch) {
      const secret = process.env.CRON_SECRET?.trim();
      const baseUrl = process.env.APP_URL?.trim() || new URL(request.url).origin;
      if (secret) {
        void fetch(new URL("/api/internal/runner-dispatch", baseUrl), {
          method: "POST",
          headers: { Authorization: \`Bearer \${secret}\`, "Content-Type": "application/json" },
          body: JSON.stringify({ errandId: attempt.errand_id }),
          cache: "no-store",
          signal: AbortSignal.timeout(8000),
        }).catch((cause) => console.error("[SaMi Pesapal] Dispatch wake failed; outbox recovery remains active.", cause instanceof Error ? cause.message : "unknown"));
      }
    }
    return acknowledgement(notification, 200, \`Pesapal status verified: \${effectiveOutcome}.\`);`;

  source = replaceExactly(source, oldStatus, newStatus, "IPN settlement block");
  write("app/api/payments/pesapal/ipn/route.ts", source);

  const testPath = "tests/pesapal-ipn-verification.test.mjs";
  let tests = read(testPath);
  const obsoleteSettlementTest = /test\("IPN code does not trust the notification as a payment result or release Runner dispatch", \(\) => \{[\s\S]*?\n\}\);\n\n(?=test\("IPN status verification)/;
  const updatedSettlementTest = `test("Pesapal IPN verifies the provider status before settlement and dispatch release", () => {
  const route = read("../app/api/payments/pesapal/ipn/route.ts");
  const settlement = route.indexOf('if (effectiveOutcome === "verified_success" && attemptStatus === "succeeded")');
  const ledger = route.indexOf("INSERT INTO public.payment_records", settlement);
  const paid = route.indexOf("payment_status='paid'", settlement);
  const dispatch = route.indexOf("INSERT INTO public.customer_runner_dispatch_outbox", settlement);
  assert.ok(settlement > 0 && ledger > settlement && paid > ledger && dispatch > paid);
  assert.match(route, /getPesapalTransactionStatus\(credentials, notification\.orderTrackingId\)/);
  assert.match(route, /verifyPesapalTransaction\(/);
  assert.match(route, /provider_order_tracking_id, provider_status_code/);
  assert.match(route, /paymentProvider: "pesapal"/);
  assert.match(route, /alreadySettledByThisAttempt/);
});

`;
  tests = replaceRegexExactly(tests, obsoleteSettlementTest, updatedSettlementTest, "Replace pre-settlement IPN regression test");
  write(testPath, tests);
}

// The Customer status API routes a manual refresh to the provider-specific
// verifier. M-PESA reconciliation remains unchanged.
{
  const target = "app/api/customer/errands/[id]/payment-status/route.ts";
  let source = read(target);
  source = replaceExactly(
    source,
    "            latest.id AS latest_attempt_id,\n            latest.status AS latest_attempt_status,\n            latest.checkout_request_id,",
    "            latest.id AS latest_attempt_id,\n            latest.provider AS latest_attempt_provider,\n            latest.status AS latest_attempt_status,\n            latest.provider_order_tracking_id,\n            latest.provider_merchant_reference,\n            latest.checkout_request_id,",
    "Customer payment GET provider fields",
  );
  source = replaceExactly(
    source,
    "       SELECT p.id::text AS id, p.status, p.checkout_request_id,\n              p.provider_result_description, p.status_check_count,",
    "       SELECT p.id::text AS id, p.provider, p.status,\n              p.provider_order_tracking_id, p.provider_merchant_reference,\n              p.checkout_request_id, p.provider_result_description, p.status_check_count,",
    "Customer payment lateral provider fields",
  );
  source = replaceExactly(
    source,
    "      id: errand.latest_attempt_id,\n      status: errand.latest_attempt_status,",
    "      id: errand.latest_attempt_id,\n      provider: errand.latest_attempt_provider,\n      status: errand.latest_attempt_status,",
    "Customer payment response provider field",
  );
  const oldPost = `  const owned = await query(
    \`SELECT p.id::text AS id, p.status
     FROM public.errands e
     JOIN LATERAL (
       SELECT id, status, created_at
       FROM public.payment_attempts
       WHERE errand_id=e.id
       ORDER BY created_at DESC
       LIMIT 1
     ) p ON true
     WHERE e.id=$1::uuid AND e.customer_id=$2::uuid
     LIMIT 1\`,
    [id, user.id],
  );
  const attempt = owned.rows[0];
  if (!attempt) return NextResponse.json({ error: "There is no M-PESA payment attempt to reconcile." }, { status: 404 });
  if (!["initiating", "pending", "verification_pending"].includes(attempt.status)) {
    return NextResponse.json({ status: attempt.status, manualReviewRequired: false, message: "This payment attempt already has a final result." }, { status: 409 });
  }

  try {
    const result = await reconcileStkPaymentAttempt(attempt.id);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store, private" } });
  } catch (cause) {
    console.error("[SaMi M-PESA] Customer-triggered STK reconciliation failed.", cause instanceof Error ? cause.message : "unknown");
    return NextResponse.json({ error: "Safaricom could not be reached. Your payment remains protected from a duplicate charge; try checking again shortly." }, { status: 503 });
  }`;
  const newPost = `  const owned = await query(
    \`SELECT p.id::text AS id, p.provider, p.status,
            p.provider_order_tracking_id, p.provider_merchant_reference
     FROM public.errands e
     JOIN LATERAL (
       SELECT id, provider, status, created_at,
              provider_order_tracking_id, provider_merchant_reference
       FROM public.payment_attempts
       WHERE errand_id=e.id
       ORDER BY created_at DESC
       LIMIT 1
     ) p ON true
     WHERE e.id=$1::uuid AND e.customer_id=$2::uuid
     LIMIT 1\`,
    [id, user.id],
  );
  const attempt = owned.rows[0];
  if (!attempt) return NextResponse.json({ error: "There is no online payment attempt to reconcile." }, { status: 404 });
  if (!["initiating", "pending", "verification_pending"].includes(attempt.status)) {
    return NextResponse.json({ status: attempt.status, manualReviewRequired: false, message: "This payment attempt already has a final result." }, { status: 409 });
  }

  if (attempt.provider === "pesapal") {
    if (!attempt.provider_order_tracking_id || !attempt.provider_merchant_reference) {
      return NextResponse.json({ status: attempt.status, manualReviewRequired: true, message: "Pesapal has not returned a tracking reference to SaMi yet. Do not make another payment; refresh again shortly or contact support." }, { headers: { "Cache-Control": "no-store, private" } });
    }
    try {
      const ipnUrl = new URL("/api/payments/pesapal/ipn", new URL(request.url).origin);
      ipnUrl.searchParams.set("OrderTrackingId", attempt.provider_order_tracking_id);
      ipnUrl.searchParams.set("OrderMerchantReference", attempt.provider_merchant_reference);
      ipnUrl.searchParams.set("OrderNotificationType", "IPNCHANGE");
      const verified = await fetch(ipnUrl, { method: "GET", cache: "no-store", signal: AbortSignal.timeout(20000) });
      const body = await verified.json().catch(() => ({}));
      if (!verified.ok) return NextResponse.json({ error: "Pesapal status could not be verified. Your payment remains protected from a duplicate charge." }, { status: 503 });
      const latest = await query<{ status: string; provider_result_description: string | null }>(
        "SELECT status,provider_result_description FROM public.payment_attempts WHERE id=$1::uuid LIMIT 1",
        [attempt.id],
      );
      return NextResponse.json({ status: latest.rows[0]?.status || attempt.status, manualReviewRequired: latest.rows[0]?.status === "verification_pending", message: latest.rows[0]?.provider_result_description || body.message || "Pesapal payment status refreshed." }, { headers: { "Cache-Control": "no-store, private" } });
    } catch (cause) {
      console.error("[SaMi Pesapal] Customer-triggered status refresh failed.", cause instanceof Error ? cause.message : "unknown");
      return NextResponse.json({ error: "Pesapal could not be reached. Your payment remains protected from a duplicate charge." }, { status: 503 });
    }
  }

  try {
    const result = await reconcileStkPaymentAttempt(attempt.id);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store, private" } });
  } catch (cause) {
    console.error("[SaMi M-PESA] Customer-triggered STK reconciliation failed.", cause instanceof Error ? cause.message : "unknown");
    return NextResponse.json({ error: "Safaricom could not be reached. Your payment remains protected from a duplicate charge; try checking again shortly." }, { status: 503 });
  }`;
  source = replaceExactly(source, oldPost, newPost, "Customer provider-specific reconciliation");
  write(target, source);
}

// Dispatch exposes online payment only when this runtime's Pesapal environment
// is enabled. Cash and the existing Runner-side cash workflow stay untouched.
{
  const target = "app/api/dispatch/route.ts";
  let source = read(target);
  source = replaceExactly(
    source,
    'import { queueAllRemainingMpesRefunds } from "@/lib/payments/mpesa/refund-queue";\n',
    'import { queueAllRemainingMpesRefunds } from "@/lib/payments/mpesa/refund-queue";\nimport { loadEnabledPesapalConfig } from "@/lib/payments/providers/pesapal-runtime-config";\n',
    "Dispatch Pesapal config import",
  );
  const oldMethods = `  if (action === "paymentMethods") {
    const requiredSettings = [
      process.env.MPESA_SHORTCODE,
      process.env.MPESA_CONSUMER_KEY,
      process.env.MPESA_CONSUMER_SECRET,
      process.env.MPESA_PASSKEY,
      process.env.MPESA_CALLBACK_TOKEN,
    ];
    const transactionType = process.env.MPESA_TRANSACTION_TYPE || "CustomerPayBillOnline";
    const mpesaInApp = requiredSettings.every(value => typeof value === "string" && value.trim().length > 0)
      && ["CustomerPayBillOnline", "CustomerBuyGoodsOnline"].includes(transactionType);
    return NextResponse.json(
      { paymentMethods: { cash: true, mpesaInApp } },
      { headers: { "Cache-Control": "no-store" } },
    );
  }`;
  const newMethods = `  if (action === "paymentMethods") {
    const pesapalInApp = await loadEnabledPesapalConfig().then(Boolean).catch(() => false);
    return NextResponse.json(
      { paymentMethods: { cash: true, pesapalInApp } },
      { headers: { "Cache-Control": "no-store" } },
    );
  }`;
  source = replaceExactly(source, oldMethods, newMethods, "Dispatch payment methods");
  const oldGuard = '    if (servicePaymentMethod === "in_app" && ["MPESA_SHORTCODE","MPESA_CONSUMER_KEY","MPESA_CONSUMER_SECRET","MPESA_PASSKEY","MPESA_CALLBACK_TOKEN"].some(key => !process.env[key])) return error("M-Pesa payments are temporarily unavailable. Choose an available payment method.",503);';
  const newGuard = '    if (servicePaymentMethod === "in_app" && !(await loadEnabledPesapalConfig().then(Boolean).catch(() => false))) return error("Online payment is temporarily unavailable. Choose Cash or try again later.",503);';
  source = replaceExactly(source, oldGuard, newGuard, "Create-errand Pesapal availability guard");
  write(target, source);
}

// Stop older Customer app builds from opening new initial Daraja charges after
// this cutover. Route-change M-PESA checkout remains untouched in this phase.
{
  const target = "app/api/payments/mpesa/checkout/route.ts";
  let source = read(target);
  source = replaceExactly(
    source,
    '  const routeChangeId = text(body.routeChangeId, 80);\n',
    '  const routeChangeId = text(body.routeChangeId, 80);\n  if (!routeChangeId) return fail("New upfront online payments use Pesapal. Update SaMi to the latest app version and retry; existing M-PESA route-change payments remain supported.", 409);\n',
    "Daraja initial-payment cutover guard",
  );
  write(target, source);
}

// Customer app: the online option is provider-neutral and opens Pesapal's
// hosted checkout. No card selection is exposed inside SaMi.
{
  const target = "apps/mobile/src/components/PickupDeliveryIntakeScreen.tsx";
  let source = read(target);
  source = replaceExactly(
    source,
    "  Keyboard,\n  KeyboardAvoidingView,",
    "  Keyboard,\n  KeyboardAvoidingView,\n  Linking,",
    "Customer Linking import",
  );
  source = replaceExactly(source, "    mpesaInApp?: boolean;", "    pesapalInApp?: boolean;", "Customer payment-method response type");
  source = source.replaceAll("mpesaAvailable", "onlinePaymentAvailable");
  source = source.replace("  const [mpesaPhone, setMpesaPhone] = useState(\"\");\n\n", "");
  source = source.replace(`type CurrentUserResponse = {
  user?: {
    phone?: string | null;
  };
};

`, "");
  source = replaceRegexExactly(
    source,
    /    dispatchGet<CurrentUserResponse>\("me"\)[\s\S]*?\.catch\(\(\) => undefined\);\s*/,
    "",
    "Remove M-PESA account-phone autofill from hosted checkout",
  );
  source = source.replace("result.paymentMethods?.mpesaInApp === true", "result.paymentMethods?.pesapalInApp === true");
  source = source.replace("M-PESA in-app payment is currently unavailable. Select Cash to continue.", "Online payment is currently unavailable. Select Cash to continue.");
  source = source.replace("Enter a valid Kenyan M-PESA phone number.", "Online payment is processed in Pesapal's secure checkout.");
  source = source.replaceAll('{method === "cash" ? "Cash" : "M-PESA"}', '{method === "cash" ? "Cash" : "Online payment"}');
  source = source.replaceAll('{paymentMethod === "cash" ? "Cash" : "M-PESA"}', '{paymentMethod === "cash" ? "Cash" : "Online payment"}');
  source = source.replaceAll(': "phone-portrait-outline"', ': "card-outline"');
  source = source.replace("M-PESA needs your attention.", "Online payment needs your attention.");
  source = source.replace("M-PESA payment number", "Online payment");
  source = source.replace("through an M-PESA prompt. Payment is not", "through Pesapal's secure hosted checkout. Payment is not");
  source = source.replace("Your delivery request was saved, but the M-PESA prompt could not be started. Open your request to check payment status and retry.", "Your delivery request was saved, but Pesapal checkout could not be opened. Open your request to check payment status before retrying.");
  const oldCheckout = `          const checkout = await apiRequest<{
            message?: string;
            CustomerMessage?: string;
          }>(
            "/api/payments/mpesa/checkout",
            {
              method: "POST",
              body: {
                errandId,
                phone: normalizedMpesaPhone,
              },
            },
          );

          feedback =
            checkout.CustomerMessage ||
            checkout.message ||
            "The M-PESA payment prompt was requested. Follow the prompt on your phone. Payment is not confirmed until SaMi receives confirmation.";`;
  const newCheckout = `          const checkout = await apiRequest<{
            ok?: boolean;
            message?: string;
            redirectUrl?: string;
          }>("/api/payments/pesapal/checkout", {
            method: "POST",
            body: { errandId },
          });
          if (!checkout.redirectUrl) throw new Error(checkout.message || "Pesapal did not return its hosted checkout URL.");
          await Linking.openURL(checkout.redirectUrl);
          feedback = checkout.message || "Pesapal checkout was opened. Payment is not confirmed until SaMi verifies it.";`;
  source = replaceExactly(source, oldCheckout, newCheckout, "Customer Pesapal hosted checkout call");
  const oldPhoneBlock = /\s*\{\/\* M-PESA PHONE \*\/\}\s*\{paymentMethod === "in_app" \? \([\s\S]*?\n\s*\) : null\}/;
  source = replaceRegexExactly(source, oldPhoneBlock, `
            {/* HOSTED ONLINE CHECKOUT */}
            {paymentMethod === "in_app" ? (
              <View style={common.card}>
                <Text style={{ color: colors.text, fontSize: 16, fontWeight: "900" }}>Online payment</Text>
                <Text style={common.subtitle}>
                  SaMi will open Pesapal's secure checkout. Choose an available payment method there. Your errand is sent to Runner dispatch only after SaMi verifies the payment.
                </Text>
              </View>
            ) : null}`, "Customer online-payment information panel");
  const phoneNormalizerStart = source.indexOf("function normalizeKenyanPhone(value: string): string | null {");
  if (phoneNormalizerStart >= 0) {
    const phoneNormalizerEnd = source.indexOf("\n}\n", phoneNormalizerStart);
    if (phoneNormalizerEnd < 0) throw new Error("Could not locate the end of the obsolete Kenyan checkout phone normalizer.");
    source = source.slice(0, phoneNormalizerStart) + source.slice(phoneNormalizerEnd + 3);
  }
  // The previous inline M-PESA phone validation is no longer part of Pesapal checkout.
  source = replaceExactly(
    source,
    `    let normalizedMpesaPhone: string | null = null;\n\n    if (paymentMethod === "in_app") {\n      if (!onlinePaymentAvailable) {\n        showReviewWarning(\n          "Online payment is currently unavailable. Select Cash to continue.",\n        );\n        return;\n      }\n\n      normalizedMpesaPhone =\n        normalizeKenyanPhone(mpesaPhone);\n\n      if (!normalizedMpesaPhone) {\n        showReviewError(\n          "Online payment is processed in Pesapal's secure checkout.",\n        );\n        return;\n      }\n    }`,
    `    if (paymentMethod === "in_app" && !onlinePaymentAvailable) {\n      showReviewWarning("Online payment is currently unavailable. Select Cash to continue.");\n      return;\n    }`,
    "Remove Daraja phone validation from online checkout",
  );
  source = source.replace("M-PESA", "online payment");
  write(target, source);
}

// Customer tracking/detail/completion copy now reflects a provider-neutral
// online method. The status refresh button remains active and calls the
// provider-specific status handler above.
{
  const target = "apps/mobile/src/components/CustomerLiveTrackingScreen.tsx";
  let source = read(target);
  source = source.replace('    ? "M-PESA"\n    : "Cash";', '    ? "Online payment"\n    : "Cash";');
  source = source.replace('    ? "phone-portrait-outline"\n    : "cash-outline";', '    ? "card-outline"\n    : "cash-outline";');
  source = source.replace("M-PESA payment needs verification", "Online payment needs attention");
  source = source.replace("Safaricom has not returned a final result yet. SaMi can check the original payment request again. This does not start a new M-PESA charge.", "The payment provider has not returned a final result yet. SaMi can check the original payment request again. This does not start a new charge.");
  source = source.replace("Check M-PESA payment", "Check payment status");
  source = source.replace("Safaricom could not be reached. Your payment remains protected from a duplicate charge.", "The payment provider could not be reached. Your payment remains protected from a duplicate charge.");
  write(target, source);
}
{
  const target = "apps/mobile/app/(app)/errand/[id].tsx";
  let source = read(target);
  source = source.replace('? "M-Pesa"\n      : errand?.service_payment_method', '? "Online payment"\n      : errand?.service_payment_method');
  write(target, source);
}
{
  const target = "apps/mobile/app/(app)/errand/[id]/completion-payment.tsx";
  let source = read(target);
  source = source.replaceAll("M-PESA payment", "online payment");
  source = source.replaceAll("M-PESA confirmed your payment.", "Pesapal confirmed your payment.");
  source = source.replaceAll("Upfront online payment was not confirmed", "Upfront online payment was not confirmed");
  source = source.replace("Safaricom confirms payment", "SaMi verifies payment");
  source = source.replaceAll("M-PESA", "online payment");
  write(target, source);
}

// Every source anchor has now been validated and all generated content has
// been staged in memory. Only now write the complete, prevalidated file set.
for (const [path, content] of stagedWrites) {
  const target = resolve(repoRoot, path);
  mkdirSync(dirname(target), { recursive: true });
  const newline = sourceNewlines.get(path) || "\n";
  const output = newline === "\n" ? content : content.replace(/\n/g, newline);
  writeFileSync(target, output, "utf8");
}
console.log(`SaMi Pesapal Phase 4 installed (${stagedWrites.size} files). No Git commands were run. Run validation before any migration.`);
