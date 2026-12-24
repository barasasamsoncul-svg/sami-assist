
import { useCallback, useEffect, useRef, useState } from "react";
import * as Notifications from "expo-notifications";
import {
  AppState,
  ActivityIndicator,
  Modal,
  Pressable,
  StatusBar,
  Text,
  View,
} from "react-native";
import { router } from "expo-router";
import InCallManager from "react-native-incall-manager";
import { useRunnerCallMiniPlayer } from "@/features/runner-voice-calls/runner-call-mini-player-state";
import { Ionicons } from "@expo/vector-icons";

import { apiRequest, type RunnerJob } from "@/api";
import { useRunnerTheme } from "@/theme";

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
  customerName: string;
  errandTitle: string;
};

export default function RunnerIncomingVoiceCallListener() {
  const { colors, mode, showOverlay } = useRunnerTheme();
  const activeCallPlayer = useRunnerCallMiniPlayer();

  const [incomingCall, setIncomingCall] =
    useState<IncomingCall | null>(null);

  const [declining, setDeclining] = useState(false);

  const pollBusyRef = useRef(false);
  const handledCallIdsRef = useRef<Set<string>>(new Set());
  const appStateRef = useRef(AppState.currentState);

  const pollIncomingCalls = useCallback(async () => {
    if (pollBusyRef.current || appStateRef.current !== "active") return;

    // Never surface a second incoming call over an already-running call.
    if (activeCallPlayer) {
      if (incomingCall) setIncomingCall(null);
      return;
    }

    pollBusyRef.current = true;

    try {
      // Check an already displayed incoming call before searching
      // for another call. This allows the modal to dismiss when
      // the Customer rejects, ends or misses the call.
      if (incomingCall) {
        const sync = await apiRequest<VoiceCallSyncResponse>(
          `/api/runner/jobs/${encodeURIComponent(incomingCall.jobId)}/voice-call?callId=${encodeURIComponent(incomingCall.callId)}`,
        );

        if (
          !sync.call ||
          sync.call.status !== "ringing"
        ) {
          setIncomingCall(null);
        }

        return;
      }

      const jobsResponse =
        await apiRequest<RunnerJobsResponse>("/api/runner/jobs");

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

        setIncomingCall({
          callId: call.id,
          jobId: job.id,
          customerName: job.customerName?.trim() || "Customer",
          errandTitle: job.title?.trim() || "Active errand",
        });

        break;
      }

      // Keep the set bounded during long Runner sessions.
      if (handledCallIdsRef.current.size > 30) {
        const recentIds = Array.from(handledCallIdsRef.current).slice(-15);
        handledCallIdsRef.current = new Set(recentIds);
      }
    } catch (cause) {
      // A temporary polling failure must not interrupt the Runner app.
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
    Notifications.addNotificationResponseReceivedListener(
      (response) => {
        if (
          response.actionIdentifier !==
          Notifications.DEFAULT_ACTION_IDENTIFIER
        ) {
          return;
        }

        const data =
          response.notification.request.content.data;

        if (data?.type !== "incoming_voice_call") {
          return;
        }

        const callId =
          typeof data.callId === "string"
            ? data.callId
            : "";

        if (!callId) return;

        handledCallIdsRef.current.add(callId);

        setIncomingCall((current) =>
          current?.callId === callId ? null : current,
        );
      },
    );

  return () => subscription.remove();
}, []);

  useEffect(() => {
    void pollIncomingCalls();

    const timer = setInterval(() => {
      if (appStateRef.current === "active") {
        void pollIncomingCalls();
      }
    }, 4000);

    const subscription = AppState.addEventListener("change", (nextState) => {
      appStateRef.current = nextState;
      if (nextState === "active") {
        void pollIncomingCalls();
      }
    });

    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [pollIncomingCalls]);

  useEffect(() => {
    if (!incomingCall) return;

    const startRingtone = () => {
      if (appStateRef.current !== "active") return;
      try {
        InCallManager.startRingtone("_DEFAULT_", [0, 400, 200, 400], "playAndRecord", 60);
      } catch (cause) {
        console.warn(
          "[SaMi Runner Voice] Incoming ringtone could not start.",
          cause instanceof Error ? cause.message : "Unknown error",
        );
      }
    };

    const stopRingtone = () => {
      try {
        InCallManager.stopRingtone();
      } catch {
        // A ringtone may already have stopped after an app-state change.
      }
    };

    startRingtone();
    const appStateSubscription = AppState.addEventListener("change", (state) => {
      if (state === "active") startRingtone();
      else stopRingtone();
    });

    return () => {
      appStateSubscription.remove();
      stopRingtone();
    };
  }, [incomingCall?.callId]);

  const acceptCall = useCallback(() => {
    if (!incomingCall) return;

    const selectedCall = incomingCall;

    setIncomingCall(null);

    router.push({
      pathname: "/(app)/errand/[id]/voice-call",
      params: {
        id: selectedCall.jobId,
        callId: selectedCall.callId,
        customerName: selectedCall.customerName,
      },
    } as never);
  }, [incomingCall]);

  const declineCall = useCallback(async () => {
    if (!incomingCall || declining) return;

    setDeclining(true);

    try {
      await apiRequest(
        `/api/runner/jobs/${encodeURIComponent(incomingCall.jobId)}/voice-call`,
        {
          method: "POST",
          body: {
            action: "reject",
            callId: incomingCall.callId,
          },
        },
      );

      setIncomingCall(null);
    } catch (cause) {
      showOverlay({
        type: "error",
        title: "Unable to decline call",
        message:
          cause instanceof Error
            ? cause.message
            : "The incoming call could not be declined.",
        primaryAction: { label: "Close" },
      });
    } finally {
      setDeclining(false);
    }
  }, [incomingCall, declining, showOverlay]);

  return (
    <Modal
      visible={incomingCall !== null}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => undefined}
    >
      <StatusBar
        barStyle={mode === "dark" ? "light-content" : "dark-content"}
      />

      <View
        style={{
          flex: 1,
          justifyContent: "center",
          alignItems: "center",
          paddingHorizontal: 24,
          backgroundColor: colors.overlay,
        }}
      >
        <View
          style={{
            width: "100%",
            maxWidth: 390,
            borderRadius: 26,
            borderWidth: 1,
            borderColor: colors.borderStrong,
            padding: 24,
            backgroundColor: colors.surfaceRaised,
            alignItems: "center",
            gap: 16,
          }}
        >
          <View
            style={{
              width: 72,
              height: 72,
              borderRadius: 36,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: colors.blueSoft,
            }}
          >
            <Ionicons
              name="call"
              size={31}
              color={colors.blue}
            />
          </View>

          <Text
            style={{
              color: colors.text,
              fontSize: 21,
              fontWeight: "900",
              textAlign: "center",
            }}
          >
            Incoming SaMi call
          </Text>

          <Text
            style={{
              color: colors.text,
              fontSize: 17,
              fontWeight: "800",
              textAlign: "center",
            }}
          >
            {incomingCall?.customerName ?? "Customer"}
          </Text>

          <Text
            style={{
              color: colors.textMuted,
              fontSize: 13,
              lineHeight: 20,
              textAlign: "center",
            }}
          >
            {incomingCall?.errandTitle ?? "Active errand"}
          </Text>

          <View
            style={{
              width: "100%",
              flexDirection: "row",
              gap: 12,
              marginTop: 8,
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Decline incoming call"
              disabled={declining}
              onPress={() => void declineCall()}
              style={{
                flex: 1,
                minHeight: 54,
                borderRadius: 15,
                alignItems: "center",
                justifyContent: "center",
                flexDirection: "row",
                gap: 8,
                backgroundColor: colors.dangerSoft,
                borderWidth: 1,
                borderColor: colors.red,
                opacity: declining ? 0.6 : 1,
              }}
            >
              {declining ? (
                <ActivityIndicator color={colors.red} />
              ) : (
                <Ionicons
                  name="call"
                  size={19}
                  color={colors.red}
                  style={{ transform: [{ rotate: "135deg" }] }}
                />
              )}

              <Text
                style={{
                  color: colors.red,
                  fontSize: 13,
                  fontWeight: "900",
                }}
              >
                Decline
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Accept incoming call"
              disabled={declining}
              onPress={acceptCall}
              style={{
                flex: 1,
                minHeight: 54,
                borderRadius: 15,
                alignItems: "center",
                justifyContent: "center",
                flexDirection: "row",
                gap: 8,
                backgroundColor: colors.blueAction,
                opacity: declining ? 0.5 : 1,
              }}
            >
              <Ionicons
                name="call"
                size={19}
                color={colors.onBlue}
              />

              <Text
                style={{
                  color: colors.onBlue,
                  fontSize: 13,
                  fontWeight: "900",
                }}
              >
                Accept
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}
