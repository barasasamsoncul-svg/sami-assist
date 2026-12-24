import { useCallback, useEffect, useRef, useState } from "react";
import * as Notifications from "expo-notifications";
import { AppState } from "react-native";
import { router } from "expo-router";

import { useRunnerCallMiniPlayer } from "@/features/runner-voice-calls/runner-call-mini-player-state";
import { apiRequest, type RunnerJob } from "@/api";

type RunnerVoiceCall = {
  id: string;
  jobId: string;
  callerType: "customer" | "runner";
  callerRef: string;
  calleeType: "customer" | "runner";
  calleeRef: string;
  status:
    | "ringing"
    | "active"
    | "rejected"
    | "ended"
    | "missed"
    | "failed";
};

type VoiceCallSyncResponse = {
  call: RunnerVoiceCall | null;
};

type RunnerJobsResponse = {
  active: RunnerJob[];
};

type IncomingCall = {
  callId: string;
  jobId: string;
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default function RunnerIncomingVoiceCallListener() {
  const activeCallPlayer = useRunnerCallMiniPlayer();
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
          `/api/runner/jobs/${encodeURIComponent(incomingCall.jobId)}/voice-call?callId=${encodeURIComponent(incomingCall.callId)}`,
        );

        if (
          !sync.call ||
          sync.call.status !== "ringing" ||
          sync.call.callerType !== "customer" ||
          sync.call.calleeType !== "runner"
        ) {
          setIncomingCall(null);
        }
        return;
      }

      const jobsResponse = await apiRequest<RunnerJobsResponse>("/api/runner/jobs");
      const activeJobs = Array.isArray(jobsResponse.active)
        ? jobsResponse.active
        : [];

      for (const job of activeJobs) {
        const result = await apiRequest<VoiceCallSyncResponse>(
          `/api/runner/jobs/${encodeURIComponent(job.id)}/voice-call`,
        );
        const call = result.call;

        if (
          !call ||
          call.status !== "ringing" ||
          call.callerType !== "customer" ||
          call.calleeType !== "runner" ||
          handledCallIdsRef.current.has(call.id)
        ) {
          continue;
        }

        handledCallIdsRef.current.add(call.id);
        setIncomingCall({ callId: call.id, jobId: job.id });
        break;
      }

      if (handledCallIdsRef.current.size > 30) {
        handledCallIdsRef.current = new Set(
          Array.from(handledCallIdsRef.current).slice(-15),
        );
      }
    } catch (cause) {
      console.warn(
        "[SaMi Runner Voice] Incoming-call check failed.",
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
        const jobId = typeof data.jobId === "string" ? data.jobId : "";
        if (!UUID_PATTERN.test(callId) || !UUID_PATTERN.test(jobId)) return;

        handledCallIdsRef.current.add(callId);
        setIncomingCall({ callId, jobId });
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
        id: incomingCall.jobId,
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
