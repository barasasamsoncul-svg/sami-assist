import { NextResponse } from "next/server";
import { reputationIncidentKey } from "@/apps/runner/server/reputation-performance-metrics.mjs";

import {
  authenticateAdmin,
  isSameOrigin,
} from "@/apps/admin/server/auth";
import { query as customerQuery } from "@/lib/db";
import { databasePool as runnerDatabasePool, query as runnerQuery } from "@/apps/runner/server/db";
import { applyCustomerReputationEvent } from "@/apps/runner/server/customer-reputation.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ISSUE_SEVERITIES = new Set(["minor", "moderate", "serious", "critical"]);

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

  const params = new URL(request.url).searchParams;
  const ticketId = params.get("ticketId")?.trim() ?? "";
  const subjectType = params.get("subjectType");
  const subjectRef = params.get("subjectRef")?.trim() ?? "";
  const evidenceSubjectType = params.get("subjectType");
  const requestedLimit = Number(params.get("limit") ?? 100);
  const requestedOffset = Number(params.get("offset") ?? 0);
  if (
    !Number.isInteger(requestedLimit) ||
    requestedLimit < 1 ||
    requestedLimit > 100 ||
    !Number.isSafeInteger(requestedOffset) ||
    requestedOffset < 0 ||
    requestedOffset > 1_000_000
  ) {
    return respond({ ok: false, error: "Invalid reputation ledger page." }, 400);
  }

  if ((subjectType === "customer" || subjectType === "runner") && UUID.test(subjectRef)) {
    try {
      const ledgerQuery = `
        SELECT
          event.id::text AS id,
          event.event_type,
          event.severity,
          COALESCE(adjustment.reconciled_delta, event.delta)::numeric(5,2) AS delta,
          event.description,
          event.source_type,
          event.source_ref,
          event.metadata->>'reversesEventId' AS reverses_event_id,
          event.created_at::text AS created_at
        FROM public.runner_reputation_events AS event
        LEFT JOIN public.runner_customer_reputation_event_adjustments AS adjustment
          ON adjustment.original_event_id = event.id
        WHERE event.subject_type = $1
          AND event.subject_ref = $2
        ORDER BY event.created_at DESC, event.id DESC
        LIMIT $3 OFFSET $4`;
      let ledger;
      try {
        ledger = await runnerQuery<{
          id: string;
          event_type: string;
          severity: string | null;
          delta: string | number;
          description: string;
          source_type: string;
          source_ref: string;
          reverses_event_id: string | null;
          created_at: string;
        }>(ledgerQuery, [subjectType, subjectRef, requestedLimit + 1, requestedOffset]);
      } catch (cause) {
        if (!cause || typeof cause !== "object" || !("code" in cause) || cause.code !== "42P01") throw cause;
        // The Vercel deployment becomes live before the migration workflow
        // applies its Runner SQL. Keep the Admin ledger available during that
        // small window by displaying the pre-reconciliation ledger amount.
        ledger = await runnerQuery<{
          id: string;
          event_type: string;
          severity: string | null;
          delta: string | number;
          description: string;
          source_type: string;
          source_ref: string;
          reverses_event_id: string | null;
          created_at: string;
        }>(
          `SELECT
             id::text AS id, event_type, severity, delta, description,
             source_type, source_ref,
             metadata->>'reversesEventId' AS reverses_event_id,
             created_at::text AS created_at
           FROM public.runner_reputation_events
           WHERE subject_type = $1 AND subject_ref = $2
           ORDER BY created_at DESC, id DESC
           LIMIT $3 OFFSET $4`,
          [subjectType, subjectRef, requestedLimit + 1, requestedOffset],
        );
      }
      const hasMore = ledger.rows.length > requestedLimit;
      const events = hasMore ? ledger.rows.slice(0, requestedLimit) : ledger.rows;
      return respond({
        ok: true,
        events,
        hasMore,
        nextOffset: requestedOffset + events.length,
      });
    } catch (cause) {
      console.error(
        "[SaMi admin reputation event] Ledger lookup failed.",
        cause instanceof Error ? cause.message : "Unknown error",
      );
      return respond({ ok: false, error: "The reputation ledger could not be loaded." }, 503);
    }
  }

  if (!UUID.test(ticketId)) {
    return respond({ ok: false, error: "A valid support ticket ID or account reference is required." }, 400);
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

    if (evidenceSubjectType !== "customer" && evidenceSubjectType !== "runner") {
      return respond({ ok: false, error: "Choose whether this resolved ticket is evidence for a Customer or Runner." }, 400);
    }

    let runner: { id: string; jobId: string } | null = null;
    if (evidenceSubjectType === "runner") {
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
      runner = { id: assignment.runner_id, jobId: assignment.job_id };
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
      ...(runner ? { runner } : {}),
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
  const reversesEventId = typeof value.reversesEventId === "string" ? value.reversesEventId.trim() : "";
  const isReversal = eventKind === "reversal";
  const isPositiveBehaviour = eventKind === "good_behaviour";

  if (subjectType !== "customer" && subjectType !== "runner") {
    return respond({ ok: false, error: "Choose a Customer or Runner account." }, 400);
  }
  if (!UUID.test(subjectRef)) {
    return respond({ ok: false, error: "The account reference is invalid." }, 400);
  }
  if (!isReversal && !isPositiveBehaviour && (typeof severity !== "string" || !ISSUE_SEVERITIES.has(severity))) {
    return respond({ ok: false, error: "Choose a valid issue severity." }, 400);
  }
  if (!["complaint", "general_issue", "behaviour", "reversal", "good_behaviour"].includes(String(eventKind))) {
    return respond({ ok: false, error: "Choose a complaint, general issue, behaviour event, good behaviour or reversal." }, 400);
  }
  if (isReversal && !UUID.test(reversesEventId)) {
    return respond({ ok: false, error: "A valid original reputation event ID is required for a reversal." }, 400);
  }
  if (description.length < 2 || description.length > 1200) {
    return respond({ ok: false, error: "The verified issue description must contain 2–1,200 characters." }, 400);
  }
  if (sourceType !== "admin_review" && sourceType !== "support_ticket") {
    return respond({ ok: false, error: "Unsupported reputation event source." }, 400);
  }
  if (subjectType === "customer" && sourceType !== "support_ticket") {
    return respond({ ok: false, error: "Customer deductions and reversals must be linked to a resolved or closed support ticket for the affected errand." }, 409);
  }
  // Every submission needs a stable incident reference. The UI retains the
  // same UUID after a timeout so retries hit the database uniqueness key.
  if (!UUID.test(sourceRef)) {
    return respond({ ok: false, error: "A stable incident reference is required. Retry the same review with its original reference." }, 400);
  }
  if (isPositiveBehaviour && subjectType !== "runner") {
    return respond({ ok: false, error: "Positive behaviour recognition is available for Runner accounts only." }, 400);
  }
  if (isPositiveBehaviour && sourceType !== "admin_review") {
    return respond({ ok: false, error: "Positive Runner behaviour must be recorded against an Admin review, not a Customer support ticket." }, 400);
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
    let resolvedSourceRef = sourceRef;

    if (sourceType === "support_ticket") {
      const ticket = await customerQuery<{
        id: string;
        customer_id: string;
        related_errand_id: string | null;
        errand_customer_id: string | null;
        status: string;
      }>(
        `SELECT t.id::text AS id,
                t.customer_id::text AS customer_id,
                t.related_errand_id::text AS related_errand_id,
                e.customer_id::text AS errand_customer_id,
                t.status
         FROM public.support_tickets AS t
         LEFT JOIN public.errands AS e
           ON e.id = t.related_errand_id
         WHERE t.id = $1::uuid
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
      if (
        subjectType === "customer" &&
        (!row.related_errand_id || row.errand_customer_id !== subjectRef)
      ) {
        return respond({ ok: false, error: "The support ticket is not linked to an errand belonging to this Customer." }, 409);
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

    const ledgerSourceRef =
      subjectType === "customer" && isReversal && sourceType === "support_ticket"
        ? `${resolvedSourceRef}:${reversesEventId}`
        : resolvedSourceRef;
    const normalizedEventType = isReversal
      ? "reversal"
      : isPositiveBehaviour
        ? "good_behaviour"
        : eventKind === "complaint"
          ? "verified_complaint"
          : eventKind === "behaviour"
            ? "verified_behaviour"
            : "verified_general_issue";
    const incidentKey = reputationIncidentKey(subjectType, sourceType, ledgerSourceRef);
    let deduction = 0;
    if (!isReversal && !isPositiveBehaviour) {
      const policyResult = await runnerQuery<{ deduction_amount: number | string }>(
        `SELECT deduction_amount
         FROM public.runner_verified_issue_reputation_policy
         WHERE severity = $1 AND is_active = true
         LIMIT 1`,
        [severity],
      );
      const activePolicy = policyResult.rows[0];
      if (!activePolicy) {
        const existing = await runnerQuery<{
          id: string; event_type: string; severity: string | null;
          delta: number | string; description: string;
          source_type: string; source_ref: string; created_at: string;
        }>(
          `SELECT id::text AS id, event_type, severity, delta, description,
                  source_type, source_ref, created_at::text AS created_at
           FROM public.runner_reputation_events
           WHERE subject_type = $1 AND subject_ref = $2
             AND source_type = $3 AND source_ref = $4
             AND event_type = $5 AND severity = $6
           LIMIT 1`,
          [subjectType, subjectRef, sourceType, ledgerSourceRef, normalizedEventType, severity],
        );
        if (existing.rows[0]) {
          return respond({ ok: true, alreadyRecorded: true, event: existing.rows[0] });
        }
        return respond({
          ok: false,
          error: "This severity is inactive or has no configured deduction. Update the Admin severity policy before recording this incident.",
        }, 409);
      }
      deduction = Number(activePolicy.deduction_amount);
      if (!Number.isFinite(deduction) || deduction < 0 || deduction > 5) {
        return respond({ ok: false, error: "The active severity deduction is invalid. Review the Admin policy settings." }, 503);
      }
    }

    let reversalOriginal: {
      id: string;
      delta: number | string;
      severity: string | null;
      event_type: string;
      errand_id: string | null;
    } | null = null;
    if (isReversal) {
      const originalQuery = `
        SELECT
          event.id::text AS id,
          COALESCE(adjustment.reconciled_delta, event.delta)::numeric(5,2) AS delta,
          event.severity,
          event.event_type,
          COALESCE(event.metadata->>'errandId', event.metadata->>'relatedErrandId') AS errand_id
        FROM public.runner_reputation_events AS event
        LEFT JOIN public.runner_customer_reputation_event_adjustments AS adjustment
          ON adjustment.original_event_id = event.id
        WHERE event.id = $1::uuid
          AND event.subject_type = $2
          AND event.subject_ref = $3
          AND event.event_type IN (
            'runner_customer_rating',
            'customer_cancellation',
            'verified_complaint',
            'verified_general_issue',
            'verified_behaviour'
          )
          AND COALESCE(adjustment.reconciled_delta, event.delta) < 0
        LIMIT 1`;
      let originalResult;
      try {
        originalResult = await runnerQuery<{
          id: string;
          delta: number | string;
          severity: string | null;
          event_type: string;
          errand_id: string | null;
        }>(originalQuery, [reversesEventId, subjectType, subjectRef]);
      } catch (cause) {
        if (!cause || typeof cause !== "object" || !("code" in cause) || cause.code !== "42P01") throw cause;
        originalResult = await runnerQuery<{
          id: string;
          delta: number | string;
          severity: string | null;
          event_type: string;
          errand_id: string | null;
        }>(
          `SELECT id::text AS id, delta, severity, event_type,
                  COALESCE(metadata->>'errandId', metadata->>'relatedErrandId') AS errand_id
           FROM public.runner_reputation_events
           WHERE id = $1::uuid AND subject_type = $2 AND subject_ref = $3
             AND event_type IN (
               'runner_customer_rating', 'customer_cancellation',
               'verified_complaint', 'verified_general_issue', 'verified_behaviour'
             )
             AND delta < 0
           LIMIT 1`,
          [reversesEventId, subjectType, subjectRef],
        );
      }
      reversalOriginal = originalResult.rows[0] ?? null;
      if (!reversalOriginal) {
        return respond({ ok: false, error: "The original verified deduction was not found for this account." }, 404);
      }
      if (
        subjectType === "customer" &&
        sourceType === "support_ticket" &&
        ticketMetadata.relatedErrandId !== reversalOriginal.errand_id
      ) {
        return respond({ ok: false, error: "The complaint ticket must be linked to the same errand as the original reputation deduction." }, 409);
      }
    }

    let customerApplied: Awaited<ReturnType<typeof applyCustomerReputationEvent>> | null = null;
    if (subjectType === "customer") {
      const client = await runnerDatabasePool().connect();
      try {
        await client.query("BEGIN");
        customerApplied = await applyCustomerReputationEvent(client, {
          customerRef: subjectRef,
          eventType: normalizedEventType,
          severity: isReversal ? reversalOriginal!.severity : isPositiveBehaviour ? null : severity as string,
          requestedDelta: isReversal
            ? -Number(reversalOriginal!.delta)
            : isPositiveBehaviour
              ? 0
              : -deduction,
          description,
          sourceType,
          sourceRef: ledgerSourceRef,
          createdBy: auth.user.id,
          metadata: {
            verified: true,
            incidentKey,
            ...(isReversal ? { reversesEventId: reversalOriginal!.id } : {}),
            ...ticketMetadata,
          },
        });
        await client.query("COMMIT");
      } catch (cause) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw cause;
      } finally {
        client.release();
      }
    }

    const result = subjectType === "customer"
      ? { rows: customerApplied?.event ? [customerApplied.event] : [] }
      : await runnerQuery<{
          id: string;
          subject_type: string;
          subject_ref: string;
          event_type: string;
          severity: string | null;
          delta: number | string;
          description: string;
          source_type: string;
          source_ref: string;
          created_at: string;
        }>(
          `INSERT INTO public.runner_reputation_events (
             subject_type, subject_ref, event_type, severity, delta, description,
             source_type, source_ref, created_by, metadata
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
           ON CONFLICT DO NOTHING
           RETURNING id::text AS id, subject_type, subject_ref, event_type, severity,
                     delta, description, source_type, source_ref, created_at::text AS created_at`,
          [
            subjectType,
            subjectRef,
            normalizedEventType,
            isReversal ? reversalOriginal!.severity : isPositiveBehaviour ? null : severity,
            isReversal ? -Number(reversalOriginal!.delta) : isPositiveBehaviour ? 0 : -deduction,
            description,
            sourceType,
            resolvedSourceRef,
            auth.user.id,
            JSON.stringify({
              verified: true,
              incidentKey,
              ...(isReversal ? { reversesEventId: reversalOriginal!.id } : {}),
              ...ticketMetadata,
            }),
          ],
        );

    // A timeout retry returns the original event instead of reporting a
    // misleading failure. Its UUID is also the idempotency key for points.
    const event = result.rows[0] ?? (await runnerQuery<{
      id: string;
      subject_type: string;
      subject_ref: string;
      event_type: string;
      severity: string | null;
      delta: number | string;
      description: string;
      source_type: string;
      source_ref: string;
      created_at: string;
    }>(
      `SELECT id::text AS id, subject_type, subject_ref, event_type, severity,
              delta, description, source_type, source_ref, created_at::text AS created_at
       FROM public.runner_reputation_events
       WHERE subject_type = $1
         AND source_type = $2
         AND source_ref = $3
       LIMIT 1`,
      [subjectType, sourceType, ledgerSourceRef],
    )).rows[0];

    if (!event && isReversal) {
      const existingReversal = await runnerQuery<{
        id: string;
        subject_type: string;
        subject_ref: string;
        event_type: string;
        severity: string | null;
        delta: number | string;
        description: string;
        source_type: string;
        source_ref: string;
        created_at: string;
      }>(
        `SELECT id::text AS id, subject_type, subject_ref, event_type, severity,
                delta, description, source_type, source_ref, created_at::text AS created_at
         FROM public.runner_reputation_events
         WHERE event_type = 'reversal'
           AND metadata->>'reversesEventId' = $1
         LIMIT 1`,
        [reversesEventId],
      );
      const prior = existingReversal.rows[0];
      if (prior && prior.subject_ref === subjectRef && prior.subject_type === subjectType) {
        return respond({ ok: true, alreadyRecorded: true, event: prior }, 200);
      }
    }

    if (!event || event.subject_ref !== subjectRef || event.event_type !== normalizedEventType) {
      return respond({ ok: false, error: "The incident reference is already attached to a different reputation event." }, 409);
    }

    if (subjectType === "runner" && !isReversal) {
      await runnerQuery(
        `INSERT INTO public.runner_performance_point_events (
           runner_id,
           severity,
           event_type,
           points,
           source_type,
           source_ref,
           period_start,
           description
         )
         SELECT
           $1::uuid,
           $4::text,
           rule.event_type,
           rule.points,
           'runner_reputation_event',
           $2,
           date_trunc('quarter', now())::date,
           'Performance adjustment for a verified Admin reputation event.'
         FROM public.runner_performance_point_rules AS rule
         WHERE rule.event_type = $3
           AND rule.severity IN (COALESCE($4::text, 'all'), 'all')
           AND rule.is_active = true
           AND rule.points <> 0
         ORDER BY CASE
           WHEN rule.severity = COALESCE($4::text, 'all') THEN 0
           ELSE 1
         END
         LIMIT 1
         ON CONFLICT (runner_id, source_type, source_ref) DO NOTHING`,
        [subjectRef, event.id, normalizedEventType, event.severity],
      );
    }

    if (subjectType === "runner" && isReversal && reversalOriginal) {
      await runnerQuery(
        `INSERT INTO public.runner_performance_point_events (
           runner_id,
           event_type,
           points,
           source_type,
           source_ref,
           period_start,
           description
         )
         SELECT
           original.runner_id,
           'reversal',
           -original.points,
           'runner_reputation_reversal',
           $2,
           date_trunc('quarter', now())::date,
           'Performance point reversal for an Admin-reversed reputation deduction.'
         FROM public.runner_performance_point_events AS original
         WHERE original.runner_id = $1::uuid
           AND original.source_type = 'runner_reputation_event'
           AND original.source_ref = $2
         ON CONFLICT (runner_id, source_type, source_ref) DO NOTHING`,
        [subjectRef, reversalOriginal.id],
      );
    }

    return respond({
      ok: true,
      alreadyRecorded: subjectType === "customer"
        ? Boolean(customerApplied?.alreadyRecorded)
        : !result.rows[0],
      event,
    }, result.rows[0] ? 201 : 200);
  } catch (cause) {
    console.error(
      "[SaMi admin reputation event] Save failed.",
      cause instanceof Error ? cause.message : "Unknown error",
    );
    return respond({ ok: false, error: "The reputation event could not be saved." }, 503);
  }
}
