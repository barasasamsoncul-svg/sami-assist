import { requireNativeModule, type EventEmitter } from "expo-modules-core";
import { Platform } from "react-native";

export type SaMiVoipCallAction = {
  actionId: string;
  action: "open" | "answer" | "reject" | "end" | "unanswered" | "answer_timeout" | "audio_activated" | "audio_deactivated" | "provider_reset";
  callId: string;
  errandId?: string;
  jobId?: string;
  callerName?: string;
  callerType?: "customer" | "runner" | "";
  calleeType?: "customer" | "runner" | "";
  connected?: string;
  answered?: string;
};

export type SaMiVoipRegistration = {
  token: string;
  environment: "sandbox" | "production";
};

export type SaMiVoipCallRecord = {
  callId: string;
  errandId?: string;
  jobId?: string;
  callerName?: string;
  callerType?: "customer" | "runner" | "";
  calleeType?: "customer" | "runner" | "";
  connected?: string;
  answered?: string;
};

type SaMiVoipEvents = {
  onVoipToken: (payload: SaMiVoipRegistration) => void;
  onVoipTokenInvalidated: (payload: SaMiVoipRegistration) => void;
  onCallActionAvailable: (payload: Record<string, never>) => void;
};

type NativeVoipModule = EventEmitter<SaMiVoipEvents> & {
  register(): void;
  getVoipRegistration(): SaMiVoipRegistration;
  getPendingCallActions(): SaMiVoipCallAction[];
  getActiveCalls(): SaMiVoipCallRecord[];
  acknowledgeCallAction(actionId: string): void;
  isCallKitAudioActive(): boolean;
  markCallConnected(callId: string): void;
  completeCallAnswer(actionId: string, connected: boolean): void;
  endCall(callId: string, reason: string): void;
  showIncomingCall(payload: Record<string, string>): boolean;
  dismissIncomingCall(callId: string): void;
};

const native: NativeVoipModule | null = Platform.OS === "ios" || Platform.OS === "android"
  ? requireNativeModule<NativeVoipModule>("SaMiVoip")
  : null;

export function isNativeVoipAvailable(): boolean {
  return Platform.OS === "ios" && native !== null;
}

export function registerNativeVoip(): SaMiVoipRegistration {
  if (Platform.OS !== "ios" || !native) return { token: "", environment: "sandbox" };
  native.register();
  return native.getVoipRegistration();
}

export function getNativeVoipRegistration(): SaMiVoipRegistration {
  if (Platform.OS !== "ios" || !native) return { token: "", environment: "sandbox" };
  return native.getVoipRegistration();
}

export function getPendingVoipCallActions(): SaMiVoipCallAction[] {
  if (!native) return [];
  return native.getPendingCallActions();
}

export function getActiveNativeCalls(): SaMiVoipCallRecord[] {
  if (!native) return [];
  return native.getActiveCalls();
}

export function acknowledgeNativeVoipCallAction(actionId: string): void {
  if (native && actionId) native.acknowledgeCallAction(actionId);
}

export function isNativeCallKitAudioActive(): boolean {
  return native?.isCallKitAudioActive() ?? false;
}

export function markNativeCallConnected(callId: string): void {
  if (native && callId) native.markCallConnected(callId);
}

export function completeNativeVoipCallAnswer(actionId: string, connected: boolean): void {
  if (!native || !actionId || !connected) return;
  if (Platform.OS === "android") {
    native.acknowledgeCallAction(actionId);
    return;
  }
  native.completeCallAnswer(actionId, connected);
}

export function endNativeCall(callId: string, reason = "remoteEnded"): void {
  if (native && callId) native.endCall(callId, reason);
}

export function showNativeIncomingCall(payload: Record<string, string>): void {
  if (Platform.OS !== "android" || !native) return;
  native.showIncomingCall(payload);
}

export function dismissNativeIncomingCall(callId: string): void {
  if (Platform.OS !== "android" || !native || !callId) return;
  native.dismissIncomingCall(callId);
}

export function addNativeVoipListener<EventName extends keyof SaMiVoipEvents>(
  eventName: EventName,
  listener: SaMiVoipEvents[EventName],
) {
  if (Platform.OS !== "ios" || !native) return { remove() {} };
  return native.addListener(eventName, listener);
}
