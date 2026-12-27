import {
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  loadCustomerActivity,
  type CustomerActivityErrand,
} from "@/features/errands/customer-activity-cache";

import {
  ActivityIndicator,
  DimensionValue,
  Pressable,
  RefreshControl,
  ScrollView,
  StatusBar,
  Text,
  View,
} from "react-native";

import { Ionicons } from "@expo/vector-icons";

import { SafeAreaView } from "react-native-safe-area-context";
import { router, useFocusEffect } from "expo-router";

import { apiRequest, dispatchGet } from "@/api";
import { useSaMiTheme } from "@/theme";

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

type DashboardErrand = CustomerActivityErrand;

const NAVY = "#000535";
const BLUE = "#2463B8";

const SPACE = {
  screenX: 20,
  header: 12,
};

const ACTIVE_ERRAND_STATUSES = new Set([
  "requested",
  "quoted",
  "assigned",
  "accepted",
  "in_progress",
  "completion_submitted",
]);

const SERVICE_ROUTES: Record<HomeServiceId, string> = {
  shop_deliver: "/(app)/services/route",
  pickup_deliver: "/(app)/services/route",
};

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
        height={158}
        radius={22}
        color={surface}
      />

      <SkeletonBlock
        width="100%"
        height={158}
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
const {
  colors,
  isDark,
  showOverlay,
  hideOverlay,
} = useSaMiTheme();

  const [user, setUser] = useState<User | null>(null);

  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");

  const [errands, setErrands] = useState<DashboardErrand[]>([]);
  const [errandsBusy, setErrandsBusy] = useState(true);
  const [errandsError, setErrandsError] = useState("");
  const [unreadNotifications, setUnreadNotifications] = useState(0);

  const hasLoadedOnce = useRef(false);

  /* =======================================================
     CUSTOMER PROFILE
  ======================================================= */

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

  /* =======================================================
     CUSTOMER ERRANDS
  ======================================================= */

  const loadErrands = useCallback(async () => {
    setErrandsBusy(true);
    setErrandsError("");

    try {
const nextErrands = await loadCustomerActivity(() =>
  dispatchGet<{ errands: DashboardErrand[] }>("errands"),
);

setErrands(nextErrands);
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

  const loadUnreadNotifications = useCallback(async () => {
    try {
      const result = await dispatchGet<{ unread?: number }>("notifications");
      setUnreadNotifications(Math.max(0, Number(result.unread ?? 0)));
    } catch {
      // The home badge is supplementary; the Notifications screen still
      // provides its own error and retry experience.
      setUnreadNotifications(0);
    }
  }, []);

  /* =======================================================
     DASHBOARD FOCUS
  ======================================================= */

  useFocusEffect(
    useCallback(() => {
      void loadHome();
      void loadErrands();
      void loadUnreadNotifications();
    }, [loadHome, loadErrands, loadUnreadNotifications]),
  );

  /* =======================================================
     CUSTOMER NAME
  ======================================================= */

  const firstName = useMemo(() => {
    const trimmed = user?.full_name?.trim();

    return trimmed
      ? trimmed.split(/\s+/)[0]
      : "there";
  }, [user?.full_name]);

  /* =======================================================
     ACTIVE ERRANDS ONLY
  ======================================================= */

  const activeErrands = useMemo(
    () =>
      errands
        .filter((item) =>
          ACTIVE_ERRAND_STATUSES.has(item.status),
        )
        .slice(0, 2),
    [errands],
  );

  /* =======================================================
     SERVICE NAVIGATION
  ======================================================= */

const openService = useCallback(
  (service: HomeServiceId) => {
    if (service === "shop_deliver") {
      router.push({
        pathname: "/(app)/services/route",
        params: { mode: "receive", category: "shopping" },
      } as never);
      return;
    }

    if (service === "pickup_deliver") {
      showOverlay({
        type: "info",
        title: "Pick Up & Deliver",
        message: "",
        showState: false,

        children: (
          <View
            style={{
              flexDirection: "row",
              gap: 12,
            }}
          >
            {/* RECEIVE — LEFT */}
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                hideOverlay();
                router.push({
                  pathname: "/(app)/services/route",
                  params: { mode: "receive" },
                } as never);
              }}
              style={({ pressed }) => ({
                flex: 1,
                minHeight: 112,
                borderRadius: 18,
                backgroundColor: colors.surfaceElevated,
                borderWidth: 1,
                borderColor: colors.border,
                alignItems: "center",
                justifyContent: "center",
                gap: 10,
                opacity: pressed ? 0.75 : 1,
              })}
            >
              <Ionicons
                name="cube-outline"
                size={27}
                color={colors.text}
              />

              <Text
                style={{
                  color: colors.text,
                  fontSize: 16,
                  fontWeight: "800",
                }}
              >
                Receive
              </Text>
            </Pressable>

            {/* SEND — RIGHT */}
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                hideOverlay();
                router.push({
                  pathname: "/(app)/services/route",
                  params: { mode: "send" },
                } as never);
              }}
              style={({ pressed }) => ({
                flex: 1,
                minHeight: 112,
                borderRadius: 18,
                backgroundColor: colors.blue,
                alignItems: "center",
                justifyContent: "center",
                gap: 10,
                opacity: pressed ? 0.75 : 1,
              })}
            >
              <Ionicons
                name="send-outline"
                size={27}
                color="#FFFFFF"
              />

              <Text
                style={{
                  color: "#FFFFFF",
                  fontSize: 16,
                  fontWeight: "800",
                }}
              >
                Send
              </Text>
            </Pressable>
          </View>
        ),
      });

      return;
    }

    router.push(SERVICE_ROUTES[service] as never);
  },
  [showOverlay, hideOverlay, colors],
);

  const showSkeleton =
    !hasLoadedOnce.current && !user && busy;

  /* =======================================================
     DASHBOARD
  ======================================================= */

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      style={{
        flex: 1,
        backgroundColor: NAVY,
      }}
    >
      {/* Navy status bar in both appearance modes. */}
      <StatusBar barStyle="light-content" />

      {/* Existing SaMi header. */}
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
          unreadNotifications={unreadNotifications}
          isDark={true}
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
            backgroundColor: colors.surface,
          }}
          contentContainerStyle={{
            flexGrow: 1,
            backgroundColor: colors.surface,
          }}
        refreshControl={
          <RefreshControl
            refreshing={busy && hasLoadedOnce.current}
            onRefresh={() => {
              void loadHome();
              void loadErrands();
              void loadUnreadNotifications();
            }}
            tintColor="#FFFFFF"
            colors={[BLUE]}
          />
        }
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {/* Hero remains navy in both modes. */}
        <View
          style={{
            backgroundColor: NAVY,
            paddingHorizontal: SPACE.screenX,
            paddingBottom: 54,
          }}
        >
          <HomePromoHero
            isDark={true}
            title={"Big or small,\nwe run your errands."}
            subtitle="Save time. Live more."
          />
        </View>

        {/* Rounded content area starts after the hero. */}
        <View
          style={{
            flexGrow: 1,
            marginTop: -30,
            backgroundColor: colors.surface,
            borderTopLeftRadius: 30,
            borderTopRightRadius: 30,
            paddingHorizontal: SPACE.screenX,
            paddingTop: 24,
            paddingBottom: 28,
            gap: 22,
          }}
        >
          {/* Service heading. */}
          <View>
            <Text
              style={{
                color: colors.text,
                fontSize: 21,
                fontWeight: "800",
                letterSpacing: -0.4,
              }}
            >
              What do you need today?
            </Text>
          </View>

          {/* Profile loading error. */}
          {error ? (
            <View
              accessibilityRole="alert"
              style={{
                backgroundColor: colors.dangerSoft,
                borderRadius: 14,
                padding: 14,
                gap: 10,
              }}
            >
              <Text
                style={{
                  color: colors.red,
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
                  backgroundColor: colors.blue,
                }}
              >
                <Text
                  style={{
                    color: "#FFFFFF",
                    fontSize: 13,
                    fontWeight: "700",
                  }}
                >
                  Try again
                </Text>
              </Pressable>
            </View>
          ) : null}

          {/* Exactly two services. */}
          {showSkeleton ? (
            <HomeGridSkeleton
              surface={colors.surfaceElevated}
            />
          ) : (
            <HomeServicesGrid
              isDark={isDark}
              onSelect={openService}
            />
          )}

          {/* Your active errands. */}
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
                  color: colors.text,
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
                    color: colors.blue,
                    fontSize: 15,
                    fontWeight: "700",
                  }}
                >
                  See all
                </Text>
              </Pressable>
            </View>

            {/* Loading. */}
            {errandsBusy && errands.length === 0 ? (
              <ActivityIndicator
                color={colors.blue}
                style={{ paddingVertical: 28 }}
              />
            ) : null}

            {/* Loading error. */}
            {!errandsBusy && errandsError ? (
              <View
                style={{
                  backgroundColor: colors.surfaceElevated,
                  borderRadius: 20,
                  padding: 18,
                  gap: 10,
                }}
              >
                <Text
                  style={{
                    color: colors.text,
                    fontSize: 14,
                    fontWeight: "700",
                  }}
                >
                  Your errands could not be loaded.
                </Text>

                <Text
                  style={{
                    color: colors.muted,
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
                      color: colors.blue,
                      fontWeight: "700",
                    }}
                  >
                    Try again
                  </Text>
                </Pressable>
              </View>
            ) : null}

            {/* No active errands. */}
            {!errandsBusy &&
            !errandsError &&
            activeErrands.length === 0 ? (
              <View
                style={{
                  minHeight: 132,
                  backgroundColor: isDark
                    ? "#18253A"
                    : "#F3F5F8",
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
                    backgroundColor: isDark
                      ? "#26364C"
                      : "#E5E9EF",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Ionicons
                    name="bag-handle-outline"
                    size={34}
                    color={colors.text}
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
                      fontSize: 17,
                      fontWeight: "800",
                    }}
                  >
                    No active errands
                  </Text>

                  <Text
                    style={{
                      color: colors.muted,
                      fontSize: 14,
                      lineHeight: 20,
                    }}
                  >
                    Your active errands will appear here when you place a request.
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
                    accessibilityLabel="Open active errand"
                    onPress={() =>
                      router.push({
                        pathname: "/(app)/errand/[id]/tracking",
                        params: { id: item.id },
                      } as never)
                    }
                    style={({ pressed }) => ({
                      minHeight: 94,
                      backgroundColor: colors.surface,
                      borderRadius: 18,
                      borderWidth: 1,
                      borderColor: colors.border,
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
                          color: colors.muted,
                          fontSize: 11,
                          fontWeight: "800",
                        }}
                      >
                        {item.pickup_location || "Your active errand"}
                      </Text>

                      <Text
                        numberOfLines={1}
                        style={{
                          color: colors.text,
                          fontSize: 16,
                          fontWeight: "800",
                        }}
                      >
                        {item.title}
                      </Text>

                      <Text
                        style={{
                          color: colors.blue,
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
                      color={colors.muted}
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