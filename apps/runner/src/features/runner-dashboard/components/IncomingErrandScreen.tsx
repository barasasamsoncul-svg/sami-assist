import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";

import { Ionicons } from "@expo/vector-icons";

import {
  SaMiMapboxView,
  type SaMiRouteChangedEvent,
} from "../../../../modules/sami-mapbox/src";

import type { RunnerJob } from "@/api";
import type { useRunnerDashboard } from "../useRunnerDashboard";

type Dashboard = ReturnType<typeof useRunnerDashboard>;

type Props = {
  dashboard: Dashboard;
};

type IoniconName = keyof typeof Ionicons.glyphMap;

const INITIAL_COUNTDOWN_SECONDS = 20;
const URGENT_THRESHOLD_SECONDS = 5;

// ── Helpers ────────────────────────────────────────────────────────

function validCoordinates(
  latitude: number | null | undefined,
  longitude: number | null | undefined,
): latitude is number {
  return (
    typeof latitude === "number" &&
    Number.isFinite(latitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    typeof longitude === "number" &&
    Number.isFinite(longitude) &&
    longitude >= -180 &&
    longitude <= 180
  );
}

/** Great-circle distance in metres. Fallback until the API returns road distance. */
function haversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/**
 * Total trip distance pickup → dropoff.
 * 1. Prefer an explicit distance field on the job (server-side road distance).
 * 2. Fall back to haversine (straight line) so the card never shows "—"
 *    when coordinates are present.
 */
function getTotalTripDistanceMeters(job: RunnerJob): number | null {
  const record = job as unknown as Record<string, unknown>;

  const fromServer =
    record.tripDistanceMeters ??
    record.totalDistanceMeters ??
    record.trip_distance_meters ??
    record.total_distance_meters;

  if (typeof fromServer === "number" && Number.isFinite(fromServer)) {
    return fromServer;
  }

  const pickup = job.pickupCoordinates;
  const dropoff = job.destinationCoordinates;

  const pickupOk = validCoordinates(pickup?.latitude, pickup?.longitude);
  const dropoffOk = validCoordinates(
    dropoff?.latitude,
    dropoff?.longitude,
  );

  if (pickupOk && dropoffOk) {
    return haversineMeters(
      pickup!.latitude!,
      pickup!.longitude!,
      dropoff!.latitude!,
      dropoff!.longitude!,
    );
  }

  return null;
}

function getTaskLabel(job: RunnerJob): string {
  const category = (job.category || "").toLowerCase();
  return category.includes("shop")
    ? "SHOP & DELIVER"
    : "PICK UP & DELIVER";
}

function getCategoryIcon(job: RunnerJob): IoniconName {
  const category = (job.category || "").toLowerCase();
  return category.includes("shop") ? "cart-outline" : "cube-outline";
}

function getVehicleLabel(value?: string | null): string {
  const vehicle = value?.trim().toLowerCase();
  if (!vehicle) return "Motorbike";
  if (vehicle === "motor cycle" || vehicle === "motorcycle")
    return "Motorbike";
  if (vehicle === "bicycle") return "Bike";
  if (vehicle === "car" || vehicle === "van") return "Vehicle";
  return vehicle.charAt(0).toUpperCase() + vehicle.slice(1);
}

function getPaymentInfo(job: RunnerJob): {
  label: string;
  icon: IoniconName;
} {
  const record = job as unknown as Record<string, unknown>;
  const raw =
    record.paymentMethod ??
    record.payment_method ??
    record.paymentType ??
    record.payment_type ??
    record.paymentStatus ??
    record.payment_status;

  const normalized = String(raw ?? "").toLowerCase().trim();

  if (normalized.includes("cash"))
    return { label: "Cash", icon: "cash-outline" };
  if (
    normalized.includes("prepaid") ||
    normalized.includes("in_app") ||
    normalized.includes("paid") ||
    normalized === "card"
  )
    return { label: "Paid in app", icon: "card-outline" };
  if (normalized.includes("mpesa") || normalized.includes("m-pesa"))
    return { label: "M-Pesa", icon: "phone-portrait-outline" };

  return { label: "Cash", icon: "cash-outline" };
}

function formatPayout(amount: number | null, currency: string): string {
  if (amount === null || !Number.isFinite(amount)) return "—";
  const label =
    currency.trim().toUpperCase() === "KES" ? "KSh" : currency.trim();
  return `${label} ${amount.toLocaleString("en-KE", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 1) return "<1 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (remainingMinutes === 0) return `${hours} hr`;
  return `${hours} hr ${remainingMinutes} min`;
}

function formatDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return "—";
  if (meters < 1000) return `${Math.round(meters)}m`;
  const kilometres = Math.round((meters / 1000) * 10) / 10;
  return `${Number.isInteger(kilometres)
    ? kilometres
    : kilometres.toFixed(1)} km`;
}

// ── Component ──────────────────────────────────────────────────────

export function IncomingErrandScreen({ dashboard }: Props) {
  const { height: screenHeight } = useWindowDimensions();

  const {
    colors,
    insets,
    incomingErrand,
    incomingErrandBusy,
    incomingErrandError,
    acceptIncomingErrand,
    declineIncomingErrand,
    location,
    runner,
    mapStyleURL,
    routeProfile,
    mapScreenActive,
    displayCoordinates,
  } = dashboard;

  const job = incomingErrand;

  const [routeState, setRouteState] = useState<SaMiRouteChangedEvent>({
    status: "idle",
  });
  const [mapError, setMapError] = useState("");
  const [secondsRemaining, setSecondsRemaining] = useState(
    INITIAL_COUNTDOWN_SECONDS,
  );

  const hasAutoDeclinedRef = useRef(false);

  // Fixed 40%, clamped for tiny and huge screens.
  const panelHeight = Math.min(
    Math.max(screenHeight * 0.4, 300),
    380,
  );

  const pickup = job?.pickupCoordinates;
  const pickupValid = validCoordinates(pickup?.latitude, pickup?.longitude);

  const runnerValid = validCoordinates(
    location?.latitude,
    location?.longitude,
  );

  const mapCenterLatitude = runnerValid
    ? location!.latitude
    : pickupValid
      ? pickup!.latitude!
      : displayCoordinates.latitude;

  const mapCenterLongitude = runnerValid
    ? location!.longitude
    : pickupValid
      ? pickup!.longitude!
      : displayCoordinates.longitude;

  const hasRouteSummary =
    typeof routeState.routeDurationSeconds === "number" &&
    Number.isFinite(routeState.routeDurationSeconds) &&
    typeof routeState.routeDistanceMeters === "number" &&
    Number.isFinite(routeState.routeDistanceMeters);

  const etaLabel = hasRouteSummary
    ? formatDuration(routeState.routeDurationSeconds!)
    : null;

  const distanceToPickupLabel = hasRouteSummary
    ? formatDistance(routeState.routeDistanceMeters!)
    : null;

  const etaPillText = etaLabel
    ? distanceToPickupLabel
      ? `${etaLabel} · ${distanceToPickupLabel}`
      : etaLabel
    : routeState.status === "error"
      ? "Route unavailable"
      : "Calculating route…";

  const payment = getPaymentInfo(job!);
  const categoryIcon = getCategoryIcon(job!);
  const vehicleLabel = getVehicleLabel(runner?.vehicleType);

  const totalTripDistanceMeters = job
    ? getTotalTripDistanceMeters(job)
    : null;
  const totalTripLabel =
    totalTripDistanceMeters != null
      ? formatDistance(totalTripDistanceMeters)
      : null;

  const isUrgent =
    secondsRemaining > 0 &&
    secondsRemaining <= URGENT_THRESHOLD_SECONDS;

  const countdownProgress = Math.max(
    0,
    secondsRemaining / INITIAL_COUNTDOWN_SECONDS,
  );

  // Reset on new errand.
  useEffect(() => {
    if (!job?.id) return;
    setRouteState({ status: "idle" });
    setMapError("");
    setSecondsRemaining(INITIAL_COUNTDOWN_SECONDS);
    hasAutoDeclinedRef.current = false;
  }, [job?.id]);

  // Countdown + auto-decline.
  useEffect(() => {
    if (!job) return;

    if (secondsRemaining <= 0) {
      if (!hasAutoDeclinedRef.current && !incomingErrandBusy) {
        hasAutoDeclinedRef.current = true;
        void declineIncomingErrand();
      }
      return;
    }

    const timer = setTimeout(() => {
      setSecondsRemaining((value) => value - 1);
    }, 1000);

    return () => clearTimeout(timer);
  }, [secondsRemaining, job, incomingErrandBusy, declineIncomingErrand]);

  // Block hardware back during offer.
  useEffect(() => {
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => true,
    );
    return () => subscription.remove();
  }, []);

  if (!job) {
    return (
      <View
        style={[
          styles.root,
          {
            backgroundColor: colors.paper,
            alignItems: "center",
            justifyContent: "center",
          },
        ]}
      >
        <ActivityIndicator size="large" color={colors.blue} />
      </View>
    );
  }

  const busy = incomingErrandBusy !== null;
  const expired = secondsRemaining <= 0;

  const visibleError =
    incomingErrandError ||
    mapError ||
    (routeState.status === "error"
      ? routeState.message ||
        "The pickup route could not be calculated."
      : "");

  const countdownBg = expired
    ? colors.textMuted
    : isUrgent
      ? colors.danger
      : colors.brand;

  return (
    <View style={[styles.root, { backgroundColor: colors.paper }]}>
      {/* MAP — pickup route only, unchanged */}
      <SaMiMapboxView
        key={job.id}
        style={StyleSheet.absoluteFill}
        accessToken={
          process.env.EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN?.trim() ?? ""
        }
        mapStyleURL={mapStyleURL}
        initialLatitude={mapCenterLatitude}
        initialLongitude={mapCenterLongitude}
        initialZoom={14.5}
        initialBearing={0}
        showUserLocation={runnerValid}
        hasUserLocation={runnerValid}
        userLatitude={
          runnerValid ? location!.latitude : mapCenterLatitude
        }
        userLongitude={
          runnerValid ? location!.longitude : mapCenterLongitude
        }
        userBearing={location?.bearing ?? 0}
        userSpeedMetersPerSecond={
          location?.speedMetersPerSecond ?? 0
        }
        userHorizontalAccuracyMeters={
          location?.horizontalAccuracyMeters ?? 0
        }
        hasUserBearing={Boolean(runnerValid && location?.bearing != null)}
        screenActive={mapScreenActive}
        navigationActive={false}
        cameraMode="follow"
        puckBearing="course"
        locationPulsingEnabled={false}
        hasRouteDestination={pickupValid}
        routeDestinationLatitude={pickupValid ? pickup!.latitude! : 0}
        routeDestinationLongitude={pickupValid ? pickup!.longitude! : 0}
        routeDestinationLabel={job.pickupLabel}
        routeProfile={routeProfile}
        voiceGuidanceMuted={true}
        onMapReady={() => setMapError("")}
        onMapError={(event) => setMapError(event.nativeEvent.message)}
        onRouteChanged={(event) => setRouteState(event.nativeEvent)}
      />

      {/* Floating ETA pill */}
      <View
        style={[styles.etaPillWrap, { top: insets.top + 14 }]}
        pointerEvents="none"
      >
        <View
          style={[
            styles.etaPill,
            {
              backgroundColor: colors.surface,
              borderColor: colors.border,
            },
          ]}
        >
          <Ionicons name="navigate" size={14} color={colors.brand} />
          <Text
            style={[
              styles.etaPillText,
              {
                color:
                  routeState.status === "error"
                    ? colors.danger
                    : colors.text,
              },
            ]}
            numberOfLines={1}
          >
            {etaPillText}
          </Text>
        </View>
      </View>

      {/* CARD — fixed 40%, content flows naturally, no dead space */}
      <View
        style={[
          styles.card,
          {
            height: panelHeight,
            backgroundColor: colors.surface,
            borderColor: colors.border,
            paddingBottom: Math.max(insets.bottom, 14),
          },
        ]}
      >
        {/* Countdown bar */}
        <View
          style={[
            styles.countdownTrack,
            { backgroundColor: colors.border },
          ]}
        >
          <View
            style={[
              styles.countdownFill,
              {
                width: `${countdownProgress * 100}%`,
                backgroundColor: countdownBg,
              },
            ]}
          />
        </View>

        <View style={styles.cardInner}>
          {/* Row 1 · Category pill + vehicle · countdown */}
          <View style={styles.headerRow}>
            <View style={styles.headerLeft}>
              <View
                style={[
                  styles.categoryPill,
                  { backgroundColor: `${colors.brand}18` },
                ]}
              >
                <Ionicons
                  name={categoryIcon}
                  size={11}
                  color={colors.brand}
                />
                <Text
                  style={[
                    styles.categoryPillText,
                    { color: colors.brand },
                  ]}
                  numberOfLines={1}
                >
                  {getTaskLabel(job)}
                </Text>
              </View>

              <Text
                style={[
                  styles.vehicleText,
                  { color: colors.textMuted },
                ]}
                numberOfLines={1}
              >
                {vehicleLabel}
              </Text>
            </View>

            <View
              style={[
                styles.countdownBadge,
                { backgroundColor: countdownBg },
              ]}
            >
              <Ionicons
                name={expired ? "close" : "time-outline"}
                size={11}
                color="#FFFFFF"
              />
              <Text
                style={styles.countdownBadgeText}
                accessibilityLiveRegion="polite"
                accessibilityLabel={
                  expired
                    ? "Offer expired"
                    : `${secondsRemaining} seconds remaining`
                }
              >
                {expired ? "Expired" : `${secondsRemaining}s`}
              </Text>
            </View>
          </View>

          {/* Row 2 · Amount + payment badge */}
          <View style={styles.amountRow}>
            <Text
              style={[styles.amount, { color: colors.text }]}
              numberOfLines={1}
            >
              {formatPayout(job.runnerPayoutAmount, job.currency)}
            </Text>

            <View
              style={[
                styles.paymentBadge,
                {
                  backgroundColor: colors.paper,
                  borderColor: colors.border,
                },
              ]}
            >
              <Ionicons
                name={payment.icon}
                size={11}
                color={colors.textMuted}
              />
              <Text
                style={[styles.paymentText, { color: colors.text }]}
                numberOfLines={1}
              >
                {payment.label}
              </Text>
            </View>
          </View>

          {/* Row 3 · Trip distance caption (replaces "Your earnings") */}
          <View style={styles.captionRow}>
            <Ionicons
              name="map-outline"
              size={13}
              color={colors.textMuted}
            />
            <Text
              style={[styles.caption, { color: colors.textMuted }]}
              numberOfLines={1}
            >
              {totalTripLabel ? (
                <>
                  <Text
                    style={[
                      styles.captionStrong,
                      { color: colors.text },
                    ]}
                  >
                    {totalTripLabel}
                  </Text>
                  {" total trip"}
                </>
              ) : (
                "Trip distance unavailable"
              )}
            </Text>
          </View>

          {/* Divider */}
          <View
            style={[styles.divider, { backgroundColor: colors.border }]}
          />

          {/* Route block */}
          <View style={styles.routeBlock}>
            <View style={styles.dotColumn}>
              <View
                style={[
                  styles.routeDot,
                  { backgroundColor: colors.success },
                ]}
              />
              <View
                style={[
                  styles.routeLine,
                  { backgroundColor: colors.border },
                ]}
              />
              <View
                style={[
                  styles.routeDot,
                  { backgroundColor: colors.danger },
                ]}
              />
            </View>

            <View style={styles.routeContent}>
              <View style={styles.routeItem}>
                <Text
                  style={[
                    styles.routeLabel,
                    { color: colors.textMuted },
                  ]}
                >
                  PICKUP
                </Text>
                <Text
                  style={[
                    styles.routeAddress,
                    { color: colors.text },
                  ]}
                  numberOfLines={1}
                >
                  {job.pickupLabel}
                </Text>
              </View>

              <View style={styles.routeItem}>
                <Text
                  style={[
                    styles.routeLabel,
                    { color: colors.textMuted },
                  ]}
                >
                  DROPOFF
                </Text>
                <Text
                  style={[
                    styles.routeAddress,
                    { color: colors.text },
                  ]}
                  numberOfLines={1}
                >
                  {job.destinationLabel}
                </Text>
              </View>
            </View>
          </View>

          {/* Error */}
          {visibleError ? (
            <View
              style={[
                styles.errorRow,
                {
                  backgroundColor: colors.paper,
                  borderColor: colors.danger,
                },
              ]}
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
            >
              <Ionicons
                name="alert-circle-outline"
                size={12}
                color={colors.danger}
              />
              <Text
                style={[styles.errorText, { color: colors.danger }]}
                numberOfLines={1}
              >
                {visibleError}
              </Text>
            </View>
          ) : null}

          {/* Actions — natural flow, no auto-margin */}
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                busy
                  ? "Processing"
                  : expired
                    ? "Offer expired"
                    : "Accept incoming errand"
              }
              accessibilityState={{ disabled: busy || expired }}
              disabled={busy || expired}
              onPress={() => void acceptIncomingErrand()}
              style={({ pressed }) => [
                styles.acceptButton,
                {
                  backgroundColor: expired
                    ? colors.borderStrong
                    : colors.brand,
                  opacity: busy || pressed ? 0.85 : 1,
                },
              ]}
            >
              {incomingErrandBusy === "accept" ? (
                <ActivityIndicator color="#FFFFFF" size="small" />
              ) : (
                <Text style={styles.acceptText}>
                  {expired ? "EXPIRED" : "ACCEPT"}
                </Text>
              )}
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Decline incoming errand"
              accessibilityState={{ disabled: busy }}
              disabled={busy}
              onPress={() => void declineIncomingErrand()}
              style={({ pressed }) => [
                styles.declineButton,
                {
                  backgroundColor: "transparent",
                  borderColor: colors.borderStrong,
                  opacity: busy || pressed ? 0.72 : 1,
                },
              ]}
            >
              {incomingErrandBusy === "decline" ? (
                <ActivityIndicator color={colors.text} size="small" />
              ) : (
                <Text
                  style={[styles.declineText, { color: colors.text }]}
                >
                  DECLINE
                </Text>
              )}
            </Pressable>
          </View>
        </View>
      </View>
    </View>
  );
}

// ── Styles ─────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  root: {
    flex: 1,
    overflow: "hidden",
  },

  etaPillWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
    zIndex: 15,
  },

  etaPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    maxWidth: "85%",
    shadowColor: "#000000",
    shadowOpacity: 0.12,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  },

  etaPillText: {
    fontSize: 13,
    fontWeight: "800",
  },

  card: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 20,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingTop: 14,
    elevation: 20,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: -6 },
    shadowOpacity: 0.16,
    shadowRadius: 18,
    overflow: "hidden",
  },

  countdownTrack: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: 3,
  },

  countdownFill: {
    height: "100%",
  },

  cardInner: {
    paddingHorizontal: 16,
    gap: 10,
  },

  // Header row
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },

  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexShrink: 1,
    minWidth: 0,
  },

  categoryPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
    flexShrink: 0,
  },

  categoryPillText: {
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 0.6,
  },

  vehicleText: {
    fontSize: 11.5,
    fontWeight: "600",
    flexShrink: 1,
  },

  countdownBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    flexShrink: 0,
  },

  countdownBadgeText: {
    color: "#FFFFFF",
    fontSize: 11,
    fontWeight: "900",
  },

  // Amount row
  amountRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },

  amount: {
    fontSize: 32,
    lineHeight: 36,
    fontWeight: "900",
    letterSpacing: -0.8,
    flexShrink: 1,
  },

  paymentBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
    flexShrink: 0,
  },

  paymentText: {
    fontSize: 11.5,
    fontWeight: "700",
  },

  // Caption — total trip distance
  captionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    marginTop: -2,
  },

  caption: {
    fontSize: 12,
    fontWeight: "600",
    flexShrink: 1,
  },

  captionStrong: {
    fontSize: 12.5,
    fontWeight: "900",
    letterSpacing: 0.1,
  },

  divider: {
    height: 1,
    marginVertical: 2,
  },

  // Route block
  routeBlock: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 10,
    paddingVertical: 2,
  },

  dotColumn: {
    width: 10,
    alignItems: "center",
    paddingTop: 6,
    paddingBottom: 6,
  },

  routeDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },

  routeLine: {
    width: 2,
    flex: 1,
    marginVertical: 4,
    borderRadius: 1,
  },

  routeContent: {
    flex: 1,
    gap: 10,
    minWidth: 0,
  },

  routeItem: {
    gap: 1,
  },

  routeLabel: {
    fontSize: 9.5,
    fontWeight: "800",
    letterSpacing: 0.8,
  },

  routeAddress: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
  },

  // Error
  errorRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },

  errorText: {
    flex: 1,
    fontSize: 11,
    fontWeight: "700",
  },

  // Actions
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 2,
  },

  acceptButton: {
    flex: 1.4,
    minHeight: 48,
    borderRadius: 13,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 12,
  },

  acceptText: {
    color: "#FFFFFF",
    fontSize: 14.5,
    fontWeight: "900",
    letterSpacing: 0.6,
  },

  declineButton: {
    flex: 1,
    minHeight: 48,
    borderRadius: 13,
    borderWidth: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 12,
  },

  declineText: {
    fontSize: 13.5,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
});