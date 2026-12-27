import { useCallback, useMemo, useState } from "react";
import { Ionicons } from "@expo/vector-icons";
import {
  ActivityIndicator,
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  View,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import { router, useFocusEffect } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { dispatchGet, dispatchPost } from "@/api";
import { useSaMiTheme } from "@/theme";

type User = { id: string; role: "customer" | "provider" | "admin" };
type Errand = {
  id: string;
  public_code: string;
  title: string;
  category: string;
  description?: string;
  status: string;
  customer_name?: string;
  provider_name?: string | null;
  provider_id?: string | null;
  service_fee_amount?: string | number | null;
  pickup_location?: string | null;
  destination_location?: string | null;
  service_payment_method?: string | null;
  payment_status?: string | null;
  created_at?: string | null;
  activity_at?: string | null;
  customer_charge_amount?: string | number | null;
  customer_payment_count?: string | number | null;
  transport_type?: string | null;
  runner_name?: string | null;
};

const readableStatus = (status: string) => status.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());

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
  const [user, setUser] = useState<User | null>(null);
  const [items, setItems] = useState<Errand[]>([]);
  const [busy, setBusy] = useState(true);
  const [workingId, setWorkingId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [filter, setFilter] = useState<"all" | "active" | "completed" | "cancelled">("all");

  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await Promise.all([
        dispatchGet<{ user: User }>("me"),
        dispatchGet<{ errands: Errand[] }>("errands"),
      ]);
      setUser(result[0].user);
      setItems(result[1].errands || []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load errands.");
    } finally {
      setBusy(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const historyItems = useMemo(
    () => items
      .filter((item) => ["completed", "cancelled"].includes(item.status))
      .sort((a, b) => new Date(b.activity_at || b.created_at || 0).getTime() - new Date(a.activity_at || a.created_at || 0).getTime()),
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

  const visibleItems = items.filter((item) => {
    if (filter === "completed") return item.status === "completed";
    if (filter === "cancelled") return item.status === "cancelled";
    if (filter === "active") return !["completed", "cancelled"].includes(item.status);
    return true;
  });

  async function accept(item: Errand) {
    setWorkingId(item.id);
    setError("");
    setNotice("");
    try {
      await dispatchPost("errandAction", { id: item.id, errandAction: "accept" });
      router.push({ pathname: "/(app)/errand/[id]", params: { id: item.id } });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The errand could not be accepted.");
    } finally {
      setWorkingId("");
    }
  }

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
<ScrollView
  style={{
    flex: 1,
    backgroundColor: colors.surface,
  }}
contentContainerStyle={{
  flexGrow: 1,
  backgroundColor: colors.surface,
  padding: spacing.lg,
  gap: spacing.lg,
  paddingBottom: spacing.xxxl,
}}
  refreshControl={
    <RefreshControl
      refreshing={busy}
      onRefresh={load}
      tintColor={colors.blue}
    />
  }
>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.back()}
            style={{ width: 42, height: 42, borderRadius: 14, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center", borderColor: colors.border, borderWidth: 1 }}
          >
            <Ionicons name="chevron-back" size={21} color={colors.text} />
          </Pressable>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={{ color: colors.textMuted, fontSize: 10, fontWeight: "900", letterSpacing: 1 }}>
              {user?.role === "customer" ? "YOUR SAMI ACTIVITY" : user?.role === "provider" ? "PROVIDER WORKSPACE" : "SAMI OPERATIONS"}
            </Text>
            <Text style={{ color: colors.text, fontSize: 24, fontWeight: "900" }}>
              {user?.role === "customer" ? "Activity" : user?.role === "provider" ? "Available & assigned errands" : "Errand queue"}
            </Text>
          </View>
        </View>

        {notice ? <Text style={{ color: colors.success, backgroundColor: colors.successSoft, borderRadius: 12, padding: 12 }}>{notice}</Text> : null}
        {error ? <Text accessibilityRole="alert" style={common.error}>{error}</Text> : null}

        {user?.role === "customer" ? (
          <>
            {busy && items.length === 0 ? <ActivityIndicator color={colors.blue} /> : null}
            {!busy && historyItems.length === 0 && !error ? (
              <View style={[common.card, { alignItems: "center", paddingVertical: 30 }]}>
                <Ionicons name="receipt-outline" size={34} color={colors.blue} />
                <Text style={{ color: colors.text, fontSize: 18, fontWeight: "800" }}>No errands yet</Text>
                <Text style={{ color: colors.textMuted, textAlign: "center", lineHeight: 20 }}>
                  Completed and cancelled errands will appear here.
                </Text>
                <Pressable onPress={() => router.push("/(app)")} style={common.primaryButton}>
                  <Text style={common.primaryButtonText}>Request an errand</Text>
                </Pressable>
              </View>
            ) : null}
            {groupedHistory.map(([key, group]) => (
              <View key={key} style={{ gap: spacing.sm }}>
                <Text style={{ color: colors.text, fontSize: 20, fontWeight: "900", marginTop: spacing.sm }}>
                  {monthLabel(key)}
                </Text>
                <View style={{ backgroundColor: colors.surface, borderRadius: 18, paddingHorizontal: spacing.md }}>
                  {group.map((item, index) => (
                    <Pressable
                      key={item.id}
                      accessibilityRole="button"
                      accessibilityLabel={"Open errand from " + (item.pickup_location || "pickup location")}
                      onPress={() => router.push({ pathname: "/(app)/errand/[id]", params: { id: item.id } })}
                      style={({ pressed }) => ({
                        minHeight: 92,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 13,
                        paddingVertical: 12,
                        borderBottomWidth: index === group.length - 1 ? 0 : 1,
                        borderBottomColor: colors.border,
                        opacity: pressed ? 0.68 : 1,
                      })}
                    >
                      <View style={{ width: 78, height: 78, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: colors.mapBackground }}>
                        <Image source={historyImage(item)} resizeMode="contain" style={{ width: 68, height: 62 }} />
                      </View>
                      <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
                        <Text numberOfLines={2} style={{ color: colors.text, fontSize: 15, fontWeight: "700", lineHeight: 20 }}>
                          {item.pickup_location || "Pickup location unavailable"}
                        </Text>
                        <Text style={{ color: colors.textMuted, fontSize: 12 }}>
                          {displayDate(item.activity_at || item.created_at)}{item.status === "cancelled" ? " · Cancelled" : ""}
                        </Text>
                      </View>
                      <Text numberOfLines={1} style={{ color: colors.textMuted, fontSize: 13, fontWeight: "600", marginLeft: 3 }}>
                        KES {customerCharge(item).toLocaleString("en-KE", { maximumFractionDigits: 2 })}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            ))}
          </>
        ) : (
          <>
            <View style={{ gap: 10 }}>
              <Text style={{ color: colors.text, fontSize: 21, fontWeight: "900", letterSpacing: -0.4 }}>Your activity</Text>
              <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: 7, padding: 4, borderRadius: 15, backgroundColor: colors.mapBackground }}>
                {([
                  ["all", "All"],
                  ["active", "Active"],
                  ["completed", "Completed"],
                  ["cancelled", "Cancelled"],
                ] as const).map(([value, label]) => {
                  const selected = filter === value;
                  return (
                    <Pressable key={value} accessibilityRole="tab" accessibilityState={{ selected }} onPress={() => setFilter(value)} style={{ flex: 1, minHeight: 38, paddingHorizontal: 5, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: selected ? colors.surface : "transparent", borderWidth: selected ? 1 : 0, borderColor: selected ? colors.border : "transparent" }}>
                      <Text numberOfLines={1} style={{ color: selected ? colors.text : colors.textMuted, fontSize: 11, fontWeight: selected ? "900" : "700" }}>{label}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <Text style={{ color: colors.textMuted, fontSize: 12 }}>{visibleItems.length} {visibleItems.length === 1 ? "errand" : "errands"}</Text>
            </View>
            {busy && items.length === 0 ? <ActivityIndicator color={colors.blue} /> : null}
            {!busy && visibleItems.length === 0 && !error ? (
              <View style={[common.card, { alignItems: "center", paddingVertical: 30 }]}>
                <Ionicons name={items.length === 0 ? "receipt-outline" : "filter-outline"} size={34} color={colors.blue} />
                <Text style={{ color: colors.text, fontSize: 18, fontWeight: "800" }}>{items.length === 0 ? "No errands yet" : "Nothing in this view"}</Text>
                <Text style={{ color: colors.textMuted, textAlign: "center", lineHeight: 20 }}>{items.length === 0 ? "Available requests and assignments will appear here." : "Try another filter to find the errand you are looking for."}</Text>
              </View>
            ) : null}
            {visibleItems.map((item) => {
              const openForProvider = user?.role === "provider" && !item.provider_id && item.status === "requested";
              return (
                <View key={item.id} style={common.card}>
                  <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                    <View style={{ flex: 1, gap: 4 }}>
                      <Text style={{ color: colors.textMuted, fontSize: 11, fontWeight: "800", letterSpacing: 0.7 }}>{item.public_code}</Text>
                      <Text style={{ color: colors.text, fontSize: 17, lineHeight: 22, fontWeight: "800" }}>{item.title}</Text>
                      <Text style={{ color: colors.textMuted, fontSize: 13 }}>{item.category.replaceAll("_", " ")}</Text>
                    </View>
                    <View style={[common.pill, { backgroundColor: item.status === "completed" ? colors.successSoft : item.status === "disputed" ? colors.dangerSoft : colors.blueSoft }]}>
                      <Text style={{ fontSize: 11, fontWeight: "800", color: item.status === "disputed" ? colors.red : colors.blue }}>{readableStatus(item.status)}</Text>
                    </View>
                  </View>
                  {item.pickup_location || item.destination_location ? (
                    <Text style={{ color: colors.textMuted, fontSize: 13, lineHeight: 19 }}>
                      From: {item.pickup_location || "Not set"}{"\n"}To: {item.destination_location || "Not set"}
                    </Text>
                  ) : null}
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                    <View style={{ gap: 3 }}>
                      <Text style={{ color: colors.text, fontSize: 16, fontWeight: "900" }}>KES {Number(item.service_fee_amount || 0).toLocaleString("en-KE")}</Text>
                      <Text style={{ color: colors.textMuted, fontSize: 11 }}>SaMi service fee • goods paid separately</Text>
                    </View>
                    <Pressable onPress={() => router.push({ pathname: "/(app)/errand/[id]", params: { id: item.id } })} style={[common.secondaryButton, { minHeight: 42, paddingHorizontal: 12 }]}>
                      <Text style={common.secondaryButtonText}>Details</Text>
                    </Pressable>
                  </View>
                  {openForProvider ? (
                    <Pressable disabled={workingId === item.id} onPress={() => accept(item)} style={[common.primaryButton, workingId === item.id && { opacity: 0.65 }]}>
                      {workingId === item.id ? <ActivityIndicator color="#fff" /> : <Text style={common.primaryButtonText}>Accept errand</Text>}
                    </Pressable>
                  ) : null}
                </View>
              );
            })}
            {user?.role === "provider" ? <Text style={{ color: colors.textMuted, fontSize: 12, lineHeight: 18 }}>Location updates are shared only for an assigned errand while it is accepted or in progress and this screen is active.</Text> : null}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
