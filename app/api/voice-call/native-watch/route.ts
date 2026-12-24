import { query as runnerQuery } from "@/apps/runner/server/db";
import { verifyVoiceCallWatchToken } from "@/lib/notifications/voice-call-watch-token";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RING_WATCH_MAX_MS = 48_000;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const callId = url.searchParams.get("callId") || "";
  const expires = url.searchParams.get("expires") || "";
  const signature = url.searchParams.get("signature") || "";

  if (
    !UUID_PATTERN.test(callId) ||
    !verifyVoiceCallWatchToken(callId, expires, signature)
  ) {
    return new Response("Unauthorized", { status: 401 });
  }

  const encoder = new TextEncoder();
  let cancelStream = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const deadline = Date.now() + RING_WATCH_MAX_MS;

      const stop = () => {
        if (stopped) return;
        stopped = true;
        if (timer) clearTimeout(timer);
      };
      cancelStream = stop;

      const close = () => {
        if (stopped) return;
        stop();
        try {
          controller.close();
        } catch {
          // The native client may already have disconnected.
        }
      };

      const poll = async () => {
        if (stopped) return;
        try {
          const result = await runnerQuery<{ status: string }>(
            `SELECT status
             FROM public.runner_job_voice_calls
             WHERE id = $1::uuid
             LIMIT 1`,
            [callId],
          );
          const status = result.rows[0]?.status ?? "failed";
          controller.enqueue(encoder.encode(JSON.stringify({ status }) + "\n"));
          if (status !== "ringing" || Date.now() >= deadline) {
            close();
            return;
          }
          timer = setTimeout(() => void poll(), 900);
        } catch {
          close();
        }
      };

      void poll();
    },
    cancel() {
      cancelStream();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
