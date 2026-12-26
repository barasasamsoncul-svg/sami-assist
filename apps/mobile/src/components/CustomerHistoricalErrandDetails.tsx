import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";

import { apiRequest } from "@/api";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import * as SecureStore from "expo-secure-store";
import { useSaMiTheme } from "@/theme";
import CustomerErrandRouteOverview, {
  type HistoricalMapPoint,
  type HistoricalMapStop,
} from "@/components/CustomerErrandRouteOverview";

type PaymentRecord = {
  id: string;
  record_type: string;
  amount: number | string;
  currency?: string | null;
  method: string;
  reference?: string | null;
  status: string;
  notes?: string | null;
  created_at: string;
};

type ErrandEvent = {
  id: string;
  event_type: string;
  from_status?: string | null;
  to_status?: string | null;
  note?: string | null;
  created_at: string;
  metadata?: Record<string, unknown> | string | null;
};

type HistoricalErrand = {
  id: string;
  title: string;
  description?: string | null;
  category: string;
  status: string;
  runner_name?: string | null;
  provider_name?: string | null;
  created_at?: string | null;
  pickup_location?: string | null;
  destination_location?: string | null;
  pickup_latitude?: number | string | null;
  pickup_longitude?: number | string | null;
  destination_latitude?: number | string | null;
  destination_longitude?: number | string | null;
  route_stops?: unknown;
  route_distance_meters?: number | string | null;
  route_duration_seconds?: number | string | null;
  transport_type?: string | null;
  transport_fare_amount?: number | string | null;
  discount_amount?: number | string | null;
  service_fee_amount?: number | string | null;
  service_payment_method?: string | null;
  payment_status?: string | null;
  item_budget_amount?: number | string | null;
  cancellation_reason?: string | null;
};

type RatingReason = { id: string; label: string; sort_order: number };
type RatingResponse = {
  canRate: boolean;
  alreadyRated: boolean;
  rating: { score: number; reason: string | null; comment: string | null } | null;
  reasons: RatingReason[];
  paymentConfirmed: boolean;
  customerStatus: string;
  runnerStatus: string;
};

type Props = {
  errand: HistoricalErrand;
  events: ErrandEvent[];
  payments: PaymentRecord[];
};

const asNumber = (value: string | number | null | undefined): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

function parseStops(value: unknown): HistoricalMapStop[] {
  let input = value;
  if (typeof input === "string") {
    try { input = JSON.parse(input); } catch { return []; }
  }
  if (!Array.isArray(input)) return [];
  return input.flatMap((entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const row = entry as Record<string, unknown>;
    const label = typeof row.label === "string" ? row.label.trim() : "";
    const lat = asNumber((row.latitude ?? row.lat) as number | string | null);
    const lng = asNumber((row.longitude ?? row.lng) as number | string | null);
    if (!label || lat === null || lng === null) return [];
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return [];
    return [{ label, lat, lng }];
  });
}

function formatAmount(value: number | string | null | undefined): string {
  return "KES " + (Number(value || 0)).toLocaleString("en-KE", { maximumFractionDigits: 2 });
}

function formatTime(value?: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleTimeString("en-KE", { hour: "numeric", minute: "2-digit" })
    : null;
}

function findEventTime(events: ErrandEvent[], pattern: RegExp): string | null {
  const event = events.find((item) => pattern.test((item.event_type || "") + " " + (item.note || "")));
  return event ? formatTime(event.created_at) : null;
}

function findStopTime(events: ErrandEvent[], label: string): string | null {
  const needle = label.toLocaleLowerCase();
  const event = events.find((item) => {
    const content = ((item.event_type || "") + " " + (item.note || "")).toLocaleLowerCase();
    return (content.includes("stop") || content.includes("route")) && content.includes(needle);
  });
  return event ? formatTime(event.created_at) : null;
}

function transportLabel(value?: string | null): string {
  const labels: Record<string, string> = {
    bicycle: "Bicycle",
    motorbike: "Motorbike",
    vehicle: "Vehicle",
  };
  return value ? labels[value] || value.replaceAll("_", " ") : "SaMi Errand";
}

export default function CustomerHistoricalErrandDetails({ errand, events, payments }: Props) {
  const { colors, spacing } = useSaMiTheme();
  const [ratingData, setRatingData] = useState<RatingResponse | null>(null);
  const [ratingSubmitting, setRatingSubmitting] = useState(false);
  const [ratingScore, setRatingScore] = useState(0);
  const [reasonId, setReasonId] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const [ratingError, setRatingError] = useState("");
  const [receiptBusy, setReceiptBusy] = useState(false);

  const pickup = useMemo<HistoricalMapPoint | null>(() => {
    const lat = asNumber(errand.pickup_latitude);
    const lng = asNumber(errand.pickup_longitude);
    return lat === null || lng === null ? null : { lat, lng };
  }, [errand.pickup_latitude, errand.pickup_longitude]);

  const destination = useMemo<HistoricalMapPoint | null>(() => {
    const lat = asNumber(errand.destination_latitude);
    const lng = asNumber(errand.destination_longitude);
    return lat === null || lng === null ? null : { lat, lng };
  }, [errand.destination_latitude, errand.destination_longitude]);

  const stops = useMemo(() => parseStops(errand.route_stops), [errand.route_stops]);

  const loadRating = useCallback(async () => {
    if (errand.status !== "completed") return;
    try {
      const result = await apiRequest<RatingResponse>(
        "/api/customer/errands/" + encodeURIComponent(errand.id) + "/rating",
      );
      setRatingData(result);
      setRatingError("");
    } catch (cause) {
      setRatingData(null);
      setRatingError(cause instanceof Error ? cause.message : "Rating details could not be loaded.");
    }
  }, [errand.id, errand.status]);

  useEffect(() => { void loadRating(); }, [loadRating]);

  const ratingVisible = Boolean(
    errand.status === "completed" &&
    ratingData?.canRate &&
    !ratingData.alreadyRated,
  );

  const submitRating = useCallback(async () => {
    if (!ratingVisible || ratingScore < 1 || ratingSubmitting) return;
    if (ratingScore < 3 && !reasonId) {
      setRatingError("Choose a reason for ratings below 3 stars.");
      return;
    }

    setRatingSubmitting(true);
    setRatingError("");
    try {
      await apiRequest(
        "/api/customer/errands/" + encodeURIComponent(errand.id) + "/rating",
        {
          method: "POST",
          body: {
            score: ratingScore,
            reasonId: ratingScore < 3 ? reasonId : null,
            comment: comment.trim(),
          },
        },
      );
      setRatingData((previous) => previous ? {
        ...previous,
        canRate: false,
        alreadyRated: true,
        rating: {
          score: ratingScore,
          reason: ratingData?.reasons.find((reason) => reason.id === reasonId)?.label ?? null,
          comment: comment.trim() || null,
        },
      } : previous);
      setComment("");
      setReasonId(null);
    } catch (cause) {
      setRatingError(cause instanceof Error ? cause.message : "Your rating could not be saved.");
      await loadRating();
    } finally {
      setRatingSubmitting(false);
    }
  }, [errand.id, loadRating, ratingData, ratingScore, ratingVisible, ratingSubmitting, reasonId, comment]);

  const servicePayments = useMemo(
    () => payments.filter((item) =>
      item.record_type === "service_payment" &&
      ["recorded", "reconciled"].includes(item.status),
    ),
    [payments],
  );
  const refunds = useMemo(
    () => payments.filter((item) =>
      item.record_type === "refund" &&
      ["recorded", "reconciled"].includes(item.status),
    ),
    [payments],
  );
  const serviceFee = Number(errand.service_fee_amount || 0);
  const fare = asNumber(errand.transport_fare_amount);
  const discount = asNumber(errand.discount_amount);
  const method = errand.service_payment_method === "in_app" ? "M-Pesa" :
    errand.service_payment_method === "cash" ? "Cash" : servicePayments[0]?.method || "Not recorded";
  const cashRecorded = servicePayments
    .filter((item) => item.method.toLowerCase() === "cash")
    .reduce((total, item) => total + Number(item.amount || 0), 0);
  const recordedServicePayments = servicePayments.reduce((total, item) => total + Number(item.amount || 0), 0);
  const receiptAvailable = servicePayments.length > 0 && errand.status === "completed";

  const terminalEvent = [...events].reverse().find((event) =>
    event.to_status === errand.status ||
    (errand.status === "completed" && /(errand_completed|completion_confirmed|completion_accepted)/i.test(event.event_type || "")) ||
    (errand.status === "cancelled" && /cancel/i.test(event.event_type || "")),
  );
  const activityAt = terminalEvent?.created_at || errand.created_at;

  const pickupTime = findEventTime(
    events,
    /(pickup.*(arriv|verif|complete|start)|((arriv|verif|complete).*pickup))/i,
  );
  const deliveryTime = findEventTime(
    events,
    /(delivery.*(arriv|complete)|drop.?off.*(arriv|complete)|(arriv|complete).*destination)/i,
  ) ?? (errand.status === "completed" ? formatTime(terminalEvent?.created_at) : null);

  const distanceMeters = asNumber(errand.route_distance_meters);
  const durationSeconds = asNumber(errand.route_duration_seconds);
  const distanceLabel = distanceMeters !== null && distanceMeters > 0
    ? (distanceMeters >= 1000 ? (distanceMeters / 1000).toFixed(1) + " km" : Math.round(distanceMeters) + " m") +
      (durationSeconds !== null && durationSeconds > 0 ? ", " + Math.max(1, Math.round(durationSeconds / 60)) + " min" : "")
    : durationSeconds !== null && durationSeconds > 0
      ? Math.max(1, Math.round(durationSeconds / 60)) + " min"
      : null;

  const rebook = () => {
    const category = errand.category === "shopping" ? "shopping" : "pickup_delivery";
    const params: Record<string, string> = {
      category,
      title: errand.title || "",
      description: errand.description || errand.title || "",
    };
    if (pickup) {
      params.pickupLat = String(pickup.lat);
      params.pickupLng = String(pickup.lng);
    }
    router.push({ pathname: "/(app)/request", params } as never);
  };

  const getHelp = () => {
    router.push({
      pathname: "/(app)/account/support",
      params: { errandId: errand.id },
    } as never);
  };

  const resendReceipt = async () => {
    if (!receiptAvailable || receiptBusy) return;
    setReceiptBusy(true);
    try {
      const result = await apiRequest<{ message?: string }>(
        `/api/customer/errands/${encodeURIComponent(errand.id)}/receipt`,
        { method: "POST" },
      );
      Alert.alert("Receipt email", result.message || "Your PDF receipt has been queued for email.");
    } catch (cause) {
      Alert.alert("Receipt email", cause instanceof Error ? cause.message : "The receipt email could not be queued.");
    } finally {
      setReceiptBusy(false);
    }
  };

  const downloadReceipt = async () => {
    if (!receiptAvailable || receiptBusy) return;
    setReceiptBusy(true);
    try {
      let base = process.env.EXPO_PUBLIC_SAMI_API_URL?.trim() || "";
      while (base.endsWith("/")) base = base.slice(0, -1);
      const token = await SecureStore.getItemAsync("sami_errands_access_token");
      if (!base || !token || !FileSystem.documentDirectory) {
        throw new Error("Your SaMi session or download storage is unavailable.");
      }
      const filename = `SaMi-${errand.id}-receipt.pdf`;
      const target = FileSystem.documentDirectory + filename;
      const downloaded = await FileSystem.downloadAsync(
        `${base}/api/customer/errands/${encodeURIComponent(errand.id)}/receipt`,
        target,
        { headers: { Authorization: `Bearer ${token}`, "x-sami-client": "native", Accept: "application/pdf" } },
      );
      if (downloaded.status !== 200) throw new Error("The receipt PDF could not be downloaded.");
      await Sharing.shareAsync(downloaded.uri, { mimeType: "application/pdf", dialogTitle: "Save SaMi receipt" });
    } catch (cause) {
      Alert.alert("Download receipt", cause instanceof Error ? cause.message : "The receipt PDF could not be downloaded.");
    } finally {
      setReceiptBusy(false);
    }
  };

  const openReceiptActions = () => {
    Alert.alert("SaMi receipt", "Choose what to do with your complete PDF receipt.", [
      { text: "Resend receipt", onPress: () => void resendReceipt() },
      { text: "Download receipt", onPress: () => void downloadReceipt() },
      { text: "Cancel", style: "cancel" },
    ]);
  };

  const timeline = [
    { key: "pickup", title: errand.pickup_location || "Pickup location", time: pickupTime, icon: "location" as const },
    ...stops.map((stop, index) => ({
      key: "stop-" + index,
      title: stop.label,
      time: findStopTime(events, stop.label),
      icon: "flag" as const,
    })),
    { key: "destination", title: errand.destination_location || "Destination", time: deliveryTime, icon: "flag" as const },
  ];

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.paper }}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: spacing.xl }}
      >
        <View style={{ minHeight: 82, backgroundColor: colors.surface, flexDirection: "row", alignItems: "center", paddingHorizontal: spacing.lg, gap: spacing.md }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Go back"
            onPress={() => router.back()}
            style={{ width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" }}
          >
            <Ionicons name="close" size={25} color={colors.text} />
          </Pressable>
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={{ color: colors.text, fontSize: 18, fontWeight: "900" }}>
              {(errand.runner_name || errand.provider_name)
                ? "Errand with " + (errand.runner_name || errand.provider_name)
                : "Errand details"}
            </Text>
            <Text style={{ color: colors.textMuted, fontSize: 12 }}>
              {activityAt ? new Date(activityAt).toLocaleDateString("en-KE", { weekday: "short", day: "numeric", month: "short" }) : transportLabel(errand.transport_type)}
            </Text>
          </View>
          <View style={{ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: colors.blueSoft }}>
            <Ionicons name="person" size={23} color={colors.blue} />
          </View>
        </View>

        <View style={{ backgroundColor: colors.surface, paddingHorizontal: spacing.lg, paddingBottom: spacing.xl, gap: spacing.lg, borderBottomLeftRadius: 20, borderBottomRightRadius: 20 }}>
          <CustomerErrandRouteOverview
            pickup={pickup}
            destination={destination}
            stops={stops}
            distanceLabel={distanceLabel}
            height={220}
          />

          {ratingVisible ? (
            <View style={{ borderRadius: 16, backgroundColor: colors.blueSoft, padding: spacing.lg, alignItems: "center", gap: spacing.sm }}>
              <Text style={{ color: colors.text, fontSize: 18, fontWeight: "900" }}>How was your errand?</Text>
              <View accessibilityRole="radiogroup" style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5 }}>
                {[1, 2, 3, 4, 5].map((value) => (
                  <Pressable
                    key={value}
                    accessibilityRole="radio"
                    accessibilityLabel={value + " out of 5 stars"}
                    accessibilityState={{ selected: ratingScore === value }}
                    disabled={ratingSubmitting}
                    onPress={() => { setRatingScore(value); setReasonId(null); setRatingError(""); }}
                    style={{ padding: 3 }}
                  >
                    <Ionicons name={value <= ratingScore ? "star" : "star-outline"} size={40} color={value <= ratingScore ? colors.amber : colors.muted} />
                  </Pressable>
                ))}
              </View>
              {ratingScore > 0 && ratingScore < 3 ? (
                <View style={{ width: "100%", gap: spacing.sm }}>
                  <Text style={{ color: colors.text, fontSize: 12, fontWeight: "800" }}>Choose a reason for the low rating. You can add a comment below.</Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 7 }}>
                    {(ratingData?.reasons || []).map((reason) => {
                      const selected = reasonId === reason.id;
                      return (
                        <Pressable
                          key={reason.id}
                          accessibilityRole="radio"
                          accessibilityState={{ checked: selected }}
                          onPress={() => setReasonId(selected ? null : reason.id)}
                          style={{ paddingHorizontal: 11, paddingVertical: 8, borderRadius: 20, borderWidth: 1, borderColor: selected ? colors.blue : colors.border, backgroundColor: selected ? colors.surface : "transparent" }}
                        >
                          <Text style={{ color: colors.text, fontSize: 11, fontWeight: "700" }}>{reason.label}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ) : null}
              <TextInput
                value={comment}
                onChangeText={setComment}
                editable={!ratingSubmitting}
                multiline
                maxLength={1200}
                placeholder={"Leave a comment (optional)"}
                placeholderTextColor={colors.textMuted}
                textAlignVertical="top"
                style={{ width: "100%", minHeight: 72, borderRadius: 12, padding: spacing.md, color: colors.text, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}
              />
              {ratingError ? <Text accessibilityRole="alert" style={{ width: "100%", color: colors.red, fontSize: 12 }}>{ratingError}</Text> : null}
              <Pressable
                accessibilityRole="button"
                disabled={ratingScore < 1 || ratingSubmitting}
                onPress={() => void submitRating()}
                style={{ width: "100%", minHeight: 48, borderRadius: 25, alignItems: "center", justifyContent: "center", backgroundColor: colors.green, opacity: ratingScore < 1 || ratingSubmitting ? 0.55 : 1 }}
              >
                {ratingSubmitting ? <ActivityIndicator color="#FFFFFF" /> : <Text style={{ color: "#FFFFFF", fontWeight: "900", fontSize: 14 }}>Submit rating</Text>}
              </Pressable>
            </View>
          ) : null}

          <View style={{ gap: spacing.md }}>
            {timeline.map((item, index) => (
              <View key={item.key} style={{ flexDirection: "row", gap: 13, minHeight: index === timeline.length - 1 ? 46 : 62 }}>
                <View style={{ width: 24, alignItems: "center" }}>
                  <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: index === 0 ? colors.green : index === timeline.length - 1 ? colors.navy : colors.amber, alignItems: "center", justifyContent: "center" }}>
                    <Ionicons name={item.icon} size={12} color="#FFFFFF" />
                  </View>
                  {index < timeline.length - 1 ? <View style={{ width: 2, flex: 1, minHeight: 27, backgroundColor: colors.green }} /> : null}
                </View>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={{ color: colors.text, fontSize: 14, fontWeight: "700" }}>{item.title}</Text>
                  {item.time ? <Text style={{ color: colors.textMuted, fontSize: 12 }}>{item.time}</Text> : null}
                </View>
              </View>
            ))}
          </View>

          <Text style={{ color: colors.textMuted, fontSize: 12, lineHeight: 18 }}>
            {transportLabel(errand.transport_type)} · {errand.category.replaceAll("_", " ")}
          </Text>

          <Pressable onPress={rebook} style={{ minHeight: 52, borderRadius: 28, alignItems: "center", justifyContent: "center", backgroundColor: colors.green }}>
            <Text style={{ color: "#FFFFFF", fontSize: 14, fontWeight: "900" }}>Rebook</Text>
          </Pressable>
          <Pressable onPress={getHelp} style={{ minHeight: 52, borderRadius: 28, alignItems: "center", justifyContent: "center", backgroundColor: colors.blueSoft }}>
            <Text style={{ color: colors.text, fontSize: 14, fontWeight: "900" }}>Get help with errand</Text>
          </Pressable>
        </View>

        <View style={{ marginTop: spacing.md, backgroundColor: colors.surface, borderRadius: 18, padding: spacing.lg, gap: spacing.lg }}>
          <Text style={{ color: colors.text, fontSize: 18, fontWeight: "900" }}>Payment</Text>
          <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
            <Text style={{ color: colors.text, fontSize: 14, flex: 1 }}>Fare · {transportLabel(errand.transport_type)}</Text>
            <Text style={{ color: colors.text, fontSize: 14, fontWeight: "700" }}>{formatAmount(fare ?? serviceFee)}</Text>
          </View>
          {discount !== null && discount > 0 ? (
            <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
              <Text style={{ color: colors.blue, fontSize: 14 }}>Discount</Text>
              <Text style={{ color: colors.blue, fontSize: 14 }}>-{formatAmount(discount)}</Text>
            </View>
          ) : null}
          <View style={{ height: 1, backgroundColor: colors.border }} />
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Text style={{ color: colors.text, fontSize: 17, fontWeight: "900" }}>Total</Text>
            <Text style={{ color: colors.text, fontSize: 19, fontWeight: "900" }}>{formatAmount(serviceFee)}</Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingTop: spacing.sm }}>
            <Ionicons name="cash" size={23} color={colors.green} />
            <Text style={{ flex: 1, color: colors.text, fontSize: 14 }}>{method}</Text>
            <View style={{ alignItems: "flex-end", gap: 3 }}>
              <Text style={{ color: colors.text, fontSize: 14, fontWeight: "800" }}>
                {errand.service_payment_method === "cash"
                  ? formatAmount(Math.min(cashRecorded, serviceFee || cashRecorded))
                  : formatAmount(recordedServicePayments || serviceFee)}
              </Text>
              <Text style={{ color: colors.textMuted, fontSize: 10 }}>
                {errand.service_payment_method === "cash"
                  ? (serviceFee <= 0 ? "No cash due" : cashRecorded + 0.01 >= serviceFee ? "Cash recorded" : "Cash collection not recorded")
                  : (errand.payment_status === "paid" ? "Payment confirmed" : "Payment pending")}
              </Text>
            </View>
          </View>
          {refunds.map((item) => (
            <View key={item.id} style={{ flexDirection: "row", justifyContent: "space-between" }}>
              <Text style={{ color: colors.red, fontSize: 13 }}>Refund recorded</Text>
              <Text style={{ color: colors.red, fontSize: 13 }}>-{formatAmount(item.amount)}</Text>
            </View>
          ))}
          {errand.item_budget_amount !== null && errand.item_budget_amount !== undefined ? (
            <Text style={{ color: colors.textMuted, fontSize: 11 }}>
              Goods budget is separate: {formatAmount(errand.item_budget_amount)}.
            </Text>
          ) : null}
          {receiptAvailable ? (
            <Pressable
              accessibilityRole="button"
              disabled={receiptBusy}
              onPress={openReceiptActions}
              style={{ minHeight: 50, borderRadius: 26, alignItems: "center", justifyContent: "center", backgroundColor: colors.blueSoft, opacity: receiptBusy ? 0.6 : 1 }}
            >
              {receiptBusy ? <ActivityIndicator color={colors.blue} /> : <Text style={{ color: colors.text, fontSize: 14, fontWeight: "900" }}>Get receipt</Text>}
            </Pressable>
          ) : null}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
