import "server-only";

import { query } from "@/lib/db";

type PushAccountType = "customer" | "runner";

type PushInput = {
  accountType: PushAccountType;
  accountId: string;
  title: string;
  body: string;
  data: Record<string, string>;
  ttlSeconds?: number;
  channelId?: string;
  categoryId?: string;
  collapseId?: string;
  dataOnly?: boolean;
  androidDataOnly?: boolean;
  platform?: "android" | "ios";
  throwOnError?: boolean;
};

type PushDevice = {
  id: string;
  expo_push_token: string;
  device_platform: "android" | "ios";
};

type ExpoTicket = {
  status?: "ok" | "error";
  id?: string;
  message?: string;
  details?: {
    error?: string;
  };
};

type ExpoResponse = {
  data?: ExpoTicket | ExpoTicket[];
  errors?: Array<{
    code?: string;
    message?: string;
  }>;
};

const EXPO_PUSH_URL =
  "https://exp.host/--/api/v2/push/send";

const BATCH_SIZE = 100;
const MAX_ATTEMPTS = 3;

function delay(milliseconds: number) {
  return new Promise((resolve) =>
    setTimeout(resolve, milliseconds),
  );
}

async function sendBatch(
  messages: Array<Record<string, unknown>>,
): Promise<ExpoResponse | null> {
  const accessToken = process.env.EXPO_ACCESS_TOKEN?.trim();

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    let response: Response;

    try {
      response = await fetch(EXPO_PUSH_URL, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Accept-Encoding": "gzip, deflate",
          "Content-Type": "application/json",
          ...(accessToken
            ? {
                Authorization: `Bearer ${accessToken}`,
              }
            : {}),
        },
        body: JSON.stringify(messages),
        signal: AbortSignal.timeout(10000),
        cache: "no-store",
      });
    } catch (cause) {
      if (attempt + 1 >= MAX_ATTEMPTS) {
        throw cause;
      }

      await delay(500 * 2 ** attempt);
      continue;
    }

    const payload = (await response.json().catch(
      () => null,
    )) as ExpoResponse | null;

    if (!response.ok) {
      const retryable =
        response.status === 429 ||
        response.status >= 500;

      if (retryable && attempt + 1 < MAX_ATTEMPTS) {
        await delay(500 * 2 ** attempt);
        continue;
      }

      throw new Error(
        `Expo Push API rejected the request (HTTP ${response.status}).`,
      );
    }

    return payload;
  }

  return null;
}

export async function sendExpoPushToAccount(
  input: PushInput,
): Promise<void> {
  try {
    const devices = await query<PushDevice>(
      `SELECT id, expo_push_token, device_platform
       FROM public.notification_push_devices
       WHERE account_type = $1
         AND account_id = $2::uuid
         AND is_active = true
         AND ($3::text IS NULL OR device_platform = $3)
       ORDER BY last_seen_at DESC`,
      [input.accountType, input.accountId, input.platform ?? null],
    );

    if (devices.rows.length === 0) {
      console.warn("[SaMi Push] No active push device is registered.", {
        accountType: input.accountType,
      });
      if (input.throwOnError) {
        throw new Error("No active Expo push device is registered for this account.");
      }
      return;
    }

    const requestedTtl = input.ttlSeconds ?? 86400;
    const ttlSeconds = Number.isFinite(requestedTtl)
      ? Math.min(86400, Math.max(1, Math.floor(requestedTtl)))
      : 86400;

    for (
      let offset = 0;
      offset < devices.rows.length;
      offset += BATCH_SIZE
    ) {
      const batch = devices.rows.slice(
        offset,
        offset + BATCH_SIZE,
      );

      const messages = batch.map((device) => {
        const dataOnly =
          input.dataOnly === true ||
          (input.androidDataOnly === true &&
            device.device_platform === "android");

        return {
          to: device.expo_push_token,
          priority: "high",
          ttl: ttlSeconds,
          data: input.data,
          ...(input.collapseId ? { collapseId: input.collapseId } : {}),
          ...(dataOnly
            ? device.device_platform === "ios"
              ? { contentAvailable: true }
              : {}
            : {
                title: input.title.slice(0, 160),
                body: input.body.slice(0, 250),
                sound: "default",
                ...(device.device_platform === "android"
                  ? { channelId: input.channelId ?? "messages-v2" }
                  : {}),
                ...(device.device_platform === "ios" && input.categoryId
                  ? { categoryId: input.categoryId }
                  : {}),
              }),
        };
      });

      const result = await sendBatch(messages);

      const tickets = Array.isArray(result?.data)
        ? result.data
        : result?.data
          ? [result.data]
          : [];

      if (tickets.length !== batch.length) {
        console.warn(
          "[SaMi Push] Expo returned an unexpected ticket count.",
          {
            expected: batch.length,
            received: tickets.length,
            errors: result?.errors?.length ?? 0,
          },
        );
      }

      const acceptedTickets = tickets.filter((ticket) => ticket.status === "ok").length;

      // Keep the Expo ticket ID for incoming-call investigations. An OK ticket
      // confirms Expo accepted the request, not that FCM or the device received it.
      if (input.data.type === "incoming_voice_call") {
        tickets.forEach((ticket, index) => {
          if (ticket.status === "ok" && ticket.id) {
            console.info("[SaMi Push] Incoming-call Expo ticket issued; provider receipt pending.", {
              accountType: input.accountType,
              platform: batch[index]?.device_platform ?? input.platform ?? "unknown",
              callId: input.data.callId ?? null,
              deviceId: batch[index]?.id ?? null,
              ticketId: ticket.id,
            });
          }
        });
      }

      const invalidDeviceIds = tickets.reduce<string[]>((ids, ticket, index) => {
        if (
          ticket.status === "error" &&
          ticket.details?.error === "DeviceNotRegistered" &&
          batch[index]?.id
        ) {
          ids.push(batch[index]!.id);
        }
        return ids;
      }, []);

      tickets.forEach((ticket, index) => {
        if (ticket.status === "error") {
          console.warn(
            "[SaMi Push] Expo rejected a notification ticket.",
            {
              deviceId: batch[index]?.id,
              error: ticket.details?.error ?? "unknown",
              message: ticket.message ?? "No details supplied.",
            },
          );
        }
      });

      if (invalidDeviceIds.length > 0) {
        await query(
          `UPDATE public.notification_push_devices
           SET is_active = false, updated_at = now()
           WHERE id = ANY($1::uuid[])`,
          [invalidDeviceIds],
        );
      }

      // A platform is considered accepted only when at least one registered
      // device receives an OK ticket. DeviceNotRegistered for every token must
      // not be recorded as a successful invitation or call-state delivery.
      if (input.throwOnError && acceptedTickets === 0) {
        throw new Error(
          "Expo did not accept a notification for any registered device.",
        );
      }
    }
  } catch (cause) {
    // Ordinary notifications are best-effort. Critical missed-call delivery
    // opts in to error propagation so its durable queue message can retry.
    console.error(
      "[SaMi Push] Delivery failed.",
      cause instanceof Error
        ? cause.message
        : "Unknown error",
    );

    if (input.throwOnError) {
      throw cause;
    }
  }
}