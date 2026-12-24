import { useCallback, useEffect, useRef, useState } from "react";
import * as Notifications from "expo-notifications";
import { AppState } from "react-native";
import { router } from "expo-router";

import { useCustomerCallMiniPlayer } from "@/features/errands/customer-call-mini-player-state";
import { apiRequest, dispatchGet } from "@/api";

type CustomerErrand = {
  id: string;
  title?: string | null;
  status: string;
};

type CustomerErrandsResponse = {
  errands: CustomerErrand[];
};

type IncomingVoiceCall = {
  id: string;
  status: string;
  callerType: "customer" | "runner";
  calleeType: "customer" | "runner";
};

type VoiceCallSyncResponse = {
  call: IncomingVoiceCall | null;
};

type IncomingCall = {
  callId: string;
  errandId: string;
  errandTitle: string;
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ELIGIBLE_ERRAND_STATUSES = new Set([
  "assigned",
  "accepted",
  "in_progress",
  "completion_submitted",
]);

export default function CustomerIncomingVoiceCallListener() {
  const activeCallPlayer = useCustomerCallMiniPlayer();
  const [incomingCall, setIncomingCall] = useState<IncomingCall | null>(null);

  const pollBusyRef = useRef(false);
  const handledCallIdsRef = useRef<Set<string>>(new Set());
  const presentedCallIdRef = useRef("");
  const appStateRef = useRef(AppState.currentState);

  const pollIncomingCalls = useCallback(async () => {
    if (pollBusyRef.current || appStateRef.current !== "active") return;

    // An active call already owns this device's audio session.
    if (activeCallPlayer) {
      if (incomingCall) setIncomingCall(null);
      return;
    }

    pollBusyRef.current = true;

    try {
      if (incomingCall) {
        const sync = await apiRequest<VoiceCallSyncResponse>(
          `/api/customer/errands/${encodeURIComponent(incomingCall.errandId)}/voice-call?callId=${encodeURIComponent(incomingCall.callId)}`,
        );

        if (
          !sync.call ||
          sync.call.status !== "ringing" ||
          sync.call.callerType !== "runner" ||
          sync.call.calleeType !== "customer"
        ) {
          setIncomingCall(null);
        }
        return;
      }

      const result = await dispatchGet<CustomerErrandsResponse>("errands");
      const activeErrands = Array.isArray(result.errands)
        ? result.errands.filter(
            (errand) =>
              Boolean(errand.id) &&
              ELIGIBLE_ERRAND_STATUSES.has(errand.status),
          )
        : [];

      const callResults = await Promise.allSettled(
        activeErrands.map(async (errand) => {
          const sync = await apiRequest<VoiceCallSyncResponse>(
            `/api/customer/errands/${encodeURIComponent(errand.id)}/voice-call`,
          );
          const call = sync.call;

          if (
            !call ||
            call.status !== "ringing" ||
            call.callerType !== "runner" ||
            call.calleeType !== "customer" ||
            handledCallIdsRef.current.has(call.id)
          ) {
            return null;
          }

          return {
            callId: call.id,
            errandId: errand.id,
            errandTitle: errand.title?.trim() || "Your active errand",
          };
        }),
      );

      for (const result of callResults) {
        if (result.status !== "fulfilled" || !result.value) continue;
        if (appStateRef.current !== "active") break;

        handledCallIdsRef.current.add(result.value.callId);
        setIncomingCall(result.value);
        break;
      }

      if (handledCallIdsRef.current.size > 30) {
        handledCallIdsRef.current = new Set(
          Array.from(handledCallIdsRef.current).slice(-15),
        );
      }
    } catch (cause) {
      console.warn(
        "[SaMi Customer Voice] Incoming-call check failed.",
        cause instanceof Error ? cause.message : "Unknown error",
      );
    } finally {
      pollBusyRef.current = false;
    }
  }, [incomingCall, activeCallPlayer]);

  useEffect(() => {
    const received = Notifications.addNotificationReceivedListener(
      (notification) => {
        const data = notification.request.content.data;
        if (data?.type !== "incoming_voice_call" || activeCallPlayer) return;

        const callId = typeof data.callId === "string" ? data.callId : "";
        const errandId = typeof data.errandId === "string" ? data.errandId : "";
        if (!UUID_PATTERN.test(callId) || !UUID_PATTERN.test(errandId)) return;

        handledCallIdsRef.current.add(callId);
        setIncomingCall({
          callId,
          errandId,
          errandTitle: "Your active errand",
        });
      },
    );

    const response = Notifications.addNotificationResponseReceivedListener(
      (notificationResponse) => {
        const data = notificationResponse.notification.request.content.data;
        if (data?.type !== "incoming_voice_call") return;

        const callId = typeof data.callId === "string" ? data.callId : "";
        if (!UUID_PATTERN.test(callId)) return;

        handledCallIdsRef.current.add(callId);
        setIncomingCall((current) =>
          current?.callId === callId ? null : current,
        );
      },
    );

    return () => {
      received.remove();
      response.remove();
    };
  }, [activeCallPlayer]);

  useEffect(() => {
    if (!incomingCall) {
      presentedCallIdRef.current = "";
      return;
    }
    if (
      activeCallPlayer ||
      appStateRef.current !== "active" ||
      presentedCallIdRef.current === incomingCall.callId
    ) {
      return;
    }

    presentedCallIdRef.current = incomingCall.callId;
    router.push({
      pathname: "/(app)/errand/[id]/incoming-call",
      params: {
        id: incomingCall.errandId,
        callId: incomingCall.callId,
      },
    } as never);
  }, [incomingCall, activeCallPlayer]);

  useEffect(() => {
    void pollIncomingCalls();

    const timer = setInterval(() => {
      if (appStateRef.current === "active") void pollIncomingCalls();
    }, 4000);

    const subscription = AppState.addEventListener("change", (nextState) => {
      appStateRef.current = nextState;
      if (nextState === "active") void pollIncomingCalls();
    });

    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [pollIncomingCalls]);

  return null;
}
