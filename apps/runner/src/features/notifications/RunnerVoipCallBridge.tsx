import { useCallback, useEffect, useRef } from "react";
import { AppState, Platform } from "react-native";
import { router } from "expo-router";
import InCallManager from "react-native-incall-manager";

import { apiRequest } from "@/api";
import {
  acknowledgeNativeVoipCallAction,
  addNativeVoipListener,
  getNativeVoipRegistration,
  getPendingVoipCallActions,
  registerNativeVoip,
} from "@/features/notifications/sami-voip-native";

async function syncRunnerVoipDevice(
  action: "register" | "unregister",
  token: string,
  environment: "sandbox" | "production",
) {
  if (!token) return;

  await apiRequest("/api/notifications/voip-devices", {
    method: "POST",
    body: { action, token, environment },
  });
}

export default function RunnerVoipCallBridge() {
  const processingRef = useRef(false);
  const routedAnswerActionsRef = useRef(new Set<string>());
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const processActionsRef = useRef<() => Promise<void>>(async () => {});

  const processActions = useCallback(async () => {
    if (processingRef.current) return;
    processingRef.current = true;
    let retryNeeded = false;

    try {
      // Keep native CallKit events until the server confirms each API action.
      while (true) {
        // An answer remains in native storage until the call screen confirms
        // the server-side answer. Do not route it repeatedly while it is pending.
        const actions = getPendingVoipCallActions().filter(
          (item) => item.action !== "answer" || !routedAnswerActionsRef.current.has(item.actionId),
        );
        if (actions.length === 0) break;

        for (const action of actions) {
          try {
            if (action.action === "open") {
              if (!action.callId || !action.jobId) {
                acknowledgeNativeVoipCallAction(action.actionId);
                continue;
              }

              router.push({
                pathname: "/(app)/errand/[id]/voice-call",
                params: {
                  id: action.jobId,
                  callId: action.callId,
                  acceptIncoming: "0",
                  customerName: action.callerName || "Customer",
                },
              } as never);
              acknowledgeNativeVoipCallAction(action.actionId);
              continue;
            } else if (action.action === "answer") {
              if (!action.callId || !action.jobId) {
                // Corrupt persisted native actions cannot be retried. Remove
                // them instead of scheduling an endless retry loop.
                acknowledgeNativeVoipCallAction(action.actionId);
                continue;
              }

              router.push({
                pathname: "/(app)/errand/[id]/voice-call",
                params: {
                  id: action.jobId,
                  callId: action.callId,
                  acceptIncoming: "1",
                  customerName: action.callerName || "Customer",
                },
              } as never);
              routedAnswerActionsRef.current.add(action.actionId);
              // The call screen acknowledges this only after the answer API succeeds.
              continue;
            } else if (action.action === "unanswered") {
              if (!action.callId || !action.jobId) {
                acknowledgeNativeVoipCallAction(action.actionId);
                continue;
              }

              await apiRequest(
                "/api/runner/jobs/" +
                  encodeURIComponent(action.jobId) +
                  "/voice-call?callId=" +
                  encodeURIComponent(action.callId),
              );
            } else if (action.action === "answer_timeout") {
              if (!action.callId || !action.jobId) {
                acknowledgeNativeVoipCallAction(action.actionId);
                continue;
              }

              await apiRequest(
                "/api/runner/jobs/" +
                  encodeURIComponent(action.jobId) +
                  "/voice-call",
                {
                  method: "POST",
                  body: { action: "fail", callId: action.callId },
                },
              );
            } else if (action.action === "reject" || action.action === "end") {
              if (!action.callId || !action.jobId) {
                acknowledgeNativeVoipCallAction(action.actionId);
                continue;
              }

              await apiRequest(
                "/api/runner/jobs/" +
                  encodeURIComponent(action.jobId) +
                  "/voice-call",
                {
                  method: "POST",
                  body: { action: action.action, callId: action.callId },
                },
              );
            } else if (action.action === "audio_activated") {
              InCallManager.start({ media: "audio" });
            } else if (action.action === "audio_deactivated" || action.action === "provider_reset") {
              InCallManager.stop();
            }

            acknowledgeNativeVoipCallAction(action.actionId);
          } catch (cause) {
            console.warn(
              "[SaMi Runner VoIP] Call action remains queued for retry.",
              cause instanceof Error ? cause.message : "Unknown error",
            );
            retryNeeded = true;
            break;
          }
        }

        if (retryNeeded) break;
      }
    } finally {
      processingRef.current = false;

      if (retryNeeded && AppState.currentState === "active") {
        if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
        retryTimerRef.current = setTimeout(() => {
          retryTimerRef.current = null;
          void processActionsRef.current();
        }, 5000);
      }
    }
  }, []);

  processActionsRef.current = processActions;

  const registerCurrentToken = useCallback(async () => {
    const registration = getNativeVoipRegistration();
    if (!registration.token) return;

    await syncRunnerVoipDevice(
      "register",
      registration.token,
      registration.environment,
    );
  }, []);

  useEffect(() => {
    if (Platform.OS === "android") {
      void processActions();
      const pollTimer = setInterval(() => void processActions(), 1200);
      const appStateSubscription = AppState.addEventListener("change", (state) => {
        if (state === "active") void processActions();
      });
      return () => {
        clearInterval(pollTimer);
        appStateSubscription.remove();
        if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      };
    }

    if (Platform.OS !== "ios") return;

    const tokenSubscription = addNativeVoipListener(
      "onVoipToken",
      (payload: { token?: string; environment?: "sandbox" | "production" }) => {
        if (!payload.token || !payload.environment) return;
        void syncRunnerVoipDevice(
          "register",
          payload.token,
          payload.environment,
        ).catch((cause) => {
          console.warn(
            "[SaMi Runner VoIP] Device registration failed.",
            cause instanceof Error ? cause.message : "Unknown error",
          );
        });
      },
    );

    const invalidationSubscription = addNativeVoipListener(
      "onVoipTokenInvalidated",
      (payload: { token?: string; environment?: "sandbox" | "production" }) => {
        if (!payload.token || !payload.environment) return;
        void syncRunnerVoipDevice(
          "unregister",
          payload.token,
          payload.environment,
        ).catch(() => undefined);
      },
    );

    const actionSubscription = addNativeVoipListener(
      "onCallActionAvailable",
      () => void processActions(),
    );

    registerNativeVoip();
    void registerCurrentToken().catch((cause) => {
      console.warn(
        "[SaMi Runner VoIP] Saved device token registration failed.",
        cause instanceof Error ? cause.message : "Unknown error",
      );
    });
    void processActions();

    const appStateSubscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        void registerCurrentToken().catch(() => undefined);
        void processActions();
      }
    });

    return () => {
      tokenSubscription.remove();
      invalidationSubscription.remove();
      actionSubscription.remove();
      appStateSubscription.remove();
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    };
  }, [processActions, registerCurrentToken]);

  return null;
}
