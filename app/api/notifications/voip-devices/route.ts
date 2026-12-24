import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { authenticateRunner } from "@/apps/runner/server/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type AccountType = "customer" | "runner";
type ApnsEnvironment = "sandbox" | "production";

const TOKEN_PATTERN = /^[A-Fa-f0-9]{64,512}$/;

function error(message: string, status = 400) {
  return NextResponse.json(
    { error: message },
    {
      status,
      headers: { "Cache-Control": "no-store, private" },
    },
  );
}

function success(data: Record<string, unknown>) {
  return NextResponse.json(data, {
    headers: { "Cache-Control": "no-store, private" },
  });
}

export async function POST(request: Request) {
  try {
    if (request.headers.get("origin")) {
      return error("Native app access is required.", 403);
    }

    const client = request.headers.get("x-sami-client");
    let accountType: AccountType;
    let accountId: string;
    let bundleId: string;

    if (client === "native") {
      const user = await getCurrentUser(request);

      if (!user || user.role !== "customer") {
        return error("Sign in with your Customer account.", 401);
      }

      accountType = "customer";
      accountId = user.id;
      bundleId = "com.sami.errands";
    } else if (client === "runner") {
      const auth = await authenticateRunner(request);

      if (auth.response) return auth.response;

      accountType = "runner";
      accountId = auth.runner.id;
      bundleId = "com.sami.runner";
    } else {
      return error("Unsupported SaMi application.", 403);
    }

    const payload: unknown = await request.json().catch(() => null);

    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return error("A valid VoIP device request is required.");
    }

    const body = payload as Record<string, unknown>;
    const action = typeof body.action === "string" ? body.action : "";
    const token = typeof body.token === "string" ? body.token.trim() : "";

    if (!TOKEN_PATTERN.test(token)) {
      return error("A valid iOS VoIP device token is required.");
    }

    if (action === "register") {
      const environment = body.environment;

      if (environment !== "sandbox" && environment !== "production") {
        return error("A valid Apple Push Notification environment is required.");
      }

      await query(
        `INSERT INTO public.voip_push_devices (
           account_type,
           account_id,
           voip_token,
           app_bundle_id,
           apns_environment,
           is_active,
           last_seen_at,
           updated_at
         )
         VALUES ($1, $2::uuid, $3, $4, $5, true, now(), now())
         ON CONFLICT (voip_token)
         DO UPDATE SET
           account_type = EXCLUDED.account_type,
           account_id = EXCLUDED.account_id,
           app_bundle_id = EXCLUDED.app_bundle_id,
           apns_environment = EXCLUDED.apns_environment,
           is_active = true,
           last_seen_at = now(),
           updated_at = now()`,
        [accountType, accountId, token, bundleId, environment as ApnsEnvironment],
      );

      return success({
        success: true,
        registered: true,
        bundleId,
      });
    }

    if (action === "unregister") {
      const result = await query<{ id: string }>(
        `UPDATE public.voip_push_devices
         SET is_active = false, updated_at = now()
         WHERE voip_token = $1
           AND account_type = $2
           AND account_id = $3::uuid
           AND app_bundle_id = $4
           AND is_active = true
         RETURNING id`,
        [token, accountType, accountId, bundleId],
      );

      return success({
        success: true,
        unregistered: result.rows.length > 0,
      });
    }

    return error("Unsupported VoIP device action.");
  } catch (cause) {
    console.error(
      "[SaMi VoIP Devices] Device registration failed.",
      cause instanceof Error ? cause.message : "Unknown error",
    );

    return error("The iOS calling device could not be updated.", 503);
  }
}
