import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";

import { databasePool } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const text = (value: unknown, max = 300) => typeof value === "string" ? value.trim().slice(0, max) : "";
function sameSecret(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length > 0 && left.length === right.length && timingSafeEqual(left, right);
}

export async function POST(request: Request) {
  const expected = process.env.MPESA_REVERSAL_CALLBACK_TOKEN?.trim() || "";
  const supplied = new URL(request.url).searchParams.get("token") || "";
  if (expected.length < 32 || !sameSecret(expected, supplied)) return NextResponse.json({ error: "Not authorized." }, { status: 403 });
  const payload = await request.json().catch(() => null) as Record<string, any> | null;
  if (!payload) return NextResponse.json({ error: "Invalid callback body." }, { status: 400 });

  const result = payload.Result ?? payload.result ?? null;
  const originator = text(result?.OriginatorConversationID ?? payload.OriginatorConversationID);
  const conversation = text(result?.ConversationID ?? payload.ConversationID);
  if (!originator && !conversation) {
    if (new URL(request.url).searchParams.get("timeout") === "1") {
      await databasePool().query(
        `UPDATE public.mpesa_reversal_outbox
         SET status=CASE WHEN status='succeeded' THEN status ELSE 'unknown' END,
             result_payload=$1::jsonb,
             last_error='Safaricom reversal queue timed out without a conversation identifier; reconcile manually.',
             updated_at=now()
         WHERE status='initiating' AND updated_at < now() - interval '5 minutes'`,
        [JSON.stringify(payload)],
      );
    }
    return NextResponse.json({ ResultCode: 0, ResultDesc: "Reversal callback without a conversation identifier received." });
  }

  const client = await databasePool().connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      `SELECT id::text AS id, errand_id::text AS errand_id, customer_id::text AS customer_id,
              original_receipt, amount, status
       FROM public.mpesa_reversal_outbox
       WHERE ($1::text IS NOT NULL AND originator_conversation_id=$1)
          OR ($2::text IS NOT NULL AND conversation_id=$2)
       LIMIT 1
       FOR UPDATE`,
      [originator || null, conversation || null],
    );
    const reversal = found.rows[0];
    if (!reversal) {
      await client.query("COMMIT");
      return NextResponse.json({ ResultCode: 0, ResultDesc: "Unknown reversal callback ignored." });
    }

    if (new URL(request.url).searchParams.get("timeout") === "1") {
      await client.query(
        "UPDATE public.mpesa_reversal_outbox SET status=CASE WHEN status='succeeded' THEN status ELSE 'unknown' END, result_payload=$2::jsonb, last_error='Safaricom reversal queue timed out; reconcile before retrying.', updated_at=now() WHERE id=$1::uuid",
        [reversal.id, JSON.stringify(payload)],
      );
      await client.query("COMMIT");
      return NextResponse.json({ ResultCode: 0, ResultDesc: "Timeout recorded for reconciliation." });
    }

    const resultCode = Number(result?.ResultCode);
    if (resultCode === 0) {
      await client.query(
        `UPDATE public.mpesa_reversal_outbox
         SET status='succeeded', result_payload=$2::jsonb, completed_at=COALESCE(completed_at,now()),
             last_error=NULL, updated_at=now()
         WHERE id=$1::uuid`,
        [reversal.id, JSON.stringify(payload)],
      );
      await client.query(
        `INSERT INTO public.payment_records
          (errand_id, recorded_by, runner_ref, record_type, amount, currency, method,
           reference, status, notes, idempotency_key)
         VALUES ($1::uuid, $2::uuid, 'safaricom-reversal', 'refund', $3, 'KES', 'M-Pesa',
                 $4, 'recorded', $5, $6)
         ON CONFLICT (errand_id, idempotency_key) DO NOTHING`,
        [reversal.errand_id, reversal.customer_id, Number(reversal.amount), reversal.original_receipt,
          `Safaricom confirmed reversal of original M-PESA receipt ${reversal.original_receipt}.`,
          `mpesa-reversal-${reversal.id}`],
      );
    } else {
      await client.query(
        "UPDATE public.mpesa_reversal_outbox SET status='failed', result_payload=$2::jsonb, last_error=$3, updated_at=now() WHERE id=$1::uuid AND status<>'succeeded'",
        [reversal.id, JSON.stringify(payload), text(result?.ResultDesc || "Safaricom reversal failed.")],
      );
    }
    await client.query("COMMIT");
    return NextResponse.json({ ResultCode: 0, ResultDesc: "Reversal result recorded." });
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("[SaMi M-PESA reversal callback] Could not persist callback.", cause instanceof Error ? cause.message : "unknown");
    return NextResponse.json({ error: "Reversal callback could not be stored; retry delivery." }, { status: 500 });
  } finally {
    client.release();
  }
}
