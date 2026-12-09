import {
  ActivityIndicator,
  Alert,
  Animated,
  BackHandler,
  Linking,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";

import type { RunnerJob } from "@/api";
import {
  runnerElevation,
  runnerMotion,
  runnerRadii,
  runnerSpacing,
  runnerTouchTargets,
  runnerTypography,
} from "@/theme";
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

/**
 * Temporary presentation-only fields. RunnerJob currently does not contain
 * transport/payment fields. Keep these two values isolated here so they can
 * be replaced by API-backed values later without changing the screen UI.
 */
const ERRAND_PRESENTATION_MOCK = {
  transportLabel: "Motorbike",
  paymentLabel: "Prepaid",
} as const;

function getInitialStage(job: RunnerErrandJob): ErrandStage {
  if (job.status === "completion_submitted") return "completion_submitted";

  switch (job.errandStage) {
    case "pickup_en_route":
    case "pickup_arrived":
    case "delivery_in_progress":
      return job.errandStage;
    case "accepted":
      return "accepted";
    default:
      return job.status === "in_progress" ? "delivery_in_progress" : "accepted";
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
    return "Calculating";
  }
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 1) return "Under 1 min";
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "min" : "mins"}`;
  const hours = Math.floor(minutes / 60);
  const remaining = minutes % 60;
  return remaining === 0 ? `${hours} hr` : `${hours} hr ${remaining} min`;
}

function pluralizeMinutes(label: string): string {
  return label.replace(/\b(\d+)\s+min\b/g, (_match, count: string) =>
    `${count} ${count === "1" ? "min" : "mins"}`,
  );
}

export function formatRouteDistance(distanceMeters?: number | null): string | null {
  if (
    distanceMeters == null ||
    !Number.isFinite(distanceMeters) ||
    distanceMeters < 0
  ) {
    return null;
  }

  if (distanceMeters < 1000) {
    const roundedMeters = Math.ceil(distanceMeters / 10) * 10;
    return roundedMeters >= 1000 ? "1 km" : `${roundedMeters} m`;
  }

  const kilometres = Math.round(distanceMeters / 100) / 10;
  return `${kilometres.toFixed(1).replace(/\.0$/, "")} km`;
}

function formatArrivalTime(now: number, durationSeconds: number | null | undefined): string {
  if (
    typeof durationSeconds !== "number" ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds < 0
  ) {
    return "ETA pending";
  }

  return new Date(now + durationSeconds * 1000).toLocaleTimeString("en-KE", {
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatRunnerPayout(amount: number | null, currency: string): string {
  if (amount === null || !Number.isFinite(amount)) return "Awaiting payout";
  const currencyLabel = currency.trim().toUpperCase() === "KES" ? "KSh" : currency.trim();
  return `${currencyLabel} ${amount.toLocaleString("en-KE", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

function formatCategory(category: string): string {
  const normalized = category.trim().replace(/[_-]+/g, " ");
  return normalized ? normalized.replace(/\b\w/g, (letter) => letter.toUpperCase()) : "Errand";
}

function getStageLabel(stage: ErrandStage): string {
  switch (stage) {
    case "accepted":
      return "Starting pickup journey";
    case "pickup_en_route":
      return "On the way to pickup";
    case "pickup_arrived":
      return "At pickup location";
    case "delivery_in_progress":
      return "Delivery in progress";
    case "completion_submitted":
      return "Completion submitted";
  }
}

function getStageShortLabel(stage: ErrandStage): string {
  switch (stage) {
    case "accepted":
      return "Accepted";
    case "pickup_en_route":
      return "Pickup journey";
    case "pickup_arrived":
      return "At pickup";
    case "delivery_in_progress":
      return "Delivering";
    case "completion_submitted":
      return "Submitted";
  }
}

export function RunnerErrandExperience({ dashboard, panelHeight }: Props) {
  const { height: screenHeight } = useWindowDimensions();
  const {
    colors,
    insets,
    activeJob,
    routeState,
    setRouteState,
    setVoiceInstruction,
    loadDashboard,
    jobBusyId,
  } = dashboard;

  const job = activeJob as RunnerErrandJob | null;
  const [localStage, setLocalStage] = useState<ErrandStage | null>(null);
  const [localPickupArrivedAt, setLocalPickupArrivedAt] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [now, setNow] = useState(Date.now());
  const [panelExpanded, setPanelExpanded] = useState(false);
  const [navigationArrivalNotice, setNavigationArrivalNotice] =
    useState<NavigationArrivalNotice>(null);

  const previousArrivalFlagsRef = useRef({ arrival: false, waypoint: false });
  const panelExpandedRef = useRef(false);
  const panelStartHeight = useRef(0);
  const autoStartAttemptedJob = useRef<string | null>(null);

  const collapsedPanelHeight = 150 + Math.max(insets.bottom, runnerSpacing.sm);
  const expandedPanelHeight = Math.max(
    collapsedPanelHeight,
    screenHeight - insets.top - runnerSpacing.md,
  );

  const serverStage = useMemo<ErrandStage>(
    () => (job ? getInitialStage(job) : "accepted"),
    [job],
  );
  const stage = localStage ?? serverStage;
  const stageLabel = getStageLabel(stage);
  const showingDropoff = stage === "delivery_in_progress" || stage === "completion_submitted";
  const pickupArrivedAt = localPickupArrivedAt ?? job?.pickupArrivedAt ?? null;
  const arrivalMilliseconds = pickupArrivedAt ? Date.parse(pickupArrivedAt) : Number.NaN;
  const waitingElapsed =
    stage === "pickup_arrived" && Number.isFinite(arrivalMilliseconds)
      ? Math.max(0, now - arrivalMilliseconds)
      : 0;

  const arrivalSeconds = routeState.durationRemainingSeconds ?? routeState.routeDurationSeconds;
  const hasActiveRouteEta =
    routeState.status === "active" &&
    typeof arrivalSeconds === "number" &&
    Number.isFinite(arrivalSeconds) &&
    arrivalSeconds >= 0;

  const navigationTimeLabel = hasActiveRouteEta
    ? typeof dashboard.routeRemainingTime === "string" && dashboard.routeRemainingTime !== "—"
      ? pluralizeMinutes(dashboard.routeRemainingTime)
      : formatRouteDuration(arrivalSeconds)
    : routeState.status === "requesting"
      ? "Calculating"
      : routeState.status === "waiting_for_location"
        ? "Waiting for GPS"
        : "Route loading";

  const navigationDistanceCandidate = hasActiveRouteEta
    ? dashboard.routeRemainingDistance !== "—" && dashboard.routeRemainingDistance !== "â€”"
      ? dashboard.routeRemainingDistance
      : formatRouteDistance(
          routeState.routeProjectionRemainingMeters ??
            routeState.distanceRemainingMeters ??
            routeState.routeDistanceMeters,
        )
    : null;

  const navigationDistanceLabel =
    typeof navigationDistanceCandidate === "string" &&
    navigationDistanceCandidate.trim() !== "" &&
    navigationDistanceCandidate.trim().toLowerCase() !== "null" &&
    navigationDistanceCandidate.trim().toLowerCase() !== "undefined"
      ? navigationDistanceCandidate.trim()
      : null;

  const arrivalTimeLabel = hasActiveRouteEta ? formatArrivalTime(now, arrivalSeconds) : "—";
  const isWaitingAtPickup = stage === "pickup_arrived";
  const summaryPrimary =
    stage === "completion_submitted"
      ? "Submitted"
      : isWaitingAtPickup
        ? formatElapsedTime(waitingElapsed)
        : navigationTimeLabel;
  const summaryDistance =
    isWaitingAtPickup || stage === "completion_submitted" ? "—" : navigationDistanceLabel ?? "—";
  const summaryArrival =
    isWaitingAtPickup || stage === "completion_submitted" ? "—" : arrivalTimeLabel;
  const summarySecondary =
    summaryDistance !== "—" && summaryArrival !== "—"
      ? `${summaryDistance} · ${summaryArrival.toLowerCase()}`
      : summaryDistance !== "—"
        ? summaryDistance
        : summaryArrival !== "—"
          ? summaryArrival.toLowerCase()
          : stage === "completion_submitted"
            ? "Errand handed off"
            : stageLabel;

  const etaColor =
    routeState.trafficLevel === "heavy" || routeState.trafficLevel === "severe"
      ? colors.danger
      : routeState.trafficLevel === "moderate"
        ? colors.warning
        : colors.text;

  const customerName = job?.customerName?.trim() || "Customer name unavailable";
  const customerPhone = job?.customerPhone?.trim() || "";
  const customerRating =
    typeof job?.customerRating === "number" &&
    Number.isFinite(job.customerRating) &&
    job.customerRating >= 0
      ? job.customerRating
      : null;
  const isBusy = actionBusy || Boolean(jobBusyId);
  const categoryLabel = job ? formatCategory(job.category) : "Errand";

  const arrivalPrompt = (() => {
    switch (navigationArrivalNotice) {
      case "pickup":
        return {
          title: "Pickup location reached",
          description: "Confirm arrival when you are safely at the pickup point.",
        };
      case "dropoff":
        return {
          title: "Delivery destination reached",
          description: "Complete the handoff, then submit the errand as complete.",
        };
      case "waypoint":
        return {
          title: "Waypoint reached",
          description: "Continue following the route to the final destination.",
        };
      default:
        return null;
    }
  })();

  const animatePanelTo = useCallback(
    (expand: boolean) => {
      panelExpandedRef.current = expand;
      setPanelExpanded(expand);
      Animated.spring(panelHeight, {
        toValue: expand ? expandedPanelHeight : collapsedPanelHeight,
        stiffness: runnerMotion.spring.stiffness,
        damping: runnerMotion.spring.damping,
        mass: runnerMotion.spring.mass,
        useNativeDriver: false,
      }).start();
    },
    [panelHeight, collapsedPanelHeight, expandedPanelHeight],
  );

  const togglePanel = useCallback(() => {
    animatePanelTo(!panelExpandedRef.current);
  }, [animatePanelTo]);

  const panelPanResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_event, gesture) =>
          Math.abs(gesture.dy) > 8 && Math.abs(gesture.dy) > Math.abs(gesture.dx) * 1.15,
        onPanResponderGrant: () => {
          panelHeight.stopAnimation((value) => {
            panelStartHeight.current = Number.isFinite(value)
              ? value
              : panelExpandedRef.current
                ? expandedPanelHeight
                : collapsedPanelHeight;
          });
        },
        onPanResponderMove: (_event, gesture) => {
          const startHeight = panelStartHeight.current || collapsedPanelHeight;
          const nextHeight = Math.max(
            collapsedPanelHeight,
            Math.min(expandedPanelHeight, startHeight - gesture.dy),
          );
          panelHeight.setValue(nextHeight);
        },
        onPanResponderRelease: (_event, gesture) => {
          const startHeight = panelStartHeight.current || collapsedPanelHeight;
          const currentHeight = Math.max(
            collapsedPanelHeight,
            Math.min(expandedPanelHeight, startHeight - gesture.dy),
          );
          const shouldExpand =
            gesture.dy < -36 || gesture.vy < -0.4
              ? true
              : gesture.dy > 36 || gesture.vy > 0.4
                ? false
                : currentHeight >= (collapsedPanelHeight + expandedPanelHeight) / 2;
          panelExpandedRef.current = shouldExpand;
          setPanelExpanded(shouldExpand);
          Animated.spring(panelHeight, {
            toValue: shouldExpand ? expandedPanelHeight : collapsedPanelHeight,
            stiffness: runnerMotion.spring.stiffness,
            damping: runnerMotion.spring.damping,
            mass: runnerMotion.spring.mass,
            useNativeDriver: false,
          }).start();
        },
        onPanResponderTerminate: () => {
          Animated.spring(panelHeight, {
            toValue: panelExpandedRef.current ? expandedPanelHeight : collapsedPanelHeight,
            stiffness: runnerMotion.spring.stiffness,
            damping: runnerMotion.spring.damping,
            mass: runnerMotion.spring.mass,
            useNativeDriver: false,
          }).start();
        },
        onPanResponderTerminationRequest: () => false,
      }),
    [panelHeight, collapsedPanelHeight, expandedPanelHeight],
  );

  const callCustomer = useCallback(() => {
    if (!customerPhone) {
      Alert.alert("Customer number unavailable", "A call number has not been provided for this errand.");
      return;
    }
    const dialNumber = customerPhone.replace(/[^\d+]/g, "");
    void Linking.openURL(`tel:${dialNumber}`).catch(() => {
      Alert.alert("Unable to place call", "Your device could not open the phone dialler.");
    });
  }, [customerPhone]);

  useEffect(() => {
    panelHeight.setValue(panelExpandedRef.current ? expandedPanelHeight : collapsedPanelHeight);
  }, [panelHeight, collapsedPanelHeight, expandedPanelHeight]);

  useEffect(() => {
    setLocalStage(null);
    setLocalPickupArrivedAt(null);
    setActionError("");
    setNavigationArrivalNotice(null);
    panelExpandedRef.current = false;
    setPanelExpanded(false);
    autoStartAttemptedJob.current = null;
    panelHeight.setValue(collapsedPanelHeight);
  }, [job?.id, panelHeight, collapsedPanelHeight]);

  useEffect(() => {
    setNavigationArrivalNotice(null);
  }, [job?.id, stage]);

  const destinationArrival = routeState.status === "active" && routeState.arrivalNotice === true;
  const waypointArrival = routeState.status === "active" && routeState.waypointArrivalNotice === true;

  useEffect(() => {
    const previous = previousArrivalFlagsRef.current;
    const destinationArrivalRaised = destinationArrival && !previous.arrival;
    const waypointArrivalRaised = waypointArrival && !previous.waypoint;

    previousArrivalFlagsRef.current = {
      arrival: destinationArrival,
      waypoint: waypointArrival,
    };

    if (destinationArrivalRaised) {
      if (stage === "pickup_en_route") setNavigationArrivalNotice("pickup");
      else if (stage === "delivery_in_progress") setNavigationArrivalNotice("dropoff");
    } else if (waypointArrivalRaised) {
      setNavigationArrivalNotice("waypoint");
    }
  }, [destinationArrival, waypointArrival, stage]);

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
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => true);
    return () => subscription.remove();
  }, []);

  // Keep the existing accepted -> pickup-en-route transition. This UI update
  // does not add or change any backend endpoint or data contract.
  useEffect(() => {
    if (!job || serverStage !== "accepted" || autoStartAttemptedJob.current === job.id) return;

    autoStartAttemptedJob.current = job.id;
    setActionBusy(true);
    setActionError("");
    void updateRunnerErrandStage(job.id, "start")
      .then(async (result) => {
        if (result.errandStage) setLocalStage(result.errandStage as ErrandStage);
        setRouteState({ status: "idle" });
        setVoiceInstruction(null);
        await loadDashboard(true);
      })
      .catch((cause) => {
        setActionError(
          cause instanceof Error ? cause.message : "The pickup journey could not be started.",
        );
      })
      .finally(() => setActionBusy(false));
  }, [job?.id, serverStage, loadDashboard, setRouteState, setVoiceInstruction]);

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
      if (result.errandStage) setLocalStage(result.errandStage as ErrandStage);
      if (result.pickupArrivedAt) {
        setLocalPickupArrivedAt(result.pickupArrivedAt);
        setNow(Date.now());
      }
      setNavigationArrivalNotice(null);
      setRouteState({ status: "idle" });
      setVoiceInstruction(null);
      await loadDashboard(true);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "The errand could not be updated.");
    } finally {
      setActionBusy(false);
    }
  }

  const action =
    stage === "pickup_en_route"
      ? { label: "ARRIVED AT PICKUP", icon: "location-outline" as const, onPress: () => void runStageAction("arrived") }
      : stage === "pickup_arrived"
        ? { label: "START DELIVERY", icon: "navigate-outline" as const, onPress: () => void runStageAction("start_delivery") }
        : stage === "delivery_in_progress"
          ? { label: "COMPLETE ERRAND", icon: "checkmark-circle-outline" as const, onPress: () => void runStageAction("submit_completion") }
          : null;

  const stageColour =
    stage === "completion_submitted"
      ? colors.success
      : stage === "pickup_arrived"
        ? colors.warning
        : colors.blue;
  const pickupComplete = stage === "pickup_arrived" || stage === "delivery_in_progress" || stage === "completion_submitted";
  const deliveryCurrent = showingDropoff && stage !== "completion_submitted";
  const jobDistanceLabel =
    typeof job.distanceKm === "number" && Number.isFinite(job.distanceKm)
      ? `${job.distanceKm.toFixed(1).replace(/\.0$/, "")} km estimated`
      : "Distance unavailable";

  return (
    <View pointerEvents="box-none" style={styles.root}>
      <Animated.View
        style={[
          styles.panel,
          {
            height: panelHeight,
            backgroundColor: colors.surface,
            borderColor: colors.border,
            shadowColor: colors.shadowStrong,
          },
        ]}
      >
        {/* Only this header owns the drag responder. The details ScrollView below
            keeps its native vertical scrolling and cannot steal the sheet drag. */}
        <View {...panelPanResponder.panHandlers} style={styles.dragRegion}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={panelExpanded ? "Collapse errand details" : "Expand errand details"}
            accessibilityState={{ expanded: panelExpanded }}
            onPress={togglePanel}
            style={styles.handlePressArea}
          >
            <View style={[styles.handle, { backgroundColor: colors.textSubtle }]} />
          </Pressable>

          <View style={styles.summaryRow}>
            <View style={styles.summaryMain}>
              <Text style={[styles.summaryEyebrow, { color: colors.textMuted }]}>
                {stage === "pickup_arrived" ? "WAITING AT PICKUP" : stage === "completion_submitted" ? "ERRAND STATUS" : showingDropoff ? "DELIVERY ETA" : "PICKUP ETA"}
              </Text>
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                style={[styles.summaryEta, { color: stage === "completion_submitted" ? colors.success : etaColor }]}
              >
                {summaryPrimary}
              </Text>
              <Text numberOfLines={1} style={[styles.summarySubline, { color: colors.text }]}>
                {summarySecondary}
              </Text>
            </View>
          </View>

          {!panelExpanded ? (
            <Pressable
              onPress={() => animatePanelTo(true)}
              accessibilityRole="button"
              accessibilityLabel="View full errand details"
              style={styles.collapsedJobRow}
            >
              <View style={styles.collapsedJobCopy}>
                <Text numberOfLines={1} style={[styles.collapsedJobTitle, { color: colors.text }]}>
                  {job.title}
                </Text>
                <Text numberOfLines={1} style={[styles.collapsedJobMeta, { color: colors.textMuted }]}>
                  {job.publicCode}  ·  {categoryLabel}
                </Text>
              </View>
              <Ionicons name="chevron-up" size={22} color={colors.navy} />
            </Pressable>
          ) : null}
        </View>

        {panelExpanded ? (
          <>
            <ScrollView
              style={styles.detailsScroll}
              contentContainerStyle={[
                styles.detailsContent,
                { paddingBottom: runnerSpacing.lg },
              ]}
              showsVerticalScrollIndicator={false}
              nestedScrollEnabled
              keyboardShouldPersistTaps="handled"
            >
              {/* Errand identity and live stage */}
              <View style={styles.titleBlock}>
                <View style={styles.titleTextBlock}>
                  <Text style={[styles.categoryEyebrow, { color: colors.textMuted }]}>
                    {categoryLabel.toUpperCase()}  ·  {job.publicCode}
                  </Text>
                  <Text style={[styles.errandTitle, { color: colors.text }]}>{job.title}</Text>
                </View>
                <View style={[styles.stageBadge, { backgroundColor: colors.surfaceSelected, borderColor: colors.border }]}>
                  <View style={[styles.stageDot, { backgroundColor: stageColour }]} />
                  <Text style={[styles.stageBadgeText, { color: colors.text }]}>{getStageShortLabel(stage)}</Text>
                </View>
              </View>

              {job.description?.trim() ? (
                <View style={[styles.card, { backgroundColor: colors.surfaceRaised, borderColor: colors.border }]}>
                  <Text style={[styles.sectionEyebrow, { color: colors.textMuted }]}>CUSTOMER INSTRUCTIONS</Text>
                  <Text style={[styles.descriptionText, { color: colors.text }]}>{job.description.trim()}</Text>
                </View>
              ) : null}

              {/* These two attribute labels are isolated presentation mocks until
                  the customer errand payload supplies real transport/payment data. */}
              <View style={styles.attributeRow}>
                <View style={[styles.attributeCard, { backgroundColor: colors.surfaceRaised, borderColor: colors.border }]}>
                  <View style={[styles.attributeIcon, { backgroundColor: colors.surfaceSelected }]}>
                    <MaterialCommunityIcons name="motorbike" size={23} color={colors.icon} />
                  </View>
                  <View style={styles.attributeCopy}>
                    <Text style={[styles.attributeLabel, { color: colors.textMuted }]}>TRANSPORT</Text>
                    <Text style={[styles.attributeValue, { color: colors.text }]}>{ERRAND_PRESENTATION_MOCK.transportLabel}</Text>
                  </View>
                </View>
                <View style={[styles.attributeCard, { backgroundColor: colors.surfaceRaised, borderColor: colors.border }]}>
                  <View style={[styles.attributeIcon, { backgroundColor: colors.surfaceSelected }]}>
                    <MaterialCommunityIcons name="credit-card-check-outline" size={22} color={colors.icon} />
                  </View>
                  <View style={styles.attributeCopy}>
                    <Text style={[styles.attributeLabel, { color: colors.textMuted }]}>PAYMENT</Text>
                    <Text style={[styles.attributeValue, { color: colors.text }]}>{ERRAND_PRESENTATION_MOCK.paymentLabel}</Text>
                  </View>
                </View>
              </View>

              {/* Pickup and delivery are both visible so the runner can review the
                  whole errand, with the active leg highlighted by the current stage. */}
              <View style={[styles.card, { backgroundColor: colors.surfaceRaised, borderColor: colors.border }]}>
                <View style={styles.sectionHeadingRow}>
                  <Text style={[styles.sectionTitle, { color: colors.text }]}>Journey</Text>
                  <Text style={[styles.sectionMeta, { color: colors.textMuted }]}>{jobDistanceLabel}</Text>
                </View>

                <View style={styles.journeyStopRow}>
                  <View style={styles.journeyRail}>
                    <View style={[styles.journeyStopIcon, { backgroundColor: pickupComplete ? colors.successSoft : colors.surfaceSelected }]}>
                      <Ionicons name={pickupComplete ? "checkmark" : "radio-button-on"} size={17} color={pickupComplete ? colors.success : colors.blue} />
                    </View>
                    <View style={[styles.journeyConnector, { backgroundColor: colors.divider }]} />
                  </View>
                  <View style={styles.journeyStopCopy}>
                    <View style={styles.journeyStopHeader}>
                      <Text style={[styles.journeyStopLabel, { color: colors.textMuted }]}>PICKUP</Text>
                      {pickupComplete ? (
                        <Text style={[styles.journeyStatus, { color: colors.success }]}>COMPLETED</Text>
                      ) : !showingDropoff ? (
                        <Text style={[styles.journeyStatus, { color: colors.blue }]}>CURRENT STOP</Text>
                      ) : null}
                    </View>
                    <Text style={[styles.journeyAddress, { color: colors.text }]}>{job.pickupLabel || "Pickup address unavailable"}</Text>
                  </View>
                </View>

                <View style={styles.journeyStopRow}>
                  <View style={styles.journeyRail}>
                    <View style={[styles.journeyStopIcon, { backgroundColor: stage === "completion_submitted" ? colors.successSoft : colors.surfaceSelected }]}>
                      <Ionicons name={stage === "completion_submitted" ? "checkmark" : "flag-outline"} size={17} color={stage === "completion_submitted" ? colors.success : colors.blue} />
                    </View>
                  </View>
                  <View style={styles.journeyStopCopy}>
                    <View style={styles.journeyStopHeader}>
                      <Text style={[styles.journeyStopLabel, { color: colors.textMuted }]}>DELIVERY</Text>
                      {deliveryCurrent ? (
                        <Text style={[styles.journeyStatus, { color: colors.blue }]}>CURRENT DESTINATION</Text>
                      ) : stage === "completion_submitted" ? (
                        <Text style={[styles.journeyStatus, { color: colors.success }]}>SUBMITTED</Text>
                      ) : (
                        <Text style={[styles.journeyStatus, { color: colors.textMuted }]}>NEXT STOP</Text>
                      )}
                    </View>
                    <Text style={[styles.journeyAddress, { color: colors.text }]}>{job.destinationLabel || "Delivery address unavailable"}</Text>
                  </View>
                </View>

                <View style={[styles.liveJourneySummary, { backgroundColor: colors.surfaceSunken, borderColor: colors.border }]}>
                  <View style={styles.liveJourneyMetric}>
                    <Ionicons name="time-outline" size={17} color={colors.iconMuted} />
                    <View style={styles.liveJourneyMetricCopy}>
                      <Text style={[styles.liveJourneyLabel, { color: colors.textMuted }]}>REMAINING TIME</Text>
                      <Text style={[styles.liveJourneyValue, { color: colors.text }]}>{isWaitingAtPickup ? "At pickup" : navigationTimeLabel}</Text>
                    </View>
                  </View>
                  <View style={[styles.metricDivider, { backgroundColor: colors.divider }]} />
                  <View style={styles.liveJourneyMetric}>
                    <Ionicons name="navigate-outline" size={17} color={colors.iconMuted} />
                    <View style={styles.liveJourneyMetricCopy}>
                      <Text style={[styles.liveJourneyLabel, { color: colors.textMuted }]}>DISTANCE LEFT</Text>
                      <Text style={[styles.liveJourneyValue, { color: colors.text }]}>{isWaitingAtPickup ? "—" : navigationDistanceLabel ?? "—"}</Text>
                    </View>
                  </View>
                  <View style={[styles.metricDivider, { backgroundColor: colors.divider }]} />
                  <View style={styles.liveJourneyMetric}>
                    <Ionicons name="flag-outline" size={17} color={colors.iconMuted} />
                    <View style={styles.liveJourneyMetricCopy}>
                      <Text style={[styles.liveJourneyLabel, { color: colors.textMuted }]}>ARRIVAL</Text>
                      <Text style={[styles.liveJourneyValue, { color: colors.text }]}>{isWaitingAtPickup ? "—" : arrivalTimeLabel}</Text>
                    </View>
                  </View>
                </View>
              </View>

              {arrivalPrompt ? (
                <View style={[styles.arrivalNotice, { backgroundColor: colors.successSoft, borderColor: colors.success }]}>
                  <Ionicons name="checkmark-circle" size={23} color={colors.success} />
                  <View style={styles.arrivalNoticeCopy}>
                    <Text style={[styles.arrivalNoticeTitle, { color: colors.success }]}>{arrivalPrompt.title}</Text>
                    <Text style={[styles.arrivalNoticeText, { color: colors.text }]}>{arrivalPrompt.description}</Text>
                  </View>
                </View>
              ) : null}

              {routeState.status === "active" && routeState.alternativeRoutesAvailable ? (
                <View style={[styles.card, { backgroundColor: colors.surfaceRaised, borderColor: colors.border }]}>
                  <Text style={[styles.sectionTitle, { color: colors.text }]}>Route preference</Text>
                  <Text style={[styles.sectionDescription, { color: colors.textMuted }]}>Choose how the active route is prioritised.</Text>
                  <View style={styles.routePreferenceRow}>
                    {(["shortest", "fastest"] as const).map((preference) => {
                      const selected = dashboard.routePreference === preference;
                      return (
                        <Pressable
                          key={preference}
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          onPress={() => dashboard.setRoutePreference(preference)}
                          style={({ pressed }) => [
                            styles.routePreferenceButton,
                            {
                              backgroundColor: selected ? colors.navy : colors.surface,
                              borderColor: selected ? colors.navy : colors.border,
                              opacity: pressed ? 0.82 : 1,
                            },
                          ]}
                        >
                          <Ionicons name={preference === "shortest" ? "git-branch-outline" : "flash-outline"} size={17} color={selected ? "#FFFFFF" : colors.text} />
                          <Text style={[styles.routePreferenceText, { color: selected ? "#FFFFFF" : colors.text }]}>
                            {preference === "shortest" ? "Shortest route" : "Fastest route"}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ) : null}

              <View style={[styles.card, { backgroundColor: colors.surfaceRaised, borderColor: colors.border }]}>
                <View style={styles.sectionHeadingRow}>
                  <Text style={[styles.sectionTitle, { color: colors.text }]}>Customer</Text>
                  {customerRating !== null ? (
                    <View style={styles.ratingInline}>
                      <Ionicons name="star" size={16} color={colors.amber} />
                      <Text style={[styles.ratingText, { color: colors.text }]}>{customerRating.toFixed(1)}</Text>
                    </View>
                  ) : null}
                </View>
                <View style={styles.customerCardRow}>
                  <View style={[styles.customerAvatar, { backgroundColor: colors.surfaceSelected }]}>
                    <Ionicons name="person" size={23} color={colors.icon} />
                  </View>
                  <View style={styles.customerCopy}>
                    <Text style={[styles.customerName, { color: colors.text }]}>{customerName}</Text>
                    <Text style={[styles.customerPhone, { color: colors.textMuted }]}>
                      {customerPhone || "Phone number unavailable"}
                    </Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Call customer"
                    onPress={callCustomer}
                    style={({ pressed }) => [styles.callCustomerButton, { backgroundColor: colors.navy, opacity: pressed ? 0.78 : 1 }]}
                  >
                    <Ionicons name="call" size={19} color="#FFFFFF" />
                  </Pressable>
                </View>
              </View>

              <View style={[styles.payoutCard, { backgroundColor: colors.navy, borderColor: colors.navy }]}>
                <View style={styles.payoutTitleRow}>
                  <View style={styles.payoutIcon}>
                    <Ionicons name="wallet-outline" size={19} color="#FFFFFF" />
                  </View>
                  <View style={styles.payoutCopy}>
                    <Text style={styles.payoutEyebrow}>YOUR RUNNER EARNINGS</Text>
                    <Text style={styles.payoutCaption}>Net payout for this errand</Text>
                  </View>
                  <Ionicons name="shield-checkmark-outline" size={21} color="#8DE6A4" />
                </View>
                <Text numberOfLines={1} adjustsFontSizeToFit style={styles.payoutAmount}>
                  {formatRunnerPayout(job.runnerPayoutAmount ?? null, job.currency ?? "KES")}
                </Text>
              </View>

              <View style={[styles.footerNote, { borderColor: colors.border }]}>
                <Ionicons name="information-circle-outline" size={17} color={colors.iconMuted} />
                <Text style={[styles.footerNoteText, { color: colors.textMuted }]}>Follow the in-app route guidance and confirm each stage only when the real-world handoff is complete.</Text>
              </View>
            </ScrollView>

            <View style={[styles.actionFooter, { backgroundColor: colors.surface, borderTopColor: colors.divider, paddingBottom: Math.max(insets.bottom, runnerSpacing.sm) }]}>
              {action ? (
                <Pressable
                  disabled={isBusy}
                  onPress={action.onPress}
                  style={({ pressed }) => [
                    styles.primaryAction,
                    { backgroundColor: colors.navy, opacity: isBusy || pressed ? 0.76 : 1 },
                  ]}
                >
                  {isBusy ? (
                    <ActivityIndicator color="#FFFFFF" />
                  ) : (
                    <>
                      <Ionicons name={action.icon} size={21} color="#FFFFFF" />
                      <Text style={styles.primaryActionText}>{action.label}</Text>
                      <Ionicons name="arrow-forward" size={18} color="#FFFFFF" />
                    </>
                  )}
                </Pressable>
              ) : stage === "completion_submitted" ? (
                <View style={[styles.completedState, { backgroundColor: colors.successSoft, borderColor: colors.success }]}>
                  <Ionicons name="checkmark-circle" size={21} color={colors.success} />
                  <Text style={[styles.completedStateText, { color: colors.success }]}>ERRAND COMPLETION SUBMITTED</Text>
                </View>
              ) : (
                <View style={[styles.startingState, { backgroundColor: colors.surfaceSunken, borderColor: colors.border }]}>
                  {isBusy ? <ActivityIndicator color={colors.navy} /> : <Ionicons name="time-outline" size={20} color={colors.iconMuted} />}
                  <Text style={[styles.startingStateText, { color: colors.text }]}>{isBusy ? "Preparing pickup journey" : "Pickup journey is being prepared"}</Text>
                </View>
              )}
              {actionError ? (
                <Text accessibilityRole="alert" style={[styles.errorText, { color: colors.danger }]}>{actionError}</Text>
              ) : null}
            </View>
          </>
        ) : null}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFillObject,
    overflow: "visible",
  },
  panel: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 30,
    borderTopLeftRadius: runnerRadii.xl,
    borderTopRightRadius: runnerRadii.xl,
    borderWidth: 1,
    borderBottomWidth: 0,
    overflow: "hidden",
    elevation: runnerElevation.modal,
    shadowOffset: { width: 0, height: -5 },
    shadowOpacity: 0.18,
    shadowRadius: 16,
  },
  dragRegion: {
    flexShrink: 0,
    paddingTop: runnerSpacing.xs,
    paddingHorizontal: runnerSpacing.lg,
    backgroundColor: "transparent",
  },
  handlePressArea: {
    height: 25,
    alignItems: "center",
    justifyContent: "center",
  },
  handle: {
    width: 42,
    height: 4,
    borderRadius: runnerRadii.pill,
  },
  summaryRow: {
    minHeight: 70,
    flexDirection: "row",
    alignItems: "center",
    gap: runnerSpacing.md,
    paddingTop: runnerSpacing.xs,
    paddingBottom: runnerSpacing.sm,
    paddingHorizontal: 62,
  },
  summaryMain: {
    flex: 1,
    minWidth: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: 1,
  },
  summaryEyebrow: {
    fontSize: runnerTypography.eyebrow,
    lineHeight: 16,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  summaryEta: {
    fontSize: runnerTypography.heading,
    lineHeight: 31,
    fontWeight: "900",
    fontVariant: ["tabular-nums"],
    textAlign: "center",
  },
  summarySubline: {
    fontSize: runnerTypography.bodySmall,
    lineHeight: 20,
    fontWeight: "700",
    textAlign: "center",
  },
  summaryStagePill: {
    maxWidth: 116,
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: runnerSpacing.xs,
    paddingHorizontal: runnerSpacing.sm,
    borderRadius: runnerRadii.pill,
    borderWidth: 1,
  },
  stageDot: {
    width: 8,
    height: 8,
    borderRadius: runnerRadii.pill,
  },
  summaryStageText: {
    flexShrink: 1,
    fontSize: runnerTypography.caption,
    lineHeight: 16,
    fontWeight: "800",
  },
  collapsedJobRow: {
    minHeight: runnerTouchTargets.minimum,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: runnerSpacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "rgba(120,135,155,0.35)",
    paddingTop: runnerSpacing.xs,
    paddingBottom: runnerSpacing.xs,
  },
  collapsedJobCopy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  collapsedJobTitle: {
    fontSize: runnerTypography.body,
    lineHeight: 21,
    fontWeight: "800",
  },
  collapsedJobMeta: {
    fontSize: runnerTypography.caption,
    lineHeight: 17,
    fontWeight: "600",
  },
  detailsScroll: {
    flex: 1,
    minHeight: 0,
  },
  detailsContent: {
    paddingHorizontal: runnerSpacing.lg,
    paddingTop: runnerSpacing.xs,
    gap: runnerSpacing.md,
  },
  titleBlock: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: runnerSpacing.sm,
    paddingBottom: runnerSpacing.xs,
  },
  titleTextBlock: {
    flex: 1,
    minWidth: 0,
    gap: runnerSpacing.xs,
  },
  categoryEyebrow: {
    fontSize: runnerTypography.eyebrow,
    lineHeight: 16,
    fontWeight: "900",
    letterSpacing: 0.8,
  },
  errandTitle: {
    fontSize: runnerTypography.heading,
    lineHeight: 32,
    fontWeight: "900",
  },
  stageBadge: {
    minHeight: 32,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: runnerSpacing.sm,
    borderWidth: 1,
    borderRadius: runnerRadii.pill,
  },
  stageBadgeText: {
    fontSize: runnerTypography.caption,
    fontWeight: "800",
  },
  card: {
    borderWidth: 1,
    borderRadius: runnerRadii.lg,
    padding: runnerSpacing.md,
    gap: runnerSpacing.sm,
  },
  sectionEyebrow: {
    fontSize: runnerTypography.eyebrow,
    fontWeight: "900",
    letterSpacing: 0.8,
  },
  descriptionText: {
    fontSize: runnerTypography.body,
    lineHeight: 24,
    fontWeight: "500",
  },
  attributeRow: {
    flexDirection: "row",
    gap: runnerSpacing.sm,
  },
  attributeCard: {
    flex: 1,
    minWidth: 0,
    minHeight: 74,
    flexDirection: "row",
    alignItems: "center",
    gap: runnerSpacing.sm,
    borderWidth: 1,
    borderRadius: runnerRadii.md,
    padding: runnerSpacing.sm,
  },
  attributeIcon: {
    width: 40,
    height: 40,
    borderRadius: runnerRadii.md,
    alignItems: "center",
    justifyContent: "center",
  },
  attributeCopy: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  attributeLabel: {
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 0.65,
  },
  attributeValue: {
    fontSize: runnerTypography.bodySmall,
    lineHeight: 20,
    fontWeight: "800",
  },
  sectionHeadingRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: runnerSpacing.sm,
  },
  sectionTitle: {
    fontSize: runnerTypography.subtitle,
    lineHeight: 24,
    fontWeight: "900",
  },
  sectionMeta: {
    fontSize: runnerTypography.caption,
    fontWeight: "700",
  },
  sectionDescription: {
    marginTop: -runnerSpacing.xs,
    fontSize: runnerTypography.caption,
    lineHeight: 18,
  },
  journeyStopRow: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: runnerSpacing.sm,
    minHeight: 76,
  },
  journeyRail: {
    width: 34,
    alignItems: "center",
  },
  journeyStopIcon: {
    width: 30,
    height: 30,
    borderRadius: runnerRadii.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  journeyConnector: {
    width: 2,
    flex: 1,
    marginVertical: 4,
  },
  journeyStopCopy: {
    flex: 1,
    minWidth: 0,
    paddingBottom: runnerSpacing.md,
    gap: 5,
  },
  journeyStopHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: runnerSpacing.sm,
  },
  journeyStopLabel: {
    fontSize: runnerTypography.eyebrow,
    fontWeight: "900",
    letterSpacing: 0.7,
  },
  journeyStatus: {
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 0.45,
  },
  journeyAddress: {
    fontSize: runnerTypography.body,
    lineHeight: 23,
    fontWeight: "700",
  },
  liveJourneySummary: {
    flexDirection: "row",
    alignItems: "stretch",
    borderWidth: 1,
    borderRadius: runnerRadii.md,
    paddingVertical: runnerSpacing.sm,
    paddingHorizontal: runnerSpacing.xs,
  },
  liveJourneyMetric: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    paddingHorizontal: 3,
  },
  liveJourneyMetricCopy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  liveJourneyLabel: {
    fontSize: 9,
    fontWeight: "900",
    letterSpacing: 0.35,
  },
  liveJourneyValue: {
    fontSize: runnerTypography.caption,
    lineHeight: 18,
    fontWeight: "900",
  },
  metricDivider: {
    width: StyleSheet.hairlineWidth,
    marginVertical: 3,
  },
  arrivalNotice: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: runnerSpacing.sm,
    borderWidth: 1,
    borderRadius: runnerRadii.md,
    padding: runnerSpacing.md,
  },
  arrivalNoticeCopy: {
    flex: 1,
    gap: 3,
  },
  arrivalNoticeTitle: {
    fontSize: runnerTypography.bodySmall,
    fontWeight: "900",
  },
  arrivalNoticeText: {
    fontSize: runnerTypography.caption,
    lineHeight: 19,
    fontWeight: "500",
  },
  routePreferenceRow: {
    flexDirection: "row",
    gap: runnerSpacing.sm,
  },
  routePreferenceButton: {
    flex: 1,
    minHeight: runnerTouchTargets.comfortable,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: runnerSpacing.xs,
    paddingHorizontal: runnerSpacing.sm,
    borderRadius: runnerRadii.md,
    borderWidth: 1,
  },
  routePreferenceText: {
    fontSize: runnerTypography.bodySmall,
    fontWeight: "800",
  },
  ratingInline: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  ratingText: {
    fontSize: runnerTypography.bodySmall,
    fontWeight: "900",
    fontVariant: ["tabular-nums"],
  },
  customerCardRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: runnerSpacing.sm,
  },
  customerAvatar: {
    width: 48,
    height: 48,
    borderRadius: runnerRadii.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  customerCopy: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  customerName: {
    fontSize: runnerTypography.body,
    fontWeight: "800",
  },
  customerPhone: {
    fontSize: runnerTypography.caption,
    fontWeight: "600",
  },
  callCustomerButton: {
    width: runnerTouchTargets.comfortable,
    height: runnerTouchTargets.comfortable,
    borderRadius: runnerRadii.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  payoutCard: {
    borderWidth: 1,
    borderRadius: runnerRadii.lg,
    padding: runnerSpacing.lg,
    gap: runnerSpacing.md,
  },
  payoutTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: runnerSpacing.sm,
  },
  payoutIcon: {
    width: 38,
    height: 38,
    borderRadius: runnerRadii.md,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.14)",
  },
  payoutCopy: {
    flex: 1,
    gap: 2,
  },
  payoutEyebrow: {
    color: "#FFFFFF",
    fontSize: runnerTypography.eyebrow,
    fontWeight: "900",
    letterSpacing: 0.8,
  },
  payoutCaption: {
    color: "#DCE5F1",
    fontSize: runnerTypography.caption,
    fontWeight: "600",
  },
  payoutAmount: {
    color: "#FFFFFF",
    fontSize: runnerTypography.display,
    lineHeight: 40,
    fontWeight: "900",
    fontVariant: ["tabular-nums"],
  },
  footerNote: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: runnerSpacing.xs,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: runnerSpacing.md,
    paddingBottom: runnerSpacing.xs,
  },
  footerNoteText: {
    flex: 1,
    fontSize: runnerTypography.caption,
    lineHeight: 19,
    fontWeight: "500",
  },
  actionFooter: {
    flexShrink: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: runnerSpacing.lg,
    paddingTop: runnerSpacing.sm,
    gap: runnerSpacing.xs,
  },
  primaryAction: {
    minHeight: runnerTouchTargets.primary,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: runnerSpacing.sm,
    paddingHorizontal: runnerSpacing.lg,
    borderRadius: runnerRadii.md,
  },
  primaryActionText: {
    color: "#FFFFFF",
    fontSize: runnerTypography.body,
    fontWeight: "900",
    letterSpacing: 0.7,
  },
  completedState: {
    minHeight: runnerTouchTargets.primary,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: runnerSpacing.sm,
    borderWidth: 1,
    borderRadius: runnerRadii.md,
  },
  completedStateText: {
    fontSize: runnerTypography.bodySmall,
    fontWeight: "900",
    letterSpacing: 0.4,
  },
  startingState: {
    minHeight: runnerTouchTargets.primary,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: runnerSpacing.sm,
    borderWidth: 1,
    borderRadius: runnerRadii.md,
  },
  startingStateText: {
    fontSize: runnerTypography.bodySmall,
    fontWeight: "800",
  },
  errorText: {
    fontSize: runnerTypography.caption,
    lineHeight: 18,
    fontWeight: "700",
    textAlign: "center",
  },
});
