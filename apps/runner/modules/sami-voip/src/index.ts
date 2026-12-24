import { EventEmitter, requireNativeModule } from "expo-modules-core";
import { Platform } from "react-native";

export type SaMiVoipCallAction = {
  action: "answer" | "reject" | "end" | "unanswered" | "audio_activated" | "audio_deactivated" | "provider_reset";
  callId: string;
  errandId?: string;
  jobId?: string;
  callerName?: string;
  callerType?: "customer" | "runner" | "";
  calleeType?: "customer" | "runner" | "";
  connected?: string;
  answered?: string;
};

type Registration = {
  token: string;
  environment: "sandbox" | "production";
};

type NativeVoipModule = {
  register(): void;
  getVoipRegistration(): Registration;
  consumePendingCallActions(): SaMiVoipCallAction[];
  markCallConnected(callId: string): void;
  endCall(callId: string, reason: string): void;
  addListener(eventName: string): void;
  removeListeners(count: number): void;
};

const native = Platform.OS === "ios"
  ? requireNativeModule<NativeVoipModule>("SaMiVoip")
  : null;

const emitter = native ? new EventEmitter(native) : null;

export function isNativeVoipAvailable(): boolean {
  return native !== null;
}

export function registerNativeVoip(): Registration {
  if (!native) return { token: "", environment: "sandbox" };
  native.register();
  return native.getVoipRegistration();
}

export function getNativeVoipRegistration(): Registration {
  if (!native) return { token: "", environment: "sandbox" };
  return native.getVoipRegistration();
}

export function consumePendingVoipCallActions(): SaMiVoipCallAction[] {
  if (!native) return [];
  return native.consumePendingCallActions();
}

export function markNativeCallConnected(callId: string): void {
  if (native && callId) native.markCallConnected(callId);
}

export function endNativeCall(callId: string, reason = "remoteEnded"): void {
  if (native && callId) native.endCall(callId, reason);
}

export function addNativeVoipListener(
  eventName: "onVoipToken" | "onVoipTokenInvalidated" | "onCallActionAvailable",
  listener: (payload: any) => void,
) {
  if (!emitter) return { remove() {} };
  return emitter.addListener(eventName, listener);
}
