import { NextResponse } from "next/server";
import { createHash, randomBytes } from "node:crypto";

import { getCurrentUser } from "@/lib/auth";
import { databasePool } from "@/lib/db";
import { databasePool as runnerDatabasePool } from "@/apps/runner/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

type RouteContext = {
  params: Promise<{ id: string }> | { id: string };
};

type ErrandRow = {
  id: string;
  status: string;
  destination_latitude: number | string | null;
  destination_longitude: number | string | null;
};

const ACTIVE_ERRAND_STATUSES = [
  "assigned",
  "accepted",
  "in_progress",
  "completion_submitted",
] as const;

function respond(message: string, status: number) {
  return NextResponse.json(
    { error: message },
    { status, headers: { "Cache-Control": "no-store, private" } },
  );
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function validCoordinate(value: unknown, min: number, max: number): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

async function resolveErrandId(context: RouteContext): Promise<string | null> {
  const params = await context.params;
  return isUuid(params?.id) ? params.id : null;
}

async function hasAcceptedRunner(errandId: string): Promise<boolean> {
  const result = await runnerDatabasePool().query<{ id: string }>(
    `SELECT j.id::text AS id
     FROM public.runner_jobs AS j
     WHERE j.customer_errand_ref = $1
       AND j.source_projection->>'source' = 'automatic_dispatch'
       AND j.status IN ('accepted', 'in_progress')
       AND j.accepted_runner_id IS NOT NULL
     ORDER BY j.accepted_at DESC NULLS LAST
     LIMIT 1`,
    [errandId],
  );
  return Boolean(result.rows[0]);
}

export async function GET(request: Request, context: RouteContext) {
  const user = await getCurrentUser(request).catch(() => null);
  if (!user || user.role !== "customer") {
    return respond("Sign in with your Customer account to manage live sharing.", 401);
  }

  const errandId = await resolveErrandId(context);
  if (!errandId) return respond("A valid errand is required.", 400);

  const result = await databasePool().query<{ active: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM public.errand_live_share_links AS s
       INNER JOIN public.errands AS e ON e.id = s.errand_id
       WHERE s.errand_id = $1::uuid
         AND s.created_by = $2::uuid
         AND s.revoked_at IS NULL
         AND s.expires_at > now()
         AND e.customer_id = $2::uuid
         AND e.status = ANY($3::text[])
     ) AS active`,
    [errandId, user.id, [...ACTIVE_ERRAND_STATUSES]],
  );

  return NextResponse.json(
    { active: result.rows[0]?.active === true },
    { headers: { "Cache-Control": "no-store, private" } },
  );
}

export async function POST(request: Request, context: RouteContext) {
  const user = await getCurrentUser(request).catch(() => null);
  if (!user || user.role !== "customer") {
    return respond("Sign in with your Customer account to share this ride.", 401);
  }

  const errandId = await resolveErrandId(context);
  if (!errandId) return respond("A valid errand is required.", 400);

  const client = await databasePool().connect();
  try {
    await client.query("BEGIN");

    const selected = await client.query<ErrandRow>(
      `SELECT
         e.id::text AS id,
         e.status,
         e.destination_latitude,
         e.destination_longitude
       FROM public.errands AS e
       WHERE e.id = $1::uuid
         AND e.customer_id = $2::uuid
       FOR UPDATE`,
      [errandId, user.id],
    );

    const errand = selected.rows[0];
    if (!errand) {
      await client.query("ROLLBACK");
      return respond("Errand not found.", 404);
    }

    if (!ACTIVE_ERRAND_STATUSES.includes(errand.status as typeof ACTIVE_ERRAND_STATUSES[number])) {
      await client.query("ROLLBACK");
      return respond("Live sharing is available only while the ride is active.", 409);
    }

    const latitude = validCoordinate(errand.destination_latitude, -90, 90);
    const longitude = validCoordinate(errand.destination_longitude, -180, 180);
    if (latitude === null || longitude === null) {
      await client.query("ROLLBACK");
      return respond("A valid final destination must be saved before sharing.", 409);
    }

    if (!(await hasAcceptedRunner(errand.id))) {
      await client.query("ROLLBACK");
      return respond("Live sharing becomes available after a Runner accepts the ride.", 409);
    }

    const rate = await client.query<{ count: number }>(
      `SELECT count(*)::integer AS count
       FROM public.errand_live_share_links
       WHERE errand_id = $1::uuid
         AND created_by = $2::uuid
         AND created_at > now() - interval '10 minutes'`,
      [errand.id, user.id],
    );
    if ((rate.rows[0]?.count ?? 0) >= 8) {
      await client.query("ROLLBACK");
      return respond("Too many share links were created. Please try again in a few minutes.", 429);
    }

    // Only the SHA-256 digest is stored. Creating a new link invalidates
    // every earlier link for this errand.
    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");

    await client.query(
      `UPDATE public.errand_live_share_links
       SET revoked_at = now()
       WHERE errand_id = $1::uuid
         AND created_by = $2::uuid
         AND revoked_at IS NULL`,
      [errand.id, user.id],
    );

    const inserted = await client.query<{ expires_at: string }>(
      `INSERT INTO public.errand_live_share_links
         (errand_id, created_by, token_hash, expires_at)
       VALUES ($1::uuid, $2::uuid, $3, now() + interval '24 hours')
       RETURNING expires_at::text AS expires_at`,
      [errand.id, user.id, tokenHash],
    );

    await client.query("COMMIT");

    const origin = new URL(
      process.env.NEXT_PUBLIC_APP_URL || new URL(request.url).origin,
    ).origin;
    const shareUrl = new URL(`/shared-ride/${token}`, origin).toString();

    return NextResponse.json(
      { shareUrl, expiresAt: inserted.rows[0]?.expires_at ?? null },
      { headers: { "Cache-Control": "no-store, private" } },
    );
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error(
      "[Customer live share link]",
      cause instanceof Error ? cause.message : "Unknown error.",
    );
    return respond("Could not create the live tracking link.", 503);
  } finally {
    client.release();
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const user = await getCurrentUser(request).catch(() => null);
  if (!user || user.role !== "customer") {
    return respond("Sign in with your Customer account to stop live sharing.", 401);
  }

  const errandId = await resolveErrandId(context);
  if (!errandId) return respond("A valid errand is required.", 400);

  await databasePool().query(
    `UPDATE public.errand_live_share_links AS s
     SET revoked_at = now()
     FROM public.errands AS e
     WHERE s.errand_id = $1::uuid
       AND s.created_by = $2::uuid
       AND s.revoked_at IS NULL
       AND e.id = s.errand_id
       AND e.customer_id = $2::uuid`,
    [errandId, user.id],
  );

  return NextResponse.json(
    { revoked: true },
    { headers: { "Cache-Control": "no-store, private" } },
  );
}
