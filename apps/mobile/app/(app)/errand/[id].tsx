import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import MapView, {
  Marker,
  Polyline,
  PROVIDER_GOOGLE,
  type Region,
} from "react-native-maps";
import { Redirect, router, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import * as SecureStore from "expo-secure-store";

import { apiRequest, dispatchGet, locationGet } from "@/api";
import { useSaMiTheme } from "@/theme";
import { getCachedCustomerActivity, type CustomerActivityErrand } from "@/features/errands/customer-activity-cache";

const SESSION_KEY = "sami_errands_access_token";
const ACTIVE_STATUSES = new Set([
  "requested",
  "quoted",
  "assigned",
  "accepted",
  "in_progress",
  "completion_submitted",
]);
const NAIROBI_REGION: Region = {
  latitude: -1.286389,
  longitude: 36.817223,
  latitudeDelta: 0.035,
  longitudeDelta: 0.035,
};

type GeoPoint = { lat: number; lng: number };
type RouteStop = GeoPoint & { label: string };

type Errand = CustomerActivityErrand & {
  customer_id: string;
  customer_name?: string | null;
  runner_name?: string | null;
  provider_name?: string | null;
  pickup_latitude?: number | string | null;
  pickup_longitude?: number | string | null;
  destination_latitude?: number | string | null;
  destination_longitude?: number | string | null;
  route_stops?: unknown;
  route_distance_meters?: number | string | null;
  route_duration_seconds?: number | string | null;
  transport_fare_amount?: number | string | null;
  discount_amount?: number | string | null;
  item_budget_amount?: number | string | null;
  service_area?: string | null;
  completion_notes?: string | null;
  cancellation_reason?: string | null;
  updated_at?: string | null;
  completed_at?: string | null;
  cancelled_at?: string | null;
};

type ErrandEvent = {
  id: string;
  event_type: string;
  from_status?: string | null;
  to_status?: string | null;
  note?: string | null;
  created_at: string;
  actor_name?: string | null;
  metadata?: Record<string, unknown> | string | null;
};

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

type ErrandDetail = {
  errand: Errand;
  events: ErrandEvent[];
  messages?: Array<{
    id: string;
    sender_id: string;
    message: string;
    created_at: string;
    sender_name: string;
    sender_role: string;
  }>;
  ratings?: Array<{
    id: string;
    score: number;
    comment?: string | null;
    created_at: string;
    reviewer_name: string;
  }>;
  payments?: PaymentRecord[];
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

type RoadRouteResponse = {
  route?: { coordinates?: [number, number][] };
};

function toNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function validPoint(point: GeoPoint | null): point is GeoPoint {
  return Boolean(
    point &&
      Number.isFinite(point.lat) &&
      Number.isFinite(point.lng) &&
      point.lat >= -90 && point.lat <= 90 &&
      point.lng >= -180 && point.lng <= 180,
  );
}

function parseStops(value: unknown): RouteStop[] {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];

  return parsed.flatMap((item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const row = item as Record<string, unknown>;
    const label = typeof row.label === "string" ? row.label.trim() : "";
    const lat = toNumber((row.latitude ?? row.lat) as number | string | null);
    const lng = toNumber((row.longitude ?? row.lng) as number | string | null);
    if (!label || lat === null || lng === null) return [];
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return [];
    return [{ label, lat, lng }];
  });
}

function readable(value?: string | null): string {
  return (value || "").replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function amount(value: number | string | null | undefined): string {
  return "KES " + Number(value || 0).toLocaleString("en-KE", {
    maximumFractionDigits: 2,
  });
}

function dateLabel(value?: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return date.toLocaleDateString("en-KE", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

function timeLabel(value?: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleTimeString("en-KE", { hour: "numeric", minute: "2-digit" })
    : null;
}

function findEventTime(events: ErrandEvent[], pattern: RegExp): string | null {
  const event = events.find((item) =>
    pattern.test((item.event_type || "") + " " + (item.note || "")),
  );
  return event ? timeLabel(event.created_at) : null;
}

function findStopTime(events: ErrandEvent[], label: string): string | null {
  const target = label.toLocaleLowerCase();
  const event = events.find((item) => {
    const value = ((item.event_type || "") + " " + (item.note || "")).toLocaleLowerCase();
    return (value.includes("stop") || value.includes("route")) && value.includes(target);
  });
  return event ? timeLabel(event.created_at) : null;
}

function transportLabel(value?: string | null): string {
  const labels: Record<string, string> = {
    bicycle: "Bicycle",
    motorbike: "Motorbike",
    vehicle: "Vehicle",
  };
  return value ? labels[value] || readable(value) : "SaMi Errand";
}

function getTerminalEvent(events: ErrandEvent[], status: string): ErrandEvent | null {
  return [...events].reverse().find((event) =>
    event.to_status === status ||
    (status === "completed" && /(errand_completed|completion_confirmed|completion_accepted|customer_rated_runner)/i.test(event.event_type || "")) ||
    (status === "cancelled" && /cancel/i.test((event.event_type || "") + " " + (event.note || ""))),
  ) ?? null;
}

function getActivityDate(errand: Errand, events: ErrandEvent[]): string | null {
  const terminal = getTerminalEvent(events, errand.status);
  return terminal?.created_at ??
    (errand.status === "completed" ? errand.completed_at : errand.cancelled_at) ??
    errand.updated_at ??
    errand.activity_at ??
    errand.created_at ??
    null;
}

function getMapStyle(isDark: boolean, colors: ReturnType<typeof useSaMiTheme>["colors"]) {
  if (isDark) {
    return [
      { elementType: "geometry", stylers: [{ color: colors.paper }] },
      { elementType: "labels.text.fill", stylers: [{ color: colors.textMuted }] },
      { elementType: "labels.text.stroke", stylers: [{ color: colors.paper }] },
      { featureType: "road", elementType: "geometry", stylers: [{ color: colors.surfaceElevated }] },
      { featureType: "water", elementType: "geometry", stylers: [{ color: colors.mapBackground }] },
      { featureType: "poi", stylers: [{ visibility: "off" }] },
      { featureType: "transit", stylers: [{ visibility: "off" }] },
    ];
  }
  return [
    { elementType: "geometry", stylers: [{ color: colors.paper }] },
    { elementType: "labels.text.fill", stylers: [{ color: colors.textMuted }] },
    { elementType: "labels.text.stroke", stylers: [{ color: colors.paper }] },
    { featureType: "road", elementType: "geometry", stylers: [{ color: colors.surface }] },
    { featureType: "road", elementType: "geometry.stroke", stylers: [{ color: colors.border }] },
    { featureType: "water", elementType: "geometry", stylers: [{ color: colors.mapBackground }] },
    { featureType: "poi.park", elementType: "geometry", stylers: [{ color: colors.successSoft }] },
  ];
}

export default function ErrandDetailScreen() {
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const id = Array.isArray(params.id) ? params.id[0] || "" : params.id || "";
  const { colors, common, spacing, isDark, showOverlay } = useSaMiTheme();

  const cachedErrand = useMemo(() => {
    const cached = getCachedCustomerActivity()?.find((item) => item.id === id);
    return cached ? cached as unknown as Errand : null;
  }, [id]);

  const [detail, setDetail] = useState<ErrandDetail | null>(() =>
    cachedErrand
      ? { errand: cachedErrand, events: [], messages: [], ratings: [], payments: [] }
      : null,
  );
  const [detailReady, setDetailReady] = useState(Boolean(cachedErrand));
  const [detailError, setDetailError] = useState("");
  const [ratingData, setRatingData] = useState<RatingResponse | null>(null);
  const [ratingScore, setRatingScore] = useState(0);
  const [ratingReasonId, setRatingReasonId] = useState<string | null>(null);
  const [ratingComment, setRatingComment] = useState("");
  const [ratingSubmitting, setRatingSubmitting] = useState(false);
  const [ratingError, setRatingError] = useState("");
  const [receiptBusy, setReceiptBusy] = useState<"download" | "resend" | null>(null);
  const mapRef = useRef<MapView | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [routeCoordinates, setRouteCoordinates] = useState<[number, number][]>([]);

  const loadDetail = useCallback(async () => {
    if (!id) {
      setDetailError("The errand identifier is missing.");
      setDetailReady(true);
      return;
    }

    try {
      const result = await dispatchGet<ErrandDetail>("errandDetail", { id });
      if (!result?.errand) throw new Error("Errand details were not returned.");
      setDetail({
        ...result,
        events: Array.isArray(result.events) ? result.events : [],
        payments: Array.isArray(result.payments) ? result.payments : [],
        ratings: Array.isArray(result.ratings) ? result.ratings : [],
      });
      setDetailError("");
    } catch (cause) {
      if (!cachedErrand) {
        setDetailError(cause instanceof Error ? cause.message : "Errand details could not be loaded.");
      }
    } finally {
      setDetailReady(true);
    }
  }, [id, cachedErrand]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const errand = detail?.errand ?? cachedErrand;
  const events = detail?.events ?? [];
  const payments = detail?.payments ?? [];
  const isCancelled = errand?.status === "cancelled";
  const isCompleted = errand?.status === "completed";

  useEffect(() => {
    if (!isCompleted || !errand || ratingData) return;
    let active = true;
    apiRequest<RatingResponse>(`/api/customer/errands/${encodeURIComponent(errand.id)}/rating`)
      .then((result) => {
        if (active) setRatingData(result);
      })
      .catch(() => {
        // Rating information is supplementary; it must not delay errand details.
      });
    return () => {
      active = false;
    };
  }, [errand?.id, isCompleted, ratingData]);

  const pickup = useMemo<GeoPoint | null>(() => {
    const lat = toNumber(errand?.pickup_latitude);
    const lng = toNumber(errand?.pickup_longitude);
    return lat === null || lng === null ? null : { lat, lng };
  }, [errand?.pickup_latitude, errand?.pickup_longitude]);

  const destination = useMemo<GeoPoint | null>(() => {
    const lat = toNumber(errand?.destination_latitude);
    const lng = toNumber(errand?.destination_longitude);
    return lat === null || lng === null ? null : { lat, lng };
  }, [errand?.destination_latitude, errand?.destination_longitude]);

  const stops = useMemo(() => parseStops(errand?.route_stops), [errand?.route_stops]);
  const routePoints = useMemo(
    () => [
      ...(pickup ? [pickup] : []),
      ...stops.map(({ lat, lng }) => ({ lat, lng })),
      ...(destination ? [destination] : []),
    ],
    [pickup, destination, stops],
  );

  const initialRegion = useMemo<Region>(() => {
    const first = routePoints[0];
    return first
      ? { latitude: first.lat, longitude: first.lng, latitudeDelta: 0.035, longitudeDelta: 0.035 }
      : NAIROBI_REGION;
  }, [routePoints]);

  const customMapStyle = useMemo(() => getMapStyle(isDark, colors), [isDark, colors]);

  // The overview is a non-interactive, lite map. Cancelled errands never request
  // a road route and never draw a line. Completed errands use the saved endpoints
  // to draw the road-route overview without showing a route-loading indicator.
  useEffect(() => {
    let active = true;
    if (!isCompleted || routePoints.length < 2) {
      setRouteCoordinates([]);
      return () => {
        active = false;
      };
    }

    const loadRoadOverview = async () => {
      try {
        const legs = await Promise.all(
          routePoints.slice(1).map((point, index) => {
            const from = routePoints[index];
            return locationGet<RoadRouteResponse>({
              action: "route",
              fromLat: String(from.lat),
              fromLng: String(from.lng),
              toLat: String(point.lat),
              toLng: String(point.lng),
            });
          }),
        );
        const coordinates = legs.flatMap((leg, index) => {
          const part = leg.route?.coordinates ?? [];
          return index === 0 ? part : part.slice(1);
        });
        if (active) setRouteCoordinates(coordinates.length > 1 ? coordinates : []);
      } catch {
        if (active) setRouteCoordinates([]);
      }
    };

    void loadRoadOverview();
    return () => {
      active = false;
    };
  }, [isCompleted, routePoints]);

  useEffect(() => {
    if (!mapReady || !mapRef.current || routePoints.length === 0) return;
    const coordinates = routePoints.map((point) => ({
      latitude: point.lat,
      longitude: point.lng,
    }));
    if (coordinates.length > 1) {
      mapRef.current.fitToCoordinates(coordinates, {
        edgePadding: { top: 38, right: 38, bottom: 38, left: 38 },
        animated: false,
      });
    } else {
      mapRef.current.setCamera({ center: coordinates[0], zoom: 14 });
    }
  }, [mapReady, routePoints]);

  const terminalEvent = useMemo(
    () => errand ? getTerminalEvent(events, errand.status) : null,
    [errand?.status, events],
  );
  const activityDate = errand ? getActivityDate(errand, events) : null;
  const pickupTime = findEventTime(
    events,
    /(pickup.*(arriv|verif|complete|start)|((arriv|verif|complete).*pickup))/i,
  );
  const deliveryTime = findEventTime(
    events,
    /(delivery.*(arriv|complete)|drop.?off.*(arriv|complete)|(arriv|complete).*destination)/i,
  ) ?? (isCompleted ? timeLabel(terminalEvent?.created_at) : null);

  const servicePaymentRecords = useMemo(
    () => payments.filter((item) =>
      item.record_type === "service_payment" &&
      ["recorded", "reconciled"].includes(item.status),
    ),
    [payments],
  );
  const refundRecords = useMemo(
    () => payments.filter((item) =>
      item.record_type === "refund" &&
      ["recorded", "reconciled"].includes(item.status),
    ),
    [payments],
  );

  const fareAmount = isCancelled ? 0 : toNumber(errand?.transport_fare_amount);
  const discountAmount = isCancelled ? 0 : Math.max(0, toNumber(errand?.discount_amount) ?? 0);
  const serviceFeeAmount = isCancelled
    ? 0
    : Math.max(0, toNumber(errand?.service_fee_amount) ??
      (fareAmount !== null ? fareAmount - discountAmount : 0));
  const paymentMethod = isCancelled
    ? "No payment"
    : errand?.service_payment_method === "in_app"
      ? "M-Pesa"
      : errand?.service_payment_method === "cash"
        ? "Cash"
        : servicePaymentRecords[0]?.method || "Not recorded";
  const recordedPaymentAmount = servicePaymentRecords.reduce(
    (total, item) => total + Number(item.amount || 0),
    0,
  );
  const displayedPaymentAmount = isCancelled
    ? 0
    : recordedPaymentAmount > 0
      ? recordedPaymentAmount
      : errand?.payment_status === "paid"
        ? serviceFeeAmount
        : null;
  const goodsBudget = isCancelled ? 0 : toNumber(errand?.item_budget_amount);

  const ratingVisible = Boolean(
    isCompleted && ratingData?.canRate && !ratingData.alreadyRated,
  );
  const savedRating = ratingData?.alreadyRated ? ratingData.rating : null;

  const submitRating = useCallback(async () => {
    if (!errand || !ratingVisible || ratingScore < 1 || ratingSubmitting) return;
    if (ratingScore < 3 && !ratingReasonId) {
      setRatingError("Choose a reason for ratings below 3 stars.");
      return;
    }

    setRatingSubmitting(true);
    setRatingError("");
    try {
      const result = await apiRequest<{
        alreadyRated?: boolean;
        rating?: { score: number; reason: string | null; comment: string | null };
      }>(`/api/customer/errands/${encodeURIComponent(errand.id)}/rating`, {
        method: "POST",
        body: {
          score: ratingScore,
          reasonId: ratingScore < 3 ? ratingReasonId : null,
          comment: ratingComment.trim(),
        },
      });
      setRatingData((previous) => previous ? {
        ...previous,
        canRate: false,
        alreadyRated: true,
        rating: result.rating ?? {
          score: ratingScore,
          reason: previous.reasons.find((item) => item.id === ratingReasonId)?.label ?? null,
          comment: ratingComment.trim() || null,
        },
      } : previous);
      setRatingComment("");
      setRatingReasonId(null);
    } catch (cause) {
      setRatingError(cause instanceof Error ? cause.message : "Your rating could not be saved.");
    } finally {
      setRatingSubmitting(false);
    }
  }, [errand, ratingVisible, ratingScore, ratingSubmitting, ratingReasonId, ratingComment]);

  const rebook = useCallback(() => {
    if (!errand || !validPoint(pickup) || !validPoint(destination)) {
      showOverlay({
        type: "warning",
        title: "Route information unavailable",
        message: "This errand does not have both saved pickup and destination coordinates. The route cannot be restored automatically.",
      });
      return;
    }

    const savedDirection = /request type:\s*(send|receive)/i.exec(errand.description || "")?.[1]?.toLowerCase();
    const routeMode = errand.category === "shopping"
      ? "receive"
      : savedDirection === "receive"
        ? "receive"
        : "send";

    router.push({
      pathname: "/(app)/services/route",
      params: {
        mode: routeMode,
        category: errand.category === "shopping" ? "shopping" : "pickup_delivery",
        rebookPrefill: "1",
        pickupLat: String(pickup.lat),
        pickupLng: String(pickup.lng),
        pickupLabel: errand.pickup_location || "Pickup location",
        deliveryLat: String(destination.lat),
        deliveryLng: String(destination.lng),
        deliveryLabel: errand.destination_location || "Drop-off location",
        routeStops: JSON.stringify(stops.map((stop) => ({
          label: stop.label,
          latitude: stop.lat,
          longitude: stop.lng,
        }))),
        title: errand.title || "",
        description: errand.description || "",
      },
    } as never);
  }, [errand, pickup, destination, stops, showOverlay]);

  const getHelp = useCallback(() => {
    if (!errand) return;
    router.push({
      pathname: "/(app)/account/support",
      params: { errandId: errand.id },
    });
  }, [errand]);

  const showReceiptOptions = useCallback(() => {
    if (!errand || !isCompleted || receiptBusy) return;
    showOverlay({
      type: "info",
      title: "SaMi receipt",
      message: "Choose what you would like to do with your PDF receipt.",
      primaryAction: {
        label: "Download receipt",
        onClick: () => void downloadReceipt(),
      },
      secondaryAction: {
        label: "Resend by email",
        onClick: () => void resendReceipt(),
      },
    });
  }, [errand, isCompleted, receiptBusy, showOverlay]);

  async function downloadReceipt() {
    if (!errand || receiptBusy) return;
    setReceiptBusy("download");
    try {
      const base = (process.env.EXPO_PUBLIC_SAMI_API_URL || "").trim().replace(/\/+$/, "");
      const token = await SecureStore.getItemAsync(SESSION_KEY);
      if (!base || !token || !FileSystem.documentDirectory) {
        throw new Error("Your SaMi session or receipt storage is unavailable.");
      }
      const uri = FileSystem.documentDirectory + `SaMi-${errand.id}-receipt.pdf`;
      const response = await FileSystem.downloadAsync(
        `${base}/api/customer/errands/${encodeURIComponent(errand.id)}/receipt`,
        uri,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            "x-sami-client": "native",
            Accept: "application/pdf",
          },
        },
      );
      if (response.status !== 200) {
        throw new Error("The receipt PDF could not be downloaded.");
      }
      await Sharing.shareAsync(response.uri, {
        mimeType: "application/pdf",
        dialogTitle: "SaMi receipt",
      });
      showOverlay({
        type: "success",
        title: "Receipt ready",
        message: "Your PDF receipt has been downloaded and is ready to save or share.",
      });
    } catch (cause) {
      showOverlay({
        type: "error",
        title: "Receipt download failed",
        message: cause instanceof Error ? cause.message : "The receipt could not be downloaded.",
      });
    } finally {
      setReceiptBusy(null);
    }
  }

  async function resendReceipt() {
    if (!errand || receiptBusy) return;
    setReceiptBusy("resend");
    try {
      const result = await apiRequest<{ message?: string }>(
        `/api/customer/errands/${encodeURIComponent(errand.id)}/receipt`,
        { method: "POST" },
      );
      showOverlay({
        type: "success",
        title: "Receipt email requested",
        message: result.message || "Your receipt is being emailed to your registered SaMi email address.",
      });
    } catch (cause) {
      showOverlay({
        type: "error",
        title: "Could not resend receipt",
        message: cause instanceof Error ? cause.message : "The receipt email could not be queued.",
      });
    } finally {
      setReceiptBusy(null);
    }
  }

  if (errand && ACTIVE_STATUSES.has(errand.status)) {
    return (
      <Redirect
        href={{
          pathname: "/(app)/errand/[id]/tracking",
          params: { id },
        } as never}
      />
    );
  }

  const terminalDateLabel = dateLabel(activityDate);
  const timeline = [
    {
      key: "pickup",
      title: errand?.pickup_location || "Pickup location",
      time: pickupTime,
      icon: "location" as const,
    },
    ...stops.map((stop, index) => ({
      key: `stop-${index}`,
      title: stop.label,
      time: findStopTime(events, stop.label),
      icon: "flag" as const,
    })),
    {
      key: "destination",
      title: errand?.destination_location || "Destination",
      time: deliveryTime,
      icon: "flag" as const,
    },
  ];
  const mapLine = isCompleted
    ? routeCoordinates.map(([lat, lng]) => ({ latitude: lat, longitude: lng }))
    : [];
  const routeDistance = toNumber(errand?.route_distance_meters);
  const routeDuration = toNumber(errand?.route_duration_seconds);
  const distanceLabel = isCancelled
    ? null
    : routeDistance !== null && routeDistance > 0
      ? (routeDistance >= 1000
          ? `${(routeDistance / 1000).toFixed(1)} km`
          : `${Math.round(routeDistance)} m`) +
        (routeDuration !== null && routeDuration > 0
          ? ` · ${Math.max(1, Math.round(routeDuration / 60))} min`
          : "")
      : null;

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
      showsVerticalScrollIndicator={false}
      contentContainerStyle={{
        flexGrow: 1,
        backgroundColor: colors.surface,
        paddingBottom: spacing.xl,
        gap: spacing.md,
      }}
    >
        <View
          style={{
            minHeight: 82,
            backgroundColor: colors.surface,
            flexDirection: "row",
            alignItems: "center",
            paddingHorizontal: spacing.lg,
            gap: spacing.md,
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close errand details"
            onPress={() => router.back()}
            style={{
              width: 40,
              height: 40,
              borderRadius: 20,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Ionicons name="close" size={25} color={colors.text} />
          </Pressable>

          <View style={{ flex: 1, gap: 3 }}>
            <Text numberOfLines={1} style={{ color: colors.text, fontSize: 18, fontWeight: "900" }}>
              {errand?.runner_name || errand?.provider_name
                ? `Errand with ${errand.runner_name || errand.provider_name}`
                : "Errand details"}
            </Text>
            <Text style={{ color: colors.textMuted, fontSize: 12 }}>
              {terminalDateLabel || (errand ? transportLabel(errand.transport_type) : "Your SaMi errand")}
            </Text>
          </View>

          <View
            style={{
              width: 44,
              height: 44,
              borderRadius: 22,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: colors.blueSoft,
            }}
          >
            <Ionicons name="person" size={23} color={colors.blue} />
          </View>
        </View>

        {savedRating ? (
          <View
            style={{
              marginHorizontal: spacing.lg,
              backgroundColor: colors.surface,
              borderRadius: 16,
              padding: spacing.md,
              flexDirection: "row",
              alignItems: "center",
              gap: spacing.sm,
            }}
          >
            <Text style={{ color: colors.text, fontSize: 13, fontWeight: "800" }}>You rated</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
              {[1, 2, 3, 4, 5].map((star) => (
                <Ionicons
                  key={star}
                  name={star <= savedRating.score ? "star" : "star-outline"}
                  size={17}
                  color={star <= savedRating.score ? colors.amber : colors.border}
                />
              ))}
            </View>
            <Text style={{ color: colors.textMuted, fontSize: 12 }}>{savedRating.score}/5</Text>
          </View>
        ) : null}

        {ratingVisible ? (
          <View
            style={{
              marginHorizontal: spacing.lg,
              borderRadius: 16,
              backgroundColor: colors.blueSoft,
              padding: spacing.lg,
              alignItems: "center",
              gap: spacing.sm,
            }}
          >
            <Text style={{ color: colors.text, fontSize: 18, fontWeight: "900" }}>How was your errand?</Text>
            <View accessibilityRole="radiogroup" style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5 }}>
              {[1, 2, 3, 4, 5].map((star) => (
                <Pressable
                  key={star}
                  accessibilityRole="radio"
                  accessibilityLabel={`${star} out of 5 stars`}
                  accessibilityState={{ selected: ratingScore === star }}
                  disabled={ratingSubmitting}
                  onPress={() => {
                    setRatingScore(star);
                    setRatingReasonId(null);
                    setRatingError("");
                  }}
                  style={{ padding: 3 }}
                >
                  <Ionicons name={star <= ratingScore ? "star" : "star-outline"} size={38} color={star <= ratingScore ? colors.amber : colors.muted} />
                </Pressable>
              ))}
            </View>
            {ratingScore > 0 && ratingScore < 3 ? (
              <View style={{ width: "100%", gap: spacing.sm }}>
                <Text style={{ color: colors.text, fontSize: 12, fontWeight: "800" }}>
                  Choose a reason for the low rating.
                </Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 7 }}>
                  {(ratingData?.reasons || []).map((reason) => {
                    const selected = ratingReasonId === reason.id;
                    return (
                      <Pressable
                        key={reason.id}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: selected }}
                        onPress={() => setRatingReasonId(selected ? null : reason.id)}
                        style={{
                          paddingHorizontal: 11,
                          paddingVertical: 8,
                          borderRadius: 20,
                          borderWidth: 1,
                          borderColor: selected ? colors.blue : colors.border,
                          backgroundColor: selected ? colors.surface : "transparent",
                        }}
                      >
                        <Text style={{ color: colors.text, fontSize: 11, fontWeight: "700" }}>{reason.label}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : null}
            <TextInput
              value={ratingComment}
              onChangeText={setRatingComment}
              editable={!ratingSubmitting}
              multiline
              maxLength={1200}
              placeholder="Leave a comment (optional)"
              placeholderTextColor={colors.textMuted}
              textAlignVertical="top"
              style={{
                width: "100%",
                minHeight: 72,
                borderRadius: 12,
                padding: spacing.md,
                color: colors.text,
                backgroundColor: colors.surface,
                borderWidth: 1,
                borderColor: colors.border,
              }}
            />
            {ratingError ? (
              <Text accessibilityRole="alert" style={{ width: "100%", color: colors.red, fontSize: 12 }}>{ratingError}</Text>
            ) : null}
            <Pressable
              accessibilityRole="button"
              disabled={ratingScore < 1 || ratingSubmitting}
              onPress={() => void submitRating()}
              style={{
                width: "100%",
                minHeight: 48,
                borderRadius: 25,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: colors.blue,
                opacity: ratingScore < 1 || ratingSubmitting ? 0.55 : 1,
              }}
            >
              <Text style={{ color: common.primaryButtonText.color, fontWeight: "900", fontSize: 14 }}>
                {ratingSubmitting ? "Submitting…" : "Submit rating"}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {!errand && detailReady ? (
          <View style={[common.card, { margin: spacing.lg }]}>
            <Text style={{ color: colors.text, fontSize: 16, fontWeight: "800" }}>
              {detailError || "This errand could not be found."}
            </Text>
          </View>
        ) : null}

        {errand ? (
          <>
            <View
              style={{
                marginHorizontal: spacing.lg,
                backgroundColor: colors.surface,
                borderRadius: 20,
                overflow: "hidden",
              }}
            >
              {pickup || destination ? (
                <>
                  <View style={{ height: 220, backgroundColor: colors.mapBackground }}>
                    <MapView
                      key={errand.id}
                      ref={mapRef}
                      provider={Platform.OS === "android" ? PROVIDER_GOOGLE : undefined}
                      liteMode={Platform.OS === "android"}
                      style={{ flex: 1, backgroundColor: colors.mapBackground }}
                      initialRegion={initialRegion}
                      customMapStyle={customMapStyle}
                      pointerEvents="none"
                      scrollEnabled={false}
                      zoomEnabled={false}
                      zoomTapEnabled={false}
                      rotateEnabled={false}
                      pitchEnabled={false}
                      toolbarEnabled={false}
                      showsCompass={false}
                      showsScale={false}
                      showsBuildings={false}
                      showsTraffic={false}
                      showsUserLocation={false}
                      showsMyLocationButton={false}
                      moveOnMarkerPress={false}
                      loadingEnabled={false}
                      onMapReady={() => setMapReady(true)}
                    >
                      {pickup ? (
                        <Marker
                          coordinate={{ latitude: pickup.lat, longitude: pickup.lng }}
                          tracksViewChanges={false}
                          pinColor={colors.green}
                        />
                      ) : null}
                      {stops.map((stop, index) => (
                        <Marker
                          key={`${stop.label}-${index}`}
                          coordinate={{ latitude: stop.lat, longitude: stop.lng }}
                          tracksViewChanges={false}
                          pinColor={colors.amber}
                        />
                      ))}
                      {destination ? (
                        <Marker
                          coordinate={{ latitude: destination.lat, longitude: destination.lng }}
                          tracksViewChanges={false}
                          pinColor={colors.navy}
                        />
                      ) : null}
                      {mapLine.length > 1 ? (
                        <Polyline
                          coordinates={mapLine}
                          strokeColor={colors.green}
                          strokeWidth={5}
                          lineCap="round"
                          lineJoin="round"
                        />
                      ) : null}
                    </MapView>
                    {distanceLabel ? (
                      <View
                        pointerEvents="none"
                        style={{
                          position: "absolute",
                          top: 12,
                          left: 12,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 7,
                          borderRadius: 22,
                          paddingHorizontal: 11,
                          paddingVertical: 8,
                          backgroundColor: colors.surface,
                        }}
                      >
                        <Ionicons name="car-outline" size={15} color={colors.text} />
                        <Text style={{ color: colors.text, fontSize: 11, fontWeight: "800" }}>{distanceLabel}</Text>
                      </View>
                    ) : null}
                  </View>
                  <View
                    style={{
                      minHeight: 38,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: spacing.lg,
                      backgroundColor: colors.surface,
                      paddingHorizontal: spacing.md,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: colors.green }} />
                      <Text style={{ color: colors.textMuted, fontSize: 10 }}>Pickup</Text>
                    </View>
                    {stops.length > 0 ? (
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: colors.amber }} />
                        <Text style={{ color: colors.textMuted, fontSize: 10 }}>Stops</Text>
                      </View>
                    ) : null}
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: colors.navy }} />
                      <Text style={{ color: colors.textMuted, fontSize: 10 }}>Destination</Text>
                    </View>
                  </View>
                </>
              ) : (
                <View style={{ height: 180, alignItems: "center", justifyContent: "center", gap: 8, backgroundColor: colors.mapBackground }}>
                  <Ionicons name="map-outline" size={30} color={colors.muted} />
                  <Text style={{ color: colors.textMuted, fontSize: 12 }}>Route overview is unavailable.</Text>
                </View>
              )}

              <View style={{ paddingHorizontal: spacing.lg, paddingBottom: spacing.lg, paddingTop: spacing.md, gap: spacing.md }}>
                <View style={{ gap: spacing.md }}>
                  {timeline.map((item, index) => (
                    <View key={item.key} style={{ flexDirection: "row", gap: 13, minHeight: index === timeline.length - 1 ? 46 : 58 }}>
                      <View style={{ width: 24, alignItems: "center" }}>
                        <View
                          style={{
                            width: 22,
                            height: 22,
                            borderRadius: 11,
                            backgroundColor: index === 0 ? colors.green : index === timeline.length - 1 ? colors.navy : colors.amber,
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          <Ionicons name={item.icon} size={12} color={common.primaryButtonText.color} />
                        </View>
                        {index < timeline.length - 1 ? (
                          <View style={{ width: 2, flex: 1, minHeight: 27, backgroundColor: colors.border }} />
                        ) : null}
                      </View>
                      <View style={{ flex: 1, gap: 4 }}>
                        <Text style={{ color: colors.text, fontSize: 14, fontWeight: "700" }}>{item.title}</Text>
                        {item.time ? <Text style={{ color: colors.textMuted, fontSize: 12 }}>{item.time}</Text> : null}
                      </View>
                    </View>
                  ))}
                </View>

                {isCancelled && errand.cancellation_reason ? (
                  <View style={{ borderRadius: 12, backgroundColor: colors.dangerSoft, padding: spacing.md, gap: 4 }}>
                    <Text style={{ color: colors.red, fontSize: 12, fontWeight: "800" }}>Cancellation reason</Text>
                    <Text style={{ color: colors.text, fontSize: 13, lineHeight: 19 }}>{errand.cancellation_reason}</Text>
                  </View>
                ) : null}

                {isCompleted && errand.completion_notes ? (
                  <View style={{ borderRadius: 12, backgroundColor: colors.surfaceElevated, padding: spacing.md, gap: 4 }}>
                    <Text style={{ color: colors.text, fontSize: 12, fontWeight: "800" }}>Completion notes</Text>
                    <Text style={{ color: colors.textMuted, fontSize: 13, lineHeight: 19 }}>{errand.completion_notes}</Text>
                  </View>
                ) : null}

                <Text style={{ color: colors.textMuted, fontSize: 12, lineHeight: 18 }}>
                  {transportLabel(errand.transport_type)} · {readable(errand.category)}
                </Text>

                <Pressable
                  accessibilityRole="button"
                  onPress={rebook}
                  style={({ pressed }) => ({
                    minHeight: 52,
                    borderRadius: 28,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: colors.blue,
                    opacity: pressed ? 0.82 : 1,
                  })}
                >
                  <Text style={{ color: common.primaryButtonText.color, fontSize: 14, fontWeight: "900" }}>Rebook</Text>
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  onPress={getHelp}
                  style={({ pressed }) => ({
                    minHeight: 52,
                    borderRadius: 28,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: colors.blueSoft,
                    opacity: pressed ? 0.82 : 1,
                  })}
                >
                  <Text style={{ color: colors.text, fontSize: 14, fontWeight: "900" }}>Get help with errand</Text>
                </Pressable>
              </View>
            </View>

            <View style={{ marginHorizontal: spacing.lg, backgroundColor: colors.surface, borderRadius: 18, padding: spacing.lg, gap: spacing.lg }}>
              <Text style={{ color: colors.text, fontSize: 18, fontWeight: "900" }}>Payment</Text>

              {fareAmount !== null || isCancelled ? (
                <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
                  <Text style={{ color: colors.text, fontSize: 14, flex: 1 }}>Fare · {transportLabel(errand.transport_type)}</Text>
                  <Text style={{ color: colors.text, fontSize: 14 }}>{amount(fareAmount ?? 0)}</Text>
                </View>
              ) : null}

              {discountAmount > 0 || isCancelled ? (
                <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                  <Text style={{ color: colors.textMuted, fontSize: 14 }}>Discount</Text>
                  <Text style={{ color: colors.textMuted, fontSize: 14 }}>−{amount(discountAmount)}</Text>
                </View>
              ) : null}

              {fareAmount === null && !isCancelled ? (
                <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                  <Text style={{ color: colors.text, fontSize: 14 }}>SaMi service fee</Text>
                  <Text style={{ color: colors.text, fontSize: 14 }}>{amount(serviceFeeAmount)}</Text>
                </View>
              ) : null}

              <View style={{ height: 1, backgroundColor: colors.border }} />
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={{ color: colors.text, fontSize: 17, fontWeight: "900" }}>Total</Text>
                <Text style={{ color: colors.text, fontSize: 19, fontWeight: "900" }}>{amount(isCancelled ? 0 : serviceFeeAmount)}</Text>
              </View>

              <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingTop: spacing.sm }}>
                <Ionicons name={isCancelled ? "close-circle-outline" : paymentMethod === "Cash" ? "cash-outline" : "card-outline"} size={23} color={isCancelled ? colors.muted : colors.green} />
                <Text style={{ flex: 1, color: colors.text, fontSize: 14 }}>{paymentMethod}</Text>
                <Text style={{ color: colors.text, fontSize: 14, fontWeight: "800" }}>
                  {isCancelled
                    ? amount(0)
                    : displayedPaymentAmount === null
                      ? "—"
                      : amount(displayedPaymentAmount)}
                </Text>
              </View>

              {refundRecords.map((item) => (
                <View key={item.id} style={{ flexDirection: "row", justifyContent: "space-between" }}>
                  <Text style={{ color: colors.red, fontSize: 13 }}>Refund</Text>
                  <Text style={{ color: colors.red, fontSize: 13 }}>−{amount(item.amount)}</Text>
                </View>
              ))}

              {goodsBudget !== null && goodsBudget > 0 ? (
                <View style={{ gap: 3 }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                    <Text style={{ color: colors.textMuted, fontSize: 12 }}>Seller / goods budget (separate)</Text>
                    <Text style={{ color: colors.textMuted, fontSize: 12 }}>{amount(goodsBudget)}</Text>
                  </View>
                  <Text style={{ color: colors.textMuted, fontSize: 11 }}>Paid to the seller separately; not included in the SaMi service total.</Text>
                </View>
              ) : null}

              {isCompleted ? (
                <Pressable
                  accessibilityRole="button"
                  disabled={receiptBusy !== null}
                  onPress={showReceiptOptions}
                  style={({ pressed }) => ({
                    minHeight: 50,
                    borderRadius: 26,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: colors.blueSoft,
                    opacity: receiptBusy ? 0.55 : pressed ? 0.8 : 1,
                  })}
                >
                  <Text style={{ color: colors.text, fontSize: 14, fontWeight: "900" }}>
                    {receiptBusy === "download" ? "Preparing receipt…" : receiptBusy === "resend" ? "Requesting email…" : "Get receipt"}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}
