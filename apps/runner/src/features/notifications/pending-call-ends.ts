import * as SecureStore from "expo-secure-store";

export type PendingCallEnd = {
  callId: string;
  resourceId: string;
};

const STORAGE_KEY = "sami_runner_pending_call_ends_v1";
let writeQueue: Promise<void> = Promise.resolve();

function validAction(value: unknown): value is PendingCallEnd {
  if (!value || typeof value !== "object") return false;
  const action = value as Record<string, unknown>;
  return (
    typeof action.callId === "string" &&
    /^[0-9a-f-]{36}$/i.test(action.callId) &&
    typeof action.resourceId === "string" &&
    /^[0-9a-f-]{36}$/i.test(action.resourceId)
  );
}

async function readStored(): Promise<PendingCallEnd[]> {
  const raw = await SecureStore.getItemAsync(STORAGE_KEY).catch(() => null);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(validAction) : [];
  } catch {
    return [];
  }
}

function serializeWrite<T>(operation: () => Promise<T>): Promise<T> {
  const result = writeQueue.then(operation, operation);
  writeQueue = result.then(() => undefined, () => undefined);
  return result;
}

export function enqueuePendingCallEnd(action: PendingCallEnd): Promise<void> {
  if (!validAction(action)) {
    return Promise.reject(new Error("The call-end action is invalid."));
  }
  return serializeWrite(async () => {
    const pending = await readStored();
    if (pending.some((item) => item.callId === action.callId)) return;
    pending.push(action);
    await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(pending));
  });
}

export function getPendingCallEnds(): Promise<PendingCallEnd[]> {
  return readStored();
}

export function acknowledgePendingCallEnd(callId: string): Promise<void> {
  if (!callId) return Promise.resolve();
  return serializeWrite(async () => {
    const pending = await readStored();
    await SecureStore.setItemAsync(
      STORAGE_KEY,
      JSON.stringify(pending.filter((item) => item.callId !== callId)),
    );
  });
}
