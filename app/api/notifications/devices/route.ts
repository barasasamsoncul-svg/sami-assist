import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { authenticateRunner } from "@/apps/runner/server/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type AccountType = "customer" | "runner";
type DevicePlatform = "android" | "ios";

const TOKEN_PATTERN =
  /^(?:Expo|Exponent)PushToken\[[A-Za-z0-9_-]{10,200}\]$/;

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
    // This endpoint is exclusively for authenticated native apps.
    if (request.headers.get("origin")) {
      console.warn("[SaMi Push Devices] Rejected registration request with an Origin header.");
      return error("Native app access is required.", 403);
    }

    const client = request.headers.get("x-sami-client");

    let accountType: AccountType;
    let accountId: string;

    // Resolve Customer identity from the existing Customer session.
    if (client === "native") {
      const user = await getCurrentUser(request);

      if (!user || user.role !== "customer") {
        console.warn("[SaMi Push Devices] Customer registration rejected: authenticated Customer session unavailable.");
        return error("Sign in with your Customer account.", 401);
      }

      accountType = "customer";
      accountId = user.id;
    } else if (client === "runner") {
      // Resolve Runner identity from the existing Runner session.
      const auth = await authenticateRunner(request);

      if (auth.response) {
        console.warn("[SaMi Push Devices] Runner registration rejected: authenticated Runner session unavailable.");
        return auth.response;
      }

      accountType = "runner";
      accountId = auth.runner.id;
    } else {
      return error("Unsupported SaMi application.", 403);
    }

    const payload: unknown = await request.json().catch(() => null);

    if (
      !payload ||
      typeof payload !== "object" ||
      Array.isArray(payload)
    ) {
      return error("A valid notification request is required.");
    }

    const body = payload as Record<string, unknown>;

    const action =
      typeof body.action === "string" ? body.action : "";

    const token =
      typeof body.token === "string" ? body.token.trim() : "";

    if (!TOKEN_PATTERN.test(token)) {
      console.warn("[SaMi Push Devices] Registration rejected: Expo push token format was invalid.");
      return error("A valid Expo push token is required.");
    }

    // Register or refresh the authenticated account's device.
    if (action === "register") {
      const platform = body.platform;

      if (
        platform !== "android" &&
        platform !== "ios"
      ) {
        return error("A supported device platform is required.");
      }

      await query(
        `INSERT INTO public.notification_push_devices (
           account_type,
           account_id,
           expo_push_token,
           device_platform,
           is_active,
           last_seen_at,
           updated_at
         )
         VALUES ($1, $2::uuid, $3, $4, true, now(), now())
         ON CONFLICT (expo_push_token)
         DO UPDATE SET
           account_type = EXCLUDED.account_type,
           account_id = EXCLUDED.account_id,
           device_platform = EXCLUDED.device_platform,
           is_active = true,
           last_seen_at = now(),
           updated_at = now()`,
        [
          accountType,
          accountId,
          token,
          platform as DevicePlatform,
        ],
      );

      console.info("[SaMi Push Devices] Device registered.", {
        accountType,
        platform,
      });

      return success({
        success: true,
        registered: true,
      });
    }

    // Deactivate only a device belonging to the authenticated account.
    if (action === "unregister") {
      const result = await query<{ id: string }>(
        `UPDATE public.notification_push_devices
         SET
           is_active = false,
           updated_at = now()
         WHERE expo_push_token = $1
           AND account_type = $2
           AND account_id = $3::uuid
         RETURNING id`,
        [token, accountType, accountId],
      );

      return success({
        success: true,
        unregistered: result.rows.length > 0,
      });
    }

    return error("Unsupported notification action.");
  } catch (cause) {
    console.error(
      "[SaMi Push Devices] Registration failed.",
      cause instanceof Error ? cause.message : "Unknown error",
    );

    return error(
      "The notification device could not be updated.",
      503,
    );
  }
}