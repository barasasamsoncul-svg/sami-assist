import { NextResponse } from "next/server";
import {
  authenticateAdmin,
  isSameOrigin,
} from "@/apps/admin/server/auth";
import { query } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  if (!UUID.test(id)) {
    return NextResponse.json(
      { ok: false, error: "Invalid reason ID." },
      { status: 400 },
    );
  }

  if (!isSameOrigin(request)) {
    return NextResponse.json(
      { ok: false, error: "Invalid request origin." },
      { status: 403 },
    );
  }

  const auth = await authenticateAdmin(request);
  if (auth.response) return auth.response;

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json(
      { ok: false, error: "Invalid request." },
      { status: 400 },
    );
  }

  const fields: string[] = [];
  const values: unknown[] = [id];

  if (body.label !== undefined) {
    if (
      typeof body.label !== "string" ||
      body.label.trim().length < 2 ||
      body.label.trim().length > 100
    ) {
      return NextResponse.json(
        { ok: false, error: "Invalid reason label." },
        { status: 400 },
      );
    }

    values.push(body.label.trim());
    fields.push(`label = $${values.length}`);
  }

  if (body.isActive !== undefined) {
    if (typeof body.isActive !== "boolean") {
      return NextResponse.json(
        { ok: false, error: "Invalid active status." },
        { status: 400 },
      );
    }

    values.push(body.isActive);
    fields.push(`is_active = $${values.length}`);
  }

  if (body.sortOrder !== undefined) {
    if (!Number.isInteger(body.sortOrder)) {
      return NextResponse.json(
        { ok: false, error: "Invalid display order." },
        { status: 400 },
      );
    }

    values.push(body.sortOrder);
    fields.push(`sort_order = $${values.length}`);
  }

  if (!fields.length) {
    return NextResponse.json(
      { ok: false, error: "No changes supplied." },
      { status: 400 },
    );
  }

  try {
    const result = await query(
      `UPDATE public.runner_customer_rating_reasons
       SET ${fields.join(", ")}, updated_at = now()
       WHERE id = $1
       RETURNING id, label, is_active, sort_order`,
      values,
    );

    if (!result.rows.length) {
      return NextResponse.json(
        { ok: false, error: "Rating reason not found." },
        { status: 404 },
      );
    }

    return NextResponse.json({ ok: true, reason: result.rows[0] });
  } catch (cause) {
    if ((cause as { code?: string }).code === "23505") {
      return NextResponse.json(
        { ok: false, error: "This reason already exists." },
        { status: 409 },
      );
    }

    return NextResponse.json(
      { ok: false, error: "Could not update rating reason." },
      { status: 503 },
    );
  }
}