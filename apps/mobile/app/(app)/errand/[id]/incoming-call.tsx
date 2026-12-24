import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Pressable,
  StatusBar,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import InCallManager from "react-native-incall-manager";

import { apiRequest } from "@/api";
import { useSaMiTheme } from "@/theme";

type IncomingCallSync = {
  call: {
    id: string;
    status: string;
    callerType: "customer" | "runner";
    calleeType: "customer" | "runner";
  } | null;
};

function paramValue(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

export default function CustomerIncomingVoiceCallScreen() {
  const params = useLocalSearchParams<{
    id?: string | string[];
    callId?: string | string[];
  }>();
  const errandId = paramValue(params.id).trim();
  const callId = paramValue(params.callId).trim();
  const endpoint = errandId
    ? `/api/customer/errands/${encodeURIComponent(errandId)}/voice-call`
    : "";

  const { colors, mode, spacing } = useSaMiTheme();
  const ringtoneStartedRef = useRef(false);
  const stillRingingRef = useRef(false);
  const actionBusyRef = useRef(false);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState("");

  const stopRingtone = useCallback(() => {
    if (!ringtoneStartedRef.current) return;
    ringtoneStartedRef.current = false;
    try {
      InCallManager.stopRingtone();
    } catch {
      // The ringtone may already have stopped during a route transition.
    }
  }, []);

  const startRingtone = useCallback(() => {
    if (
      ringtoneStartedRef.current ||
      !stillRingingRef.current ||
      AppState.currentState !== "active"
    ) {
      return;
    }

    try {
      // This screen is shown only after the API confirms this device is the callee.
      InCallManager.startRingtone(
        "_DEFAULT_",
        [0, 400, 200, 400],
        "playAndRecord",
        60,
      );
      ringtoneStartedRef.current = true;
    } catch (cause) {
      console.warn(
        "[SaMi Customer Voice] Incoming ringtone could not start.",
        cause instanceof Error ? cause.message : "Unknown error",
      );
    }
  }, []);

  const verifyIncomingCall = useCallback(async () => {
    if (!endpoint || !callId) {
      stillRingingRef.current = false;
      stopRingtone();
      setUnavailable(true);
      setChecking(false);
      return;
    }

    try {
      const sync = await apiRequest<IncomingCallSync>(
        `${endpoint}?callId=${encodeURIComponent(callId)}`,
      );
      const valid =
        sync.call?.id === callId &&
        sync.call.status === "ringing" &&
        sync.call.callerType === "runner" &&
        sync.call.calleeType === "customer";

      stillRingingRef.current = valid;

      if (!valid) {
        stopRingtone();
        setUnavailable(true);
      } else {
        setUnavailable(false);
        setError("");
        startRingtone();
      }
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The incoming call could not be checked.",
      );
    } finally {
      setChecking(false);
    }
  }, [callId, endpoint, startRingtone, stopRingtone]);

  useEffect(() => {
    void verifyIncomingCall();
    const timer = setInterval(() => {
      if (AppState.currentState === "active") {
        void verifyIncomingCall();
      }
    }, 2500);
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        void verifyIncomingCall();
      } else {
        stopRingtone();
      }
    });

    return () => {
      clearInterval(timer);
      appState.remove();
      stillRingingRef.current = false;
      stopRingtone();
    };
  }, [stopRingtone, verifyIncomingCall]);

  const answerCall = useCallback(() => {
    if (actionBusyRef.current || unavailable || !stillRingingRef.current) {
      return;
    }
    actionBusyRef.current = true;
    setBusy(true);
    stopRingtone();
    router.replace({
      pathname: "/(app)/errand/[id]/runner-call",
      params: { id: errandId, callId },
    } as never);
  }, [callId, errandId, stopRingtone, unavailable]);

  const declineCall = useCallback(async () => {
    if (actionBusyRef.current) return;
    actionBusyRef.current = true;
    setBusy(true);
    stopRingtone();

    try {
      if (endpoint && callId) {
        await apiRequest(endpoint, {
          method: "POST",
          body: { action: "reject", callId },
        });
      }
    } catch (cause) {
      console.warn(
        "[SaMi Customer Voice] Incoming call could not be declined.",
        cause instanceof Error ? cause.message : "Unknown error",
      );
    } finally {
      router.back();
    }
  }, [callId, endpoint, stopRingtone]);

  return (
    <SafeAreaView
      edges={["top", "bottom"]}
      style={{ flex: 1, backgroundColor: colors.paper }}
    >
      <StatusBar barStyle={mode === "dark" ? "light-content" : "dark-content"} />
      <View
        style={{
          flex: 1,
          paddingHorizontal: spacing.xl,
          paddingTop: spacing.md,
          paddingBottom: spacing.xl,
          alignItems: "center",
        }}
      >
        <Text
          style={{
            color: colors.textMuted,
            fontSize: 13,
            fontWeight: "800",
            letterSpacing: 1.1,
            textTransform: "uppercase",
            marginTop: spacing.md,
          }}
        >
          SaMi voice call
        </Text>

        <View
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            width: "100%",
          }}
        >
          <View
            style={{
              width: 176,
              height: 176,
              borderRadius: 88,
              backgroundColor: colors.blueSoft,
              borderWidth: 2,
              borderColor: colors.blue,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Ionicons name="person" size={76} color={colors.blue} />
          </View>
          <Text
            style={{
              color: colors.text,
              fontSize: 29,
              fontWeight: "900",
              marginTop: spacing.xl,
              textAlign: "center",
            }}
          >
            Your Runner
          </Text>
          <Text
            style={{
              color: colors.textMuted,
              fontSize: 16,
              fontWeight: "700",
              marginTop: spacing.sm,
            }}
          >
            Incoming voice call
          </Text>
          {checking ? (
            <ActivityIndicator
              color={colors.blue}
              style={{ marginTop: spacing.lg }}
            />
          ) : null}
          {unavailable ? (
            <Text
              style={{
                color: colors.red,
                fontSize: 14,
                fontWeight: "700",
                marginTop: spacing.lg,
                textAlign: "center",
              }}
            >
              This call is no longer available.
            </Text>
          ) : null}
          {error ? (
            <Text
              style={{
                color: colors.textMuted,
                fontSize: 13,
                marginTop: spacing.sm,
                textAlign: "center",
              }}
            >
              {error}
            </Text>
          ) : null}
        </View>

        <View
          style={{
            width: "100%",
            flexDirection: "row",
            justifyContent: "center",
            alignItems: "center",
            gap: 38,
            paddingBottom: spacing.xl,
          }}
        >
          <View style={{ alignItems: "center", gap: 10 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Decline call"
              disabled={busy || unavailable}
              onPress={() => void declineCall()}
              style={{
                width: 72,
                height: 72,
                borderRadius: 36,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: colors.red,
                opacity: busy || unavailable ? 0.45 : 1,
              }}
            >
              <Ionicons
                name="call"
                size={29}
                color="#FFFFFF"
                style={{ transform: [{ rotate: "135deg" }] }}
              />
            </Pressable>
            <Text style={{ color: colors.text, fontWeight: "800" }}>
              Decline
            </Text>
          </View>

          <View style={{ alignItems: "center", gap: 10 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Answer call"
              disabled={busy || unavailable || checking}
              onPress={answerCall}
              style={{
                width: 72,
                height: 72,
                borderRadius: 36,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: colors.success,
                opacity: busy || unavailable || checking ? 0.45 : 1,
              }}
            >
              <Ionicons name="call" size={29} color="#FFFFFF" />
            </Pressable>
            <Text style={{ color: colors.text, fontWeight: "800" }}>
              Answer
            </Text>
          </View>
        </View>
      </View>
    </SafeAreaView>
  );
}
