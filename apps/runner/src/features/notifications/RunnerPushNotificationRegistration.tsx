import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";

import {
  apiRequest,
  clearSavedRunnerPushToken,
  getSavedRunnerPushToken,
  saveRunnerPushToken,
} from "@/api";

let registrationInFlight: Promise<void> | null = null;
let lastRegisteredToken = "";

const projectId =
  Constants.easConfig?.projectId ??
  Constants.expoConfig?.extra?.eas?.projectId;

const REGISTRATION_RETRY_DELAYS_MS = [750, 2000];

async function persistPushToken(
  token: string,
  platform: "android" | "ios",
): Promise<void> {
  let lastError: unknown;

  for (
    let attempt = 0;
    attempt <= REGISTRATION_RETRY_DELAYS_MS.length;
    attempt += 1
  ) {
    if (attempt > 0) {
      await new Promise((resolve) =>
        setTimeout(resolve, REGISTRATION_RETRY_DELAYS_MS[attempt - 1]),
      );
    }

    try {
      const result = await apiRequest<{
        success?: boolean;
        registered?: boolean;
      }>("/api/notifications/devices", {
        method: "POST",
        body: {
          action: "register",
          token,
          platform,
        },
      });

      if (result?.success !== true || result?.registered !== true) {
        throw new Error("SaMi did not confirm this device's notification registration.");
      }

      lastRegisteredToken = token;
      await saveRunnerPushToken(token).catch((cause) => {
        // Keep the in-memory token usable for this session; the server
        // registration is already active and logout will retry discovery.
        console.warn(
          "[SaMi Runner Notifications] Push token could not be persisted locally.",
          cause instanceof Error ? cause.message : "Unknown error",
        );
      });
      console.info("[SaMi Runner Notifications] Device token registered.", {
        platform,
      });
      return;
    } catch (cause) {
      lastError = cause;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("The device notification token could not be registered.");
}

Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const data = notification.request.content.data;
    const isCallControlPush =
      data?.type === "incoming_voice_call" ||
      data?.type === "incoming_voice_call_answered" ||
      data?.type === "incoming_voice_call_cancelled";
    const isLocalCallAlert =
      data?.localCallAlert === true || data?.localCallAlert === "true";

    // Data-only call pushes are converted into one stable, call-specific
    // local notification by RunnerCallNotificationTask.
    if (isCallControlPush && !isLocalCallAlert) {
      return {
        shouldShowBanner: false,
        shouldShowList: false,
        shouldPlaySound: false,
        shouldSetBadge: false,
      };
    }

    return {
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: isLocalCallAlert
        ? AppState.currentState !== "active"
        : true,
      shouldSetBadge: true,
    };
  },
});

async function registerRunnerPushToken(
  requestPermission: boolean,
): Promise<void> {
  const platform = Platform.OS;
  if (platform !== "android" && platform !== "ios") {
    return;
  }

  if (registrationInFlight) {
    return registrationInFlight;
  }

  registrationInFlight = (async () => {
    if (platform === "android") {
      await Notifications.setNotificationChannelAsync(
        "messages-v2",
        {
          name: "Messages",
          importance: Notifications.AndroidImportance.HIGH,
          vibrationPattern: [0, 250, 250, 250],
          lightColor: "#000535",
          sound: "default",
        },
      );
      await Notifications.setNotificationChannelAsync(
        "incoming-calls-v3",
        {
          name: "Incoming calls",
          description: "Persistent alerts for incoming SaMi voice calls.",
          importance: Notifications.AndroidImportance.MAX,
          vibrationPattern: [0, 400, 200, 400],
          lightColor: "#000535",
          sound: "default",
          lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
        },
      );
      await Notifications.setNotificationChannelAsync(
        "incoming-calls-foreground-v3",
        {
          name: "Incoming calls while SaMi is open",
          importance: Notifications.AndroidImportance.MAX,
          vibrationPattern: [0, 400, 200, 400],
          lightColor: "#000535",
          sound: null,
        },
      );
      await Notifications.setNotificationChannelAsync(
        "missed-calls-v3",
        {
          name: "Missed calls",
          description: "Alerts when a SaMi voice call is not answered.",
          importance: Notifications.AndroidImportance.HIGH,
          vibrationPattern: [0, 180, 100, 180],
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
            opensAppToForeground: true,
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
        "[SaMi Runner Notifications] Call actions could not be registered.",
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
      console.warn("[SaMi Runner Notifications] Device notifications are not permitted.", {
        status: permission.status,
        canAskAgain: permission.canAskAgain,
      });
      return;
    }

    if (!projectId) {
      throw new Error("Runner EAS project ID is missing.");
    }

    const token = (
      await Notifications.getExpoPushTokenAsync({
        projectId,
      })
    ).data;

    // Re-register on app resume even when the Expo token is unchanged.
    // This also reassigns a shared device token after an account switch.
    await persistPushToken(token, platform);
  })().finally(() => {
    registrationInFlight = null;
  });

  return registrationInFlight;
}

export async function unregisterRunnerPushToken(): Promise<void> {
  // Let an active registration finish first so sign-out cannot race token
  // creation and leave a newly registered token behind.
  if (registrationInFlight) {
    await registrationInFlight.catch(() => undefined);
  }

  let token =
    lastRegisteredToken ||
    (await getSavedRunnerPushToken().catch(() => null)) ||
    "";

  // Recover the token from Expo when the module was reloaded and no local
  // copy is available. The authenticated API still scopes deactivation
  // to the current Runner account.
  if (!token && projectId) {
    token = (
      await Notifications.getExpoPushTokenAsync({ projectId })
    ).data;
  }

  if (!token) return;

  const result = await apiRequest<{
    success?: boolean;
    unregistered?: boolean;
  }>("/api/notifications/devices", {
    method: "POST",
    body: {
      action: "unregister",
      token,
    },
  });

  if (result?.success !== true) {
    throw new Error("SaMi did not confirm this device's notification unregistration.");
  }

  if (lastRegisteredToken === token) {
    lastRegisteredToken = "";
  }

  await clearSavedRunnerPushToken();
}

export default function RunnerPushNotificationRegistration() {
  useEffect(() => {
    void registerRunnerPushToken(true).catch((cause) => {
      console.warn(
        "[SaMi Runner Notifications] Registration failed.",
        cause instanceof Error ? cause.message : "Unknown error",
      );
    });

    const tokenSubscription = Notifications.addPushTokenListener(() => {
      void registerRunnerPushToken(false).catch((cause) => {
        console.warn(
          "[SaMi Runner Notifications] Token-change registration failed.",
          cause instanceof Error ? cause.message : "Unknown error",
        );
      });
    });

    const subscription = AppState.addEventListener(
      "change",
      (state) => {
        if (state === "active") {
          void registerRunnerPushToken(false).catch(
            (cause) => {
              console.warn(
                "[SaMi Runner Notifications] Token refresh failed.",
                cause instanceof Error
                  ? cause.message
                  : "Unknown error",
              );
            },
          );
        }
      },
    );

    return () => {
      tokenSubscription.remove();
      subscription.remove();
    };
  }, []);

  return null;
}