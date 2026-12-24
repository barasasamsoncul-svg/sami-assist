import { useEffect, useRef } from "react";
import * as Notifications from "expo-notifications";
import { router, useGlobalSearchParams, usePathname } from "expo-router";
import { apiRequest } from "@/api";

function paramValue(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default function RunnerNotificationNavigation() {
  const handledRef = useRef(new Set<string>());
  const pathname = usePathname();
  const routeParams = useGlobalSearchParams<{
    id?: string | string[];
    callId?: string | string[];
  }>();
  useEffect(() => {
    let active = true;
    const handleResponse = (response: Notifications.NotificationResponse) => {
      if (!active) return;
      const notification = response.notification;
      const responseId = notification.request.identifier;
      if (handledRef.current.has(responseId)) return;
      const data = notification.request.content.data;
      const action = response.actionIdentifier;

      if (data?.type === "incoming_voice_call") {
        const jobId = typeof data.jobId === "string" ? data.jobId : "";
        const callId = typeof data.callId === "string" ? data.callId : "";
        if (!UUID_PATTERN.test(jobId) || !UUID_PATTERN.test(callId)) return;
        if (action !== "decline" && action !== "answer" &&
            action !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
        handledRef.current.add(responseId);
        if (action === "decline") {
          void apiRequest(
            `/api/runner/jobs/${encodeURIComponent(jobId)}/voice-call`,
            { method: "POST", body: { action: "reject", callId } },
          ).catch((cause) => {
            console.warn("[SaMi Runner Notifications] Incoming call could not be declined.",
              cause instanceof Error ? cause.message : "Unknown error");
          });
        } else if (action === "answer") {
          router.push({
            pathname: "/(app)/errand/[id]/voice-call",
            params: { id: jobId, callId },
          } as never);
        } else {
          const alreadyShowingIncomingCall =
            pathname.endsWith("/incoming-call") &&
            paramValue(routeParams.id) === jobId &&
            paramValue(routeParams.callId) === callId;
          if (!alreadyShowingIncomingCall) {
            router.push({
              pathname: "/(app)/errand/[id]/incoming-call",
              params: { id: jobId, callId },
            } as never);
          }
        }
        void Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
        return;
      }

      if (action !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
      if (data?.type !== "errand_message") return;
      const jobId = typeof data.jobId === "string" ? data.jobId : "";
      if (!UUID_PATTERN.test(jobId)) return;
      handledRef.current.add(responseId);
      router.push({
        pathname: "/(app)/errand/[id]/messages",
        params: { id: jobId },
      } as never);
      void Notifications.clearLastNotificationResponseAsync().catch(() => undefined);
    };
    const subscription = Notifications.addNotificationResponseReceivedListener(handleResponse);
    void Notifications.getLastNotificationResponseAsync()
      .then((response) => { if (active && response) handleResponse(response); })
      .catch(() => undefined);
    return () => { active = false; subscription.remove(); };
  }, [pathname, routeParams.id, routeParams.callId]);
  return null;
}
