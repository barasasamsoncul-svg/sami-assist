import {
  ActivityIndicator,
  Animated,
  BackHandler,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";

import { useEffect, useMemo, useRef, useState } from "react";
import { Ionicons } from "@expo/vector-icons";

import { SaMiMapboxView } from "../../../../modules/sami-mapbox/src";
import type { RunnerJob } from "@/api";
import type { useRunnerDashboard } from "../useRunnerDashboard";
import { updateRunnerErrandStage } from "../errand-actions";

type Dashboard = ReturnType<typeof useRunnerDashboard>;

type ErrandStage =
  | "accepted"
  | "pickup_en_route"
  | "pickup_arrived"
  | "delivery_in_progress"
  | "completion_submitted";

type RunnerErrandJob = RunnerJob & {
  errandStage?: string | null;
  pickupArrivedAt?: string | null;
  deliveryStartedAt?: string | null;
  customerName?: string | null;
  customerRating?: number | null;
};

type Props = {
  dashboard: Dashboard;
};

function getInitialStage(job: RunnerErrandJob): ErrandStage {
  if (job.status === "completion_submitted") {
    return "completion_submitted";
  }

  switch (job.errandStage) {
    case "pickup_en_route":
    case "pickup_arrived":
    case "delivery_in_progress":
      return job.errandStage;

    case "accepted":
      return "accepted";

    default:
      return job.status === "in_progress"
        ? "delivery_in_progress"
        : "accepted";
  }
}

function formatElapsedTime(elapsedMilliseconds: number): string {
  const totalSeconds = Math.max(
    0,
    Math.floor(elapsedMilliseconds / 1000),
  );

  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const two = (value: number) => String(value).padStart(2, "0");

  return `${two(hours)}:${two(minutes)}:${two(seconds)}`;
}

function formatRouteDuration(
  seconds: number | null | undefined,
): string {
  if (
    typeof seconds !== "number" ||
    !Number.isFinite(seconds) ||
    seconds < 0
  ) {
    return "Calculating...";
  }

  const minutes = Math.ceil(seconds / 60);

  if (minutes < 1) return "<1 min";
  if (minutes < 60) return `${minutes} min`;

  const hours = Math.floor(minutes / 60);
  const remaining = minutes % 60;

  return remaining === 0
    ? `${hours} hr`
    : `${hours} hr ${remaining} min`;
}

function formatRouteDistance(
  meters: number | null | undefined,
): string {
  if (
    typeof meters !== "number" ||
    !Number.isFinite(meters) ||
    meters < 0
  ) {
    return "Distance pending";
  }

  if (meters < 1000) return `${Math.round(meters)} m`;

  const kilometres = Math.round((meters / 1000) * 10) / 10;

  return `${Number.isInteger(kilometres) ? kilometres : kilometres.toFixed(1)} km`;
}

function formatArrivalTime(
  now: number,
  durationSeconds: number | null | undefined,
): string {
  if (
    typeof durationSeconds !== "number" ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds < 0
  ) {
    return "ETA pending";
  }

  return new Date(now + durationSeconds * 1000).toLocaleTimeString(
    "en-KE",
    {
      hour: "numeric",
      minute: "2-digit",
    },
  );
}

function formatRunnerPayout(
  amount: number | null,
  currency: string,
): string {
  if (amount === null || !Number.isFinite(amount)) {
    return "Awaiting payout";
  }

  const currencyLabel =
    currency.trim().toUpperCase() === "KES"
      ? "KSh"
      : currency.trim();

  return `${currencyLabel} ${amount.toLocaleString("en-KE", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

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

export function RunnerErrandExperience({
  dashboard,
}: Props) {
  const { height: screenHeight } = useWindowDimensions();

  const {
    colors,
    insets,
    appIsActive,
    activeJob,
    location,
    mapRecenterRequestId,
    routeProfile,
    routeState,
    setRouteState,
    setVoiceInstruction,
    rememberMapCamera,
    voiceGuidanceMuted,
    setVoiceGuidanceMuted,
    loadDashboard,
  } = dashboard;

  // Incoming offers are exclusively handled by IncomingErrandScreen.
  // This screen is mounted only when an errand has already been accepted.
  const job = activeJob as RunnerErrandJob | null;

  const [localStage, setLocalStage] = useState<ErrandStage | null>(null);
  const [localPickupArrivedAt, setLocalPickupArrivedAt] =
    useState<string | null>(null);

  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [mapError, setMapError] = useState("");
  const [now, setNow] = useState(Date.now());

  const [panelExpanded, setPanelExpanded] = useState(false);
  const panelExpandedRef = useRef(false);
  const panelStartProgress = useRef(0);
  const panelProgress = useRef(new Animated.Value(0)).current;

  const serverStage = useMemo<ErrandStage>(
    () => (job ? getInitialStage(job) : "accepted"),
    [job],
  );

  const stage = localStage ?? serverStage;

  const pickupArrivedAt =
    localPickupArrivedAt ?? job?.pickupArrivedAt ?? null;

  const arrivalMilliseconds = pickupArrivedAt
    ? Date.parse(pickupArrivedAt)
    : Number.NaN;

  const waitingElapsed =
    stage === "pickup_arrived" &&
    Number.isFinite(arrivalMilliseconds)
      ? Math.max(0, now - arrivalMilliseconds)
      : 0;

  const waitingLabel = formatElapsedTime(waitingElapsed);

  // The bottom sheet has two heights. It is expanded only by a vertical
  // swipe, and the map viewport resizes above it instead of being covered.
  const collapsedPanelHeight = Math.max(116, 104 + insets.bottom);

  const expandedPanelHeight = Math.min(
    Math.max(screenHeight * 0.43, 350),
    450,
  );

  const panelTravel = Math.max(
    1,
    expandedPanelHeight - collapsedPanelHeight,
  );

  const panelHeight = panelProgress.interpolate({
    inputRange: [0, 1],
    outputRange: [collapsedPanelHeight, expandedPanelHeight],
  });

  const panelPanResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,

        onMoveShouldSetPanResponder: (_event, gesture) =>
          Math.abs(gesture.dy) > 14 &&
          Math.abs(gesture.dy) > Math.abs(gesture.dx) * 1.2,

        onPanResponderGrant: () => {
          panelProgress.stopAnimation((value) => {
            panelStartProgress.current = value;
          });
        },

        onPanResponderMove: (_event, gesture) => {
          const nextProgress = Math.max(
            0,
            Math.min(
              1,
              panelStartProgress.current -
                gesture.dy / panelTravel,
            ),
          );

          panelProgress.setValue(nextProgress);
        },

        onPanResponderRelease: (_event, gesture) => {
          const currentProgress = Math.max(
            0,
            Math.min(
              1,
              panelStartProgress.current -
                gesture.dy / panelTravel,
            ),
          );

          const shouldExpand =
            gesture.dy < -48 || gesture.vy < -0.45
              ? true
              : gesture.dy > 48 || gesture.vy > 0.45
                ? false
                : currentProgress >= 0.5;

          panelExpandedRef.current = shouldExpand;
          setPanelExpanded(shouldExpand);

          Animated.spring(panelProgress, {
            toValue: shouldExpand ? 1 : 0,
            speed: 20,
            bounciness: 3,
            useNativeDriver: false,
          }).start();
        },

        onPanResponderTerminate: () => {
          Animated.spring(panelProgress, {
            toValue: panelExpandedRef.current ? 1 : 0,
            speed: 20,
            bounciness: 3,
            useNativeDriver: false,
          }).start();
        },
      }),
    [panelProgress, panelTravel],
  );

  useEffect(() => {
    setLocalStage(null);
    setLocalPickupArrivedAt(null);
    setActionError("");
    panelExpandedRef.current = false;
    setPanelExpanded(false);
    panelProgress.setValue(0);
  }, [job?.id, panelProgress]);

  useEffect(() => {
    const interval =
      stage === "pickup_arrived"
        ? 1000
        : stage === "pickup_en_route" ||
            stage === "delivery_in_progress"
          ? 30000
          : null;

    if (interval === null) return;

    setNow(Date.now());

    const timer = setInterval(() => {
      setNow(Date.now());
    }, interval);

    return () => clearInterval(timer);
  }, [stage, pickupArrivedAt]);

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
        <ActivityIndicator color={colors.blue} size="large" />
      </View>
    );
  }

  const errandId = job.id;
  const pickup = job.pickupCoordinates;
  const destination = job.destinationCoordinates;

  const pickupValid = validCoordinates(
    pickup?.latitude,
    pickup?.longitude,
  );

  const destinationValid = validCoordinates(
    destination?.latitude,
    destination?.longitude,
  );

  const routeToPickup =
    stage === "accepted" || stage === "pickup_en_route";

  const routeToDelivery = stage === "delivery_in_progress";

  const showingDropoff =
    routeToDelivery || stage === "completion_submitted";

  const routeTarget =
    routeToPickup && pickupValid
      ? {
          latitude: pickup.latitude!,
          longitude: pickup.longitude!,
          label: job.pickupLabel,
        }
      : routeToDelivery && destinationValid
        ? {
            latitude: destination.latitude!,
            longitude: destination.longitude!,
            label: job.destinationLabel,
          }
        : null;

  const guidanceActive =
    stage === "pickup_en_route" ||
    stage === "delivery_in_progress";

  const cameraMode =
    guidanceActive
      ? "navigation"
      : stage === "pickup_arrived"
        ? "follow"
        : "free";

  const mapCenterLatitude =
    location?.latitude ??
    (pickupValid ? pickup.latitude! : -1.2921);

  const mapCenterLongitude =
    location?.longitude ??
    (pickupValid ? pickup.longitude! : 36.8219);

  const stageTitle = {
    accepted: "Errand accepted",
    pickup_en_route: "On the way to pickup",
    pickup_arrived: "Arrived at pickup",
    delivery_in_progress: "Delivery in progress",
    completion_submitted: "Awaiting confirmation",
  }[stage];

  const routeLabel = showingDropoff
    ? job.destinationLabel
    : job.pickupLabel;

  const isBusy =
    actionBusy || Boolean(dashboard.jobBusyId);

  const showManeuver =
    guidanceActive && routeState.status !== "idle";

  const arrivalSeconds =
    routeState.durationRemainingSeconds ??
    routeState.routeDurationSeconds;

  const navigationTimeLabel =
    dashboard.routeRemainingTime !== "—"
      ? dashboard.routeRemainingTime
      : formatRouteDuration(arrivalSeconds);

  const navigationDistanceLabel =
    dashboard.routeRemainingDistance !== "—"
      ? dashboard.routeRemainingDistance
      : formatRouteDistance(
          routeState.distanceRemainingMeters ??
            routeState.routeDistanceMeters,
        );

  const arrivalTimeLabel = formatArrivalTime(
    now,
    arrivalSeconds,
  );

  const isWaitingAtPickup = stage === "pickup_arrived";

  const summaryPrimary =
    stage === "completion_submitted"
      ? "Submitted"
      : isWaitingAtPickup
        ? waitingLabel
        : navigationTimeLabel;

  const summarySecondary =
    stage === "completion_submitted"
      ? "AWAITING CONFIRMATION"
      : isWaitingAtPickup
        ? "WAITING AT PICKUP"
        : `${navigationDistanceLabel} · ${arrivalTimeLabel}`;

  const customerName =
    job.customerName?.trim() || "Customer details pending";

  const customerRating =
    typeof job.customerRating === "number" &&
    Number.isFinite(job.customerRating) &&
    job.customerRating >= 0
      ? job.customerRating
      : null;

  const showRunnerPayout = stage === "accepted";

  async function runStageAction(
    action:
      | "start"
      | "arrived"
      | "start_delivery"
      | "submit_completion",
  ) {
    if (isBusy) return;

    setActionBusy(true);
    setActionError("");

    try {
      const result = await updateRunnerErrandStage(
        errandId,
        action,
      );

      if (result.errandStage) {
        setLocalStage(result.errandStage as ErrandStage);
      }

      if (result.pickupArrivedAt) {
        setLocalPickupArrivedAt(result.pickupArrivedAt);
        setNow(Date.now());
      }

      setRouteState({ status: "idle" });
      setVoiceInstruction(null);

      await loadDashboard(true);
    } catch (cause) {
      setActionError(
        cause instanceof Error
          ? cause.message
          : "The errand could not be updated.",
      );
    } finally {
      setActionBusy(false);
    }
  }

  function primaryAction() {
    switch (stage) {
      case "accepted":
        return {
          label: "START",
          icon: "navigate" as const,
          action: () => void runStageAction("start"),
        };

      case "pickup_en_route":
        return {
          label: "ARRIVED AT PICKUP",
          icon: "location" as const,
          action: () => void runStageAction("arrived"),
        };

      case "pickup_arrived":
        return {
          label: "START DELIVERY",
          icon: "bicycle" as const,
          action: () => void runStageAction("start_delivery"),
        };

      case "delivery_in_progress":
        return {
          label: "COMPLETE ERRAND",
          icon: "checkmark-circle" as const,
          action: () => void runStageAction("submit_completion"),
        };

      default:
        return null;
    }
  }

  const action = primaryAction();

  return (
    <View
      style={[
        styles.root,
        { backgroundColor: colors.paper },
      ]}
    >
      {/* The map occupies only the space above the sheet. */}
      <Animated.View
        style={[
          styles.mapViewport,
          { bottom: panelHeight },
        ]}
      >
        <SaMiMapboxView
          style={StyleSheet.absoluteFill}
          accessToken={
            process.env.EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN?.trim() ?? ""
          }
          mapStyleURL={dashboard.mapStyleURL}
          initialLatitude={mapCenterLatitude}
          initialLongitude={mapCenterLongitude}
          initialZoom={15.5}
          initialBearing={0}
          showUserLocation={Boolean(location)}
          hasUserLocation={Boolean(location)}
          userLatitude={location?.latitude ?? mapCenterLatitude}
          userLongitude={location?.longitude ?? mapCenterLongitude}
          userBearing={location?.bearing ?? 0}
          userSpeedMetersPerSecond={
            location?.speedMetersPerSecond ?? 0
          }
          userHorizontalAccuracyMeters={
            location?.horizontalAccuracyMeters ?? 0
          }
          hasUserBearing={location?.bearing != null}
          recenterRequestId={mapRecenterRequestId}
          showCompass={false}
          showScaleBar={false}
          screenActive={appIsActive}
          navigationActive={guidanceActive}
          cameraMode={cameraMode}
          puckBearing="course"
          locationPulsingEnabled={Boolean(location)}
          hasRouteDestination={Boolean(routeTarget)}
          routeDestinationLatitude={routeTarget?.latitude ?? 0}
          routeDestinationLongitude={routeTarget?.longitude ?? 0}
          routeDestinationLabel={routeTarget?.label ?? ""}
          routeProfile={routeProfile}
          voiceGuidanceMuted={voiceGuidanceMuted}
          onMapReady={() => setMapError("")}
          onMapError={(event) => {
            setMapError(event.nativeEvent.message);
          }}
          onCameraChanged={(event) => {
            rememberMapCamera(event.nativeEvent);
          }}
          onRouteChanged={(event) => {
            setRouteState(event.nativeEvent);
          }}
          onVoiceInstructionChanged={(event) => {
            setVoiceInstruction(event.nativeEvent);
          }}
        />
      </Animated.View>

      {/* Persistent top overlay: menu, current stage, call and voice. */}
      <View
        pointerEvents="box-none"
        style={[
          styles.mapHeader,
          { top: insets.top + 10 },
        ]}
      >
        <View
          style={[
            styles.mapControlButton,
            {
              backgroundColor: colors.surface,
              borderColor: colors.border,
            },
          ]}
          accessibilityLabel="Menu"
        >
          <Ionicons name="menu" size={24} color={colors.text} />
        </View>

        <View
          style={[
            styles.stagePill,
            {
              backgroundColor: colors.surface,
              borderColor: colors.border,
            },
          ]}
        >
          <View
            style={[
              styles.stageDot,
              {
                backgroundColor:
                  stage === "completion_submitted"
                    ? colors.success
                    : colors.blue,
              },
            ]}
          />
          <Text
            style={[
              styles.stagePillText,
              { color: colors.text },
            ]}
            numberOfLines={1}
          >
            {stageTitle.toUpperCase()}
          </Text>
        </View>

        <View style={styles.mapHeaderActions}>
          <View
            style={[
              styles.mapControlButton,
              {
                backgroundColor: colors.surface,
                borderColor: colors.border,
              },
            ]}
            accessibilityLabel="Call customer"
          >
            <Ionicons
              name="call-outline"
              size={21}
              color={colors.text}
            />
          </View>

          {guidanceActive ? (
            <Pressable
              accessibilityRole="switch"
              accessibilityLabel={
                voiceGuidanceMuted
                  ? "Unmute voice guidance"
                  : "Mute voice guidance"
              }
              accessibilityState={{
                checked: !voiceGuidanceMuted,
              }}
              onPress={() =>
                setVoiceGuidanceMuted(
                  (current) => !current,
                )
              }
              style={[
                styles.mapIconButton,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                },
              ]}
            >
              <Ionicons
                name={
                  voiceGuidanceMuted
                    ? "volume-mute-outline"
                    : "volume-high-outline"
                }
                color={colors.text}
                size={20}
              />
            </Pressable>
          ) : null}
        </View>
      </View>

      {/* Live road instruction. This remains above the moving sheet. */}
      {showManeuver ? (
        <View
          style={[
            styles.maneuverCard,
            {
              top: insets.top + 62,
              backgroundColor: colors.brand,
              borderColor: colors.brand,
            },
          ]}
        >
          <View style={styles.maneuverIconWrap}>
            <Ionicons
              name="navigate"
              color="#FFFFFF"
              size={38}
            />
          </View>

          <View style={styles.maneuverCopy}>
            <Text style={styles.maneuverDistance}>
              {dashboard.nextManeuverDistance || "Next turn"}
            </Text>

            <Text
              style={styles.maneuverText}
              numberOfLines={2}
            >
              {routeState.status === "error"
                ? routeState.message || "Route unavailable"
                : dashboard.routeInstruction}
            </Text>
          </View>
        </View>
      ) : null}

      {/* Expandable panel: swipe up to expand, swipe down to collapse. */}
      <Animated.View
        style={[
          styles.panel,
          {
            height: panelHeight,
            backgroundColor: colors.surface,
            borderColor: colors.border,
            paddingBottom: Math.max(insets.bottom, 12),
          },
        ]}
        {...panelPanResponder.panHandlers}
      >
        <View
          style={[
            styles.handle,
            { backgroundColor: colors.borderStrong },
          ]}
        />

        {/* This summary is the entire collapsed panel content. */}
        <View style={styles.sheetSummary}>
          <Text
            style={[
              styles.sheetSummaryPrimary,
              { color: colors.text },
            ]}
            numberOfLines={1}
          >
            {summaryPrimary}
          </Text>

          <Text
            style={[
              styles.sheetSummarySecondary,
              { color: colors.textMuted },
            ]}
            numberOfLines={1}
          >
            {summarySecondary}
          </Text>
        </View>

        {panelExpanded ? (
          <View style={styles.sheetDetails}>
            <View style={styles.detailAddressRow}>
              <Ionicons
                name="location"
                size={22}
                color={colors.blue}
              />

              <View style={styles.detailAddressCopy}>
                <Text
                  style={[
                    styles.detailAddressLabel,
                    { color: colors.textMuted },
                  ]}
                >
                  {showingDropoff
                    ? "DROP-OFF LOCATION"
                    : "PICKUP LOCATION"}
                </Text>

                <Text
                  style={[
                    styles.detailAddressValue,
                    { color: colors.text },
                  ]}
                  numberOfLines={2}
                >
                  {routeLabel}
                </Text>
              </View>
            </View>

            <View style={styles.customerRow}>
              <Ionicons
                name="person-circle-outline"
                size={25}
                color={colors.iconMuted}
              />

              <Text
                style={[
                  styles.customerNameText,
                  { color: colors.text },
                ]}
                numberOfLines={1}
              >
                {customerName}
              </Text>

              {customerRating !== null ? (
                <View style={styles.customerRating}>
                  <Ionicons
                    name="star"
                    size={14}
                    color={colors.amber}
                  />
                  <Text
                    style={[
                      styles.customerRatingText,
                      { color: colors.text },
                    ]}
                  >
                    {customerRating.toFixed(1)}
                  </Text>
                </View>
              ) : null}
            </View>

            {showRunnerPayout ? (
              <View
                style={[
                  styles.earningsRow,
                  { borderColor: colors.border },
                ]}
              >
                <Text
                  style={[
                    styles.earningsLabel,
                    { color: colors.textMuted },
                  ]}
                >
                  NET PAYOUT · TAX INCLUDED
                </Text>

                <Text
                  style={[
                    styles.earningsValue,
                    { color: colors.success },
                  ]}
                  numberOfLines={1}
                >
                  {formatRunnerPayout(
                    job.runnerPayoutAmount,
                    job.currency,
                  )}
                </Text>
              </View>
            ) : null}

            {stage === "completion_submitted" ? (
              <View
                style={[
                  styles.confirmationNotice,
                  { backgroundColor: colors.successSoft },
                ]}
              >
                <Ionicons
                  name="time-outline"
                  size={19}
                  color={colors.success}
                />

                <Text
                  style={[
                    styles.confirmationText,
                    { color: colors.text },
                  ]}
                >
                  Waiting for Admin/customer confirmation.
                </Text>
              </View>
            ) : null}

            {action ? (
              <Pressable
                disabled={isBusy}
                onPress={action.action}
                style={({ pressed }) => [
                  styles.sheetActionButton,
                  {
                    backgroundColor: colors.brand,
                    opacity:
                      isBusy || pressed ? 0.75 : 1,
                  },
                ]}
              >
                {isBusy ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <>
                    <Ionicons
                      name={action.icon}
                      color="#FFFFFF"
                      size={20}
                    />

                    <Text style={styles.primaryButtonText}>
                      {action.label}
                    </Text>
                  </>
                )}
              </Pressable>
            ) : null}

            {actionError || mapError ? (
              <Text
                style={[
                  styles.errorText,
                  { color: colors.danger },
                ]}
                numberOfLines={2}
              >
                {actionError || mapError}
              </Text>
            ) : null}
          </View>
        ) : null}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    overflow: "hidden",
  },

  mapViewport: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
  },

  mapHeader: {
    position: "absolute",
    left: 12,
    right: 12,
    zIndex: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },

  mapHeaderActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },

  mapControlButton: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    elevation: 5,
  },

  stagePill: {
    minHeight: 38,
    maxWidth: "50%",
    paddingHorizontal: 13,
    borderRadius: 20,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    elevation: 5,
  },

  stageDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },

  stagePillText: {
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 0.65,
  },

  mapIconButton: {
    width: 42,
    height: 42,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    elevation: 5,
  },

  maneuverCard: {
    position: "absolute",
    left: 12,
    right: 12,
    zIndex: 9,
    minHeight: 88,
    paddingHorizontal: 15,
    paddingVertical: 12,
    borderRadius: 17,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    elevation: 8,
  },

  maneuverIconWrap: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },

  maneuverCopy: {
    flex: 1,
    gap: 4,
  },

  maneuverDistance: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "700",
  },

  maneuverText: {
    color: "#FFFFFF",
    fontSize: 18,
    lineHeight: 23,
    fontWeight: "800",
  },

  panel: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 20,
    borderTopLeftRadius: 25,
    borderTopRightRadius: 25,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingHorizontal: 18,
    paddingTop: 9,
    overflow: "hidden",
    elevation: 18,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: -5 },
    shadowOpacity: 0.16,
    shadowRadius: 15,
  },

  handle: {
    alignSelf: "center",
    width: 42,
    height: 4,
    borderRadius: 4,
    marginBottom: 8,
  },

  sheetSummary: {
    alignItems: "center",
    justifyContent: "center",
    paddingTop: 2,
    paddingBottom: 10,
    gap: 3,
  },

  sheetSummaryPrimary: {
    fontSize: 29,
    lineHeight: 35,
    fontWeight: "900",
    fontVariant: ["tabular-nums"],
    textAlign: "center",
  },

  sheetSummarySecondary: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: "700",
    textAlign: "center",
  },

  sheetDetails: {
    gap: 12,
    paddingTop: 5,
    paddingHorizontal: 2,
  },

  detailAddressRow: {
    minHeight: 51,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
  },

  detailAddressCopy: {
    flex: 1,
    gap: 3,
  },

  detailAddressLabel: {
    fontSize: 9,
    fontWeight: "900",
    letterSpacing: 0.75,
  },

  detailAddressValue: {
    fontSize: 14,
    lineHeight: 19,
    fontWeight: "800",
  },

  customerRow: {
    minHeight: 35,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },

  customerNameText: {
    flex: 1,
    fontSize: 13,
    fontWeight: "800",
  },

  customerRating: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },

  customerRatingText: {
    fontSize: 12,
    fontWeight: "900",
  },

  earningsRow: {
    minHeight: 55,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },

  earningsLabel: {
    flex: 1,
    fontSize: 9,
    fontWeight: "900",
    letterSpacing: 0.55,
  },

  earningsValue: {
    fontSize: 21,
    fontWeight: "900",
  },

  sheetActionButton: {
    minHeight: 54,
    width: "100%",
    borderRadius: 15,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 16,
    marginTop: 1,
  },

  primaryButtonText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 0.7,
  },

  confirmationNotice: {
    borderRadius: 13,
    paddingVertical: 10,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
  },

  confirmationText: {
    flex: 1,
    fontSize: 11,
    lineHeight: 15,
    fontWeight: "700",
  },

  errorText: {
    fontSize: 10,
    lineHeight: 14,
    fontWeight: "700",
  },
});
