export async function enqueueVoiceCallState(_callId, _status, persist) {
  if (typeof persist === "function") await persist();
}
