
import { useCallback, useState } from "react";
import { useSaMiTheme } from "@/theme";
import type { ComponentProps } from "react";
import {
  getCustomerPushTokenForLogout,
  unregisterCustomerPushToken,
} from "@/features/notifications/CustomerPushNotificationRegistration";
import { getNativeVoipRegistration } from "@/features/notifications/sami-voip-native";
import {
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  Pressable,
  ScrollView,
  StatusBar,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import { apiRequest, dispatchPost } from "@/api";

type IconName = ComponentProps<typeof Ionicons>["name"];

type Customer = {
  id: string;
  full_name?: string | null;
  email?: string | null;
  phone?: string | null;
  avatar_url?: string | null;
  rating?: {
    score: number | null;
    count: number;
    deduction?: number;
    policy: {
      ratingDeltas: Record<1 | 2 | 3 | 4 | 5, number>;
      cancellationDelta: number;
    };
    available: boolean;
  };
  cancellation?: {
    rate: number;
    cancelledCount: number;
    errandCount: number;
    available: boolean;
  };
};

type ProfileResponse = {
  profile: Customer;
};

type AccountPalette = {
  background: string;
  surface: string;
  heading: string;
  muted: string;
  blue: string;
  blueSoft: string;
  border: string;
  danger: string;
  dangerBg: string;
  dangerBorder: string;
  statusBar: "light-content" | "dark-content";
};

function useAccountPalette(): AccountPalette {
  const { colors, mode } = useSaMiTheme();

  return {
    background: colors.paper,
    surface: colors.surface,
    heading: colors.text,
    muted: colors.muted,
    blue: colors.blue,
    blueSoft: colors.blueSoft,
    border: colors.border,
    danger: colors.red,
    dangerBg: colors.dangerSoft,
    dangerBorder: colors.border,
    statusBar:
      mode === "dark"
        ? "light-content"
        : "dark-content",
  };
}

function AccountMenuItem({
  icon,
  title,
  onPress,
  palette,
  expanded = false,
}: {
  icon: IconName;
  title: string;
  onPress: () => void;
  palette: AccountPalette;
  expanded?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ expanded }}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 58,
        flexDirection: "row",
        alignItems: "center",
        gap: 14,
        paddingHorizontal: 12,
        paddingVertical: 9,
        borderRadius: 16,
        backgroundColor: palette.surface,
        opacity: pressed ? 0.68 : 1,
      })}
    >
      <View
        style={{
          width: 40,
          height: 40,
          borderRadius: 13,
          backgroundColor: palette.blueSoft,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Ionicons
          name={icon}
          size={21}
          color={palette.blue}
        />
      </View>

      <Text
        style={{
          flex: 1,
          color: palette.heading,
          fontSize: 14,
          fontWeight: "700",
        }}
      >
        {title}
      </Text>

      <Ionicons
        name={expanded ? "chevron-up" : "chevron-forward"}
        size={19}
        color={palette.muted}
      />
    </Pressable>
  );
}

export default function AccountScreen() {
  const palette = useAccountPalette();
  const { mode, setMode } = useSaMiTheme();
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [loading, setLoading] = useState(true);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState("");
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [expandedMenu, setExpandedMenu] = useState<
  "safety" | "settings" | "promotions" | null
>(null);

  const loadAccount = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const result = await apiRequest<ProfileResponse>(
        "/api/customer/profile",
      );

      if (!result.profile) {
        throw new Error(
          "Your customer profile could not be loaded.",
        );
      }

      setCustomer(result.profile);
      setAvatarFailed(false);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Your account could not be loaded.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  // Refresh the saved profile and signed image URL
  // whenever the customer returns to this screen.
  useFocusEffect(
    useCallback(() => {
      void loadAccount();
    }, [loadAccount]),
  );

async function becomeRunner() {
  try {
    await Linking.openURL("samirunner://");
  } catch {
    Alert.alert(
      "SaMi Runner",
      "The SaMi Runner app could not be opened. Install SaMi Runner to continue.",
    );
  }
}

async function signOut() {
  setSigningOut(true);
  setError("");

  try {
    // Capture the Expo token before unregistering it so the authenticated
    // logout endpoint can retry device cleanup if this request fails.
    const expoPushToken = await getCustomerPushTokenForLogout().catch(() => "");
    await unregisterCustomerPushToken().catch(() => undefined);

    const voipRegistration = getNativeVoipRegistration();
    if (voipRegistration.token) {
      await apiRequest("/api/notifications/voip-devices", {
        method: "POST",
        body: {
          action: "unregister",
          token: voipRegistration.token,
          environment: voipRegistration.environment,
        },
      }).catch(() => undefined);
    }

    await dispatchPost("logout", {
      expoPushToken: expoPushToken || null,
      voipPushToken: voipRegistration.token || null,
      voipEnvironment: voipRegistration.environment,
    });
  } catch {
    // Continue sign-out even if the device is offline.
  }

  router.replace("/(auth)/login");
}

  const displayName =
    customer?.full_name?.trim() || "SaMi customer";

  const initial =
    displayName.charAt(0).toUpperCase();

  const hasAvatar =
    Boolean(customer?.avatar_url) && !avatarFailed;
return (
  <SafeAreaView
    edges={["top", "left", "right"]}
    style={{
      flex: 1,
      backgroundColor: palette.background,
    }}
  >
    <StatusBar
      hidden={false}
      barStyle={palette.statusBar}
    />

    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{
        paddingHorizontal: 20,
        paddingTop: 20,
        paddingBottom: 30,
        gap: 22,
      }}
      showsVerticalScrollIndicator={false}
    >
      {/* ACCOUNT TITLE */}

      <Text
        style={{
          color: palette.heading,
          fontSize: 27,
          fontWeight: "900",
          letterSpacing: -0.6,
        }}
      >
        Account
      </Text>

      {/* CUSTOMER IDENTITY */}

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open your profile"
        onPress={() =>
          router.push("/(app)/account/profile" as never)
        }
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 14,
          opacity: pressed ? 0.75 : 1,
        })}
      >
        <View style={{ flex: 1, gap: 7 }}>
          <Text
            numberOfLines={2}
            style={{
              color: palette.heading,
              fontSize: 20,
              fontWeight: "900",
            }}
          >
            {displayName}
          </Text>

          {customer?.rating?.available &&
          customer.rating.score !== null ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
              }}
            >
              <Ionicons
                name="star"
                size={15}
                color="#D8A441"
              />

              <Text
                style={{
                  color: palette.heading,
                  fontSize: 13,
                  fontWeight: "800",
                }}
              >
                {customer.rating.score.toFixed(2)}
              </Text>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="About your customer rating"
                hitSlop={8}
                onPress={() => {
                  const policy = customer.rating!.policy;
                  const formatDelta = (value: number) =>
                    value === 0 ? "no change" : `${value > 0 ? "+" : ""}${value.toFixed(2)}`;
                  Alert.alert(
                    "Your SaMi rating",
                    `Your reputation starts at 5.00 and changes automatically with Runner ratings: 5 stars ${formatDelta(policy.ratingDeltas[5])}, 4 stars ${formatDelta(policy.ratingDeltas[4])}, 3 stars ${formatDelta(policy.ratingDeltas[3])}, 2 stars ${formatDelta(policy.ratingDeltas[2])} and 1 star ${formatDelta(policy.ratingDeltas[1])}. Customer-initiated cancellations change your score by ${formatDelta(policy.cancellationDelta)} only after a Runner has accepted the errand; cancellations before acceptance do not reduce reputation. ${customer.rating!.deduction ? `Reputation points lost: ${customer.rating!.deduction.toFixed(2)}. ` : ""}Runner reviews recorded: ${customer.rating!.count}.`,
                  );
                }}
              >
                <Ionicons
                  name="information-circle-outline"
                  size={17}
                  color={palette.muted}
                />
              </Pressable>
            </View>
          ) : loading ? (
            <ActivityIndicator
              size="small"
              color={palette.blue}
              style={{ alignSelf: "flex-start" }}
            />
          ) : null}

          {customer?.cancellation?.available && customer.cancellation.errandCount > 0 ? (
            <Text
              style={{
                color: palette.muted,
                fontSize: 11,
                fontWeight: "600",
              }}
            >
              Cancellations: {customer.cancellation.cancelledCount}/{customer.cancellation.errandCount} errands · {customer.cancellation.rate.toFixed(1)}%
            </Text>
          ) : null}
        </View>

        <View
          style={{
            width: 68,
            height: 68,
            borderRadius: 34,
            overflow: "hidden",
            backgroundColor: palette.blueSoft,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {hasAvatar ? (
            <Image
              key={customer?.avatar_url}
              source={{ uri: customer!.avatar_url! }}
              resizeMode="cover"
              onError={() => setAvatarFailed(true)}
              style={{
                width: 68,
                height: 68,
              }}
            />
          ) : (
            <Text
              style={{
                color: palette.blue,
                fontSize: 26,
                fontWeight: "900",
              }}
            >
              {initial}
            </Text>
          )}
        </View>
      </Pressable>

      {error ? (
        <View style={{ gap: 8 }}>
          <Text
            accessibilityRole="alert"
            style={{
              color: palette.danger,
              fontSize: 12,
              lineHeight: 18,
            }}
          >
            {error}
          </Text>

          <Pressable onPress={() => void loadAccount()}>
            <Text
              style={{
                color: palette.blue,
                fontSize: 12,
                fontWeight: "800",
              }}
            >
              Try again
            </Text>
          </Pressable>
        </View>
      ) : null}

      {/* ACCOUNT MENU */}

      <View style={{ gap: 5 }}>
        <AccountMenuItem
          icon="person-outline"
          title="Profile"
          palette={palette}
          onPress={() =>
            router.push("/(app)/account/profile" as never)
          }
        />

        <AccountMenuItem
          icon="card-outline"
          title="Payment"
          palette={palette}
          onPress={() =>
            router.push("/(app)/payments" as never)
          }
        />

        <AccountMenuItem
          icon="headset-outline"
          title="Support"
          palette={palette}
          onPress={() =>
            router.push("/(app)/account/support" as never)
          }
        />

        <AccountMenuItem
          icon="shield-checkmark-outline"
          title="Safety"
          palette={palette}
          expanded={expandedMenu === "safety"}
          onPress={() =>
            setExpandedMenu(
              expandedMenu === "safety" ? null : "safety",
            )
          }
        />

        {expandedMenu === "safety" ? (
          <View
            style={{
              backgroundColor: palette.surface,
              borderRadius: 16,
              padding: 15,
              gap: 10,
            }}
          >
            <Text
              style={{
                color: palette.heading,
                fontSize: 13,
                fontWeight: "700",
              }}
            >
              Your safety matters.
            </Text>

            <Text
              style={{
                color: palette.muted,
                fontSize: 12,
                lineHeight: 19,
              }}
            >
              For a safety concern involving an errand or Runner,
              contact SaMi Support. For immediate danger, contact
              the appropriate local emergency service.
            </Text>

            <Pressable
              onPress={() =>
                router.push("/(app)/account/support" as never)
              }
            >
              <Text
                style={{
                  color: palette.blue,
                  fontSize: 12,
                  fontWeight: "800",
                }}
              >
                Contact Support
              </Text>
            </Pressable>
          </View>
        ) : null}

        <AccountMenuItem
          icon="settings-outline"
          title="Settings"
          palette={palette}
          expanded={expandedMenu === "settings"}
          onPress={() =>
            setExpandedMenu(
              expandedMenu === "settings" ? null : "settings",
            )
          }
        />

        {expandedMenu === "settings" ? (
          <View
            style={{
              backgroundColor: palette.surface,
              borderRadius: 16,
              padding: 14,
              gap: 14,
            }}
          >
            <Text
              style={{
                color: palette.heading,
                fontSize: 13,
                fontWeight: "800",
              }}
            >
              Appearance
            </Text>

            <View style={{ flexDirection: "row", gap: 9 }}>
              {(["light", "dark"] as const).map((choice) => {
                const selected = mode === choice;

                return (
                  <Pressable
                    key={choice}
                    onPress={() => void setMode(choice)}
                    style={{
                      flex: 1,
                      minHeight: 45,
                      borderRadius: 12,
                      backgroundColor: selected
                        ? palette.blueSoft
                        : palette.background,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Text
                      style={{
                        color: selected
                          ? palette.blue
                          : palette.heading,
                        fontSize: 12,
                        fontWeight: "800",
                      }}
                    >
                      {choice === "light" ? "Light" : "Dark"}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <AccountMenuItem
              icon="person-circle-outline"
              title="Sign-in & Verification"
              palette={palette}
              onPress={() =>
                router.push("/(app)/account/sign-in" as never)
              }
            />

            <AccountMenuItem
              icon="shield-outline"
              title="Data & Privacy"
              palette={palette}
              onPress={() =>
                router.push("/(app)/account/privacy" as never)
              }
            />

            <AccountMenuItem
              icon="trash-outline"
              title="Delete Account"
              palette={palette}
              onPress={() =>
                router.push("/(app)/account/delete-account" as never)
              }
            />

            <Pressable
              accessibilityRole="button"
              disabled={loading || signingOut}
              onPress={() => void signOut()}
              style={{
                minHeight: 47,
                borderRadius: 12,
                backgroundColor: palette.dangerBg,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 8,
                opacity: signingOut ? 0.6 : 1,
              }}
            >
              {signingOut ? (
                <ActivityIndicator color={palette.danger} />
              ) : (
                <>
                  <Ionicons
                    name="log-out-outline"
                    size={18}
                    color={palette.danger}
                  />

                  <Text
                    style={{
                      color: palette.danger,
                      fontSize: 12,
                      fontWeight: "800",
                    }}
                  >
                    Sign Out
                  </Text>
                </>
              )}
            </Pressable>
          </View>
        ) : null}

        <AccountMenuItem
          icon="pricetag-outline"
          title="Promotions"
          palette={palette}
          expanded={expandedMenu === "promotions"}
          onPress={() =>
            setExpandedMenu(
              expandedMenu === "promotions" ? null : "promotions",
            )
          }
        />

        {expandedMenu === "promotions" ? (
          <View
            style={{
              backgroundColor: palette.surface,
              borderRadius: 16,
              padding: 15,
            }}
          >
            <Text
              style={{
                color: palette.muted,
                fontSize: 12,
                lineHeight: 19,
              }}
            >
              Promotions will appear here when SaMi makes them
              available.
            </Text>
          </View>
        ) : null}
      </View>

      {/* EARN WITH SAMI */}

      <View style={{ gap: 7, marginTop: 3 }}>
        <Text
          style={{
            color: palette.heading,
            fontSize: 17,
            fontWeight: "900",
          }}
        >
          Earn with SaMi
        </Text>

        <AccountMenuItem
          icon="bicycle-outline"
          title="Become a runner"
          palette={palette}
          onPress={() => void becomeRunner()}
        />
      </View>

      {/* APP VERSION */}

      <Text
        style={{
          color: palette.muted,
          fontSize: 11,
          textAlign: "center",
          marginTop: 5,
        }}
      >
        1.0.0
      </Text>
    </ScrollView>
  </SafeAreaView>
);
}