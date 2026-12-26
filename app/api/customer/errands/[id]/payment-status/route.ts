import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { query } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type RouteContext = { params: Promise<{ id: string }> | { id: string } };

export async function GET(request: Request, context: RouteContext) {
  const user = await getCurrentUser(request).catch(() => null);
  if (!user || user.role !== "customer") return NextResponse.json({ error: "Customer authentication is required." }, { status: 401 });
  const { id } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return NextResponse.json({ error: "Invalid errand identifier." }, { status: 400 });
  const result = await query(
    `SELECT e.id::text AS id, e.status, e.service_payment_method, e.payment_status,
            e.app_payment_checkout_status,
            EXISTS (SELECT 1 FROM public.customer_runner_dispatch_outbox d
                    WHERE d.errand_id=e.id AND d.status IN ('pending','processing','delivered')) AS dispatch_queued
     FROM public.errands e
     WHERE e.id=$1::uuid AND e.customer_id=$2::uuid LIMIT 1`,
    [id, user.id],
  );
  const errand = result.rows[0];
  if (!errand) return NextResponse.json({ error: "Errand not found." }, { status: 404 });
  return NextResponse.json({
    paymentStatus: errand.payment_status,
    checkoutStatus: errand.app_payment_checkout_status,
    confirmed: errand.service_payment_method === "cash" || errand.payment_status === "paid",
    dispatchQueued: Boolean(errand.dispatch_queued),
    errandStatus: errand.status,
  }, { headers: { "Cache-Control": "no-store, private" } });
}
