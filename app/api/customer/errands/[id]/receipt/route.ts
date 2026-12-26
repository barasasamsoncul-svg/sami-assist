import { NextResponse } from "next/server";
import { after } from "next/server";
import { randomUUID } from "node:crypto";

import { getCurrentUser } from "@/lib/auth";
import { databasePool } from "@/lib/db";
import { buildErrandReceipt } from "@/lib/receipts/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> | { id: string } };
const validId = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

function wakeReceiptWorker(request: Request) {
  after(async () => {
    const secret = process.env.CRON_SECRET?.trim();
    if (!secret) return;
    const base = process.env.APP_URL?.trim() || new URL(request.url).origin;
    await fetch(new URL("/api/internal/receipt-email-recovery", base), {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}` },
      cache: "no-store",
    }).catch((cause) => console.error("[SaMi receipt] Email worker wake failed.", cause instanceof Error ? cause.message : "unknown"));
  });
}

export async function GET(request: Request, context: RouteContext) {
  const user = await getCurrentUser(request).catch(() => null);
  if (!user || user.role !== "customer") return NextResponse.json({ error: "Customer authentication is required." }, { status: 401 });
  const { id } = await context.params;
  if (!validId(id)) return NextResponse.json({ error: "Invalid errand identifier." }, { status: 400 });

  const owned = await databasePool().query(
    "SELECT id FROM public.errands WHERE id=$1::uuid AND customer_id=$2::uuid AND status='completed' LIMIT 1",
    [id, user.id],
  );
  if (!owned.rowCount) return NextResponse.json({ error: "A receipt is available after your errand is completed." }, { status: 404 });

  try {
    const receipt = await buildErrandReceipt(id);
    return new NextResponse(new Uint8Array(receipt.pdf), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${receipt.filename}"`,
        "Cache-Control": "private, no-store",
        "Content-Length": String(receipt.pdf.byteLength),
      },
    });
  } catch (cause) {
    console.error("[SaMi receipt] PDF generation failed.", cause instanceof Error ? cause.message : "unknown");
    return NextResponse.json({ error: "The receipt PDF could not be generated." }, { status: 503 });
  }
}

export async function POST(request: Request, context: RouteContext) {
  const user = await getCurrentUser(request).catch(() => null);
  if (!user || user.role !== "customer") return NextResponse.json({ error: "Customer authentication is required." }, { status: 401 });
  const { id } = await context.params;
  if (!validId(id)) return NextResponse.json({ error: "Invalid errand identifier." }, { status: 400 });

  const client = await databasePool().connect();
  try {
    await client.query("BEGIN");
    const owned = await client.query(
      "SELECT id FROM public.errands WHERE id=$1::uuid AND customer_id=$2::uuid AND status='completed' FOR UPDATE",
      [id, user.id],
    );
    if (!owned.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "A receipt can be resent after your errand is completed." }, { status: 404 });
    }
    const recent = await client.query(
      "SELECT id FROM public.receipt_email_outbox WHERE errand_id=$1::uuid AND kind='manual_resend' AND created_at > now() - interval '60 seconds' LIMIT 1",
      [id],
    );
    if (recent.rowCount) {
      await client.query("ROLLBACK");
      return NextResponse.json({ ok: true, queued: true, message: "Your receipt email was requested recently. Check your inbox shortly." });
    }
    await client.query(
      "INSERT INTO public.receipt_email_outbox(errand_id,customer_id,kind,idempotency_key) VALUES($1::uuid,$2::uuid,'manual_resend',$3) ON CONFLICT(errand_id,idempotency_key) DO NOTHING",
      [id, user.id, randomUUID()],
    );
    await client.query("COMMIT");
    wakeReceiptWorker(request);
    return NextResponse.json({ ok: true, queued: true, message: "Your complete PDF receipt is being emailed to your registered SaMi email address." }, { headers: { "Cache-Control": "no-store" } });
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("[SaMi receipt] Resend could not be queued.", cause instanceof Error ? cause.message : "unknown");
    return NextResponse.json({ error: "The receipt email could not be queued. Please try again." }, { status: 503 });
  } finally {
    client.release();
  }
}
