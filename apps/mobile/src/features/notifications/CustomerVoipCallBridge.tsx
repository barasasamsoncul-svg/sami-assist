import { useCallback, useEffect, useRef } from "react";
import { AppState, Platform } from "react-native";
import { router } from "expo-router";

import { apiRequest } from "@/api";
import {
  addNativeVoipListener,
  consumePendingVoipCallActions,
  getNativeVoipRegistration,
  registerNativeVoip,
  type SaMiVoipCallAction,
} from "@/features/notifications/sami-voip-native";

async function syncCustomerVoipDevice(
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

export default function CustomerVoipCallBridge() {
  const processingRef = useRef(false);
  const handledRef = useRef<Set<string>>(new Set());

  const processActions = useCallback(async () => {
    if (processingRef.current) return;
    processingRef.current = true;

    try {
      // Drain until the native queue is empty. A new CallKit action can
      // arrive while a previous action is awaiting its server request.
      while (true) {
        const actions = consumePendingVoipCallActions();
        if (actions.length === 0) break;

        for (const action of actions) {
        const key = action.action + ":" + action.callId;
        if (handledRef.current.has(key)) continue;
        handledRef.current.add(key);

        if (handledRef.current.size > 80) {
          handledRef.current = new Set(Array.from(handledRef.current).slice(-40));
        }

        if (action.action === "answer" && action.callId && action.errandId) {
          router.push({
            pathname: "/(app)/errand/[id]/runner-call",
            params: {
              id: action.errandId,
              callId: action.callId,
              runnerName: action.callerName || "Your Runner",
            },
          } as never);
          continue;
        }

        if (
          action.action === "unanswered" &&
          action.callId &&
          action.errandId
        ) {
          await apiRequest(
            "/api/customer/errands/" +
              encodeURIComponent(action.errandId) +
              "/voice-call?callId=" +
              encodeURIComponent(action.callId),
          ).catch((cause) => {
            console.warn(
              "[SaMi Customer VoIP] Missed-call expiry could not be reconciled.",
              cause instanceof Error ? cause.message : "Unknown error",
            );
          });
          continue;
        }

        if (
          (action.action === "reject" || action.action === "end") &&
          action.callId &&
          action.errandId
        ) {
          await apiRequest(
            "/api/customer/errands/" + encodeURIComponent(action.errandId) + "/voice-call",
            {
              method: "POST",
              body: { action: action.action, callId: action.callId },
            },
          ).catch((cause) => {
            console.warn(
              "[SaMi Customer VoIP] Call action could not be synchronized.",
              cause instanceof Error ? cause.message : "Unknown error",
            );
          });
        }
        }
      }
    } finally {
      processingRef.current = false;
    }
  }, []);

  const registerCurrentToken = useCallback(async () => {
    const registration = getNativeVoipRegistration();
    if (!registration.token) return;

    await syncCustomerVoipDevice(
      "register",
      registration.token,
      registration.environment,
    );
  }, []);

  useEffect(() => {
    if (Platform.OS !== "ios") return;

    const tokenSubscription = addNativeVoipListener(
      "onVoipToken",
      (payload: { token?: string; environment?: "sandbox" | "production" }) => {
        if (!payload.token || !payload.environment) return;
        void syncCustomerVoipDevice(
          "register",
          payload.token,
          payload.environment,
        ).catch((cause) => {
          console.warn(
            "[SaMi Customer VoIP] Device registration failed.",
            cause instanceof Error ? cause.message : "Unknown error",
          );
        });
      },
    );

    const invalidationSubscription = addNativeVoipListener(
      "onVoipTokenInvalidated",
      (payload: { token?: string; environment?: "sandbox" | "production" }) => {
        if (!payload.token || !payload.environment) return;
        void syncCustomerVoipDevice(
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
        "[SaMi Customer VoIP] Saved device token registration failed.",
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
    };
  }, [processActions, registerCurrentToken]);

  return null;
}
