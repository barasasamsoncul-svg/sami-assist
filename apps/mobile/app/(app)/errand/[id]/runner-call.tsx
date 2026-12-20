import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  StatusBar,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";

import { useSaMiTheme } from "@/theme";
import { getCustomerRunnerConversation } from "@/features/errands/customer-runner-messaging";

function paramValue(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

export default function CustomerRunnerCallScreen() {
  const params = useLocalSearchParams<{
    id?: string | string[];
    runnerName?: string | string[];
    runnerAvatarUrl?: string | string[];
  }>();

  const errandId = paramValue(params.id).trim();
  const fallbackName = paramValue(params.runnerName).trim();
  const fallbackAvatar = paramValue(params.runnerAvatarUrl).trim();

  const { colors, mode, spacing } = useSaMiTheme();
  const isDark = mode === "dark";

  const [runnerName, setRunnerName] = useState(
    fallbackName || "Your Runner",
  );
  const [runnerAvatarUrl, setRunnerAvatarUrl] = useState<string | null>(
    fallbackAvatar || null,
  );
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [profileError, setProfileError] = useState("");

  useEffect(() => {
    let active = true;

    async function loadRunner() {
      if (!errandId) {
        setLoading(false);
        setProfileError("The errand could not be identified.");
        return;
      }

      try {
        const result = await getCustomerRunnerConversation(errandId);

        if (!active) return;

        setRunnerName(
          result.conversation.runner.name?.trim() || fallbackName || "Your Runner",
        );
        setRunnerAvatarUrl(
          result.conversation.runner.avatarUrl || fallbackAvatar || null,
        );
        setAvatarFailed(false);
        setProfileError("");
      } catch (cause) {
        if (!active) return;

        setProfileError(
          cause instanceof Error
            ? cause.message
            : "Runner details could not be loaded.",
        );
      } finally {
        if (active) setLoading(false);
      }
    }

    void loadRunner();

    return () => {
      active = false;
    };
  }, [errandId, fallbackName, fallbackAvatar]);

  const runnerInitials = useMemo(
    () =>
      runnerName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() ?? "")
        .join(""),
    [runnerName],
  );

  const openMessages = () => {
    if (!errandId) return;

    router.push({
      pathname: "/(app)/errand/[id]/messages",
      params: { id: errandId },
    } as never);
  };

  const closeScreen = () => {
    router.back();
  };

  return (
    <SafeAreaView
      edges={["top", "bottom"]}
      style={{
        flex: 1,
        backgroundColor: colors.paper,
      }}
    >
<StatusBar
  barStyle={isDark ? "light-content" : "dark-content"}
/>

      <View
        style={{
          flex: 1,
          paddingHorizontal: spacing.lg,
          paddingTop: spacing.sm,
          paddingBottom: spacing.lg,
        }}
      >
        {/* HEADER */}
        <View
          style={{
            minHeight: 52,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Go back"
            onPress={closeScreen}
            style={{
              width: 44,
              height: 44,
              borderRadius: 14,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: colors.surfaceElevated,
              borderWidth: 1,
              borderColor: colors.border,
            }}
          >
            <Ionicons
              name="chevron-back"
              size={23}
              color={colors.text}
            />
          </Pressable>

          <View style={{ alignItems: "center", gap: 3 }}>
            <Text
              style={{
                color: colors.text,
                fontSize: 15,
                fontWeight: "800",
              }}
            >
              SaMi voice call
            </Text>

            <Text
              style={{
                color: colors.textMuted,
                fontSize: 10,
                fontWeight: "700",
                letterSpacing: 1,
              }}
            >
              RUNNER CONTACT
            </Text>
          </View>

          <View style={{ width: 44 }} />
        </View>

        {/* RUNNER PROFILE */}
        <View
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            paddingHorizontal: spacing.md,
          }}
        >
          <View
            style={{
              width: 190,
              height: 190,
              borderRadius: 95,
              borderWidth: 8,
              borderColor: colors.border,
              backgroundColor: colors.blueSoft,
              alignItems: "center",
              justifyContent: "center",
              marginBottom: spacing.xxl,
            }}
          >
            <View
              style={{
                width: 158,
                height: 158,
                borderRadius: 79,
                backgroundColor: colors.surfaceElevated,
                alignItems: "center",
                justifyContent: "center",
                overflow: "hidden",
              }}
            >
              {runnerAvatarUrl && !avatarFailed ? (
                <Image
                  source={{ uri: runnerAvatarUrl }}
                  style={{
                    width: "100%",
                    height: "100%",
                    borderRadius: 79,
                  }}
                  resizeMode="cover"
                  onError={() => setAvatarFailed(true)}
                />
              ) : (
                <Text
                  style={{
                    color: colors.blue,
                    fontSize: 46,
                    fontWeight: "900",
                  }}
                >
                  {runnerInitials || "R"}
                </Text>
              )}
            </View>
          </View>

          <Text
            style={{
              color: colors.text,
              fontSize: 25,
              fontWeight: "900",
              textAlign: "center",
            }}
          >
            {runnerName}
          </Text>

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.warningSoft,
              borderRadius: 30,
              paddingHorizontal: 15,
              paddingVertical: 9,
              marginTop: spacing.lg,
            }}
          >
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: 4,
                backgroundColor: colors.warning,
              }}
            />

            <Text
              style={{
                color: colors.warning,
                fontSize: 12,
                fontWeight: "800",
              }}
            >
              Voice connection pending
            </Text>
          </View>

          <Text
            style={{
              color: colors.textMuted,
              fontSize: 13,
              lineHeight: 21,
              textAlign: "center",
              marginTop: spacing.lg,
              maxWidth: 290,
            }}
          >
            Internet calling for Customer and Runner accounts is not connected
            yet. No audio call has been started.
          </Text>

          {loading ? (
            <ActivityIndicator
              size="small"
              color={colors.blue}
              style={{ marginTop: spacing.lg }}
            />
          ) : null}

          {profileError ? (
            <Text
              style={{
                color: colors.textMuted,
                fontSize: 11,
                textAlign: "center",
                marginTop: spacing.md,
              }}
            >
              {profileError}
            </Text>
          ) : null}
        </View>

        {/* CALL CONTROLS */}
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: colors.border,
            paddingTop: spacing.xl,
            gap: spacing.lg,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: spacing.xxl,
            }}
          >
            <View style={{ alignItems: "center", gap: spacing.sm }}>
              <View
                style={{
                  width: 58,
                  height: 58,
                  borderRadius: 29,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: colors.surfaceElevated,
                  borderWidth: 1,
                  borderColor: colors.border,
                  opacity: 0.55,
                }}
              >
                <Ionicons
                  name="mic-off"
                  size={23}
                  color={colors.textMuted}
                />
              </View>

              <Text
                style={{
                  color: colors.textMuted,
                  fontSize: 11,
                  fontWeight: "700",
                }}
              >
                Mute
              </Text>
            </View>

            <View style={{ alignItems: "center", gap: spacing.sm }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close call screen"
                onPress={closeScreen}
                style={{
                  width: 66,
                  height: 66,
                  borderRadius: 33,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: colors.red,
                }}
              >
                <Ionicons
                  name="call"
                  size={27}
                  color="#FFFFFF"
                  style={{ transform: [{ rotate: "135deg" }] }}
                />
              </Pressable>

              <Text
                style={{
                  color: colors.text,
                  fontSize: 11,
                  fontWeight: "800",
                }}
              >
                Close
              </Text>
            </View>

            <View style={{ alignItems: "center", gap: spacing.sm }}>
              <View
                style={{
                  width: 58,
                  height: 58,
                  borderRadius: 29,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: colors.surfaceElevated,
                  borderWidth: 1,
                  borderColor: colors.border,
                  opacity: 0.55,
                }}
              >
                <Ionicons
                  name="volume-high"
                  size={23}
                  color={colors.textMuted}
                />
              </View>

              <Text
                style={{
                  color: colors.textMuted,
                  fontSize: 11,
                  fontWeight: "700",
                }}
              >
                Speaker
              </Text>
            </View>
          </View>

          <Pressable
            accessibilityRole="button"
            onPress={openMessages}
            disabled={!errandId}
            style={{
              minHeight: 50,
              borderRadius: 14,
              backgroundColor: colors.blueSoft,
              borderWidth: 1,
              borderColor: colors.border,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: spacing.sm,
              opacity: errandId ? 1 : 0.5,
            }}
          >
            <Ionicons
              name="chatbubble-ellipses-outline"
              size={19}
              color={colors.blue}
            />

            <Text
              style={{
                color: colors.blue,
                fontSize: 13,
                fontWeight: "800",
              }}
            >
              Open Runner messages
            </Text>
          </Pressable>
        </View>
      </View>
    </SafeAreaView>
  );
}
