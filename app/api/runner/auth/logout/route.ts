
import { createHash } from "node:crypto";
import { NextResponse } from "next/server";

import { query } from "@/apps/runner/server/db";
import { query as customerQuery } from "@/lib/db";
import { errorResponse } from "@/apps/runner/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function hashToken(token: string): string {
  return createHash("sha256")
    .update(token, "utf8")
    .digest("hex");
}

export async function POST(request: Request) {
  const isNative =
    request.headers.get("x-sami-client") === "runner" &&
    !request.headers.get("origin");

  if (!isNative) {
    return errorResponse(
      "Runner sign out is available through the SaMi Runner app.",
      403,
    );
  }

  const authorization =
    request.headers.get("authorization") || "";

  const match =
    /^Bearer\s+([A-Za-z0-9_-]{40,128})$/i.exec(
      authorization,
    );

  if (!match) {
    return errorResponse(
      "No valid Runner session was supplied.",
      401,
    );
  }

  try {
    const tokenDigest = hashToken(match[1]);

    // Resolve this exact session before touching its device registration.
    const session = await query<{ runner_id: string }>(
      `SELECT runner_id
       FROM public.runner_sessions
       WHERE token_hash = $1
         AND revoked_at IS NULL
         AND expires_at > now()
       LIMIT 1`,
      [tokenDigest],
    );

    const runnerId = session.rows[0]?.runner_id;
    if (!runnerId) {
      return errorResponse(
        "This Runner session is no longer active. Sign in again.",
        401,
      );
    }

    const payload: unknown = await request.json().catch(() => null);
    const expoPushToken =
      payload !== null &&
      typeof payload === "object" &&
      !Array.isArray(payload) &&
      "expoPushToken" in payload &&
      typeof payload.expoPushToken === "string"
        ? payload.expoPushToken.trim()
        : "";

    let pushDeviceDeactivated = false;

    if (expoPushToken) {
      const validPushToken =
        /^(?:Expo|Exponent)PushToken\[[A-Za-z0-9_-]{10,200}\]$/.test(
          expoPushToken,
        );

      if (!validPushToken) {
        return errorResponse(
          "The Runner notification device could not be verified.",
          400,
        );
      }

      // This table is in the Customer database. The account scope makes it
      // impossible for a Runner session to deactivate another account's token.
      const deactivated = await customerQuery<{ id: string }>(
        `UPDATE public.notification_push_devices
         SET is_active = false, updated_at = now()
         WHERE expo_push_token = $1
           AND account_type = 'runner'
           AND account_id = $2::uuid
           AND is_active = true
         RETURNING id`,
        [expoPushToken, runnerId],
      );

      pushDeviceDeactivated = deactivated.rows.length > 0;
    }

    const voipPushToken =
      payload !== null &&
      typeof payload === "object" &&
      !Array.isArray(payload) &&
      "voipPushToken" in payload &&
      typeof payload.voipPushToken === "string"
        ? payload.voipPushToken.trim()
        : "";
    const voipEnvironment =
      payload !== null &&
      typeof payload === "object" &&
      !Array.isArray(payload) &&
      "voipEnvironment" in payload &&
      (payload.voipEnvironment === "sandbox" || payload.voipEnvironment === "production")
        ? payload.voipEnvironment
        : null;

    let voipDeviceDeactivated = false;

    if (voipPushToken) {
      if (!/^[A-Fa-f0-9]{64,512}$/.test(voipPushToken) || !voipEnvironment) {
        return errorResponse(
          "The Runner calling device could not be verified.",
          400,
        );
      }

      const deactivatedVoip = await customerQuery<{ id: string }>(
        `UPDATE public.voip_push_devices
         SET is_active = false, updated_at = now()
         WHERE voip_token = $1
           AND account_type = 'runner'
           AND account_id = $2::uuid
           AND app_bundle_id = 'com.sami.runner'
           AND apns_environment = $3
           AND is_active = true
         RETURNING id`,
        [voipPushToken, runnerId, voipEnvironment],
      );

      voipDeviceDeactivated = deactivatedVoip.rows.length > 0;
    }

    // Revoke only the session represented by this token. Do not revoke
    // other devices belonging to the Runner.
    await query(
      `UPDATE public.runner_sessions
       SET revoked_at = now()
       WHERE token_hash = $1
         AND runner_id = $2::uuid
         AND revoked_at IS NULL`,
      [tokenDigest, runnerId],
    );

    return NextResponse.json(
      {
        ok: true,
        pushDeviceDeactivated,
        voipDeviceDeactivated,
        message: "You have been signed out.",
      },
      {
        headers: {
          "Cache-Control": "no-store, private",
        },
      },
    );
  } catch (cause) {
    console.error(
      "[SaMi Runner logout] Session revocation failed.",
      cause instanceof Error
        ? cause.message
        : "unknown error",
    );

    return errorResponse(
      "Your Runner session could not be revoked. Please try again.",
      503,
    );
  }
}
