import {
  ActivityIndicator,
  BackHandler,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { useEffect, useMemo, useState } from "react";
import { Ionicons } from "@expo/vector-icons";
import { SaMiMapboxView } from "../../../../modules/sami-mapbox/src";
import type { RunnerJob } from "@/api";
import type { useRunnerDashboard } from "../useRunnerDashboard";
import { money, titleCase } from "../utils";
import { updateRunnerErrandStage } from "../errand-actions";

type Dashboard = ReturnType<typeof useRunnerDashboard>;

type ErrandStage =
  | "incoming"
  | "accepted"
  | "pickup_en_route"
  | "pickup_arrived"
  | "delivery_in_progress"
  | "completion_submitted";

type RunnerErrandJob = RunnerJob & {
  taskType?: string | null;
  errandType?: string | null;
  errandStage?: string | null;
  pickupArrivedAt?: string | null;
  deliveryStartedAt?: string | null;
};

type Props = {
  dashboard: Dashboard;
};

const DAY_MAP_STYLE = "mapbox://styles/mapbox/streets-v12";
const NIGHT_MAP_STYLE = "mapbox://styles/mapbox/dark-v11";

function getInitialStage(job: RunnerErrandJob): ErrandStage {
  if (job.status === "completion_submitted") {
    return "completion_submitted";
  }

  const stage = job.errandStage;

  if (
    stage === "pickup_en_route" ||
    stage === "pickup_arrived" ||
    stage === "delivery_in_progress"
  ) {
    return stage;
  }

  if (job.status === "in_progress") {
    return "delivery_in_progress";
  }

  return "accepted";
}

function formatElapsedTime(elapsedMilliseconds: number): string {
  const totalSeconds = Math.max(
    0,
    Math.floor(elapsedMilliseconds / 1000),
  );

  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const two = (value: number) =>
    String(value).padStart(2, "0");

  return (
    two(hours) +
    ":" +
    two(minutes) +
    ":" +
    two(seconds)
  );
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

function getIncomingTaskLabel(job: RunnerErrandJob): string {
  const taskText = [
    job.taskType,
    job.errandType,
    job.title,
    job.category,
    job.description,
  ]
    .filter(
      (value) =>
        typeof value === "string" &&
        value.trim().length > 0,
    )
    .join(" ")
    .toLowerCase()
    .replace(/[_-]+/g, " ");

  return /\b(shop|shopping)\b/.test(taskText)
    ? "SHOP & DELIVER"
    : "PICK UP & DELIVER";
}

function formatVehicleLabel(value?: string | null): string {
  const vehicle = value?.trim().toLowerCase();

  if (!vehicle) return "MOTORBIKE";

  if (
    vehicle === "motorbike" ||
    vehicle === "motor cycle"
  ) {
    return "MOTORBIKE";
  }

  if (vehicle === "bike" || vehicle === "bicycle") {
    return "BIKE";
  }

  if (vehicle === "vehicle" || vehicle === "car") {
    return "VEHICLE";
  }

  return titleCase(vehicle).toUpperCase();
}

function formatIncomingPayout(
  value: number | null,
  currency: string,
): string {
  if (value === null || !Number.isFinite(value)) {
    return "Awaiting payout";
  }

  const currencyLabel =
    currency.toUpperCase() === "KES"
      ? "KSh"
      : currency;

  return (
    currencyLabel +
    " " +
    value.toLocaleString("en-KE", {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    })
  );
}

function formatPickupEstimate(
  duration: string | null,
  distance: string | null,
): string {
  if (!duration || !distance) {
    return "Calculating pickup route...";
  }

  const normalizedDuration = duration.replace(
    /^(\d+) min$/,
    (_match, value: string) =>
      value + " " + (Number(value) === 1 ? "min" : "mins"),
  );

  return normalizedDuration + " (" + distance + ")";
}

export function RunnerErrandExperience({
  dashboard,
}: Props) {
  const { height: screenHeight } = useWindowDimensions();

  const {
    colors,
    insets,
    mode,
    appIsActive,
    incomingErrand,
    activeJob,
    incomingErrandBusy,
    incomingErrandError,
    acceptIncomingErrand,
    declineIncomingErrand,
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

  const job = (activeJob ?? incomingErrand) as
    | RunnerErrandJob
    | null;

  const isIncoming = Boolean(incomingErrand && !activeJob);

  const [localStage, setLocalStage] =
    useState<ErrandStage | null>(null);

  const [localPickupArrivedAt, setLocalPickupArrivedAt] =
    useState<string | null>(null);

  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [mapError, setMapError] = useState("");
  const [now, setNow] = useState(Date.now());

  const serverStage = useMemo<ErrandStage>(() => {
    if (!job) return "incoming";
    if (isIncoming) return "incoming";
    return getInitialStage(job);
  }, [job, isIncoming]);

  const stage = isIncoming
    ? "incoming"
    : localStage ?? serverStage;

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

  useEffect(() => {
    setLocalStage(null);
    setLocalPickupArrivedAt(null);
    setActionError("");
  }, [job?.id]);

  useEffect(() => {
    if (stage !== "pickup_arrived") return;

    setNow(Date.now());

    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);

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
          { backgroundColor: colors.paper },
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
    stage === "incoming" ||
    stage === "accepted" ||
    stage === "pickup_en_route";

  const routeToDelivery =
    stage === "delivery_in_progress";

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

  const panelHeight = isIncoming
    ? Math.min(
        Math.max(screenHeight * 0.5, 350),
        470,
      )
    : Math.min(
        Math.max(screenHeight * 0.275, 220),
        285,
      );

  const mapStyleURL =
    mode === "dark"
      ? NIGHT_MAP_STYLE
      : DAY_MAP_STYLE;

  const mapCenterLatitude =
    location?.latitude ??
    (pickupValid ? pickup.latitude! : -1.2921);

  const mapCenterLongitude =
    location?.longitude ??
    (pickupValid ? pickup.longitude! : 36.8219);

  const stageTitle = {
    incoming: "New errand",
    accepted: "Errand accepted",
    pickup_en_route: "On the way to pickup",
    pickup_arrived: "Arrived at pickup",
    delivery_in_progress: "Delivery in progress",
    completion_submitted: "Awaiting confirmation",
  }[stage];

  const routeLabel = routeToDelivery
    ? job.destinationLabel
    : job.pickupLabel;

  const isBusy =
    actionBusy ||
    Boolean(dashboard.jobBusyId) ||
    Boolean(incomingErrandBusy);

  const showManeuver =
    guidanceActive &&
    routeState.status !== "idle";

  // These figures come from the live road route to the pickup.
  // They are not the total pickup-to-customer errand distance.
  const pickupEstimate = formatPickupEstimate(
    dashboard.routeRemainingTime,
    dashboard.routeRemainingDistance,
  );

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
        setLocalStage(
          result.errandStage as ErrandStage,
        );
      }

      if (result.pickupArrivedAt) {
        setLocalPickupArrivedAt(
          result.pickupArrivedAt,
        );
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

  async function handleAccept() {
    if (isBusy) return;

    setActionError("");

    try {
      await acceptIncomingErrand();
    } catch (cause) {
      setActionError(
        cause instanceof Error
          ? cause.message
          : "This errand could not be accepted.",
      );
    }
  }

  async function handleDecline() {
    if (isBusy) return;

    setActionError("");

    try {
      await declineIncomingErrand();
    } catch (cause) {
      setActionError(
        cause instanceof Error
          ? cause.message
          : "This errand could not be declined.",
      );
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
          action: () =>
            void runStageAction("submit_completion"),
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
      <SaMiMapboxView
        style={StyleSheet.absoluteFill}
        accessToken={
          process.env.EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN?.trim() ?? ""
        }
        mapStyleURL={mapStyleURL}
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
        routeDestinationLatitude={
          routeTarget?.latitude ?? 0
        }
        routeDestinationLongitude={
          routeTarget?.longitude ?? 0
        }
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

      {!isIncoming ? (
        <View
          pointerEvents="box-none"
          style={[
            styles.mapHeader,
            { top: insets.top + 10 },
          ]}
        >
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
            >
              {stageTitle.toUpperCase()}
            </Text>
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
      ) : null}

      {showManeuver ? (
        <View
          style={[
            styles.maneuverCard,
            {
              top: insets.top + 58,
              backgroundColor: colors.surface,
              borderColor: colors.border,
            },
          ]}
        >
          <Text
            style={[
              styles.maneuverEyebrow,
              { color: colors.textMuted },
            ]}
          >
            {routeToDelivery ? "TO CUSTOMER" : "TO PICKUP"}
          </Text>

          <Text
            style={[
              styles.maneuverText,
              { color: colors.text },
            ]}
            numberOfLines={2}
          >
            {routeState.status === "active"
              ? routeState.nextInstruction ||
                "Continue along the highlighted route"
              : routeState.status === "error"
                ? routeState.message ||
                  "Route calculation failed"
                : "Calculating the road route..."}
          </Text>

          <View style={styles.maneuverMetrics}>
            <Text
              style={[
                styles.metricText,
                { color: colors.textMuted },
              ]}
            >
              {dashboard.routeRemainingDistance || "—"}
            </Text>

            <Text
              style={[
                styles.metricText,
                { color: colors.textMuted },
              ]}
            >
              {dashboard.routeRemainingTime || "—"}
            </Text>
          </View>
        </View>
      ) : null}

      {/* Bottom errand panel */}
      <View
        style={[
          styles.panel,
          {
            height: panelHeight,
            backgroundColor: colors.surface,
            borderColor: colors.border,
            // The incoming card reaches the physical bottom edge.
            paddingBottom: isIncoming
              ? 0
              : Math.max(insets.bottom, 14),
          },
        ]}
      >
        {!isIncoming ? (
          <View
            style={[
              styles.handle,
              { backgroundColor: colors.borderStrong },
            ]}
          />
        ) : null}

        {isIncoming ? (
          <>
            {/* Task type and transport */}
            <View style={styles.incomingTopRow}>
              <Text
                style={[
                  styles.incomingTaskLabel,
                  { color: colors.text },
                ]}
                numberOfLines={1}
              >
                {getIncomingTaskLabel(job)}
              </Text>

              <View
                style={[
                  styles.vehiclePill,
                  { backgroundColor: colors.brand },
                ]}
              >
                <Text style={styles.vehicleLabel}>
                  {formatVehicleLabel(
                    dashboard.runner?.vehicleType,
                  )}
                </Text>
              </View>
            </View>

            {/* Runner payout */}
            <Text
              style={[
                styles.incomingPayout,
                { color: colors.text },
              ]}
              numberOfLines={1}
            >
              {formatIncomingPayout(
                job.runnerPayoutAmount,
                job.currency,
              )}
            </Text>

            {/* Time and distance to pickup only */}
            <View style={styles.pickupEtaRow}>
              <Ionicons
                name="time-outline"
                size={19}
                color={colors.iconMuted}
              />

              <Text
                style={[
                  styles.pickupEtaText,
                  { color: colors.textMuted },
                ]}
                numberOfLines={1}
              >
                {pickupEstimate}
              </Text>
            </View>

            {/* Pickup and customer destination */}
            <View
              style={[
                styles.routeSummary,
                { borderColor: colors.border },
              ]}
            >
              <View style={styles.routeRow}>
                <View
                  style={[
                    styles.routeMarker,
                    { backgroundColor: colors.success },
                  ]}
                />

                <View style={styles.routeCopy}>
                  <Text
                    style={[
                      styles.routeLabel,
                      { color: colors.textMuted },
                    ]}
                  >
                    PICK UP
                  </Text>

                  <Text
                    style={[
                      styles.routeValue,
                      { color: colors.text },
                    ]}
                    numberOfLines={2}
                  >
                    {job.pickupLabel}
                  </Text>
                </View>
              </View>

              <View
                style={[
                  styles.routeConnector,
                  { borderColor: colors.borderStrong },
                ]}
              />

              <View style={styles.routeRow}>
                <View
                  style={[
                    styles.routeMarker,
                    { backgroundColor: colors.blue },
                  ]}
                />

                <View style={styles.routeCopy}>
                  <Text
                    style={[
                      styles.routeLabel,
                      { color: colors.textMuted },
                    ]}
                  >
                    DROP OFF
                  </Text>

                  <Text
                    style={[
                      styles.routeValue,
                      { color: colors.text },
                    ]}
                    numberOfLines={2}
                  >
                    {job.destinationLabel}
                  </Text>
                </View>
              </View>
            </View>

            {/* Request errors appear above the decision buttons */}
            {actionError ||
            incomingErrandError ||
            mapError ? (
              <Text
                style={[
                  styles.errorText,
                  { color: colors.danger },
                ]}
                numberOfLines={2}
              >
                {actionError ||
                  incomingErrandError ||
                  mapError}
              </Text>
            ) : null}

            {/* Actions stay at the bottom of the request card */}
            <View style={styles.incomingActions}>
              <Pressable
                disabled={isBusy}
                onPress={() => void handleAccept()}
                style={({ pressed }) => [
                  styles.primaryButton,
                  {
                    backgroundColor: colors.brand,
                    opacity:
                      isBusy || pressed ? 0.75 : 1,
                  },
                ]}
              >
                {incomingErrandBusy === "accept" ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <Text style={styles.primaryButtonText}>
                    ACCEPT
                  </Text>
                )}
              </Pressable>

              <Pressable
                disabled={isBusy}
                onPress={() => void handleDecline()}
                style={({ pressed }) => [
                  styles.secondaryButton,
                  styles.incomingDeclineButton,
                  {
                    borderColor: colors.borderStrong,
                    backgroundColor: colors.surface,
                    opacity:
                      isBusy || pressed ? 0.65 : 1,
                  },
                ]}
              >
                {incomingErrandBusy === "decline" ? (
                  <ActivityIndicator color={colors.text} />
                ) : (
                  <Text
                    style={[
                      styles.secondaryButtonText,
                      { color: colors.text },
                    ]}
                  >
                    DECLINE
                  </Text>
                )}
              </Pressable>
            </View>
          </>
        ) : (
          <>
            <View style={styles.compactHeader}>
              <View style={styles.compactTitleBlock}>
                <Text
                  style={[
                    styles.eyebrow,
                    { color: colors.textMuted },
                  ]}
                >
                  {stageTitle.toUpperCase()}
                </Text>

                <Text
                  style={[
                    styles.compactTitle,
                    { color: colors.text },
                  ]}
                  numberOfLines={1}
                >
                  {job.title}
                </Text>

                <Text
                  style={[
                    styles.compactSubtitle,
                    { color: colors.textMuted },
                  ]}
                  numberOfLines={1}
                >
                  {stage === "pickup_arrived"
                    ? "Pickup waiting time"
                    : stage === "completion_submitted"
                      ? "Submitted successfully"
                      : routeLabel}
                </Text>
              </View>

              <Text
                style={[
                  styles.compactPayout,
                  { color: colors.success },
                ]}
                numberOfLines={1}
              >
                {money(
                  job.runnerPayoutAmount,
                  job.currency,
                )}
              </Text>
            </View>

            {stage === "pickup_arrived" ? (
              <View style={styles.waitingBlock}>
                <Text
                  style={[
                    styles.waitingLabel,
                    { color: colors.textMuted },
                  ]}
                >
                  WAITING TIME
                </Text>

                <Text
                  style={[
                    styles.waitingClock,
                    { color: colors.text },
                  ]}
                >
                  {pickupArrivedAt
                    ? waitingLabel
                    : "--:--:--"}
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
                  size={20}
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
                  styles.compactPrimaryButton,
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
          </>
        )}

        {!isIncoming &&
        (actionError || incomingErrandError || mapError) ? (
          <Text
            style={[
              styles.errorText,
              { color: colors.danger },
            ]}
            numberOfLines={2}
          >
            {actionError ||
              incomingErrandError ||
              mapError}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    overflow: "hidden",
  },

  mapHeader: {
    position: "absolute",
    left: 14,
    right: 14,
    zIndex: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },

  stagePill: {
    minHeight: 38,
    paddingHorizontal: 13,
    borderRadius: 20,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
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
    letterSpacing: 0.75,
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
    left: 14,
    right: 14,
    zIndex: 9,
    padding: 12,
    borderRadius: 16,
    borderWidth: 1,
    elevation: 7,
  },

  maneuverEyebrow: {
    fontSize: 9,
    fontWeight: "900",
    letterSpacing: 0.8,
  },

  maneuverText: {
    marginTop: 4,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "800",
  },

  maneuverMetrics: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 7,
  },

  metricText: {
    fontSize: 11,
    fontWeight: "700",
  },

  panel: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 20,
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingHorizontal: 17,
    paddingTop: 10,
    elevation: 18,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: -5 },
    shadowOpacity: 0.16,
    shadowRadius: 15,
  },

  handle: {
    alignSelf: "center",
    width: 42,
    height: 4,
    borderRadius: 4,
    marginBottom: 12,
  },

  incomingTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    marginBottom: 7,
  },

  incomingTaskLabel: {
    flex: 1,
    fontSize: 13,
    fontWeight: "900",
    letterSpacing: 0.45,
  },

  vehiclePill: {
    minHeight: 30,
    borderRadius: 16,
    paddingHorizontal: 13,
    alignItems: "center",
    justifyContent: "center",
  },

  vehicleLabel: {
    color: "#FFFFFF",
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 0.65,
  },

  incomingPayout: {
    fontSize: 29,
    lineHeight: 35,
    fontWeight: "900",
    marginBottom: 2,
  },

  pickupEtaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 11,
  },

  pickupEtaText: {
    fontSize: 13,
    fontWeight: "800",
  },

  eyebrow: {
    fontSize: 9,
    fontWeight: "900",
    letterSpacing: 0.85,
  },

  routeSummary: {
    borderWidth: 1,
    borderRadius: 15,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 10,
    gap: 7,
  },

  routeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 35,
  },

  routeMarker: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },

  routeCopy: {
    flex: 1,
    gap: 2,
  },

  routeLabel: {
    fontSize: 8,
    fontWeight: "900",
    letterSpacing: 0.6,
  },

  routeValue: {
    fontSize: 12,
    fontWeight: "800",
  },

  routeConnector: {
    height: 7,
    borderLeftWidth: 1,
    borderStyle: "dashed",
    marginLeft: 4,
  },

  incomingActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: "auto",
  },

  incomingDeclineButton: {
    flex: 1,
    minWidth: 0,
  },

  secondaryButton: {
    minHeight: 54,
    minWidth: 104,
    borderRadius: 15,
    borderWidth: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 15,
  },

  secondaryButtonText: {
    fontSize: 11,
    fontWeight: "900",
    letterSpacing: 0.6,
  },

  primaryButton: {
    flex: 1,
    minHeight: 54,
    borderRadius: 15,
    justifyContent: "center",
    alignItems: "center",
    flexDirection: "row",
    gap: 9,
    paddingHorizontal: 16,
  },

  primaryButtonText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "900",
    letterSpacing: 0.7,
  },

  compactHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginBottom: 10,
  },

  compactTitleBlock: {
    flex: 1,
    gap: 2,
  },

  compactTitle: {
    fontSize: 17,
    fontWeight: "900",
  },

  compactSubtitle: {
    fontSize: 11,
    fontWeight: "700",
  },

  compactPayout: {
    fontSize: 12,
    fontWeight: "900",
  },

  compactPrimaryButton: {
    minHeight: 54,
    width: "100%",
    alignSelf: "center",
    borderRadius: 15,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 16,
    marginTop: "auto",
  },

  waitingBlock: {
    alignItems: "center",
    justifyContent: "center",
    marginVertical: 2,
  },

  waitingLabel: {
    fontSize: 9,
    fontWeight: "900",
    letterSpacing: 0.9,
  },

  waitingClock: {
    fontSize: 27,
    fontWeight: "900",
    fontVariant: ["tabular-nums"],
    marginTop: 1,
  },

  confirmationNotice: {
    borderRadius: 13,
    paddingVertical: 10,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    marginTop: 8,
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
    marginTop: 6,
  },
});