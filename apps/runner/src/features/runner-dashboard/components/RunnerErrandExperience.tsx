import {
  ActivityIndicator,
  Alert,
  Animated,
  BackHandler,
  KeyboardAvoidingView,
  Modal,
  Platform,
  TextInput,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Ionicons } from "@expo/vector-icons";
import { router, useFocusEffect } from "expo-router";

import { apiRequest, cancelRunnerJob, type RunnerJob } from "@/api";
import type { useRunnerDashboard } from "../useRunnerDashboard";
import {
  updateRunnerErrandStage,
  verifyRunnerErrandCode,
  type RunnerVerificationPhase,
} from "../errand-actions";

type Dashboard = ReturnType<typeof useRunnerDashboard>;

type ErrandStage =
  | "accepted"
  | "pickup_en_route"
  | "pickup_arrived"
  | "delivery_in_progress"
  | "delivery_arrived"
  | "completion_submitted";

type RunnerErrandJob = RunnerJob & {
  errandStage?: string | null;
  pickupArrivedAt?: string | null;
  deliveryStartedAt?: string | null;
  deliveryArrivedAt?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  customerRating?: number | null;
};

type Props = {
  dashboard: Dashboard;
  panelHeight: Animated.Value;
};

const NAVY = "#00061D";
const COMPLETE_RED = "#C62828";

function isErrandStage(value: unknown): value is ErrandStage {
  return (
    value === "accepted" ||
    value === "pickup_en_route" ||
    value === "pickup_arrived" ||
    value === "delivery_in_progress" ||
    value === "delivery_arrived" ||
    value === "completion_submitted"
  );
}

function getInitialStage(job: RunnerErrandJob): ErrandStage {
  if (job.status === "completion_submitted") {
    return "completion_submitted";
  }

  switch (job.errandStage) {
    case "pickup_en_route":
    case "pickup_arrived":
    case "delivery_in_progress":
    case "delivery_arrived":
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
): string | null {
  if (
    typeof durationSeconds !== "number" ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds < 0
  ) {
    return null;
  }

  return new Date(now + durationSeconds * 1000).toLocaleTimeString(
    "en-KE",
    {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    },
  );
}

function formatRunnerPayout(
  amount: number,
  currency: string,
): string {
  const currencyLabel = currency.trim().toUpperCase() || "KES";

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
    mode,
    insets,
    activeJob,
    routeState,
    routeRemainingDistance,
    setRouteState,
    setVoiceInstruction,
    loadDashboard,
  } = dashboard;

  const isDark = mode === "dark";
  const job = activeJob as RunnerErrandJob | null;

  const [localStage, setLocalStage] =
    useState<ErrandStage | null>(null);

  const [localPickupArrivedAt, setLocalPickupArrivedAt] =
    useState<string | null>(null);

  const [localDeliveryArrivedAt, setLocalDeliveryArrivedAt] =
    useState<string | null>(null);

  const [actionBusy, setActionBusy] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancellationReason, setCancellationReason] = useState("");
  const [cancellationReasonVisible, setCancellationReasonVisible] = useState(false);
  const [routeChangeBusy, setRouteChangeBusy] = useState(false);
  const [verificationPhase, setVerificationPhase] =
  useState<RunnerVerificationPhase | null>(null);

const [verificationCode, setVerificationCode] =
  useState("");

const [verificationBusy, setVerificationBusy] =
  useState(false);

const [verificationError, setVerificationError] =
  useState("");
  useEffect(() => {
  setVerificationPhase(null);
  setVerificationCode("");
  setVerificationError("");
  setCancellationReason("");
  setCancellationReasonVisible(false);
}, [job?.id]);
  const [now, setNow] = useState(Date.now());
  const [panelExpanded, setPanelExpanded] = useState(false);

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

  const isWaitingAtPickup = stage === "pickup_arrived";
  const isWaitingAtDropoff = stage === "delivery_arrived";
  const isWaiting = isWaitingAtPickup || isWaitingAtDropoff;

  const isPickupNavigation = stage === "pickup_en_route";
  const isDeliveryNavigation = stage === "delivery_in_progress";
  const isNavigating = isPickupNavigation || isDeliveryNavigation;

  const isShowingDropoff =
    isDeliveryNavigation ||
    isWaitingAtDropoff ||
    stage === "completion_submitted";

  const routeStops = job?.routeStops ?? [];
  const routeStopIndex = Math.max(0, Number(job?.routeStopIndex ?? 0));
  const nextRouteStop =
    isDeliveryNavigation && routeStopIndex < routeStops.length
      ? routeStops[routeStopIndex]
      : null;
  const pendingRouteChange = job?.pendingRouteChange ?? null;

  const arrivalSeconds =
    routeState.durationRemainingSeconds ??
    routeState.routeDurationSeconds;

  const hasActiveRouteEta =
    isNavigating &&
    routeState.status === "active" &&
    typeof arrivalSeconds === "number" &&
    Number.isFinite(arrivalSeconds) &&
    arrivalSeconds >= 0;

  const routeDistanceCandidate =
  hasActiveRouteEta || isWaiting
    ? typeof routeRemainingDistance === "string" &&
      routeRemainingDistance.trim() !== "" &&
      routeRemainingDistance !== "—"
      ? routeRemainingDistance
      : formatRouteDistance(
          routeState.routeProjectionRemainingMeters ??
            routeState.distanceRemainingMeters ??
            routeState.routeDistanceMeters,
        )
    : null;

  const navigationDistanceLabel =
    typeof routeDistanceCandidate === "string" &&
    routeDistanceCandidate.trim() !== "" &&
    routeDistanceCandidate.trim().toLowerCase() !== "null" &&
    routeDistanceCandidate.trim().toLowerCase() !== "undefined"
      ? routeDistanceCandidate.trim()
      : null;

  const arrivalClock = hasActiveRouteEta
    ? formatArrivalTime(now, arrivalSeconds)
    : null;

  const pickupArrivedAt =
    localPickupArrivedAt ?? job?.pickupArrivedAt ?? null;

  const deliveryArrivedAt =
    localDeliveryArrivedAt ?? job?.deliveryArrivedAt ?? null;

  const waitingStartedAt = isWaitingAtPickup
    ? pickupArrivedAt
    : isWaitingAtDropoff
      ? deliveryArrivedAt
      : null;

  const waitingStartedAtMilliseconds = waitingStartedAt
    ? Date.parse(waitingStartedAt)
    : Number.NaN;

  const waitingElapsed = Number.isFinite(
    waitingStartedAtMilliseconds,
  )
    ? Math.max(0, now - waitingStartedAtMilliseconds)
    : 0;

  const waitingLabel = formatElapsedTime(waitingElapsed);

const etaMinutes =
  typeof arrivalSeconds === "number"
    ? Math.ceil(arrivalSeconds / 60)
    : null;

const headerEtaPrimary = isWaiting
  ? waitingLabel
  : hasActiveRouteEta && etaMinutes !== null
    ? etaMinutes < 1
      ? "Less than 1 min"
      : `${etaMinutes} ${etaMinutes === 1 ? "min" : "mins"}`
    : "";

const headerEtaSecondary = isWaiting
  ? navigationDistanceLabel ?? ""
  : hasActiveRouteEta
    ? [navigationDistanceLabel, arrivalClock]
        .filter(Boolean)
        .join(" · ")
    : "";

const activeLocationLabel = (
  isDeliveryNavigation
    ? nextRouteStop?.label || job?.destinationLabel
    : isShowingDropoff
      ? job?.destinationLabel
      : job?.pickupLabel
)?.trim() ?? "";

const customerName = job?.customerName?.trim() ?? "";
const customerFirstName = customerName.split(/\s+/)[0] ?? "";
const customerPhone = job?.customerPhone?.trim() ?? "";

const customerRating =
  typeof job?.customerRating === "number" &&
  Number.isFinite(job.customerRating) &&
  job.customerRating >= 0
    ? job.customerRating
    : null;

const showCustomerDetails =
  !isShowingDropoff &&
  Boolean(customerFirstName || customerRating !== null);

const payoutAmount =
  typeof job?.runnerPayoutAmount === "number" &&
  Number.isFinite(job.runnerPayoutAmount)
    ? job.runnerPayoutAmount
    : null;

const proposedPayoutAmount =
  typeof pendingRouteChange?.providerEarningAmount === "number" &&
  Number.isFinite(pendingRouteChange.providerEarningAmount) &&
  pendingRouteChange.providerEarningAmount >= 0
    ? pendingRouteChange.providerEarningAmount
    : null;
const payoutDifference =
  payoutAmount !== null && proposedPayoutAmount !== null
    ? proposedPayoutAmount - payoutAmount
    : null;
const runnerCurrency = job?.currency ?? "KES";

const showRunnerEarning =
  !isShowingDropoff && payoutAmount !== null;

  const action = (() => {
    switch (stage) {
      case "pickup_en_route":
        return {
          label: "ARRIVED",
          actionType: "arrived" as const,
          isCompletion: false,
        };

      case "pickup_arrived":
        return {
          label: "START DELIVERY",
          actionType: "start_delivery" as const,
          isCompletion: false,
        };

      case "delivery_in_progress":
        return {
          label: nextRouteStop ? "ARRIVED AT STOP" : "ARRIVED",
          actionType: "arrived" as const,
          isCompletion: false,
        };

      case "delivery_arrived":
        return {
          label: "COMPLETE",
          actionType: "submit_completion" as const,
          isCompletion: true,
        };

      default:
        return null;
    }
  })();

  const isBusy =
    actionBusy || cancelBusy || Boolean(dashboard.jobBusyId);
  const routeChangeBlocksProgress =
    pendingRouteChange?.status === "awaiting_runner" ||
    pendingRouteChange?.status === "awaiting_payment";
  const stageActionLabel =
    pendingRouteChange?.status === "awaiting_runner"
      ? "REVIEW ROUTE CHANGE"
      : pendingRouteChange?.status === "awaiting_payment"
        ? "WAITING FOR PAYMENT"
        : action?.label ?? "";

  async function decidePendingRouteChange(action: "accept" | "decline") {
    if (!job?.id || routeChangeBusy || pendingRouteChange?.status !== "awaiting_runner") {
      return;
    }

    setRouteChangeBusy(true);
    try {
      const result = await apiRequest<{
        ok: boolean;
        message?: string;
        requiresCustomerPayment?: boolean;
      }>(
        `/api/runner/jobs/${encodeURIComponent(job.id)}/route-change`,
        { method: "POST", body: { action } },
      );

      Alert.alert(
        action === "accept" ? "Route change approved" : "Route change declined",
        result.message ||
          (action === "accept"
            ? "Your decision has been saved."
            : "The current route remains unchanged."),
      );
      await loadDashboard(true);
    } catch (cause) {
      Alert.alert(
        "Could not update route",
        cause instanceof Error
          ? cause.message
          : "Your decision could not be saved. Refresh the errand and try again.",
      );
    } finally {
      setRouteChangeBusy(false);
    }
  }

  // Light theme: navy actions.
  // Dark theme: blue actions.
  // Completion stays red in both themes.
  const regularActionBackground = isDark
    ? colors.blueAction
    : NAVY;

  function applyCollapsedMeasurement(height: number) {
    const measured = Math.max(1, Math.ceil(height));

    collapsedPanelHeight.current = measured;

    if (!panelExpandedRef.current) {
      panelHeight.setValue(measured);
    }

    if (expandedPanelHeight.current < measured) {
      expandedPanelHeight.current = measured;
    }
  }

  function applyExpandedMeasurement(height: number) {
    const maxHeight = Math.max(
      1,
      screenHeight - insets.top - 12,
    );

    const measured = Math.min(
      Math.max(
        collapsedPanelHeight.current,
        Math.ceil(height),
      ),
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

  function setExpanded(nextExpanded: boolean) {
    panelExpandedRef.current = nextExpanded;
    setPanelExpanded(nextExpanded);

    const targetHeight = nextExpanded
      ? expandedPanelHeight.current
      : collapsedPanelHeight.current;

    if (targetHeight > 0) {
      Animated.spring(panelHeight, {
        toValue: targetHeight,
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

      // Capture deliberate vertical swipes.
      onMoveShouldSetPanResponderCapture: (_event, gesture) =>
        Math.abs(gesture.dy) > 8 &&
        Math.abs(gesture.dy) > Math.abs(gesture.dx) * 1.15,

      // Additional responder fallback.
      onMoveShouldSetPanResponder: (_event, gesture) =>
        Math.abs(gesture.dy) > 8 &&
        Math.abs(gesture.dy) > Math.abs(gesture.dx) * 1.15,

      onPanResponderGrant: () => {
        panelHeight.stopAnimation((value) => {
          panelStartHeight.current = value;
        });
      },

      onPanResponderMove: (_event, gesture) => {
        const collapsed = collapsedPanelHeight.current;
        const expanded = Math.max(
          collapsed,
          expandedPanelHeight.current,
        );

        if (collapsed <= 0 || expanded <= collapsed) return;

        panelHeight.setValue(
          Math.max(
            collapsed,
            Math.min(
              expanded,
              panelStartHeight.current - gesture.dy,
            ),
          ),
        );
      },

      onPanResponderRelease: (_event, gesture) => {
        const collapsed = collapsedPanelHeight.current;
        const expanded = expandedPanelHeight.current;

        if (collapsed <= 0 || expanded <= collapsed) return;

        const currentHeight = Math.max(
          collapsed,
          Math.min(
            expanded,
            panelStartHeight.current - gesture.dy,
          ),
        );

        const shouldExpand =
          gesture.dy < -40 || gesture.vy < -0.35
            ? true
            : gesture.dy > 40 || gesture.vy > 0.35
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

      onPanResponderTerminationRequest: () => false,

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
  setLocalDeliveryArrivedAt(null);

  panelExpandedRef.current = false;
  setPanelExpanded(false);

  autoStartAttemptedJob.current = null;

  // Preserve measured panel heights between errands.
  // The layout callbacks will update them if dimensions change.
}, [job?.id]);

  useEffect(() => {
    if (pendingRouteChange?.status === "awaiting_runner") {
      // Bring the approval controls into view as soon as the proposal arrives.
      setExpanded(true);
    }
  }, [pendingRouteChange?.id, pendingRouteChange?.status]);

  useFocusEffect(
    useCallback(() => {
      const subscription = BackHandler.addEventListener(
        "hardwareBackPress",
        () => true,
      );

      return () => subscription.remove();
    }, []),
  );

  // An accepted errand automatically starts its pickup journey.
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

    void updateRunnerErrandStage(job.id, "start")
      .then(async (result) => {
        if (isErrandStage(result.errandStage)) {
          setLocalStage(result.errandStage);
        }

        setRouteState({ status: "idle" });
        setVoiceInstruction(null);

        await loadDashboard(true);
      })
      .catch((cause) => {
        Alert.alert(
          "Could not start pickup journey",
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

  useEffect(() => {
    const interval = isWaiting
      ? 1000
      : hasActiveRouteEta
        ? 30000
        : null;

    if (interval === null) return;

    setNow(Date.now());

    const timer = setInterval(
      () => setNow(Date.now()),
      interval,
    );

    return () => clearInterval(timer);
  }, [
    stage,
    isWaiting,
    hasActiveRouteEta,
    waitingStartedAt,
  ]);

  if (!job) return null;

  const canCancelAcceptedErrand =
    stage === "accepted" ||
    stage === "pickup_en_route" ||
    stage === "pickup_arrived";

  async function performAcceptedErrandCancellation() {
    const currentJob = job;
    if (!currentJob || !canCancelAcceptedErrand || isBusy) return;

    setCancelBusy(true);
    try {
      await cancelRunnerJob(currentJob.id, cancellationReason.trim() || undefined);
      setRouteState({ status: "idle" });
      setVoiceInstruction(null);
      setCancellationReasonVisible(false);
      setCancellationReason("");
      await loadDashboard(true);
      Alert.alert(
        "Errand cancelled",
        "The errand has been cancelled. Your cancellation rate and performance tier are affected, but your star rating is not reduced.",
      );
    } catch (cause) {
      Alert.alert(
        "Could not cancel errand",
        cause instanceof Error
          ? cause.message
          : "The errand could not be cancelled. Refresh and try again.",
      );
    } finally {
      setCancelBusy(false);
    }
  }

  function confirmAcceptedErrandCancellation() {
    if (!job || !canCancelAcceptedErrand || isBusy) return;
    Alert.alert(
      "Cancel accepted errand?",
      "Cancelling an accepted errand increases your cancellation rate and can affect your future incoming errand priority and performance tier. It does not reduce your star rating. Continue?",
      [
        { text: "Keep errand", style: "cancel" },
        {
          text: "Cancel errand",
          style: "destructive",
          onPress: () => setCancellationReasonVisible(true),
        },
      ],
    );
  }

  async function runStageAction(
    actionType:
      | "arrived"
      | "start_delivery"
      | "submit_completion",
  ) {
    const currentJob = job;

    if (!currentJob || isBusy) return;

    setActionBusy(true);

    try {
      const result = await updateRunnerErrandStage(
        currentJob.id,
        actionType,
      );

      const nextStage =
        result.status === "completion_submitted"
          ? "completion_submitted"
          : result.errandStage;

      if (isErrandStage(nextStage)) {
        setLocalStage(nextStage);
      }

      if (result.pickupArrivedAt) {
        setLocalPickupArrivedAt(result.pickupArrivedAt);
        setNow(Date.now());
      }

      if (result.deliveryArrivedAt) {
        setLocalDeliveryArrivedAt(result.deliveryArrivedAt);
        setNow(Date.now());
      }
// Keep the existing route visible on arrival.
// Reset guidance when the Runner starts delivery or submits completion.
if (actionType !== "arrived") {
  setRouteState({ status: "idle" });
}

setVoiceInstruction(null);

      await loadDashboard(true);
    } catch (cause) {
      Alert.alert(
        "Could not update errand",
        cause instanceof Error
          ? cause.message
          : "The errand stage could not be updated.",
      );
    } finally {
      setActionBusy(false);
    }
  }
function closeVerificationModal() {
  if (verificationBusy) return;

  setVerificationPhase(null);
  setVerificationCode("");
  setVerificationError("");
}

async function submitVerificationCode() {
  const currentJob = job;
  const phase = verificationPhase;

  if (
    !currentJob ||
    !phase ||
    verificationBusy ||
    isBusy ||
    !/^\d{4}$/.test(verificationCode)
  ) {
    return;
  }

  setVerificationBusy(true);
  setVerificationError("");

  try {
    const result = await verifyRunnerErrandCode(
      currentJob.id,
      phase,
      verificationCode,
    );

    if (
      !result.verified ||
      result.phase !== phase
    ) {
      throw new Error(
        "The verification could not be confirmed. Try again.",
      );
    }

    setVerificationPhase(null);
    setVerificationCode("");

    if (phase === "pickup") {
      // Only start delivery after pickup verification.
      await runStageAction("start_delivery");
      return;
    }

    // Drop-off is verified. Continue the existing
    // payment and Customer-rating process.
    continueCompletionFlow(currentJob);
  } catch (cause) {
    setVerificationError(
      cause instanceof Error
        ? cause.message
        : "The verification code could not be checked.",
    );
  } finally {
    setVerificationBusy(false);
  }
}

function continueCompletionFlow(
  currentJob: RunnerErrandJob,
) {
  const paymentStatus = currentJob.servicePaymentStatus;
  const paymentMethod = currentJob.servicePaymentMethod;

  // Already paid: proceed to Customer rating.
  if (paymentStatus === "paid" && Number(currentJob.cashDueAmount ?? 0) <= 0.01) {
    router.push({
      pathname: "/(app)/customer-rating/[id]",
      params: {
        id: currentJob.id,
        source: "already_paid",
      },
    } as never);

    return;
  }

  // Only unpaid cash payments can open cash collection.
  if (
    paymentStatus === "unpaid" &&
    paymentMethod === "cash"
  ) {
    router.push({
      pathname: "/(app)/payment-collection/[id]",
      params: {
        id: currentJob.id,
      },
    } as never);

    return;
  }

  // M-PESA must clear through the provider callback. Keep the Runner on
  // the payment screen, which polls the authoritative Customer payment state.
  if (paymentMethod === "in_app") {
    router.push({
      pathname: "/(app)/payment-collection/[id]",
      params: { id: currentJob.id },
    } as never);
    return;
  }

  if (paymentStatus === "pending") {
    Alert.alert(
      "Payment not confirmed",
      "The customer's M-PESA payment is still awaiting provider confirmation.",
    );
    return;
  }

  Alert.alert(
    "Payment details unavailable",
    "The customer's payment status could not be verified. Refresh the errand and try again.",
  );
}

function handleStageButtonPress() {
  const currentJob = job;

  if (
    !currentJob ||
    !action ||
    isBusy ||
    verificationBusy
  ) {
    return;
  }

  // START DELIVERY requires the pickup code.
  if (action.actionType === "start_delivery") {
    setVerificationCode("");
    setVerificationError("");
    setVerificationPhase("pickup");
    return;
  }

  // COMPLETE requires the drop-off code first.
  if (action.actionType === "submit_completion") {
    setVerificationCode("");
    setVerificationError("");
    setVerificationPhase("dropoff");
    return;
  }

  // ARRIVED continues to work as before.
  void runStageAction(action.actionType);
}

  const collapsedContent = (
    <View style={styles.headerRow}>
      {/* CALL — LEFT */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Call customer"
        onPress={() => {
          router.push({
            pathname: "/(app)/errand/[id]/messages",
            params: { id: job.id },
          } as never);
        }}
        style={({ pressed }) => [
          styles.headerIconButton,
          { opacity: pressed ? 0.72 : 1 },
        ]}
      >
        <Ionicons name="call" size={19} color="#FFFFFF" />
      </Pressable>

      {/* ETA / WAITING TIME — CENTRE */}
{/* ETA — CENTRE, TWO ROWS */}
<Pressable
  accessibilityRole="button"
  accessibilityLabel={
    panelExpanded
      ? "Collapse errand details"
      : "Expand errand details"
  }
  accessibilityState={{ expanded: panelExpanded }}
  onPress={() => setExpanded(!panelExpandedRef.current)}
  style={styles.headerEta}
>
  {headerEtaPrimary ? (
    <Text
      style={[
        styles.headerEtaPrimary,
        { color: colors.text },
      ]}
      numberOfLines={1}
    >
      {headerEtaPrimary}
    </Text>
  ) : null}

  {headerEtaSecondary ? (
    <Text
      style={[
        styles.headerEtaSecondary,
        { color: colors.textMuted },
      ]}
      numberOfLines={1}
    >
      {headerEtaSecondary}
    </Text>
  ) : null}
</Pressable>

{/* HAMBURGER — OPENS THE RUNNER MENU */}
<Pressable
  accessibilityRole="button"
  accessibilityLabel="Open Runner menu"
  onPress={() => dashboard.setRunnerMenuOpen(true)}
  style={({ pressed }) => [
    styles.headerIconButton,
    { opacity: pressed ? 0.72 : 1 },
  ]}
>
  <Ionicons name="menu" size={23} color="#FFFFFF" />
</Pressable>
    </View>
  );

  const expandedDetails = (
    <View style={styles.sheetDetails}>
{/* ACTIVE LEG ADDRESS */}
{activeLocationLabel ? (
  <View style={styles.addressRow}>
    <Ionicons
      name="location-outline"
      size={19}
      color={colors.textMuted}
    />

    <Text
      style={[
        styles.addressText,
        { color: colors.text },
      ]}
      numberOfLines={2}
    >
      {activeLocationLabel}
    </Text>
  </View>
) : null}

      {pendingRouteChange?.status === "awaiting_runner" ? (
        <View
          style={{
            padding: 14,
            borderRadius: 16,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface,
            gap: 10,
          }}
        >
          <Text style={{ color: colors.text, fontSize: 14, fontWeight: "900" }}>
            Customer requested a route change
          </Text>
          <Text style={{ color: colors.textMuted, fontSize: 12, lineHeight: 18 }}>
            Review the proposed route before accepting. Your current route stays unchanged until the request is approved and any required in-app payment is confirmed.
          </Text>
          {pendingRouteChange.pickupLabel && pendingRouteChange.pickupLabel !== job?.pickupLabel ? (
            <Text style={{ color: colors.text, fontSize: 13, fontWeight: "700" }}>
              New pickup: {pendingRouteChange.pickupLabel}
            </Text>
          ) : null}
          {pendingRouteChange.deliveryLabel && pendingRouteChange.deliveryLabel !== job?.destinationLabel ? (
            <Text style={{ color: colors.text, fontSize: 13, fontWeight: "700" }}>
              New drop-off: {pendingRouteChange.deliveryLabel}
            </Text>
          ) : null}
          {(pendingRouteChange.addedStops ?? []).map((stop, index) => (
            <View key={`pending-route-stop-${index}`} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
              <Ionicons name="flag-outline" size={16} color={colors.amber} />
              <Text style={{ flex: 1, color: colors.text, fontSize: 13, fontWeight: "700" }}>
                {stop.label}
              </Text>
            </View>
          ))}
          {(pendingRouteChange.removedStops ?? []).map((stop, index) => (
            <View key={`removed-route-stop-${index}`} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
              <Ionicons name="remove-circle-outline" size={16} color={colors.red} />
              <Text style={{ flex: 1, color: colors.red, fontSize: 13, fontWeight: "700" }}>
                Remove: {stop.label}
              </Text>
            </View>
          ))}
          {pendingRouteChange.editTarget === "stops" ? (
            <Text style={{ color: colors.textMuted, fontSize: 11, lineHeight: 16 }}>
              The Customer requested changes to the remaining stops. Completed stops are unchanged. Review the stop additions and removals before accepting.
            </Text>
          ) : null}
          <View
            style={{
              padding: 12,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.blueSoft,
              gap: 6,
            }}
          >
            {proposedPayoutAmount !== null ? (
              <>
                <Text style={{ color: colors.textMuted, fontSize: 10, fontWeight: "900", letterSpacing: 0.7 }}>
                  YOUR UPDATED NET PAYOUT
                </Text>
                <Text style={{ color: colors.text, fontSize: 25, fontWeight: "900", fontVariant: ["tabular-nums"] }}>
                  {formatRunnerPayout(proposedPayoutAmount, runnerCurrency)}
                </Text>
                {payoutAmount !== null ? (
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
                    <Text style={{ color: colors.textMuted, fontSize: 11, fontWeight: "700" }}>
                      Current: {formatRunnerPayout(payoutAmount, runnerCurrency)}
                    </Text>
                    {payoutDifference !== null ? (
                      <Text style={{
                        color: payoutDifference > 0 ? colors.success : payoutDifference < 0 ? colors.warning : colors.textMuted,
                        fontSize: 11,
                        fontWeight: "900",
                      }}>
                        {payoutDifference > 0
                          ? "Increase: " + formatRunnerPayout(payoutDifference, runnerCurrency)
                          : payoutDifference < 0
                            ? "Decrease: " + formatRunnerPayout(Math.abs(payoutDifference), runnerCurrency)
                            : "No change from current payout"}
                      </Text>
                    ) : null}
                  </View>
                ) : null}
                <Text style={{ color: colors.textMuted, fontSize: 10, lineHeight: 15 }}>
                  Estimated Runner earnings after SaMi commission if you accept this route. Any Customer payment is separate.
                </Text>
              </>
            ) : (
              <>
                <Text style={{ color: colors.warning, fontSize: 12, fontWeight: "900" }}>
                  Updated Runner payout unavailable
                </Text>
                <Text style={{ color: colors.textMuted, fontSize: 11, lineHeight: 16 }}>
                  Refresh this errand before accepting so you can review the proposed earnings.
                </Text>
              </>
            )}
          </View>
          {pendingRouteChange.paymentRequired ? (
            <Text style={{ color: colors.textMuted, fontSize: 12 }}>
              Additional Customer payment required: {formatRunnerPayout(
                Number(pendingRouteChange.additionalPaymentAmount ?? 0),
                runnerCurrency,
              )}
            </Text>
          ) : null}
          {Number(pendingRouteChange.cashDueAmount ?? 0) > 0 ? (
            <Text style={{ color: colors.text, fontSize: 12, lineHeight: 18, fontWeight: "700" }}>
              If approved, collect {formatRunnerPayout(Number(pendingRouteChange.cashDueAmount), runnerCurrency)} from the Customer in cash at completion.
            </Text>
          ) : null}
          <View style={{ flexDirection: "row", gap: 10 }}>
            <Pressable
              disabled={routeChangeBusy}
              onPress={() => void decidePendingRouteChange("decline")}
              style={{
                flex: 1,
                minHeight: 44,
                borderRadius: 12,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: colors.surface,
                borderWidth: 1,
                borderColor: colors.border,
                opacity: routeChangeBusy ? 0.6 : 1,
              }}
            >
              <Text style={{ color: colors.text, fontSize: 13, fontWeight: "800" }}>Decline</Text>
            </Pressable>
            <Pressable
              disabled={routeChangeBusy || proposedPayoutAmount === null}
              onPress={() => void decidePendingRouteChange("accept")}
              style={{
                flex: 1,
                minHeight: 44,
                borderRadius: 12,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: regularActionBackground,
                opacity: routeChangeBusy || proposedPayoutAmount === null ? 0.45 : 1,
              }}
            >
              {routeChangeBusy
                ? <ActivityIndicator color="#FFFFFF" />
                : <Text style={{ color: "#FFFFFF", fontSize: 13, fontWeight: "800" }}>Accept route change</Text>}
            </Pressable>
          </View>
        </View>
      ) : pendingRouteChange?.status === "awaiting_payment" &&
        pendingRouteChange.runnerApprovalStatus === "accepted" ? (
        <View style={{ padding: 12, borderRadius: 14, backgroundColor: colors.blueSoft, gap: 4 }}>
          <Text style={{ color: colors.text, fontSize: 13, fontWeight: "800" }}>
            Route change approved
          </Text>
          <Text style={{ color: colors.textMuted, fontSize: 12 }}>
            Waiting for the Customer's additional M-PESA payment. The route change is not active yet.
          </Text>
        </View>
      ) : null}

      {/* CUSTOMER — HIDDEN WHEN DELIVERY STARTS */}
      {showCustomerDetails ? (
        <View style={styles.customerRow}>
          {customerFirstName ? (
            <Text
              style={[
                styles.customerNameText,
                { color: colors.text },
              ]}
              numberOfLines={1}
            >
              {customerFirstName}
            </Text>
          ) : null}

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
      ) : null}

     {/* RUNNER NET PAYOUT */}
{showRunnerEarning ? (
  <View
    style={[
      styles.earningContainer,
      {
        backgroundColor: colors.blueSoft,
        borderColor: colors.border,
      },
    ]}
  >
    <Text
      style={[
        styles.earningText,
        { color: colors.text },
      ]}
      numberOfLines={1}
    >
      {formatRunnerPayout(
        payoutAmount!,
        job.currency ?? "KES",
      )}
      {" · Net payout"}
    </Text>
  </View>
) : null}

      {/* CURRENT STAGE ACTION */}
      {action ? (
        <Pressable
          disabled={isBusy || routeChangeBlocksProgress}
          onPress={handleStageButtonPress}
          style={({ pressed }) => [
            styles.stageButton,
            {
              backgroundColor: action.isCompletion
                ? COMPLETE_RED
                : regularActionBackground,
              opacity: isBusy || routeChangeBlocksProgress || pressed ? 0.78 : 1,
            },
          ]}
        >
          {isBusy ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <Text style={styles.stageButtonText}>
              {stageActionLabel}
            </Text>
          )}
        </Pressable>
      ) : stage === "completion_submitted" ? (
        <View
          style={[
            styles.stageButton,
            { backgroundColor: COMPLETE_RED },
          ]}
        >
          <Ionicons
            name="checkmark-circle"
            size={19}
            color="#FFFFFF"
          />

          <Text style={styles.stageButtonText}>
            SUBMITTED
          </Text>
        </View>
      ) : null}

      {canCancelAcceptedErrand ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Cancel accepted errand"
          disabled={isBusy || routeChangeBlocksProgress}
          onPress={confirmAcceptedErrandCancellation}
          style={({ pressed }) => ({
            minHeight: 48,
            borderWidth: 1,
            borderColor: colors.danger,
            borderRadius: 14,
            backgroundColor: colors.surface,
            alignItems: "center",
            justifyContent: "center",
            opacity: isBusy || routeChangeBlocksProgress || pressed ? 0.6 : 1,
            marginTop: 10,
          })}
        >
          {cancelBusy ? (
            <ActivityIndicator color={colors.danger} />
          ) : (
            <Text style={{ color: colors.danger, fontSize: 13, fontWeight: "800" }}>
              CANCEL ERRAND
            </Text>
          )}
        </Pressable>
      ) : null}
    </View>
  );

  const measurementStyle = [
    styles.panelMeasure,
    { paddingBottom: Math.max(insets.bottom, 12) },
  ];

  return (
    <View pointerEvents="box-none" style={styles.root}>
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={measurementStyle}
        onLayout={(event) =>
          applyCollapsedMeasurement(
            event.nativeEvent.layout.height,
          )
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
          applyExpandedMeasurement(
            event.nativeEvent.layout.height,
          )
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
            <Modal
        visible={verificationPhase !== null}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={closeVerificationModal}
      >
        <KeyboardAvoidingView
          behavior={
            Platform.OS === "ios"
              ? "padding"
              : undefined
          }
          style={{
            flex: 1,
            justifyContent: "center",
            padding: 24,
            backgroundColor: colors.overlay,
          }}
        >
          <View
            style={{
              width: "100%",
              maxWidth: 420,
              alignSelf: "center",
              padding: 24,
              borderRadius: 22,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface,
              gap: 16,
            }}
          >
            <View
              style={{
                alignItems: "center",
                gap: 8,
              }}
            >
              <View
                style={{
                  width: 48,
                  height: 48,
                  borderRadius: 24,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: colors.blueSoft,
                }}
              >
                <Ionicons
                  name="shield-checkmark-outline"
                  size={25}
                  color={colors.blue}
                />
              </View>

              <Text
                style={{
                  color: colors.textMuted,
                  fontSize: 11,
                  fontWeight: "800",
                  letterSpacing: 1,
                }}
              >
                CUSTOMER VERIFICATION
              </Text>

              <Text
                style={{
                  color: colors.text,
                  fontSize: 22,
                  fontWeight: "900",
                  textAlign: "center",
                }}
              >
                {verificationPhase === "pickup"
                  ? "Verify pickup code"
                  : "Verify drop-off code"}
              </Text>

              <Text
                style={{
                  color: colors.textMuted,
                  fontSize: 14,
                  lineHeight: 21,
                  textAlign: "center",
                }}
              >
                Ask the Customer to show you the
                four-digit code displayed in their
                SaMi app.
              </Text>
            </View>

            <TextInput
              value={verificationCode}
              onChangeText={(value) => {
                setVerificationCode(
                  value.replace(/\D/g, "").slice(0, 4),
                );

                if (verificationError) {
                  setVerificationError("");
                }
              }}
              keyboardType="number-pad"
              maxLength={4}
              autoFocus
              selectTextOnFocus
              returnKeyType="done"
              onSubmitEditing={() =>
                void submitVerificationCode()
              }
              placeholder="0000"
              placeholderTextColor={colors.textSubtle}
              accessibilityLabel="Four-digit verification code"
              style={{
                height: 64,
                width: "100%",
                borderRadius: 14,
                borderWidth: 1.5,
                borderColor: verificationError
                  ? colors.danger
                  : colors.borderStrong,
                backgroundColor: colors.surfaceSunken,
                color: colors.text,
                fontSize: 30,
                fontWeight: "900",
                letterSpacing: 12,
                textAlign: "center",
                fontVariant: ["tabular-nums"],
              }}
            />

            {verificationError ? (
              <Text
                style={{
                  color: colors.danger,
                  fontSize: 13,
                  fontWeight: "700",
                  textAlign: "center",
                }}
              >
                {verificationError}
              </Text>
            ) : null}

            <View
              style={{
                flexDirection: "row",
                gap: 10,
              }}
            >
              <Pressable
                disabled={verificationBusy}
                onPress={closeVerificationModal}
                style={{
                  flex: 1,
                  minHeight: 52,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: 14,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.surfaceSunken,
                  opacity: verificationBusy ? 0.6 : 1,
                }}
              >
                <Text
                  style={{
                    color: colors.text,
                    fontSize: 14,
                    fontWeight: "800",
                  }}
                >
                  CANCEL
                </Text>
              </Pressable>

              <Pressable
                disabled={
                  verificationBusy ||
                  verificationCode.length !== 4
                }
                onPress={() =>
                  void submitVerificationCode()
                }
                style={{
                  flex: 1,
                  minHeight: 52,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: 14,
                  backgroundColor: colors.blueAction,
                  opacity:
                    verificationBusy ||
                    verificationCode.length !== 4
                      ? 0.55
                      : 1,
                }}
              >
                {verificationBusy ? (
                  <ActivityIndicator color={colors.onBlue} />
                ) : (
                  <Text
                    style={{
                      color: colors.onBlue,
                      fontSize: 14,
                      fontWeight: "900",
                    }}
                  >
                    VERIFY CODE
                  </Text>
                )}
              </Pressable>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
      <Modal
        visible={cancellationReasonVisible}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => {
          if (!cancelBusy) setCancellationReasonVisible(false);
        }}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          style={{
            flex: 1,
            justifyContent: "center",
            padding: 24,
            backgroundColor: colors.overlay,
          }}
        >
          <View
            style={{
              width: "100%",
              maxWidth: 420,
              alignSelf: "center",
              padding: 24,
              borderRadius: 22,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface,
              gap: 14,
            }}
          >
            <Text style={{ color: colors.text, fontSize: 20, fontWeight: "900" }}>
              Cancel this errand?
            </Text>
            <Text style={{ color: colors.textMuted, fontSize: 14, lineHeight: 21 }}>
              A reason helps SaMi understand the cancellation. This is optional and does not reduce your star rating.
            </Text>
            <TextInput
              value={cancellationReason}
              onChangeText={setCancellationReason}
              maxLength={1000}
              multiline
              editable={!cancelBusy}
              textAlignVertical="top"
              placeholder="Add a cancellation reason (optional)"
              placeholderTextColor={colors.textSubtle}
              accessibilityLabel="Optional Runner cancellation reason"
              style={{
                minHeight: 112,
                width: "100%",
                borderRadius: 14,
                borderWidth: 1,
                borderColor: colors.borderStrong,
                backgroundColor: colors.surfaceSunken,
                color: colors.text,
                padding: 14,
                fontSize: 14,
                lineHeight: 20,
              }}
            />
            <Text style={{ color: colors.textMuted, fontSize: 11, textAlign: "right" }}>
              {cancellationReason.length}/1000
            </Text>
            <View style={{ flexDirection: "row", gap: 10 }}>
              <Pressable
                disabled={cancelBusy}
                onPress={() => setCancellationReasonVisible(false)}
                style={{
                  flex: 1,
                  minHeight: 52,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: 14,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.surfaceSunken,
                  opacity: cancelBusy ? 0.6 : 1,
                }}
              >
                <Text style={{ color: colors.text, fontSize: 14, fontWeight: "800" }}>KEEP ERRAND</Text>
              </Pressable>
              <Pressable
                disabled={cancelBusy}
                onPress={() => void performAcceptedErrandCancellation()}
                style={{
                  flex: 1,
                  minHeight: 52,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: 14,
                  backgroundColor: colors.danger,
                  opacity: cancelBusy ? 0.6 : 1,
                }}
              >
                {cancelBusy ? (
                  <ActivityIndicator color={colors.onBlue} />
                ) : (
                  <Text style={{ color: colors.onBlue, fontSize: 14, fontWeight: "900" }}>CONFIRM CANCEL</Text>
                )}
              </Pressable>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
root: {
  ...StyleSheet.absoluteFill,
  overflow: "visible",
  zIndex: 40,
  elevation: 40,
},

  panelMeasure: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    opacity: 0,
    paddingHorizontal: 16,
    paddingTop: 10,
    backgroundColor: "transparent",
  },

  panel: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 20,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingHorizontal: 16,
    paddingTop: 10,
    overflow: "hidden",
    elevation: 18,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: -5 },
    shadowOpacity: 0.16,
    shadowRadius: 15,
  },
headerRow: {
  width: "100%",
  minHeight: 64,
  paddingVertical: 8,
  flexDirection: "row",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 12,
},

headerEta: {
  flex: 1,
  minWidth: 0,
  minHeight: 48,
  alignItems: "center",
  justifyContent: "center",
  gap: 2,
},

headerEtaPrimary: {
  fontSize: 22,
  lineHeight: 27,
  fontWeight: "900",
  fontVariant: ["tabular-nums"],
  textAlign: "center",
},

headerEtaSecondary: {
  fontSize: 12,
  lineHeight: 22,
  fontWeight: "700",
  fontVariant: ["tabular-nums"],
  textAlign: "center",
},

addressRow: {
  minHeight: 30,
  flexDirection: "row",
  alignItems: "flex-start",
  gap: 9,
},

addressText: {
  flex: 1,
  fontSize: 15,
  lineHeight: 21,
  fontWeight: "600",
},

earningContainer: {
  alignSelf: "flex-start",
  minHeight: 42,
  paddingHorizontal: 12,
  paddingVertical: 9,
  borderWidth: 1,
  borderRadius: 12,
  justifyContent: "center",
},

earningText: {
  fontSize: 13,
  lineHeight: 18,
  fontWeight: "800",
},

  headerIconButton: {
    width: 44,
    height: 44,
    flexShrink: 0,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: NAVY,
  },

  headerEtaText: {
    fontSize: 16,
    lineHeight: 21,
    fontWeight: "900",
    fontVariant: ["tabular-nums"],
    textAlign: "center",
  },

  sheetDetails: {
    gap: 12,
    paddingTop: 14,
    paddingBottom: 3,
    paddingHorizontal: 1,
  },

  distanceRow: {
    minHeight: 27,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },

  detailLabel: {
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.45,
  },

  distanceValue: {
    fontSize: 16,
    fontWeight: "900",
    fontVariant: ["tabular-nums"],
  },

  customerRow: {
    minHeight: 25,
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


  stageButton: {
    minHeight: 52,
    borderRadius: 13,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 16,
  },

  stageButtonText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "900",
    letterSpacing: 0.45,
  },
});