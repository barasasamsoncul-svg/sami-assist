
import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import {
  ActivityIndicator,
  Animated,
  BackHandler,
  Image,
  PanResponder,
  PermissionsAndroid,
  Platform,
  Pressable,
  StatusBar,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import {
  mediaDevices,
  RTCPeerConnection,
  RTCIceCandidate,
  RTCSessionDescription,
  type MediaStream,
} from "react-native-webrtc";

import { apiRequest } from "@/api";
import {
  acknowledgePendingCallEnd,
  enqueuePendingCallEnd,
} from "@/features/notifications/pending-call-ends";
import InCallManager from "react-native-incall-manager";
import { acknowledgeNativeVoipCallAction, getPendingVoipCallActions } from "@/features/notifications/sami-voip-native";
import {
  completeNativeVoipCallAnswer,
  endNativeCall,
  isNativeCallKitAudioActive,
} from "@/features/notifications/sami-voip-native";
import { useRunnerTheme } from "@/theme";
import { clearRunnerCallMiniPlayer, getRunnerCallMiniPlayer, setRunnerCallMiniPlayer, useRunnerCallMiniPlayer } from "@/features/runner-voice-calls/runner-call-mini-player-state";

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

const CALL_UNAVAILABLE_ERROR =
  "This call couldn't be started right now.";

function isCallUnavailable(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  const code = (cause as Error & { code?: string }).code;
  return code === "CALL_NOT_ACTIVE" ||
    code === "CALL_TERMINAL" ||
    cause.message === CALL_UNAVAILABLE_ERROR;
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
    acceptIncoming?: string | string[];
  }>();

  const jobId = parameterValue(params.id).trim();
  const incomingCallId = parameterValue(params.callId).trim();
  const nativeAcceptedIncoming = parameterValue(params.acceptIncoming) === "1";
  const customerName =
    parameterValue(params.customerName).trim() || "Customer";
  const fallbackCustomerAvatarUrl =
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
  const miniPlayer=useRunnerCallMiniPlayer();
  const terminalNavigationRef=useRef(false);
  const isMinimized=miniPlayer?.jobId===jobId&&miniPlayer.minimized;

  const endpoint = jobId
    ? `/api/runner/jobs/${encodeURIComponent(jobId)}/voice-call`
    : "";

  const [call, setCall] = useState<VoiceCall | null>(null);
  const [working, setWorking] = useState(true);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [muted, setMuted] = useState(false);
  const [speakerEnabled, setSpeakerEnabled] = useState(false);
  const [peerState, setPeerState] = useState("new");
  const [error, setError] = useState("");
  const [remoteAudioReady, setRemoteAudioReady] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [finishing, setFinishing] = useState(false);
  const [userAcceptedIncoming, setUserAcceptedIncoming] = useState(nativeAcceptedIncoming);
  const [incomingActionBusy, setIncomingActionBusy] = useState(false);
  const [customerAvatarUrl, setCustomerAvatarUrl] = useState<string | null>(
    fallbackCustomerAvatarUrl || null,
  );
  const incomingSwipeX = useRef(new Animated.Value(0)).current;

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
const nativeAnswerFulfilledRef = useRef(false);
const mutedRef = useRef(false);
const audioSessionStartedRef = useRef(false);
const ringbackActiveRef = useRef(false);
const speakerEnabledRef = useRef(false);
const connectedAtRef = useRef<number | null>(null);
  const callStatusRef = useRef<CallStatus | null>(null);

  useEffect(() => {
    let active = true;

    async function loadCustomerPhoto() {
      if (!jobId) {
        setCustomerAvatarUrl(fallbackCustomerAvatarUrl || null);
        return;
      }

      try {
        const result = await apiRequest<{ photoUrl: string | null }>(
          `/api/runner/jobs/${encodeURIComponent(jobId)}/customer-photo`,
        );
        if (!active) return;
        setCustomerAvatarUrl(result.photoUrl || fallbackCustomerAvatarUrl || null);
        setAvatarFailed(false);
      } catch {
        if (!active) return;
        setCustomerAvatarUrl(fallbackCustomerAvatarUrl || null);
      }
    }

    void loadCustomerPhoto();
    return () => {
      active = false;
    };
  }, [jobId, fallbackCustomerAvatarUrl]);

  useEffect(() => {
    setAvatarFailed(false);
  }, [customerAvatarUrl]);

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

  const stopRingback = useCallback(() => {
    if (!ringbackActiveRef.current) return;

    ringbackActiveRef.current = false;
    try {
      InCallManager.stopRingback();
    } catch (cause) {
      console.warn(
        "[SaMi Runner Voice] Ringback cleanup failed.",
        cause instanceof Error ? cause.message : "Unknown error",
      );
    }
  }, []);

  const updateCall = useCallback((nextCall: VoiceCall) => {
    callStatusRef.current = nextCall.status;
    if (nextCall.status !== "ringing") stopRingback();
    setCall(nextCall);
  }, [stopRingback]);

  const startAudioSession = useCallback((withRingback = false) => {
    if (audioSessionStartedRef.current) return;

    // CallKit owns AVAudioSession after didActivate. Do not start a
    // competing native audio session while the system call is active.
    if (!(Platform.OS === "ios" && isNativeCallKitAudioActive())) {
      InCallManager.start({
        media: "audio",
        ...(withRingback ? { ringback: "_BUNDLE_" } : {}),
      });
    }

    audioSessionStartedRef.current = true;
    ringbackActiveRef.current = withRingback;

    // Use the earpiece as the initial audio route.
    InCallManager.setForceSpeakerphoneOn(false);
    setSpeakerEnabled(false);
  }, []);

  const stopAudioSession = useCallback(() => {
    const wasStarted = audioSessionStartedRef.current;

    stopRingback();
    audioSessionStartedRef.current = false;
    speakerEnabledRef.current = false;
    setSpeakerEnabled(false);

    if (!wasStarted) return;

    try {
      InCallManager.stop();
    } catch (cause) {
      console.warn(
        "[SaMi Runner Voice] Audio session cleanup failed.",
        cause instanceof Error ? cause.message : "Unknown error",
      );
    }
  }, [stopRingback]);

const toggleSpeaker = useCallback(() => {
  if (!audioSessionStartedRef.current) return;

  const next = !speakerEnabledRef.current;

  try {
    InCallManager.setForceSpeakerphoneOn(next);
    speakerEnabledRef.current = next;
    setSpeakerEnabled(next);
  } catch (cause) {
    console.warn(
      "[SaMi Runner Voice] Audio route change failed.",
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
    let canCloseLocally = true;
    let persistedForRetry = false;

    try {
      if (
        activeCallId &&
        !isTerminal(currentStatus)
      ) {
        try {
          await enqueuePendingCallEnd({
            callId: activeCallId,
            resourceId: jobId,
          });
          persistedForRetry = true;
        } catch (storageCause) {
          try {
            await apiRequest(endpoint, {
              method: "POST",
              body: { action: "end", callId: activeCallId },
            });
          } catch (cause) {
            canCloseLocally = false;
            setError("SaMi could not confirm that the call ended. Check your connection and try End call again.");
            console.warn(
              "[SaMi Runner Voice] Could not persist call termination.",
              storageCause instanceof Error ? storageCause.message : "Unknown storage error",
              cause instanceof Error ? cause.message : "Unknown server error",
            );
          }
        }

        if (persistedForRetry) {
          try {
            await apiRequest(endpoint, {
              method: "POST",
              body: { action: "end", callId: activeCallId },
            });
            await acknowledgePendingCallEnd(activeCallId);
          } catch (cause) {
            console.warn(
              "[SaMi Runner Voice] Call end queued for retry.",
              cause instanceof Error ? cause.message : "Unknown error",
            );
          }
        }
      }
    } finally {
      if (!canCloseLocally) {
        finishingRef.current = false;
        setFinishing(false);
      } else {
        if (activeCallId) endNativeCall(activeCallId);
        stopAudioSession();

        peerRef.current?.close();
        peerRef.current = null;

        streamRef.current?.getTracks().forEach((track) => {
          track.stop();
        });
        streamRef.current = null;

        setFinishing(false);
        clearRunnerCallMiniPlayer(jobId);
        router.back();
      }
    }
  }, [endpoint, jobId, stopAudioSession]);

  const rejectIncomingCall = useCallback(async (): Promise<boolean> => {
    const targetCallId =
      incomingCallId ||
      (call?.callerType === "customer" ? call.id : "");
    if (!endpoint || !targetCallId || call?.status !== "ringing" || finishingRef.current) {
      return false;
    }

    setIncomingActionBusy(true);
    try {
      await apiRequest(endpoint, {
        method: "POST",
        body: { action: "reject", callId: targetCallId },
      });
      callStatusRef.current = "rejected";
      setCall((current) =>
        current ? { ...current, status: "rejected" } : current,
      );
      setPeerState("rejected");
      endNativeCall(targetCallId, "remoteEnded");
      clearRunnerCallMiniPlayer(jobId);
      return true;
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The incoming call could not be declined. Please try again.",
      );
      return false;
    } finally {
      setIncomingActionBusy(false);
    }
  }, [endpoint, jobId, incomingCallId, call?.id, call?.callerType, call?.status]);

  const minimizeCall=useCallback(()=>{
    const current=getRunnerCallMiniPlayer();
    if(!current||current.jobId!==jobId)return;
    setRunnerCallMiniPlayer({...current,minimized:true});
  },[jobId]);

  const openMessages = useCallback(() => {
    if (!jobId || finishing) return;
    const currentCall = getRunnerCallMiniPlayer();
    if (currentCall && currentCall.jobId === jobId) {
      setRunnerCallMiniPlayer({ ...currentCall, minimized: true });
    }
    router.push({
      pathname: "/(app)/errand/[id]/messages",
      params: { id: jobId },
    } as never);
  }, [jobId, finishing]);

  // A covered call screen must not intercept Back presses from the screen above it.
  useFocusEffect(useCallback(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!isMinimized) minimizeCall();
      return true;
    });
    return () => subscription.remove();
  }, [isMinimized, minimizeCall]));

  // Build the WebRTC connection and establish or answer the call.
  useEffect(() => {
    let cancelled = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let disconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pollBusy = false;

    let localPeer: RTCPeerConnection | null = null;
    let localStream: MediaStream | null = null;
        let callAccessUnavailable = false;

    function stopLocalCallResources() {
      const activeCallId = callIdRef.current;
      if (activeCallId) {
        endNativeCall(activeCallId, "remoteEnded");
      }

      stopAudioSession();

      const peer = localPeer ?? peerRef.current;

      if (peer) {
        peer.onicecandidate = null;
        peer.ontrack = null;
        peer.onconnectionstatechange = null;
        peer.close();
      }

      localPeer = null;
      peerRef.current = null;

      const stream = localStream ?? streamRef.current;

      stream?.getTracks().forEach((track) => track.stop());

      localStream = null;
      streamRef.current = null;

      callIdRef.current = "";
      callStatusRef.current = null;

      setRemoteAudioReady(false);
    }

    function terminateFailedConnection() {
      const activeCallId = callIdRef.current;
      const activeStatus = callStatusRef.current;

      if (activeCallId && activeStatus && !isTerminal(activeStatus)) {
        void apiRequest(endpoint, {
          method: "POST",
          body: { action: "fail", callId: activeCallId },
        }).catch((cause) => {
          console.warn(
            "[SaMi Runner Voice] Failed-call status update failed.",
            cause instanceof Error ? cause.message : "Unknown error",
          );
        });
      }

      if (cancelled) return;

      callStatusRef.current = "failed";
      setCall((current) => current ? { ...current, status: "failed" } : current);
      setPeerState("failed");
      setError("The call connection was lost. Please try again.");
      stopLocalCallResources();
    }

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
      const waitingForAnswer = Boolean(activeIncomingCallId) && !userAcceptedIncoming;
      const activeCallId = callIdRef.current ||
        (waitingForAnswer ? activeIncomingCallId : "");

      if (
        !activeCallId ||
        (!localPeer && !waitingForAnswer) ||
        pollBusy ||
        cancelled ||
        callAccessUnavailable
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
            for (const action of getPendingVoipCallActions()) {
              if (action.action === "answer" && action.callId === activeCallId) {
                acknowledgeNativeVoipCallAction(action.actionId);
              }
            }
            setPeerState(sync.call.status);
            endNativeCall(
              activeCallId,
              sync.call.status === "missed" ? "unanswered" : "remoteEnded",
            );
            stopAudioSession();

            localPeer?.close();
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

        if (waitingForAnswer) {
          if (!sync.call) {
            setError("This incoming call is no longer available.");
            setCall((current) =>
              current ? { ...current, status: "ended" } : current,
            );
            setPeerState("ended");
            endNativeCall(activeCallId, "unanswered");
            return;
          }

          if (sync.call.status !== "ringing") {
            setError("This call was answered on another device.");
            setCall({ ...sync.call, status: "ended" });
            setPeerState("ended");
            endNativeCall(activeCallId, "remoteEnded");
            return;
          }

          // The offer is intentionally not applied until this device accepts.
          // Keep only the call state cursor current while the incoming screen waits.
          afterRef.current = Math.max(
            afterRef.current,
            Number(sync.nextAfter) || 0,
          );
          return;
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
        if (!cancelled && isCallUnavailable(cause)) {
          for (const action of getPendingVoipCallActions()) {
            if (action.action === "answer" && action.callId === activeCallId) {
              acknowledgeNativeVoipCallAction(action.actionId);
            }
          }
          callAccessUnavailable = true;
          setError(CALL_UNAVAILABLE_ERROR);
          setCall(null);
          setPeerState("ended");
          stopLocalCallResources();
        } else if (!cancelled) {
          console.warn(
            "[SaMi Runner Voice] Call status synchronization failed.",
            cause instanceof Error
              ? cause.message
              : "Unknown error",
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

    let activeIncomingCallId = "";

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
            // The server has confirmed this invitation is absent, terminal,
            // or not an incoming Customer call for this Runner.
            for (const action of getPendingVoipCallActions()) {
              if (action.action === "answer" && action.callId === incomingCallId) {
                acknowledgeNativeVoipCallAction(action.actionId);
              }
            }
            throw new Error(
              "This incoming call has ended or is no longer available.",
            );
          }

          activeIncomingCallId = incomingCallId;
          updateCall(initialSync.call);
        } else if (
          initialSync.call &&
          initialSync.call.status === "ringing" &&
          initialSync.call.callerType === "customer" &&
          initialSync.call.calleeType === "runner"
        ) {
          activeIncomingCallId = initialSync.call.id;
          updateCall(initialSync.call);
        } else if (
          initialSync.call &&
          !isTerminal(initialSync.call.status)
        ) {
          throw new Error(
            "Another voice call is already ringing or connected for this errand.",
          );
        }

        // Opening the notification only shows this incoming-call screen.
        // The Runner must explicitly swipe to accept before microphone or
        // WebRTC resources are created and before the server receives answer.
        if (activeIncomingCallId && !userAcceptedIncoming) {
          callIdRef.current = "";
          setPeerState("ringing");
          pollTimer = setInterval(() => {
            void pollCallState();
          }, 2000);
          void pollCallState();
          return;
        }

        if (activeIncomingCallId) {
          callIdRef.current = activeIncomingCallId;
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
        startAudioSession(!activeIncomingCallId);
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
            stopRingback();
            if (disconnectTimer) {
              clearTimeout(disconnectTimer);
              disconnectTimer = null;
            }
            if (!connectedAtRef.current) {
              connectedAtRef.current = Date.now();
            }
            setError("");
            if (
              (Platform.OS === "ios" || Platform.OS === "android") &&
              activeIncomingCallId &&
              !nativeAnswerFulfilledRef.current
            ) {
              const pendingAnswer = getPendingVoipCallActions().find(
                (item) => item.action === "answer" && item.callId === activeIncomingCallId,
              );
              if (pendingAnswer) {
                completeNativeVoipCallAnswer(pendingAnswer.actionId, true);
              }
              nativeAnswerFulfilledRef.current = true;
            }
          } else if (state === "disconnected") {
            if (!disconnectTimer) {
              disconnectTimer = setTimeout(() => {
                disconnectTimer = null;
                if (!cancelled && peer.connectionState === "disconnected") {
                  terminateFailedConnection();
                }
              }, 15000);
            }
          } else if (state === "failed") {
            if (disconnectTimer) {
              clearTimeout(disconnectTimer);
              disconnectTimer = null;
            }
            terminateFailedConnection();
          } else if (disconnectTimer) {
            clearTimeout(disconnectTimer);
            disconnectTimer = null;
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
              console.warn(
                "[SaMi Runner Voice] ICE candidate signaling failed.",
                cause instanceof Error
                  ? cause.message
                  : "Unknown error",
              );
            }
          });
        };

        if (activeIncomingCallId) {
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
                callId: activeIncomingCallId,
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
          const technicalMessage =
            cause instanceof Error ? cause.message : "Unknown error";

          console.warn(
            "[SaMi Runner Voice] Call setup failed.",
            technicalMessage,
          );

          if (isCallUnavailable(cause)) {
            // The server has confirmed the call is no longer active.
            // Clear the stored CallKit Answer so it is not replayed after
            // JavaScript or the application restarts.
            for (const action of getPendingVoipCallActions()) {
              if (action.action === "answer" && action.callId === incomingCallId) {
                acknowledgeNativeVoipCallAction(action.actionId);
              }
            }
            callAccessUnavailable = true;
            setError(CALL_UNAVAILABLE_ERROR);
            setCall(null);
            setPeerState("ended");
            stopLocalCallResources();
          } else {
            stopAudioSession();

            const normalizedMessage = technicalMessage.toLowerCase();

            setError(
              normalizedMessage.includes("active call")
                ? technicalMessage
                : normalizedMessage.includes("microphone")
                  ? "Allow microphone access to make a call."
                  : normalizedMessage.includes("no longer available") ||
                      normalizedMessage.includes("has ended")
                    ? "This call is no longer available."
                    : "Call unavailable.",
            );

            // Reject an incoming invitation if audio setup failed.
            if (
              activeIncomingCallId &&
              callIdRef.current &&
              callStatusRef.current === "ringing"
            ) {
              const rejectConfirmed = await apiRequest(
                endpoint,
                {
                  method: "POST",
                  body: {
                    action: "reject",
                    callId: activeIncomingCallId,
                  },
                },
              ).then(() => true, () => false);

              if (rejectConfirmed) {
                endNativeCall(activeIncomingCallId, "failed");
                callStatusRef.current = "rejected";

                setCall((current) =>
                  current
                    ? { ...current, status: "rejected" }
                    : current,
                );
              }
            }
          }
        }
      }finally {
        if (!cancelled) setWorking(false);
      }
    }

    void start();

   return () => {
  const cleanupCallId = callIdRef.current;
  const cleanupStatus = callStatusRef.current;
  if (
    !finishingRef.current &&
    cleanupCallId &&
    cleanupStatus &&
    !isTerminal(cleanupStatus)
  ) {
    void apiRequest(endpoint, {
      method: "POST",
      body: { action: "end", callId: cleanupCallId },
    }).catch(() => undefined);
  }

  cancelled = true;
  startedRef.current = false;

  stopAudioSession();

  if (disconnectTimer) clearTimeout(disconnectTimer);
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
  userAcceptedIncoming,
  updateCall,
  startAudioSession,
  stopAudioSession,
  stopRingback,
]);

  const connected = peerState === "connected";
  const terminal = isTerminal(call?.status);

  const duration = formatDuration(elapsed);

  useEffect(()=>{
    if(!jobId)return;
    setRunnerCallMiniPlayer({
      jobId,
      callId: incomingCallId || call?.id || "",
      customerName,
      status:
        (incomingCallId || call?.callerType === "customer") && !userAcceptedIncoming
          ? "Incoming call"
          : "Connecting…",
      duration: "",
      minimized: false,
    });
  }, [jobId, incomingCallId, customerName, userAcceptedIncoming, call?.id, call?.callerType]);

  const isIncomingPending =
    Boolean(
      !userAcceptedIncoming &&
      call?.status === "ringing" &&
      call.callerType === "customer"
    );

  const declineIncoming = useCallback(async () => {
    if (incomingActionBusy) return;
    setIncomingActionBusy(true);
    try {
      const declined = await rejectIncomingCall();
      if (declined) clearRunnerCallMiniPlayer(jobId);
    } finally {
      setIncomingActionBusy(false);
    }
  }, [incomingActionBusy, rejectIncomingCall, jobId]);

  const acceptIncoming = useCallback(() => {
    if (incomingActionBusy || userAcceptedIncoming) return;
    incomingSwipeX.stopAnimation();
    incomingSwipeX.setValue(0);
    setUserAcceptedIncoming(true);
    setRunnerCallMiniPlayer({
      jobId,
      callId: incomingCallId || call?.id || "",
      customerName,
      status: "Connecting…",
      duration: "",
      minimized: false,
    });
  }, [incomingActionBusy, userAcceptedIncoming, incomingSwipeX, jobId, incomingCallId, call?.id, customerName]);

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

const statusLabel = connected
  ? duration
  : call?.status === "rejected"
    ? "Call declined"
    : call?.status === "missed"
      ? "No answer"
      : call?.status === "failed" ||
          peerState === "failed"
        ? "Call failed"
        : call?.status === "ended"
          ? "Call ended"
          : error
            ? "Call unavailable"
            : call?.status === "active"
              ? "Connecting…"
              : call?.status === "ringing"
                ? call.callerType === "runner"
                  ? "Calling…"
                  : userAcceptedIncoming
                    ? "Connecting…"
                    : "Incoming call"
                : incomingCallId && !userAcceptedIncoming
                  ? "Incoming call"
                  : incomingCallId
                    ? "Connecting…"
                    : "Calling…";

  useEffect(() => {
    const current = getRunnerCallMiniPlayer();
    if (!current || current.jobId !== jobId) return;
    setRunnerCallMiniPlayer({
      ...current,
      customerName,
      status: statusLabel,
      duration: connected ? duration : "",
    });
  }, [jobId, customerName, statusLabel, connected, duration]);

  useEffect(() => {
    if (error.toLowerCase().includes("active call")) {
      clearRunnerCallMiniPlayer(jobId);
    }
  }, [jobId, error]);

  useEffect(() => {
    if (call?.status && isTerminal(call.status)) {
      clearRunnerCallMiniPlayer(jobId);
    }
  }, [jobId, call?.status]);

  useFocusEffect(useCallback(() => {
    if (
      call?.status &&
      isTerminal(call.status) &&
      !terminalNavigationRef.current &&
      !finishing
    ) {
      terminalNavigationRef.current = true;
      router.back();
    }
  }, [call?.status, finishing]));
  if(isMinimized){return <View pointerEvents="none" style={{flex:1,backgroundColor:"transparent"}}/>;}

                    if (error === CALL_UNAVAILABLE_ERROR) {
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
            onPress={() => void finishCall()}
            style={{
              backgroundColor: colors.blueAction,
              paddingHorizontal: 30,
              paddingVertical: 14,
              borderRadius: 14,
            }}
          >
            <Text
              style={{
                color: colors.onBlue,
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
            accessibilityLabel="Minimize call"
            onPress={minimizeCall}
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
          </View>

          <View style={{ width: 44 }} />
        </View>

        {/* CUSTOMER CALL IDENTITY */}
        <View
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            paddingHorizontal: 8,
            gap: 12,
          }}
        >
          {/* CUSTOMER AVATAR */}
          <View
            style={{
              width: 196,
              height: 196,
              alignItems: "center",
              justifyContent: "center",
              marginBottom: 18,
            }}
          >
            <View
              style={{
                position: "absolute",
                width: 196,
                height: 196,
                borderRadius: 98,
                backgroundColor: colors.blueSoft,
                opacity: 0.7,
              }}
            />

            <View
              style={{
                width: 172,
                height: 172,
                borderRadius: 86,
                borderWidth: 1.5,
                borderColor: colors.blue,
                backgroundColor: colors.surfaceRaised,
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
                {customerAvatarUrl && !avatarFailed ? (
                  <Image
                    source={{ uri: customerAvatarUrl }}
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
                    {initials || "C"}
                  </Text>
                )}
              </View>
            </View>
          </View>

          {/* CUSTOMER NAME */}
          <Text
            style={{
              color: colors.text,
              fontSize: 28,
              fontWeight: "900",
              letterSpacing: -0.6,
              textAlign: "center",
            }}
          >
            {customerName}
          </Text>

          {/* CUSTOMER RATING */}
          {customerRating ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 7,
                paddingHorizontal: 13,
                paddingVertical: 7,
                borderRadius: 20,
                backgroundColor: colors.surfaceRaised,
                borderWidth: 1,
                borderColor: colors.border,
                marginTop: 3,
              }}
            >
              <Ionicons
                name="star"
                size={15}
                color={colors.amber}
              />

              <Text
                style={{
                  color: colors.text,
                  fontSize: 13,
                  fontWeight: "800",
                }}
              >
                {customerRating}
              </Text>
            </View>
          ) : null}

          {/* CALL STATUS */}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 9,
              minHeight: 34,
              marginTop: 13,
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
                fontSize: 16,
                fontWeight: "800",
              }}
            >
              {statusLabel}
            </Text>
          </View>

          {working ? (
            <ActivityIndicator
              size="small"
              color={colors.blue}
              style={{ marginTop: 12 }}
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

        {isIncomingPending ? (
          <View
            style={{
              borderTopWidth: 1,
              borderTopColor: colors.border,
              paddingTop: 22,
              gap: 18,
            }}
          >
            <Text style={{ color: colors.text, fontSize: 15, fontWeight: "800", textAlign: "center" }}>
              Swipe right to accept or left to decline
            </Text>
            <View
              style={{
                height: 66,
                borderRadius: 33,
                backgroundColor: colors.surfaceRaised,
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
                  left: 14,
                  right: 14,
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
                  backgroundColor: colors.blueAction,
                  alignItems: "center",
                  justifyContent: "center",
                  transform: [{ translateX: incomingSwipeX }],
                  opacity: incomingActionBusy ? 0.55 : 1,
                }}
              >
                {incomingActionBusy ? (
                  <ActivityIndicator color={colors.onBlue} />
                ) : (
                  <Ionicons name="swap-horizontal" size={25} color={colors.onBlue} />
                )}
              </Animated.View>
            </View>
            <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Decline incoming call"
                disabled={incomingActionBusy}
                onPress={() => void declineIncoming()}
                style={{ paddingVertical: 10, paddingHorizontal: 14 }}
              >
                <Text style={{ color: colors.red, fontSize: 13, fontWeight: "800" }}>
                  Decline
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Accept incoming call"
                disabled={incomingActionBusy || working}
                onPress={acceptIncoming}
                style={{ paddingVertical: 10, paddingHorizontal: 14 }}
              >
                <Text style={{ color: colors.success, fontSize: 13, fontWeight: "800" }}>
                  Accept
                </Text>
              </Pressable>
            </View>
            {error ? (
              <Text style={{ color: colors.red, fontSize: 12, textAlign: "center" }}>
                {error}
              </Text>
            ) : null}
          </View>
        ) : (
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
              justifyContent: "space-evenly",
              alignItems: "flex-start",
              gap: 8,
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
                        {/* SPEAKER */}
            <View style={{ alignItems: "center", gap: 9 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  speakerEnabled
                    ? "Turn speaker off"
                    : "Turn speaker on"
                }
                disabled={terminal || working || finishing}
                onPress={toggleSpeaker}
                style={{
                  width: 60,
                  height: 60,
                  borderRadius: 30,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: speakerEnabled
                    ? colors.blueSoft
                    : colors.surfaceRaised,
                  borderWidth: 1,
                  borderColor: speakerEnabled
                    ? colors.blue
                    : colors.border,
                  opacity: terminal || working || finishing ? 0.5 : 1,
                }}
              >
                <Ionicons
                  name={speakerEnabled ? "volume-high" : "volume-low"}
                  size={24}
                  color={speakerEnabled ? colors.blue : colors.icon}
                />
              </Pressable>

              <Text
                style={{
                  color: speakerEnabled
                    ? colors.blue
                    : colors.textMuted,
                  fontSize: 12,
                  fontWeight: "800",
                }}
              >
                {speakerEnabled ? "Speaker on" : "Speaker"}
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

            <View style={{ alignItems: "center", gap: 9 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Open Customer messages"
                disabled={!jobId || finishing}
                onPress={openMessages}
                style={{
                  width: 60,
                  height: 60,
                  borderRadius: 30,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: colors.blueSoft,
                  borderWidth: 1,
                  borderColor: colors.border,
                  opacity: !jobId || finishing ? 0.5 : 1,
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
                  fontWeight: "800",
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
