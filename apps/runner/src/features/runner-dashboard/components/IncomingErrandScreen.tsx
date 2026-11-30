import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import MapView, {
  Marker,
  Polyline,
  PROVIDER_GOOGLE,
  type LatLng,
  type Region,
} from "react-native-maps";

import {
  getRunnerIncomingPreviewRoute,
  type RunnerJob,
  type RunnerPreviewRoute,
} from "@/api";
import type { useRunnerDashboard } from "../useRunnerDashboard";

type Dashboard = ReturnType<typeof useRunnerDashboard>;

type Props = {
  dashboard: Dashboard;
};

type Coordinates = {
  latitude: number;
  longitude: number;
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

function distanceBetween(
  first: Coordinates,
  second: Coordinates,
): number {
  const radians = (value: number) => (value * Math.PI) / 180;
  const earthRadius = 6371000;

  const lat1 = radians(first.latitude);
  const lat2 = radians(second.latitude);
  const latDelta = lat2 - lat1;
  const lngDelta = radians(second.longitude - first.longitude);

  const value =
    Math.sin(latDelta / 2) ** 2 +
    Math.cos(lat1) *
      Math.cos(lat2) *
      Math.sin(lngDelta / 2) ** 2;

  return (
    earthRadius *
    2 *
    Math.atan2(Math.sqrt(value), Math.sqrt(1 - value))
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
  if (vehicle === "motor cycle" || vehicle === "motorcycle") {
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

  const kilometres = Math.round((meters / 1000) * 10) / 10;

  return `${Number.isInteger(kilometres) ? kilometres : kilometres.toFixed(1)}km`;
}

function getRouteCoordinates(
  route: RunnerPreviewRoute | null,
): LatLng[] {
  if (!route || !Array.isArray(route.coordinates)) {
    return [];
  }

  return route.coordinates.map(([latitude, longitude]) => ({
    latitude,
    longitude,
  }));
}

export function IncomingErrandScreen({
  dashboard,
}: Props) {
  const mapRef = useRef<MapView | null>(null);

  const lastRouteOriginRef = useRef<Coordinates | null>(null);
  const lastRouteJobIdRef = useRef<string | null>(null);
  const routeRequestIdRef = useRef(0);
  const lastFitKeyRef = useRef("");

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
  } = dashboard;

  const job = incomingErrand;

  const [previewRoute, setPreviewRoute] =
    useState<RunnerPreviewRoute | null>(null);

  const [routeLoading, setRouteLoading] = useState(false);
  const [routeError, setRouteError] = useState("");
  const [mapReady, setMapReady] = useState(false);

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

  const runnerCoordinates: Coordinates | null =
    runnerValid
      ? {
          latitude: location!.latitude,
          longitude: location!.longitude,
        }
      : null;

  const pickupCoordinates: Coordinates | null =
    pickupValid
      ? {
          latitude: pickup!.latitude!,
          longitude: pickup!.longitude!,
        }
      : null;

  const initialRegion = useMemo<Region>(() => {
    if (runnerCoordinates && pickupCoordinates) {
      const latitudeDifference = Math.abs(
        runnerCoordinates.latitude -
          pickupCoordinates.latitude,
      );

      const longitudeDifference = Math.abs(
        runnerCoordinates.longitude -
          pickupCoordinates.longitude,
      );

      return {
        latitude:
          (runnerCoordinates.latitude +
            pickupCoordinates.latitude) /
          2,
        longitude:
          (runnerCoordinates.longitude +
            pickupCoordinates.longitude) /
          2,
        latitudeDelta: Math.max(
          0.012,
          Math.min(0.16, latitudeDifference * 2.2),
        ),
        longitudeDelta: Math.max(
          0.012,
          Math.min(0.16, longitudeDifference * 2.2),
        ),
      };
    }

    const point = pickupCoordinates ?? runnerCoordinates;

    if (point) {
      return {
        latitude: point.latitude,
        longitude: point.longitude,
        latitudeDelta: 0.025,
        longitudeDelta: 0.025,
      };
    }

    return {
      latitude: -1.2921,
      longitude: 36.8219,
      latitudeDelta: 0.04,
      longitudeDelta: 0.04,
    };
  }, [
    runnerCoordinates?.latitude,
    runnerCoordinates?.longitude,
    pickupCoordinates?.latitude,
    pickupCoordinates?.longitude,
  ]);

  const routeCoordinates = useMemo(
    () => getRouteCoordinates(previewRoute),
    [previewRoute],
  );

  const pickupEstimate = previewRoute
    ? `${formatDuration(previewRoute.durationSeconds)} (${formatDistance(previewRoute.distanceMeters)})`
    : !runnerValid
      ? "Waiting for GPS..."
      : routeLoading
        ? "Calculating route..."
        : "Route unavailable";

  useEffect(() => {
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => true,
    );

    return () => subscription.remove();
  }, []);

  // Calculate the real road route from the Runner's current
  // location to the pickup. Recalculate after the Runner moves
  // at least 80 metres, rather than requesting a route on every GPS fix.
  useEffect(() => {
    if (!job) return;

    if (lastRouteJobIdRef.current !== job.id) {
      lastRouteJobIdRef.current = job.id;
      lastRouteOriginRef.current = null;
      lastFitKeyRef.current = "";

      routeRequestIdRef.current += 1;

      setPreviewRoute(null);
      setRouteError("");
      setRouteLoading(false);
    }

    if (
      !runnerCoordinates ||
      !pickupCoordinates
    ) {
      return;
    }

    const previousOrigin = lastRouteOriginRef.current;

    if (
      previousOrigin &&
      distanceBetween(previousOrigin, runnerCoordinates) < 80
    ) {
      return;
    }

    lastRouteOriginRef.current = runnerCoordinates;

    const requestId = ++routeRequestIdRef.current;
    const requestedJobId = job.id;

    setRouteLoading(true);
    setRouteError("");

    void getRunnerIncomingPreviewRoute(
      runnerCoordinates,
      pickupCoordinates,
    )
      .then((route) => {
        if (
          requestId !== routeRequestIdRef.current ||
          lastRouteJobIdRef.current !== requestedJobId
        ) {
          return;
        }

        setPreviewRoute(route);
        setRouteError("");
      })
      .catch((cause) => {
        if (
          requestId !== routeRequestIdRef.current ||
          lastRouteJobIdRef.current !== requestedJobId
        ) {
          return;
        }

        setRouteError(
          cause instanceof Error
            ? cause.message
            : "The pickup route could not be calculated.",
        );
      })
      .finally(() => {
        if (requestId === routeRequestIdRef.current) {
          setRouteLoading(false);
        }
      });
  }, [
    job?.id,
    runnerCoordinates?.latitude,
    runnerCoordinates?.longitude,
    pickupCoordinates?.latitude,
    pickupCoordinates?.longitude,
  ]);

  // Keep the route visible in the part of the map above the offer card.
  useEffect(() => {
    if (!mapReady || !job) return;

    const fitKey = previewRoute
      ? `route:${job.id}:${previewRoute.distanceMeters}:${previewRoute.durationSeconds}`
      : `markers:${job.id}:${Boolean(runnerCoordinates)}`;

    if (lastFitKeyRef.current === fitKey) return;

    const points =
      routeCoordinates.length >= 2
        ? routeCoordinates
        : [
            ...(runnerCoordinates
              ? [runnerCoordinates]
              : []),
            ...(pickupCoordinates
              ? [pickupCoordinates]
              : []),
          ];

    if (points.length >= 2) {
      mapRef.current?.fitToCoordinates(points, {
        edgePadding: {
          top: insets.top + 42,
          right: 42,
          bottom: panelHeight + insets.bottom + 26,
          left: 42,
        },
        animated: true,
      });
    } else if (pickupCoordinates || runnerCoordinates) {
      mapRef.current?.animateToRegion(
        initialRegion,
        450,
      );
    }

    lastFitKeyRef.current = fitKey;
  }, [
    mapReady,
    job?.id,
    previewRoute,
    routeCoordinates,
    runnerCoordinates?.latitude,
    runnerCoordinates?.longitude,
    pickupCoordinates?.latitude,
    pickupCoordinates?.longitude,
    panelHeight,
    insets.top,
    insets.bottom,
    initialRegion,
  ]);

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
    incomingErrandError || routeError;

  return (
    <View
      style={[
        styles.root,
        { backgroundColor: colors.paper },
      ]}
    >
      <MapView
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        provider={
          Platform.OS === "android"
            ? PROVIDER_GOOGLE
            : undefined
        }
        mapType="standard"
        initialRegion={initialRegion}
        showsUserLocation={false}
        showsMyLocationButton={false}
        showsCompass={false}
        showsScale={false}
        showsTraffic={false}
        toolbarEnabled={false}
        pitchEnabled={false}
        rotateEnabled
        scrollEnabled
        zoomEnabled
        onMapReady={() => setMapReady(true)}
      >
        {routeCoordinates.length >= 2 ? (
          <Polyline
            coordinates={routeCoordinates}
            strokeColor="#1769E0"
            strokeWidth={5}
            zIndex={3}
          />
        ) : null}

        {runnerCoordinates ? (
          <Marker
            coordinate={runnerCoordinates}
            title="Your location"
            anchor={{ x: 0.5, y: 0.5 }}
            tracksViewChanges={false}
            zIndex={5}
          >
            <View style={styles.runnerMarker}>
              <View style={styles.runnerMarkerCenter} />
            </View>
          </Marker>
        ) : null}

        {pickupCoordinates ? (
          <Marker
            coordinate={pickupCoordinates}
            title="Pickup location"
            description={job.pickupLabel}
            pinColor="#E53935"
            zIndex={6}
          />
        ) : null}
      </MapView>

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

        <Text
          style={[
            styles.pickupEstimate,
            { color: colors.text },
          ]}
          numberOfLines={1}
        >
          {pickupEstimate}
        </Text>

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
    shadowOffset: { width: 0, height: -5 },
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

  runnerMarker: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 3,
    borderColor: "#FFFFFF",
    backgroundColor: "#000535",
    alignItems: "center",
    justifyContent: "center",
    elevation: 6,
  },

  runnerMarkerCenter: {
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: "#FFFFFF",
  },
});