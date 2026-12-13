import { Image, Pressable, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

type Props = {
  firstName: string;
  avatarUri?: string | null;
  unreadNotifications: number;
  isDark: boolean;
  onNotificationsPress: () => void;
  onProfilePress: () => void;
};

const AVATAR_SIZE = 54;
const BELL_SIZE = 46;
const NAVY = "#000535";

export default function HomeHeader({
  firstName,
  avatarUri,
  unreadNotifications,
  isDark,
  onNotificationsPress,
  onProfilePress,
}: Props) {
  const palette = {
    heading: "#F4F7FF",
    border: isDark ? "#293951" : "#D5DFF0",
    avatar: isDark ? "#223D5E" : "#EAF1FC",
    blue: "#79AEFF",
    background: NAVY,
  };

  const initial =
    firstName?.trim()?.charAt(0)?.toUpperCase() || "S";

  const badgeLabel =
    unreadNotifications > 9
      ? "9+"
      : String(unreadNotifications);

  return (
    <View
      style={{
        width: "100%",
        backgroundColor: NAVY,
      }}
    >
      {/* Top row — SaMi wordmark, notifications and profile */}
      <View
        style={{
          minHeight: AVATAR_SIZE + 2,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        {/* SaMi logo */}
        <Image
          source={require("../../assets/sami-welcome-wordmark-transparent.png")}
          resizeMode="contain"
          accessibilityLabel="SaMi - Consider it done"
          style={{
            width: 118,
            height: 48,
          }}
        />

        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
          }}
        >
          {/* Notifications */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              unreadNotifications > 0
                ? `Notifications, ${unreadNotifications} unread`
                : "Notifications"
            }
            onPress={onNotificationsPress}
            hitSlop={6}
            style={({ pressed }) => ({
              width: BELL_SIZE,
              height: BELL_SIZE,
              borderRadius: BELL_SIZE / 2,
              alignItems: "center",
              justifyContent: "center",
              opacity: pressed ? 0.55 : 1,
            })}
          >
            <Ionicons
              name="notifications-outline"
              size={24}
              color={palette.heading}
            />

            {unreadNotifications > 0 ? (
              <View
                style={{
                  position: "absolute",
                  top: 5,
                  right: 4,
                  minWidth: 18,
                  height: 18,
                  paddingHorizontal: 5,
                  borderRadius: 9,
                  backgroundColor: "#E34D59",
                  borderWidth: 2,
                  borderColor: palette.background,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Text
                  style={{
                    color: "#FFFFFF",
                    fontSize: 10,
                    fontWeight: "800",
                    lineHeight: 12,
                  }}
                >
                  {badgeLabel}
                </Text>
              </View>
            ) : null}
          </Pressable>

          {/* Profile avatar */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open profile"
            onPress={onProfilePress}
            hitSlop={4}
            style={({ pressed }) => ({
              width: AVATAR_SIZE,
              height: AVATAR_SIZE,
              borderRadius: AVATAR_SIZE / 2,
              overflow: "hidden",
              borderWidth: 2,
              borderColor: palette.border,
              backgroundColor: palette.avatar,
              alignItems: "center",
              justifyContent: "center",
              opacity: pressed ? 0.72 : 1,
            })}
          >
            {avatarUri ? (
              <Image
                source={{ uri: avatarUri }}
                resizeMode="cover"
                style={{
                  width: AVATAR_SIZE,
                  height: AVATAR_SIZE,
                }}
              />
            ) : (
              <Text
                style={{
                  color: palette.blue,
                  fontSize: 22,
                  fontWeight: "900",
                }}
              >
                {initial}
              </Text>
            )}
          </Pressable>
        </View>
      </View>
    </View>
  );
}