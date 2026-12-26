import "server-only";

import { query } from "@/lib/db";
import { renderReceiptPdf } from "@/lib/receipts/pdf";

type ReceiptErrand = {
  id: string;
  public_code: string;
  status: string;
  title: string;
  category: string;
  description: string | null;
  pickup_location: string | null;
  destination_location: string | null;
  created_at: string;
  completed_at: string | null;
  service_fee_amount: string | number;
  transport_fare_amount: string | number | null;
  discount_amount: string | number | null;
  item_budget_amount: string | number | null;
  service_payment_method: string;
  payment_status: string;
  currency: string | null;
  customer_name: string;
  customer_email: string;
  runner_name: string | null;
};

function amount(value: string | number | null | undefined) {
  const parsed = Number(value ?? 0);
  return `KES ${(Number.isFinite(parsed) ? parsed : 0).toLocaleString("en-KE", { maximumFractionDigits: 2 })}`;
}

export async function buildErrandReceipt(errandId: string) {
  const result = await query<ReceiptErrand>(
    `SELECT e.id::text AS id, e.public_code, e.status, e.title, e.category,
            e.description, e.pickup_location, e.destination_location,
            e.created_at::text AS created_at, e.completed_at::text AS completed_at,
            e.service_fee_amount, e.transport_fare_amount, e.discount_amount,
            e.item_budget_amount, e.service_payment_method, e.payment_status,
            e.currency, u.full_name AS customer_name, u.email AS customer_email,
            p.runner_full_name AS runner_name
     FROM public.errands AS e
     JOIN public.users AS u ON u.id = e.customer_id
     LEFT JOIN public.customer_runner_assignment_projection AS p ON p.errand_id = e.id
     WHERE e.id = $1::uuid
     LIMIT 1`,
    [errandId],
  );
  const errand = result.rows[0];
  if (!errand || errand.status !== "completed") {
    throw new Error("COMPLETED_ERRAND_RECEIPT_REQUIRED");
  }
  if (!errand.customer_email?.trim()) throw new Error("CUSTOMER_EMAIL_UNAVAILABLE");

  const payments = await query<{
    record_type: string;
    amount: string | number;
    method: string;
    reference: string | null;
    status: string;
    created_at: string;
    notes: string | null;
  }>(
    `SELECT record_type, amount, method, reference, status,
            created_at::text AS created_at, notes
     FROM public.payment_records
     WHERE errand_id = $1::uuid
       AND record_type IN ('service_payment','refund')
     ORDER BY created_at ASC`,
    [errandId],
  );

  const refunds = payments.rows.filter((item) => item.record_type === "refund" && ["recorded", "reconciled"].includes(item.status));
  const refundTotal = refunds.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const fee = Number(errand.service_fee_amount || 0);
  const reversalStates = await query<{ status: string }>(
    "SELECT status FROM public.mpesa_reversal_outbox WHERE errand_id = $1::uuid",
    [errandId],
  );
  const refundPending = reversalStates.rows.some((row) => ["queued", "initiating", "submitted", "unknown"].includes(row.status));
  const refundFailed = reversalStates.rows.some((row) => row.status === "failed");

  const lines = [
    "SaMi Errands - Payment Receipt",
    `Receipt reference: SAMI-${errand.public_code}`,
    `Errand reference: ${errand.public_code}`,
    `Completed: ${errand.completed_at ? new Date(errand.completed_at).toLocaleString("en-KE", { timeZone: "Africa/Nairobi" }) : "Not recorded"}`,
    `Customer: ${errand.customer_name}`,
    `Runner: ${errand.runner_name || "SaMi Runner"}`,
    `Task: ${errand.title}`,
    `Category: ${errand.category.replaceAll("_", " ")}`,
    `Pickup: ${errand.pickup_location || "Not recorded"}`,
    `Destination: ${errand.destination_location || "Not recorded"}`,
    `Transport fare component: ${amount(errand.transport_fare_amount)}`,
    `Discount: ${amount(errand.discount_amount)}`,
    `Service fee total: ${amount(fee)}`,
    `Payment method: ${errand.service_payment_method === "in_app" ? "M-PESA (paid to SaMi)" : "Cash (collected by Runner)"}`,
    `Payment status: ${errand.service_payment_method === "cash" ? "Cash collection records shown below" : errand.payment_status}`,
    ...payments.rows.map((item) => `${item.record_type === "refund" ? "Refund" : "Payment"}: ${amount(item.amount)} · ${item.method} · ${item.status}${item.reference ? " · Ref " + item.reference : ""}`),
    `Refund total confirmed: ${amount(refundTotal)}`,
    `Refund status: ${refundPending ? "Reversal processing / awaiting Safaricom confirmation" : refundFailed ? "Reversal failed; contact SaMi support for reconciliation" : refundTotal > 0 ? "Refund recorded" : "No refund recorded"}`,
    `Goods / seller budget (separate; not part of SaMi service fee): ${errand.item_budget_amount == null ? "Not specified" : amount(errand.item_budget_amount)}`,
    "This receipt covers SaMi's errand service fee. Goods purchased from a seller are separate.",
  ];

  return {
    pdf: renderReceiptPdf(lines),
    filename: `SaMi-${errand.public_code}-receipt.pdf`,
    customerEmail: errand.customer_email,
    publicCode: errand.public_code,
  };
}
