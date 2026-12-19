import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { databasePool as customerDatabasePool } from "@/lib/db";
import { databasePool as runnerDatabasePool } from "@/apps/runner/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

type Context = { params: Promise<{ id: string }> | { id: string } };
const isUuid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const fail = (message: string, status: number) => NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "no-store, private" } });

export async function POST(request: Request, context: Context) {
  const user = await getCurrentUser(request).catch(() => null);
  if (!user) return fail("Authentication is required.", 401);
  if (user.role !== "customer") return fail("Customer access is required.", 403);
  const { id } = await context.params;
  if (!isUuid(id)) return fail("Invalid errand identifier.", 400);

  const customer = await customerDatabasePool().query<{ status: string }>(
    "SELECT status FROM public.errands WHERE id = $1::uuid AND customer_id = $2 LIMIT 1",
    [id, user.id],
  );
  if (!customer.rows[0]) return fail("Errand not found.", 404);
  if (customer.rows[0].status !== "requested") return fail("This errand is no longer waiting for a Runner.", 409);

  const runnerClient = await runnerDatabasePool().connect();
  let transactionOpen = false;
  try {
    await runnerClient.query("BEGIN");
    transactionOpen = true;
    const jobResult = await runnerClient.query<{ id: string; status: string; accepted_runner_id: string | null }>(
      "SELECT id::text AS id, status, accepted_runner_id::text AS accepted_runner_id FROM public.runner_jobs WHERE customer_errand_ref = $1 FOR UPDATE",
      [id],
    );
    const job = jobResult.rows[0];
    if (!job) { await runnerClient.query("ROLLBACK"); transactionOpen = false; return fail("Runner dispatch is still being initialized. Refresh the waiting screen and try again.", 409); }
    if (job.status !== "offered" || job.accepted_runner_id) { await runnerClient.query("ROLLBACK"); transactionOpen = false; return fail("A Runner has already accepted or the errand is closed.", 409); }

    const state = await runnerClient.query<{ dispatch_status: string }>(
      "SELECT dispatch_status FROM public.runner_dispatch_state WHERE job_id = $1::uuid FOR UPDATE",
      [job.id],
    );
    if (state.rows[0]?.dispatch_status !== "exhausted") { await runnerClient.query("ROLLBACK"); transactionOpen = false; return fail("The five-minute Runner search has not expired yet.", 409); }

    await runnerClient.query(
      `UPDATE public.runner_job_offers
       SET offer_status = 'expired', responded_at = COALESCE(responded_at, now())
       WHERE job_id = $1::uuid AND offer_status = 'offered'`,
      [job.id],
    );
    await runnerClient.query(
      `UPDATE public.runner_dispatch_state
      SET
    dispatch_status = 'searching',
    dispatch_cycle = dispatch_cycle + 1,
    attempt_count = 0,
    current_runner_id = NULL,
    last_offer_at = NULL,
    next_attempt_at = now(),
    search_deadline_at = now() + interval '5 minutes',
    exhausted_at = NULL,
    updated_at = now()
       WHERE job_id = $1::uuid`,
      [job.id],
    );
    await runnerClient.query("COMMIT");
    transactionOpen = false;

    await customerDatabasePool().query(
      `UPDATE public.customer_runner_dispatch_outbox
       SET status = 'pending', available_at = now(), locked_until = NULL,
           last_error = NULL, updated_at = now()
       WHERE errand_id = $1::uuid`,
      [id],
    );

    const secret = process.env.CRON_SECRET?.trim();
    if (!secret) return fail("Runner dispatch cannot be restarted because the server dispatch secret is missing.", 503);
    const baseUrl = process.env.APP_URL?.trim() || new URL(request.url).origin;
    const dispatchResponse = await fetch(new URL("/api/internal/runner-dispatch", baseUrl), {
      method: "POST",
      headers: {
  "Content-Type": "application/json",
  Authorization: "Bearer " + secret,
},
      body: JSON.stringify({ errandId: id }),
      cache: "no-store",
    });
    if (!dispatchResponse.ok) {
      const detail = await dispatchResponse.text().catch(() => "");
      console.error("[SaMi customer dispatch retry] Immediate wake failed.", dispatchResponse.status, detail.slice(0, 500));
      return fail("The Runner search could not be restarted. Please try again.", 503);
    }

    return NextResponse.json({ ok: true, message: "SaMi has restarted the Runner search.", status: "searching" }, { headers: { "Cache-Control": "no-store" } });
  } catch (cause) {
    if (transactionOpen) await runnerClient.query("ROLLBACK").catch(() => undefined);
    console.error("[SaMi customer dispatch retry]", cause instanceof Error ? cause.message : "Unknown error");
    return fail("The Runner search could not be restarted.", 503);
  } finally {
    runnerClient.release();
  }
}
