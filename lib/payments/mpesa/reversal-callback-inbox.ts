import "server-only";

import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { databasePool } from "@/lib/db";

type ReversalRecord = {
  id: string;
  errand_id: string;
  original_receipt: string;
  amount: number | string;
  status: string;
};

function clean(value: unknown, max = 300) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function identifiers(payload: Record<string, any>) {
  const result = payload.Result ?? payload.result ?? null;
  return {
    originator: clean(result?.OriginatorConversationID ?? payload.OriginatorConversationID),
    conversation: clean(result?.ConversationID ?? payload.ConversationID),
    result,
  };
}

export async function persistUnmatchedReversalCallback(
  client: PoolClient,
  payload: Record<string, unknown>,
  options: { isTimeout: boolean; originator: string; conversation: string },
) {
  const raw = JSON.stringify(payload);
  const payloadHash = createHash("sha256").update(raw).digest("hex");
  const needsReview = !options.originator && !options.conversation;
  await client.query(
    `INSERT INTO public.mpesa_reversal_callback_inbox
      (payload_hash, originator_conversation_id, conversation_id, is_timeout,
       payload, processing_status, last_error)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7)
     ON CONFLICT (payload_hash) DO NOTHING`,
    [
      payloadHash,
      options.originator || null,
      options.conversation || null,
      options.isTimeout,
      raw,
      needsReview ? "needs_review" : "pending",
      needsReview
        ? "Safaricom callback did not include a reversal conversation identifier; manual reconciliation is required."
        : "Callback arrived before its reversal conversation identifiers were persisted.",
    ],
  );
}

export async function applyReversalCallbackResult(
  client: PoolClient,
  reversal: ReversalRecord,
  payload: Record<string, any>,
  isTimeout: boolean,
) {
  const { result } = identifiers(payload);
  const resultCode = Number(result?.ResultCode);

  if (isTimeout) {
    await client.query(
      `UPDATE public.mpesa_reversal_outbox
       SET status = CASE WHEN status='succeeded' THEN status ELSE 'unknown' END,
           result_payload = $2::jsonb,
           last_error = 'Safaricom reversal queue timed out; reconcile before retrying.',
           updated_at = now()
       WHERE id = $1::uuid`,
      [reversal.id, JSON.stringify(payload)],
    );
    return "unknown" as const;
  }

  if (!Number.isFinite(resultCode)) {
    await client.query(
      `UPDATE public.mpesa_reversal_outbox
       SET status = CASE WHEN status='succeeded' THEN status ELSE 'unknown' END,
           result_payload = $2::jsonb,
           last_error = 'Safaricom reversal callback did not contain a valid ResultCode.',
           updated_at = now()
       WHERE id = $1::uuid`,
      [reversal.id, JSON.stringify(payload)],
    );
    return "unknown" as const;
  }

  if (resultCode === 0) {
    await client.query(
      `UPDATE public.mpesa_reversal_outbox
       SET status='succeeded',
           result_payload=$2::jsonb,
           completed_at=COALESCE(completed_at,now()),
           last_error=NULL,
           updated_at=now()
       WHERE id=$1::uuid`,
      [reversal.id, JSON.stringify(payload)],
    );
    await client.query(
      `INSERT INTO public.payment_records
        (errand_id, recorded_by, runner_ref, record_type, amount, currency,
         method, reference, status, notes, idempotency_key)
       VALUES ($1::uuid, NULL, 'safaricom-reversal', 'refund', $2, 'KES',
               'M-Pesa', $3, 'recorded', $4, $5)
       ON CONFLICT (errand_id, idempotency_key) DO NOTHING`,
      [
        reversal.errand_id,
        Number(reversal.amount),
        reversal.original_receipt,
        `Safaricom confirmed reversal of ${reversal.amount} KES from receipt ${reversal.original_receipt}.`,
        `mpesa-reversal-${reversal.id}`,
      ],
    );
    return "succeeded" as const;
  }

  await client.query(
    `UPDATE public.mpesa_reversal_outbox
     SET status = CASE WHEN status='succeeded' THEN status ELSE 'failed' END,
         result_payload=$2::jsonb,
         last_error=$3,
         updated_at=now()
     WHERE id=$1::uuid`,
    [
      reversal.id,
      JSON.stringify(payload),
      clean(result?.ResultDesc || "Safaricom reversal failed."),
    ],
  );
  return "failed" as const;
}

export async function processPendingReversalCallbacks(limit = 10) {
  const results: Array<{ callbackId: string; status: string }> = [];

  for (let index = 0; index < limit; index += 1) {
    const client = await databasePool().connect();
    let inbox: {
      id: string;
      originator_conversation_id: string | null;
      conversation_id: string | null;
      is_timeout: boolean;
      payload: Record<string, any>;
      attempt_count: number;
    } | null = null;

    try {
      await client.query("BEGIN");
      const picked = await client.query(
        `SELECT id::text AS id, originator_conversation_id, conversation_id,
                is_timeout, payload, attempt_count
         FROM public.mpesa_reversal_callback_inbox
         WHERE processing_status='pending' AND available_at <= now()
         ORDER BY created_at
         LIMIT 1
         FOR UPDATE SKIP LOCKED`,
      );
      inbox = picked.rows[0] ?? null;
      if (!inbox) {
        await client.query("COMMIT");
        break;
      }

      const matched = await client.query<ReversalRecord>(
        `SELECT id::text AS id, errand_id::text AS errand_id,
                original_receipt, amount, status
         FROM public.mpesa_reversal_outbox
         WHERE (
           $1::text IS NOT NULL
           AND originator_conversation_id=$1
           AND ($2::text IS NULL OR conversation_id=$2)
         ) OR (
           $1::text IS NULL
           AND $2::text IS NOT NULL
           AND conversation_id=$2
         )
         LIMIT 1
         FOR UPDATE`,
        [inbox.originator_conversation_id, inbox.conversation_id],
      );
      const reversal = matched.rows[0];

      if (!reversal) {
        const attempts = Number(inbox.attempt_count || 0) + 1;
        await client.query(
          `UPDATE public.mpesa_reversal_callback_inbox
           SET attempt_count=$2,
               available_at=now() + interval '15 minutes',
               processing_status=CASE WHEN $2 >= 12 THEN 'needs_review' ELSE 'pending' END,
               last_error='Callback identifiers still do not match a stored Safaricom reversal request.',
               updated_at=now()
           WHERE id=$1::uuid`,
          [inbox.id, attempts],
        );
        await client.query("COMMIT");
        results.push({ callbackId: inbox.id, status: attempts >= 12 ? "needs_review" : "pending" });
        continue;
      }

      const status = await applyReversalCallbackResult(
        client,
        reversal,
        inbox.payload,
        inbox.is_timeout,
      );
      await client.query(
        `UPDATE public.mpesa_reversal_callback_inbox
         SET processing_status='matched', matched_reversal_id=$2::uuid,
             matched_at=now(), last_error=NULL, updated_at=now()
         WHERE id=$1::uuid`,
        [inbox.id, reversal.id],
      );
      await client.query("COMMIT");
      results.push({ callbackId: inbox.id, status });
    } catch (cause) {
      await client.query("ROLLBACK").catch(() => undefined);
      if (inbox) {
        await databasePool().query(
          `UPDATE public.mpesa_reversal_callback_inbox
           SET attempt_count=attempt_count+1,
               available_at=now() + interval '15 minutes',
               last_error=$2,
               updated_at=now()
           WHERE id=$1::uuid AND processing_status='pending'`,
          [inbox.id, cause instanceof Error ? cause.message.slice(0, 1000) : "Callback reconciliation failed."],
        ).catch(() => undefined);
        results.push({ callbackId: inbox.id, status: "retry" });
      }
    } finally {
      client.release();
    }
  }

  return results;
}
