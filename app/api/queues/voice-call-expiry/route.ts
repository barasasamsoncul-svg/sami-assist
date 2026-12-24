import { voiceCallExpiryQueue } from "@/lib/notifications/voice-call-expiry-queue";
import { databasePool as runnerDatabasePool } from "@/apps/runner/server/db";
import { notifyVoiceCallClearedToParticipants } from "@/lib/notifications/voice-call-push";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type VoiceCallExpiryMessage = {
  callId?: unknown;
};

type ExpiredVoiceCall = {
  id: string;
  job_id: string;
  customer_errand_ref: string;
  customer_id: string;
  runner_id: string;
  caller_type: "customer" | "runner";
  caller_ref: string;
};

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

export const POST = voiceCallExpiryQueue.handleCallback(
  async (message: VoiceCallExpiryMessage) => {
    if (!message || !isUuid(message.callId)) {
      throw new Error("The voice-call expiry queue message is invalid.");
    }

    const client = await runnerDatabasePool().connect();

    try {
      await client.query("BEGIN");

      // The status predicate makes duplicate deliveries and races with
      // Answer / Reject / End safe: only one worker can expire a ringing call.
      const expired = await client.query<ExpiredVoiceCall>(
        `UPDATE public.runner_job_voice_calls
         SET
           status = 'missed',
           ended_at = COALESCE(ended_at, now()),
           updated_at = now()
         WHERE id = $1::uuid
           AND status = 'ringing'
           AND created_at <= now() - interval '45 seconds'
         RETURNING
           id,
           job_id,
           customer_errand_ref,
           customer_id,
           runner_id,
           caller_type,
           caller_ref`,
        [message.callId],
      );

      const call = expired.rows[0];

      if (call) {
        // Keep the transaction open until the notifications are accepted.
        // A failed push rolls back the status change, allowing Queue retry.
        await notifyVoiceCallClearedToParticipants({
          customerId: call.customer_id,
          runnerId: call.runner_id,
          callId: call.id,
          errandId: call.customer_errand_ref,
          jobId: call.job_id,
          callerType: call.caller_type,
          callerRef: call.caller_ref,
          status: "missed",
        });
      }

      await client.query("COMMIT");
    } catch (cause) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw cause;
    } finally {
      client.release();
    }
  },
);
