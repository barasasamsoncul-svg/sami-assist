import { NextResponse } from "next/server";

import { authenticateAdmin, isSameOrigin } from "@/apps/admin/server/auth";
import { databasePool, query } from "@/lib/db";
import { createR2ReadUrl } from "@/lib/storage/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type SubmissionRow = {
  id: string;
  customer_id: string;
  full_name: string;
  email: string;
  phone: string | null;
  identity_type: string;
  document_front_key: string;
  document_back_key: string | null;
  status: string;
  rejection_reason: string | null;
  submitted_at: Date | string;
  reviewed_at: Date | string | null;
  reviewed_by: string | null;
};

function error(message: string, status = 400) {
  return NextResponse.json(
    { ok: false, error: message },
    { status, headers: { "Cache-Control": "no-store, private" } },
  );
}

function success(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(
    { ok: true, ...body },
    { status, headers: { "Cache-Control": "no-store, private" } },
  );
}

async function findSubmission(id: string) {
  return query<SubmissionRow>(
    [
      "SELECT s.id, s.customer_id, u.full_name, u.email, u.phone,",
      "s.identity_type, s.document_front_key, s.document_back_key,",
      "s.status, s.rejection_reason, s.submitted_at, s.reviewed_at, s.reviewed_by",
      "FROM public.customer_identity_submissions AS s",
      "INNER JOIN public.users AS u ON u.id = s.customer_id",
      "WHERE s.id = $1 LIMIT 1",
    ].join(" "),
    [id],
  );
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await authenticateAdmin(request);
  if (auth.response) return auth.response;

  const { id } = await context.params;
  if (!UUID_PATTERN.test(id)) return error("A valid identity submission ID is required.");

  try {
    const result = await findSubmission(id);
    const row = result.rows[0];
    if (!row) return error("Customer identity submission was not found.", 404);

    const expectedPrefix = "customers/" + row.customer_id + "/identity/";
    if (
      !row.document_front_key.startsWith(expectedPrefix) ||
      (row.document_back_key && !row.document_back_key.startsWith(expectedPrefix)) ||
      row.document_front_key.includes("..") ||
      (row.document_back_key && row.document_back_key.includes(".."))
    ) {
      console.error("[SaMi Admin customer identity] Invalid document storage key.", { submissionId: id });
      return error("The stored identity document reference is invalid.", 500);
    }

    const [frontUrl, backUrl] = await Promise.all([
      createR2ReadUrl(row.document_front_key),
      row.document_back_key ? createR2ReadUrl(row.document_back_key) : Promise.resolve(null),
    ]);

    return success({
      submission: {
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
        reviewedBy: row.reviewed_by,
        frontImageUrl: frontUrl,
        backImageUrl: backUrl,
        imageUrlExpiresInSeconds: 3600,
      },
    });
  } catch (cause) {
    console.error(
      "[SaMi Admin customer identity] Detail lookup failed.",
      cause instanceof Error ? cause.message : "unknown error",
    );
    return error("Customer identity documents could not be loaded.", 503);
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  if (!isSameOrigin(request)) return error("Cross-origin review requests are not allowed.", 403);

  const auth = await authenticateAdmin(request);
  if (auth.response) return auth.response;

  const { id } = await context.params;
  if (!UUID_PATTERN.test(id)) return error("A valid identity submission ID is required.");

  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return error("Invalid identity review decision.");
  }

  const payload = body as Record<string, unknown>;
  const decision = payload.decision;
  if (
    decision !== "approved" &&
    decision !== "rejected" &&
    decision !== "resubmission_required"
  ) {
    return error("Choose approve, reject or request resubmission.");
  }

  const reason = typeof payload.reason === "string"
    ? payload.reason.trim().slice(0, 1000)
    : "";
  if (decision !== "approved" && reason.length < 10) {
    return error("Provide a clear reason of at least 10 characters.");
  }

  const client = await databasePool().connect();
  try {
    await client.query("BEGIN");

    const locked = await client.query<{
      id: string;
      customer_id: string;
      status: string;
    }>(
      [
        "SELECT id, customer_id, status",
        "FROM public.customer_identity_submissions",
        "WHERE id = $1 LIMIT 1 FOR UPDATE",
      ].join(" "),
      [id],
    );

    const submission = locked.rows[0];
    if (!submission) {
      await client.query("ROLLBACK");
      return error("Customer identity submission was not found.", 404);
    }
    if (submission.status !== "pending") {
      await client.query("ROLLBACK");
      return error("Only pending identity submissions can be reviewed.", 409);
    }

    await client.query(
      [
        "INSERT INTO public.customer_identity_reviews",
        "(submission_id, customer_id, admin_user_id, previous_status, new_status, reason)",
        "VALUES ($1, $2, $3, $4, $5, $6)",
      ].join(" "),
      [
        id,
        submission.customer_id,
        auth.user.id,
        submission.status,
        decision,
        decision === "approved" ? null : reason,
      ],
    );

    await client.query(
      [
        "UPDATE public.customer_identity_submissions",
        "SET status = $2, rejection_reason = $3, reviewed_at = now(), reviewed_by = $4, updated_at = now()",
        "WHERE id = $1",
      ].join(" "),
      [id, decision, decision === "approved" ? null : reason, auth.user.id],
    );

    await client.query("COMMIT");
    return success({
      message: decision === "approved"
        ? "Customer identity verified."
        : decision === "rejected"
          ? "Customer identity rejected. The Customer may submit a new identity document."
          : "Resubmission requested. The Customer can upload corrected identity documents.",
    });
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error(
      "[SaMi Admin customer identity] Review failed.",
      cause instanceof Error ? cause.message : "unknown error",
    );
    return error("Customer identity review could not be completed.", 503);
  } finally {
    client.release();
  }
}
