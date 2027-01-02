import "server-only";

import { databasePool } from "@/lib/db";
import type { PoolClient } from "pg";
import { queryStkPushStatus } from "@/lib/payments/mpesa/stk-query";

type ReconciliationResult = {
  attemptStatus: string;
  result: "failed" | "verification_pending" | "pending" | "already_resolved";
  manualReviewRequired: boolean;
  description: string;
};

async function paymentTotal(client: PoolClient, errandId: string) {
  const result = await client.query(
    `SELECT
COALESCE((SELECT SUM(amount) FROM public.payment_attempts
  WHERE errand_id = $1::uuid
    AND provider = 'mpesa'
    AND status = 'succeeded'), 0)
       + COALESCE((SELECT SUM(amount) FROM public.payment_records
         WHERE errand_id = $1::uuid
           AND record_type = 'service_payment'
           AND method = 'M-Pesa'
           AND status IN ('recorded','reconciled')
           AND notes = 'Manually recorded by operations.'), 0)
       - COALESCE((SELECT SUM(amount) FROM public.payment_records
         WHERE errand_id = $1::uuid
           AND record_type = 'refund'
           AND method = 'M-Pesa'
           AND status IN ('recorded','reconciled')), 0)
        AS amount`,
    [errandId],
  );
  return Number(result.rows[0]?.amount ?? 0);
}

async function requireOperationsReview(
  client: PoolClient,
  input: { attemptId: string; errandId: string; customerId: string; publicCode: string; description: string; payload?: unknown },
) {
  await client.query(
    `UPDATE public.payment_attempts
     SET status='verification_pending',
         provider_result_description=$2,
         status_check_payload=COALESCE($3::jsonb,status_check_payload),
         updated_at=now()
     WHERE id=$1::uuid
  AND provider='mpesa'
  AND status<>'succeeded'`,
    [input.attemptId, input.description.slice(0, 500), JSON.stringify(input.payload ?? {})],
  );
  const attempt = await client.query(
"SELECT route_change_id::text AS route_change_id FROM public.payment_attempts WHERE id=$1::uuid AND provider='mpesa'",
    [input.attemptId],
  );
  const routeChangeId = attempt.rows[0]?.route_change_id;
  const errand = await client.query(
    "SELECT pending_route_change FROM public.errands WHERE id=$1::uuid FOR UPDATE",
    [input.errandId],
  );
  const pending = errand.rows[0]?.pending_route_change;
  if (routeChangeId && pending?.id === routeChangeId) {
    pending.status = "awaiting_payment";
    pending.paymentStatus = "verification_pending";
    await client.query(
      `UPDATE public.errands
       SET pending_route_change=$2::jsonb,
           app_payment_checkout_status='verification_pending',
           version=version+1, updated_at=now()
       WHERE id=$1::uuid`,
      [input.errandId, JSON.stringify(pending)],
    );
  } else {
    await client.query(
      `UPDATE public.errands
       SET app_payment_checkout_status='verification_pending',
           version=version+1, updated_at=now()
       WHERE id=$1::uuid AND payment_status<>'paid'`,
      [input.errandId],
    );
  }
  await client.query(
    `INSERT INTO public.errand_events
       (errand_id, actor_id, event_type, from_status, to_status, note, metadata)
     SELECT $1::uuid, NULL, 'mpesa_payment_reconciliation_required', status, status, $2, $3::jsonb
     FROM public.errands e
     WHERE e.id=$1::uuid
       AND NOT EXISTS (
         SELECT 1 FROM public.errand_events event
         WHERE event.errand_id=e.id
           AND event.event_type='mpesa_payment_reconciliation_required'
           AND event.metadata->>'paymentAttemptId'=$4
       )`,
    [
      input.errandId,
      input.description,
      JSON.stringify({ paymentAttemptId: input.attemptId, checkoutRequestId: null }),
      input.attemptId,
    ],
  );
  await client.query(
    `INSERT INTO public.notifications(user_id,kind,title,body,href,entity_type,entity_id)
     SELECT admin.id, 'payment_review', 'M-PESA payment needs reconciliation', $2, '/admin/operations', 'errand', $3::uuid
     FROM public.users admin
     WHERE admin.role='admin' AND admin.is_active=true
       AND NOT EXISTS (
         SELECT 1 FROM public.notifications n
         WHERE n.user_id=admin.id
           AND n.kind='payment_review'
           AND n.entity_type='errand'
           AND n.entity_id=$3::uuid
           AND n.body LIKE '%' || $4 || '%'
       )`,
    [
      input.customerId,
      `${input.publicCode} · ${input.description} Payment attempt ${input.attemptId}.`,
      input.errandId,
      input.attemptId,
    ],
  );
}

export async function reconcileStkPaymentAttempt(attemptId: string): Promise<ReconciliationResult> {
  const client = await databasePool().connect();
  let attempt: {
    id: string;
    errand_id: string;
    customer_id: string;
    public_code: string;
    status: string;
    checkout_request_id: string | null;
    route_change_id: string | null;
    service_payment_method: string;
    service_fee_amount: string | number;
    last_status_checked_at: string | null;
    status_check_count: number;
    created_at: string;
  } | null = null;

  try {
    await client.query("BEGIN");
    const selected = await client.query(
      `SELECT p.id::text AS id, p.errand_id::text AS errand_id,
              p.customer_id::text AS customer_id, p.status,
              p.checkout_request_id, p.route_change_id::text AS route_change_id,
              p.last_status_checked_at::text AS last_status_checked_at,
              p.status_check_count, p.created_at::text AS created_at,
              e.public_code, e.service_payment_method, e.service_fee_amount
       FROM public.payment_attempts p
       JOIN public.errands e ON e.id=p.errand_id
       WHERE p.id=$1::uuid
        AND p.provider='mpesa'
      FOR UPDATE OF p, e`,
      [attemptId],
    );
    attempt = selected.rows[0] ?? null;
    if (!attempt) {
      await client.query("COMMIT");
      return { attemptStatus: "missing", result: "already_resolved", manualReviewRequired: false, description: "Payment attempt not found." };
    }
    if (["succeeded", "failed"].includes(attempt.status)) {
      await client.query("COMMIT");
      return { attemptStatus: attempt.status, result: "already_resolved", manualReviewRequired: false, description: "This payment attempt already has a final result." };
    }
    if (
      attempt.last_status_checked_at &&
      Date.now() - new Date(attempt.last_status_checked_at).getTime() < 30000
    ) {
      await client.query("COMMIT");
      return {
        attemptStatus: attempt.status,
        result: attempt.status === "verification_pending" ? "verification_pending" : "pending",
        manualReviewRequired: attempt.status === "verification_pending",
        description: "This payment was checked recently. Wait for the next Safaricom update or contact SaMi support if the status remains unresolved.",
      };
    }

    await client.query(
      "UPDATE public.payment_attempts SET last_status_checked_at=now(), status_check_count=status_check_count+1, updated_at=now() WHERE id=$1::uuid AND provider='mpesa'",
      [attempt.id],
    );
    await client.query("COMMIT");
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw cause;
  } finally {
    client.release();
  }

  if (!attempt) {
    return { attemptStatus: "missing", result: "already_resolved", manualReviewRequired: false, description: "Payment attempt not found." };
  }

  if (!attempt.checkout_request_id) {
    if (Date.now() - new Date(attempt.created_at).getTime() < 90000) {
      return { attemptStatus: attempt.status, result: "pending", manualReviewRequired: false, description: "The STK request is still being submitted. Check again shortly." };
    }
    const reviewClient = await databasePool().connect();
    try {
      await reviewClient.query("BEGIN");
      const current = await reviewClient.query(
        "SELECT status FROM public.payment_attempts WHERE id=$1::uuid AND provider='mpesa' FOR UPDATE",
        [attempt.id],
      );
      if (["succeeded", "failed"].includes(current.rows[0]?.status)) {
        await reviewClient.query("COMMIT");
        return { attemptStatus: current.rows[0].status, result: "already_resolved", manualReviewRequired: false, description: "This payment attempt already has a final result." };
      }
      const description = "Safaricom did not return a CheckoutRequestID, so the STK request cannot be queried automatically. Operations must verify the M-PESA statement before another charge is allowed.";
      await requireOperationsReview(reviewClient, {
        attemptId: attempt.id,
        errandId: attempt.errand_id,
        customerId: attempt.customer_id,
        publicCode: attempt.public_code,
        description,
      });
      await reviewClient.query("COMMIT");
      return { attemptStatus: "verification_pending", result: "verification_pending", manualReviewRequired: true, description };
    } catch (cause) {
      await reviewClient.query("ROLLBACK").catch(() => undefined);
      throw cause;
    } finally {
      reviewClient.release();
    }
  }

  let queryResult: Awaited<ReturnType<typeof queryStkPushStatus>> | null = null;
  let queryError = "";
  try {
    queryResult = await queryStkPushStatus(attempt.checkout_request_id);
  } catch (cause) {
    queryError = cause instanceof Error ? cause.message : "Safaricom STK status could not be queried.";
  }

  const reconcileClient = await databasePool().connect();
  try {
    await reconcileClient.query("BEGIN");
    const locked = await reconcileClient.query(
      `SELECT p.status, p.status_check_count, e.status AS errand_status,
              e.service_payment_method, e.service_fee_amount,
              p.route_change_id::text AS route_change_id
       FROM public.payment_attempts p
       JOIN public.errands e ON e.id=p.errand_id
       WHERE p.id=$1::uuid
        AND p.provider='mpesa'
      FOR UPDATE OF p, e`,
      [attempt.id],
    );
    const current = locked.rows[0];
    if (!current || ["succeeded", "failed"].includes(current.status)) {
      await reconcileClient.query("COMMIT");
      return {
        attemptStatus: current?.status ?? "missing",
        result: "already_resolved",
        manualReviewRequired: false,
        description: "The payment callback already resolved this attempt.",
      };
    }

    const checkCount = Number(current.status_check_count ?? attempt.status_check_count ?? 0);
    const state = queryResult?.state ?? "pending";
    const payload = queryResult?.payload ?? { networkError: queryError };
    let result: ReconciliationResult;

    if (state === "failed" && queryResult) {
      const update = await reconcileClient.query(
        `UPDATE public.payment_attempts
         SET status='failed', provider_result_code=$2,
             provider_result_description=$3, status_check_payload=$4::jsonb,
             updated_at=now()
         WHERE id=$1::uuid
  AND provider='mpesa'
  AND status NOT IN ('succeeded','failed')
         RETURNING id`,
        [attempt.id, queryResult.resultCode, queryResult.description, JSON.stringify(payload)],
      );
      if (update.rowCount) {
        const totalPaid = await paymentTotal(reconcileClient, attempt.errand_id);
        const paymentStatus = current.service_payment_method === "in_app" &&
          totalPaid + 0.01 >= Number(current.service_fee_amount ?? 0)
            ? "paid"
            : "unpaid";
        if (current.route_change_id) {
          const pending = await reconcileClient.query(
            "SELECT pending_route_change FROM public.errands WHERE id=$1::uuid",
            [attempt.errand_id],
          );
          const proposal = pending.rows[0]?.pending_route_change;
          if (proposal && proposal.id === current.route_change_id) {
            proposal.status = "awaiting_payment";
            proposal.paymentStatus = "failed";
            proposal.additionalPaymentAmount = Math.max(
              0,
              Math.round((Number(proposal.serviceFeeAmount ?? 0) - totalPaid) * 100) / 100,
            );
            await reconcileClient.query(
              `UPDATE public.errands
               SET pending_route_change=$2::jsonb, payment_status=$3,
                   app_payment_checkout_status='failed', version=version+1, updated_at=now()
               WHERE id=$1::uuid`,
              [attempt.errand_id, JSON.stringify(proposal), paymentStatus],
            );
          }
        } else {
          await reconcileClient.query(
            "UPDATE public.errands SET payment_status=$2, app_payment_checkout_status='failed', version=version+1, updated_at=now() WHERE id=$1::uuid",
            [attempt.errand_id, paymentStatus],
          );
        }
        await reconcileClient.query(
          `INSERT INTO public.errand_events
            (errand_id,actor_id,event_type,from_status,to_status,note,metadata)
           VALUES ($1::uuid,$2::uuid,'service_payment_reconciled_failed',$3,$3,$4,$5::jsonb)`,
          [
            attempt.errand_id,
            attempt.customer_id,
            current.errand_status,
            queryResult.description,
            JSON.stringify({ paymentAttemptId: attempt.id, checkoutRequestId: attempt.checkout_request_id, resultCode: queryResult.resultCode }),
          ],
        );
      }
      result = { attemptStatus: "failed", result: "failed", manualReviewRequired: false, description: queryResult.description };
    } else if (state === "success_requires_receipt" || checkCount >= 3) {
      const description = state === "success_requires_receipt"
        ? "Safaricom reports that the STK payment succeeded, but its receipt details have not reached SaMi. The payment is held for operations reconciliation; do not pay again."
        : queryError || "Safaricom has not returned a final STK result after repeated checks. Operations must verify the M-PESA statement before another payment is attempted.";
      await requireOperationsReview(reconcileClient, {
        attemptId: attempt.id,
        errandId: attempt.errand_id,
        customerId: attempt.customer_id,
        publicCode: attempt.public_code,
        description,
        payload,
      });
      result = { attemptStatus: "verification_pending", result: "verification_pending", manualReviewRequired: true, description };
    } else {
      await reconcileClient.query(
        `UPDATE public.payment_attempts
         SET status=CASE WHEN status='initiating' THEN 'pending' ELSE status END,
             provider_result_description=$2,
             status_check_payload=$3::jsonb,
             updated_at=now()
         WHERE id=$1::uuid
           AND provider='mpesa'
           AND status NOT IN ('succeeded','failed')`,
        [attempt.id, queryError || queryResult?.description || "Safaricom is still processing the STK request.", JSON.stringify(payload)],
      );
      result = {
        attemptStatus: current.status === "initiating" ? "pending" : current.status,
        result: "pending",
        manualReviewRequired: current.status === "verification_pending",
        description: queryError || queryResult?.description || "Safaricom is still processing the M-PESA request.",
      };
    }

    await reconcileClient.query("COMMIT");
    return result;
  } catch (cause) {
    await reconcileClient.query("ROLLBACK").catch(() => undefined);
    throw cause;
  } finally {
    reconcileClient.release();
  }
}
