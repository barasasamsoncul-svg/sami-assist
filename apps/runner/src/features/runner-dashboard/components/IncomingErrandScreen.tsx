import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import {
  runnerRadii,
  runnerSpacing,
  runnerTouchTargets,
  runnerTypography,
} from "@/theme";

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

/** Pickup → dropoff distance. Prefers server value; falls back to haversine. */
function getTotalTripDistanceMeters(job: RunnerJob): {
  meters: number;
  estimated: boolean;
} | null {
  const record = job as unknown as Record<string, unknown>;

  const fromServer =
    record.tripDistanceMeters ??
    record.totalDistanceMeters ??
    record.trip_distance_meters ??
    record.total_distance_meters;

  if (typeof fromServer === "number" && Number.isFinite(fromServer)) {
    return { meters: fromServer, estimated: false };
  }

  const pickup = job.pickupCoordinates;
  const dropoff = job.destinationCoordinates;

  const pickupOk = validCoordinates(pickup?.latitude, pickup?.longitude);
  const dropoffOk = validCoordinates(
    dropoff?.latitude,
    dropoff?.longitude,
  );

  if (pickupOk && dropoffOk) {
    return {
      meters: haversineMeters(
        pickup!.latitude!,
        pickup!.longitude!,
        dropoff!.latitude!,
        dropoff!.longitude!,
      ),
      estimated: true,
    };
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
  const remaining = minutes % 60;
  if (remaining === 0) return `${hours} hr`;
  return `${hours} hr ${remaining} min`;
}

function formatDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return "—";
  if (meters < 1000) return `${Math.round(meters)} m`;
  const km = Math.round((meters / 1000) * 10) / 10;
  return `${Number.isInteger(km) ? km : km.toFixed(1)} km`;
}

// ── Component ──────────────────────────────────────────────────────

export function IncomingErrandScreen({ dashboard }: Props) {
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


  const pickup = job?.pickupCoordinates;
  const dropoff = job?.destinationCoordinates;

  const pickupValid = validCoordinates(pickup?.latitude, pickup?.longitude);
  const dropoffValid = validCoordinates(
    dropoff?.latitude,
    dropoff?.longitude,
  );

  const hasBothStops = pickupValid && dropoffValid;
  const hasRouteTarget = hasBothStops || pickupValid;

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

  // Pickup leg — prefers waypointLeg when the map is drawing a two-leg route.
  // Falls back to the top-level route summary for single-leg routes.
  const pickupLeg =
    routeState.waypointLeg ??
    (!hasBothStops &&
    routeState.routeDurationSeconds != null &&
    routeState.routeDistanceMeters != null
      ? {
          durationSeconds: routeState.routeDurationSeconds,
          distanceMeters: routeState.routeDistanceMeters,
        }
      : null);

  const hasRouteSummary =
    pickupLeg != null &&
    Number.isFinite(pickupLeg.durationSeconds) &&
    Number.isFinite(pickupLeg.distanceMeters);

  const etaLabel = hasRouteSummary
    ? formatDuration(pickupLeg!.durationSeconds)
    : null;

  const distanceToPickupLabel = hasRouteSummary
    ? formatDistance(pickupLeg!.distanceMeters)
    : null;

  const etaPillText = etaLabel
    ? distanceToPickupLabel
      ? `${etaLabel} · ${distanceToPickupLabel}`
      : etaLabel
    : routeState.status === "error"
      ? "Route unavailable"
      : "Calculating route…";

  // "5 min (1 km)" — pickup distance only, no label
  const pickupDistanceText =
    etaLabel && distanceToPickupLabel
      ? `${etaLabel} (${distanceToPickupLabel})`
      : routeState.status === "error"
        ? "Route unavailable"
        : null;

  const payment = getPaymentInfo(job!);
  const categoryIcon = getCategoryIcon(job!);
  const vehicleLabel = getVehicleLabel(runner?.vehicleType);

  // Trip leg — prefers destinationLeg (exact road) from the native two-leg
  // route; falls back to server value then haversine.
  const destinationLeg = routeState.destinationLeg ?? null;

  const tripDistance = job ? getTotalTripDistanceMeters(job) : null;

  const isTripEstimate =
    destinationLeg == null && Boolean(tripDistance?.estimated);

  const tripDistanceLabel = destinationLeg
    ? formatDistance(destinationLeg.distanceMeters)
    : tripDistance
      ? `${isTripEstimate ? "~" : ""}${formatDistance(tripDistance.meters)}`
      : null;

  const isUrgent =
    secondsRemaining > 0 &&
    secondsRemaining <= URGENT_THRESHOLD_SECONDS;

  const countdownProgress = Math.max(
    0,
    secondsRemaining / INITIAL_COUNTDOWN_SECONDS,
  );

  useEffect(() => {
    if (!job?.id) return;
    setRouteState({ status: "idle" });
    setMapError("");
    setSecondsRemaining(INITIAL_COUNTDOWN_SECONDS);
    hasAutoDeclinedRef.current = false;
  }, [job?.id]);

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
      {/* MAP */}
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
        hasRouteDestination={hasRouteTarget}
        routeDestinationLatitude={
          hasBothStops
            ? dropoff!.latitude!
            : pickupValid
              ? pickup!.latitude!
              : 0
        }
        routeDestinationLongitude={
          hasBothStops
            ? dropoff!.longitude!
            : pickupValid
              ? pickup!.longitude!
              : 0
        }
        routeDestinationLabel={
          hasBothStops ? job.destinationLabel : job.pickupLabel
        }
        hasRouteWaypoint={hasBothStops}
        routeWaypointLatitude={pickupValid ? pickup!.latitude! : 0}
        routeWaypointLongitude={pickupValid ? pickup!.longitude! : 0}
        routeWaypointLabel={job.pickupLabel}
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
             backgroundColor: colors.surfaceRaised,
             borderColor: colors.divider,
            },
          ]}
        >
          <Ionicons name="navigate" size={14} color={colors.blue} />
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
        
          >
            {etaPillText}
          </Text>
        </View>
      </View>

     <View
  style={[
    styles.card,
    {
      backgroundColor: colors.surfaceRaised,
      borderColor: colors.divider,
      paddingBottom: Math.max(insets.bottom, 16),
    },
  ]}
>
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
          {/* Row 1 · Category + vehicle · timer */}
          <View style={styles.headerRow}>
            <View style={styles.headerLeft}>
              <View
                style={[
                  styles.categoryPill,
                  {backgroundColor: colors.blueSoft },
                ]}
              >
                <Ionicons
                  name={categoryIcon}
                  size={11}
                  color={colors.blue}
                />
                <Text
                  style={[
                    styles.categoryPillText,
                    { color: colors.blue },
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

          {/* Row 2 · Amount · payment */}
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
  backgroundColor: colors.surfaceSunken,
  borderColor: colors.divider,
}
              ]}
            >
              <Ionicons
                name={payment.icon}
                size={11}
                color={colors.iconMuted}
              />
              <Text
                style={[styles.paymentText, { color: colors.text }]}
                numberOfLines={1}
              >
                {payment.label}
              </Text>
            </View>
          </View>

          {/* Row 3 · Pickup distance — no label */}
          {pickupDistanceText ? (
            <Text
              style={[styles.pickupDistance, { color: colors.text }]}
              numberOfLines={1}
            >
              {pickupDistanceText}
            </Text>
          ) : null}

          {pickupDistanceText ? (
            <View
              style={[
                styles.sectionDivider,
                { backgroundColor: colors.divider },
              ]}
            />
          ) : null}

          {/* Route block · pickup → trip distance → dropoff */}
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
              <View style={styles.stopBlock}>
                <Text
                  style={[
                    styles.stopLabel,
                    { color: colors.textMuted },
                  ]}
                >
                  PICKUP
                </Text>
                <Text
                  style={[
                    styles.stopAddress,
                    { color: colors.text },
                  ]}
                  numberOfLines={1}
                >
                  {job.pickupLabel}
                </Text>
              </View>

              {tripDistanceLabel ? (
                <View style={styles.tripDistanceRow}>
                  <Text
                    style={[
                      styles.tripDistanceText,
                      { color: colors.textMuted },
                    ]}
                    numberOfLines={1}
                  >
                    {tripDistanceLabel}
                    {isTripEstimate ? " estimated" : ""}
                  </Text>
                </View>
              ) : null}

              <View style={styles.stopBlock}>
                <Text
                  style={[
                    styles.stopLabel,
                    { color: colors.textMuted },
                  ]}
                >
                  DROPOFF
                </Text>
                <Text
                  style={[
                    styles.stopAddress,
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

          <View
            style={[
              styles.sectionDivider,
              { backgroundColor: colors.divider },
            ]}
          />

          {/* Actions — flush at bottom, no spacer */}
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
                   ? colors.disabled
                   : colors.blueAction,
                  opacity: busy || pressed ? 0.85 : 1,
                },
              ]}
            >
              {incomingErrandBusy === "accept" ? (
                <ActivityIndicator color="#FFFFFF" size="small" />
              ) : (
               <Text
  style={[
    styles.acceptText,
    {
      color: expired ? colors.disabledText : colors.onBlue,
    },
  ]}
>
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

  // Card — NO fixed height. Content drives. 40% cap.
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
    paddingTop: 16,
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
    paddingHorizontal: 20,
    gap: 8,
  },

  // Row 1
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
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 7,
    flexShrink: 0,
  },

  categoryPillText: {
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 0.5,
  },

  vehicleText: {
    fontSize: 14,
    fontWeight: "600",
    flexShrink: 1,
  },

  countdownBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    flexShrink: 0,
  },

  countdownBadgeText: {
    color: "#FFFFFF",
    fontSize: 11,
    fontWeight: "900",
  },

  // Row 2
  amountRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },

  amount: {
    fontSize: 34,
    lineHeight: 40,
    fontWeight: "900",
    letterSpacing: -0.7,
    flexShrink: 1,
  },

  paymentBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 7,
    borderWidth: 1,
    flexShrink: 0,
  },

  paymentText: {
    fontSize: 13,
    fontWeight: "700",
  },

  // Row 3 — pickup distance
  pickupDistance: {
    fontSize: 15,
    fontWeight: "800",
    marginTop: 0,
  },

    sectionDivider: {
    width: 64,
    height: StyleSheet.hairlineWidth,
    alignSelf: "center",
    borderRadius: 1,
  },

  // Route block
  routeBlock: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 12,
    marginTop: 4,
  },

  dotColumn: {
    width: 10,
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 4,
  },

  routeDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },

  routeLine: {
    width: 2,
    flex: 1,
    minHeight: 6,
    marginVertical: 3,
    borderRadius: 1,
  },

  routeContent: {
    flex: 1,
    minWidth: 0,
    justifyContent: "space-between",
    gap: 10,
  },

  stopBlock: {
    gap: 3,
  },

  stopLabel: {
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.8,
  },

  stopAddress: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "600",
  },

  tripDistanceRow: {
    paddingVertical: 4,
  },

  tripDistanceText: {
    fontSize: 13,
    fontWeight: "700",
    letterSpacing: 0.2,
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
    gap: 12,
    marginTop: 8,
  },

  acceptButton: {
    flex: 1.4,
    minHeight: 56,
    borderRadius: 13,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 16,
  },

  acceptText: {
    color: "#FFFFFF",
    fontSize: 16,
    fontWeight: "900",
    letterSpacing: 0.6,
  },

  declineButton: {
    flex: 1,
    minHeight: 56,
    borderRadius: 13,
    borderWidth: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 16,
  },

  declineText: {
    fontSize: 15,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
});