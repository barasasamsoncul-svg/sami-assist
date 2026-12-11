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

import { useEffect, useMemo, useRef, useState } from "react";
import { Ionicons } from "@expo/vector-icons";

import {
  getRunnerIncomingPreviewRoute,
  type RunnerJob,
  type RunnerPreviewRoute,
} from "@/api";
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
 * Navy panel palette.
 *
 * The errand sheet is always navy regardless of app theme mode, so these
 * shades are calibrated for that fixed background. Semantic colors
 * (success/danger/warning) come from the theme; the navy-internal
 * surfaces are local constants until the theme gains onNavy* tokens.
 *
 * To migrate: add matching tokens to useRunnerTheme().colors and replace
 * each NAVY_INTERNAL.* reference with the token name.
 */
const NAVY_INTERNAL = {
  surfaceSunken: "#081548",
  surfaceSelected: "#102052",
  border: "#25336B",
  onNavy: "#FFFFFF",
  onNavyMuted: "#C8D4F0",
  onNavyAccent: "#8AB4F8",
} as const;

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
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "min" : "mins"}`;
  const hours = Math.floor(minutes / 60);
  const remaining = minutes % 60;
  return remaining === 0
    ? `${hours} hr`
    : `${hours} hr ${remaining} ${remaining === 1 ? "min" : "mins"}`;
}

function pluralizeMinutes(label: string): string {
  return label.replace(/\b(\d+)\s+min\b/g, (_match, count: string) =>
    `${count} ${count === "1" ? "min" : "mins"}`,
  );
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

function formatDisplayLabel(
  value: string | null | undefined,
  fallback = "Not provided",
): string {
  if (!value?.trim()) return fallback;

  return value
    .trim()
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function formatVehicleLabel(
  value: string | null | undefined,
): string {
  const normalized = value?.trim().toLowerCase();

  switch (normalized) {
    case "bike":
    case "bicycle":
      return "Bike";
    case "motorbike":
    case "motorcycle":
      return "Motorbike";
    case "vehicle":
    case "car":
      return "Vehicle";
    case "van":
      return "Van";
    default:
      return formatDisplayLabel(value);
  }
}
/** Safe accessors for optional fields on SaMiRouteChangedEvent. */
function readTrafficLevel(routeState: object): string | undefined {
  const value = (routeState as { trafficLevel?: unknown }).trafficLevel;
  return typeof value === "string" ? value : undefined;
}

function readAlternativeRoutesAvailable(routeState: object): boolean {
  return (
    routeState as { alternativeRoutesAvailable?: unknown }
  ).alternativeRoutesAvailable === true;
}

export function RunnerErrandExperience({
  dashboard,
  panelHeight,
}: Props) {
  const { height: screenHeight } = useWindowDimensions();
  const {
    colors,
    insets,
    runner,
    activeJob,
    routeState,
    setRouteState,
    setVoiceInstruction,
    loadDashboard,
  } = dashboard;

  const job = activeJob as RunnerErrandJob | null;
  const [localStage, setLocalStage] = useState<ErrandStage | null>(null);
  const [localPickupArrivedAt, setLocalPickupArrivedAt] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [now, setNow] = useState(Date.now());
  const [panelExpanded, setPanelExpanded] = useState(false);
  const [pickupDropoffRoute, setPickupDropoffRoute] =
  useState<RunnerPreviewRoute | null>(null);

const [pickupDropoffRouteStatus, setPickupDropoffRouteStatus] =
  useState<"idle" | "loading" | "ready" | "error">("idle");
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
  const pickupLatitude = job?.pickupCoordinates?.latitude ?? null;
const pickupLongitude = job?.pickupCoordinates?.longitude ?? null;
const dropoffLatitude = job?.destinationCoordinates?.latitude ?? null;
const dropoffLongitude = job?.destinationCoordinates?.longitude ?? null;

useEffect(() => {
  let cancelled = false;

  setPickupDropoffRoute(null);

  const validCoordinates =
    typeof pickupLatitude === "number" &&
    typeof pickupLongitude === "number" &&
    typeof dropoffLatitude === "number" &&
    typeof dropoffLongitude === "number" &&
    Number.isFinite(pickupLatitude) &&
    Number.isFinite(pickupLongitude) &&
    Number.isFinite(dropoffLatitude) &&
    Number.isFinite(dropoffLongitude) &&
    pickupLatitude >= -90 &&
    pickupLatitude <= 90 &&
    pickupLongitude >= -180 &&
    pickupLongitude <= 180 &&
    dropoffLatitude >= -90 &&
    dropoffLatitude <= 90 &&
    dropoffLongitude >= -180 &&
    dropoffLongitude <= 180;

  if (!job || !validCoordinates) {
    setPickupDropoffRouteStatus("error");
    return;
  }

  setPickupDropoffRouteStatus("loading");

  void getRunnerIncomingPreviewRoute(
    {
      latitude: pickupLatitude,
      longitude: pickupLongitude,
    },
    {
      latitude: dropoffLatitude,
      longitude: dropoffLongitude,
    },
  )
    .then((route) => {
      if (cancelled) return;

      setPickupDropoffRoute(route);
      setPickupDropoffRouteStatus("ready");
    })
    .catch(() => {
      if (cancelled) return;

      setPickupDropoffRouteStatus("error");
    });

  return () => {
    cancelled = true;
  };
}, [
  job?.id,
  pickupLatitude,
  pickupLongitude,
  dropoffLatitude,
  dropoffLongitude,
]);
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
  const acceptedAtMilliseconds = job?.acceptedAt
  ? Date.parse(job.acceptedAt)
  : Number.NaN;

const acceptedElapsedLabel =
  Number.isFinite(acceptedAtMilliseconds)
    ? formatElapsedTime(
        Math.max(0, now - acceptedAtMilliseconds),
      )
    : "Unavailable";
  const showingDropoff =
    stage === "delivery_in_progress" ||
    stage === "completion_submitted";
  const routeLabel = showingDropoff
    ? job?.destinationLabel ?? ""
    : job?.pickupLabel ?? "";

  const arrivalSeconds =
    routeState.durationRemainingSeconds ?? routeState.routeDurationSeconds;

  const hasActiveRouteEta =
    routeState.status === "active" &&
    typeof arrivalSeconds === "number" &&
    Number.isFinite(arrivalSeconds) &&
    arrivalSeconds >= 0;

  const navigationTimeLabel = hasActiveRouteEta
    ? typeof dashboard.routeRemainingTime === "string" &&
      dashboard.routeRemainingTime !== "—"
      ? pluralizeMinutes(dashboard.routeRemainingTime)
      : formatRouteDuration(arrivalSeconds)
    : routeState.status === "requesting"
      ? "Calculating..."
      : routeState.status === "waiting_for_location"
        ? "Waiting for GPS"
        : "Stage errand";

  const navigationDistanceCandidate = hasActiveRouteEta
    ? typeof dashboard.routeRemainingDistance === "string" &&
      dashboard.routeRemainingDistance !== "—"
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

  const arrivalTimeLabel = hasActiveRouteEta
    ? formatArrivalTime(now, arrivalSeconds)
    : "—";

  const isWaitingAtPickup = stage === "pickup_arrived";
  const summaryPrimary: string =
    stage === "completion_submitted"
      ? "Submitted"
      : isWaitingAtPickup
        ? waitingLabel
        : navigationTimeLabel ?? "Stage errand";

  const trafficLevel = readTrafficLevel(routeState);
  const alternativeRoutesAvailable = readAlternativeRoutesAvailable(
    routeState as object,
  );

  const etaColor =
    trafficLevel === "heavy" || trafficLevel === "severe"
      ? colors.danger
      : trafficLevel === "moderate"
        ? colors.warning
        : NAVY_INTERNAL.onNavy;

  const summaryPrimaryColor =
    hasActiveRouteEta && !isWaitingAtPickup
      ? etaColor
      : NAVY_INTERNAL.onNavy;

  const summaryDistance =
    isWaitingAtPickup || stage === "completion_submitted"
      ? "—"
      : navigationDistanceLabel ?? "—";

  const summaryArrival =
    isWaitingAtPickup || stage === "completion_submitted"
      ? "—"
      : arrivalTimeLabel;

  const summarySecondary =
    summaryDistance !== "—" && summaryArrival !== "—"
      ? `${summaryDistance} · ${summaryArrival.toLowerCase()}`
      : summaryDistance !== "—"
        ? summaryDistance
        : summaryArrival !== "—"
          ? summaryArrival.toLowerCase()
          : "—";
  const categoryLabel = formatDisplayLabel(job?.category);

const vehicleLabel = formatVehicleLabel(
  runner?.vehicleType,
);

const stageLabel = (() => {
  switch (stage) {
    case "accepted":
      return "Accepted";
    case "pickup_en_route":
      return "En route to pickup";
    case "pickup_arrived":
      return "Arrived at pickup";
    case "delivery_in_progress":
      return "Delivery in progress";
    case "completion_submitted":
      return "Completion submitted";
  }
})();

const pickupDropoffDistance =
  pickupDropoffRoute?.distanceMeters ??
  (typeof job?.distanceKm === "number" &&
  Number.isFinite(job.distanceKm)
    ? job.distanceKm * 1000
    : null);

const pickupDropoffDistanceLabel =
  formatRouteDistance(pickupDropoffDistance) ??
  "Unavailable";

const pickupDropoffDurationLabel =
  pickupDropoffRoute
    ? formatRouteDuration(pickupDropoffRoute.durationSeconds)
    : pickupDropoffRouteStatus === "loading"
      ? "Calculating..."
      : "Unavailable";

const currentLegLabel = showingDropoff
  ? "Current leg · Drop-off"
  : "Current leg · Pickup";

const currentLegDistanceLabel =
  navigationDistanceLabel ?? "Awaiting route";

const currentLegDurationLabel =
  hasActiveRouteEta
    ? navigationTimeLabel
    : routeState.status === "requesting"
      ? "Calculating..."
      : routeState.status === "waiting_for_location"
        ? "Waiting for GPS"
        : "Awaiting route";
  const customerName = job?.customerName?.trim() ?? "";
  const customerPhone = job?.customerPhone?.trim() ?? "";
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
      <View style={[styles.handle, { backgroundColor: NAVY_INTERNAL.onNavyMuted }]} />

      <View style={styles.navigationMetrics}>
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 1 }}>
          <Text
            style={{
              color: summaryPrimaryColor,
              fontSize: summaryPrimary.length > 10 ? 15 : 24,
              lineHeight: 28,
              fontWeight: "900",
              fontVariant: ["tabular-nums"],
              textAlign: "center",
            }}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {summaryPrimary}
          </Text>
          <Text
            style={{
              color: NAVY_INTERNAL.onNavy,
              fontSize: 13,
              lineHeight: 17,
              fontWeight: "800",
              fontVariant: ["tabular-nums"],
              textAlign: "center",
            }}
            numberOfLines={1}
          >
            {summarySecondary}
          </Text>
        </View>
      </View>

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
            backgroundColor: NAVY_INTERNAL.surfaceSunken,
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
                color: NAVY_INTERNAL.onNavy,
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
      {routeState.status === "active" && alternativeRoutesAvailable ? (
        <View
          style={{
            gap: 8,
            padding: 12,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: NAVY_INTERNAL.border,
            backgroundColor: NAVY_INTERNAL.surfaceSunken,
          }}
        >
          <Text style={{ color: NAVY_INTERNAL.onNavyMuted, fontSize: 10, fontWeight: "900", letterSpacing: 0.7 }}>
            ROUTE PREFERENCE
          </Text>
          <View style={{ flexDirection: "row", gap: 8 }}>
            {(["shortest", "fastest"] as const).map((preference) => {
              const selected = dashboard.routePreference === preference;
              return (
                <Pressable
                  key={preference}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => dashboard.setRoutePreference(preference)}
                  style={{
                    flex: 1,
                    minHeight: 40,
                    borderRadius: 10,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 6,
                    backgroundColor: selected ? colors.blue : NAVY_INTERNAL.surfaceSelected,
                    borderWidth: 1,
                    borderColor: NAVY_INTERNAL.border,
                  }}
                >
                  <Ionicons
                    name={
                      preference === "shortest"
                        ? "git-branch-outline"
                        : "flash-outline"
                    }
                    size={16}
                    color={NAVY_INTERNAL.onNavy}
                  />
                  <Text style={{ color: NAVY_INTERNAL.onNavy, fontSize: 12, fontWeight: "900" }}>
                    {preference === "shortest" ? "Shortest" : "Fastest"}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      <View style={styles.detailAddressRow}>
        <Ionicons name="location" size={22} color={NAVY_INTERNAL.onNavyAccent} />
        <View style={styles.detailAddressCopy}>
          <Text
            style={[
              styles.detailAddressLabel,
              { color: NAVY_INTERNAL.onNavyMuted },
            ]}
          >
            {showingDropoff ? "DROP-OFF LOCATION" : "PICKUP LOCATION"}
          </Text>
          <Text
            style={[
              styles.detailAddressValue,
              { color: NAVY_INTERNAL.onNavy },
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
              { color: NAVY_INTERNAL.onNavy },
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
                { color: NAVY_INTERNAL.onNavy },
              ]}
            >
              {customerRating.toFixed(1)}
            </Text>
          </View>
        ) : null}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Call customer"
          onPress={() => {
            if (!customerPhone) {
              Alert.alert(
                "Customer number unavailable",
                "A call number has not been provided for this errand.",
              );
              return;
            }
            const dialNumber = customerPhone.replace(/[^\d+]/g, "");
            void Linking.openURL(`tel:${dialNumber}`).catch(() => {
              Alert.alert(
                "Unable to place call",
                "Your device could not open the phone dialler.",
              );
            });
          }}
          style={({ pressed }) => ({
            width: 40,
            height: 40,
            borderRadius: 20,
            alignItems: "center",
            justifyContent: "center",
            marginLeft: "auto",
            backgroundColor: NAVY_INTERNAL.surfaceSelected,
            borderWidth: 1,
            borderColor: NAVY_INTERNAL.border,
            opacity: pressed ? 0.72 : 1,
          })}
        >
          <Ionicons name="call" size={18} color={NAVY_INTERNAL.onNavyAccent} />
        </Pressable>
      </View>

      {showRunnerPayout ? (
        <View
          style={[
            styles.earningsRow,
            { borderColor: NAVY_INTERNAL.border },
          ]}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Ionicons name="wallet-outline" size={14} color={NAVY_INTERNAL.onNavyMuted} />
            <Text
              style={[
                styles.earningsLabel,
                { color: NAVY_INTERNAL.onNavyMuted },
              ]}
            >
              NET PAYOUT · TAX INCLUDED
            </Text>
          </View>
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
              backgroundColor: NAVY_INTERNAL.onNavy,
              opacity: isBusy || pressed ? 0.75 : 1,
            },
          ]}
        >
          {isBusy ? (
            <ActivityIndicator color={colors.navy} />
          ) : (
            <>
              <Ionicons name={action.icon} color={colors.navy} size={20} />
              <Text style={[styles.primaryButtonText, { color: colors.navy }]}>{action.label}</Text>
              <Ionicons name="arrow-forward" color={colors.navy} size={18} />
            </>
          )}
        </Pressable>
      ) : stage === "completion_submitted" ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            paddingVertical: 14,
            paddingHorizontal: 16,
            borderRadius: 14,
            backgroundColor: NAVY_INTERNAL.surfaceSunken,
            borderWidth: 1,
            borderColor: colors.success,
          }}
        >
          <Ionicons name="checkmark-circle" size={20} color={colors.success} />
          <Text style={{ color: colors.success, fontSize: 13, fontWeight: "900", letterSpacing: 0.4 }}>
            COMPLETION SUBMITTED
          </Text>
        </View>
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

  useEffect(() => {
    setNavigationArrivalNotice(null);
  }, [job?.id, stage]);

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
    : job?.acceptedAt ||
        stage === "pickup_en_route" ||
        stage === "delivery_in_progress"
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

      <Animated.View
        style={[
          styles.panel,
          {
            height: panelHeight,
            backgroundColor: colors.navy,
            borderColor: NAVY_INTERNAL.border,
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
    opacity: 0.5,
  },
  navigationMetrics: {
    width: "100%",
    minHeight: 60,
    position: "relative",
    alignItems: "center",
    justifyContent: "center",
    paddingTop: 1,
    paddingBottom: 6,
    paddingHorizontal: 64,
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
    fontSize: 15,
    fontWeight: "900",
    letterSpacing: 0.55,
  },
  errorText: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: "700",
  },
});