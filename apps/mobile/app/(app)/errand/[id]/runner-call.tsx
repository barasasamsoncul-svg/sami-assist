import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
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
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";

import { useSaMiTheme } from "@/theme";
import { getCustomerRunnerConversation } from "@/features/errands/customer-runner-messaging";
import { useCustomerVoiceCall } from "@/features/errands/customer-voice-call";
import { clearCustomerCallMiniPlayer, getCustomerCallMiniPlayer, setCustomerCallMiniPlayer, useCustomerCallMiniPlayer } from "@/features/errands/customer-call-mini-player-state";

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
  const miniPlayer = useCustomerCallMiniPlayer();
  const terminalNavigationRef = useRef(false);
  const isMinimized = miniPlayer?.errandId === errandId && miniPlayer.minimized;

  const [runnerName, setRunnerName] = useState(
    fallbackName || "Your Runner",
  );
  const [runnerAvatarUrl, setRunnerAvatarUrl] = useState<string | null>(
    fallbackAvatar || null,
  );
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;

    async function loadRunner() {
      if (!errandId) {
        setLoading(false);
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
        
      } catch (cause) {
        if (!active) return;

        console.warn(
          "[SaMi Customer Voice] Runner profile could not be loaded.",
          cause instanceof Error
            ? cause.message
            : "Unknown error",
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

  useEffect(() => {
    if (!errandId) return;
    setCustomerCallMiniPlayer({errandId,callId:incomingCallId,runnerName,status:"Connecting…",duration:"",minimized:false});
  }, [errandId,incomingCallId]);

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
      ? "No answer"
      : voiceCall.call?.status === "ended"
        ? "Call ended"
        : voiceCall.call?.status === "failed" ||
            voiceCall.peerState === "failed"
          ? "Call failed"
          : voiceCall.error
            ? "Call unavailable"
            : voiceCall.call?.status === "active"
              ? "Connecting…"
              : voiceCall.call?.status === "ringing"
                ? voiceCall.call.callerType === "runner"
                  ? "Connecting…"
                  : "Calling…"
                : incomingCallId
                  ? "Connecting…"
                  : "Calling…";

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

useEffect(() => {
  const current=getCustomerCallMiniPlayer();
  if(!current||current.errandId!==errandId)return;
  setCustomerCallMiniPlayer({...current,runnerName,status:callStatusLabel,duration:voiceCall.connected?formatCallDuration(voiceCall.elapsed):""});
},[errandId,runnerName,callStatusLabel,voiceCall.connected,voiceCall.elapsed]);
useEffect(() => {
  const status = voiceCall.call?.status;
  if (status && ["rejected", "ended", "missed", "failed"].includes(status)) {
    clearCustomerCallMiniPlayer(errandId);
  }
}, [errandId, voiceCall.call?.status]);

useEffect(() => {
  if (voiceCall.error && !voiceCall.call) {
    clearCustomerCallMiniPlayer(errandId);
  }
}, [errandId, voiceCall.error, voiceCall.call]);

useFocusEffect(useCallback(() => {
  const status = voiceCall.call?.status;
  if (
    status &&
    ["rejected", "ended", "missed", "failed"].includes(status) &&
    !terminalNavigationRef.current &&
    !voiceCall.finishing
  ) {
    terminalNavigationRef.current = true;
    router.back();
  }
}, [voiceCall.call?.status, voiceCall.finishing]));
const minimizeCall=useCallback(()=>{
  const current=getCustomerCallMiniPlayer();
  if(!current||current.errandId!==errandId)return;
  setCustomerCallMiniPlayer({...current,minimized:true});
},[errandId]);
const openMessages=useCallback(()=>{
  minimizeCall();
  router.push({pathname:"/(app)/errand/[id]/messages",params:{id:errandId}} as never);
},[errandId,minimizeCall]);
const closeScreen=useCallback(()=>{clearCustomerCallMiniPlayer(errandId);router.back();},[errandId]);
const endCall=useCallback(async()=>{clearCustomerCallMiniPlayer(errandId);await voiceCall.finishCall();router.back();},[errandId,voiceCall.finishCall]);

useFocusEffect(useCallback(() => {
  const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
    if (!isMinimized) minimizeCall();
    return true;
  });
  return () => subscription.remove();
}, [isMinimized, minimizeCall]));

if(isMinimized){return <View pointerEvents="none" style={{flex:1,backgroundColor:"transparent"}}/>;}

if (voiceCall.error === "This call couldn't be started right now.") {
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
          alignItems: "center",
          justifyContent: "center",
          padding: 28,
          gap: 14,
        }}
      >
        <Ionicons
          name="call-outline"
          size={46}
          color={colors.textMuted}
        />

        <Text
          style={{
            color: colors.text,
            fontSize: 20,
            fontWeight: "800",
            textAlign: "center",
          }}
        >
          Call unavailable
        </Text>

        <Text
          style={{
            color: colors.textMuted,
            fontSize: 14,
            lineHeight: 22,
            textAlign: "center",
          }}
        >
          This call couldn't be started right now.
        </Text>

        <Pressable
          accessibilityRole="button"
          onPress={() => void closeScreen()}
          style={{
            backgroundColor: colors.blue,
            paddingHorizontal: 30,
            paddingVertical: 14,
            borderRadius: 14,
          }}
        >
          <Text
            style={{
              color: "#FFFFFF",
              fontWeight: "800",
            }}
          >
            Go back
          </Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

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
            onPress={minimizeCall}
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
          </View>

          <View style={{ width: 44 }} />
        </View>

        
        {/* CALL IDENTITY */}
        <View
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            paddingHorizontal: spacing.md,
          }}
        >
          {/* RUNNER AVATAR */}
          <View
            style={{
              width: 196,
              height: 196,
              alignItems: "center",
              justifyContent: "center",
              marginBottom: spacing.xxl,
            }}
          >
            {/* OUTER HALO */}
            <View
              style={{
                position: "absolute",
                width: 196,
                height: 196,
                borderRadius: 98,
                backgroundColor: colors.blueSoft,
                opacity: 0.65,
              }}
            />

            {/* INNER RING */}
            <View
              style={{
                width: 172,
                height: 172,
                borderRadius: 86,
                borderWidth: 1.5,
                borderColor: colors.blue,
                backgroundColor: colors.surfaceElevated,
                alignItems: "center",
                justifyContent: "center",
                padding: 9,
              }}
            >
              <View
                style={{
                  width: "100%",
                  height: "100%",
                  borderRadius: 76,
                  backgroundColor: colors.blueSoft,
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
                    }}
                    resizeMode="cover"
                    onError={() => setAvatarFailed(true)}
                  />
                ) : (
                  <Text
                    style={{
                      color: colors.blue,
                      fontSize: 44,
                      fontWeight: "900",
                      letterSpacing: 1,
                    }}
                  >
                    {runnerInitials || "R"}
                  </Text>
                )}
              </View>
            </View>
          </View>

          {/* RUNNER NAME */}
          <Text
            style={{
              color: colors.text,
              fontSize: 28,
              fontWeight: "900",
              letterSpacing: -0.6,
              textAlign: "center",
            }}
          >
            {runnerName}
          </Text>

          <Text
            style={{
              color: colors.textMuted,
              fontSize: 12,
              fontWeight: "700",
              letterSpacing: 1.1,
              marginTop: spacing.sm,
              textTransform: "uppercase",
            }}
          >
            SaMi voice call
          </Text>

          {/* CALL STATUS */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: spacing.sm,
              marginTop: spacing.xl,
              minHeight: 32,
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
                fontSize: 16,
                fontWeight: "800",
                letterSpacing: 0.2,
              }}
            >
              {callStatusLabel}
            </Text>
          </View>

          {voiceCall.error ? (
            <Text
              accessibilityRole="alert"
              style={{
                color: colors.red,
                fontSize: 13,
                lineHeight: 19,
                fontWeight: "600",
                textAlign: "center",
                marginTop: spacing.md,
                paddingHorizontal: spacing.sm,
              }}
            >
              {voiceCall.error}
            </Text>
          ) : null}

          {loading || voiceCall.working ? (
            <ActivityIndicator
              size="small"
              color={colors.blue}
              style={{ marginTop: spacing.lg }}
            />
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
              justifyContent: "space-evenly",
            }}
          >
            {/* MUTE */}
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
                  width: 62,
                  height: 62,
                  borderRadius: 31,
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
                  size={24}
                  color={
                    voiceCall.muted ? colors.blue : colors.text
                  }
                />
              </Pressable>

              <Text
                style={{
                  color: colors.textMuted,
                  fontSize: 12,
                  fontWeight: "700",
                }}
              >
                {voiceCall.muted ? "Unmute" : "Mute"}
              </Text>
            </View>
            
                        {/* SPEAKER */}
            <View style={{ alignItems: "center", gap: spacing.sm }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  voiceCall.speakerEnabled
                    ? "Turn speaker off"
                    : "Turn speaker on"
                }
                disabled={
                  !voiceCall.call ||
                  voiceCall.working ||
                  voiceCall.finishing ||
                  ["ended", "rejected", "missed", "failed"].includes(
                    voiceCall.call.status,
                  )
                }
                onPress={voiceCall.toggleSpeaker}
                style={{
                  width: 62,
                  height: 62,
                  borderRadius: 31,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: voiceCall.speakerEnabled
                    ? colors.blueSoft
                    : colors.surfaceElevated,
                  borderWidth: 1,
                  borderColor: voiceCall.speakerEnabled
                    ? colors.blue
                    : colors.border,
                  opacity:
                    !voiceCall.call ||
                    voiceCall.working ||
                    voiceCall.finishing
                      ? 0.5
                      : 1,
                }}
              >
                <Ionicons
                  name={
                    voiceCall.speakerEnabled
                      ? "volume-high"
                      : "volume-low"
                  }
                  size={24}
                  color={
                    voiceCall.speakerEnabled
                      ? colors.blue
                      : colors.text
                  }
                />
              </Pressable>

              <Text
                style={{
                  color: voiceCall.speakerEnabled
                    ? colors.blue
                    : colors.textMuted,
                  fontSize: 12,
                  fontWeight: "700",
                }}
              >
                {voiceCall.speakerEnabled ? "Speaker on" : "Speaker"}
              </Text>
            </View>
            
            {/* END CALL */}
            <View style={{ alignItems: "center", gap: spacing.sm }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="End call"
                disabled={voiceCall.finishing}
                onPress={() => void endCall()}
                style={{
                  width: 70,
                  height: 70,
                  borderRadius: 35,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: colors.red,
                  opacity: voiceCall.finishing ? 0.6 : 1,
                }}
              >
                <Ionicons
                  name="call"
                  size={29}
                  color="#FFFFFF"
                  style={{ transform: [{ rotate: "135deg" }] }}
                />
              </Pressable>

              <Text
                style={{
                  color: colors.text,
                  fontSize: 12,
                  fontWeight: "800",
                }}
              >
                End call
              </Text>
            </View>

            {/* MESSAGES */}
            <View style={{ alignItems: "center", gap: spacing.sm }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Open Runner messages"
                disabled={!errandId || voiceCall.finishing}
                onPress={() => void openMessages()}
                style={{
                  width: 62,
                  height: 62,
                  borderRadius: 31,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: colors.blueSoft,
                  borderWidth: 1,
                  borderColor: colors.border,
                  opacity:
                    !errandId || voiceCall.finishing ? 0.5 : 1,
                }}
              >
                <Ionicons
                  name="chatbubble-ellipses-outline"
                  size={23}
                  color={colors.blue}
                />
              </Pressable>

              <Text
                style={{
                  color: colors.textMuted,
                  fontSize: 12,
                  fontWeight: "700",
                }}
              >
                Messages
              </Text>
            </View>
          </View>
        </View>
    </View>
    </SafeAreaView>
  );
}