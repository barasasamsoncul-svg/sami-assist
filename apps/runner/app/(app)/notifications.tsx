
import { useCallback, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StatusBar,
  Text,
  View,
} from "react-native";
import { router, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";

import { apiRequest } from "@/api";
import { useRunnerTheme } from "@/theme";

type RunnerNotification = {
  id: string;
  kind: string;
  title: string;
  body: string;
  errandId: string | null;
  jobId: string | null;
  readAt: string | null;
  createdAt: string;
};

type NotificationsResponse = {
  notifications: RunnerNotification[];
  unread: number;
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function formatNotificationTime(value: string) {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "";
  }

  const now = new Date();

  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (isToday) {
    return date.toLocaleTimeString("en-KE", {
      hour: "numeric",
      minute: "2-digit",
    });
  }

  return date.toLocaleDateString("en-KE", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default function RunnerNotificationsScreen() {
  const { colors, mode } = useRunnerTheme();

  const [items, setItems] = useState<RunnerNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [workingId, setWorkingId] = useState("");
  const [error, setError] = useState("");

  const hasLoadedRef = useRef(false);
  const requestInFlightRef = useRef(false);

  const loadNotifications = useCallback(
    async (pullToRefresh = false) => {
      if (requestInFlightRef.current) return;

      requestInFlightRef.current = true;

      if (pullToRefresh) {
        setRefreshing(true);
      } else if (!hasLoadedRef.current) {
        setLoading(true);
      }

      setError("");

      try {
        const result =
          await apiRequest<NotificationsResponse>(
            "/api/runner/notifications",
          );

        setItems(
          Array.isArray(result.notifications)
            ? result.notifications
            : [],
        );

        setUnread(Number(result.unread ?? 0));
        hasLoadedRef.current = true;
      } catch {
        setError(
          "Notifications couldn't be loaded. Pull down to try again.",
        );
      } finally {
        requestInFlightRef.current = false;
        setLoading(false);
        setRefreshing(false);
      }
    },
    [],
  );

  useFocusEffect(
    useCallback(() => {
      void loadNotifications();
    }, [loadNotifications]),
  );

  const openNotification = useCallback(
    async (item: RunnerNotification) => {
      if (workingId) return;

      setError("");
      setWorkingId(item.id);

      try {
        if (!item.jobId || !UUID_PATTERN.test(item.jobId)) {
          setError("This update is no longer available.");
          return;
        }

        if (item.kind === "message" || item.kind === "voice_call_missed") {
          // Verify active message access before changing the read state.
          await apiRequest<{
            messages: unknown[];
            unreadCount: number;
          }>(
            `/api/runner/jobs/${encodeURIComponent(
              item.jobId,
            )}/messages?view=messages`,
          );
        } else {
          // Non-message updates open the actual errand rather than being
          // rejected as an unsupported notification type.
          const jobs = await apiRequest<{ active: Array<{ id: string }> }>(
            "/api/runner/jobs",
          );
          if (!Array.isArray(jobs.active) || !jobs.active.some((job) => job.id === item.jobId)) {
            setError("This errand update is no longer available.");
            return;
          }
        }

        if (!item.readAt) {
          try {
            await apiRequest(
              "/api/runner/notifications",
              {
                method: "POST",
                body: {
                  action: "mark_read",
                  id: item.id,
                },
              },
            );

            setItems((current) =>
              current.map((notice) =>
                notice.id === item.id
                  ? {
                      ...notice,
                      readAt: new Date().toISOString(),
                    }
                  : notice,
              ),
            );

            setUnread((current) => Math.max(0, current - 1));
          } catch {
            // Opening the destination should still work when the read receipt
            // cannot be saved temporarily.
          }
        }

        router.push({
          pathname: item.kind === "message" || item.kind === "voice_call_missed"
            ? "/(app)/errand/[id]/messages"
            : "/(app)/errand/[id]",
          params: { id: item.jobId },
        } as never);
      } catch {
        setError(
          item.kind === "message" || item.kind === "voice_call_missed"
            ? "We couldn't open this conversation right now."
            : "This errand update is no longer available.",
        );
      } finally {
        setWorkingId("");
      }
    },
    [workingId],
  );

  const markAllAsRead = useCallback(async () => {
    if (workingId || unread === 0) return;

    setWorkingId("all");
    setError("");

    try {
      await apiRequest(
        "/api/runner/notifications",
        {
          method: "POST",
          body: { action: "mark_read" },
        },
      );

      const now = new Date().toISOString();

      setItems((current) =>
        current.map((item) => ({
          ...item,
          readAt: item.readAt || now,
        })),
      );

      setUnread(0);
    } catch {
      setError(
        "Notifications couldn't be updated. Please try again.",
      );
    } finally {
      setWorkingId("");
    }
  }, [workingId, unread]);

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      style={{
        flex: 1,
        backgroundColor: colors.paper,
      }}
    >
      <StatusBar
        barStyle={
          mode === "dark" ? "light-content" : "dark-content"
        }
      />

      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          paddingHorizontal: 20,
          paddingVertical: 16,
          backgroundColor: colors.surface,
          borderBottomWidth: 1,
          borderBottomColor: colors.divider,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Go back"
          onPress={() => router.back()}
          style={{
            width: 46,
            height: 46,
            borderRadius: 15,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.surfaceSunken,
            borderWidth: 1,
            borderColor: colors.border,
          }}
        >
          <Ionicons
            name="arrow-back"
            size={21}
            color={colors.icon}
          />
        </Pressable>

        <View style={{ flex: 1, gap: 3 }}>
          <Text
            style={{
              color: colors.textMuted,
              fontSize: 12,
              fontWeight: "700",
            }}
          >
            RUNNER ACCOUNT
          </Text>

          <Text
            style={{
              color: colors.text,
              fontSize: 21,
              fontWeight: "800",
            }}
          >
            Notifications
          </Text>
        </View>

        {unread > 0 ? (
          <View
            style={{
              paddingHorizontal: 12,
              paddingVertical: 7,
              borderRadius: 20,
              backgroundColor: colors.blueSoft,
            }}
          >
            <Text
              style={{
                color: colors.blue,
                fontSize: 12,
                fontWeight: "800",
              }}
            >
              {unread} new
            </Text>
          </View>
        ) : null}
      </View>

      <ScrollView
        contentContainerStyle={{
          padding: 18,
          paddingBottom: 36,
          gap: 14,
          flexGrow: 1,
        }}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void loadNotifications(true)}
            tintColor={colors.blue}
          />
        }
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <View style={{ flex: 1, gap: 4 }}>
            <Text
              style={{
                color: colors.text,
                fontSize: 17,
                fontWeight: "800",
              }}
            >
              Your activity
            </Text>

            <Text
              style={{
                color: colors.textMuted,
                fontSize: 13,
              }}
            >
              Customer messages and important updates.
            </Text>
          </View>

          {unread > 0 ? (
            <Pressable
              accessibilityRole="button"
              disabled={Boolean(workingId)}
              onPress={() => void markAllAsRead()}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 10,
                borderRadius: 12,
                backgroundColor: colors.surface,
                borderWidth: 1,
                borderColor: colors.border,
                opacity: workingId ? 0.55 : 1,
              }}
            >
              <Text
                style={{
                  color: colors.blue,
                  fontSize: 12,
                  fontWeight: "800",
                }}
              >
                {workingId === "all"
                  ? "Updating…"
                  : "Mark all read"}
              </Text>
            </Pressable>
          ) : null}
        </View>

        {error ? (
          <View
            accessibilityRole="alert"
            style={{
              padding: 14,
              borderRadius: 14,
              backgroundColor: colors.dangerSoft,
              borderWidth: 1,
              borderColor: colors.danger,
              gap: 10,
            }}
          >
            <Text
              style={{
                color: colors.danger,
                fontSize: 13,
                lineHeight: 19,
                fontWeight: "600",
              }}
            >
              {error}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Retry loading notifications"
              onPress={() => void loadNotifications(true)}
              style={{ alignSelf: "flex-start", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: colors.surface }}
            >
              <Text style={{ color: colors.blue, fontSize: 12, fontWeight: "800" }}>
                Try again
              </Text>
            </Pressable>
          </View>
        ) : null}

        {loading && items.length === 0 ? (
          <View
            style={{
              paddingVertical: 48,
              alignItems: "center",
              gap: 12,
            }}
          >
            <ActivityIndicator color={colors.blue} />

            <Text
              style={{
                color: colors.textMuted,
                fontSize: 13,
              }}
            >
              Loading notifications…
            </Text>
          </View>
        ) : null}

        {!loading && items.length === 0 && !error ? (
          <View
            style={{
              alignItems: "center",
              justifyContent: "center",
              paddingHorizontal: 24,
              paddingVertical: 48,
              gap: 12,
              backgroundColor: colors.surface,
              borderRadius: 22,
              borderWidth: 1,
              borderColor: colors.border,
            }}
          >
            <View
              style={{
                width: 68,
                height: 68,
                borderRadius: 22,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: colors.blueSoft,
              }}
            >
              <Ionicons
                name="notifications-outline"
                size={31}
                color={colors.blue}
              />
            </View>

            <Text
              style={{
                color: colors.text,
                fontSize: 18,
                fontWeight: "800",
              }}
            >
              You're all caught up
            </Text>

            <Text
              style={{
                color: colors.textMuted,
                fontSize: 14,
                lineHeight: 21,
                textAlign: "center",
              }}
            >
              New customer messages and updates will appear here.
            </Text>
          </View>
        ) : null}

        {items.map((item) => {
          const isUnread = !item.readAt;
          const isWorking = workingId === item.id;

          return (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityLabel={`Open notification: ${item.title}`}
              disabled={Boolean(workingId)}
              onPress={() => void openNotification(item)}
              style={({ pressed }) => ({
                padding: 16,
                borderRadius: 19,
                backgroundColor: colors.surface,
                borderWidth: 1,
                borderColor: isUnread
                  ? colors.blue
                  : colors.border,
                opacity: pressed || workingId ? 0.78 : 1,
                gap: 12,
              })}
            >
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "flex-start",
                  gap: 12,
                }}
              >
                <View
                  style={{
                    width: 46,
                    height: 46,
                    borderRadius: 15,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: isUnread
                      ? colors.blueSoft
                      : colors.surfaceSunken,
                  }}
                >
                  <Ionicons
                    name="chatbubble-ellipses-outline"
                    size={22}
                    color={colors.blue}
                  />
                </View>

                <View
                  style={{
                    flex: 1,
                    gap: 5,
                  }}
                >
                  <Text
                    style={{
                      color: colors.text,
                      fontSize: 15,
                      lineHeight: 20,
                      fontWeight: isUnread ? "800" : "700",
                    }}
                  >
                    {item.title}
                  </Text>

                  <Text
                    style={{
                      color: colors.textMuted,
                      fontSize: 14,
                      lineHeight: 20,
                    }}
                    numberOfLines={3}
                  >
                    {item.body}
                  </Text>

                  <Text
                    style={{
                      color: colors.textSubtle,
                      fontSize: 11,
                      fontWeight: "600",
                    }}
                  >
                    {formatNotificationTime(item.createdAt)}
                    {"  ·  "}
                    MESSAGE
                  </Text>
                </View>

                {isUnread ? (
                  <View
                    style={{
                      width: 9,
                      height: 9,
                      borderRadius: 5,
                      marginTop: 5,
                      backgroundColor: colors.blue,
                    }}
                  />
                ) : null}
              </View>

              {isWorking ? (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <ActivityIndicator
                    size="small"
                    color={colors.blue}
                  />

                  <Text
                    style={{
                      color: colors.textMuted,
                      fontSize: 12,
                    }}
                  >
                    Opening conversation…
                  </Text>
                </View>
              ) : null}
            </Pressable>
          );
        })}
      </ScrollView>
    </SafeAreaView>
  );
}
