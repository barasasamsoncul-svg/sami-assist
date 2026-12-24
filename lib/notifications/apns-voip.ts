import "server-only";

import { createSign } from "node:crypto";
import { connect } from "node:http2";

import { query } from "@/lib/db";

type AccountType = "customer" | "runner";

type VoipDevice = {
  id: string;
  voip_token: string;
  app_bundle_id: string;
  apns_environment: "sandbox" | "production";
};

type VoipCallPayload = {
  type:
    | "incoming_voice_call"
    | "incoming_voice_call_answered"
    | "incoming_voice_call_cancelled";
  callId: string;
  errandId: string;
  jobId: string;
  callerName: string;
  callerType: "customer" | "runner";
  calleeType: "customer" | "runner";
  watchUrl: string;
};

let cachedProviderToken = "";
let cachedProviderTokenAt = 0;

function base64Url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

function getApnsProviderToken(): string {
  const keyId = process.env.APNS_VOIP_KEY_ID?.trim();
  const teamId = process.env.APNS_VOIP_TEAM_ID?.trim();
  const privateKey = process.env.APNS_VOIP_PRIVATE_KEY
    ?.replace(/\\n/g, "\n")
    .trim();

  if (!keyId || !teamId || !privateKey) {
    throw new Error(
      "APNS_VOIP_KEY_ID, APNS_VOIP_TEAM_ID and APNS_VOIP_PRIVATE_KEY must be configured.",
    );
  }

  const now = Math.floor(Date.now() / 1000);

  if (
    cachedProviderToken &&
    now - cachedProviderTokenAt < 45 * 60
  ) {
    return cachedProviderToken;
  }

  const header = base64Url(
    JSON.stringify({ alg: "ES256", kid: keyId, typ: "JWT" }),
  );
  const claims = base64Url(
    JSON.stringify({ iss: teamId, iat: now }),
  );
  const unsigned = `${header}.${claims}`;

  const signer = createSign("SHA256");
  signer.update(unsigned);
  signer.end();

  const signature = signer.sign({
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");

  cachedProviderToken = `${unsigned}.${signature}`;
  cachedProviderTokenAt = now;

  return cachedProviderToken;
}

async function sendOne(
  device: VoipDevice,
  payload: VoipCallPayload,
  providerToken: string,
): Promise<{ status: number; reason: string }> {
  const host = device.apns_environment === "sandbox"
    ? "https://api.sandbox.push.apple.com"
    : "https://api.push.apple.com";

  const client = connect(host);

  return new Promise((resolve, reject) => {
    let settled = false;
    let status = 0;
    let responseBody = "";
    let timeout: ReturnType<typeof setTimeout>;

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      client.close();
      if (error) reject(error);
      else {
        let reason = "";
        try {
          const parsed = responseBody ? JSON.parse(responseBody) : {};
          reason = typeof parsed.reason === "string" ? parsed.reason : "";
        } catch {
          reason = "";
        }
        resolve({ status, reason });
      }
    };

    timeout = setTimeout(() => {
      finish(new Error("Apple Push Notification request timed out."));
    }, 8000);

    client.once("error", (cause) => {
      finish(cause instanceof Error ? cause : new Error("APNs connection failed."));
    });

    const request = client.request({
      ":method": "POST",
      ":path": `/3/device/${device.voip_token}`,
      authorization: `bearer ${providerToken}`,
      "apns-topic": `${device.app_bundle_id}.voip`,
      "apns-push-type": "voip",
      "apns-priority": "10",
      // Incoming calls are time-sensitive. Never deliver a stale invitation later.
      "apns-expiration": "0",
      "content-type": "application/json",
    });

    request.setEncoding("utf8");
    request.on("response", (headers) => {
      status = Number(headers[":status"] || 0);
    });
    request.on("data", (chunk: string) => {
      responseBody += chunk;
    });
    request.once("end", () => finish());
    request.once("error", (cause) => {
      finish(cause instanceof Error ? cause : new Error("APNs request failed."));
    });

    request.end(
      JSON.stringify({
        aps: { "content-available": 1 },
        ...payload,
      }),
    );
  });
}

export async function sendApnsVoipCallToAccount(input: {
  accountType: AccountType;
  accountId: string;
  payload: VoipCallPayload;
  throwOnError?: boolean;
}): Promise<void> {
  try {
    const devices = await query<VoipDevice>(
      `SELECT id, voip_token, app_bundle_id, apns_environment
       FROM public.voip_push_devices
       WHERE account_type = $1
         AND account_id = $2::uuid
         AND is_active = true
       ORDER BY last_seen_at DESC`,
      [input.accountType, input.accountId],
    );

    if (devices.rows.length === 0) {
      if (input.throwOnError) {
        throw new Error("No active APNs VoIP device is registered for this account.");
      }
      return;
    }

    const providerToken = getApnsProviderToken();
    const deliveryFailures: string[] = [];
    let acceptedDevices = 0;

    for (const device of devices.rows) {
      let result: { status: number; reason: string } | null = null;
      let lastError: unknown;

      for (let attempt = 0; attempt < 3; attempt += 1) {
        result = null;
        lastError = undefined;

        try {
          const response = await sendOne(device, input.payload, providerToken);
          result = response;

          if (
            (response.status === 429 || response.status >= 500) &&
            attempt < 2
          ) {
            result = null;
            await new Promise((resolve) =>
              setTimeout(resolve, 300 * (attempt + 1)),
            );
            continue;
          }

          break;
        } catch (cause) {
          lastError = cause;
          if (attempt < 2) {
            await new Promise((resolve) =>
              setTimeout(resolve, 300 * (attempt + 1)),
            );
          }
        }
      }

      if (lastError && !result) {
        const message = lastError instanceof Error
          ? lastError.message
          : "Unknown APNs delivery error";
        console.error("[SaMi APNs VoIP] Delivery failed.", message);
        deliveryFailures.push(message);
        continue;
      }

      if (!result) continue;

      if (result.status === 410 || result.reason === "Unregistered") {
        await query(
          `UPDATE public.voip_push_devices
           SET is_active = false, updated_at = now()
           WHERE id = $1::uuid`,
          [device.id],
        );
        continue;
      }

      if (result.status >= 200 && result.status < 300) {
        acceptedDevices += 1;
        continue;
      }

      if (result.status < 200 || result.status >= 300) {
        const message = `APNs rejected the call invitation (HTTP ${result.status}: ${result.reason || "unknown"}).`;
        console.error("[SaMi APNs VoIP] Apple rejected a call invitation.", {
          status: result.status,
          reason: result.reason || "Unknown APNs response",
          accountType: input.accountType,
        });
        deliveryFailures.push(message);
      }
    }

    // A platform delivery is only accepted if at least one APNs device
    // returned 2xx. Expired / unregistered tokens cannot count as delivery.
    if (input.throwOnError && acceptedDevices === 0) {
      throw new Error(
        deliveryFailures.join("; ").slice(0, 1000) ||
        "APNs did not accept a notification for any registered device.",
      );
    }
  } catch (cause) {
    console.error(
      "[SaMi APNs VoIP] Call invitation could not be sent.",
      cause instanceof Error ? cause.message : "Unknown error",
    );
    if (input.throwOnError) throw cause;
  }
}
