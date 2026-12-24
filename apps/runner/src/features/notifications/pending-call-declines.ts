import * as SecureStore from "expo-secure-store";

export type PendingCallDecline = {
  callId: string;
  resourceId: string;
};

const STORAGE_KEY = "sami_pending_call_declines_v1";
let writeQueue: Promise<void> = Promise.resolve();

function validAction(value: unknown): value is PendingCallDecline {
  if (!value || typeof value !== "object") return false;
  const action = value as Record<string, unknown>;
  return (
    typeof action.callId === "string" &&
    /^[0-9a-f-]{36}$/i.test(action.callId) &&
    typeof action.resourceId === "string" &&
    /^[0-9a-f-]{36}$/i.test(action.resourceId)
  );
}

async function readStored(): Promise<PendingCallDecline[]> {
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

export function enqueuePendingCallDecline(
  action: PendingCallDecline,
): Promise<void> {
  if (!validAction(action)) {
    return Promise.reject(new Error("The call-decline action is invalid."));
  }

  return serializeWrite(async () => {
    const pending = await readStored();
    if (pending.some((item) => item.callId === action.callId)) return;
    pending.push(action);
    await SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(pending));
  });
}

export function getPendingCallDeclines(): Promise<PendingCallDecline[]> {
  return readStored();
}

export function acknowledgePendingCallDecline(callId: string): Promise<void> {
  if (!callId) return Promise.resolve();
  return serializeWrite(async () => {
    const pending = await readStored();
    await SecureStore.setItemAsync(
      STORAGE_KEY,
      JSON.stringify(pending.filter((item) => item.callId !== callId)),
    );
  });
}
