
import { useCallback, useEffect, useRef, useState } from "react";
import {
  PermissionsAndroid,
  Platform,
} from "react-native";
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

const CALL_UNAVAILABLE_ERROR =
  "This call couldn't be started right now.";

function isCallUnavailable(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  const code = (cause as Error & { code?: string }).code;
  return code === "CALL_NOT_ACTIVE" ||
    code === "CALL_TERMINAL" ||
    cause.message === CALL_UNAVAILABLE_ERROR;
}

function isTerminal(status: CallStatus | null | undefined) {
  return (
    status === "rejected" ||
    status === "ended" ||
    status === "missed" ||
    status === "failed"
  );
}

export function useCustomerVoiceCall(
  errandId: string,
  incomingCallId = "",
  acceptIncoming = false,
) {
  const endpoint = errandId
    ? `/api/customer/errands/${encodeURIComponent(errandId)}/voice-call`
    : "";

  const [call, setCall] = useState<VoiceCall | null>(null);
  const [working, setWorking] = useState(true);
  const [muted, setMuted] = useState(false);
  const [peerState, setPeerState] = useState("new");
  const [error, setError] = useState("");
  const [remoteAudioReady, setRemoteAudioReady] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [finishing, setFinishing] = useState(false);
  const [speakerEnabled, setSpeakerEnabled] = useState(false);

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
const ringbackActiveRef = useRef(false);
const speakerEnabledRef = useRef(false);

  const connectedAtRef = useRef<number | null>(null);
  const callStatusRef = useRef<CallStatus | null>(null);

  const stopRingback = useCallback(() => {
    if (!ringbackActiveRef.current) return;

    ringbackActiveRef.current = false;
    try {
      InCallManager.stopRingback();
    } catch (cause) {
      console.warn(
        "[SaMi Customer Voice] Ringback cleanup failed.",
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
    speakerEnabledRef.current = false;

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
        "[SaMi Customer Voice] Audio session cleanup failed.",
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
      "[SaMi Customer Voice] Audio route change failed.",
      cause instanceof Error ? cause.message : "Unknown error",
    );
  }
}, []);

  useEffect(() => {
    mutedRef.current = muted;

    streamRef.current?.getAudioTracks().forEach((track) => {
      track.enabled = !muted;
    });
  }, [muted]);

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

  const finishCall = useCallback(async (): Promise<boolean> => {
    if (finishingRef.current) return false;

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
            resourceId: errandId,
          });
          persistedForRetry = true;
        } catch (storageCause) {
          // Never tear down an active call if neither durable retry storage
          // nor a server-confirmed termination is available.
          try {
            await apiRequest(endpoint, {
              method: "POST",
              body: { action: "end", callId: activeCallId },
            });
          } catch (cause) {
            canCloseLocally = false;
            setError("SaMi could not confirm that the call ended. Check your connection and try End call again.");
            console.warn(
              "[SaMi Customer Voice] Could not persist call termination.",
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
            // The durable SecureStore entry remains queued and is retried
            // on app resume and while the app is active.
            console.warn(
              "[SaMi Customer Voice] Call end queued for retry.",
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

        setRemoteAudioReady(false);
        setFinishing(false);
      }
    }

    // The caller may navigate away only when resources were safely closed or
    // the end request was durably queued. False means keep the call visible.
    return canCloseLocally;
  }, [endpoint, errandId, stopAudioSession]);

  const rejectIncomingCall = useCallback(async (): Promise<boolean> => {
    const targetCallId =
      incomingCallId ||
      (call?.callerType === "runner" ? call.id : "");
    if (!endpoint || !targetCallId || call?.status !== "ringing" || finishingRef.current) {
      return false;
    }

    setFinishing(true);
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
      return true;
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The incoming call could not be declined. Please try again.",
      );
      return false;
    } finally {
      setFinishing(false);
    }
  }, [endpoint, incomingCallId, call?.id, call?.callerType, call?.status]);

  useEffect(() => {
    let cancelled = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let disconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pollBusy = false;

    let localPeer: RTCPeerConnection | null = null;
    let localStream: MediaStream | null = null;

    let isIncomingCall = false;
    let activeIncomingCallId = "";
    let nativeAnswerFulfilled = false;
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
            "[SaMi Customer Voice] Failed-call status update failed.",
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

    async function requestMicrophonePermission() {
      if (Platform.OS !== "android") return;

      const granted = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
        {
          title: "SaMi voice call",
          message:
            "Allow SaMi to use your microphone during this errand call.",
          buttonPositive: "Allow",
          buttonNegative: "Not now",
        },
      );

      if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
        throw new Error(
          "Microphone permission is required for a SaMi voice call.",
        );
      }
    }

    async function flushRemoteCandidates(
      peer: RTCPeerConnection,
    ) {
      for (
        const candidate of
        pendingRemoteCandidatesRef.current.splice(0)
      ) {
        try {
          await peer.addIceCandidate(
            new RTCIceCandidate(candidate),
          );
        } catch {
          // Ignore stale or duplicate candidates.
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

      await apiRequest(endpoint, {
        method: "POST",
        body: {
          action: "signal",
          callId: activeCallId,
          signalType: "ice_candidate",
          payload: candidate,
        },
      });
    }

    async function flushLocalCandidates() {
      if (!callIdRef.current) return;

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
        (signal.signalType === "offer" ||
          signal.signalType === "answer") &&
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
      const waitingForAnswer = isIncomingCall && !acceptIncoming && Boolean(activeIncomingCallId);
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
            setRemoteAudioReady(false);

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
            "[SaMi Customer Voice] Call status synchronization failed.",
            cause instanceof Error
              ? cause.message
              : "Unknown error",
          );
        }
      } finally {
        pollBusy = false;
      }
    }

    async function start() {
      if (startedRef.current) return;

      startedRef.current = true;
      setWorking(true);
      setError("");

      callIdRef.current = "";
      afterRef.current = 0;
      remoteDescriptionSetRef.current = false;
      pendingLocalCandidatesRef.current = [];
      pendingRemoteCandidatesRef.current = [];

      if (!errandId || !endpoint) {
        setError("The errand could not be identified.");
        setWorking(false);
        return;
      }

      try {
        // Retrieve the existing call, if any, and Cloudflare ICE servers.
        const initialUrl = incomingCallId
          ? `${endpoint}?callId=${encodeURIComponent(incomingCallId)}&after=0&includeIceServers=1`
          : `${endpoint}?includeIceServers=1`;

        const initialSync = await apiRequest<VoiceCallSync>(
          initialUrl,
        );

        if (cancelled) return;

        const existingCall = initialSync.call;

        if (incomingCallId) {
          if (
            !existingCall ||
            existingCall.id !== incomingCallId ||
            existingCall.status !== "ringing" ||
            existingCall.callerType !== "runner" ||
            existingCall.calleeType !== "customer"
          ) {
            // The authenticated server sync has confirmed this invitation
            // is absent, terminal, or not an incoming Runner call for this
            // Customer. A retained native Answer action is no longer usable.
            for (const action of getPendingVoipCallActions()) {
              if (action.action === "answer" && action.callId === incomingCallId) {
                acknowledgeNativeVoipCallAction(action.actionId);
              }
            }
            throw new Error(
              "This incoming Runner call is no longer available.",
            );
          }

          isIncomingCall = true;
          activeIncomingCallId = incomingCallId;
          updateCall(existingCall);
        } else if (
          existingCall &&
          existingCall.status === "ringing" &&
          existingCall.callerType === "runner" &&
          existingCall.calleeType === "customer"
        ) {
          // The Runner has already initiated a call.
          isIncomingCall = true;
          activeIncomingCallId = existingCall.id;
          updateCall(existingCall);
        } else if (
          existingCall &&
          !isTerminal(existingCall.status)
        ) {
          throw new Error(
            "A voice call is already ringing or active for this errand.",
          );
        }

        // Opening a notification only displays the incoming-call screen.
        // Do not claim the call, request microphone permission or create WebRTC
        // resources until the Customer explicitly accepts in that screen.
        if (isIncomingCall && !acceptIncoming) {
          callIdRef.current = "";
          setPeerState("ringing");
          pollTimer = setInterval(() => {
            void pollCallState();
          }, 2000);
          void pollCallState();
          return;
        }

        if (isIncomingCall) {
          callIdRef.current = activeIncomingCallId;
        }

        const iceServers = initialSync.iceServers ?? [];

        if (iceServers.length === 0) {
          throw new Error(
            "SaMi could not load the voice-call network configuration.",
          );
        }

        if (cancelled) return;

        await requestMicrophonePermission();

        localStream = await mediaDevices.getUserMedia({
          audio: true,
          video: false,
        });

        if (cancelled || finishingRef.current) {
          localStream.getTracks().forEach((track) => track.stop());
          return;
        }

        streamRef.current = localStream;
        startAudioSession(!isIncomingCall);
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
              !nativeAnswerFulfilled
            ) {
              const pendingAnswer = getPendingVoipCallActions().find(
                (item) => item.action === "answer" && item.callId === activeIncomingCallId,
              );
              if (pendingAnswer) {
                completeNativeVoipCallAnswer(pendingAnswer.actionId, true);
              }
              nativeAnswerFulfilled = true;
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
          event: { candidate: RTCIceCandidate | null },
        ) => {
          const candidate = event.candidate?.toJSON();

          if (!candidate) return;

          void sendLocalCandidate(
            candidate as IceCandidatePayload,
          ).catch((cause) => {
            if (!cancelled) {
              console.warn(
                "[SaMi Customer Voice] ICE candidate signaling failed.",
                cause instanceof Error
                  ? cause.message
                  : "Unknown error",
              );
            }
          });
        };

        if (isIncomingCall) {
          // Process the Runner's offer and initial ICE candidates.
          for (const signal of initialSync.signals ?? []) {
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
              "The Runner's call offer could not be loaded.",
            );
          }

          const answer = await peer.createAnswer();

          await peer.setLocalDescription(answer);

          await apiRequest(endpoint, {
            method: "POST",
            body: {
              action: "answer",
              callId: activeIncomingCallId,
              answer:
                peer.localDescription?.toJSON() ||
                answer.toJSON(),
            },
          });

          if (cancelled) return;

          callStatusRef.current = "active";

          setCall((current) =>
            current ? { ...current, status: "active" } : current,
          );

          setPeerState("connecting");

          await flushLocalCandidates();
        } else {
          // Customer initiates a new call to the assigned Runner.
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

          callIdRef.current = created.call.id;
          afterRef.current =
            Number(created.offerSignalId) || 0;

          updateCall(created.call);

          if (cancelled || finishingRef.current) {
            await apiRequest(endpoint, {
              method: "POST",
              body: {
                action: "end",
                callId: created.call.id,
              },
            }).catch(() => undefined);

            return;
          }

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
            "[SaMi Customer Voice] Call setup failed.",
            technicalMessage,
          );

          if (isCallUnavailable(cause)) {
            // The server has confirmed that this errand/call is no longer
            // active. Remove the persisted native Answer action so a JS
            // restart cannot repeatedly reopen a terminal call.
            for (const action of getPendingVoipCallActions()) {
              if (action.action === "answer" && action.callId === activeIncomingCallId) {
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
                  : normalizedMessage.includes("no longer available")
                    ? "This call is no longer available."
                    : "Call unavailable.",
            );

            if (
              activeIncomingCallId &&
              callStatusRef.current === "ringing"
            ) {
              const rejectConfirmed = await apiRequest(endpoint, {
                method: "POST",
                body: {
                  action: "reject",
                  callId: activeIncomingCallId,
                },
              }).then(() => true, () => false);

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
      } finally {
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
 }, [
  endpoint,
  errandId,
  incomingCallId,
  acceptIncoming,
  updateCall,
  startAudioSession,
  stopAudioSession,
  stopRingback,
]);

return {
  call,
  working,
  muted,
  speakerEnabled,
  toggleSpeaker,
    setMuted,
    peerState,
    error,
    remoteAudioReady,
    elapsed,
    finishing,
    connected: peerState === "connected",
    finishCall,
    rejectIncomingCall,
  };
}
