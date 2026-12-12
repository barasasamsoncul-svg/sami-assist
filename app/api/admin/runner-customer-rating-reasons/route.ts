import { NextResponse } from "next/server";
import {
  authenticateAdmin,
  isSameOrigin,
} from "@/apps/admin/server/auth";
import { query } from "@/lib/db";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const response = (body: object, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store, private" },
  });

export async function GET(request: Request) {
  const auth = await authenticateAdmin(request);
  if (auth.response) return auth.response;

  try {
    const result = await query(
      `SELECT id, label, is_active, sort_order,
              created_at, updated_at
       FROM public.runner_customer_rating_reasons
       ORDER BY sort_order ASC, created_at ASC`,
    );

    return response({ ok: true, reasons: result.rows });
  } catch {
    return response({ ok: false, error: "Could not load rating reasons." }, 503);
  }
}

export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return response({ ok: false, error: "Invalid request origin." }, 403);
  }

  const auth = await authenticateAdmin(request);
  if (auth.response) return auth.response;

  const body = await request.json().catch(() => null);
  const label =
    typeof body?.label === "string" ? body.label.trim() : "";

  const sortOrder =
    body?.sortOrder === undefined ? 0 : body.sortOrder;

  if (label.length < 2 || label.length > 100) {
    return response({ ok: false, error: "Reason must contain 2–100 characters." }, 400);
  }

  if (!Number.isInteger(sortOrder)) {
    return response({ ok: false, error: "Invalid display order." }, 400);
  }

  try {
    const result = await query(
      `INSERT INTO public.runner_customer_rating_reasons
         (label, sort_order)
       VALUES ($1, $2)
       RETURNING id, label, is_active, sort_order`,
      [label, sortOrder],
    );

    return response({ ok: true, reason: result.rows[0] }, 201);
  } catch (cause) {
    if ((cause as { code?: string }).code === "23505") {
      return response({ ok: false, error: "This reason already exists." }, 409);
    }

    return response({ ok: false, error: "Could not create rating reason." }, 503);
  }
}