import { useEffect, useRef } from "react";
import * as Notifications from "expo-notifications";
import { router } from "expo-router";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default function CustomerNotificationNavigation() {
  const handledRef = useRef(new Set<string>());

  useEffect(() => {
    let active = true;

    const handleResponse = (
      response: Notifications.NotificationResponse,
    ) => {
      if (
        !active ||
        response.actionIdentifier !==
          Notifications.DEFAULT_ACTION_IDENTIFIER
      ) {
        return;
      }

      const notification =
        response.notification;

      const responseId =
        notification.request.identifier;

      if (handledRef.current.has(responseId)) {
        return;
      }

      const data =
        notification.request.content.data;

        if (data?.type === "incoming_voice_call") {
  const errandId =
    typeof data.errandId === "string"
      ? data.errandId
      : "";

  const callId =
    typeof data.callId === "string"
      ? data.callId
      : "";

  if (
    !UUID_PATTERN.test(errandId) ||
    !UUID_PATTERN.test(callId)
  ) {
    return;
  }

  handledRef.current.add(responseId);

  router.push({
    pathname: "/(app)/errand/[id]/runner-call",
    params: {
      id: errandId,
      callId,
    },
  } as never);

  void Notifications
    .clearLastNotificationResponseAsync()
    .catch(() => undefined);

  return;
}

      if (data?.type !== "errand_message") {
        return;
      }

      const errandId =
        typeof data.errandId === "string"
          ? data.errandId
          : "";

      if (!UUID_PATTERN.test(errandId)) {
        return;
      }

      handledRef.current.add(responseId);

      router.push({
        pathname: "/(app)/errand/[id]/messages",
        params: { id: errandId },
      } as never);

      void Notifications
        .clearLastNotificationResponseAsync()
        .catch(() => undefined);
    };

    const subscription =
      Notifications.addNotificationResponseReceivedListener(
        handleResponse,
      );

    void Notifications
      .getLastNotificationResponseAsync()
      .then((response) => {
        if (active && response) {
          handleResponse(response);
        }
      })
      .catch(() => undefined);

    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  return null;
}