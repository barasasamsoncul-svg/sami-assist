import {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  ActivityIndicator,
  BackHandler,
  Image,
  Pressable,
  StatusBar,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";

import { useSaMiTheme } from "@/theme";
import { getCustomerRunnerConversation } from "@/features/errands/customer-runner-messaging";
import { useCustomerVoiceCall } from "@/features/errands/customer-voice-call";

function paramValue(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}
function formatCallDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const remaining = seconds % 60;

  return (
    String(minutes).padStart(2, "0") +
    ":" +
    String(remaining).padStart(2, "0")
  );
}

export default function CustomerRunnerCallScreen() {
const params = useLocalSearchParams<{
  id?: string | string[];
  callId?: string | string[];
  runnerName?: string | string[];
  runnerAvatarUrl?: string | string[];
}>();

  const errandId = paramValue(params.id).trim();
  const incomingCallId = paramValue(params.callId).trim();
  const fallbackName = paramValue(params.runnerName).trim();
  const fallbackAvatar = paramValue(params.runnerAvatarUrl).trim();

  const { colors, mode, spacing } = useSaMiTheme();
  const isDark = mode === "dark";

  const voiceCall = useCustomerVoiceCall(
  errandId,
  incomingCallId,
);

  const [runnerName, setRunnerName] = useState(
    fallbackName || "Your Runner",
  );
  const [runnerAvatarUrl, setRunnerAvatarUrl] = useState<string | null>(
    fallbackAvatar || null,
  );
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [profileError, setProfileError] = useState("");

  useEffect(() => {
    let active = true;

    async function loadRunner() {
      if (!errandId) {
        setLoading(false);
        setProfileError("The errand could not be identified.");
        return;
      }

      try {
        const result = await getCustomerRunnerConversation(errandId);

        if (!active) return;

        setRunnerName(
          result.conversation.runner.name?.trim() || fallbackName || "Your Runner",
        );
        setRunnerAvatarUrl(
          result.conversation.runner.avatarUrl || fallbackAvatar || null,
        );
        setAvatarFailed(false);
        setProfileError("");
      } catch (cause) {
        if (!active) return;

        setProfileError(
          cause instanceof Error
            ? cause.message
            : "Runner details could not be loaded.",
        );
      } finally {
        if (active) setLoading(false);
      }
    }

    void loadRunner();

    return () => {
      active = false;
    };
  }, [errandId, fallbackName, fallbackAvatar]);

  const runnerInitials = useMemo(
    () =>
      runnerName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() ?? "")
        .join(""),
    [runnerName],
  );
  const callStatusLabel = voiceCall.connected
  ? formatCallDuration(voiceCall.elapsed)
  : voiceCall.call?.status === "rejected"
    ? "Call declined"
    : voiceCall.call?.status === "missed"
      ? "Call not answered"
      : voiceCall.call?.status === "ended"
        ? "Call ended"
        : voiceCall.call?.status === "failed"
          ? "Call failed"
          : voiceCall.peerState === "failed"
            ? "Connection failed"
            : voiceCall.call?.status === "active"
              ? "Connecting audio…"
              : voiceCall.call?.status === "ringing"
                ? "Calling Runner…"
                : voiceCall.working
                  ? "Preparing call…"
                  : "Waiting for Runner…";

const callStatusColor = voiceCall.connected
  ? colors.success
  : voiceCall.error
    ? colors.red
    : colors.warning;

const callStatusBackground = voiceCall.connected
  ? colors.successSoft
  : voiceCall.error
    ? colors.dangerSoft
    : colors.warningSoft;

const openMessages = useCallback(async () => {
  if (!errandId) return;

  await voiceCall.finishCall();

  router.push({
    pathname: "/(app)/errand/[id]/messages",
    params: { id: errandId },
  } as never);
}, [errandId, voiceCall.finishCall]);

const closeScreen = useCallback(async () => {
  await voiceCall.finishCall();
  router.back();
}, [voiceCall.finishCall]);

useEffect(() => {
  const subscription = BackHandler.addEventListener(
    "hardwareBackPress",
    () => {
      void closeScreen();
      return true;
    },
  );

  return () => subscription.remove();
}, [closeScreen]);

  return (
    <SafeAreaView
      edges={["top", "bottom"]}
      style={{
        flex: 1,
        backgroundColor: colors.paper,
      }}
    >
<StatusBar
  barStyle={isDark ? "light-content" : "dark-content"}
/>

      <View
        style={{
          flex: 1,
          paddingHorizontal: spacing.lg,
          paddingTop: spacing.sm,
          paddingBottom: spacing.lg,
        }}
      >
        {/* HEADER */}
        <View
          style={{
            minHeight: 52,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Go back"
            onPress={closeScreen}
            style={{
              width: 44,
              height: 44,
              borderRadius: 14,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: colors.surfaceElevated,
              borderWidth: 1,
              borderColor: colors.border,
            }}
          >
            <Ionicons
              name="chevron-back"
              size={23}
              color={colors.text}
            />
          </Pressable>

          <View style={{ alignItems: "center", gap: 3 }}>
            <Text
              style={{
                color: colors.text,
                fontSize: 15,
                fontWeight: "800",
              }}
            >
              SaMi voice call
            </Text>

            <Text
              style={{
                color: colors.textMuted,
                fontSize: 10,
                fontWeight: "700",
                letterSpacing: 1,
              }}
            >
              RUNNER CONTACT
            </Text>
          </View>

          <View style={{ width: 44 }} />
        </View>

        {/* RUNNER PROFILE */}
        <View
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            paddingHorizontal: spacing.md,
          }}
        >
          <View
            style={{
              width: 190,
              height: 190,
              borderRadius: 95,
              borderWidth: 8,
              borderColor: colors.border,
              backgroundColor: colors.blueSoft,
              alignItems: "center",
              justifyContent: "center",
              marginBottom: spacing.xxl,
            }}
          >
            <View
              style={{
                width: 158,
                height: 158,
                borderRadius: 79,
                backgroundColor: colors.surfaceElevated,
                alignItems: "center",
                justifyContent: "center",
                overflow: "hidden",
              }}
            >
              {runnerAvatarUrl && !avatarFailed ? (
                <Image
                  source={{ uri: runnerAvatarUrl }}
                  style={{
                    width: "100%",
                    height: "100%",
                    borderRadius: 79,
                  }}
                  resizeMode="cover"
                  onError={() => setAvatarFailed(true)}
                />
              ) : (
                <Text
                  style={{
                    color: colors.blue,
                    fontSize: 46,
                    fontWeight: "900",
                  }}
                >
                  {runnerInitials || "R"}
                </Text>
              )}
            </View>
          </View>

          <Text
            style={{
              color: colors.text,
              fontSize: 25,
              fontWeight: "900",
              textAlign: "center",
            }}
          >
            {runnerName}
          </Text>

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: callStatusBackground,
              borderRadius: 30,
              paddingHorizontal: 15,
              paddingVertical: 9,
              marginTop: spacing.lg,
            }}
          >
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: 4,
                backgroundColor: callStatusColor,
              }}
            />

            <Text
              style={{
                color: callStatusColor,
                fontSize: 12,
                fontWeight: "800",
              }}
            >
              {callStatusLabel}
            </Text>
          </View>

          <Text
            style={{
              color: voiceCall.error ? colors.red : colors.textMuted,
              fontSize: 13,
              lineHeight: 21,
              textAlign: "center",
              marginTop: spacing.lg,
              maxWidth: 290,
            }}
          >
            {voiceCall.error ||
  (voiceCall.remoteAudioReady && voiceCall.connected
    ? "Runner audio received. Your voice connection is active."
    : "Keep SaMi open while your voice connection is being established.")}
          </Text>

          {loading || voiceCall.working ? (
            <ActivityIndicator
              size="small"
              color={colors.blue}
              style={{ marginTop: spacing.lg }}
            />
          ) : null}

          {profileError ? (
            <Text
              style={{
                color: colors.textMuted,
                fontSize: 11,
                textAlign: "center",
                marginTop: spacing.md,
              }}
            >
              {profileError}
            </Text>
          ) : null}
        </View>

        {/* CALL CONTROLS */}
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: colors.border,
            paddingTop: spacing.xl,
            gap: spacing.lg,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: spacing.xxl,
            }}
          >
<View style={{ alignItems: "center", gap: spacing.sm }}>
  <Pressable
    accessibilityRole="button"
    accessibilityLabel={
      voiceCall.muted
        ? "Unmute microphone"
        : "Mute microphone"
    }
    disabled={voiceCall.finishing}
    onPress={() =>
      voiceCall.setMuted((value) => !value)
    }
    style={{
      width: 58,
      height: 58,
      borderRadius: 29,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: voiceCall.muted
        ? colors.blueSoft
        : colors.surfaceElevated,
      borderWidth: 1,
      borderColor: voiceCall.muted
        ? colors.blue
        : colors.border,
      opacity: voiceCall.finishing ? 0.5 : 1,
    }}
  >
    <Ionicons
      name={voiceCall.muted ? "mic-off" : "mic"}
      size={23}
      color={
        voiceCall.muted
          ? colors.blue
          : colors.text
      }
    />
  </Pressable>

  <Text
    style={{
      color: colors.textMuted,
      fontSize: 11,
      fontWeight: "700",
    }}
  >
    {voiceCall.muted ? "Unmute" : "Mute"}
  </Text>
</View>

            <View style={{ alignItems: "center", gap: spacing.sm }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close call screen"
               disabled={voiceCall.finishing}
               onPress={() => void closeScreen()}
                style={{
                  width: 66,
                  height: 66,
                  borderRadius: 33,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: colors.red,
                  opacity: voiceCall.finishing ? 0.6 : 1,
                }}
              >
                <Ionicons
                  name="call"
                  size={27}
                  color="#FFFFFF"
                  style={{ transform: [{ rotate: "135deg" }] }}
                />
              </Pressable>

              <Text
                style={{
                  color: colors.text,
                  fontSize: 11,
                  fontWeight: "800",
                }}
              >
               End call
              </Text>
            </View>

            <View style={{ alignItems: "center", gap: spacing.sm }}>
              <View
                style={{
                  width: 58,
                  height: 58,
                  borderRadius: 29,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: colors.surfaceElevated,
                  borderWidth: 1,
                  borderColor: colors.border,
                  opacity: 0.55,
                }}
              >
                <Ionicons
                  name="volume-high"
                  size={23}
                  color={colors.textMuted}
                />
              </View>

              <Text
                style={{
                  color: colors.textMuted,
                  fontSize: 11,
                  fontWeight: "700",
                }}
              >
                Speaker
              </Text>
            </View>
          </View>

          <Pressable
            accessibilityRole="button"
            onPress={openMessages}
            disabled={!errandId}
            style={{
              minHeight: 50,
              borderRadius: 14,
              backgroundColor: colors.blueSoft,
              borderWidth: 1,
              borderColor: colors.border,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: spacing.sm,
              opacity: errandId ? 1 : 0.5,
            }}
          >
            <Ionicons
              name="chatbubble-ellipses-outline"
              size={19}
              color={colors.blue}
            />

            <Text
              style={{
                color: colors.blue,
                fontSize: 13,
                fontWeight: "800",
              }}
            >
              Open Runner messages
            </Text>
          </Pressable>
        </View>
      </View>
    </SafeAreaView>
  );
}
