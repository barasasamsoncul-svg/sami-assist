import { requireNativeModule, type EventEmitter } from "expo-modules-core";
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

export type SaMiVoipRegistration = {
  token: string;
  environment: "sandbox" | "production";
};

type SaMiVoipEvents = {
  onVoipToken: (payload: SaMiVoipRegistration) => void;
  onVoipTokenInvalidated: (payload: SaMiVoipRegistration) => void;
  onCallActionAvailable: (payload: Record<string, never>) => void;
};

type NativeVoipModule = EventEmitter<SaMiVoipEvents> & {
  register(): void;
  getVoipRegistration(): SaMiVoipRegistration;
  consumePendingCallActions(): SaMiVoipCallAction[];
  markCallConnected(callId: string): void;
  endCall(callId: string, reason: string): void;
};

const native: NativeVoipModule | null = Platform.OS === "ios"
  ? requireNativeModule<NativeVoipModule>("SaMiVoip")
  : null;

export function isNativeVoipAvailable(): boolean {
  return native !== null;
}

export function registerNativeVoip(): SaMiVoipRegistration {
  if (!native) return { token: "", environment: "sandbox" };
  native.register();
  return native.getVoipRegistration();
}

export function getNativeVoipRegistration(): SaMiVoipRegistration {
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

export function addNativeVoipListener<EventName extends keyof SaMiVoipEvents>(
  eventName: EventName,
  listener: SaMiVoipEvents[EventName],
) {
  if (!native) return { remove() {} };
  return native.addListener(eventName, listener);
}
