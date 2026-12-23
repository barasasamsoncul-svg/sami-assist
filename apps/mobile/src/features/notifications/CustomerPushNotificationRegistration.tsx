import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";

import { apiRequest } from "@/api";

let registrationInFlight: Promise<void> | null = null;
let lastRegisteredToken = "";

const projectId =
  Constants.easConfig?.projectId ??
  Constants.expoConfig?.extra?.eas?.projectId;

Notifications.setNotificationHandler({
  handleNotification: async (notification) => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound:
      notification.request.content.data?.type !== "incoming_voice_call",
    shouldSetBadge: true,
  }),
});

async function registerCustomerPushToken(
  requestPermission: boolean,
): Promise<void> {
  if (
    Platform.OS !== "android" &&
    Platform.OS !== "ios"
  ) {
    return;
  }

  if (registrationInFlight) {
    return registrationInFlight;
  }

  registrationInFlight = (async () => {
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync(
        "sami-messages-v2",
        {
          name: "Messages",
          importance: Notifications.AndroidImportance.HIGH,
          vibrationPattern: [0, 250, 250, 250],
          lightColor: "#000535",
          sound: "default",
        },
      );
      await Notifications.setNotificationChannelAsync(
        "calls",
        {
          name: "Calls",
          importance: Notifications.AndroidImportance.MAX,
          vibrationPattern: [0, 400, 200, 400],
          lightColor: "#000535",
          sound: "default",
        },
      );
    }

    await Notifications.setNotificationCategoryAsync(
      "incoming_voice_call",
      [
        {
          identifier: "decline",
          buttonTitle: "Decline",
          options: {
            isAuthenticationRequired: false,
            isDestructive: true,
            opensAppToForeground: false,
          },
        },
        {
          identifier: "answer",
          buttonTitle: "Answer",
          options: {
            isAuthenticationRequired: false,
            isDestructive: false,
            opensAppToForeground: true,
          },
        },
      ],
    ).catch((cause) => {
      console.warn(
        "[SaMi Customer Notifications] Call actions could not be registered.",
        cause instanceof Error ? cause.message : "Unknown error",
      );
    });

    let permission =
      await Notifications.getPermissionsAsync();

    if (!permission.granted && requestPermission) {
      permission =
        await Notifications.requestPermissionsAsync();
    }

    if (!permission.granted) {
      console.warn("[SaMi Customer Notifications] Device notifications are not permitted.");
      return;
    }

    if (!projectId) {
      throw new Error("Customer EAS project ID is missing.");
    }

    const token = (
      await Notifications.getExpoPushTokenAsync({
        projectId,
      })
    ).data;

    const registration = await apiRequest<{
      success?: boolean;
      registered?: boolean;
    }>("/api/notifications/devices", {
      method: "POST",
      body: {
        action: "register",
        token,
        platform: Platform.OS,
      },
    });

    if (!registration.success || !registration.registered) {
      throw new Error("Customer notification registration was not confirmed.");
    }

    lastRegisteredToken = token;
    console.info("[SaMi Customer Notifications] Device registered for push delivery.");
  })().finally(() => {
    registrationInFlight = null;
  });

  return registrationInFlight;
}

export async function unregisterCustomerPushToken() {
  const token = lastRegisteredToken;
  lastRegisteredToken = "";

  if (!token) return;

  await apiRequest("/api/notifications/devices", {
    method: "POST",
    body: {
      action: "unregister",
      token,
    },
  });
}

export default function CustomerPushNotificationRegistration() {
  useEffect(() => {
    void registerCustomerPushToken(true).catch((cause) => {
      console.warn(
        "[SaMi Customer Notifications] Registration failed.",
        cause instanceof Error ? cause.message : "Unknown error",
      );
    });

    const subscription = AppState.addEventListener(
      "change",
      (state) => {
        if (state === "active") {
          void registerCustomerPushToken(false).catch(
            (cause) => {
              console.warn(
                "[SaMi Customer Notifications] Token refresh failed.",
                cause instanceof Error
                  ? cause.message
                  : "Unknown error",
              );
            },
          );
        }
      },
    );

    const tokenSubscription = Notifications.addPushTokenListener(() => {
      void registerCustomerPushToken(false).catch((cause) => {
        console.warn(
          "[SaMi Customer Notifications] Refreshed token registration failed.",
          cause instanceof Error ? cause.message : "Unknown error",
        );
      });
    });

    return () => {
      subscription.remove();
      tokenSubscription.remove();
    };
  }, []);

  return null;
}