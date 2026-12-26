import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Animated,
  BackHandler,
  Image,
  PanResponder,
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
import { apiRequest } from "@/api";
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
  acceptIncoming?: string | string[];
}>();

  const errandId = paramValue(params.id).trim();
  const incomingCallId = paramValue(params.callId).trim();
  const nativeAcceptedIncoming = paramValue(params.acceptIncoming) === "1";
  const fallbackName = paramValue(params.runnerName).trim();
  const fallbackAvatar = paramValue(params.runnerAvatarUrl).trim();

  const { colors, mode, spacing } = useSaMiTheme();
  const isDark = mode === "dark";

  const [userAcceptedIncoming, setUserAcceptedIncoming] = useState(nativeAcceptedIncoming);
  const [incomingActionBusy, setIncomingActionBusy] = useState(false);
  const incomingSwipeX = useRef(new Animated.Value(0)).current;

  const voiceCall = useCustomerVoiceCall(
    errandId,
    incomingCallId,
    userAcceptedIncoming,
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
  const [runnerRatingAverage, setRunnerRatingAverage] = useState<number | null>(null);
  const [runnerRatingCount, setRunnerRatingCount] = useState(0);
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
        const [result, approvedPhoto, lifecycleResult] = await Promise.all([
          getCustomerRunnerConversation(errandId),
          apiRequest<{ photoUrl: string | null }>(
            `/api/customer/errands/${encodeURIComponent(errandId)}/runner-photo`,
          ).catch(() => ({ photoUrl: null })),
          apiRequest<{
            lifecycle?: {
              runner?: {
                ratingAverage?: number | null;
                ratingCount?: number;
              } | null;
            };
          }>(
            `/api/customer/errands/${encodeURIComponent(errandId)}/lifecycle`,
          ).catch(() => ({ lifecycle: undefined })),
        ]);

        if (!active) return;

        setRunnerName(
          result.conversation.runner.name?.trim() || fallbackName || "Your Runner",
        );
        setRunnerAvatarUrl(
          approvedPhoto.photoUrl ||
            result.conversation.runner.avatarUrl ||
            fallbackAvatar ||
            null,
        );
        setAvatarFailed(false);
        const average = lifecycleResult.lifecycle?.runner?.ratingAverage;
        setRunnerRatingAverage(
          typeof average === "number" && Number.isFinite(average) && average > 0
            ? average
            : null,
        );
        setRunnerRatingCount(
          Math.max(0, Number(lifecycleResult.lifecycle?.runner?.ratingCount ?? 0) || 0),
        );
        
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
    setCustomerCallMiniPlayer({
      errandId,
      callId: incomingCallId,
      runnerName,
      status: incomingCallId && !userAcceptedIncoming ? "Incoming call" : "Connecting…",
      duration: "",
      minimized: false,
    });
  }, [errandId, incomingCallId, runnerName, userAcceptedIncoming]);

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
                  ? userAcceptedIncoming ? "Connecting…" : "Incoming call"
                  : "Calling…"
                : incomingCallId && !userAcceptedIncoming
                  ? "Incoming call"
                  : incomingCallId
                    ? "Connecting…"
                    : "Calling…";

const isIncomingPending =
  Boolean(
    !userAcceptedIncoming &&
    voiceCall.call?.status === "ringing" &&
    voiceCall.call.callerType === "runner"
  );

const declineIncoming = useCallback(async () => {
  if (incomingActionBusy) return;
  setIncomingActionBusy(true);
  try {
    const declined = await voiceCall.rejectIncomingCall();
    if (declined) {
      clearCustomerCallMiniPlayer(errandId);
    }
  } finally {
    setIncomingActionBusy(false);
  }
}, [incomingActionBusy, voiceCall.rejectIncomingCall, errandId]);

const acceptIncoming = useCallback(() => {
  if (incomingActionBusy || userAcceptedIncoming) return;
  incomingSwipeX.stopAnimation();
  incomingSwipeX.setValue(0);
  setUserAcceptedIncoming(true);
  setCustomerCallMiniPlayer({
    errandId,
    callId: incomingCallId,
    runnerName,
    status: "Connecting…",
    duration: "",
    minimized: false,
  });
}, [incomingActionBusy, userAcceptedIncoming, incomingSwipeX, errandId, incomingCallId, runnerName]);

const incomingSwipeResponder = useMemo(
  () => PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_, gesture) =>
      isIncomingPending &&
      !incomingActionBusy &&
      Math.abs(gesture.dx) > 8 &&
      Math.abs(gesture.dx) > Math.abs(gesture.dy),
    onPanResponderMove: (_, gesture) => {
      incomingSwipeX.setValue(Math.max(-104, Math.min(104, gesture.dx)));
    },
    onPanResponderRelease: (_, gesture) => {
      if (gesture.dx >= 64 || gesture.vx >= 0.55) {
        acceptIncoming();
        return;
      }
      if (gesture.dx <= -64 || gesture.vx <= -0.55) {
        incomingSwipeX.stopAnimation();
        incomingSwipeX.setValue(0);
        void declineIncoming();
        return;
      }
      Animated.spring(incomingSwipeX, {
        toValue: 0,
        useNativeDriver: true,
        damping: 18,
        stiffness: 220,
      }).start();
    },
    onPanResponderTerminate: () => {
      Animated.spring(incomingSwipeX, {
        toValue: 0,
        useNativeDriver: true,
        damping: 18,
        stiffness: 220,
      }).start();
    },
  }),
  [isIncomingPending, incomingActionBusy, incomingSwipeX, acceptIncoming, declineIncoming],
);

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
  if (voiceCall.error.toLowerCase().includes("active call")) {
    clearCustomerCallMiniPlayer(errandId);
  }
}, [errandId, voiceCall.error]);

useEffect(() => {
  const status = voiceCall.call?.status;
  if (status && ["rejected", "ended", "missed", "failed"].includes(status)) {
    clearCustomerCallMiniPlayer(errandId);
  }
}, [errandId, voiceCall.call?.status]);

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
  router.push({
    pathname:"/(app)/errand/[id]/tracking",
    params:{id:errandId},
  } as never);
},[errandId]);
const openMessages=useCallback(()=>{
  const current=getCustomerCallMiniPlayer();
  if(current&&current.errandId===errandId){
    setCustomerCallMiniPlayer({...current,minimized:true});
  }
  router.push({pathname:"/(app)/errand/[id]/messages",params:{id:errandId}} as never);
},[errandId]);
const closeScreen=useCallback(()=>{clearCustomerCallMiniPlayer(errandId);router.back();},[errandId]);
const endCall=useCallback(async()=>{
  const safelyClosed = await voiceCall.finishCall();
  if (!safelyClosed) {
    // Keep the active screen and mini-player context available so the
    // customer can retry End call after connectivity or storage recovers.
    return;
  }
  clearCustomerCallMiniPlayer(errandId);
  router.back();
},[errandId,voiceCall.finishCall]);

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
            accessibilityLabel="Minimize call"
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

          <View
            accessibilityLabel={
              runnerRatingAverage !== null
                ? `Runner rating ${runnerRatingAverage.toFixed(1)} out of 5, ${runnerRatingCount} ratings`
                : "New Runner, no ratings yet"
            }
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              marginTop: spacing.sm,
            }}
          >
            <Ionicons name="star" size={15} color={colors.amber} />
            <Text style={{ color: colors.textMuted, fontSize: 12, fontWeight: "800" }}>
              {runnerRatingAverage !== null
                ? `${runnerRatingAverage.toFixed(1)} · ${runnerRatingCount} ratings`
                : "New Runner · No ratings yet"}
            </Text>
          </View>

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

          {loading || voiceCall.working ? (
            <ActivityIndicator
              size="small"
              color={colors.blue}
              style={{ marginTop: spacing.lg }}
            />
          ) : null}
        </View>

        {isIncomingPending ? (
          <View
            style={{
              borderTopWidth: 1,
              borderTopColor: colors.border,
              paddingTop: spacing.xl,
              gap: spacing.lg,
            }}
          >
            <Text
              style={{
                color: colors.text,
                fontSize: 15,
                fontWeight: "800",
                textAlign: "center",
              }}
            >
              Swipe right to accept or left to decline
            </Text>
            <View
              style={{
                height: 66,
                borderRadius: 33,
                backgroundColor: colors.input,
                borderWidth: 1,
                borderColor: colors.border,
                justifyContent: "center",
                overflow: "hidden",
              }}
            >
              <View
                pointerEvents="none"
                style={{
                  position: "absolute",
                  left: spacing.md,
                  right: spacing.md,
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text style={{ color: colors.red, fontSize: 11, fontWeight: "900" }}>
                  ← DECLINE
                </Text>
                <Text style={{ color: colors.success, fontSize: 11, fontWeight: "900" }}>
                  ACCEPT →
                </Text>
              </View>
              <Animated.View
                {...incomingSwipeResponder.panHandlers}
                accessibilityRole="adjustable"
                accessibilityLabel="Swipe right to accept the incoming call or left to decline"
                style={{
                  position: "absolute",
                  left: "50%",
                  marginLeft: -27,
                  width: 54,
                  height: 54,
                  borderRadius: 27,
                  backgroundColor: colors.blue,
                  alignItems: "center",
                  justifyContent: "center",
                  transform: [{ translateX: incomingSwipeX }],
                  opacity: incomingActionBusy ? 0.55 : 1,
                }}
              >
                {incomingActionBusy ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <Ionicons name="swap-horizontal" size={25} color="#FFFFFF" />
                )}
              </Animated.View>
            </View>
            <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Decline incoming call"
                disabled={incomingActionBusy}
                onPress={() => void declineIncoming()}
                style={{ paddingVertical: spacing.sm, paddingHorizontal: spacing.md }}
              >
                <Text style={{ color: colors.red, fontSize: 13, fontWeight: "800" }}>
                  Decline
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Accept incoming call"
                disabled={incomingActionBusy || voiceCall.working}
                onPress={acceptIncoming}
                style={{ paddingVertical: spacing.sm, paddingHorizontal: spacing.md }}
              >
                <Text style={{ color: colors.success, fontSize: 13, fontWeight: "800" }}>
                  Accept
                </Text>
              </Pressable>
            </View>
            {voiceCall.error ? (
              <Text style={{ color: colors.red, fontSize: 12, textAlign: "center" }}>
                {voiceCall.error}
              </Text>
            ) : null}
          </View>
        ) : (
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
        )}
    </View>
    </SafeAreaView>
  );
}