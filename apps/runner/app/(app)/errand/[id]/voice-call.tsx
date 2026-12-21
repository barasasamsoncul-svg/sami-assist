
import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import {
  ActivityIndicator,
  BackHandler,
  Image,
  PermissionsAndroid,
  Platform,
  Pressable,
  StatusBar,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import {
  mediaDevices,
  RTCPeerConnection,
  RTCIceCandidate,
  RTCSessionDescription,
  type MediaStream,
} from "react-native-webrtc";

import { apiRequest } from "@/api";
import InCallManager from "react-native-incall-manager";
import { useRunnerTheme } from "@/theme";

type CallStatus =
  | "ringing"
  | "active"
  | "rejected"
  | "ended"
  | "missed"
  | "failed";

type VoiceCall = {
  id: string;
  jobId: string;
  customerId: string;
  runnerId: string;
  callerType: "customer" | "runner";
  callerRef: string;
  calleeType: "customer" | "runner";
  calleeRef: string;
  status: CallStatus;
  createdAt: string;
};

type IceServerConfig = {
  urls: string | string[];
  username?: string;
  credential?: string;
};

type IceCandidatePayload = {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
};

type VoiceSignal = {
  id: number;
  signalType: "offer" | "answer" | "ice_candidate";
  payload: Record<string, unknown>;
  fromType: "customer" | "runner";
  fromRef: string;
};

type VoiceCallSync = {
  call: VoiceCall | null;
  signals: VoiceSignal[];
  nextAfter: number;
  iceServers?: IceServerConfig[];
};

type StartCallResponse = {
  call: VoiceCall;
  offerSignalId: number;
};

function parameterValue(
  value: string | string[] | undefined,
): string {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

function isTerminal(status: CallStatus | null | undefined) {
  return (
    status === "rejected" ||
    status === "ended" ||
    status === "missed" ||
    status === "failed"
  );
}

function formatDuration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remaining = seconds % 60;

  return (
    String(minutes).padStart(2, "0") +
    ":" +
    String(remaining).padStart(2, "0")
  );
}

export default function RunnerErrandVoiceCallScreen() {
  const params = useLocalSearchParams<{
    id?: string | string[];
    callId?: string | string[];
    customerName?: string | string[];
    customerAvatarUrl?: string | string[];
    customerRating?: string | string[];
  }>();

  const jobId = parameterValue(params.id).trim();
  const incomingCallId = parameterValue(params.callId).trim();
  const customerName =
    parameterValue(params.customerName).trim() || "Customer";
  const customerAvatarUrl =
    parameterValue(params.customerAvatarUrl).trim();

  const ratingValue = Number(
    parameterValue(params.customerRating),
  );

  const customerRating =
    Number.isFinite(ratingValue) && ratingValue >= 0
      ? ratingValue.toFixed(1)
      : null;

  const { colors, mode, showOverlay } = useRunnerTheme();
  const isDark = mode === "dark";

  const endpoint = jobId
    ? `/api/runner/jobs/${encodeURIComponent(jobId)}/voice-call`
    : "";

  const [call, setCall] = useState<VoiceCall | null>(null);
  const [working, setWorking] = useState(true);
  const [muted, setMuted] = useState(false);
  const [peerState, setPeerState] = useState("new");
  const [error, setError] = useState("");
  const [remoteAudioReady, setRemoteAudioReady] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [finishing, setFinishing] = useState(false);

  const peerRef = useRef<RTCPeerConnection | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const callIdRef = useRef("");
  const afterRef = useRef(0);

  const pendingLocalCandidatesRef =
    useRef<IceCandidatePayload[]>([]);

  const pendingRemoteCandidatesRef =
    useRef<IceCandidatePayload[]>([]);

  const remoteDescriptionSetRef = useRef(false);
  const startedRef = useRef(false);
const finishingRef = useRef(false);
const mutedRef = useRef(false);
const audioSessionStartedRef = useRef(false);
const connectedAtRef = useRef<number | null>(null);
  const callStatusRef = useRef<CallStatus | null>(null);

  const initials = useMemo(
    () =>
      customerName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() ?? "")
        .join(""),
    [customerName],
  );

  const updateCall = useCallback((nextCall: VoiceCall) => {
    callStatusRef.current = nextCall.status;
    setCall(nextCall);
  }, []);

  const startAudioSession = useCallback(() => {
  if (audioSessionStartedRef.current) return;

  InCallManager.start({ media: "audio" });

  audioSessionStartedRef.current = true;

  // Use the earpiece as the initial audio route.
  InCallManager.setForceSpeakerphoneOn(false);
}, []);

const stopAudioSession = useCallback(() => {
  const wasStarted = audioSessionStartedRef.current;

  audioSessionStartedRef.current = false;

  if (!wasStarted) return;

  try {
    InCallManager.stop();
  } catch (cause) {
    console.warn(
      "[SaMi Runner Voice] Audio session cleanup failed.",
      cause instanceof Error ? cause.message : "Unknown error",
    );
  }
}, []);

  // Keep the native microphone tracks in sync with the Mute control.
  useEffect(() => {
    mutedRef.current = muted;

    streamRef.current?.getAudioTracks().forEach((track) => {
      track.enabled = !muted;
    });
  }, [muted]);

  // Run the connected-call timer.
  useEffect(() => {
    if (!connectedAtRef.current) return;

    const timer = setInterval(() => {
      if (connectedAtRef.current) {
        setElapsed(
          Math.max(
            0,
            Math.floor(
              (Date.now() - connectedAtRef.current) / 1000,
            ),
          ),
        );
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [peerState]);

  const finishCall = useCallback(async () => {
    if (finishingRef.current) return;

    finishingRef.current = true;
    setFinishing(true);

    const activeCallId = callIdRef.current;
    const currentStatus = callStatusRef.current;

    try {
      if (
        activeCallId &&
        currentStatus &&
        !isTerminal(currentStatus)
      ) {
        await apiRequest(
          endpoint,
          {
            method: "POST",
            body: {
              action: "end",
              callId: activeCallId,
            },
          },
        );
      }
    } catch (cause) {
      console.warn(
        "[SaMi Runner Voice] Server call termination failed.",
        cause instanceof Error ? cause.message : "Unknown error",
      );
   } finally {
  stopAudioSession();

  peerRef.current?.close();
      peerRef.current = null;

      streamRef.current?.getTracks().forEach((track) => {
        track.stop();
      });
      streamRef.current = null;

      setFinishing(false);
      router.back();
    }
  }, [endpoint, stopAudioSession]);

  // Hardware back must terminate the call rather than leave audio running.
  useEffect(() => {
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        void finishCall();
        return true;
      },
    );

    return () => subscription.remove();
  }, [finishCall]);

  // Build the WebRTC connection and establish or answer the call.
  useEffect(() => {
    let cancelled = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let pollBusy = false;

    let localPeer: RTCPeerConnection | null = null;
    let localStream: MediaStream | null = null;

    async function flushRemoteCandidates(
      peer: RTCPeerConnection,
    ) {
      for (const candidate of pendingRemoteCandidatesRef.current.splice(0)) {
        try {
          await peer.addIceCandidate(
            new RTCIceCandidate(candidate),
          );
        } catch {
          // Ignore stale or duplicate ICE candidates.
        }
      }
    }

    async function sendLocalCandidate(
      candidate: IceCandidatePayload,
    ) {
      if (cancelled || finishingRef.current) return;

      const activeCallId = callIdRef.current;

      if (!activeCallId) {
        pendingLocalCandidatesRef.current.push(candidate);
        return;
      }

      await apiRequest(
        endpoint,
        {
          method: "POST",
          body: {
            action: "signal",
            callId: activeCallId,
            signalType: "ice_candidate",
            payload: candidate,
          },
        },
      );
    }

    async function flushLocalCandidates() {
      const activeCallId = callIdRef.current;

      if (!activeCallId) return;

      const pending =
        pendingLocalCandidatesRef.current.splice(0);

      for (const candidate of pending) {
        await sendLocalCandidate(candidate);
      }
    }

    async function handleSignal(
      signal: VoiceSignal,
      peer: RTCPeerConnection,
    ) {
      if (
        signal.signalType === "offer" &&
        !remoteDescriptionSetRef.current
      ) {
        await peer.setRemoteDescription(
          new RTCSessionDescription(signal.payload as never),
        );

        remoteDescriptionSetRef.current = true;

        await flushRemoteCandidates(peer);
        return;
      }

      if (
        signal.signalType === "answer" &&
        !remoteDescriptionSetRef.current
      ) {
        await peer.setRemoteDescription(
          new RTCSessionDescription(signal.payload as never),
        );

        remoteDescriptionSetRef.current = true;

        await flushRemoteCandidates(peer);
        return;
      }

      if (signal.signalType === "ice_candidate") {
        const candidate =
          signal.payload as unknown as IceCandidatePayload;

        if (!candidate.candidate) return;

        if (!remoteDescriptionSetRef.current) {
          pendingRemoteCandidatesRef.current.push(candidate);
        } else {
          try {
            await peer.addIceCandidate(
              new RTCIceCandidate(candidate),
            );
          } catch {
            // Ignore candidates that are no longer relevant.
          }
        }
      }
    }

    async function pollCallState() {
      const activeCallId = callIdRef.current;

      if (
        !activeCallId ||
        !localPeer ||
        pollBusy ||
        cancelled
      ) {
        return;
      }

      pollBusy = true;

      try {
        const sync = await apiRequest<VoiceCallSync>(
          `${endpoint}?callId=${encodeURIComponent(activeCallId)}&after=${afterRef.current}`,
        );

        if (cancelled) return;

        if (sync.call) {
          updateCall(sync.call);

          if (isTerminal(sync.call.status)) {
            setPeerState(sync.call.status);
            stopAudioSession();

            localPeer.close();
            localPeer = null;
            peerRef.current = null;

            localStream?.getTracks().forEach((track) => {
              track.stop();
            });

            localStream = null;
            streamRef.current = null;

            return;
          }
        }

        for (const signal of sync.signals ?? []) {
          if (cancelled || !localPeer) return;

          await handleSignal(signal, localPeer);

          afterRef.current = Math.max(
            afterRef.current,
            Number(signal.id) || 0,
          );
        }

        afterRef.current = Math.max(
          afterRef.current,
          Number(sync.nextAfter) || 0,
        );
      } catch (cause) {
        if (!cancelled) {
          setError(
            cause instanceof Error
              ? cause.message
              : "Call status could not be refreshed.",
          );
        }
      } finally {
        pollBusy = false;
      }
    }

    async function requestMicrophonePermission() {
      if (Platform.OS !== "android") return;

      const granted = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
        {
          title: "SaMi voice call",
          message:
            "Allow SaMi Runner to use your microphone for this errand call.",
          buttonPositive: "Allow",
          buttonNegative: "Not now",
        },
      );

      if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
        throw new Error(
          "Microphone permission is required to make a SaMi voice call.",
        );
      }
    }

    async function start() {
      if (startedRef.current) return;

      startedRef.current = true;
      setWorking(true);
      setError("");

      if (!jobId || !endpoint) {
        setError("The Runner job could not be identified.");
        setWorking(false);
        return;
      }

      try {
        // Retrieve the call invitation or ICE configuration.
const initialUrl = incomingCallId
  ? `${endpoint}?callId=${encodeURIComponent(incomingCallId)}&after=0&includeIceServers=1`
  : `${endpoint}?includeIceServers=1`;

const initialSync = await apiRequest<VoiceCallSync>(
  initialUrl,
);

        if (cancelled) return;

        if (incomingCallId) {
          if (
            !initialSync.call ||
            initialSync.call.id !== incomingCallId ||
            initialSync.call.status !== "ringing" ||
            initialSync.call.callerType !== "customer" ||
            initialSync.call.calleeType !== "runner"
          ) {
            throw new Error(
              "This incoming call has ended or is no longer available.",
            );
          }

          callIdRef.current = incomingCallId;
          updateCall(initialSync.call);
        } else if (
          initialSync.call &&
          !isTerminal(initialSync.call.status)
        ) {
          throw new Error(
            "Another voice call is already ringing or connected for this errand.",
          );
        }

const iceServers = initialSync.iceServers ?? [];

if (iceServers.length === 0) {
  throw new Error(
    "SaMi could not load the voice-call network configuration. Please try again.",
  );
}

if (cancelled) return;

        await requestMicrophonePermission();

        localStream = await mediaDevices.getUserMedia({
          audio: true,
          video: false,
        });

        if (cancelled) {
          localStream.getTracks().forEach((track) => track.stop());
          return;
        }

        streamRef.current = localStream;
        startAudioSession();
        localStream.getAudioTracks().forEach((track) => {
          track.enabled = !mutedRef.current;
        });

        const peer = new RTCPeerConnection({
          iceServers: iceServers as never,
        });

        localPeer = peer;
        peerRef.current = peer;

        localStream.getTracks().forEach((track) => {
          peer.addTrack(track, localStream!);
        });

        peer.ontrack = (event: { streams: MediaStream[] }) => {
          const remoteStream = event.streams?.[0];

          if (remoteStream) {
            setRemoteAudioReady(
              remoteStream.getAudioTracks().length > 0,
            );
          }
        };

        peer.onconnectionstatechange = () => {
          const state =
            peer.connectionState ||
            peer.iceConnectionState ||
            "new";

          if (cancelled) return;

          setPeerState(state);

          if (state === "connected") {
            if (!connectedAtRef.current) {
              connectedAtRef.current = Date.now();
            }

            setError("");
          } else if (state === "failed") {
            setError(
              "The audio connection failed. Check your network and try again.",
            );
          } else if (state === "disconnected") {
            setError(
              "The audio connection was interrupted. SaMi is attempting to reconnect.",
            );
          }
        };

        peer.onicecandidate = (
  event: { candidate: RTCIceCandidate | null }
) => {
          const candidate = event.candidate?.toJSON();

          if (!candidate) return;

          void sendLocalCandidate(
            candidate as IceCandidatePayload,
          ).catch((cause) => {
            if (!cancelled) {
              setError(
                cause instanceof Error
                  ? cause.message
                  : "A connection candidate could not be sent.",
              );
            }
          });
        };

        if (incomingCallId) {
          // Apply the Customer's offer and any initial candidates.
          const initialSignals = initialSync.signals ?? [];

          for (const signal of initialSignals) {
            if (cancelled) return;

            await handleSignal(signal, peer);

            afterRef.current = Math.max(
              afterRef.current,
              Number(signal.id) || 0,
            );
          }

          afterRef.current = Math.max(
            afterRef.current,
            Number(initialSync.nextAfter) || 0,
          );

          if (!remoteDescriptionSetRef.current) {
            throw new Error(
              "The Customer's call offer could not be loaded. Please return and ask them to call again.",
            );
          }

          const answer = await peer.createAnswer();

          await peer.setLocalDescription(answer);

          await apiRequest(
            endpoint,
            {
              method: "POST",
              body: {
                action: "answer",
                callId: incomingCallId,
                answer:
                  peer.localDescription?.toJSON() ||
                  answer.toJSON(),
              },
            },
          );

          if (cancelled) return;

          setPeerState("connecting");

          await flushLocalCandidates();
        } else {
          // Runner initiates an outgoing Customer call.
          const offer = await peer.createOffer();

          await peer.setLocalDescription(offer);

          const created = await apiRequest<StartCallResponse>(
            endpoint,
            {
              method: "POST",
              body: {
                action: "start",
                offer:
                  peer.localDescription?.toJSON() ||
                  offer.toJSON(),
              },
            },
          );

          if (cancelled) return;

          callIdRef.current = created.call.id;
          afterRef.current =
            Number(created.offerSignalId) || 0;

          updateCall(created.call);
          setPeerState("connecting");

          await flushLocalCandidates();
        }

        if (cancelled || !callIdRef.current) return;

        pollTimer = setInterval(() => {
          void pollCallState();
        }, 1000);

        void pollCallState();
} catch (cause) {
  if (!cancelled) {
    stopAudioSession();

    setError(
            cause instanceof Error
              ? cause.message
              : "SaMi could not establish the voice call.",
          );

          // If this was an accepted incoming invitation but audio
          // setup failed, reject it rather than leave it ringing.
          if (
            incomingCallId &&
            callIdRef.current &&
            callStatusRef.current === "ringing"
          ) {
            await apiRequest(
              endpoint,
              {
                method: "POST",
                body: {
                  action: "reject",
                  callId: incomingCallId,
                },
              },
            ).catch(() => undefined);

            callStatusRef.current = "rejected";
            setCall((current) =>
              current
                ? { ...current, status: "rejected" }
                : current,
            );
          }
        }
      } finally {
        if (!cancelled) setWorking(false);
      }
    }

    void start();

   return () => {
  cancelled = true;

  stopAudioSession();

  if (pollTimer) clearInterval(pollTimer);

      if (localPeer) {
        localPeer.onicecandidate = null;
        localPeer.ontrack = null;
        localPeer.onconnectionstatechange = null;
        localPeer.close();
      }

      if (localStream) {
        localStream.getTracks().forEach((track) => track.stop());
      }

      if (peerRef.current === localPeer) {
        peerRef.current = null;
      }

      if (streamRef.current === localStream) {
        streamRef.current = null;
      }
    };
    // This connection is recreated only when the job or invitation changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
  endpoint,
  jobId,
  incomingCallId,
  updateCall,
  startAudioSession,
  stopAudioSession,
]);

  const connected = peerState === "connected";
  const terminal = isTerminal(call?.status);

  const duration = formatDuration(elapsed);

  const statusLabel = connected
    ? duration
    : call?.status === "rejected"
      ? "Call declined"
      : call?.status === "missed"
        ? "Call not answered"
        : call?.status === "failed"
          ? "Call failed"
          : call?.status === "ended"
            ? "Call ended"
            : peerState === "failed"
              ? "Connection failed"
              : call?.status === "active"
                ? "Connecting audio…"
                : incomingCallId
                  ? "Connecting to Customer…"
                  : call
                    ? "Calling Customer…"
                    : "Preparing call…";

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
          paddingHorizontal: 22,
          paddingTop: 10,
          paddingBottom: 24,
          justifyContent: "space-between",
        }}
      >
        {/* TOP BAR */}
        <View
          style={{
            minHeight: 54,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="End call and return"
            onPress={() => void finishCall()}
            style={{
              width: 44,
              height: 44,
              borderRadius: 14,
              backgroundColor: colors.surfaceRaised,
              borderWidth: 1,
              borderColor: colors.border,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Ionicons
              name="chevron-down"
              size={23}
              color={colors.icon}
            />
          </Pressable>

          <View style={{ alignItems: "center", gap: 3 }}>
            <Text
              style={{
                color: colors.text,
                fontSize: 15,
                fontWeight: "900",
              }}
            >
              SaMi voice call
            </Text>

            <Text
              style={{
                color: colors.textSubtle,
                fontSize: 10,
                fontWeight: "800",
                letterSpacing: 1.2,
              }}
            >
              RUNNER CONTACT
            </Text>
          </View>

          <View style={{ width: 44 }} />
        </View>

        {/* CUSTOMER IDENTITY AND CALL STATUS */}
        <View
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            paddingHorizontal: 8,
            gap: 12,
          }}
        >
          <View
            style={{
              width: 166,
              height: 166,
              borderRadius: 83,
              backgroundColor: colors.blueSoft,
              borderWidth: 7,
              borderColor: colors.border,
              alignItems: "center",
              justifyContent: "center",
              overflow: "hidden",
              marginBottom: 14,
            }}
          >
            {customerAvatarUrl ? (
              <Image
                source={{ uri: customerAvatarUrl }}
                style={{
                  width: 152,
                  height: 152,
                  borderRadius: 76,
                }}
              />
            ) : (
              <View
                style={{
                  width: 152,
                  height: 152,
                  borderRadius: 76,
                  backgroundColor: colors.surfaceRaised,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Text
                  style={{
                    color: colors.blue,
                    fontSize: 45,
                    fontWeight: "900",
                  }}
                >
                  {initials || "C"}
                </Text>
              </View>
            )}
          </View>

          <Text
            style={{
              color: colors.text,
              fontSize: 26,
              fontWeight: "900",
              textAlign: "center",
            }}
          >
            {customerName}
          </Text>

          {customerRating ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
              }}
            >
              <Ionicons
                name="star"
                size={15}
                color={colors.amber}
              />
              <Text
                style={{
                  color: colors.textMuted,
                  fontSize: 13,
                  fontWeight: "800",
                }}
              >
                {customerRating}
              </Text>
            </View>
          ) : null}

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              paddingHorizontal: 15,
              paddingVertical: 9,
              borderRadius: 30,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: connected
                ? colors.successSoft
                : terminal
                  ? colors.dangerSoft
                  : colors.warningSoft,
              marginTop: 10,
            }}
          >
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: 4,
                backgroundColor: connected
                  ? colors.success
                  : terminal
                    ? colors.red
                    : colors.warning,
              }}
            />

            <Text
              style={{
                color: connected
                  ? colors.success
                  : terminal
                    ? colors.red
                    : colors.warning,
                fontSize: 12,
                fontWeight: "900",
              }}
            >
              {statusLabel}
            </Text>
          </View>

          {remoteAudioReady && connected ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 7,
                paddingHorizontal: 13,
                paddingVertical: 8,
                borderRadius: 30,
                backgroundColor: colors.successSoft,
              }}
            >
              <Ionicons
                name="volume-medium"
                size={17}
                color={colors.success}
              />

              <Text
                style={{
                  color: colors.success,
                  fontSize: 11,
                  fontWeight: "800",
                }}
              >
                Customer audio received
              </Text>
            </View>
          ) : null}

          {working ? (
            <ActivityIndicator
              size="small"
              color={colors.blue}
              style={{ marginTop: 8 }}
            />
          ) : null}

          {error ? (
            <View
              style={{
                width: "100%",
                borderRadius: 14,
                padding: 13,
                backgroundColor: colors.dangerSoft,
                borderWidth: 1,
                borderColor: colors.border,
                marginTop: 12,
              }}
            >
              <Text
                accessibilityRole="alert"
                style={{
                  color: colors.red,
                  fontSize: 12,
                  lineHeight: 19,
                  textAlign: "center",
                  fontWeight: "600",
                }}
              >
                {error}
              </Text>
            </View>
          ) : null}
        </View>

        {/* CALL CONTROLS */}
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: colors.border,
            paddingTop: 22,
            gap: 18,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              justifyContent: "center",
              alignItems: "flex-start",
              gap: 42,
            }}
          >
            <View style={{ alignItems: "center", gap: 9 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={muted ? "Unmute microphone" : "Mute microphone"}
                disabled={terminal || working || finishing}
                onPress={() => setMuted((value) => !value)}
                style={{
                  width: 60,
                  height: 60,
                  borderRadius: 30,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: muted
                    ? colors.blueSoft
                    : colors.surfaceRaised,
                  borderWidth: 1,
                  borderColor: muted
                    ? colors.blue
                    : colors.border,
                  opacity: terminal || working || finishing ? 0.5 : 1,
                }}
              >
                <Ionicons
                  name={muted ? "mic-off" : "mic"}
                  size={24}
                  color={muted ? colors.blue : colors.icon}
                />
              </Pressable>

              <Text
                style={{
                  color: colors.textMuted,
                  fontSize: 12,
                  fontWeight: "800",
                }}
              >
                {muted ? "Unmute" : "Mute"}
              </Text>
            </View>

            <View style={{ alignItems: "center", gap: 9 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="End voice call"
                disabled={finishing}
                onPress={() => void finishCall()}
                style={{
                  width: 68,
                  height: 68,
                  borderRadius: 34,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: colors.red,
                  opacity: finishing ? 0.55 : 1,
                }}
              >
                {finishing ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <Ionicons
                    name="call"
                    size={26}
                    color="#FFFFFF"
                    style={{ transform: [{ rotate: "135deg" }] }}
                  />
                )}
              </Pressable>

              <Text
                style={{
                  color: colors.text,
                  fontSize: 12,
                  fontWeight: "900",
                }}
              >
                End call
              </Text>
            </View>
          </View>

          <Text
            style={{
              color: colors.textSubtle,
              fontSize: 11,
              lineHeight: 17,
              textAlign: "center",
              paddingHorizontal: 10,
            }}
          >
            Calls are linked to this errand. Use messages if the voice
            connection cannot be established.
          </Text>
        </View>
      </View>
    </SafeAreaView>
  );
}
