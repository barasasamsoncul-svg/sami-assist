import { useMemo } from "react";
import {
  Image,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useLocalSearchParams, router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";

import { useRunnerTheme } from "@/theme";

export default function RunnerErrandCallScreen() {
  const params = useLocalSearchParams<{
    id?: string | string[];
    customerName?: string | string[];
    customerRating?: string | string[];
    customerAvatarUrl?: string | string[];
  }>();

  const { colors, mode, showOverlay } = useRunnerTheme();

  const value = (entry: string | string[] | undefined) =>
    Array.isArray(entry) ? entry[0] ?? "" : entry ?? "";

  const customerName = value(params.customerName).trim() || "Customer";
  const avatarUrl = value(params.customerAvatarUrl);
  const ratingValue = Number(value(params.customerRating));
  const rating =
    Number.isFinite(ratingValue) && ratingValue >= 0
      ? ratingValue.toFixed(1)
      : null;

  const isDark = mode === "dark";

  const initials = useMemo(
    () =>
      customerName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() ?? "")
        .join(""),
    [customerName],
  );

  const endCall = () => {
    router.back();
  };

  const showVoiceUnavailable = () => {
    showOverlay({
      type: "warning",
      title: "Voice connection not ready",
      message:
        "The in-app call screen is ready, but Runner-to-Customer voice signalling has not been enabled yet. No audio call has been started.",
      primaryAction: { label: "Understood" },
    });
  };

  return (
    <SafeAreaView
      style={[styles.safeArea, { backgroundColor: colors.paper }]}
      edges={["top", "bottom"]}
    >
      <StatusBar barStyle={isDark ? "light-content" : "dark-content"} />

      <View style={styles.screen}>
        <View style={styles.topBar}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Return to messages"
            onPress={endCall}
            style={({ pressed }) => [
              styles.backButton,
              {
                backgroundColor: colors.surfaceRaised,
                borderColor: colors.border,
                opacity: pressed ? 0.7 : 1,
              },
            ]}
          >
            <Ionicons name="chevron-down" size={24} color={colors.icon} />
          </Pressable>

          <Text style={[styles.topTitle, { color: colors.text }]}>
            SaMi voice call
          </Text>

          <View style={styles.topSpacer} />
        </View>

        <View style={styles.callerArea}>
          <View
            style={[
              styles.avatarHalo,
              {
                backgroundColor: colors.blueSoft,
                borderColor: colors.border,
              },
            ]}
          >
            {avatarUrl ? (
              <Image
                source={{ uri: avatarUrl }}
                style={styles.avatar}
                onError={showVoiceUnavailable}
              />
            ) : (
              <View
                style={[
                  styles.avatar,
                  styles.avatarFallback,
                  { backgroundColor: colors.surfaceSunken },
                ]}
              >
                <Text style={[styles.initials, { color: colors.text }]}>
                  {initials || "C"}
                </Text>
              </View>
            )}
          </View>

          <Text style={[styles.customerName, { color: colors.text }]}>
            {customerName}
          </Text>

          {rating ? (
            <View style={styles.ratingRow}>
              <Ionicons name="star" size={15} color={colors.amber} />
              <Text style={[styles.ratingText, { color: colors.textMuted }]}>
                {rating}
              </Text>
            </View>
          ) : null}

          <View
            style={[
              styles.statusPill,
              {
                backgroundColor: colors.warningSoft,
                borderColor: colors.border,
              },
            ]}
          >
            <View style={[styles.statusDot, { backgroundColor: colors.warning }]} />
            <Text style={[styles.statusText, { color: colors.warning }]}>
              Voice connection pending
            </Text>
          </View>
        </View>

        <View style={styles.bottomArea}>
          <Text style={[styles.connectionNote, { color: colors.textMuted }]}>
            In-app audio is not connected yet.
          </Text>

          <View style={styles.callControls}>
            <View style={styles.controlItem}>
              <Pressable
                disabled
                accessibilityRole="button"
                accessibilityLabel="Mute microphone unavailable"
                style={[
                  styles.controlButton,
                  {
                    backgroundColor: colors.surfaceRaised,
                    borderColor: colors.border,
                    opacity: 0.55,
                  },
                ]}
              >
                <Ionicons name="mic-off" size={23} color={colors.iconMuted} />
              </Pressable>
              <Text style={[styles.controlLabel, { color: colors.textSubtle }]}>
                Mute
              </Text>
            </View>

            <View style={styles.controlItem}>
              <Pressable
                disabled
                accessibilityRole="button"
                accessibilityLabel="Speaker unavailable"
                style={[
                  styles.controlButton,
                  {
                    backgroundColor: colors.surfaceRaised,
                    borderColor: colors.border,
                    opacity: 0.55,
                  },
                ]}
              >
                <Ionicons name="volume-high" size={23} color={colors.iconMuted} />
              </Pressable>
              <Text style={[styles.controlLabel, { color: colors.textSubtle }]}>
                Speaker
              </Text>
            </View>

            <View style={styles.controlItem}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="End call and return to messages"
                onPress={endCall}
                style={({ pressed }) => [
                  styles.endCallButton,
                  { opacity: pressed ? 0.78 : 1 },
                ]}
              >
                <Ionicons name="call" size={24} color="#FFFFFF" />
              </Pressable>
              <Text style={[styles.controlLabel, { color: colors.text }]}>
                End
              </Text>
            </View>
          </View>

          <Pressable
            accessibilityRole="button"
            onPress={showVoiceUnavailable}
            style={({ pressed }) => [
              styles.infoLink,
              { opacity: pressed ? 0.65 : 1 },
            ]}
          >
            <Ionicons
              name="information-circle-outline"
              size={16}
              color={colors.textSubtle}
            />
            <Text style={[styles.infoText, { color: colors.textSubtle }]}>
              Call setup information
            </Text>
          </Pressable>
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  screen: { flex: 1, paddingHorizontal: 22, justifyContent: "space-between" },
  topBar: {
    minHeight: 54,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  backButton: {
    width: 42,
    height: 42,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  topTitle: { fontSize: 15, fontWeight: "800" },
  topSpacer: { width: 42 },
  callerArea: { alignItems: "center", justifyContent: "center", flex: 1, gap: 10 },
  avatarHalo: {
    width: 214,
    height: 214,
    borderRadius: 107,
    borderWidth: 8,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 22,
  },
  avatar: { width: 190, height: 190, borderRadius: 95 },
  avatarFallback: { alignItems: "center", justifyContent: "center" },
  initials: { fontSize: 52, fontWeight: "800" },
  customerName: { fontSize: 26, fontWeight: "800", textAlign: "center" },
  ratingRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  ratingText: { fontSize: 14, fontWeight: "700" },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 13,
    paddingVertical: 8,
    marginTop: 12,
  },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  statusText: { fontSize: 12, fontWeight: "800" },
  bottomArea: { alignItems: "center", paddingBottom: 24, gap: 16 },
  connectionNote: { fontSize: 13, textAlign: "center" },
  callControls: {
    width: "100%",
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-evenly",
    paddingTop: 4,
  },
  controlItem: { alignItems: "center", gap: 9, minWidth: 74 },
  controlButton: {
    width: 58,
    height: 58,
    borderRadius: 29,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  endCallButton: {
    width: 66,
    height: 66,
    borderRadius: 33,
    backgroundColor: "#D92D20",
    alignItems: "center",
    justifyContent: "center",
    transform: [{ rotate: "135deg" }],
  },
  controlLabel: { fontSize: 12, fontWeight: "700" },
  infoLink: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 34 },
  infoText: { fontSize: 12, fontWeight: "600" },
});
