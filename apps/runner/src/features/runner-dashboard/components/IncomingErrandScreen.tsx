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
type PaymentInfo = { label: string; icon: IoniconName };

const INITIAL_COUNTDOWN_SECONDS = 20;
const URGENT_THRESHOLD_SECONDS = 5;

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

function getVehicleLabel(value?: string | null): string {
  const vehicle = value?.trim().toLowerCase();
  if (!vehicle) return "Motorbike";
  if (vehicle === "motor cycle" || vehicle === "motorcycle") {
    return "Motorbike";
  }
  if (vehicle === "bicycle") return "Bike";
  if (vehicle === "car" || vehicle === "van") return "Vehicle";
  return vehicle;
}

/**
 * Reads the customer's payment method from the job.
 * Falls back to "Payment on delivery" if the field is missing
 * or unrecognised. Only one label is ever shown.
 */
function getPaymentInfo(job: RunnerJob): PaymentInfo {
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

  return { label: "Payment on delivery", icon: "cash-outline" };
}

function formatPayout(
  amount: number | null,
  currency: string,
): string {
  if (amount === null || !Number.isFinite(amount)) {
    return "Awaiting payout";
  }
  const label =
    currency.trim().toUpperCase() === "KES"
      ? "KSh"
      : currency.trim();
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

  const [routeState, setRouteState] =
    useState<SaMiRouteChangedEvent>({ status: "idle" });

  const [mapError, setMapError] = useState("");
  const [secondsRemaining, setSecondsRemaining] = useState(
    INITIAL_COUNTDOWN_SECONDS,
  );

  const hasAutoDeclinedRef = useRef(false);

  const panelHeight = Math.min(
    Math.max(screenHeight * 0.62, 420),
    580,
  );

  const pickup = job?.pickupCoordinates;
  const dropoff = job?.destinationCoordinates;

  const pickupValid = validCoordinates(
    pickup?.latitude,
    pickup?.longitude,
  );
  const dropoffValid = validCoordinates(
    dropoff?.latitude,
    dropoff?.longitude,
  );
  const runnerValid = validCoordinates(
    location?.latitude,
    location?.longitude,
  );

  // When the full journey is available, frame it on the dropoff.
  // Otherwise fall back to the runner or the pickup.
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

  const isUrgent =
    secondsRemaining > 0 &&
    secondsRemaining <= URGENT_THRESHOLD_SECONDS;

  const countdownProgress = Math.max(
    0,
    secondsRemaining / INITIAL_COUNTDOWN_SECONDS,
  );

  // Reset countdown when a fresh offer replaces the current one.
  useEffect(() => {
    if (!job?.id) return;
    setRouteState({ status: "idle" });
    setMapError("");
    setSecondsRemaining(INITIAL_COUNTDOWN_SECONDS);
    hasAutoDeclinedRef.current = false;
  }, [job?.id]);

  // One tick per second. Auto-decline once when it reaches zero.
  useEffect(() => {
    if (!job) return;

    if (secondsRemaining <= 0) {
      if (
        !hasAutoDeclinedRef.current &&
        !incomingErrandBusy
      ) {
        hasAutoDeclinedRef.current = true;
        void declineIncomingErrand();
      }
      return;
    }

    const timer = setTimeout(() => {
      setSecondsRemaining((value) => value - 1);
    }, 1000);

    return () => clearTimeout(timer);
  }, [
    secondsRemaining,
    job,
    incomingErrandBusy,
    declineIncomingErrand,
  ]);

  // Block the hardware back button while the offer is live.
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

  const countdownColor = isUrgent
    ? colors.danger
    : expired
      ? colors.textMuted
      : colors.brand;

  return (
    <View style={[styles.root, { backgroundColor: colors.paper }]}>
      {/* MAP — full journey once waypoint support lands */}
      <SaMiMapboxView
        key={job.id}
        style={StyleSheet.absoluteFill}
        accessToken={
          process.env.EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN?.trim() ?? ""
        }
        mapStyleURL={mapStyleURL}
        initialLatitude={mapCenterLatitude}
        initialLongitude={mapCenterLongitude}
        initialZoom={13}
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
        hasRouteDestination={dropoffValid || pickupValid}
        routeDestinationLatitude={
          dropoffValid
            ? dropoff!.latitude!
            : pickupValid
              ? pickup!.latitude!
              : 0
        }
        routeDestinationLongitude={
          dropoffValid
            ? dropoff!.longitude!
            : pickupValid
              ? pickup!.longitude!
              : 0
        }
        routeDestinationLabel={
          dropoffValid ? job.destinationLabel : job.pickupLabel
        }
        // Full journey waypoint — active once the native module is patched
        {...({
          hasRouteWaypoint: dropoffValid && pickupValid,
          routeWaypointLatitude: pickupValid ? pickup!.latitude! : 0,
          routeWaypointLongitude: pickupValid ? pickup!.longitude! : 0,
          routeWaypointLabel: job.pickupLabel,
        } as Record<string, unknown>)}
        routeProfile={routeProfile}
        voiceGuidanceMuted={true}
        onMapReady={() => setMapError("")}
        onMapError={(event) => setMapError(event.nativeEvent.message)}
        onRouteChanged={(event) => setRouteState(event.nativeEvent)}
      />

      {/* FLOATING ETA PILL */}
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

      {/* BOTTOM CARD — always visible, no slide animation */}
      <View
        style={[
          styles.card,
          {
            height: panelHeight,
            backgroundColor: colors.surface,
            borderColor: colors.border,
            paddingBottom: Math.max(insets.bottom, 16),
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
                backgroundColor: countdownColor,
              },
            ]}
          />
        </View>

        <View style={styles.cardInner}>
          {/* Header — context + countdown badge */}
          <View style={styles.headerRow}>
            <Text
              style={[styles.headerTitle, { color: colors.text }]}
            >
              New errand request
            </Text>

            <View
              style={[
                styles.countdownBadge,
                {
                  backgroundColor: isUrgent
                    ? colors.danger
                    : colors.brand,
                },
              ]}
            >
              <Ionicons
                name={expired ? "close" : "time-outline"}
                size={13}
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

          {/* Payout — dominant */}
          <Text
            style={[styles.payout, { color: colors.text }]}
            numberOfLines={1}
          >
            {formatPayout(job.runnerPayoutAmount, job.currency)}
          </Text>
          <Text
            style={[
              styles.payoutCaption,
              { color: colors.textMuted },
            ]}
          >
            Your earnings
          </Text>

          <View
            style={[
              styles.divider,
              { backgroundColor: colors.border },
            ]}
          />

          {/* Trip timeline */}
          <View style={styles.tripBlock}>
            <View style={styles.tripRow}>
              <View
                style={[
                  styles.tripDot,
                  { backgroundColor: colors.success },
                ]}
              />
              <View style={styles.tripCopy}>
                <Text
                  style={[
                    styles.tripLabel,
                    { color: colors.textMuted },
                  ]}
                >
                  Pickup
                </Text>
                <Text
                  style={[styles.tripAddress, { color: colors.text }]}
                  numberOfLines={2}
                >
                  {job.pickupLabel}
                </Text>
              </View>
            </View>

            <View
              style={[
                styles.tripConnector,
                { backgroundColor: colors.border },
              ]}
            />

            <View style={styles.tripRow}>
              <View
                style={[
                  styles.tripDot,
                  { backgroundColor: colors.danger },
                ]}
              />
              <View style={styles.tripCopy}>
                <Text
                  style={[
                    styles.tripLabel,
                    { color: colors.textMuted },
                  ]}
                >
                  Drop-off
                </Text>
                <Text
                  style={[styles.tripAddress, { color: colors.text }]}
                  numberOfLines={2}
                >
                  {job.destinationLabel}
                </Text>
              </View>
            </View>
          </View>

          {/* Metadata — vehicle · payment · distance, one line */}
          <View
            style={[
              styles.metaRow,
              {
                backgroundColor: colors.paper,
                borderColor: colors.border,
              },
            ]}
          >
            <View style={styles.metaItem}>
              <Ionicons
                name="bicycle-outline"
                size={14}
                color={colors.textMuted}
              />
              <Text
                style={[styles.metaText, { color: colors.text }]}
                numberOfLines={1}
              >
                {vehicleLabel}
              </Text>
            </View>

            <View
              style={[
                styles.metaSeparator,
                { backgroundColor: colors.border },
              ]}
            />

            <View style={styles.metaItem}>
              <Ionicons
                name={payment.icon}
                size={14}
                color={colors.textMuted}
              />
              <Text
                style={[styles.metaText, { color: colors.text }]}
                numberOfLines={1}
              >
                {payment.label}
              </Text>
            </View>

            {distanceLabel ? (
              <>
                <View
                  style={[
                    styles.metaSeparator,
                    { backgroundColor: colors.border },
                  ]}
                />
                <View style={styles.metaItem}>
                  <Ionicons
                    name="map-outline"
                    size={14}
                    color={colors.textMuted}
                  />
                  <Text
                    style={[styles.metaText, { color: colors.text }]}
                    numberOfLines={1}
                  >
                    {distanceLabel}
                  </Text>
                </View>
              </>
            ) : null}
          </View>

          {/* Error banner */}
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
                size={16}
                color={colors.danger}
              />
              <Text
                style={[styles.errorText, { color: colors.danger }]}
                numberOfLines={2}
              >
                {visibleError}
              </Text>
            </View>
          ) : null}

          {/* Actions */}
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                busy
                  ? "Processing errand response"
                  : expired
                    ? "Offer expired"
                    : `Accept errand for ${formatPayout(job.runnerPayoutAmount, job.currency)}`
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
                <ActivityIndicator color="#FFFFFF" />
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
                <ActivityIndicator color={colors.text} />
              ) : (
                <Text
                  style={[
                    styles.declineText,
                    { color: colors.text },
                  ]}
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

  // ETA pill on the map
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

  // Bottom card — no slide, no disappear
  card: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 20,
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingTop: 14,
    elevation: 20,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: -6 },
    shadowOpacity: 0.18,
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
    flex: 1,
    paddingHorizontal: 20,
    gap: 10,
  },

  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },

  headerTitle: {
    flex: 1,
    fontSize: 16,
    fontWeight: "900",
    letterSpacing: -0.2,
  },

  countdownBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },

  countdownBadgeText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 0.2,
  },

  payout: {
    fontSize: 44,
    lineHeight: 50,
    fontWeight: "900",
    letterSpacing: -0.8,
    marginTop: 4,
  },

  payoutCaption: {
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.2,
    marginTop: -2,
  },

  divider: {
    height: 1,
    marginVertical: 4,
  },

  // Trip timeline
  tripBlock: {
    gap: 0,
  },

  tripRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    minHeight: 40,
  },

  tripDot: {
    width: 11,
    height: 11,
    borderRadius: 5.5,
    marginTop: 6,
    marginLeft: 2,
  },

  tripCopy: {
    flex: 1,
    gap: 1,
  },

  tripLabel: {
    fontSize: 10.5,
    fontWeight: "800",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },

  tripAddress: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
  },

  tripConnector: {
    width: 2,
    height: 16,
    marginLeft: 6,
    marginVertical: 1,
    borderRadius: 1,
  },

  // Metadata row
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    gap: 10,
    marginTop: 4,
  },

  metaItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flexShrink: 1,
  },

  metaSeparator: {
    width: 1,
    height: 14,
  },

  metaText: {
    fontSize: 12.5,
    fontWeight: "700",
  },

  // Error
  errorRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    borderRadius: 10,
    borderWidth: 1,
    padding: 10,
  },

  errorText: {
    flex: 1,
    fontSize: 11.5,
    lineHeight: 16,
    fontWeight: "700",
  },

  // Actions
  actions: {
    flexDirection: "column",
    gap: 10,
    marginTop: "auto",
    paddingTop: 10,
  },

  acceptButton: {
    minHeight: 56,
    borderRadius: 15,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 16,
  },

  acceptText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "900",
    letterSpacing: 0.8,
  },

  declineButton: {
    minHeight: 50,
    borderRadius: 15,
    borderWidth: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 16,
  },

  declineText: {
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: 0.6,
  },
});