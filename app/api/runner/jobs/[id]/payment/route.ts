import { NextResponse } from "next/server";

import { authenticateRunner } from "@/apps/runner/server/auth";
import {
  query as runnerQuery,
} from "@/apps/runner/server/db";

import {
  databasePool as customerDatabasePool,
  query as customerQuery,
} from "@/lib/db";
import { errorResponse } from "@/apps/runner/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ id: string }> | { id: string };
};

type RunnerJobPaymentRow = {
  customer_errand_ref: string;
  public_code: string;
  status: string;
  errand_stage: string;
};

type CustomerErrandPaymentRow = {
  id: string;
  public_code: string;
  status: string;
  service_fee_amount: number | string;
  currency: string;
  payment_status: string;
  service_payment_method: string;
  distance_fee_amount: number | string;
  item_size_fee_amount: number | string;
  value_surcharge_amount: number | string;
  cash_due_amount?: number | string | null;
  cash_collected_amount?: number | string;
  pending_route_change?: { id?: string } | null;
};

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

export async function GET(
  _request: Request,
  context: RouteContext,
) {
  const auth = await authenticateRunner(_request);

  if (auth.response) return auth.response;

  const { id } = await context.params;

  if (!isUuid(id)) {
    return errorResponse("Invalid Runner job identifier.");
  }

  try {
    const runnerJobResult =
      await runnerQuery<RunnerJobPaymentRow>(
        `SELECT
           customer_errand_ref,
           public_code,
           status,
           errand_stage
         FROM public.runner_jobs
         WHERE id = $1
           AND accepted_runner_id = $2
         LIMIT 1`,
        [id, auth.runner.id],
      );

    const runnerJob = runnerJobResult.rows[0];

    if (!runnerJob) {
      return errorResponse("Errand not found.", 404);
    }

    if (
      runnerJob.status !== "in_progress" ||
      runnerJob.errand_stage !== "delivery_arrived"
    ) {
      return errorResponse(
        "Payment details are only available after arriving at the destination.",
        409,
      );
    }

    const result =
      await customerQuery<CustomerErrandPaymentRow>(
        `SELECT
           id,
           public_code,
           status,
           service_fee_amount,
           distance_fee_amount,
           item_size_fee_amount,
           value_surcharge_amount,
           currency,
           payment_status,
           service_payment_method,
           cash_due_amount,
           pending_route_change,
           COALESCE((
             SELECT SUM(pr.amount)
             FROM public.payment_records AS pr
             WHERE pr.errand_id = e.id
               AND pr.record_type = 'service_payment'
               AND pr.method = 'Cash'
               AND pr.status IN ('recorded', 'reconciled')
           ), 0)::numeric AS cash_collected_amount
         FROM public.errands AS e
         WHERE e.id = $1
         LIMIT 1`,
        [runnerJob.customer_errand_ref],
      );

    const errand = result.rows[0];

    if (!errand) {
      return errorResponse(
        "Customer errand payment details were not found.",
        404,
      );
    }

    const serviceFeeAmount = Number(errand.service_fee_amount);
    const cashDueAmount = errand.service_payment_method === "cash"
      ? serviceFeeAmount
      : Math.max(0, Number(errand.cash_due_amount ?? 0));
    const cashCollectedAmount = Math.max(0, Number(errand.cash_collected_amount ?? 0));
    const cashOutstandingAmount = Math.max(0, Math.round((cashDueAmount - cashCollectedAmount) * 100) / 100);
    const amount = cashDueAmount > 0 ? cashDueAmount : serviceFeeAmount;

    if (!Number.isFinite(serviceFeeAmount) || serviceFeeAmount < 0 || !Number.isFinite(cashDueAmount)) {
      return errorResponse(
        "The saved customer service fee is invalid.",
        409,
      );
    }

    const extraCharges = [
      {
        key: "distance_fee",
        label: "Distance fee",
        amount: Number(errand.distance_fee_amount),
      },
      {
        key: "item_size_fee",
        label: "Item-size fee",
        amount: Number(errand.item_size_fee_amount),
      },
      {
        key: "value_surcharge",
        label: "Value surcharge",
        amount: Number(errand.value_surcharge_amount),
      },
    ].filter(
      (item) =>
        Number.isFinite(item.amount) &&
        item.amount > 0,
    );

    return NextResponse.json(
      {
        payment: {
          errandId: errand.id,
          publicCode: errand.public_code,
          amount,
          currency: errand.currency?.trim() || "KES",
          paymentStatus: errand.payment_status,
          paymentMethod: errand.service_payment_method,
          serviceFeeAmount,
          cashDueAmount,
          cashCollectedAmount,
          cashOutstandingAmount,
          cashCollectionStatus: cashOutstandingAmount <= 0.01 ? "recorded" : "not_recorded",
          extraCharges,
        },
      },
      {
        headers: {
          "Cache-Control": "no-store, private",
        },
      },
    );
  } catch (cause) {
    console.error(
      "[SaMi Runner payment] Could not load payment details.",
      cause instanceof Error
        ? cause.message
        : "Unknown error",
    );

    return errorResponse(
      "Payment details could not be loaded.",
      503,
    );
  }
}

export async function POST(
  request: Request,
  context: RouteContext,
) {
  const auth = await authenticateRunner(request);

  if (auth.response) {
    return auth.response;
  }

  const { id } = await context.params;

  if (!isUuid(id)) {
    return errorResponse("Invalid Runner job identifier.");
  }

  try {
    // Verify the authenticated Runner owns this accepted job.
    const runnerJobResult =
      await runnerQuery<RunnerJobPaymentRow>(
        `SELECT
           customer_errand_ref,
           public_code,
           status,
           errand_stage
         FROM public.runner_jobs
         WHERE id = $1
           AND accepted_runner_id = $2
         LIMIT 1`,
        [id, auth.runner.id],
      );

    const runnerJob = runnerJobResult.rows[0];

    if (!runnerJob) {
      return errorResponse("Errand not found.", 404);
    }

    if (
      runnerJob.status !== "in_progress" ||
      runnerJob.errand_stage !== "delivery_arrived"
    ) {
      return errorResponse(
        "Payment can only be collected after arriving at the destination.",
        409,
      );
    }

    const customerClient =
      await customerDatabasePool().connect();

    let transactionStarted = false;

    try {
      await customerClient.query("BEGIN");
      transactionStarted = true;

      const errandResult =
        await customerClient.query<CustomerErrandPaymentRow>(
          `SELECT
             id,
             public_code,
             status,
             service_fee_amount,
             currency,
             payment_status,
             service_payment_method,
             cash_due_amount,
             pending_route_change
           FROM public.errands
           WHERE id = $1
           FOR UPDATE`,
          [runnerJob.customer_errand_ref],
        );

      const errand = errandResult.rows[0];

      if (!errand) {
        await customerClient.query("ROLLBACK");
        transactionStarted = false;

        return errorResponse(
          "The customer errand could not be found.",
          404,
        );
      }

      const serviceFeeAmount = Number(errand.service_fee_amount);
      const cashDueAmount = Math.max(0, Number(errand.cash_due_amount ?? 0));
      const amount = errand.service_payment_method === "cash"
        ? serviceFeeAmount
        : errand.service_payment_method === "in_app" && errand.payment_status === "paid"
          ? cashDueAmount
          : 0;
      const currency = errand.currency?.trim() || "KES";

      // A verified in-app payment remains paid. Only its separately
      // approved route-addition cash balance may be collected here.
      if (
        errand.service_payment_method === "in_app" &&
        errand.payment_status === "paid" &&
        amount <= 0.01
      ) {
        await customerClient.query("COMMIT");
        transactionStarted = false;

        return NextResponse.json({
          ok: true,
          message: "No additional cash is due. The in-app M-PESA payment is already confirmed.",
          paymentStatus: "paid",
          collectionStatus: "not_required",
          amount: 0,
          currency,
          alreadyRecorded: true,
        });
      }

      // Cash is recorded in payment_records for Runner reconciliation,
      // but it deliberately never changes errands.payment_status to "paid".
      // In-app payment must be verified by the payment provider.
      if (
        !(
          errand.service_payment_method === "cash" ||
          (errand.service_payment_method === "in_app" && errand.payment_status === "paid" && amount > 0)
        ) ||
        (errand.service_payment_method === "in_app" && errand.payment_status !== "paid")
      ) {
        await customerClient.query("ROLLBACK");
        transactionStarted = false;

        return errorResponse(
          errand.payment_status === "pending"
            ? "The M-PESA payment is still awaiting confirmation."
            : "This errand is not eligible for cash collection.",
          409,
        );
      }

      if (!Number.isFinite(amount) || amount <= 0) {
        await customerClient.query("ROLLBACK");
        transactionStarted = false;

        return errorResponse(
          "The saved customer service fee is invalid.",
          409,
        );
      }

      const existingCashResult = await customerClient.query<{
        amount: number | string;
        record_count: number;
      }>(
        `SELECT
           COALESCE(SUM(amount), 0)::numeric AS amount,
           COUNT(*)::int AS record_count
         FROM public.payment_records
         WHERE errand_id = $1
           AND record_type = 'service_payment'
           AND method = 'Cash'
           AND status IN ('recorded', 'reconciled')`,
        [errand.id],
      );
      const alreadyCollected = Number(existingCashResult.rows[0]?.amount ?? 0);
      if (alreadyCollected + 0.01 >= amount) {
        await customerClient.query(
          `UPDATE public.errands
           SET payment_status = 'unpaid',
               payment_method = 'Cash',
               payment_reference = NULL,
               paid_at = NULL,
               version = version + 1,
               updated_at = now()
           WHERE id = $1
             AND service_payment_method = 'cash'`,
          [errand.id],
        );
        await customerClient.query("COMMIT");
        transactionStarted = false;
        return NextResponse.json({
          ok: true,
          message: "The cash service-fee collection is already recorded.",
          paymentStatus: errand.service_payment_method === "in_app" ? "paid" : "unpaid",
          collectionStatus: "recorded",
          amount,
          currency,
          alreadyRecorded: true,
        });
      }
      if (alreadyCollected > 0) {
        await customerClient.query("ROLLBACK");
        transactionStarted = false;
        return errorResponse(
          "A partial cash service-fee record already exists. Operations must reconcile it before another collection is recorded.",
          409,
        );
      }

      const routeChangeId = errand.pending_route_change?.id || "approved-route-change";
      const idempotencyKey = errand.service_payment_method === "cash"
        ? "runner-cash-service-fee:" + auth.runner.id
        : "runner-cash-route-change:" + auth.runner.id + ":" + routeChangeId;

      const inserted = await customerClient.query<{
        id: string;
      }>(
        `INSERT INTO public.payment_records (
           errand_id,
           recorded_by,
           runner_ref,
           record_type,
           amount,
           currency,
           method,
           reference,
           status,
           notes,
           idempotency_key
         )
         VALUES (
           $1,
           NULL,
           $2,
           'service_payment',
           $3,
           $4,
           'Cash',
           NULL,
           'recorded',
           $5,
           $6
         )
         ON CONFLICT (errand_id, idempotency_key)
         DO NOTHING
         RETURNING id`,
        [
          errand.id,
          auth.runner.id,
          amount,
          currency,
          (errand.service_payment_method === "cash"
            ? "Cash service fee collected by Runner "
            : "Approved additional-stop cash charge collected by Runner ") + auth.runner.id + ".",
          idempotencyKey,
        ],
      );

      let paymentRecordId = inserted.rows[0]?.id;

      // A retry may encounter the idempotency record from an
      // earlier successful request.
      if (!paymentRecordId) {
        const existing = await customerClient.query<{
          id: string;
          amount: number | string;
          runner_ref: string | null;
          record_type: string;
        }>(
          `SELECT
             id,
             amount,
             runner_ref,
             record_type
           FROM public.payment_records
           WHERE errand_id = $1
             AND idempotency_key = $2
           FOR UPDATE`,
          [errand.id, idempotencyKey],
        );

        const previous = existing.rows[0];

        if (
          !previous ||
          previous.runner_ref !== auth.runner.id ||
          previous.record_type !== "service_payment" ||
          Math.abs(Number(previous.amount) - amount) > 0.01
        ) {
          throw new Error(
            "The existing payment record could not be verified.",
          );
        }

        paymentRecordId = previous.id;
      }

      if (errand.service_payment_method === "cash") {
        const updated = await customerClient.query(
          `UPDATE public.errands
           SET payment_status = 'unpaid',
               payment_method = 'Cash',
               payment_reference = NULL,
               paid_at = NULL,
               version = version + 1,
               updated_at = now()
           WHERE id = $1
             AND service_payment_method = 'cash'`,
          [errand.id],
        );
        if (updated.rowCount !== 1) {
          throw new Error("The cash service payment status could not be updated.");
        }
      }

      await customerClient.query(
        `INSERT INTO public.errand_events (
           errand_id,
           actor_id,
           event_type,
           from_status,
           to_status,
           note,
           metadata
         )
         VALUES (
           $1,
           NULL,
           'runner_cash_service_payment_recorded',
           $2,
           $2,
           $3,
           $4::jsonb
         )`,
        [
          errand.id,
          errand.status,
          `Runner recorded cash collection of ${currency} ${amount.toFixed(2)}.`,
          JSON.stringify({
            runnerRef: auth.runner.id,
            runnerJobId: id,
            paymentRecordId,
            amount,
            currency,
            method: "Cash",
            collectionReason: errand.service_payment_method === "cash" ? "service_fee" : "approved_route_change",
          }),
        ],
      );

      await customerClient.query("COMMIT");
      transactionStarted = false;

      return NextResponse.json(
        {
          ok: true,
          message: errand.service_payment_method === "cash"
            ? "Cash collection recorded. Cash does not change the in-app payment status."
            : "Approved additional-stop cash collection recorded. The original M-PESA payment remains paid.",
          paymentStatus: errand.service_payment_method === "in_app" ? "paid" : "unpaid",
          collectionStatus: "recorded",
          amount,
          currency,
          alreadyRecorded: inserted.rows.length === 0,
        },
        {
          headers: {
            "Cache-Control": "no-store, private",
          },
        },
      );
    } catch (cause) {
      if (transactionStarted) {
        await customerClient
          .query("ROLLBACK")
          .catch(() => undefined);
      }

      console.error(
        "[SaMi Runner payment] Cash collection failed.",
        cause instanceof Error
          ? cause.message
          : "Unknown error",
      );

      return errorResponse(
        "Cash payment could not be confirmed.",
        503,
      );
    } finally {
      customerClient.release();
    }
  } catch (cause) {
    console.error(
      "[SaMi Runner payment] Payment request failed.",
      cause instanceof Error
        ? cause.message
        : "Unknown error",
    );

    return errorResponse(
      "The payment could not be recorded.",
      503,
    );
  }
}