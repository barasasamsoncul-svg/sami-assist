import { NextResponse } from "next/server";

import { databasePool } from "@/lib/db";
import { buildErrandReceipt } from "@/lib/receipts/service";
import { sendReceiptEmail } from "@/lib/email/send-receipt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  return Boolean(secret && request.headers.get("authorization") === `Bearer ${secret}`);
}

type QueueRow = { id: string; errand_id: string; attempt_count: number };

export async function POST(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const processed: string[] = [];
  const errors: string[] = [];

  for (let count = 0; count < 5; count += 1) {
    const client = await databasePool().connect();
    let row: QueueRow | null = null;
    try {
      await client.query("BEGIN");
      const picked = await client.query<QueueRow>(
        `SELECT id::text AS id, errand_id::text AS errand_id, attempt_count
         FROM public.receipt_email_outbox
         WHERE available_at <= now()
           AND (status='queued' OR (status='processing' AND locked_at < now() - interval '10 minutes'))
         ORDER BY created_at
         LIMIT 1
         FOR UPDATE SKIP LOCKED`,
      );
      row = picked.rows[0] ?? null;
      if (!row) {
        await client.query("COMMIT");
        break;
      }
      await client.query(
        "UPDATE public.receipt_email_outbox SET status='processing', locked_at=now(), attempt_count=attempt_count+1, updated_at=now() WHERE id=$1::uuid",
        [row.id],
      );
      await client.query("COMMIT");
    } catch (cause) {
      await client.query("ROLLBACK").catch(() => undefined);
      errors.push(cause instanceof Error ? cause.message : "Could not claim receipt email.");
      break;
    } finally {
      client.release();
    }

    if (!row) break;
    try {
      const receipt = await buildErrandReceipt(row.errand_id);
      await sendReceiptEmail({ to: receipt.customerEmail, publicCode: receipt.publicCode, filename: receipt.filename, pdf: receipt.pdf });
      await databasePool().query(
        "UPDATE public.receipt_email_outbox SET status='sent', sent_at=now(), locked_at=NULL, last_error=NULL, updated_at=now() WHERE id=$1::uuid AND status='processing'",
        [row.id],
      );
      processed.push(row.id);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Unknown receipt email error.";
      const attempt = row.attempt_count + 1;
      const failed = attempt >= 8 || message === "COMPLETED_ERRAND_RECEIPT_REQUIRED" || message === "CUSTOMER_EMAIL_UNAVAILABLE";
      const backoff = Math.min(3600, 30 * 2 ** Math.min(attempt, 6));
      await databasePool().query(
        `UPDATE public.receipt_email_outbox
         SET status=$2, locked_at=NULL, available_at=now() + ($3::integer * interval '1 second'),
             last_error=$4, updated_at=now()
         WHERE id=$1::uuid AND status='processing'`,
        [row.id, failed ? "failed" : "queued", backoff, message.slice(0, 1000)],
      );
      errors.push(`${row.id}: ${message}`);
    }
  }

  return NextResponse.json({ ok: errors.length === 0, processed, errors }, { status: errors.length ? 503 : 200, headers: { "Cache-Control": "no-store" } });
}
