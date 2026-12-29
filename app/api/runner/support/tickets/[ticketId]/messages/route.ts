import { NextResponse } from "next/server";

import { authenticateRunner } from "@/apps/runner/server/auth";
import { databasePool as sharedDatabasePool } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ ticketId: string }> | { ticketId: string } };

function respond(body: object, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store, private" },
  });
}

function validUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export async function POST(request: Request, context: RouteContext) {
  const auth = await authenticateRunner(request);
  if (auth.response) return auth.response;

  const { ticketId } = await context.params;
  if (!validUuid(ticketId)) return respond({ ok: false, error: "Invalid support ticket reference." }, 400);

  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return respond({ ok: false, error: "Enter a support message." }, 400);
  }
  const message = typeof (body as Record<string, unknown>).message === "string"
    ? String((body as Record<string, unknown>).message).trim()
    : "";
  if (!message || message.length > 4000) {
    return respond({ ok: false, error: "Enter a support message of no more than 4,000 characters." }, 400);
  }

  const client = await sharedDatabasePool().connect();
  try {
    await client.query("BEGIN");
    const ticketResult = await client.query(
      `SELECT id, status
       FROM public.support_tickets
       WHERE id = $1::uuid
         AND requester_type = 'runner'
         AND runner_ref = $2
       FOR UPDATE`,
      [ticketId, auth.runner.id],
    );
    const ticket = ticketResult.rows[0];
    if (!ticket) {
      await client.query("ROLLBACK");
      return respond({ ok: false, error: "Support ticket not found." }, 404);
    }
    if (["resolved", "closed"].includes(ticket.status)) {
      await client.query("ROLLBACK");
      return respond({ ok: false, error: "This support request is closed. Open a new request for further help." }, 409);
    }
    const inserted = await client.query(
      `INSERT INTO public.support_ticket_messages
         (ticket_id, sender_id, sender_role, message, is_internal)
       VALUES ($1::uuid, NULL, 'runner', $2, false)
       RETURNING id, sender_role, message, created_at`,
      [ticketId, message],
    );
    await client.query(
      `UPDATE public.support_tickets
       SET status = 'in_progress',
           updated_at = now(),
           resolved_at = NULL
       WHERE id = $1::uuid`,
      [ticketId],
    );
    await client.query("COMMIT");
    return respond({ ok: true, message: "Your reply has been sent.", sentMessage: inserted.rows[0] }, 201);
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("[SaMi Runner support] Reply failed.", cause instanceof Error ? cause.message : "unknown");
    return respond({ ok: false, error: "Your reply could not be sent." }, 503);
  } finally {
    client.release();
  }
}
