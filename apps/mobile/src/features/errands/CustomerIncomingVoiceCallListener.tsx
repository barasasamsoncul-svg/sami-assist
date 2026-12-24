
import { useCallback, useEffect, useRef, useState } from "react";
import * as Notifications from "expo-notifications";
import {
  ActivityIndicator,
  AppState,
  Modal,
  Pressable,
  StatusBar,
  Text,
  View,
} from "react-native";
import { router } from "expo-router";
import InCallManager from "react-native-incall-manager";
import { useCustomerCallMiniPlayer } from "@/features/errands/customer-call-mini-player-state";
import { Ionicons } from "@expo/vector-icons";

import { apiRequest, dispatchGet } from "@/api";
import { useSaMiTheme } from "@/theme";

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

const ELIGIBLE_ERRAND_STATUSES = new Set([
  "assigned",
  "accepted",
  "in_progress",
  "completion_submitted",
]);

export default function CustomerIncomingVoiceCallListener() {
  const { colors, mode } = useSaMiTheme();
  const activeCallPlayer = useCustomerCallMiniPlayer();

  const [incomingCall, setIncomingCall] =
    useState<IncomingCall | null>(null);

  const [declining, setDeclining] = useState(false);
  const [actionError, setActionError] = useState("");

  const pollBusyRef = useRef(false);
  const handledCallIdsRef = useRef<Set<string>>(new Set());
  const appStateRef = useRef(AppState.currentState);

  const pollIncomingCalls = useCallback(async () => {
    if (
      pollBusyRef.current ||
      appStateRef.current !== "active"
    ) {
      return;
    }

    // Never surface a second incoming call over an already-running call.
    if (activeCallPlayer) {
      if (incomingCall) setIncomingCall(null);
      return;
    }

    pollBusyRef.current = true;

    try {
      // If the incoming-call modal is already open,
      // check whether the Runner is still calling.
      if (incomingCall) {
        const sync = await apiRequest<VoiceCallSyncResponse>(
          `/api/customer/errands/${encodeURIComponent(incomingCall.errandId)}/voice-call?callId=${encodeURIComponent(incomingCall.callId)}`,
        );

        if (!sync.call || sync.call.status !== "ringing") {
          setIncomingCall(null);
          setActionError("");
        }

        return;
      }

      const result = await dispatchGet<CustomerErrandsResponse>(
        "errands",
      );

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
        if (result.status !== "fulfilled" || !result.value) {
          continue;
        }

        if (appStateRef.current !== "active") break;

        const detectedCall = result.value;

        handledCallIdsRef.current.add(detectedCall.callId);

        setActionError("");
        setIncomingCall(detectedCall);

        break;
      }

      // Keep the handled-call collection bounded.
      if (handledCallIdsRef.current.size > 30) {
        const recentIds = Array.from(
          handledCallIdsRef.current,
        ).slice(-15);

        handledCallIdsRef.current = new Set(recentIds);
      }
    } catch (cause) {
      console.warn(
        "[SaMi Customer Voice] Incoming-call check failed.",
        cause instanceof Error
          ? cause.message
          : "Unknown error",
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

    const subscription = AppState.addEventListener(
      "change",
      (nextState) => {
        appStateRef.current = nextState;

        if (nextState === "active") {
          void pollIncomingCalls();
        }
      },
    );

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
          "[SaMi Customer Voice] Incoming ringtone could not start.",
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
    if (!incomingCall || declining) return;

    const selectedCall = incomingCall;

    setIncomingCall(null);
    setActionError("");

    router.push({
      pathname: "/(app)/errand/[id]/runner-call",
      params: {
        id: selectedCall.errandId,
        callId: selectedCall.callId,
      },
    } as never);
  }, [incomingCall, declining]);

  const declineCall = useCallback(async () => {
    if (!incomingCall || declining) return;

    setDeclining(true);
    setActionError("");

    try {
      await apiRequest(
        `/api/customer/errands/${encodeURIComponent(incomingCall.errandId)}/voice-call`,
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
      setActionError(
        cause instanceof Error
          ? cause.message
          : "The incoming call could not be declined.",
      );
    } finally {
      setDeclining(false);
    }
  }, [incomingCall, declining]);

  return (
    <Modal
      visible={incomingCall !== null}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => undefined}
    >
      <StatusBar
        barStyle={
          mode === "dark"
            ? "light-content"
            : "dark-content"
        }
      />

      <View
        style={{
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          paddingHorizontal: 24,
          backgroundColor: colors.overlay,
        }}
      >
        <View
          style={{
            width: "100%",
            maxWidth: 390,
            borderRadius: 25,
            borderWidth: 1,
            borderColor: colors.border,
            padding: 24,
            backgroundColor: colors.surfaceElevated,
            alignItems: "center",
            gap: 15,
          }}
        >
          <View
            style={{
              width: 74,
              height: 74,
              borderRadius: 37,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: colors.blueSoft,
            }}
          >
            <Ionicons
              name="call"
              size={32}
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
              color: colors.textMuted,
              fontSize: 14,
              textAlign: "center",
              lineHeight: 21,
            }}
          >
            Your Runner is calling about:
          </Text>

          <Text
            style={{
              color: colors.text,
              fontSize: 16,
              fontWeight: "800",
              textAlign: "center",
            }}
          >
            {incomingCall?.errandTitle}
          </Text>

          {actionError ? (
            <Text
              accessibilityRole="alert"
              style={{
                color: colors.red,
                backgroundColor: colors.dangerSoft,
                padding: 10,
                borderRadius: 10,
                fontSize: 12,
                textAlign: "center",
              }}
            >
              {actionError}
            </Text>
          ) : null}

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
              accessibilityLabel="Decline incoming voice call"
              disabled={declining}
              onPress={() => void declineCall()}
              style={{
                flex: 1,
                minHeight: 54,
                borderRadius: 15,
                alignItems: "center",
                justifyContent: "center",
                flexDirection: "row",
                gap: 7,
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
                  style={{
                    transform: [{ rotate: "135deg" }],
                  }}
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
              accessibilityLabel="Accept incoming voice call"
              disabled={declining}
              onPress={acceptCall}
              style={{
                flex: 1,
                minHeight: 54,
                borderRadius: 15,
                alignItems: "center",
                justifyContent: "center",
                flexDirection: "row",
                gap: 7,
                backgroundColor: colors.blue,
                opacity: declining ? 0.6 : 1,
              }}
            >
              <Ionicons
                name="call"
                size={19}
                color={colors.white}
              />

              <Text
                style={{
                  color: colors.white,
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
