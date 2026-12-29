import { NextResponse } from "next/server";
import { authenticateAdmin, isSameOrigin } from "@/apps/admin/server/auth";
import { databasePool, query as runnerQuery } from "@/apps/runner/server/db";
import { validateVerifiedIssueReputationPolicies } from "@/apps/runner/server/verified-issue-reputation-policy.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const response = (body: object, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store, private" } });

const POLICY_SELECT = `SELECT severity, deduction_amount, is_active, updated_at::text AS updated_at
  FROM public.runner_verified_issue_reputation_policy
  ORDER BY CASE severity WHEN 'minor' THEN 1 WHEN 'moderate' THEN 2
    WHEN 'serious' THEN 3 WHEN 'critical' THEN 4 ELSE 5 END`;

export async function GET(request: Request) {
  const auth = await authenticateAdmin(request);
  if (auth.response) return auth.response;
  try {
    const result = await runnerQuery(POLICY_SELECT);
    return response({ ok: true, policies: result.rows });
  } catch (cause) {
    console.error("[SaMi Admin verified-issue policy] Load failed.", cause);
    return response({
      ok: false,
      error: "Verified-issue deduction settings are unavailable. Apply the Runner reputation-policy migration and try again.",
    }, 503);
  }
}

export async function PATCH(request: Request) {
  if (!isSameOrigin(request)) return response({ ok: false, error: "Invalid request origin." }, 403);
  const auth = await authenticateAdmin(request);
  if (auth.response) return auth.response;

  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return response({ ok: false, error: "Verified-issue deduction settings are required." }, 400);
  }
  const policies = (body as Record<string, unknown>).policies;
  const validationError = validateVerifiedIssueReputationPolicies(policies);
  if (validationError) return response({ ok: false, error: validationError }, 400);

  const client = await databasePool().connect();
  try {
    await client.query("BEGIN");
    for (const item of policies as Array<{severity:string;deductionAmount:number;isActive:boolean}>) {
      await client.query(
        `INSERT INTO public.runner_verified_issue_reputation_policy
           (severity, deduction_amount, is_active, updated_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (severity) DO UPDATE SET
           deduction_amount = EXCLUDED.deduction_amount,
           is_active = EXCLUDED.is_active,
           updated_at = now()`,
        [item.severity, item.deductionAmount, item.isActive],
      );
    }
    await client.query("COMMIT");
    const saved = await client.query(POLICY_SELECT);
    return response({ ok: true, policies: saved.rows, message: "Verified-issue deduction settings saved." });
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    console.error("[SaMi Admin verified-issue policy] Save failed.", cause);
    return response({ ok: false, error: "Verified-issue deduction settings could not be saved." }, 503);
  } finally {
    client.release();
  }
}
