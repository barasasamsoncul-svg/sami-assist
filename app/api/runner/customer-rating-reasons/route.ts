import { NextResponse } from "next/server";
import { authenticateRunner } from "@/apps/runner/server/auth";
import { query } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await authenticateRunner(request);
  if (auth.response) return auth.response;

  try {
    const result = await query(
      `SELECT id, label, sort_order
       FROM public.runner_customer_rating_reasons
       WHERE is_active = true
       ORDER BY sort_order ASC, created_at ASC`,
    );

    return NextResponse.json(
      { ok: true, reasons: result.rows },
      { headers: { "Cache-Control": "no-store, private" } },
    );
  } catch {
    return NextResponse.json(
      { ok: false, error: "Rating reasons could not be loaded." },
      { status: 503 },
    );
  }
}