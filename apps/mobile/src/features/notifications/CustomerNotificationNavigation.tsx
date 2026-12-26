import { useCallback, useEffect, useRef } from "react";
import * as Notifications from "expo-notifications";
import { AppState } from "react-native";
import { router } from "expo-router";
import { apiRequest } from "@/api";
import {
  acknowledgePendingCallDecline,
  getPendingCallDeclines,
} from "@/features/notifications/pending-call-declines";
import {
  acknowledgePendingCallEnd,
  getPendingCallEnds,
} from "@/features/notifications/pending-call-ends";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function getErrorCode(cause: unknown): string {
  return cause instanceof Error
    ? String((cause as Error & { code?: string }).code ?? "")
    : "";
}

function isFinalDeclineError(cause: unknown): boolean {
  const message = cause instanceof Error ? cause.message : String(cause);
  return getErrorCode(cause) === "CALL_NOT_ACTIVE" ||
    getErrorCode(cause) === "CALL_TERMINAL" ||
    /already ended|no longer available|not a participant|not available to your|only the invited|no longer assigned/i.test(message);
}

function isFinalCallEndError(cause: unknown): boolean {
  const message = cause instanceof Error ? cause.message : String(cause);
  const status = cause instanceof Error
    ? (cause as Error & { status?: number }).status
    : undefined;
  return ["CALL_NOT_ACTIVE", "CALL_TERMINAL"].includes(getErrorCode(cause)) ||
    status === 404 ||
    status === 409 ||
    /already ended|call not found|no longer active|no longer available|not available to your|not a participant/i.test(message);
}

export default function CustomerNotificationNavigation() {
  const handledRef = useRef(new Set<string>());
  const processingDeclinesRef = useRef(false);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const processDeclinesRef = useRef<() => Promise<void>>(async () => {});
  const processingCallEndsRef = useRef(false);
  const callEndRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const processCallEndsRef = useRef<() => Promise<void>>(async () => {});

  const processPendingDeclines = useCallback(async () => {
    if (processingDeclinesRef.current) return;
    processingDeclinesRef.current = true;
    let retryNeeded = false;

    try {
      const pending = await getPendingCallDeclines();
      for (const item of pending) {
        try {
          await apiRequest(
            `/api/customer/errands/${encodeURIComponent(item.resourceId)}/voice-call`,
            {
              method: "POST",
              body: { action: "reject", callId: item.callId },
            },
          );
          await acknowledgePendingCallDecline(item.callId);
        } catch (cause) {
          if (isFinalDeclineError(cause)) {
            await acknowledgePendingCallDecline(item.callId);
            continue;
          }

          console.warn(
            "[SaMi Customer Notifications] Decline remains queued for retry.",
            cause instanceof Error ? cause.message : "Unknown error",
          );
          retryNeeded = true;
          break;
        }
      }
    } finally {
      processingDeclinesRef.current = false;
      if (retryNeeded && AppState.currentState === "active") {
        if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
        retryTimerRef.current = setTimeout(() => {
          retryTimerRef.current = null;
          void processDeclinesRef.current();
        }, 5000);
      }
    }
  }, []);

  processDeclinesRef.current = processPendingDeclines;

  const processPendingCallEnds = useCallback(async () => {
    if (processingCallEndsRef.current) return;
    processingCallEndsRef.current = true;
    let retryNeeded = false;

    try {
      const pending = await getPendingCallEnds();
      for (const item of pending) {
        try {
          await apiRequest(
            `/api/customer/errands/${encodeURIComponent(item.resourceId)}/voice-call`,
            {
              method: "POST",
              body: { action: "end", callId: item.callId },
            },
          );
          await acknowledgePendingCallEnd(item.callId);
        } catch (cause) {
          if (isFinalCallEndError(cause)) {
            await acknowledgePendingCallEnd(item.callId);
            continue;
          }
          console.warn(
            "[SaMi Customer Notifications] Call end remains queued for retry.",
            cause instanceof Error ? cause.message : "Unknown error",
          );
          retryNeeded = true;
          break;
        }
      }
    } finally {
      processingCallEndsRef.current = false;
      if (retryNeeded && AppState.currentState === "active") {
        if (callEndRetryTimerRef.current) clearTimeout(callEndRetryTimerRef.current);
        callEndRetryTimerRef.current = setTimeout(() => {
          callEndRetryTimerRef.current = null;
          void processCallEndsRef.current();
        }, 5000);
      }
    }
  }, []);

  processCallEndsRef.current = processPendingCallEnds;

  useEffect(() => {
    let active = true;

    const handleResponse = async (response: Notifications.NotificationResponse) => {
      if (!active) return;
      const notification = response.notification;
      const responseId = notification.request.identifier;
      if (handledRef.current.has(responseId)) return;
      const data = notification.request.content.data;
      const action = response.actionIdentifier;

      if (data?.type === "errand_payment_due") {
        const errandId = typeof data.errandId === "string" ? data.errandId : "";
        if (!UUID_PATTERN.test(errandId) || action !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
        handledRef.current.add(responseId);
        router.push({
          pathname: "/(app)/errand/[id]/completion-payment",
          params: { id: errandId },
        } as never);
        void Notifications.dismissNotificationAsync(responseId).catch(() => undefined);
        void Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
        return;
      }

      if (data?.type === "incoming_voice_call") {
        const errandId = typeof data.errandId === "string" ? data.errandId : "";
        const callId = typeof data.callId === "string" ? data.callId : "";
        if (!UUID_PATTERN.test(errandId) || !UUID_PATTERN.test(callId)) return;
        if (
          action !== "open_call" &&
          action !== "decline" &&
          action !== "answer" &&
          action !== Notifications.DEFAULT_ACTION_IDENTIFIER
        ) return;

        // Notification interaction only opens the incoming-call screen.
        // Explicit accept/decline happens on that screen, not in the OS banner.
        handledRef.current.add(responseId);
        router.push({
          pathname: "/(app)/errand/[id]/runner-call",
          params: { id: errandId, callId, acceptIncoming: "0" },
        } as never);
        void Notifications.dismissNotificationAsync(responseId).catch(() => undefined);
        void Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
        return;
      }

      if (
        action === Notifications.DEFAULT_ACTION_IDENTIFIER &&
        (data?.type === "voice_call_missed" || data?.type === "errand_message")
      ) {
        const errandId = typeof data.errandId === "string" ? data.errandId : "";
        if (!UUID_PATTERN.test(errandId)) return;

        // Recheck active-errand authorization at the moment of navigation.
        try {
          await apiRequest(
            `/api/customer/errands/${encodeURIComponent(errandId)}/messages?view=messages`,
          );
        } catch {
          handledRef.current.add(responseId);
          await Notifications.dismissNotificationAsync(responseId).catch(() => undefined);
          await Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
          return;
        }

        if (!active) return;
        handledRef.current.add(responseId);
        router.push({
          pathname: "/(app)/errand/[id]/messages",
          params: { id: errandId },
        } as never);
        void Notifications.dismissNotificationAsync(responseId).catch(() => undefined);
        void Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
      }
    };

    const subscription = Notifications.addNotificationResponseReceivedListener(
      (response) => void handleResponse(response),
    );

    void Notifications.getLastNotificationResponseAsync()
      .then((response) => {
        if (active && response) void handleResponse(response);
      })
      .catch(() => undefined);

    void processPendingDeclines();
    void processPendingCallEnds();

    const appStateSubscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        void processPendingDeclines();
        void processPendingCallEnds();
      }
    });

    return () => {
      active = false;
      subscription.remove();
      appStateSubscription.remove();
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      if (callEndRetryTimerRef.current) clearTimeout(callEndRetryTimerRef.current);
      retryTimerRef.current = null;
      callEndRetryTimerRef.current = null;
    };
  }, [processPendingCallEnds, processPendingDeclines]);

  return null;
}
