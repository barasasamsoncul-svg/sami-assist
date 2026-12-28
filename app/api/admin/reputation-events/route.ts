import { NextResponse } from "next/server";

import {
  authenticateAdmin,
  isSameOrigin,
} from "@/apps/admin/server/auth";
import { query as customerQuery } from "@/lib/db";
import { query as runnerQuery } from "@/apps/runner/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const DEDUCTIONS = {
  minor: 0.10,
  moderate: 0.25,
  serious: 0.50,
  critical: 1.00,
} as const;

function respond(body: object, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store, private" },
  });
}

/**
 * Only an authenticated Admin can apply a reputation deduction.
 * A support complaint is not a deduction until Operations has reviewed
 * and verified it. The reason and severity are retained in the ledger.
 */
export async function GET(request: Request) {
  const auth = await authenticateAdmin(request);
  if (auth.response) return auth.response;

  const ticketId = new URL(request.url).searchParams.get("ticketId")?.trim() ?? "";
  if (!UUID.test(ticketId)) {
    return respond({ ok: false, error: "A valid support ticket ID is required." }, 400);
  }

  try {
    const ticketResult = await customerQuery<{
      id: string;
      public_code: string;
      customer_id: string;
      related_errand_id: string | null;
      status: string;
      subject: string;
      errand_customer_id: string | null;
    }>(
      `SELECT
         t.id::text AS id,
         t.public_code,
         t.customer_id::text AS customer_id,
         t.related_errand_id::text AS related_errand_id,
         t.status,
         t.subject,
         e.customer_id::text AS errand_customer_id
       FROM public.support_tickets AS t
       LEFT JOIN public.errands AS e
         ON e.id = t.related_errand_id
       WHERE t.id = $1::uuid
       LIMIT 1`,
      [ticketId],
    );
    const ticket = ticketResult.rows[0];
    if (!ticket) {
      return respond({ ok: false, error: "The support ticket could not be found." }, 404);
    }
    if (!["resolved", "closed"].includes(ticket.status)) {
      return respond({ ok: false, error: "Resolve or close the support ticket before using it as verified reputation evidence." }, 409);
    }
    if (!ticket.related_errand_id || ticket.errand_customer_id !== ticket.customer_id) {
      return respond({ ok: false, error: "This support ticket is not linked to an errand belonging to the ticket's Customer." }, 409);
    }

    const runnerResult = await runnerQuery<{
      runner_id: string;
      job_id: string;
    }>(
      `SELECT
         accepted_runner_id::text AS runner_id,
         id::text AS job_id
       FROM public.runner_jobs
       WHERE customer_errand_ref = $1
         AND accepted_runner_id IS NOT NULL
       ORDER BY accepted_at DESC, id DESC
       LIMIT 1`,
      [ticket.related_errand_id],
    );
    const assignment = runnerResult.rows[0];
    if (!assignment) {
      return respond({ ok: false, error: "No accepted Runner assignment is recorded for the errand linked to this ticket." }, 409);
    }

    return respond({
      ok: true,
      ticket: {
        id: ticket.id,
        publicCode: ticket.public_code,
        subject: ticket.subject,
        status: ticket.status,
        customerId: ticket.customer_id,
        errandId: ticket.related_errand_id,
      },
      runner: {
        id: assignment.runner_id,
        jobId: assignment.job_id,
      },
    });
  } catch (cause) {
    console.error(
      "[SaMi admin reputation event] Support evidence lookup failed.",
      cause instanceof Error ? cause.message : "Unknown error",
    );
    return respond({ ok: false, error: "The resolved support ticket could not be checked." }, 503);
  }
}

export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return respond({ ok: false, error: "Invalid request origin." }, 403);
  }

  const auth = await authenticateAdmin(request);
  if (auth.response) return auth.response;

  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return respond({ ok: false, error: "A verified reputation event is required." }, 400);
  }

  const value = body as Record<string, unknown>;
  const subjectType = value.subjectType;
  const subjectRef = typeof value.subjectRef === "string" ? value.subjectRef.trim() : "";
  const severity = value.severity;
  const eventKind = value.eventKind;
  const description = typeof value.description === "string" ? value.description.trim() : "";
  const sourceType = value.sourceType === undefined ? "admin_review" : value.sourceType;
  const sourceRef = typeof value.sourceRef === "string" ? value.sourceRef.trim() : "";

  if (subjectType !== "customer" && subjectType !== "runner") {
    return respond({ ok: false, error: "Choose a Customer or Runner account." }, 400);
  }
  if (!UUID.test(subjectRef)) {
    return respond({ ok: false, error: "The account reference is invalid." }, 400);
  }
  if (typeof severity !== "string" || !Object.hasOwn(DEDUCTIONS, severity)) {
    return respond({ ok: false, error: "Choose a valid issue severity." }, 400);
  }
  if (!["complaint", "general_issue", "behaviour"].includes(String(eventKind))) {
    return respond({ ok: false, error: "Choose a complaint, general issue or behaviour event." }, 400);
  }
  if (description.length < 2 || description.length > 1200) {
    return respond({ ok: false, error: "The verified issue description must contain 2–1,200 characters." }, 400);
  }
  if (sourceType !== "admin_review" && sourceType !== "support_ticket") {
    return respond({ ok: false, error: "Unsupported reputation event source." }, 400);
  }
  if (sourceType === "support_ticket" && !UUID.test(sourceRef)) {
    return respond({ ok: false, error: "A valid support ticket reference is required." }, 400);
  }
  if (sourceType === "support_ticket" && subjectType !== "runner") {
    return respond({ ok: false, error: "Customer-created support tickets can only be used to assess the Runner assigned to the linked errand." }, 400);
  }

  try {
    if (subjectType === "customer") {
      const subject = await customerQuery(
        `SELECT id
         FROM public.users
         WHERE id = $1::uuid AND role = 'customer'
         LIMIT 1`,
        [subjectRef],
      );
      if (!subject.rows[0]) {
        return respond({ ok: false, error: "Customer account not found." }, 404);
      }
    } else {
      const subject = await runnerQuery(
        `SELECT id
         FROM public.runner_accounts
         WHERE id = $1::uuid
         LIMIT 1`,
        [subjectRef],
      );
      if (!subject.rows[0]) {
        return respond({ ok: false, error: "Runner account not found." }, 404);
      }
    }

    let ticketMetadata: Record<string, unknown> = {};
    let resolvedSourceRef = sourceRef || crypto.randomUUID();

    if (sourceType === "support_ticket") {
      const ticket = await customerQuery<{
        id: string;
        customer_id: string;
        related_errand_id: string | null;
        status: string;
      }>(
        `SELECT id::text AS id,
                customer_id::text AS customer_id,
                related_errand_id::text AS related_errand_id,
                status
         FROM public.support_tickets
         WHERE id = $1::uuid
         LIMIT 1`,
        [sourceRef],
      );
      const row = ticket.rows[0];
      if (!row) {
        return respond({ ok: false, error: "The support ticket could not be found." }, 404);
      }
      if (!["resolved", "closed"].includes(row.status)) {
        return respond({ ok: false, error: "Only resolved or closed support tickets can be used as verified reputation evidence." }, 409);
      }

      if (subjectType === "customer" && row.customer_id !== subjectRef) {
        return respond({ ok: false, error: "The support ticket does not belong to this Customer." }, 409);
      }

      if (subjectType === "runner") {
        if (!row.related_errand_id) {
          return respond({ ok: false, error: "The support ticket is not linked to an errand." }, 409);
        }
        const assignment = await runnerQuery(
          `SELECT id
           FROM public.runner_jobs
           WHERE customer_errand_ref = $1
             AND accepted_runner_id = $2::uuid
           LIMIT 1`,
          [row.related_errand_id, subjectRef],
        );
        if (!assignment.rows[0]) {
          return respond({ ok: false, error: "This Runner was not assigned to the errand attached to the ticket." }, 409);
        }
      }

      ticketMetadata = {
        supportTicketId: row.id,
        relatedErrandId: row.related_errand_id,
      };
      resolvedSourceRef = row.id;
    }

    const normalizedEventType =
      eventKind === "complaint"
        ? "verified_complaint"
        : eventKind === "behaviour"
          ? "verified_behaviour"
          : "verified_general_issue";
    const deduction = DEDUCTIONS[severity as keyof typeof DEDUCTIONS];
    const result = await runnerQuery(
      `INSERT INTO public.runner_reputation_events (
         subject_type,
         subject_ref,
         event_type,
         severity,
         delta,
         description,
         source_type,
         source_ref,
         created_by,
         metadata
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
       ON CONFLICT (subject_type, source_type, source_ref) DO NOTHING
       RETURNING id, subject_type, subject_ref, event_type, severity,
                 delta, description, source_type, source_ref, created_at`,
      [
        subjectType,
        subjectRef,
        normalizedEventType,
        severity,
        -deduction,
        description,
        sourceType,
        resolvedSourceRef,
        auth.user.id,
        JSON.stringify({
          verified: true,
          ...ticketMetadata,
        }),
      ],
    );

    if (!result.rows[0]) {
      return respond({ ok: false, error: "A reputation event for this source has already been recorded." }, 409);
    }

    return respond({ ok: true, event: result.rows[0] }, 201);
  } catch (cause) {
    console.error(
      "[SaMi admin reputation event] Save failed.",
      cause instanceof Error ? cause.message : "Unknown error",
    );
    return respond({ ok: false, error: "The reputation event could not be saved." }, 503);
  }
}
