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

function getTaskLabel(job: RunnerJob): string {
  const category = (job.category || "").toLowerCase();
  return category.includes("shop")
    ? "SHOP & DELIVER"
    : "PICK UP & DELIVER";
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

/** One label. Cash OR Paid in app. Never both. */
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

  if (normalized.includes("cash")) {
    return { label: "Cash", icon: "cash-outline" };
  }
  if (
    normalized.includes("prepaid") ||
    normalized.includes("in_app") ||
    normalized.includes("paid") ||
    normalized === "card"
  ) {
    return { label: "Paid in app", icon: "card-outline" };
  }
  if (normalized.includes("mpesa") || normalized.includes("m-pesa")) {
    return { label: "M-Pesa", icon: "phone-portrait-outline" };
  }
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

  // Quarter of the screen, floor 214pt (content-fitted), cap 270pt.
  const panelHeight = Math.min(
    Math.max(screenHeight * 0.25, 214),
    270,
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

  const distanceLabel = hasRouteSummary
    ? formatDistance(routeState.routeDistanceMeters!)
    : null;

  const etaPillText = etaLabel
    ? distanceLabel
      ? `${etaLabel} · ${distanceLabel}`
      : etaLabel
    : routeState.status === "error"
      ? "Route unavailable"
      : "Calculating route…";

  const payment = getPaymentInfo(job!);
  const vehicleLabel = getVehicleLabel(runner?.vehicleType);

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

  return (
    <View style={[styles.root, { backgroundColor: colors.paper }]}>
      {/* MAP — unchanged behavior. Route goes to PICKUP only. */}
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

      {/* ETA pill — real pickup route data */}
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

      {/* CARD — quarter-height, no animations */}
      <View
        style={[
          styles.card,
          {
            height: panelHeight,
            backgroundColor: colors.surface,
            borderColor: colors.border,
            paddingBottom: Math.max(insets.bottom, 12),
          },
        ]}
      >
        {/* Countdown bar across the top */}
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
                backgroundColor: expired
                  ? colors.textMuted
                  : colors.brand,
              },
            ]}
          />
        </View>

        <View style={styles.cardInner}>
          {/* Header row */}
          <View style={styles.headerRow}>
            <Text
              style={[
                styles.headerLabel,
                { color: colors.textMuted },
              ]}
              numberOfLines={1}
            >
              NEW ERRAND REQUEST
            </Text>

            <View
              style={[
                styles.countdownBadge,
                {
                  backgroundColor: expired
                    ? colors.textMuted
                    : colors.brand,
                },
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

          {/* Category · vehicle · payment — one compact line */}
          <Text
            style={[styles.categoryLine, { color: colors.text }]}
            numberOfLines={1}
          >
            <Text style={styles.categoryText}>{getTaskLabel(job)}</Text>
            <Text
              style={[
                styles.categoryMeta,
                { color: colors.textMuted },
              ]}
            >
              {"  ·  "}
              {vehicleLabel}
              {"  ·  "}
              {payment.label}
            </Text>
          </Text>

          {/* Amount */}
          <Text
            style={[styles.amount, { color: colors.text }]}
            numberOfLines={1}
          >
            {formatPayout(job.runnerPayoutAmount, job.currency)}
          </Text>

          {/* Caption */}
          <Text
            style={[styles.caption, { color: colors.textMuted }]}
          >
            Your earnings
          </Text>

          {/* Divider */}
          <View
            style={[styles.divider, { backgroundColor: colors.border }]}
          />

          {/* Pickup — single line */}
          <View style={styles.tripRow}>
            <View
              style={[
                styles.tripDot,
                { backgroundColor: colors.success },
              ]}
            />
            <Text style={styles.tripText} numberOfLines={1}>
              <Text
                style={[
                  styles.tripLabel,
                  { color: colors.textMuted },
                ]}
              >
                Pickup{" · "}
              </Text>
              <Text
                style={[styles.tripAddress, { color: colors.text }]}
              >
                {job.pickupLabel}
              </Text>
            </Text>
          </View>

          {/* Dropoff — single line */}
          <View style={styles.tripRow}>
            <View
              style={[
                styles.tripDot,
                { backgroundColor: colors.danger },
              ]}
            />
            <Text style={styles.tripText} numberOfLines={1}>
              <Text
                style={[
                  styles.tripLabel,
                  { color: colors.textMuted },
                ]}
              >
                Dropoff{" · "}
              </Text>
              <Text
                style={[styles.tripAddress, { color: colors.text }]}
              >
                {job.destinationLabel}
              </Text>
            </Text>
          </View>

          {/* Error — single line, compact */}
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

          {/* Spacer pins the buttons to the bottom */}
          <View style={styles.spacer} />

          {/* Actions */}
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
    paddingTop: 8,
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
    height: 2,
  },

  countdownFill: {
    height: "100%",
  },

  cardInner: {
    flex: 1,
    paddingHorizontal: 16,
    paddingTop: 6,
  },

  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },

  headerLabel: {
    flexShrink: 1,
    fontSize: 10,
    lineHeight: 13,
    fontWeight: "900",
    letterSpacing: 1.1,
  },

  countdownBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
  },

  countdownBadgeText: {
    color: "#FFFFFF",
    fontSize: 11,
    fontWeight: "900",
  },

  categoryLine: {
    fontSize: 14,
    lineHeight: 18,
    fontWeight: "900",
  },

  categoryText: {
    fontWeight: "900",
    letterSpacing: 0.3,
  },

  categoryMeta: {
    fontWeight: "600",
    letterSpacing: 0,
  },

  amount: {
    fontSize: 30,
    lineHeight: 32,
    fontWeight: "900",
    letterSpacing: -0.6,
  },

  caption: {
    fontSize: 10.5,
    lineHeight: 13,
    fontWeight: "600",
  },

  divider: {
    height: 1,
    marginVertical: 4,
  },

  tripRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 16,
  },

  tripDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },

  tripText: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 16,
  },

  tripLabel: {
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.3,
  },

  tripAddress: {
    fontSize: 12.5,
    fontWeight: "600",
  },

  errorRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 6,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 4,
    marginTop: 3,
  },

  errorText: {
    flex: 1,
    fontSize: 11,
    fontWeight: "700",
  },

  spacer: {
    flex: 1,
    minHeight: 2,
  },

  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingBottom: 2,
  },

  acceptButton: {
    flex: 1.4,
    minHeight: 44,
    borderRadius: 12,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 10,
  },

  acceptText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "900",
    letterSpacing: 0.6,
  },

  declineButton: {
    flex: 1,
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 10,
  },

  declineText: {
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
});