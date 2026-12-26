import { NextResponse } from "next/server";

import { databasePool } from "@/lib/db";
import { sendExpoPushToAccount } from "@/lib/notifications/expo-push";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });

  const delivered: string[] = [];
  const errors: string[] = [];
  for (let count = 0; count < 10; count += 1) {
    const client = await databasePool().connect();
    let row: { id: string; notification_id: string; account_id: string; kind: string; payload: Record<string, unknown>; attempt_count: number } | null = null;
    try {
      await client.query("BEGIN");
      const picked = await client.query(
        `SELECT id::text AS id, notification_id::text AS notification_id,
                account_id::text AS account_id, notification_type AS kind,
                payload, attempt_count
         FROM public.customer_notification_delivery_outbox
         WHERE available_at <= now()
           AND (status='queued' OR (status='processing' AND locked_at < now() - interval '5 minutes'))
         ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED`,
      );
      row = picked.rows[0] ?? null;
      if (!row) {
        await client.query("COMMIT");
        break;
      }
      await client.query("UPDATE public.customer_notification_delivery_outbox SET status='processing',locked_at=now(),attempt_count=attempt_count+1,updated_at=now() WHERE id=$1::uuid", [row.id]);
      await client.query("COMMIT");
    } catch (cause) {
      await client.query("ROLLBACK").catch(() => undefined);
      errors.push(cause instanceof Error ? cause.message : "Queue claim failed.");
      break;
    } finally {
      client.release();
    }
    if (!row) break;

    const notification = await databasePool().query(
      "SELECT title,body FROM public.notifications WHERE id=$1::uuid AND user_id=$2::uuid LIMIT 1",
      [row.notification_id, row.account_id],
    );
    try {
      if (!notification.rows[0]) throw new Error("NOTIFICATION_NOT_FOUND");
      await sendExpoPushToAccount({
        accountType: "customer",
        accountId: row.account_id,
        title: notification.rows[0].title,
        body: notification.rows[0].body,
        data: Object.fromEntries(Object.entries(row.payload || {}).map(([key, value]) => [key, String(value)])),
        ttlSeconds: 86400,
        throwOnError: true,
      });
      await databasePool().query("UPDATE public.customer_notification_delivery_outbox SET status='sent',delivered_at=now(),locked_at=NULL,last_error=NULL,updated_at=now() WHERE id=$1::uuid", [row.id]);
      delivered.push(row.id);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Push delivery failed.";
      const retry = row.attempt_count < 8;
      await databasePool().query(
        "UPDATE public.customer_notification_delivery_outbox SET status=$2,locked_at=NULL,available_at=now() + ($3::integer * interval '1 second'),last_error=$4,updated_at=now() WHERE id=$1::uuid",
        [row.id, retry ? "queued" : "failed", Math.min(3600, 30 * 2 ** Math.min(row.attempt_count + 1, 6)), message.slice(0, 1000)],
      );
      errors.push(`${row.id}: ${message}`);
    }
  }
  return NextResponse.json({ ok: errors.length === 0, delivered, errors }, { status: errors.length ? 503 : 200, headers: { "Cache-Control": "no-store" } });
}
