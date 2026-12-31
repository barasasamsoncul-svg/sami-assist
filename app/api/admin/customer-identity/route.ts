import { NextResponse } from "next/server";

import { authenticateAdmin } from "@/apps/admin/server/auth";
import { query } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_STATUSES = new Set([
  "pending",
  "approved",
  "rejected",
  "resubmission_required",
  "all",
]);

function error(message: string, status = 400) {
  return NextResponse.json(
    { ok: false, error: message },
    { status, headers: { "Cache-Control": "no-store, private" } },
  );
}

export async function GET(request: Request) {
  const auth = await authenticateAdmin(request);
  if (auth.response) return auth.response;

  const params = new URL(request.url).searchParams;
  const status = (params.get("status") || "pending").trim().toLowerCase();
  if (!ALLOWED_STATUSES.has(status)) return error("Choose a valid identity review filter.");

  const requestedLimit = Number(params.get("limit") || 50);
  const limit = Number.isInteger(requestedLimit)
    ? Math.min(100, Math.max(1, requestedLimit))
    : 50;

  try {
    const result = await query<{
      id: string;
      customer_id: string;
      full_name: string;
      email: string;
      phone: string | null;
      identity_type: string;
      status: string;
      rejection_reason: string | null;
      submitted_at: Date | string;
      reviewed_at: Date | string | null;
    }>(
      [
        "SELECT s.id, s.customer_id, u.full_name, u.email, u.phone,",
        "s.identity_type, s.status, s.rejection_reason, s.submitted_at, s.reviewed_at",
        "FROM public.customer_identity_submissions AS s",
        "INNER JOIN public.users AS u ON u.id = s.customer_id",
        "WHERE ($1::text = 'all' OR s.status = $1)",
        "ORDER BY CASE WHEN s.status = 'pending' THEN 0 ELSE 1 END, s.submitted_at ASC, s.id ASC",
        "LIMIT $2",
      ].join(" "),
      [status, limit],
    );

    return NextResponse.json(
      {
        ok: true,
        count: result.rows.length,
        submissions: result.rows.map((row) => ({
          id: row.id,
          customerId: row.customer_id,
          fullName: row.full_name,
          email: row.email,
          phone: row.phone,
          identityType: row.identity_type,
          status: row.status,
          rejectionReason: row.rejection_reason,
          submittedAt: row.submitted_at,
          reviewedAt: row.reviewed_at,
        })),
      },
      { headers: { "Cache-Control": "no-store, private" } },
    );
  } catch (cause) {
    console.error(
      "[SaMi Admin customer identity] List failed.",
      cause instanceof Error ? cause.message : "unknown error",
    );
    return error("Customer identity submissions could not be loaded.", 503);
  }
}
