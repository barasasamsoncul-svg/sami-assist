import { useCallback, useEffect, useRef, useState } from "react";
import * as Notifications from "expo-notifications";
import { AppState, Platform } from "react-native";
import InCallManager from "react-native-incall-manager";
import {
  endNativeCall,
  getActiveNativeCalls,
  markNativeCallConnected,
} from "@/features/notifications/sami-voip-native";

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

async function dismissIncomingCallAlert(callId: string): Promise<void> {
  const identifier = `sami-runner-incoming-${callId}`;
  await Notifications.cancelScheduledNotificationAsync(identifier).catch(() => undefined);
  const presented = await Notifications.getPresentedNotificationsAsync().catch(() => []);
  await Promise.all(
    presented
      .filter((notice) => {
        const data = notice.request.content.data;
        return data?.type === "incoming_voice_call" && data?.callId === callId;
      })
      .map((notice) => Notifications.dismissNotificationAsync(notice.request.identifier).catch(() => undefined)),
  );
}

export default function RunnerIncomingVoiceCallListener() {
  const activeCallPlayer = useRunnerCallMiniPlayer();
  const [incomingCall, setIncomingCall] = useState<IncomingCall | null>(null);

  const pollBusyRef = useRef(false);
  const handledCallIdsRef = useRef<Set<string>>(new Set());
  const appStateRef = useRef(AppState.currentState);

  const reconcileStaleIncomingCalls = useCallback(async () => {
    if (Platform.OS === "ios") {
      const nativeCalls = getActiveNativeCalls();
      await Promise.all(nativeCalls.map(async (nativeCall) => {
        const callId = nativeCall.callId;
        const resourceId = nativeCall.jobId;
        if (!callId || !resourceId) return;
        try {
          const sync = await apiRequest<VoiceCallSyncResponse>(
            `/api/runner/jobs/${encodeURIComponent(resourceId)}/voice-call?callId=${encodeURIComponent(callId)}`,
          );
          if (sync.call?.status === "active") {
            markNativeCallConnected(callId);
          } else if (sync.call?.status !== "ringing") {
            endNativeCall(callId, "remoteEnded");
          }
        } catch {
          // Preserve the native call until server state can be confirmed.
        }
      }));
    }

    const presented = await Notifications.getPresentedNotificationsAsync().catch(() => []);
    await Promise.all(presented.map(async (notice) => {
      const data = notice.request.content.data;
      const callId = typeof data?.callId === "string" ? data.callId : "";
      const resourceId = typeof data?.jobId === "string" ? data.jobId : "";
      if (data?.type !== "incoming_voice_call" || !callId || !resourceId) return;
      try {
        const sync = await apiRequest<VoiceCallSyncResponse>(
          `/api/runner/jobs/${encodeURIComponent(resourceId)}/voice-call?callId=${encodeURIComponent(callId)}`,
        );
        if (sync.call?.status !== "ringing") {
          await dismissIncomingCallAlert(callId);
        }
      } catch {
        // A transient network error must not hide a live incoming call.
      }
    }));
  }, []);

  const pollIncomingCalls = useCallback(async () => {
    // iOS incoming calls arrive through native PushKit and are presented by CallKit.
    if (Platform.OS === "ios") return;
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

        if (!sync.call || sync.call.status !== "ringing") {
          await dismissIncomingCallAlert(incomingCall.callId);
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
    const subscription =
      Notifications.addNotificationResponseReceivedListener((response) => {
        const data = response.notification.request.content.data;
        if (data?.type !== "incoming_voice_call") return;

        const callId = typeof data.callId === "string" ? data.callId : "";
        const action = response.actionIdentifier;
        if (
          !callId ||
          (action !== Notifications.DEFAULT_ACTION_IDENTIFIER &&
            action !== "answer" &&
            action !== "decline")
        ) {
          return;
        }

        handledCallIdsRef.current.add(callId);
        setIncomingCall((current) =>
          current?.callId === callId ? null : current,
        );
      });

    const cancellationSubscription =
      Notifications.addNotificationReceivedListener((notification) => {
        const data = notification.request.content.data;
        const isAnswered = data?.type === "incoming_voice_call_answered";
        if (!isAnswered && data?.type !== "incoming_voice_call_cancelled") return;

        const callId = typeof data.callId === "string" ? data.callId : "";
        if (!callId) return;

        if (Platform.OS === "ios") {
          if (isAnswered) markNativeCallConnected(callId);
          else endNativeCall(callId, "remoteEnded");
        }
        void dismissIncomingCallAlert(callId);
        handledCallIdsRef.current.add(callId);
        setIncomingCall((current) =>
          current?.callId === callId ? null : current,
        );
      });

    return () => {
      subscription.remove();
      cancellationSubscription.remove();
    };
  }, []);

  useEffect(() => {
    void pollIncomingCalls();
    void reconcileStaleIncomingCalls();

    const timer = setInterval(() => {
      if (appStateRef.current === "active") void pollIncomingCalls();
    }, 4000);
    const reconciliationTimer = setInterval(() => {
      if (appStateRef.current === "active") void reconcileStaleIncomingCalls();
    }, 15000);

    const subscription = AppState.addEventListener("change", (nextState) => {
      appStateRef.current = nextState;
      if (nextState === "active") {
        void pollIncomingCalls();
        void reconcileStaleIncomingCalls();
      }
    });

    return () => {
      clearInterval(timer);
      clearInterval(reconciliationTimer);
      subscription.remove();
    };
  }, [pollIncomingCalls, reconcileStaleIncomingCalls]);

  // The in-app ringer is only for a call recipient while the app is
  // foregrounded. The native notification channel handles background sound.
  useEffect(() => {
    if (!incomingCall) return;

    const stopRingtone = () => {
      try {
        InCallManager.stopRingtone();
      } catch {
        // The ringtone may already have stopped after a state transition.
      }
    };

    const startRingtone = () => {
      if (appStateRef.current !== "active") return;
      try {
        InCallManager.startRingtone(
          "_DEFAULT_",
          [0, 400, 200, 400],
          "playAndRecord",
          60,
        );
      } catch (cause) {
        console.warn(
          "[SaMi Runner Voice] Incoming ringtone could not start.",
          cause instanceof Error ? cause.message : "Unknown error",
        );
      }
    };

    startRingtone();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") startRingtone();
      else stopRingtone();
    });

    return () => {
      subscription.remove();
      stopRingtone();
    };
  }, [incomingCall?.callId]);

  // Incoming-call UI is provided by the operating system notification.
  // Answering that notification is handled by RunnerNotificationNavigation.
  return null;
}
