import { NextResponse } from "next/server";

import { POST as recoverRunnerDispatch } from "../runner-dispatch/route";
import { POST as recoverRunnerIntegration } from "../runner-integration/route";
import { POST as recoverMessageNotifications } from "../message-notification-recovery/route";
import { POST as recoverVoiceCallStates } from "../voice-call-state-recovery/route";
import { POST as recoverVoiceCallInvitations } from "../voice-call-invitation-recovery/route";
import { POST as recoverReceiptEmails } from "../receipt-email-recovery/route";
import { POST as recoverMpesReversals } from "../mpesa-reversal-recovery/route";
import { POST as recoverPaymentDueNotifications } from "../payment-due-notification-recovery/route";
import { POST as recoverRunnerPayoutSync } from "../runner-payout-sync-recovery/route";
import { POST as recoverMpesaStkReconciliation } from "../mpesa-stk-reconciliation/route";
import { POST as recoverRunnerPerformanceQuarterlyClose } from "../runner-performance/quarterly-close/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

type RecoveryHandler = (request: Request) => Promise<Response>;

const RECOVERY_TASKS: Array<{
  name: string;
  path: string;
  handler: RecoveryHandler;
}> = [
  {
    name: "runner-dispatch",
    path: "/api/internal/runner-dispatch",
    handler: recoverRunnerDispatch,
  },
  {
    name: "runner-integration",
    path: "/api/internal/runner-integration",
    handler: recoverRunnerIntegration,
  },
  {
    name: "message-notifications",
    path: "/api/internal/message-notification-recovery",
    handler: recoverMessageNotifications,
  },
  {
    name: "voice-call-states",
    path: "/api/internal/voice-call-state-recovery",
    handler: recoverVoiceCallStates,
  },
  {
    name: "voice-call-invitations",
    path: "/api/internal/voice-call-invitation-recovery",
    handler: recoverVoiceCallInvitations,
  },
  {
    name: "receipt-emails",
    path: "/api/internal/receipt-email-recovery",
    handler: recoverReceiptEmails,
  },
  {
    name: "mpesa-reversals",
    path: "/api/internal/mpesa-reversal-recovery",
    handler: recoverMpesReversals,
  },
  {
    name: "payment-due-notifications",
    path: "/api/internal/payment-due-notification-recovery",
    handler: recoverPaymentDueNotifications,
  },
  {
    name: "runner-payout-sync",
    path: "/api/internal/runner-payout-sync-recovery",
    handler: recoverRunnerPayoutSync,
  },
  {
    name: "mpesa-stk-reconciliation",
    path: "/api/internal/mpesa-stk-reconciliation",
    handler: recoverMpesaStkReconciliation,
  },
  {
    name: "runner-performance-quarterly-close",
    path: "/api/internal/runner-performance/quarterly-close",
    handler: recoverRunnerPerformanceQuarterlyClose,
  },
];

function isAuthorized(request: Request, secret: string): boolean {
  return request.headers.get("authorization") === `Bearer ${secret}`;
}

/**
 * Hobby provides one 15-minute schedule window and a finite monthly run
 * allowance. One scheduled invocation fans out to all durable outbox
 * recovery handlers, so the fallback coverage fits within that allowance.
 *
 * Each original handler keeps its own authorization and transaction rules.
 * Invoking those handlers in-process avoids a network round trip through
 * Vercel Deployment Protection and preserves their existing error handling.
 */
export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) {
    return NextResponse.json(
      { ok: false, error: "CRON_SECRET is not configured." },
      { status: 503 },
    );
  }

  if (!isAuthorized(request, secret)) {
    return NextResponse.json(
      { ok: false, error: "Unauthorized." },
      { status: 401 },
    );
  }

  const results: Array<{
    task: string;
    status: number;
    ok: boolean;
  }> = [];

  for (const task of RECOVERY_TASKS) {
    try {
      const response = await task.handler(
        new Request(`https://sami.internal${task.path}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${secret}`,
          },
        }),
      );

      // Consume each in-process response before starting the next task.
      await response.text();

      results.push({
        task: task.name,
        status: response.status,
        ok: response.ok,
      });

      if (!response.ok) {
        console.error(
          "[SaMi Platform Recovery] A recovery handler failed.",
          { task: task.name, status: response.status },
        );
      }
    } catch (cause) {
      results.push({
        task: task.name,
        status: 500,
        ok: false,
      });
      console.error(
        "[SaMi Platform Recovery] A recovery handler threw.",
        {
          task: task.name,
          message: cause instanceof Error ? cause.message : "Unknown error",
        },
      );
    }
  }

  const failed = results.filter((result) => !result.ok);

  return NextResponse.json(
    {
      ok: failed.length === 0,
      tasks: results,
      failed: failed.map((result) => result.task),
    },
    {
      status: failed.length === 0 ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
