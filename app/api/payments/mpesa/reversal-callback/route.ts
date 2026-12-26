import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";

import { databasePool } from "@/lib/db";
import {
  applyReversalCallbackResult,
  persistUnmatchedReversalCallback,
} from "@/lib/payments/mpesa/reversal-callback-inbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function sameSecret(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length > 0 && left.length === right.length && timingSafeEqual(left, right);
}

function text(value: unknown, max = 300) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export async function POST(request: Request) {
  const expected = process.env.MPESA_REVERSAL_CALLBACK_TOKEN?.trim() || "";
  const supplied = new URL(request.url).searchParams.get("token") || "";
  if (expected.length < 32 || !sameSecret(expected, supplied)) {
    return NextResponse.json({ error: "Not authorized." }, { status: 403 });
  }

  const payload = await request.json().catch(() => null) as Record<string, any> | null;
  if (!payload) return NextResponse.json({ error: "Invalid callback body." }, { status: 400 });

  const result = payload.Result ?? payload.result ?? null;
  const originator = text(result?.OriginatorConversationID ?? payload.OriginatorConversationID);
  const conversation = text(result?.ConversationID ?? payload.ConversationID);
  const isTimeout = new URL(request.url).searchParams.get("timeout") === "1";

  const client = await databasePool().connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      `SELECT id::text AS id, errand_id::text AS errand_id,
              original_receipt, amount, status
       FROM public.mpesa_reversal_outbox
       WHERE (
         $1::text IS NOT NULL
         AND originator_conversation_id=$1
         AND ($2::text IS NULL OR conversation_id=$2)
       ) OR (
         $1::text IS NULL
         AND $2::text IS NOT NULL
         AND conversation_id=$2
       )
       LIMIT 1
       FOR UPDATE`,
      [originator || null, conversation || null],
    );
    const reversal = found.rows[0];

    if (!reversal) {
      await persistUnmatchedReversalCallback(client, payload, {
        isTimeout,
        originator,
        conversation,
      });
      await client.query("COMMIT");
      return NextResponse.json({
        ResultCode: 0,
        ResultDesc: "Callback stored durably for matching and reconciliation.",
      });
    }

    const status = await applyReversalCallbackResult(client, reversal, payload, isTimeout);
    await client.query("COMMIT");
    return NextResponse.json({
      ResultCode: 0,
      ResultDesc: status === "succeeded"
        ? "Reversal result recorded."
        : status === "failed"
          ? "Reversal failure recorded."
          : "Reversal timeout recorded for reconciliation.",
    });
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("[SaMi M-PESA reversal callback] Could not persist callback.", cause instanceof Error ? cause.message : "unknown");
    return NextResponse.json({ error: "Reversal callback could not be stored; retry delivery." }, { status: 500 });
  } finally {
    client.release();
  }
}
