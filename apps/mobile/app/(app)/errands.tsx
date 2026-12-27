import { useCallback, useEffect, useMemo, useState } from "react";
import { Ionicons } from "@expo/vector-icons";
import {
  Image,
  Pressable,
  SectionList,
  Text,
  View,
} from "react-native";
import {
  getCachedCustomerActivity,
  loadCustomerActivity,
  subscribeToCustomerActivityCache,
  type CustomerActivityErrand,
} from "@/features/errands/customer-activity-cache";
import { router, useFocusEffect } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { dispatchGet } from "@/api";
import { StatusBar } from "expo-status-bar";
import { useSaMiTheme } from "@/theme";

type Errand = CustomerActivityErrand;


function displayDate(value?: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return date.toLocaleDateString("en-KE", { day: "numeric", month: "short" }) + ", " +
    date.toLocaleTimeString("en-KE", { hour: "numeric", minute: "2-digit" });
}

function customerCharge(item: Errand): number {
  const recordedCount = Number(item.customer_payment_count || 0);
  const recordedAmount = Number(item.customer_charge_amount || 0);
  if (item.status === "cancelled" || recordedCount > 0) return recordedAmount;
  if (item.service_payment_method === "cash") return 0;
  if (item.service_payment_method === "in_app" && item.payment_status !== "paid") return 0;
  return Number(item.service_fee_amount || 0);
}

function monthKey(value?: string | null) {
  const date = value ? new Date(value) : new Date(0);
  return Number.isFinite(date.getTime())
    ? date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0")
    : "older";
}

function monthLabel(key: string) {
  if (key === "older") return "Older errands";
  const date = new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, 1);
  return date.toLocaleDateString("en-KE", { month: "long", year: "numeric" });
}

function historyImage(item: Errand) {
  if (item.category === "shopping") {
    return require("../../assets/service-illustrations/shopping.png");
  }
  if (item.transport_type === "bicycle") {
    return require("../../assets/transport/sami-bicycle-delivery.png");
  }
  if (item.transport_type === "vehicle") {
    return require("../../assets/transport/sami-car-delivery.png");
  }
  return require("../../assets/transport/sami-motorbike-delivery.png");
}

export default function ErrandsScreen() {
 const { colors, common, spacing, isDark } = useSaMiTheme();
const [items, setItems] = useState<Errand[]>(
  () => getCachedCustomerActivity() ?? [],
);

const [hasLoaded, setHasLoaded] = useState(
  () => getCachedCustomerActivity() !== null,
);

const [error, setError] = useState("");

useEffect(() => {
  return subscribeToCustomerActivityCache(() => {
    const cached = getCachedCustomerActivity();

    if (cached === null) {
      setItems([]);
      setHasLoaded(false);
      setError("");
      return;
    }

    setItems(cached);
    setHasLoaded(true);
  });
}, []);

const load = useCallback(
  async (isActive: () => boolean = () => true) => {
    setError("");

    try {
      const nextItems = await loadCustomerActivity(() =>
  dispatchGet<{ errands: Errand[] }>("errands"),
);

      if (!isActive()) return;

      setItems(nextItems);
      setHasLoaded(true);
    } catch (cause) {
      if (!isActive()) return;

      setError(
        cause instanceof Error
          ? cause.message
          : "Could not load your activity.",
      );
    }
  },
  [],
);

useFocusEffect(
  useCallback(() => {
    let isFocused = true;

    void load(() => isFocused);

    return () => {
      isFocused = false;
    };
  }, [load]),
);

const historyItems = useMemo(
  () =>
    items
      .filter((item) =>
        ["completed", "cancelled"].includes(item.status),
      )
      .sort(
        (a, b) =>
          new Date(b.activity_at || b.created_at || 0).getTime() -
          new Date(a.activity_at || a.created_at || 0).getTime(),
      ),
  [items],
);

  const groupedHistory = useMemo(() => {
    const groups = new Map<string, Errand[]>();
    for (const item of historyItems) {
      const key = monthKey(item.activity_at || item.created_at);
      groups.set(key, [...(groups.get(key) || []), item]);
    }
    return Array.from(groups.entries());
  }, [historyItems]);

  const sections = useMemo(
  () =>
    groupedHistory.map(([key, data]) => ({
      key,
      title: monthLabel(key),
      data,
    })),
  [groupedHistory],
);

  return (
    <SafeAreaView
  style={{
    flex: 1,
    backgroundColor: colors.surface,
  }}
>
 <StatusBar
  animated
  style={isDark ? "light" : "dark"}
/>
<SectionList
  style={{
    flex: 1,
    backgroundColor: colors.surface,
  }}
  contentContainerStyle={{
    flexGrow: 1,
    backgroundColor: colors.surface,
    padding: spacing.lg,
    paddingBottom: spacing.xxxl,
  }}
  sections={sections}
  keyExtractor={(item) => item.id}
  stickySectionHeadersEnabled={false}
  showsVerticalScrollIndicator={false}
  initialNumToRender={8}
  maxToRenderPerBatch={8}
  windowSize={5}
  ListHeaderComponent={
    <View style={{ gap: spacing.lg }}>
      <View style={{ gap: 4 }}>
        <Text
          style={{
            color: colors.textMuted,
            fontSize: 10,
            fontWeight: "900",
            letterSpacing: 1,
          }}
        >
          YOUR SAMI ACTIVITY
        </Text>

        <Text
          style={{
            color: colors.text,
            fontSize: 24,
            fontWeight: "900",
          }}
        >
          Activity
        </Text>
      </View>

      {error ? (
        <Text accessibilityRole="alert" style={common.error}>
          {error}
        </Text>
      ) : null}
    </View>
  }
  ListEmptyComponent={
    hasLoaded && sections.length === 0 && !error ? (
      <View
        style={[
          common.card,
          { alignItems: "center", paddingVertical: 30 },
        ]}
      >
        <Ionicons
          name="receipt-outline"
          size={34}
          color={colors.blue}
        />

        <Text
          style={{
            color: colors.text,
            fontSize: 18,
            fontWeight: "800",
          }}
        >
          No errands yet
        </Text>

        <Text
          style={{
            color: colors.textMuted,
            textAlign: "center",
            lineHeight: 20,
          }}
        >
          Completed and cancelled errands will appear here.
        </Text>

        <Pressable
          onPress={() => router.push("/(app)")}
          style={common.primaryButton}
        >
          <Text style={common.primaryButtonText}>
            Request an errand
          </Text>
        </Pressable>
      </View>
    ) : undefined
  }
  renderSectionHeader={({ section }) => (
    <Text
      style={{
        color: colors.text,
        fontSize: 20,
        fontWeight: "900",
        marginTop: spacing.lg,
        marginBottom: spacing.sm,
      }}
    >
      {section.title}
    </Text>
  )}
  renderItem={({ item, index, section }) => {
    const isLast = index === section.data.length - 1;

    return (
      <View
        style={{
          backgroundColor: colors.surface,
          paddingHorizontal: spacing.md,
          borderTopLeftRadius: index === 0 ? 18 : 0,
          borderTopRightRadius: index === 0 ? 18 : 0,
          borderBottomLeftRadius: isLast ? 18 : 0,
          borderBottomRightRadius: isLast ? 18 : 0,
          overflow: "hidden",
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            "Open errand from " +
            (item.pickup_location || "pickup location")
          }
          onPress={() =>
            router.push({
              pathname: "/(app)/errand/[id]",
              params: { id: item.id },
            })
          }
          style={({ pressed }) => ({
            minHeight: 92,
            flexDirection: "row",
            alignItems: "center",
            gap: 13,
            paddingVertical: 12,
            borderBottomWidth: isLast ? 0 : 1,
            borderBottomColor: colors.border,
            opacity: pressed ? 0.68 : 1,
          })}
        >
          <View
            style={{
              width: 78,
              height: 78,
              borderRadius: 16,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: colors.mapBackground,
            }}
          >
            <Image
              source={historyImage(item)}
              resizeMode="contain"
              style={{ width: 68, height: 62 }}
            />
          </View>

          <View
            style={{
              flex: 1,
              minWidth: 0,
              gap: 5,
            }}
          >
            <Text
              numberOfLines={2}
              style={{
                color: colors.text,
                fontSize: 15,
                fontWeight: "700",
                lineHeight: 20,
              }}
            >
              {item.pickup_location || "Pickup location unavailable"}
            </Text>

            <Text
              style={{
                color: colors.textMuted,
                fontSize: 12,
              }}
            >
              {displayDate(item.activity_at || item.created_at)}
              {item.status === "cancelled" ? " · Cancelled" : ""}
            </Text>
          </View>

          <Text
            numberOfLines={1}
            style={{
              color: colors.textMuted,
              fontSize: 13,
              fontWeight: "600",
              marginLeft: 3,
            }}
          >
            KES{" "}
            {customerCharge(item).toLocaleString("en-KE", {
              maximumFractionDigits: 2,
            })}
          </Text>
        </Pressable>
      </View>
    );
  }}
  renderSectionFooter={() => (
    <View style={{ height: spacing.md }} />
  )}
/>
    </SafeAreaView>
  );
}

