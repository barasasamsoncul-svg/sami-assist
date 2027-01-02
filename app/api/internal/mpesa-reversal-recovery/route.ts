import { NextResponse } from "next/server";

import { databasePool } from "@/lib/db";
import { processPendingReversalCallbacks } from "@/lib/payments/mpesa/reversal-callback-inbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  return Boolean(secret && request.headers.get("authorization") === `Bearer ${secret}`);
}
const clean = (value: unknown, max = 200) => typeof value === "string" ? value.trim().slice(0, max) : "";

async function accessToken(base: string) {
  const key = process.env.MPESA_CONSUMER_KEY?.trim();
  const secret = process.env.MPESA_CONSUMER_SECRET?.trim();
  if (!key || !secret) throw new Error("MPESA_CONSUMER_CREDENTIALS_MISSING");
  const response = await fetch(`${base}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: "Basic " + Buffer.from(`${key}:${secret}`).toString("base64") },
    cache: "no-store",
    signal: AbortSignal.timeout(12000),
  });
  const payload = await response.json().catch(() => ({})) as { access_token?: string };
  if (!response.ok || !payload.access_token) throw new Error("MPESA_OAUTH_FAILED");
  return payload.access_token;
}

export async function POST(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
    // Never submit a Pesapal payment reference to Safaricom's reversal API.
  // Quarantine any incorrectly queued non-M-PESA reversal before processing.
  await databasePool().query(
    `UPDATE public.mpesa_reversal_outbox AS r
     SET status = 'failed',
         last_error = 'Blocked: this reversal queue accepts M-PESA payment attempts only.',
         updated_at = now()
     FROM public.payment_attempts AS p
     WHERE p.id = r.payment_attempt_id
       AND p.provider IS DISTINCT FROM 'mpesa'
       AND r.status = 'queued'`,
  );

  const callbackResults = await processPendingReversalCallbacks(10);
  await databasePool().query(
    `UPDATE public.mpesa_reversal_outbox
     SET status='unknown', last_error='Reversal worker stopped after marking this item initiating; reconcile Safaricom before any retry.',
         updated_at=now()
     WHERE status='initiating' AND updated_at < now() - interval '5 minutes'`,
  );

  const required = [
    "MPESA_SHORTCODE", "MPESA_CONSUMER_KEY", "MPESA_CONSUMER_SECRET",
    "MPESA_REVERSAL_INITIATOR", "MPESA_REVERSAL_SECURITY_CREDENTIAL",
    "MPESA_REVERSAL_CALLBACK_TOKEN",
  ];
  if (required.some((key) => !process.env[key]?.trim())) {
    return NextResponse.json({ error: "M-PESA reversal environment is incomplete.", missing: required.filter((key) => !process.env[key]?.trim()) }, { status: 503 });
  }
  const environment = (process.env.MPESA_ENVIRONMENT || process.env.MPESA_ENV || "sandbox").trim().toLowerCase();
  const base = environment === "production" ? "https://api.safaricom.co.ke" : "https://sandbox.safaricom.co.ke";
  let token: string;
  try {
    token = await accessToken(base);
  } catch (cause) {
    return NextResponse.json({ error: cause instanceof Error ? cause.message : "M-PESA authorization failed." }, { status: 503 });
  }

  const results: Array<{ id: string; status: string; error?: string }> = [];
  for (let index = 0; index < 3; index += 1) {
    const client = await databasePool().connect();
    let item: { id: string; receipt: string; amount: string; errand_id: string; public_code: string; attempt_count: number } | null = null;
    try {
      await client.query("BEGIN");
      const picked = await client.query(
        `SELECT r.id::text AS id, r.original_receipt AS receipt, r.amount::text AS amount,
                r.errand_id::text AS errand_id, e.public_code, r.attempt_count
         FROM public.mpesa_reversal_outbox r
         JOIN public.errands e ON e.id = r.errand_id
         JOIN public.payment_attempts p
           ON p.id = r.payment_attempt_id
          AND p.provider = 'mpesa'
         WHERE r.status='queued' AND r.available_at <= now()
         ORDER BY r.created_at
         LIMIT 1
         FOR UPDATE OF r SKIP LOCKED`,
      );
      item = picked.rows[0] ?? null;
      if (!item) {
        await client.query("COMMIT");
        break;
      }
      await client.query(
        "UPDATE public.mpesa_reversal_outbox SET status='initiating', attempt_count=attempt_count+1, updated_at=now(), last_error=NULL WHERE id=$1::uuid",
        [item.id],
      );
      await client.query("COMMIT");
    } catch (cause) {
      await client.query("ROLLBACK").catch(() => undefined);
      results.push({ id: item?.id ?? "claim", status: "error", error: cause instanceof Error ? cause.message : "Could not claim reversal." });
      break;
    } finally {
      client.release();
    }
    if (!item) break;

    const callbackToken = process.env.MPESA_REVERSAL_CALLBACK_TOKEN!.trim();
    const appBase = process.env.APP_URL?.trim() || new URL(request.url).origin;
    const resultUrl = new URL("/api/payments/mpesa/reversal-callback", appBase);
    resultUrl.searchParams.set("token", callbackToken);
    const timeoutUrl = new URL("/api/payments/mpesa/reversal-callback", appBase);
    timeoutUrl.searchParams.set("token", callbackToken);
    timeoutUrl.searchParams.set("timeout", "1");
    const amount = Number(item.amount);
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      await databasePool().query(
        "UPDATE public.mpesa_reversal_outbox SET status='failed', last_error='Original M-PESA amount is not a positive whole KES amount.', updated_at=now() WHERE id=$1::uuid",
        [item.id],
      );
      results.push({ id: item.id, status: "failed", error: "Invalid reversal amount." });
      continue;
    }

    const payload = {
      Initiator: process.env.MPESA_REVERSAL_INITIATOR!.trim(),
      SecurityCredential: process.env.MPESA_REVERSAL_SECURITY_CREDENTIAL!.trim(),
      CommandID: "TransactionReversal",
      TransactionID: item.receipt,
      Amount: amount,
      ReceiverParty: process.env.MPESA_SHORTCODE!.trim(),
      RecieverIdentifierType: process.env.MPESA_REVERSAL_RECEIVER_IDENTIFIER_TYPE?.trim() || "4",
      ResultURL: resultUrl.toString(),
      QueueTimeOutURL: timeoutUrl.toString(),
      Remarks: `SaMi customer cancellation ${item.public_code}`.slice(0, 100),
      Occasion: item.public_code.slice(0, 100),
    };

    try {
      const response = await fetch(`${base}/mpesa/reversal/v1/request`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        cache: "no-store",
        signal: AbortSignal.timeout(15000),
      });
      const body = await response.json().catch(() => ({})) as Record<string, unknown>;
      const accepted = response.ok && String(body.ResponseCode ?? "") === "0" && clean(body.OriginatorConversationID);
      await databasePool().query(
        `UPDATE public.mpesa_reversal_outbox
         SET status=CASE WHEN status='succeeded' THEN status ELSE $2 END,
             originator_conversation_id=COALESCE(originator_conversation_id,$3),
             conversation_id=COALESCE(conversation_id,$4),
             request_payload=$5::jsonb, response_payload=$6::jsonb,
             submitted_at=CASE WHEN $2='submitted' THEN COALESCE(submitted_at,now()) ELSE submitted_at END,
             last_error=$7, updated_at=now()
         WHERE id=$1::uuid`,
        [item.id, accepted ? "submitted" : response.ok ? "unknown" : "failed",
          clean(body.OriginatorConversationID), clean(body.ConversationID),
          JSON.stringify(payload), JSON.stringify(body),
          accepted ? null : clean(body.errorMessage || body.ResponseDescription || body.error || "Safaricom did not confirm reversal submission.")],
      );
      results.push({ id: item.id, status: accepted ? "submitted" : response.ok ? "unknown" : "failed" });
    } catch (cause) {
      // A transport timeout is ambiguous: Safaricom may have received the request.
      // Never blindly repeat an ambiguous reversal; reconcile it with Daraja first.
      const message = cause instanceof Error ? cause.message : "Unknown network result.";
      await databasePool().query(
        "UPDATE public.mpesa_reversal_outbox SET status='unknown', last_error=$2, updated_at=now() WHERE id=$1::uuid AND status<>'succeeded'",
        [item.id, message.slice(0, 1000)],
      );
      results.push({ id: item.id, status: "unknown", error: message });
    }
  }
  const finalCallbackResults = await processPendingReversalCallbacks(10);
  return NextResponse.json({
    ok: results.every((item) => item.status === "submitted") && [...callbackResults, ...finalCallbackResults].every((item) => item.status === "succeeded" || item.status === "failed"),
    results,
    callbackResults: [...callbackResults, ...finalCallbackResults],
  }, { status: results.some((item) => item.status === "unknown" || item.status === "failed" || item.status === "error") ? 503 : 200, headers: { "Cache-Control": "no-store" } });
}
