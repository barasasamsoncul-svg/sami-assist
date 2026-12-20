
import "server-only";

type CloudflareIceServer = {
  urls: string | string[];
  username?: string;
  credential?: string;
};

function isRecord(
  value: unknown,
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function isCloudflareIceServer(
  value: unknown,
): value is CloudflareIceServer {
  if (!isRecord(value)) return false;

  const urls = value.urls;

  const validUrls =
    (typeof urls === "string" && urls.trim().length > 0) ||
    (
      Array.isArray(urls) &&
      urls.length > 0 &&
      urls.every(
        (url) => typeof url === "string" && url.trim().length > 0,
      )
    );

  const validUsername =
    value.username === undefined ||
    typeof value.username === "string";

  const validCredential =
    value.credential === undefined ||
    typeof value.credential === "string";

  return validUrls && validUsername && validCredential;
}

export async function getCloudflareIceServers():
  Promise<CloudflareIceServer[]> {
  const keyId = process.env.TURN_KEY_ID?.trim();
  const keySecret = process.env.TURN_KEY_API_TOKEN?.trim();

  if (!keyId || !keySecret) {
    console.error(
      "[SaMi TURN] Cloudflare TURN environment variables are missing.",
    );

    throw new Error(
      "Voice-call network configuration is unavailable.",
    );
  }

  const response = await fetch(
    `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${keySecret}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ttl: 86400,
      }),
      cache: "no-store",
    },
  );

  if (!response.ok) {
    console.error(
      `[SaMi TURN] Cloudflare credential request failed with status ${response.status}.`,
    );

    throw new Error(
      "Voice-call network credentials could not be generated.",
    );
  }

  const result: unknown = await response.json().catch(() => null);

  if (
    !isRecord(result) ||
    !Array.isArray(result.iceServers) ||
    !result.iceServers.every(isCloudflareIceServer)
  ) {
    console.error(
      "[SaMi TURN] Cloudflare returned an invalid ICE server response.",
    );

    throw new Error(
      "The voice-call network configuration is invalid.",
    );
  }

  const iceServers = result.iceServers;

  const hasTurnServer = iceServers.some((server) => {
    const urls =
      typeof server.urls === "string"
        ? [server.urls]
        : server.urls;

    return (
      urls.some(
        (url) =>
          url.startsWith("turn:") ||
          url.startsWith("turns:"),
      ) &&
      typeof server.username === "string" &&
      typeof server.credential === "string"
    );
  });

  if (!hasTurnServer) {
    console.error(
      "[SaMi TURN] Cloudflare response contains no valid TURN relay.",
    );

    throw new Error(
      "No usable TURN relay was returned.",
    );
  }

  return iceServers;
}
