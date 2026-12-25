import * as TaskManager from "expo-task-manager";
import * as Notifications from "expo-notifications";
import { AppState, Platform } from "react-native";
import {
  endNativeCall,
  markNativeCallConnected,
} from "@/features/notifications/sami-voip-native";
import { enqueuePendingCallDecline } from "@/features/notifications/pending-call-declines";
import {
  dismissNativeIncomingCall,
  showNativeIncomingCall,
} from "@/features/notifications/sami-voip-native";

const TASK_NAME = "SAMI_CUSTOMER_CALL_NOTIFICATION_TASK";
const INCOMING_CALL_CHANNEL = "incoming-calls-v3";
const INCOMING_CALL_FOREGROUND_CHANNEL = "incoming-calls-foreground-v3";
const MISSED_CALL_CHANNEL = "missed-calls-v3";

type DataRecord = Record<string, unknown>;

function isRecord(value: unknown): value is DataRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function notificationTaskData(value: unknown): {
  data: DataRecord | null;
  actionIdentifier: string | null;
  notificationId: string | null;
} {
  if (!isRecord(value)) {
    return { data: null, actionIdentifier: null, notificationId: null };
  }

  const actionIdentifier =
    typeof value.actionIdentifier === "string" ? value.actionIdentifier : null;

  const notification = isRecord(value.notification) ? value.notification : null;
  const request = notification && isRecord(notification.request)
    ? notification.request
    : null;
  const notificationId =
    request && typeof request.identifier === "string"
      ? request.identifier
      : null;
  const content = request && isRecord(request.content) ? request.content : null;
  const responseData = content && isRecord(content.data) ? content.data : null;

  if (responseData) {
    return { data: responseData, actionIdentifier, notificationId };
  }

  const nested = isRecord(value.data) ? value.data : null;
  if (nested && typeof nested.dataString === "string") {
    try {
      const parsed: unknown = JSON.parse(nested.dataString);
      return {
        data: isRecord(parsed) ? parsed : null,
        actionIdentifier,
        notificationId,
      };
    } catch {
      return { data: null, actionIdentifier, notificationId };
    }
  }

  return {
    data: nested,
    actionIdentifier,
    notificationId,
  };
}

async function dismissIncomingCall(callId: string): Promise<void> {
  if (Platform.OS === "android") dismissNativeIncomingCall(callId);
  const identifier = `sami-customer-incoming-${callId}`;

  await Notifications.cancelScheduledNotificationAsync(identifier).catch(
    () => undefined,
  );

  const presented = await Notifications.getPresentedNotificationsAsync().catch(
    () => [],
  );

  await Promise.all(
    presented
      .filter((notice) => {
        const data = notice.request.content.data;
        return (
          data?.type === "incoming_voice_call" &&
          data?.callId === callId
        );
      })
      .map((notice) =>
        Notifications.dismissNotificationAsync(
          notice.request.identifier,
        ).catch(() => undefined),
      ),
  );
}

async function showIncomingCall(data: DataRecord): Promise<void> {
  const callId = typeof data.callId === "string" ? data.callId : "";
  if (!callId) return;

  if (Platform.OS === "android") {
    const payload: Record<string, string> = {};
    Object.entries(data).forEach(([key, value]) => {
      if (typeof value === "string") payload[key] = value;
    });
    showNativeIncomingCall(payload);
    return;
  }

  const callerName =
    typeof data.callerName === "string" && data.callerName.trim()
      ? data.callerName.trim().slice(0, 100)
      : "SaMi contact";

  const identifier = `sami-customer-incoming-${callId}`;
  const isForeground = AppState.currentState === "active";
  const channelId =
    Platform.OS === "android" && isForeground
      ? INCOMING_CALL_FOREGROUND_CHANNEL
      : INCOMING_CALL_CHANNEL;

  await dismissIncomingCall(callId);

  const content = {
    title: callerName,
    body: "Incoming voice call",
    data: {
      ...data,
      type: "incoming_voice_call",
      localCallAlert: true,
    },
    categoryIdentifier: "incoming_voice_call",
    sound: Platform.OS === "ios" || !isForeground ? "default" : false,
    ...(Platform.OS === "android"
      ? {
          color: "#000535",
          priority: Notifications.AndroidNotificationPriority.MAX,
          sticky: true,
          autoDismiss: false,
          tag: identifier,
        }
      : {
          interruptionLevel: "timeSensitive" as const,
          threadIdentifier: "sami-incoming-calls",
        }),
  } as Notifications.NotificationContentInput;

  await Notifications.scheduleNotificationAsync({
    identifier,
    content,
    trigger: Platform.OS === "android" ? { channelId } : null,
  });
}

async function showMissedCall(data: DataRecord): Promise<void> {
  const callId = typeof data.callId === "string" ? data.callId : "";
  if (!callId) return;

  const identifier = `sami-customer-missed-${callId}`;
  await Notifications.cancelScheduledNotificationAsync(identifier).catch(
    () => undefined,
  );

  await Notifications.scheduleNotificationAsync({
    identifier,
    content: {
      title: "Missed call",
      body: "Your voice call was not answered.",
      data: {
        ...data,
        type: "voice_call_missed",
        localCallAlert: true,
      },
      sound: "default",
      ...(Platform.OS === "android"
        ? {
            color: "#000535",
            priority: Notifications.AndroidNotificationPriority.HIGH,
            tag: identifier,
          }
        : {
            interruptionLevel: "active" as const,
            threadIdentifier: "sami-call-events",
          }),
    } as Notifications.NotificationContentInput,
    trigger:
      Platform.OS === "android"
        ? { channelId: MISSED_CALL_CHANNEL }
        : null,
  });
}

TaskManager.defineTask<Notifications.NotificationTaskPayload>(
  TASK_NAME,
  async ({ data: taskPayload, error: taskError }) => {
    if (taskError) return;

    const task = notificationTaskData(taskPayload);
    if (!task.data) return;

    if (task.actionIdentifier) {
      if (
        task.actionIdentifier === "decline" &&
        task.data.type === "incoming_voice_call" &&
        typeof task.data.callId === "string" &&
        /^[0-9a-f-]{36}$/i.test(task.data.callId)
      ) {
        const resourceId =
          typeof task.data.errandId === "string"
            ? task.data.errandId
            : "";
        if (/^[0-9a-f-]{36}$/i.test(resourceId)) {
          // Persist before dismissing. The foreground bridge retries until
          // the authenticated API confirms the rejection.
          await enqueuePendingCallDecline({
            callId: task.data.callId as string,
            resourceId,
          });
        }
      }

      if (task.notificationId) {
        await Notifications.dismissNotificationAsync(
          task.notificationId,
        ).catch(() => undefined);
      }
      return;
    }

    const type = task.data.type;
    const callId =
      typeof task.data.callId === "string" ? task.data.callId : "";

    if (type === "incoming_voice_call" && callId) {
      await showIncomingCall(task.data);
      return;
    }

    if (type === "incoming_voice_call_answered" && callId) {
      if (Platform.OS === "ios") {
        markNativeCallConnected(callId);
      }
      await dismissIncomingCall(callId);
      return;
    }

    if (type === "incoming_voice_call_cancelled" && callId) {
      if (Platform.OS === "ios") {
        endNativeCall(callId, "remoteEnded");
      }
      await dismissIncomingCall(callId);
      return;
    }

    if (type === "voice_call_missed" && callId) {
      // The server sends a visible alert; do not schedule a duplicate local alert.
      return;
    }
  },
);

void Notifications.registerTaskAsync(TASK_NAME).catch((cause) => {
  console.warn(
    "[SaMi Customer Notifications] Call notification background task registration failed.",
    cause instanceof Error ? cause.message : "Unknown error",
  );
});
