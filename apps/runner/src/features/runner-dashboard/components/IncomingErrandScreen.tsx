
import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";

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
    ? "shop & deliver"
    : "pick up & deliver";
}

function getVehicleLabel(value?: string | null): string {
  const vehicle = value?.trim().toLowerCase();

  if (!vehicle) return "motorbike";

  if (
    vehicle === "motor cycle" ||
    vehicle === "motorcycle"
  ) {
    return "motorbike";
  }

  if (vehicle === "bicycle") return "bike";

  if (vehicle === "car" || vehicle === "van") {
    return "vehicle";
  }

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
  if (!Number.isFinite(seconds) || seconds < 0) {
    return "Calculating";
  }

  const minutes = Math.ceil(seconds / 60);

  if (minutes < 1) return "Less than 1 min";

  if (minutes < 60) {
    return `${minutes} ${minutes === 1 ? "min" : "mins"}`;
  }

  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;

  if (remainingMinutes === 0) {
    return `${hours} ${hours === 1 ? "hr" : "hrs"}`;
  }

  return `${hours} hr ${remainingMinutes} mins`;
}

function formatDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) {
    return "Calculating";
  }

  if (meters < 1000) {
    return `${Math.round(meters)}m`;
  }

  const kilometres =
    Math.round((meters / 1000) * 10) / 10;

  return `${Number.isInteger(kilometres)
    ? kilometres
    : kilometres.toFixed(1)}km`;
}

export function IncomingErrandScreen({
  dashboard,
}: Props) {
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
    useState<SaMiRouteChangedEvent>({
      status: "idle",
    });

  const [mapError, setMapError] = useState("");

  const panelHeight = Math.min(
    Math.max(screenHeight * 0.58, 390),
    530,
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

  const pickupEstimate = hasRouteSummary
    ? `${formatDuration(
        routeState.routeDurationSeconds!,
      )} (${formatDistance(
        routeState.routeDistanceMeters!,
      )})`
    : routeState.status === "error"
      ? "Route unavailable"
      : "Calculating route...";

  // Clear the previous route summary when a different errand arrives.
  useEffect(() => {
    setRouteState({ status: "idle" });
    setMapError("");
  }, [job?.id]);

  // Prevent the hardware Back button from dismissing an incoming offer.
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
        <ActivityIndicator
          size="large"
          color={colors.blue}
        />
      </View>
    );
  }

  const busy = incomingErrandBusy !== null;

  const visibleError =
    incomingErrandError ||
    mapError ||
    (routeState.status === "error"
      ? routeState.message ||
        "The pickup route could not be calculated."
      : "");

  return (
    <View
      style={[
        styles.root,
        { backgroundColor: colors.paper },
      ]}
    >
      {/* FULL-PAGE MAPBOX PREVIEW */}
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
          runnerValid
            ? location!.latitude
            : mapCenterLatitude
        }
        userLongitude={
          runnerValid
            ? location!.longitude
            : mapCenterLongitude
        }
        userBearing={location?.bearing ?? 0}
        userSpeedMetersPerSecond={
          location?.speedMetersPerSecond ?? 0
        }
        userHorizontalAccuracyMeters={
          location?.horizontalAccuracyMeters ?? 0
        }
        hasUserBearing={
          Boolean(runnerValid && location?.bearing != null)
        }
        screenActive={mapScreenActive}
        navigationActive={false}
        cameraMode="follow"
        puckBearing="course"
        locationPulsingEnabled={false}
        hasRouteDestination={pickupValid}
        routeDestinationLatitude={
          pickupValid ? pickup!.latitude! : 0
        }
        routeDestinationLongitude={
          pickupValid ? pickup!.longitude! : 0
        }
        routeDestinationLabel={job.pickupLabel}
        routeProfile={routeProfile}
        voiceGuidanceMuted={true}
        onMapReady={() => {
          setMapError("");
        }}
        onMapError={(event) => {
          setMapError(event.nativeEvent.message);
        }}
        onRouteChanged={(event) => {
          setRouteState(event.nativeEvent);
        }}
      />

      {/* INCOMING ERRAND DETAILS */}
      <View
        style={[
          styles.detailsCard,
          {
            height: panelHeight,
            backgroundColor: colors.surface,
            borderColor: colors.border,
            paddingBottom: Math.max(insets.bottom, 14),
          },
        ]}
      >
        {/* CATEGORY / VEHICLE / PAYMENT */}
        <View style={styles.topRow}>
          <View style={styles.categoryAndVehicle}>
            <Text
              style={[
                styles.category,
                { color: colors.text },
              ]}
              numberOfLines={1}
            >
              {getTaskLabel(job)}
            </Text>

            <Text
              style={[
                styles.vehicle,
                { color: colors.text },
              ]}
              numberOfLines={1}
            >
              {getVehicleLabel(runner?.vehicleType)}
            </Text>
          </View>

          <Text
            style={[
              styles.payment,
              { color: colors.textMuted },
            ]}
            numberOfLines={1}
          >
            cash/prepaid
          </Text>
        </View>

        <View
          style={[
            styles.divider,
            { backgroundColor: colors.border },
          ]}
        />

        {/* RUNNER PAYOUT */}
        <Text
          style={[
            styles.payout,
            { color: colors.text },
          ]}
          numberOfLines={1}
        >
          {formatPayout(
            job.runnerPayoutAmount,
            job.currency,
          )}
        </Text>

        {/* MAPBOX ROAD ETA AND DISTANCE TO PICKUP */}
        <Text
          style={[
            styles.pickupEstimate,
            { color: colors.text },
          ]}
          numberOfLines={1}
        >
          {pickupEstimate}
        </Text>

        {/* PICKUP AND DESTINATION ADDRESSES */}
        <View
          style={[
            styles.addresses,
            { borderColor: colors.border },
          ]}
        >
          <View style={styles.addressRow}>
            <View
              style={[
                styles.addressDot,
                { backgroundColor: colors.success },
              ]}
            />

            <Text
              style={[
                styles.addressText,
                { color: colors.text },
              ]}
              numberOfLines={2}
            >
              {job.pickupLabel}
            </Text>
          </View>

          <View style={styles.addressRow}>
            <View
              style={[
                styles.addressDot,
                { backgroundColor: colors.danger },
              ]}
            />

            <Text
              style={[
                styles.addressText,
                { color: colors.text },
              ]}
              numberOfLines={2}
            >
              {job.destinationLabel}
            </Text>
          </View>
        </View>

        {/* ERRORS */}
        {visibleError ? (
          <Text
            style={[
              styles.errorText,
              { color: colors.danger },
            ]}
            numberOfLines={2}
          >
            {visibleError}
          </Text>
        ) : null}

        {/* ACCEPT / DECLINE */}
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Accept incoming errand"
            disabled={busy}
            onPress={() => void acceptIncomingErrand()}
            style={({ pressed }) => [
              styles.acceptButton,
              {
                backgroundColor: colors.brand,
                opacity: busy || pressed ? 0.72 : 1,
              },
            ]}
          >
            {incomingErrandBusy === "accept" ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <Text style={styles.acceptText}>
                ACCEPT
              </Text>
            )}
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Decline incoming errand"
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
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    overflow: "hidden",
  },

  detailsCard: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 20,
    borderTopLeftRadius: 25,
    borderTopRightRadius: 25,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingHorizontal: 18,
    paddingTop: 20,
    elevation: 18,
    shadowColor: "#000000",
    shadowOffset: {
      width: 0,
      height: -5,
    },
    shadowOpacity: 0.16,
    shadowRadius: 15,
  },

  topRow: {
    minHeight: 32,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },

  categoryAndVehicle: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },

  category: {
    flexShrink: 1,
    fontSize: 15,
    fontWeight: "900",
  },

  vehicle: {
    flexShrink: 0,
    fontSize: 14,
    fontWeight: "500",
  },

  payment: {
    flexShrink: 0,
    fontSize: 13,
    fontWeight: "500",
  },

  divider: {
    height: 1,
    marginTop: 14,
    marginBottom: 16,
  },

  payout: {
    fontSize: 39,
    lineHeight: 47,
    fontWeight: "900",
  },

  pickupEstimate: {
    fontSize: 19,
    lineHeight: 25,
    fontWeight: "800",
    marginTop: 5,
    marginBottom: 17,
  },

  addresses: {
    borderTopWidth: 1,
    borderBottomWidth: 1,
    paddingVertical: 13,
    gap: 13,
  },

  addressRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    minHeight: 34,
  },

  addressDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    marginLeft: 2,
  },

  addressText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 21,
    fontWeight: "600",
  },

  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginTop: 16,
  },

  acceptButton: {
    flex: 1,
    minHeight: 58,
    borderRadius: 15,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 12,
  },

  acceptText: {
    color: "#FFFFFF",
    fontSize: 14,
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
    fontSize: 14,
    fontWeight: "900",
    letterSpacing: 0.6,
  },

  errorText: {
    fontSize: 10,
    lineHeight: 14,
    fontWeight: "700",
    marginTop: 8,
  },
});
