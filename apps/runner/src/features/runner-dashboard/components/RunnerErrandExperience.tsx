
import {
  Alert,
  Linking,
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

type NavigationArrivalNotice = "pickup" | "dropoff" | "waypoint" | null;

type RunnerErrandJob = RunnerJob & {
  errandStage?: string | null;
  pickupArrivedAt?: string | null;
  deliveryStartedAt?: string | null;
  customerName?: string | null;
  customerRating?: number | null;
};

type Props = {
  dashboard: Dashboard;
  panelHeight: Animated.Value;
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
  const totalSeconds = Math.max(0, Math.floor(elapsedMilliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(hours)}:${two(minutes)}:${two(seconds)}`;
}

function formatRouteDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) {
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

export function formatRouteDistance(
  distanceMeters?: number | null,
): string | null {
  if (
    distanceMeters == null ||
    !Number.isFinite(distanceMeters) ||
    distanceMeters < 0
  ) {
    return null;
  }

  if (distanceMeters < 1000) {
    const roundedMeters = Math.ceil(distanceMeters / 10) * 10;

    return roundedMeters >= 1000
      ? "1 km"
      : `${roundedMeters} m`;
  }

  const kilometres = Math.round(distanceMeters / 100) / 10;

  return `${kilometres.toFixed(1).replace(/\.0$/, "")} km`;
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
    { hour: "numeric", minute: "2-digit" },
  );
}

function formatRunnerPayout(amount: number | null, currency: string): string {
  if (amount === null || !Number.isFinite(amount)) return "Awaiting payout";
  const currencyLabel =
    currency.trim().toUpperCase() === "KES" ? "KSh" : currency.trim();
  return `${currencyLabel} ${amount.toLocaleString("en-KE", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

export function RunnerErrandExperience({
  dashboard,
  panelHeight,
}: Props) {
  const { height: screenHeight } = useWindowDimensions();
  const {
    colors,
    insets,
    activeJob,
    routeState,
    setRouteState,
    setVoiceInstruction,
    setWorkspaceExpanded,
    loadDashboard,
    voiceGuidanceMuted,
    setVoiceGuidanceMuted,
    cameraFollowing,
    setCameraFollowing,
    setMapRecenterRequestId,
  } = dashboard;

  const job = activeJob as RunnerErrandJob | null;
  const [localStage, setLocalStage] = useState<ErrandStage | null>(null);
  const [localPickupArrivedAt, setLocalPickupArrivedAt] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [now, setNow] = useState(Date.now());
  const [panelExpanded, setPanelExpanded] = useState(false);

  // Arrival notifications remain visible after the one-shot native event
  // has passed. The Runner's explicit stage action clears the notification.
  const [navigationArrivalNotice, setNavigationArrivalNotice] =
    useState<NavigationArrivalNotice>(null);

  const previousArrivalFlagsRef = useRef({
    arrival: false,
    waypoint: false,
  });

  const panelExpandedRef = useRef(false);
  const panelStartHeight = useRef(0);
  const collapsedPanelHeight = useRef(0);
  const expandedPanelHeight = useRef(0);
  const autoStartAttemptedJob = useRef<string | null>(null);

  const serverStage = useMemo<ErrandStage>(
    () => (job ? getInitialStage(job) : "accepted"),
    [job],
  );
  const stage = localStage ?? serverStage;

  const offRouteNotice = (() => {
    switch (routeState.offRouteStatus) {
      case "suspected_off_route":
        return {
          title: "Checking route position",
          description:
            "Verifying your location before confirming a route departure.",
          icon: "alert-circle-outline" as const,
          color: colors.warning,
          background: colors.warningSoft,
        };

      case "off_route":
        return {
          title: "You are off route",
          description:
            "You are away from the active route. Follow the map's current directions.",
          icon: "warning-outline" as const,
          color: colors.danger,
          background: colors.dangerSoft,
        };

      case "recovering":
        return {
          title: "Route reacquired",
          description:
            "Your position is back near the route. Confirming stable tracking.",
          icon: "navigate-circle-outline" as const,
          color: colors.warning,
          background: colors.warningSoft,
        };

      default:
        return null;
    }
  })();

  const arrivalPrompt = (() => {
    switch (navigationArrivalNotice) {
      case "pickup":
        return {
          title: "Pickup reached",
          description:
            "You appear to have reached the pickup location. Expand this panel and tap ARRIVED to confirm.",
        };

      case "dropoff":
        return {
          title: "Destination reached",
          description:
            "You appear to have reached the drop-off. Expand this panel and tap COMPLETE ERRAND when the handoff is finished.",
        };

      case "waypoint":
        return {
          title: "Waypoint reached",
          description:
            "You have reached the intermediate stop. Continue toward the final destination.",
        };

      default:
        return null;
    }
  })();

  const pickupArrivedAt =
    localPickupArrivedAt ?? job?.pickupArrivedAt ?? null;
  const arrivalMilliseconds = pickupArrivedAt
    ? Date.parse(pickupArrivedAt)
    : Number.NaN;
  const waitingElapsed =
    stage === "pickup_arrived" && Number.isFinite(arrivalMilliseconds)
      ? Math.max(0, now - arrivalMilliseconds)
      : 0;
  const waitingLabel = formatElapsedTime(waitingElapsed);

  const showingDropoff =
    stage === "delivery_in_progress" ||
    stage === "completion_submitted";
  const routeLabel = showingDropoff
    ? job?.destinationLabel ?? ""
    : job?.pickupLabel ?? "";

  const arrivalSeconds =
    routeState.durationRemainingSeconds ?? routeState.routeDurationSeconds;
  const navigationTimeLabel =
    dashboard.routeRemainingTime !== "—"
      ? dashboard.routeRemainingTime
      : formatRouteDuration(arrivalSeconds);
  const navigationDistanceCandidate =
    dashboard.routeRemainingDistance !== "â€”"
      ? dashboard.routeRemainingDistance
      : formatRouteDistance(
          routeState.routeProjectionRemainingMeters ??
            routeState.distanceRemainingMeters ??
            routeState.routeDistanceMeters,
        );
  const navigationDistanceLabel =
    typeof navigationDistanceCandidate === "string" &&
    navigationDistanceCandidate.trim() !== "" &&
    navigationDistanceCandidate.trim().toLowerCase() !== "null" &&
    navigationDistanceCandidate.trim().toLowerCase() !== "undefined"
      ? navigationDistanceCandidate.trim()
      : null;
  const arrivalTimeLabel = formatArrivalTime(now, arrivalSeconds);

  const isWaitingAtPickup = stage === "pickup_arrived";
  const summaryPrimary =
    stage === "completion_submitted"
      ? "Submitted"
      : isWaitingAtPickup
        ? waitingLabel
        : navigationTimeLabel;
  const summarySecondary =
    isWaitingAtPickup || stage === "completion_submitted"
      ? ""
      : `${navigationDistanceLabel ?? "Distance pending"} · ${arrivalTimeLabel}`;

  const customerName = job?.customerName?.trim() ?? "";
  const customerRating =
    typeof job?.customerRating === "number" &&
    Number.isFinite(job.customerRating) &&
    job.customerRating >= 0
      ? job.customerRating
      : null;
  const showRunnerPayout =
    stage !== "delivery_in_progress" &&
    stage !== "completion_submitted";
  const isBusy = actionBusy || Boolean(dashboard.jobBusyId);

  const action =
    stage === "pickup_en_route"
      ? {
          label: "ARRIVED",
          icon: "location-outline" as const,
          action: () => void runStageAction("arrived"),
        }
      : stage === "pickup_arrived"
        ? {
            label: "START",
            icon: "navigate" as const,
            action: () => void runStageAction("start_delivery"),
          }
        : stage === "delivery_in_progress"
          ? {
              label: "COMPLETE ERRAND",
              icon: "checkmark-circle" as const,
              action: () => void runStageAction("submit_completion"),
            }
          : null;

  const collapsedContent = (
    <>
      <View style={styles.handle} />

      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          width: "100%",
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Call customer"
          onPress={() => {
            const phone = job?.customerPhone?.trim();
            if (!phone) {
              Alert.alert(
                "Customer phone unavailable",
                "A contact number has not been provided for this errand.",
              );
              return;
            }
            void Linking.openURL(`tel:${phone}`).catch(() => {
              Alert.alert(
                "Call unavailable",
                "Your device could not open the phone dialer.",
              );
            });
          }}
          style={({ pressed }) => ({
            width: 43,
            height: 43,
            borderRadius: 22,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.paper,
            alignItems: "center",
            justifyContent: "center",
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <Ionicons name="call-outline" size={20} color={colors.text} />
        </Pressable>

        <View
          style={[styles.sheetSummary, { flex: 1, minWidth: 0 }]}
        >
          <Text
            style={[styles.sheetSummaryPrimary, { color: colors.text }]}
            numberOfLines={1}
          >
            {summaryPrimary}
          </Text>

          {summarySecondary ? (
            <Text
              style={[
                styles.sheetSummarySecondary,
                { color: colors.textMuted },
              ]}
              numberOfLines={1}
            >
              {summarySecondary}
            </Text>
          ) : null}
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open Runner menu"
          accessibilityHint="Opens the Runner workspace. Compass, sound and road-report controls remain on the map."
          onPress={() => setWorkspaceExpanded(true)}
          style={({ pressed }) => ({
            width: 43,
            height: 43,
            borderRadius: 22,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.paper,
            alignItems: "center",
            justifyContent: "center",
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <Ionicons name="menu" size={22} color={colors.text} />
        </Pressable>
      </View>

      {offRouteNotice ? (
        <View
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            paddingHorizontal: 12,
            paddingVertical: 10,
            marginBottom: 9,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: offRouteNotice.color,
            backgroundColor: offRouteNotice.background,
          }}
        >
          <Ionicons
            name={offRouteNotice.icon}
            size={22}
            color={offRouteNotice.color}
          />

          <View style={{ flex: 1, gap: 2 }}>
            <Text
              style={{
                color: offRouteNotice.color,
                fontSize: 12,
                fontWeight: "900",
              }}
            >
              {offRouteNotice.title}
            </Text>

            <Text
              style={{
                color: colors.text,
                fontSize: 11,
                lineHeight: 16,
                fontWeight: "600",
              }}
            >
              {offRouteNotice.description}
            </Text>
          </View>
        </View>
      ) : null}

      {arrivalPrompt ? (
        <View
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            paddingHorizontal: 12,
            paddingVertical: 10,
            marginBottom: 9,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: colors.success,
            backgroundColor: colors.surface,
          }}
        >
          <Ionicons
            name="checkmark-circle"
            size={22}
            color={colors.success}
          />

          <View style={{ flex: 1, gap: 2 }}>
            <Text
              style={{
                color: colors.success,
                fontSize: 12,
                fontWeight: "900",
              }}
            >
              {arrivalPrompt.title}
            </Text>

            <Text
              style={{
                color: colors.text,
                fontSize: 11,
                lineHeight: 16,
                fontWeight: "600",
              }}
            >
              {arrivalPrompt.description}
            </Text>
          </View>
        </View>
      ) : null}
    </>
  );

  const expandedDetails = (
    <View style={styles.sheetDetails}>
      <View style={styles.detailAddressRow}>
        <Ionicons name="location" size={22} color={colors.blue} />
        <View style={styles.detailAddressCopy}>
          <Text
            style={[
              styles.detailAddressLabel,
              { color: colors.textMuted },
            ]}
          >
            {showingDropoff ? "DROP-OFF LOCATION" : "PICKUP LOCATION"}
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
        {customerName ? (
          <Text
            style={[
              styles.customerNameText,
              { color: colors.text },
            ]}
            numberOfLines={1}
          >
            {customerName}
          </Text>
        ) : null}

        {customerRating !== null ? (
          <View style={styles.customerRating}>
            <Ionicons name="star" size={14} color={colors.amber} />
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
              job?.runnerPayoutAmount ?? null,
              job?.currency ?? "KES",
            )}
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
              opacity: isBusy || pressed ? 0.75 : 1,
            },
          ]}
        >
          {isBusy ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <>
              <Ionicons name={action.icon} color="#FFFFFF" size={20} />
              <Text style={styles.primaryButtonText}>{action.label}</Text>
            </>
          )}
        </Pressable>
      ) : null}

      {actionError ? (
        <Text
          style={[styles.errorText, { color: colors.danger }]}
          numberOfLines={2}
        >
          {actionError}
        </Text>
      ) : null}
    </View>
  );

  const measurementStyle = [
    styles.panelMeasure,
    { paddingBottom: Math.max(insets.bottom, 12) },
  ];

  function applyCollapsedMeasurement(height: number) {
    const measured = Math.max(1, Math.ceil(height));
    collapsedPanelHeight.current = measured;
    if (!panelExpandedRef.current) panelHeight.setValue(measured);
    if (expandedPanelHeight.current < measured) {
      expandedPanelHeight.current = measured;
    }
  }

  function applyExpandedMeasurement(height: number) {
    // The content determines the expanded height. The screen limit only
    // prevents the sheet extending beyond the safe viewport.
    const maxHeight = Math.max(1, screenHeight - insets.top - 12);
    const measured = Math.min(
      Math.max(collapsedPanelHeight.current, Math.ceil(height)),
      maxHeight,
    );
    expandedPanelHeight.current = measured;
    if (panelExpandedRef.current) {
      Animated.spring(panelHeight, {
        toValue: measured,
        speed: 20,
        bounciness: 3,
        useNativeDriver: false,
      }).start();
    }
  }

  const panelPanResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_event, gesture) =>
          Math.abs(gesture.dy) > 14 &&
          Math.abs(gesture.dy) > Math.abs(gesture.dx) * 1.2,

        onPanResponderGrant: () => {
          panelHeight.stopAnimation((value) => {
            panelStartHeight.current = value;
          });
        },

        onPanResponderMove: (_event, gesture) => {
          const collapsed = collapsedPanelHeight.current;
          const expanded = Math.max(collapsed, expandedPanelHeight.current);
          if (collapsed <= 0) return;
          panelHeight.setValue(
            Math.max(
              collapsed,
              Math.min(expanded, panelStartHeight.current - gesture.dy),
            ),
          );
        },

        onPanResponderRelease: (_event, gesture) => {
          const collapsed = collapsedPanelHeight.current;
          const expanded = Math.max(collapsed, expandedPanelHeight.current);
          if (collapsed <= 0) return;

          const currentHeight = Math.max(
            collapsed,
            Math.min(expanded, panelStartHeight.current - gesture.dy),
          );
          const shouldExpand =
            gesture.dy < -48 || gesture.vy < -0.45
              ? true
              : gesture.dy > 48 || gesture.vy > 0.45
                ? false
                : currentHeight >= (collapsed + expanded) / 2;

          panelExpandedRef.current = shouldExpand;
          setPanelExpanded(shouldExpand);
          Animated.spring(panelHeight, {
            toValue: shouldExpand ? expanded : collapsed,
            speed: 20,
            bounciness: 3,
            useNativeDriver: false,
          }).start();
        },

        onPanResponderTerminate: () => {
          Animated.spring(panelHeight, {
            toValue: panelExpandedRef.current
              ? expandedPanelHeight.current
              : collapsedPanelHeight.current,
            speed: 20,
            bounciness: 3,
            useNativeDriver: false,
          }).start();
        },
      }),
    [panelHeight],
  );

  useEffect(() => {
    setLocalStage(null);
    setLocalPickupArrivedAt(null);
    setActionError("");
    panelExpandedRef.current = false;
    setPanelExpanded(false);
    autoStartAttemptedJob.current = null;
    collapsedPanelHeight.current = 0;
    expandedPanelHeight.current = 0;
    panelHeight.setValue(0);
  }, [job?.id, panelHeight]);

  // Clear the previous arrival notification when the errand or its stage
  // changes. This never changes the server-side errand stage.
  useEffect(() => {
    setNavigationArrivalNotice(null);
  }, [job?.id, stage]);

  // Consume only the rising edge of each native one-shot event. The native
  // route progress observer emits false on ordinary subsequent updates.
  const destinationArrival =
    routeState.status === "active" &&
    routeState.arrivalNotice === true;

  const waypointArrival =
    routeState.status === "active" &&
    routeState.waypointArrivalNotice === true;

  useEffect(() => {
    const previous = previousArrivalFlagsRef.current;

    const destinationArrivalRaised =
      destinationArrival && !previous.arrival;

    const waypointArrivalRaised =
      waypointArrival && !previous.waypoint;

    previousArrivalFlagsRef.current = {
      arrival: destinationArrival,
      waypoint: waypointArrival,
    };

    if (destinationArrivalRaised) {
      if (stage === "pickup_en_route") {
        setNavigationArrivalNotice("pickup");
      } else if (stage === "delivery_in_progress") {
        setNavigationArrivalNotice("dropoff");
      }
    } else if (waypointArrivalRaised) {
      setNavigationArrivalNotice("waypoint");
    }
  }, [
    destinationArrival,
    waypointArrival,
    stage,
  ]);

  useEffect(() => {
    const interval =
      stage === "pickup_arrived"
        ? 1000
        : stage === "pickup_en_route" || stage === "delivery_in_progress"
          ? 30000
          : null;
    if (interval === null) return;

    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), interval);
    return () => clearInterval(timer);
  }, [stage, pickupArrivedAt]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => true,
    );
    return () => subscription.remove();
  }, []);

  // Accept immediately starts the pickup leg through the existing server
  // transition; no extra initial Start button is rendered.
  useEffect(() => {
    if (
      !job ||
      serverStage !== "accepted" ||
      autoStartAttemptedJob.current === job.id
    ) {
      return;
    }

    autoStartAttemptedJob.current = job.id;
    setActionBusy(true);
    setActionError("");
    void updateRunnerErrandStage(job.id, "start")
      .then(async (result) => {
        if (result.errandStage) {
          setLocalStage(result.errandStage as ErrandStage);
        }
        setRouteState({ status: "idle" });
        setVoiceInstruction(null);
        await loadDashboard(true);
      })
      .catch((cause) => {
        setActionError(
          cause instanceof Error
            ? cause.message
            : "The pickup journey could not be started.",
        );
      })
      .finally(() => setActionBusy(false));
  }, [
    job?.id,
    serverStage,
    loadDashboard,
    setRouteState,
    setVoiceInstruction,
  ]);

  if (!job) return null;

  async function runStageAction(
    actionType: "arrived" | "start_delivery" | "submit_completion",
  ) {
    const currentJob = job;
    if (!currentJob || isBusy) return;

    setActionBusy(true);
    setActionError("");
    try {
      const result = await updateRunnerErrandStage(currentJob.id, actionType);
      if (result.errandStage) {
        setLocalStage(result.errandStage as ErrandStage);
      }
      if (result.pickupArrivedAt) {
        setLocalPickupArrivedAt(result.pickupArrivedAt);
        setNow(Date.now());
      }
      setNavigationArrivalNotice(null);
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

  return (
    <View pointerEvents="box-none" style={styles.root}>

      {/* Collapsed measurement (invisible) */}
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={measurementStyle}
        onLayout={(event) =>
          applyCollapsedMeasurement(event.nativeEvent.layout.height)
        }
      >
        {collapsedContent}
      </View>

      {/* Expanded measurement (invisible) */}
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={measurementStyle}
        onLayout={(event) =>
          applyExpandedMeasurement(event.nativeEvent.layout.height)
        }
      >
        {collapsedContent}
        {expandedDetails}
      </View>

      {/* Live bottom panel */}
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
        {collapsedContent}
        {panelExpanded ? expandedDetails : null}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFill,
    overflow: "visible",
  },

  panelMeasure: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    opacity: 0,
    paddingHorizontal: 18,
    paddingTop: 9,
    backgroundColor: "transparent",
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
    backgroundColor: "#AAB1BF",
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
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "700",
  },
  customerRow: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  customerNameText: {
    flexShrink: 1,
    fontSize: 15,
    fontWeight: "800",
  },
  customerRating: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  customerRatingText: {
    fontSize: 13,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },
  sheetUtilityActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    marginLeft: "auto",
  },
  utilityIcon: {
    width: 37,
    height: 37,
    borderRadius: 19,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  earningsRow: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 9,
    gap: 3,
  },
  earningsLabel: {
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 0.7,
  },
  earningsValue: {
    fontSize: 25,
    lineHeight: 30,
    fontWeight: "900",
    fontVariant: ["tabular-nums"],
  },
  sheetActionButton: {
    minHeight: 54,
    borderRadius: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
    paddingHorizontal: 16,
  },
  primaryButtonText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "900",
    letterSpacing: 0.55,
  },
  errorText: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: "700",
  },
  voiceGuidanceControl: {
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    minHeight: 34,
    paddingHorizontal: 13,
    borderRadius: 18,
    borderWidth: 1,
    marginBottom: 8,
  },
});
