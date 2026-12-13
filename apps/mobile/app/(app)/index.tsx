import {
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  ActivityIndicator,
  DimensionValue,
  Pressable,
  RefreshControl,
  ScrollView,
  StatusBar,
  Text,
  View,
  useColorScheme,
} from "react-native";

import { Ionicons } from "@expo/vector-icons";

import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";

import { router, useFocusEffect } from "expo-router";

import { apiRequest, dispatchGet } from "@/api";

import HomeHeader from "../../components/home/HomeHeader";
import HomePromoHero from "../../components/home/HomePromoHero";

import HomeServicesGrid, {
  type HomeServiceId,
} from "../../components/home/HomeServicesGrid";

type User = {
  id: string;
  full_name: string;
  email: string;
  phone: string | null;
  avatar_url: string | null;
};

type ProfileResponse = {
  profile: User;
};

type DashboardErrand = {
  id: string;
  public_code: string;
  title: string;
  category: string;
  status: string;
};

const NAVY = "#000535";
const BLUE = "#2463B8";

const SPACE = {
  screenX: 20,
  header: 12,
  bottom: 24,
};

const SERVICE_ROUTES: Record<HomeServiceId, string> = {
  shop_deliver: "/(app)/services/shopping",
  pickup_deliver: "/(app)/services/pickup",
};

function usePalette() {
  const isDark = useColorScheme() === "dark";

  return useMemo(
    () =>
      isDark
        ? {
            isDark,
            background: NAVY,
            surface: "#111A2C",
            border: "#1E2A40",
            heading: "#F4F7FF",
            muted: "#AAB8CC",
            blue: "#79AEFF",
            dangerText: "#FFB8B8",
            dangerBg: "#3B2028",
            emptyBackground: "#18253A",
            emptyIconBackground: "#26364C",
          }
        : {
            isDark,
            background: NAVY,
            surface: "#FFFFFF",
            border: "#E6E9EF",
            heading: NAVY,
            muted: "#78869A",
            blue: BLUE,
            dangerText: "#B42318",
            dangerBg: "#FDECEC",
            emptyBackground: "#F3F5F8",
            emptyIconBackground: "#E5E9EF",
          },
    [isDark],
  );
}

function SkeletonBlock({
  width,
  height,
  radius = 10,
  color,
}: {
  width: DimensionValue;
  height: number;
  radius?: number;
  color: string;
}) {
  return (
    <View
      style={{
        width,
        height,
        borderRadius: radius,
        backgroundColor: color,
      }}
    />
  );
}

function HomeGridSkeleton({
  surface,
}: {
  surface: string;
}) {
  return (
    <View style={{ gap: 12 }}>
      <SkeletonBlock
        width="100%"
        height={144}
        radius={22}
        color={surface}
      />

      <SkeletonBlock
        width="100%"
        height={144}
        radius={22}
        color={surface}
      />
    </View>
  );
}

function readableStatus(status: string) {
  return status
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export default function HomeScreen() {
  const palette = usePalette();
  const insets = useSafeAreaInsets();

  const [user, setUser] = useState<User | null>(null);

  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");

  const [errands, setErrands] = useState<DashboardErrand[]>([]);
  const [errandsBusy, setErrandsBusy] = useState(true);
  const [errandsError, setErrandsError] = useState("");

  const hasLoadedOnce = useRef(false);

  // Load the customer profile and avatar.
  const loadHome = useCallback(async () => {
    setBusy(true);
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

      setUser(result.profile);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Your SaMi home screen could not be loaded.",
      );
    } finally {
      setBusy(false);
      hasLoadedOnce.current = true;
    }
  }, []);

  // Load the customer's errands.
  const loadErrands = useCallback(async () => {
    setErrandsBusy(true);
    setErrandsError("");

    try {
      const result = await dispatchGet<{
        errands: DashboardErrand[];
      }>("errands");

      setErrands(result.errands || []);
    } catch (e) {
      setErrandsError(
        e instanceof Error
          ? e.message
          : "Your errands could not be loaded.",
      );
    } finally {
      setErrandsBusy(false);
    }
  }, []);

  // Refresh profile and errands whenever the dashboard receives focus.
  useFocusEffect(
    useCallback(() => {
      void loadHome();
      void loadErrands();
    }, [loadHome, loadErrands]),
  );

  const firstName = useMemo(() => {
    const trimmed = user?.full_name?.trim();

    return trimmed
      ? trimmed.split(/\s+/)[0]
      : "there";
  }, [user?.full_name]);

  // Only show errands that have not been completed or cancelled.
  const activeErrands = useMemo(
    () =>
      errands
        .filter(
          (item) =>
            !["completed", "cancelled"].includes(item.status),
        )
        .slice(0, 2),
    [errands],
  );

  // Navigate to one of the two supported services.
  const openService = useCallback((service: HomeServiceId) => {
    const destination = SERVICE_ROUTES[service];

    router.push(destination as never);
  }, []);

  const showSkeleton =
    !hasLoadedOnce.current && !user && busy;

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      style={{
        flex: 1,
        backgroundColor: NAVY,
      }}
    >
      {/* Status bar and the entire upper section stay navy. */}
      <StatusBar barStyle="light-content" />

      {/* Existing SaMi header: logo, notification and avatar. */}
      <View
        style={{
          paddingHorizontal: SPACE.screenX,
          paddingTop: 8,
          paddingBottom: SPACE.header,
          backgroundColor: NAVY,
        }}
      >
        <HomeHeader
          firstName={firstName}
          avatarUri={user?.avatar_url}
          unreadNotifications={0}
          isDark={palette.isDark}
          onNotificationsPress={() =>
            router.push("/(app)/notifications")
          }
          onProfilePress={() =>
            router.push("/(app)/account")
          }
        />
      </View>

      <ScrollView
        style={{
          flex: 1,
          backgroundColor: NAVY,
        }}
        contentContainerStyle={{
          flexGrow: 1,
          paddingBottom: insets.bottom + SPACE.bottom,
        }}
        refreshControl={
          <RefreshControl
            refreshing={busy && hasLoadedOnce.current}
            onRefresh={() => {
              void loadHome();
              void loadErrands();
            }}
            tintColor="#FFFFFF"
            colors={[BLUE]}
          />
        }
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {/* Existing hero remains navy in both appearance modes. */}
        <View
          style={{
            backgroundColor: NAVY,
            paddingHorizontal: SPACE.screenX,
            paddingBottom: 24,
          }}
        >
          <HomePromoHero
            isDark={true}
            title={"Big or small,\nwe run your errands."}
            subtitle="Save time. Live more."
          />
        </View>

        {/* Light-mode rounded content area starts AFTER the hero. */}
        <View
          style={{
            flexGrow: 1,
            backgroundColor: palette.surface,
            borderTopLeftRadius: 30,
            borderTopRightRadius: 30,
            paddingHorizontal: SPACE.screenX,
            paddingTop: 24,
            paddingBottom: 28,
            gap: 22,
          }}
        >
          {/* Service heading. */}
          <View style={{ gap: 5 }}>
            <Text
              style={{
                color: palette.heading,
                fontSize: 21,
                fontWeight: "800",
                letterSpacing: -0.4,
              }}
            >
              What do you need today?
            </Text>

            <Text
              style={{
                color: palette.muted,
                fontSize: 14,
                lineHeight: 20,
              }}
            >
              Tap a service to start your errand
            </Text>
          </View>

          {/* Profile loading error. */}
          {error ? (
            <View
              accessibilityRole="alert"
              style={{
                backgroundColor: palette.dangerBg,
                borderRadius: 14,
                padding: 14,
                gap: 10,
              }}
            >
              <Text
                style={{
                  color: palette.dangerText,
                  fontSize: 14,
                  lineHeight: 19,
                }}
              >
                {error}
              </Text>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Retry loading your home screen"
                onPress={loadHome}
                style={{
                  alignSelf: "flex-start",
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderRadius: 10,
                  backgroundColor: palette.blue,
                }}
              >
                <Text
                  style={{
                    color: palette.isDark
                      ? "#06101F"
                      : "#FFFFFF",
                    fontSize: 13,
                    fontWeight: "700",
                  }}
                >
                  Try again
                </Text>
              </Pressable>
            </View>
          ) : null}

          {/* Exactly two service cards. */}
          {showSkeleton ? (
            <HomeGridSkeleton
              surface={palette.isDark ? "#1B2A40" : "#EDF1F7"}
            />
          ) : (
            <HomeServicesGrid
              isDark={palette.isDark}
              onSelect={openService}
            />
          )}

          {/* Your errands section. */}
          <View style={{ gap: 12 }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
              }}
            >
              <Text
                style={{
                  color: palette.heading,
                  fontSize: 21,
                  fontWeight: "800",
                  letterSpacing: -0.4,
                }}
              >
                Your errands
              </Text>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="See all errands"
                onPress={() =>
                  router.push("/(app)/errands")
                }
                hitSlop={8}
              >
                <Text
                  style={{
                    color: palette.blue,
                    fontSize: 15,
                    fontWeight: "700",
                  }}
                >
                  See all
                </Text>
              </Pressable>
            </View>

            {/* Loading state. */}
            {errandsBusy && errands.length === 0 ? (
              <ActivityIndicator
                color={palette.blue}
                style={{ paddingVertical: 28 }}
              />
            ) : null}

            {/* Errand loading error. */}
            {!errandsBusy && errandsError ? (
              <View
                style={{
                  backgroundColor: palette.isDark
                    ? "#18253A"
                    : "#F3F5F8",
                  borderRadius: 20,
                  padding: 18,
                  gap: 10,
                }}
              >
                <Text
                  style={{
                    color: palette.heading,
                    fontSize: 14,
                    fontWeight: "700",
                  }}
                >
                  Your errands could not be loaded.
                </Text>

                <Text
                  style={{
                    color: palette.muted,
                    fontSize: 13,
                    lineHeight: 19,
                  }}
                >
                  Please try again to refresh your activity.
                </Text>

                <Pressable
                  accessibilityRole="button"
                  onPress={loadErrands}
                  style={{ alignSelf: "flex-start" }}
                >
                  <Text
                    style={{
                      color: palette.blue,
                      fontWeight: "700",
                    }}
                  >
                    Try again
                  </Text>
                </Pressable>
              </View>
            ) : null}

            {/* Empty state. */}
            {!errandsBusy &&
            !errandsError &&
            activeErrands.length === 0 ? (
              <View
                style={{
                  minHeight: 132,
                  backgroundColor: palette.emptyBackground,
                  borderRadius: 20,
                  paddingHorizontal: 18,
                  paddingVertical: 18,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 16,
                }}
              >
                <View
                  style={{
                    width: 76,
                    height: 76,
                    borderRadius: 38,
                    backgroundColor:
                      palette.emptyIconBackground,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Ionicons
                    name="bag-handle-outline"
                    size={34}
                    color={palette.heading}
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
                      color: palette.heading,
                      fontSize: 17,
                      fontWeight: "800",
                    }}
                  >
                    No active errands
                  </Text>

                  <Text
                    style={{
                      color: palette.muted,
                      fontSize: 14,
                      lineHeight: 20,
                    }}
                  >
                    Your current and recent errands will appear here.
                  </Text>
                </View>
              </View>
            ) : null}

            {/* Active errand cards. */}
            {activeErrands.length > 0 ? (
              <View style={{ gap: 10 }}>
                {activeErrands.map((item) => (
                  <Pressable
                    key={item.id}
                    accessibilityRole="button"
                    accessibilityLabel={`Open errand ${item.public_code}`}
                    onPress={() =>
                      router.push({
                        pathname: "/(app)/errand/[id]",
                        params: { id: item.id },
                      })
                    }
                    style={({ pressed }) => ({
                      minHeight: 94,
                      backgroundColor: palette.surface,
                      borderRadius: 18,
                      borderWidth: 1,
                      borderColor: palette.border,
                      padding: 16,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 12,
                      opacity: pressed ? 0.8 : 1,
                    })}
                  >
                    <View
                      style={{
                        flex: 1,
                        gap: 5,
                      }}
                    >
                      <Text
                        style={{
                          color: palette.muted,
                          fontSize: 11,
                          fontWeight: "800",
                        }}
                      >
                        {item.public_code}
                      </Text>

                      <Text
                        numberOfLines={1}
                        style={{
                          color: palette.heading,
                          fontSize: 16,
                          fontWeight: "800",
                        }}
                      >
                        {item.title}
                      </Text>

                      <Text
                        style={{
                          color: palette.blue,
                          fontSize: 12,
                          fontWeight: "700",
                        }}
                      >
                        {readableStatus(item.status)}
                      </Text>
                    </View>

                    <Ionicons
                      name="chevron-forward"
                      size={22}
                      color={palette.muted}
                    />
                  </Pressable>
                ))}
              </View>
            ) : null}
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}