import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  BackHandler,
  Easing,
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

function getTaskLabel(job: RunnerJob): string {
  const category = (job.category || "").toLowerCase();
  return category.includes("shop")
    ? "Shop & deliver"
    : "Pick up & deliver";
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

  const sheetY = useRef(
    new Animated.Value(screenHeight),
  ).current;

  const pulse = useRef(new Animated.Value(1)).current;
  const hasAutoDeclinedRef = useRef(false);

  const panelHeight = Math.min(
    Math.max(screenHeight * 0.6, 400),
    560,
  );

  const pickup = job?.pickupCoordinates;

  const pickupValid = validCoordinates(
    pickup?.latitude,
    pickup?.longitude,
  );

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
    : routeState.status === "error"
      ? "Route unavailable"
      : null;

  const distanceLabel = hasRouteSummary
    ? formatDistance(routeState.routeDistanceMeters!)
    : null;

  const combinedEtaPill = etaLabel
    ? distanceLabel
      ? `${etaLabel} · ${distanceLabel}`
      : etaLabel
    : null;

  const pickupEstimate = hasRouteSummary
    ? `${formatDuration(routeState.routeDurationSeconds!)} away (${formatDistance(routeState.routeDistanceMeters!)})`
    : routeState.status === "error"
      ? "Route unavailable"
      : "Calculating route…";

  const isUrgent =
    secondsRemaining > 0 &&
    secondsRemaining <= URGENT_THRESHOLD_SECONDS;

  const countdownProgress = Math.max(
    0,
    secondsRemaining / INITIAL_COUNTDOWN_SECONDS,
  );

  // Reset countdown and sheet when a new errand replaces the current one.
  useEffect(() => {
    if (!job?.id) return;
    setRouteState({ status: "idle" });
    setMapError("");
    setSecondsRemaining(INITIAL_COUNTDOWN_SECONDS);
    hasAutoDeclinedRef.current = false;
  }, [job?.id]);

  // Slide the sheet up on first mount.
  useEffect(() => {
    if (!job) return;
    sheetY.setValue(screenHeight);
    Animated.timing(sheetY, {
      toValue: 0,
      duration: 420,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [job?.id, screenHeight, sheetY, job]);

  // Countdown — one tick per second. Auto-decline when it hits zero.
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

  // Pulse the accept button while time is critically low.
  useEffect(() => {
    if (!isUrgent) {
      pulse.setValue(1);
      return;
    }

    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1.025,
          duration: 380,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 1,
          duration: 380,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );

    loop.start();

    return () => {
      loop.stop();
      pulse.setValue(1);
    };
  }, [isUrgent, pulse]);

  // Keep the hardware Back button from dismissing the offer.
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
      {/* ── FULL-BLEED MAP — unchanged props and handlers ──────────── */}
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

      {/* ── FLOATING ETA PILL ──────────────────────────────────────── */}
      <View
        style={[
          styles.topPillWrap,
          { top: insets.top + 12 },
        ]}
        pointerEvents="none"
      >
        <View
          style={[
            styles.topPill,
            {
              backgroundColor: colors.surface,
              borderColor: colors.border,
            },
          ]}
        >
          <Ionicons
            name="navigate"
            size={14}
            color={colors.brand}
          />
          {combinedEtaPill ? (
            <Text
              style={[styles.topPillText, { color: colors.text }]}
              numberOfLines={1}
            >
              {combinedEtaPill}
            </Text>
          ) : routeState.status === "error" ? (
            <Text
              style={[
                styles.topPillText,
                { color: colors.danger },
              ]}
              numberOfLines={1}
            >
              Route unavailable
            </Text>
          ) : (
            <Text
              style={[
                styles.topPillText,
                { color: colors.textMuted },
              ]}
            >
              Calculating…
            </Text>
          )}
        </View>
      </View>

      {/* ── BOTTOM SHEET ───────────────────────────────────────────── */}
      <Animated.View
        style={[
          styles.sheet,
          {
            height: panelHeight,
            backgroundColor: colors.surface,
            borderColor: colors.border,
            paddingBottom: Math.max(insets.bottom, 14),
            transform: [{ translateY: sheetY }],
          },
        ]}
      >
        {/* Countdown bar across the top edge of the sheet */}
        <View
          style={[
            styles.countdownTrack,
            { backgroundColor: colors.border },
          ]}
        >
          <Animated.View
            style={[
              styles.countdownFill,
              {
                width: `${countdownProgress * 100}%`,
                backgroundColor: countdownColor,
              },
            ]}
          />
        </View>

        {/* Handle */}
        <View
          style={[styles.handle, { backgroundColor: colors.border }]}
        />

        {/* Countdown + category row */}
        <View style={styles.headerRow}>
          <View style={styles.headerCopy}>
            <Text
              style={[styles.category, { color: colors.text }]}
              numberOfLines={1}
            >
              {getTaskLabel(job)}
            </Text>
            <Text
              style={[styles.vehicle, { color: colors.textMuted }]}
              numberOfLines={1}
            >
              {getVehicleLabel(runner?.vehicleType)} · cash/prepaid
            </Text>
          </View>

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
              size={14}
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

        {/* Payout */}
        <Text
          style={[styles.payout, { color: colors.text }]}
          numberOfLines={1}
        >
          {formatPayout(job.runnerPayoutAmount, job.currency)}
        </Text>

        {/* Pickup estimate */}
        <View style={styles.estimateRow}>
          {hasRouteSummary || routeState.status === "error" ? (
            <Text
              style={[
                styles.pickupEstimate,
                {
                  color:
                    routeState.status === "error"
                      ? colors.danger
                      : colors.text,
                },
              ]}
              numberOfLines={1}
            >
              {pickupEstimate}
            </Text>
          ) : (
            <View
              style={[
                styles.skeletonPill,
                { backgroundColor: colors.border },
              ]}
            >
              <View
                style={[
                  styles.skeletonBar,
                  { backgroundColor: colors.surface },
                ]}
              />
            </View>
          )}
        </View>

        {/* Addresses */}
        <View
          style={[styles.addresses, { borderColor: colors.border }]}
        >
          <View style={styles.addressRow}>
            <View
              style={[
                styles.addressDot,
                { backgroundColor: colors.success },
              ]}
            />
            <View style={styles.addressCopy}>
              <Text
                style={[
                  styles.addressLabel,
                  { color: colors.textMuted },
                ]}
              >
                Pickup
              </Text>
              <Text
                style={[styles.addressText, { color: colors.text }]}
                numberOfLines={2}
              >
                {job.pickupLabel}
              </Text>
            </View>
          </View>

          <View
            style={[
              styles.addressConnector,
              { backgroundColor: colors.border },
            ]}
          />

          <View style={styles.addressRow}>
            <View
              style={[
                styles.addressDot,
                { backgroundColor: colors.danger },
              ]}
            />
            <View style={styles.addressCopy}>
              <Text
                style={[
                  styles.addressLabel,
                  { color: colors.textMuted },
                ]}
              >
                Drop-off
              </Text>
              <Text
                style={[styles.addressText, { color: colors.text }]}
                numberOfLines={2}
              >
                {job.destinationLabel}
              </Text>
            </View>
          </View>
        </View>

        {/* Errors */}
        {visibleError ? (
          <View
            style={[
              styles.errorRow,
              { backgroundColor: colors.surface, borderColor: colors.danger },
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

        {/* Accept / Decline */}
        <View style={styles.actions}>
          <Animated.View
            style={[
              styles.acceptWrap,
              { transform: [{ scale: pulse }] },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                busy
                  ? "Processing errand response"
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
                  opacity: busy || pressed ? 0.82 : 1,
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
          </Animated.View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Decline incoming errand"
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            onPress={() => void declineIncomingErrand()}
            style={({ pressed }) => [
              styles.declineButton,
              {
                backgroundColor: colors.surface,
                borderColor: colors.borderStrong,
                opacity: busy || pressed ? 0.72 : 1,
              },
            ]}
          >
            {incomingErrandBusy === "decline" ? (
              <ActivityIndicator color={colors.text} />
            ) : (
              <Text
                style={[styles.declineText, { color: colors.text }]}
              >
                DECLINE
              </Text>
            )}
          </Pressable>
        </View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    overflow: "hidden",
  },

  // ── ETA pill ────────────────────────────────────────────────────
  topPillWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
    zIndex: 15,
  },

  topPill: {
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

  topPillText: {
    fontSize: 13,
    fontWeight: "800",
  },

  // ── Sheet ───────────────────────────────────────────────────────
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 20,
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingHorizontal: 18,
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

  handle: {
    width: 42,
    height: 4,
    borderRadius: 2,
    alignSelf: "center",
    marginBottom: 12,
  },

  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },

  headerCopy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },

  category: {
    fontSize: 17,
    fontWeight: "900",
    letterSpacing: -0.2,
  },

  vehicle: {
    fontSize: 12.5,
    fontWeight: "600",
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
    fontSize: 12.5,
    fontWeight: "900",
    letterSpacing: 0.2,
  },

  payout: {
    fontSize: 40,
    lineHeight: 46,
    fontWeight: "900",
    marginTop: 12,
    letterSpacing: -0.6,
  },

  estimateRow: {
    marginTop: 4,
    marginBottom: 12,
    minHeight: 24,
    justifyContent: "center",
  },

  pickupEstimate: {
    fontSize: 15,
    fontWeight: "800",
  },

  skeletonPill: {
    height: 18,
    width: 140,
    borderRadius: 9,
    overflow: "hidden",
  },

  skeletonBar: {
    height: "100%",
    width: "40%",
    opacity: 0.5,
  },

  addresses: {
    borderTopWidth: 1,
    borderBottomWidth: 1,
    paddingVertical: 12,
    gap: 0,
  },

  addressRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    minHeight: 34,
  },

  addressDot: {
    width: 11,
    height: 11,
    borderRadius: 5.5,
    marginTop: 6,
  },

  addressCopy: {
    flex: 1,
    gap: 1,
  },

  addressLabel: {
    fontSize: 10.5,
    fontWeight: "800",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },

  addressText: {
    fontSize: 14.5,
    lineHeight: 20,
    fontWeight: "600",
  },

  addressConnector: {
    width: 2,
    height: 14,
    marginLeft: 4.5,
    marginVertical: 2,
    borderRadius: 1,
  },

  errorRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    borderRadius: 10,
    borderWidth: 1,
    padding: 10,
    marginTop: 10,
  },

  errorText: {
    flex: 1,
    fontSize: 11.5,
    lineHeight: 16,
    fontWeight: "700",
  },

  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginTop: "auto",
    paddingTop: 12,
  },

  acceptWrap: {
    flex: 1.35,
  },

  acceptButton: {
    minHeight: 58,
    borderRadius: 15,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 12,
  },

  acceptText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "900",
    letterSpacing: 0.6,
  },

  declineButton: {
    flex: 1,
    minHeight: 58,
    borderRadius: 15,
    borderWidth: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 12,
  },

  declineText: {
    fontSize: 14.5,
    fontWeight: "900",
    letterSpacing: 0.4,
  },
});