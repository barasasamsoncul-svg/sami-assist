import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";

import { databasePool, query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ id: string }> | { id: string };
};

const ERRAND_CATEGORIES = [
  "errand",
  "payment",
  "technical",
  "other",
] as const;

type SupportCategory = (typeof ERRAND_CATEGORIES)[number];

const OPENING_MESSAGE =
  "Hi, tell me a little more about what happened so I can help.";

function error(message: string, status = 400) {
  return NextResponse.json(
    { error: message },
    {
      status,
      headers: {
        "Cache-Control": "no-store, private",
      },
    },
  );
}

function isNativeClient(request: Request) {
  return (
    request.headers.get("x-sami-client") === "native" &&
    !request.headers.get("origin")
  );
}

function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function isRecord(
  value: unknown,
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function createPublicCode() {
  const date = new Date()
    .toISOString()
    .slice(0, 10)
    .replaceAll("-", "");

  const suffix = randomBytes(3)
    .toString("hex")
    .toUpperCase();

  return `SUP-${date}-${suffix}`;
}

/* =========================================================
   CUSTOMER ERRAND-HELP CONVERSATION

   GET:
     Returns the existing conversation for this completed
     errand, if one exists.

   POST:
     Creates or reuses the conversation and saves the
     customer's first message.

   Later messages use the existing ticket message endpoint.
========================================================= */

export async function GET(
  request: Request,
  context: RouteContext,
) {
  const user = await getCurrentUser(request).catch(() => null);

  if (!user) {
    return error("Sign in to continue.", 401);
  }

  if (user.role !== "customer") {
    return error("Customer access is required.", 403);
  }

  if (!isNativeClient(request)) {
    return error(
      "Errand support must be accessed through the SaMi Customer app.",
      403,
    );
  }

  const { id } = await context.params;

  if (!isUuid(id)) {
    return error("Invalid errand reference.");
  }

  try {
    const errandResult = await query(
      `SELECT id, status
       FROM public.errands
       WHERE id = $1::uuid
         AND customer_id = $2::uuid
       LIMIT 1`,
      [id, user.id],
    );

    const errand = errandResult.rows[0];

    if (!errand) {
      return error("Errand not found.", 404);
    }

    if (errand.status !== "completed") {
      return error(
        "Errand support is available only after completion.",
        409,
      );
    }

    const ticketResult = await query(
      `SELECT
         id,
         public_code,
         related_errand_id,
         category,
         subject,
         status,
         created_at,
         updated_at
       FROM public.support_tickets
       WHERE customer_id = $1::uuid
         AND related_errand_id = $2::uuid
         AND subject LIKE 'Errand help:%'
       ORDER BY updated_at DESC, created_at DESC
       LIMIT 1`,
      [user.id, id],
    );

    const ticket = ticketResult.rows[0] ?? null;

    if (!ticket) {
      return NextResponse.json(
        {
          ticket: null,
          messages: [],
        },
        {
          headers: {
            "Cache-Control": "no-store, private",
          },
        },
      );
    }

    const messagesResult = await query(
      `SELECT
         m.id::text AS id,
         m.ticket_id::text AS ticket_id,
         m.sender_role,
         CASE
           WHEN m.sender_role = 'admin' THEN 'SaMi Support'
           ELSE 'You'
         END AS sender_name,
         m.message,
         m.created_at
       FROM public.support_ticket_messages AS m
       WHERE m.ticket_id = $1::uuid
         AND m.is_internal = false
       ORDER BY m.created_at ASC, m.id ASC`,
      [ticket.id],
    );

    return NextResponse.json(
      {
        ticket,
        messages: messagesResult.rows,
      },
      {
        headers: {
          "Cache-Control": "no-store, private",
        },
      },
    );
  } catch (cause) {
    console.error(
      "[SaMi errand help] Conversation load failed.",
      cause instanceof Error ? cause.message : "Unknown error",
    );

    return error(
      "The errand conversation could not be loaded.",
      503,
    );
  }
}

/* =========================================================
   FIRST MESSAGE

   A single support conversation is reused for each errand.
   The database transaction and advisory lock prevent two
   simultaneous first-message requests creating two tickets.
========================================================= */

export async function POST(
  request: Request,
  context: RouteContext,
) {
  const user = await getCurrentUser(request).catch(() => null);

  if (!user) {
    return error("Sign in to send a support message.", 401);
  }

  if (user.role !== "customer") {
    return error("Customer access is required.", 403);
  }

  if (!isNativeClient(request)) {
    return error(
      "Errand support messages must be sent through the SaMi Customer app.",
      403,
    );
  }

  const { id } = await context.params;

  if (!isUuid(id)) {
    return error("Invalid errand reference.");
  }

  const body: unknown = await request.json().catch(() => null);

  if (!isRecord(body)) {
    return error("A support message is required.");
  }

  const message =
    typeof body.message === "string"
      ? body.message.trim()
      : "";

  if (!message) {
    return error("Enter a message before sending.");
  }

  if (message.length > 4000) {
    return error("Messages cannot exceed 4,000 characters.");
  }

  const requestedCategory =
    typeof body.category === "string"
      ? body.category.trim()
      : "errand";

  if (
    !ERRAND_CATEGORIES.includes(
      requestedCategory as SupportCategory,
    )
  ) {
    return error("Invalid errand support category.");
  }

  const category =
    requestedCategory as SupportCategory;

  const client = await databasePool().connect();

  try {
    await client.query("BEGIN");

    // Serialize first-message requests for the same errand.
    await client.query(
      `SELECT pg_advisory_xact_lock(
         hashtextextended($1::text, 0)
       )`,
      [id],
    );

    // Lock the owned errand while validating its status.
    const errandResult = await client.query(
      `SELECT
         id::text AS id,
         public_code,
         status
       FROM public.errands
       WHERE id = $1::uuid
         AND customer_id = $2::uuid
       FOR UPDATE`,
      [id, user.id],
    );

    const errand = errandResult.rows[0];

    if (!errand) {
      await client.query("ROLLBACK");

      return error("Errand not found.", 404);
    }

    if (errand.status !== "completed") {
      await client.query("ROLLBACK");

      return error(
        "Errand support is available only after completion.",
        409,
      );
    }

    // Reuse the latest errand-help conversation, including
    // conversations originally opened through the older
    // errand-help flow.
    const existingResult = await client.query(
      `SELECT
         id::text AS id,
         public_code,
         related_errand_id::text AS related_errand_id,
         category,
         subject,
         status,
         created_at,
         updated_at
       FROM public.support_tickets
       WHERE customer_id = $1::uuid
         AND related_errand_id = $2::uuid
         AND subject LIKE 'Errand help:%'
       ORDER BY updated_at DESC, created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [user.id, id],
    );

    let ticket = existingResult.rows[0] ?? null;
    let openingMessage = null;

    const isExistingConversation = Boolean(ticket);

    if (!ticket) {
      const subject =
        `Errand help: ${errand.public_code || "Completed errand"}`;

      const createdTicket = await client.query(
        `INSERT INTO public.support_tickets (
           public_code,
           customer_id,
           related_errand_id,
           category,
           subject
         )
         VALUES ($1, $2::uuid, $3::uuid, $4, $5)
         RETURNING
           id::text AS id,
           public_code,
           related_errand_id::text AS related_errand_id,
           category,
           subject,
           status,
           created_at,
           updated_at`,
        [
          createPublicCode(),
          user.id,
          id,
          category,
          subject,
        ],
      );

      ticket = createdTicket.rows[0];

      // Persist the SaMi greeting before the customer's first
      // message so the stored conversation has natural order.
      const greetingResult = await client.query(
        `INSERT INTO public.support_ticket_messages (
           ticket_id,
           sender_id,
           sender_role,
           message,
           is_internal
         )
         VALUES ($1::uuid, NULL, 'admin', $2, false)
         RETURNING
           id::text AS id,
           ticket_id::text AS ticket_id,
           sender_role,
           message,
           created_at`,
        [ticket.id, OPENING_MESSAGE],
      );

      openingMessage = greetingResult.rows[0];
    }

    const firstMessageResult = await client.query(
      `INSERT INTO public.support_ticket_messages (
         ticket_id,
         sender_id,
         sender_role,
         message,
         is_internal
       )
       VALUES ($1::uuid, $2::uuid, 'customer', $3, false)
       RETURNING
         id::text AS id,
         ticket_id::text AS ticket_id,
         sender_role,
         message,
         created_at`,
      [ticket.id, user.id, message],
    );

    const updatedTicketResult = await client.query(
      `UPDATE public.support_tickets
       SET
         status = CASE
           WHEN $2::boolean THEN 'in_progress'
           ELSE status
         END,
         updated_at = now(),
         resolved_at = CASE
           WHEN $2::boolean THEN NULL
           ELSE resolved_at
         END
       WHERE id = $1::uuid
       RETURNING
         id::text AS id,
         public_code,
         related_errand_id::text AS related_errand_id,
         category,
         subject,
         status,
         created_at,
         updated_at`,
      [ticket.id, isExistingConversation],
    );

    await client.query("COMMIT");

    return NextResponse.json(
      {
        ticket: updatedTicketResult.rows[0],
        openingMessage,
        firstMessage: firstMessageResult.rows[0],
      },
      {
        status: 201,
        headers: {
          "Cache-Control": "no-store, private",
        },
      },
    );
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);

    console.error(
      "[SaMi errand help] First message failed.",
      cause instanceof Error ? cause.message : "Unknown error",
    );

    return error(
      "Your message could not be sent. Please try again.",
      503,
    );
  } finally {
    client.release();
  }
}