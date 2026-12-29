import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";

import { authenticateRunner } from "@/apps/runner/server/auth";
import { query as runnerQuery } from "@/apps/runner/server/db";
import { databasePool as sharedDatabasePool } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CATEGORIES = new Set(["errand", "payment", "account", "technical", "other"]);

function respond(body: object, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store, private" },
  });
}

function validUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function text(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function publicCode() {
  const day = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  return `SUP-R-${day}-${randomBytes(3).toString("hex").toUpperCase()}`;
}

export async function GET(request: Request) {
  const auth = await authenticateRunner(request);
  if (auth.response) return auth.response;

  const url = new URL(request.url);
  const selectedId = url.searchParams.get("id")?.trim() ?? "";
  const client = sharedDatabasePool();

  try {
    if (selectedId) {
      if (!validUuid(selectedId)) return respond({ ok: false, error: "Invalid support ticket reference." }, 400);
      const ticketResult = await client.query(
        `SELECT id::text AS id, public_code, category, subject, status,
                requester_type, runner_tier_snapshot, support_priority,
                support_response_target_minutes, response_due_at,
                first_response_at, created_at, updated_at, resolved_at
         FROM public.support_tickets
         WHERE id = $1::uuid
           AND requester_type = 'runner'
           AND runner_ref = $2
         LIMIT 1`,
        [selectedId, auth.runner.id],
      );
      const ticket = ticketResult.rows[0];
      if (!ticket) return respond({ ok: false, error: "Support ticket not found." }, 404);
      const messages = await client.query(
        `SELECT m.id, m.sender_role,
                CASE
                  WHEN m.sender_role = 'admin' THEN 'SaMi Support'
                  WHEN m.sender_role = 'runner' THEN 'You'
                  ELSE 'SaMi Support'
                END AS sender_name,
                m.message, m.created_at
         FROM public.support_ticket_messages AS m
         WHERE m.ticket_id = $1::uuid AND m.is_internal = false
         ORDER BY m.created_at ASC, m.id ASC`,
        [selectedId],
      );
      return respond({ ok: true, ticket, messages: messages.rows });
    }

    const result = await client.query(
      `SELECT t.id::text AS id, t.public_code, t.category, t.subject, t.status,
              t.runner_tier_snapshot, t.support_priority,
              t.support_response_target_minutes, t.response_due_at,
              t.first_response_at, t.created_at, t.updated_at,
              latest.message AS latest_message,
              latest.created_at AS latest_message_at
       FROM public.support_tickets AS t
       LEFT JOIN LATERAL (
         SELECT message, created_at
         FROM public.support_ticket_messages
         WHERE ticket_id = t.id AND is_internal = false
         ORDER BY created_at DESC, id DESC
         LIMIT 1
       ) AS latest ON true
       WHERE t.requester_type = 'runner'
         AND t.runner_ref = $1
       ORDER BY
         CASE WHEN t.status IN ('open', 'in_progress', 'waiting_customer') THEN 0 ELSE 1 END,
         t.updated_at DESC
       LIMIT 50`,
      [auth.runner.id],
    );
    return respond({ ok: true, tickets: result.rows });
  } catch (cause) {
    console.error("[SaMi Runner support] Load failed.", cause instanceof Error ? cause.message : "unknown");
    return respond({ ok: false, error: "Your support requests could not be loaded." }, 503);
  }
}

export async function POST(request: Request) {
  const auth = await authenticateRunner(request);
  if (auth.response) return auth.response;

  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return respond({ ok: false, error: "Support request details are required." }, 400);
  }
  const value = body as Record<string, unknown>;
  const category = text(value.category, 30);
  const subject = text(value.subject, 160);
  const message = text(value.message, 4000);
  const runnerJobId = text(value.runnerJobId, 36);

  if (!CATEGORIES.has(category)) return respond({ ok: false, error: "Choose a valid support category." }, 400);
  if (subject.length < 5) return respond({ ok: false, error: "The subject must contain at least 5 characters." }, 400);
  if (!message || message.length > 4000) return respond({ ok: false, error: "Enter a support message of no more than 4,000 characters." }, 400);
  if (runnerJobId && !validUuid(runnerJobId)) return respond({ ok: false, error: "The errand reference is invalid." }, 400);

  try {
    let relatedErrandId: string | null = null;
    if (runnerJobId) {
      const job = await runnerQuery<{ customer_errand_ref: string }>(
        `SELECT customer_errand_ref
         FROM public.runner_jobs
         WHERE id = $1::uuid
           AND accepted_runner_id = $2::uuid
         LIMIT 1`,
        [runnerJobId, auth.runner.id],
      );
      if (!job.rows[0]) return respond({ ok: false, error: "That errand is not assigned to your Runner account." }, 404);
      relatedErrandId = job.rows[0].customer_errand_ref;
    }

    const tierResult = await runnerQuery<{
      tier_key: string;
      support_priority: number | string;
      support_response_target_minutes: number | string | null;
    }>(
      `SELECT t.tier_key, t.support_priority, t.support_response_target_minutes
       FROM public.runner_performance_tiers AS t
       WHERE t.tier_key = COALESCE(
         (
           SELECT h.tier_after_key
           FROM public.runner_performance_tier_history AS h
           WHERE h.runner_id = $1::uuid
           ORDER BY h.period_end DESC, h.evaluated_at DESC
           LIMIT 1
         ),
         'silver'
       )
       LIMIT 1`,
      [auth.runner.id],
    );
    const tier = tierResult.rows[0] ?? {
      tier_key: "silver",
      support_priority: 0,
      support_response_target_minutes: null,
    };
    // The Admin API validates these values against the storage types.
    // Do not re-apply narrower tier policy limits in the Runner app.
    const priority = Number(tier.support_priority) || 0;
    const target = tier.support_response_target_minutes === null
      ? null
      : Number(tier.support_response_target_minutes);

    const client = await sharedDatabasePool().connect();
    try {
      await client.query("BEGIN");
      const inserted = await client.query(
        `INSERT INTO public.support_tickets (
           public_code, customer_id, related_errand_id, category, subject,
           requester_type, runner_ref, requester_name, runner_tier_snapshot,
           support_priority, support_response_target_minutes, response_due_at
         )
         VALUES (
           $1, NULL, $2::uuid, $3, $4,
           'runner', $5, $6, $7, $8, $9,
           CASE WHEN $9::integer IS NULL THEN NULL
             ELSE now() + ($9::integer * interval '1 minute')
           END
         )
         RETURNING id::text AS id, public_code, category, subject, status,
                   runner_tier_snapshot, support_priority,
                   support_response_target_minutes, response_due_at,
                   first_response_at, created_at, updated_at`,
        [
          publicCode(),
          relatedErrandId,
          category,
          subject,
          auth.runner.id,
          auth.runner.full_name || "Runner",
          tier.tier_key,
          priority,
          target,
        ],
      );
      const ticket = inserted.rows[0];
      await client.query(
        `INSERT INTO public.support_ticket_messages
           (ticket_id, sender_id, sender_role, message, is_internal)
         VALUES ($1::uuid, NULL, 'runner', $2, false)`,
        [ticket.id, message],
      );
      await client.query("COMMIT");
      return respond({ ok: true, ticket, message: "Your support request has been sent." }, 201);
    } catch (cause) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw cause;
    } finally {
      client.release();
    }
  } catch (cause) {
    console.error("[SaMi Runner support] Create failed.", cause instanceof Error ? cause.message : "unknown");
    return respond({ ok: false, error: "Your support request could not be submitted." }, 503);
  }
}
