import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType, type ReactNode } from "react";
import {
  ActivityIndicator,
  Animated,
  Image,
  PanResponder,
  BackHandler,
  Pressable,
  SafeAreaView,
  StatusBar,
  Text,
  TextInput,
  View,
  KeyboardAvoidingView,
  Platform,
  Modal,
  Linking,
  Share,
} from "react-native";
import MapView, { AnimatedRegion, Marker, Polyline, PROVIDER_GOOGLE } from "react-native-maps";
import {
  router,
  useFocusEffect,
  useLocalSearchParams,
} from "expo-router";
import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import {
  getRunnerMarkerRotation,
  getRunnerTransportMarkerType,
  isCurrentRunnerLocationRequest,
  isRunnerFixTimestampOrdered,
  shouldAnimateRunnerFix,
  shouldFrameCustomerTrackingRoute,
} from "./customer-live-tracking-logic.mjs";

type AnimatedRunnerMarkerProps = Omit<ComponentProps<typeof Marker>, "coordinate"> & {
  coordinate: AnimatedRegion;
  children?: ReactNode;
};
const AnimatedRunnerMarker = Marker.Animated as unknown as ComponentType<AnimatedRunnerMarkerProps>;
import * as Clipboard from "expo-clipboard";
import { apiRequest, dispatchGet, locationGet } from "@/api";
import {
  getCustomerRunnerConversation,
  getCustomerRunnerUnreadCount,
  sendCustomerRunnerMessage,
} from "@/features/errands/customer-runner-messaging";
import { useSaMiTheme } from "@/theme";
import { useCustomerErrandLifecycle } from "@/features/errands/useCustomerErrandLifecycle";
import { useCustomerCallMiniPlayer } from "@/features/errands/customer-call-mini-player-state";
import { retryCustomerErrandDispatch } from "@/features/errands/customer-lifecycle-api";
import {
  takeLiveTrackingRouteUpdate,
} from "@/features/errands/pickup-delivery-route-draft";

type Point = { latitude: number; longitude: number };
type ErrandData = {
  id: string;
  public_code: string;
  status: string;
  category: string;
  title: string;
  item_size?: string | null;
  item_budget_amount?: string | number | null;
  priority?: string | null;

  pickup_location?: string | null;
  destination_location?: string | null;

  pickup_latitude?: string | number | null;
  pickup_longitude?: string | number | null;
  destination_latitude?: string | number | null;
  destination_longitude?: string | number | null;
  route_stops?: Array<{
    label: string;
    latitude: number | string;
    longitude: number | string;
  }> | null;
  pending_route_change?: {
    id: string;
    status: string;
    pickupLabel?: string;
    deliveryLabel?: string;
    runnerApprovalRequired?: boolean;
    runnerApprovalStatus?: string;
    paymentRequired?: boolean;
    paymentStatus?: string;
    additionalPaymentAmount?: number;
    cashDueAmount?: number;
    addedStops?: Array<{
      label: string;
      latitude: number;
      longitude: number;
    }>;
  } | null;
  transport_type?: "bicycle" | "motorbike" | "vehicle" | null;
  transport_fare_amount?: string | number | null;

  service_payment_method?: string | null;
  service_fee_amount?: string | number | null;
  payment_status?: string | null;
  app_payment_checkout_status?: string | null;
};
type DetailResponse = { errand: ErrandData };
type CustomerPaymentStatusResponse = {
  paymentStatus: string;
  checkoutStatus: string | null;
  confirmed: boolean;
  dispatchQueued: boolean;
  errandStatus: string;
  latestAttempt: {
    id: string;
    status: string;
    statusCheckCount: number;
    lastCheckedAt: string | null;
    manualReviewRequired: boolean;
  } | null;
};
type RunnerNavigationProgress = {
  stage: "pickup" | "delivery";
  etaSeconds: number;
  distanceRemainingMeters: number;
  updatedAt: string;
};

type LiveLocationResponse = {
  location: null | {
    latitude: number;
    longitude: number;
    capturedAt: string;
    accuracyMeters: number | null;
    headingDegrees: number | null;
    speedMetersPerSecond: number | null;
    isFresh: boolean;
    ageSeconds: number | null;
  };
  navigationProgress?: RunnerNavigationProgress | null;
  errandStage?: "accepted" | "pickup_en_route" | "pickup_arrived" | "delivery_in_progress" | "delivery_arrived" | null;
  routeStopIndex?: number;
};
type RunnerPhotoResponse = {
  photoUrl: string | null;
  expiresAt: string | null;
};
type CustomerErrandVerification = {
  phase: "pickup" | "dropoff" | "verified" | "unavailable";
  code: string | null;
};

type CustomerErrandVerificationResponse = {
  verification: CustomerErrandVerification;
};
type RunnerVehicleResponse = {
  vehicle: {
    vehicleType: string;
    model: string | null;
    registration: string | null;
  } | null;
};

type RouteResponse = { route: { coordinates: [number, number][]; distanceKm?: number; durationSeconds?: number } };
const asNumber = (value: string | number | null | undefined) => { const n = Number(value); return Number.isFinite(n) ? n : null; };
type SheetLevel = 0 | 1 | 2;
const RUNNER_STAGE_LABELS = {
  accepted: "Runner accepted",
  pickup_en_route: "Heading to pickup",
  pickup_arrived: "Arrived at pickup",
  delivery_in_progress: "Delivering your errand",
  delivery_arrived: "Arrived at destination",
} as const;

const RUNNER_STAGE_DESCRIPTIONS = {
  accepted:
    "Your Runner has accepted. SaMi is preparing the pickup journey.",
  pickup_en_route:
    "Your Runner is travelling to the pickup location.",
  pickup_arrived:
    "Your Runner has arrived at pickup.",
  delivery_in_progress:
    "Your errand is on its way to the destination.",
  delivery_arrived:
    "Your Runner has arrived at the destination.",
} as const;

const RUNNER_UI_PREVIEW_PROFILE = {
  fullName: "Joel",
  errandStage: "pickup_en_route" as const,
  photoUrl: null,
  ratingAverage: 4.9,
};

const RUNNER_UI_PREVIEW_DETAILS = {
  pickupEta: "3 min",
  vehicleRegistration: "KMHE339M",
  vehicleColour: "Black",
  vehicleModel: "Spiro Ekon",
  pickupCode: "9322",
} as const;

function getRunnerVehicleTypeLabel(vehicleType: string): string {
  switch (vehicleType) {
    case "bicycle":
      return "Bicycle";

    case "motorcycle":
      return "Motorbike";

    case "car":
      return "Vehicle";

    case "van":
      return "Van";

    default:
      return "Vehicle";
  }
}

function formatRemainingTime(seconds: number | null): string {
  if (seconds === null) return "--:--";

  const remaining = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(remaining / 60);
  const secondsPart = remaining % 60;

  return `${minutes}:${String(secondsPart).padStart(2, "0")}`;
}
export default function CustomerLiveTrackingScreen() {
  const params = useLocalSearchParams<{
  id?: string | string[];
  publicCode?: string;
  paymentNeedsAttention?: string;
  previewRunner?: string;
  paymentNotice?: string;
}>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id || "";
  const isRunnerUiPreview =
  __DEV__ && params.previewRunner === "1";
  const publicCode =
  typeof params.publicCode === "string"
    ? params.publicCode
    : "";

const paymentNeedsAttention =
  params.paymentNeedsAttention === "1";
  const paymentNotice =
  typeof params.paymentNotice === "string"
    ? params.paymentNotice
    : "";
 const {
  colors,
  common,
  spacing,
  isDark,
  showOverlay,
  hideOverlay,
} = useSaMiTheme();
  const lifecycle = useCustomerErrandLifecycle({ errandId: id, pollingInterval: 5000 });
  const completionNavigationRef = useRef(false);

  useEffect(() => {
    completionNavigationRef.current = false;
  }, [id]);
  const runnerForDisplay =
  lifecycle.runner ??
  (isRunnerUiPreview
    ? RUNNER_UI_PREVIEW_PROFILE
    : null);

    const assignedRunnerRef =
  lifecycle.runner?.runnerRef ?? null;

  const runnerTrackingActive =
    lifecycle.lifecycle?.dispatch.status === "accepted" ||
    ["accepted", "in_progress", "completion_submitted"].includes(
      lifecycle.status || "",
    );

useFocusEffect(
  useCallback(() => {
    let active = true;

    let refreshTimer:
      ReturnType<typeof setTimeout> | null = null;

    if (!id || !assignedRunnerRef || isRunnerUiPreview) {
      setCustomerRunnerPhotoUrl(null);

      return () => {
        active = false;
      };
    }

    setCustomerRunnerPhotoUrl(null);

    async function loadRunnerPhoto() {
      try {
        const response =
          await apiRequest<RunnerPhotoResponse>(
            `/api/customer/errands/${encodeURIComponent(id)}/runner-photo`,
          );

        if (!active) return;

        setCustomerRunnerPhotoUrl(response.photoUrl);

        if (response.photoUrl) {
          const expiryTime = response.expiresAt
            ? Date.parse(response.expiresAt)
            : NaN;

          const refreshDelay =
            Number.isFinite(expiryTime)
              ? Math.max(
                  60_000,
                  expiryTime - Date.now() - 5 * 60_000,
                )
              : 50 * 60 * 1000;

          refreshTimer = setTimeout(
            () => {
              void loadRunnerPhoto();
            },
            refreshDelay,
          );
        }
      } catch {
        // Keep the initials fallback when photo loading fails.
        if (active) {
          setCustomerRunnerPhotoUrl(null);
        }
      }
    }

    void loadRunnerPhoto();

    return () => {
      active = false;

      if (refreshTimer) {
        clearTimeout(refreshTimer);
      }
    };
  }, [
    id,
    assignedRunnerRef,
    isRunnerUiPreview,
  ]),
);

useFocusEffect(
  useCallback(() => {
    let active = true;

    if (!id || !runnerTrackingActive || isRunnerUiPreview) {
      setCustomerRunnerVehicle(null);
      setCustomerRunnerVehicleLoading(false);

      return () => {
        active = false;
      };
    }

    setCustomerRunnerVehicle(null);
    setCustomerRunnerVehicleLoading(true);

    async function loadRunnerVehicle() {
      try {
        const response =
          await apiRequest<RunnerVehicleResponse>(
            `/api/customer/errands/${encodeURIComponent(id)}/runner-vehicle`,
          );

        if (!active) return;

        setCustomerRunnerVehicle(response.vehicle);
      } catch {
        if (active) {
          setCustomerRunnerVehicle(null);
        }
      } finally {
        if (active) {
          setCustomerRunnerVehicleLoading(false);
        }
      }
    }

    void loadRunnerVehicle();

    return () => {
      active = false;
    };
  }, [
    id,
    runnerTrackingActive,
    isRunnerUiPreview,
  ]),
);

  async function retrySearch() {
  if (retrying || !id) return;

  setRetrying(true);

  try {
    await retryCustomerErrandDispatch(id);
    await lifecycle.refresh();

    showOverlay({
      type: "success",
      title: "Runner search restarted",
      message: "SaMi is looking for a Runner again.",
      showState: true,
      primaryAction: {
        label: "Continue",
        onClick: hideOverlay,
      },
    });
  } catch (cause) {
    showOverlay({
      type: "error",
      title: "Could not retry",
      message:
        cause instanceof Error
          ? cause.message
          : "SaMi could not restart Runner dispatch. Please try again.",
      showState: false,
    });
  } finally {
    setRetrying(false);
  }
}

function cancelSearch() {
  if (cancelling || !id || !lifecycle.canCancel) return;

  showOverlay({
    type: "warning",
    title: "Cancel this delivery?",
    message:
      "You can cancel before the Runner verifies pickup. Once pickup is verified and the item is with the Runner, cancellation must be arranged through SaMi support.",
    showState: false,
    primaryAction: {
      label: "Cancel delivery",
      onClick: async () => {
        hideOverlay();
        setCancelling(true);
 const actionResult = await lifecycle.cancel({
  reason: "Customer cancelled before pickup handoff.",
});
        setCancelling(false);
if (!actionResult) {
  showOverlay({
    type: "error",
    title: "Cancellation failed",
    message: lifecycle.error ||
      "SaMi could not cancel this delivery. Please try again.",
    showState: false,
  });
} else if (
  errand?.service_payment_method === "in_app" &&
  errand.payment_status === "paid"
) {
  showOverlay({
    type: actionResult.refundReviewRequired ? "warning" : "info",
    title: "Delivery cancelled",
    message:
      actionResult?.refundMessage ||
      actionResult.message ||
      "Your delivery has been cancelled. Check your M-PESA refund status.",
    showState: false,
    primaryAction: {
      label: "Continue",
      onClick: hideOverlay,
    },
  });
}
      },
    },
    secondaryAction: { label: "Keep delivery", onClick: hideOverlay },
  });
}

  const mapRef = useRef<MapView | null>(null);
  const framed = useRef(false);
  const lastFramedRouteKeyRef = useRef("");
  const frameRouteRef = useRef<() => void>(() => {});
  const runnerAnimatedCoordinateRef = useRef<AnimatedRegion | null>(null);
  const runnerLocationRequestInFlightRef = useRef(false);
  const runnerLocationEpochRef = useRef(0);
  const runnerMarkerHasBeenFramedRef = useRef(false);
  const lastRunnerMapLocationRef = useRef<{
    latitude: number;
    longitude: number;
    capturedAtMs: number;
    isFresh: boolean;
  } | null>(null);
  const [errand, setErrand] = useState<ErrandData | null>(null);
  const [manualPaymentReviewRequired, setManualPaymentReviewRequired] = useState(false);
  const [paymentReconciliationBusy, setPaymentReconciliationBusy] = useState(false);
  const [paymentReconciliationError, setPaymentReconciliationError] = useState("");
  const [route, setRoute] = useState<Point[]>([]);
  const [runner, setRunner] = useState<Point | null>(null);
  const [runnerCapturedAt, setRunnerCapturedAt] = useState<string | null>(null);
  const [runnerLocationIsFresh, setRunnerLocationIsFresh] = useState(false);
  const [runnerMarkerRotation, setRunnerMarkerRotation] = useState<number | null>(null);
  const [liveRunnerStage, setLiveRunnerStage] =
    useState<LiveLocationResponse["errandStage"]>(null);
  const [customerRunnerPhotoUrl, setCustomerRunnerPhotoUrl] =
  useState<string | null>(null);
  const [customerRunnerVehicle, setCustomerRunnerVehicle] =
  useState<RunnerVehicleResponse["vehicle"]>(null);
  const runnerMarkerTransportType =
    getRunnerTransportMarkerType(customerRunnerVehicle?.vehicleType);
  const [customerVerification, setCustomerVerification] =
  useState<CustomerErrandVerification | null>(null);
  const [copiedVerificationKey, setCopiedVerificationKey] =
  useState<string | null>(null);

const [customerRunnerVehicleLoading, setCustomerRunnerVehicleLoading] =
  useState(false);
const [pendingRoutePaymentBusy, setPendingRoutePaymentBusy] = useState(false);
  const [routeMetrics, setRouteMetrics] = useState<{ distanceKm: number | null; durationSeconds: number | null }>({ distanceKm: null, durationSeconds: null });
  // Customer-to-Runner quick chat
const [runnerChatDraft, setRunnerChatDraft] = useState("");
const [runnerChatSending, setRunnerChatSending] = useState(false);
const pendingRunnerQuickMessageRef = useRef<{ message: string; id: string } | null>(null);
const [runnerChatUnreadCount, setRunnerChatUnreadCount] = useState(0);
const [runnerContactActionsVisible, setRunnerContactActionsVisible] =
  useState(false);
const [runnerNavigationProgress, setRunnerNavigationProgress] =
  useState<RunnerNavigationProgress | null>(null);
const [runnerRouteStopIndex, setRunnerRouteStopIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [locationLoading, setLocationLoading] = useState(false);
  const [retrying, setRetrying] = useState(false);
const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");
const [viewportHeight, setViewportHeight] = useState(0);
const [mapReady, setMapReady] = useState(false);

const [sheetLevel, setSheetLevel] = useState<SheetLevel>(0);
const [sheetContentHeight, setSheetContentHeight] = useState(0);
const [sheetHandleHeight, setSheetHandleHeight] = useState(0);

const sheetHeight = useRef(new Animated.Value(0)).current;
const sheetHeightRef = useRef(0);
const sheetLevelRef = useRef<SheetLevel>(0);

const sheetExpanded = sheetLevel > 0;
const activeCallPlayer = useCustomerCallMiniPlayer();
const canMessageRunner =
  Boolean(
    id &&
    lifecycle.canMessage &&
    runnerForDisplay &&
    !isRunnerUiPreview
  );

useEffect(() => {
  let active = true;
  let requestInFlight = false;

  if (!canMessageRunner) {
    setRunnerChatUnreadCount(0);

    return () => {
      active = false;
    };
  }

  const refreshUnreadCount = async () => {
    if (!active || requestInFlight) return;

    requestInFlight = true;

    try {
      const count =
        await getCustomerRunnerUnreadCount(id);

      if (active) {
        setRunnerChatUnreadCount(count);
      }
    } catch {
      // Preserve the last confirmed unread count.
    } finally {
      requestInFlight = false;
    }
  };

  void refreshUnreadCount();

  const timer = setInterval(() => {
    void refreshUnreadCount();
  }, 4000);

  return () => {
    active = false;
    clearInterval(timer);
  };
}, [id, canMessageRunner]);
const sendRunnerQuickMessage = useCallback(async () => {
  const message = runnerChatDraft.trim();

  if (
    !message ||
    runnerChatSending ||
    !canMessageRunner
  ) {
    return;
  }

  let submission = pendingRunnerQuickMessageRef.current;
  if (!submission || submission.message !== message) {
    submission = {
      message,
      id: `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`,
    };
    pendingRunnerQuickMessageRef.current = submission;
  }

  setRunnerChatSending(true);

  try {
    await sendCustomerRunnerMessage(id, message, submission.id);
    pendingRunnerQuickMessageRef.current = null;

    // Clear the input only after successful server confirmation.
    setRunnerChatDraft("");
  } catch (cause) {
    showOverlay({
      type: "error",
      title: "Message not sent",
      message:
        cause instanceof Error
          ? cause.message
          : "Your message could not be sent. Please try again.",
      showState: false,
    });
  } finally {
    setRunnerChatSending(false);
  }
}, [
  id,
  runnerChatDraft,
  runnerChatSending,
  canMessageRunner,
  showOverlay,
]);
const openRunnerContactActions = useCallback(() => {
  if (!id || !canMessageRunner) {
    showOverlay({
      type: "warning",
      title: "Runner unavailable",
      message:
        "You can contact your Runner once a Runner has been assigned to your delivery.",
      showState: false,
    });
    return;
  }

  setRunnerContactActionsVisible(true);
}, [id, canMessageRunner, showOverlay]);

const openRunnerMessages = useCallback(() => {
  setRunnerContactActionsVisible(false);

  if (!id || !canMessageRunner) {
    showOverlay({
      type: "warning",
      title: "Conversation unavailable",
      message: "Messaging is available while your Runner is assigned to this active errand.",
      showState: false,
    });
    return;
  }

  router.push({
    pathname: "/(app)/errand/[id]/messages",
    params: { id },
  } as never);
}, [id, canMessageRunner, showOverlay]);

const openRunnerDataCall = useCallback(() => {
  setRunnerContactActionsVisible(false);

  if (!id || !canMessageRunner) {
    showOverlay({
      type: "warning",
      title: "Calling unavailable",
      message: "Calling is available while your Runner is assigned to this active errand.",
      showState: false,
    });
    return;
  }

  if (activeCallPlayer?.errandId === id) {
    showOverlay({
      type: "error",
      title: "Call already active",
      message: "Return to your active call or finish it before starting another call.",
      showState: false,
    });
    return;
  }

  router.push({
    pathname: "/(app)/errand/[id]/runner-call",
    params: { id },
  } as never);
}, [id, canMessageRunner, activeCallPlayer, showOverlay]);

const shareDeliveryDetails = useCallback(async () => {
  if (!errand) return;

  const stops = Array.isArray(errand.route_stops)
    ? errand.route_stops
        .map((stop, index) => {
          const label = stop.label?.trim();
          return label ? `Stop ${index + 1}: ${label}` : null;
        })
        .filter((value): value is string => Boolean(value))
    : [];

  const message = [
    "SaMi delivery details",
    `Reference: ${errand.public_code}`,
    `Task: ${errand.title}`,
    `Status: ${errand.status.replaceAll("_", " ")}`,
    errand.pickup_location ? `Pickup: ${errand.pickup_location}` : null,
    ...stops,
    errand.destination_location
      ? `Destination: ${errand.destination_location}`
      : null,
    "",
    "Shared from SaMi.",
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n");

  try {
    await Share.share(
      {
        title: "SaMi delivery details",
        message,
      },
      {
        dialogTitle: "Share delivery details",
      },
    );
  } catch (cause) {
    showOverlay({
      type: "error",
      title: "Could not share delivery details",
      message:
        cause instanceof Error
          ? cause.message
          : "SaMi could not open the sharing menu. Please try again.",
      showState: false,
    });
  }
}, [errand, showOverlay]);

const callRunnerCellular = useCallback(async () => {
  setRunnerContactActionsVisible(false);

  if (!id || !canMessageRunner) return;

  try {
    const response = await getCustomerRunnerConversation(id);
    const phone = response.conversation.runner.phone?.trim() ?? "";
    const dialNumber = phone.replace(/[^\d+]/g, "");

    if (!dialNumber || dialNumber === "+") {
      showOverlay({
        type: "warning",
        title: "Phone number unavailable",
        message:
          "SaMi could not retrieve your Runner's phone number. Please use the messaging option.",
        showState: false,
      });
      return;
    }

    await Linking.openURL(`tel:${dialNumber}`);
  } catch (cause) {
    showOverlay({
      type: "error",
      title: "Could not start call",
      message:
        cause instanceof Error
          ? cause.message
          : "SaMi could not open your phone dialler. Please try again.",
      showState: false,
    });
  }
}, [id, canMessageRunner, showOverlay]);
useFocusEffect(
  useCallback(() => {
    let active = true;
    let requestInFlight = false;

    const activeStatuses = [
      "accepted",
      "in_progress",
      "completion_submitted",
    ];

    if (
      !id ||
      !assignedRunnerRef ||
      isRunnerUiPreview ||
      !activeStatuses.includes(lifecycle.status ?? "")
    ) {
      setCustomerVerification(null);

      return () => {
        active = false;
      };
    }

    async function loadCustomerVerification() {
      if (!active || requestInFlight) return;

      requestInFlight = true;

      try {
        const response =
          await apiRequest<CustomerErrandVerificationResponse>(
            `/api/customer/errands/${encodeURIComponent(id)}/verification-code`,
          );

        if (!active) return;

        const next = response.verification;

        if (!next) {
          setCustomerVerification(null);
          return;
        }

        if (
          next.phase === "pickup" ||
          next.phase === "dropoff"
        ) {
          if (
            typeof next.code === "string" &&
            /^\d{4}$/.test(next.code)
          ) {
            setCustomerVerification((current) =>
  current?.phase === next.phase &&
  current.code === next.code
    ? current
    : next
);
          } else {
            setCustomerVerification(null);
          }

          return;
        }

        // Both verification stages are complete,
        // or verification codes are unavailable.
        setCustomerVerification({
          phase: next.phase,
          code: null,
        });
} catch {
  // Keep the last confirmed code during temporary
  // network failures. Only a successful server response
  // can change or remove the displayed code.
}
 finally {
        requestInFlight = false;
      }
    }

    void loadCustomerVerification();

    const timer = setInterval(() => {
      void loadCustomerVerification();
    }, 5000);

    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [
    id,
    assignedRunnerRef,
    isRunnerUiPreview,
    lifecycle.status,
  ]),
);

const snapSheet = useCallback((nextLevel: SheetLevel) => {
  sheetLevelRef.current = nextLevel;
  setSheetLevel(nextLevel);
}, []);

useEffect(() => {
  if (viewportHeight <= 0) return;

  const hasMeasuredContent =
    sheetContentHeight > 0 &&
    sheetHandleHeight > 0;

  // Start visibly, then resize to the measured content.
  const requiredHeight = hasMeasuredContent
    ? sheetContentHeight + sheetHandleHeight + spacing.md
    : viewportHeight * 0.4;

  const targetHeight = Math.min(
    requiredHeight,
    viewportHeight,
  );

  if (Math.abs(sheetHeightRef.current - targetHeight) < 1) {
    return;
  }

  sheetHeightRef.current = targetHeight;

  Animated.spring(sheetHeight, {
    toValue: targetHeight,
    useNativeDriver: false,
    damping: 30,
    stiffness: 240,
    mass: 0.8,
  }).start(({ finished }) => {
    if (finished) {
      frameRouteRef.current();
    }
  });
}, [
  viewportHeight,
  sheetContentHeight,
  sheetHandleHeight,
  spacing.md,
  sheetHeight,
]);

useFocusEffect(
  useCallback(() => {
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
if (sheetLevelRef.current > 0) {
  snapSheet(
    (sheetLevelRef.current - 1) as SheetLevel,
  );
}

        // Never navigate away from Live Tracking using Back.
        return true;
      },
    );

    return () => subscription.remove();
  }, [snapSheet]),
);

const sheetPanResponder = useMemo(
  () =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,

      onMoveShouldSetPanResponder: (_, gesture) =>
        Math.abs(gesture.dy) > 6 &&
        Math.abs(gesture.dy) > Math.abs(gesture.dx),

      onMoveShouldSetPanResponderCapture: (_, gesture) =>
        Math.abs(gesture.dy) > 6 &&
        Math.abs(gesture.dy) > Math.abs(gesture.dx),

      onPanResponderRelease: (_, gesture) => {
        const currentLevel = sheetLevelRef.current;

        const movingUp =
          gesture.dy < -24 || gesture.vy < -0.45;

        const movingDown =
          gesture.dy > 24 || gesture.vy > 0.45;

        if (movingUp && currentLevel < 2) {
          snapSheet((currentLevel + 1) as SheetLevel);
          return;
        }

        if (movingDown && currentLevel > 0) {
          snapSheet((currentLevel - 1) as SheetLevel);
        }
      },
    }),
  [snapSheet],
);

  const pickup = useMemo<Point | null>(() => {
    const latitude = asNumber(errand?.pickup_latitude); const longitude = asNumber(errand?.pickup_longitude);
    return latitude === null || longitude === null ? null : { latitude, longitude };
  }, [errand?.pickup_latitude, errand?.pickup_longitude]);
  const destination = useMemo<Point | null>(() => {
    const latitude = asNumber(errand?.destination_latitude); const longitude = asNumber(errand?.destination_longitude);
    return latitude === null || longitude === null ? null : { latitude, longitude };
  }, [errand?.destination_latitude, errand?.destination_longitude]);

  const routeStops = useMemo<Point[]>(() => {
    if (!Array.isArray(errand?.route_stops)) return [];
    return errand.route_stops.flatMap((stop) => {
      const latitude = asNumber(stop.latitude);
      const longitude = asNumber(stop.longitude);
      return latitude === null || longitude === null
        ? []
        : [{ latitude, longitude }];
    });
  }, [errand?.route_stops]);

  const trackingRouteFrameKey = useMemo(
    () =>
      JSON.stringify({
        errandId: id,
        route: route.map((point) => [point.latitude, point.longitude]),
        pickup: pickup ? [pickup.latitude, pickup.longitude] : null,
        stops: routeStops.map((point) => [point.latitude, point.longitude]),
        destination: destination
          ? [destination.latitude, destination.longitude]
          : null,
      }),
    [id, route, pickup, routeStops, destination],
  );

  const loadErrand = useCallback(async () => {
    if (!id) return;
    try {
      const response = await dispatchGet<DetailResponse>("errandDetail", { id });
      setErrand(response.errand);
      setError("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load the delivery route."); }
    finally { setLoading(false); }
  }, [id]);

  const refreshCustomerPaymentStatus = useCallback(async () => {
    if (!id) return;
    const response = await apiRequest<CustomerPaymentStatusResponse>(
      `/api/customer/errands/${encodeURIComponent(id)}/payment-status`,
    );
    setErrand((current) =>
  current
    ? {
        ...current,
        payment_status: response.paymentStatus,
        app_payment_checkout_status: response.checkoutStatus,
      }
    : current,
);
    setManualPaymentReviewRequired(
      Boolean(response.latestAttempt?.manualReviewRequired) &&
      response.paymentStatus !== "paid",
    );
    if (response.paymentStatus === "paid" || response.confirmed) {
      setPaymentReconciliationError("");
    }
    return response;
  }, [id]);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      let inFlight = false;

      const refresh = async () => {
        if (
          !active ||
          inFlight ||
          !id ||
          errand?.service_payment_method !== "in_app" ||
          errand.payment_status === "paid"
        ) {
          if (active && errand?.payment_status === "paid") {
            setManualPaymentReviewRequired(false);
          }
          return;
        }

        inFlight = true;
        try {
          const response = await apiRequest<CustomerPaymentStatusResponse>(
            `/api/customer/errands/${encodeURIComponent(id)}/payment-status`,
          );
          setErrand((current) =>
  current
    ? {
        ...current,
        payment_status: response.paymentStatus,
        app_payment_checkout_status: response.checkoutStatus,
      }
    : current,
);
          if (!active) return;
          setManualPaymentReviewRequired(
            Boolean(response.latestAttempt?.manualReviewRequired) &&
            response.paymentStatus !== "paid",
          );
        } catch {
          // Keep the last server-confirmed review state during a temporary network failure.
        } finally {
          inFlight = false;
        }
      };

      void refresh();
      const timer = setInterval(() => void refresh(), 15000);
      return () => {
        active = false;
        clearInterval(timer);
      };
    }, [id, errand?.service_payment_method, errand?.payment_status]),
  );

  const reconcileCustomerPayment = useCallback(async () => {
    if (!id || paymentReconciliationBusy) return;
    setPaymentReconciliationBusy(true);
    setPaymentReconciliationError("");
    try {
      await apiRequest(
        `/api/customer/errands/${encodeURIComponent(id)}/payment-status`,
        { method: "POST" },
      );
      await Promise.all([
        refreshCustomerPaymentStatus(),
        loadErrand(),
        lifecycle.refresh(),
      ]);
    } catch (cause) {
      const message = cause instanceof Error
        ? cause.message
        : "Safaricom could not be reached. Your payment remains protected from a duplicate charge.";
      setPaymentReconciliationError(message);
    } finally {
      setPaymentReconciliationBusy(false);
    }
  }, [id, paymentReconciliationBusy, refreshCustomerPaymentStatus, loadErrand, lifecycle.refresh]);
  useFocusEffect(
  useCallback(() => {
    // Refresh the canonical Customer route when returning from editing,
    // including proposals still awaiting approval or payment.
    void loadErrand();

    const update = takeLiveTrackingRouteUpdate(id);
    if (!update) return;

    framed.current = false;

    setErrand((current) => {
      if (!current) return current;

      return {
        ...current,
        pickup_location: update.pickupLabel,
        pickup_latitude: update.pickupLat,
        pickup_longitude: update.pickupLng,
        destination_location: update.deliveryLabel,
        destination_latitude: update.deliveryLat,
        destination_longitude: update.deliveryLng,
        route_stops: update.routeStops,
        transport_type: update.transportType,
        transport_fare_amount: update.transportFareAmount,
        service_fee_amount: update.serviceFeeAmount ?? current.service_fee_amount,
      };
    });
  }, [id, loadErrand]),
);

  useEffect(() => { void loadErrand(); }, [loadErrand]);

  useEffect(() => {
    const pendingStatus = errand?.pending_route_change?.status;
    if (!["awaiting_runner", "awaiting_payment"].includes(String(pendingStatus || ""))) {
      return;
    }
    const timer = setInterval(() => {
      void loadErrand();
    }, 5000);
    return () => clearInterval(timer);
  }, [errand?.pending_route_change?.status, loadErrand]);

  useEffect(() => {
    if (!pickup || !destination) {
      setRoute([]);
      setRouteMetrics({ distanceKm: null, durationSeconds: null });
      return;
    }

    let active = true;
    const routePoints = [pickup, ...routeStops, destination];
    setRoute([]);
    setRouteMetrics({ distanceKm: null, durationSeconds: null });

    const legs = routePoints.slice(1).map((to, index) => {
      const from = routePoints[index]!;
      return locationGet<RouteResponse>({
        action: "route",
        fromLat: String(from.latitude),
        fromLng: String(from.longitude),
        toLat: String(to.latitude),
        toLng: String(to.longitude),
      });
    });

    Promise.all(legs)
      .then((responses) => {
        if (!active) return;
        const combined: Point[] = [];
        let distanceKm = 0;
        let durationSeconds = 0;
        responses.forEach((response, index) => {
          const legCoordinates = (response.route.coordinates || []).map(
            ([latitude, longitude]) => ({ latitude, longitude }),
          );
          combined.push(...(index === 0 ? legCoordinates : legCoordinates.slice(1)));
          distanceKm += Number(response.route.distanceKm ?? 0);
          durationSeconds += Number(response.route.durationSeconds ?? 0);
        });
        setRoute(combined);
        setRouteMetrics({
          distanceKm: distanceKm || null,
          durationSeconds: durationSeconds || null,
        });
      })
      .catch(() => {
        if (active) {
          setRoute([]);
          setRouteMetrics({ distanceKm: null, durationSeconds: null });
        }
      });

    return () => { active = false; };
  }, [
    pickup?.latitude,
    pickup?.longitude,
    destination?.latitude,
    destination?.longitude,
    JSON.stringify(routeStops),
  ]);


  // A different errand must never inherit the previous Runner's marker,
  // animation, freshness state or an in-flight location response.
  useEffect(() => {
    runnerLocationEpochRef.current += 1;
    runnerLocationRequestInFlightRef.current = false;
    runnerAnimatedCoordinateRef.current?.stopAnimation(() => {});
    runnerAnimatedCoordinateRef.current = null;
    lastRunnerMapLocationRef.current = null;
    runnerMarkerHasBeenFramedRef.current = false;
    framed.current = false;
    lastFramedRouteKeyRef.current = "";
    setRunner(null);
    setRunnerCapturedAt(null);
    setRunnerLocationIsFresh(false);
    setRunnerMarkerRotation(null);
    setLiveRunnerStage(null);
    setRunnerNavigationProgress(null);
    setLocationLoading(false);
  }, [id]);

  const refreshRunnerLocation = useCallback(async () => {
    if (
      !id ||
      !runnerTrackingActive ||
      runnerLocationRequestInFlightRef.current
    ) {
      return;
    }

    const requestEpoch = runnerLocationEpochRef.current;
    runnerLocationRequestInFlightRef.current = true;
    setLocationLoading(true);

    try {
      const response = await apiRequest<LiveLocationResponse>(
        `/api/customer/errands/${encodeURIComponent(id)}/runner-location`,
      );

      // Ignore a late response after this screen has switched errands.
      if (!isCurrentRunnerLocationRequest(requestEpoch, runnerLocationEpochRef.current)) return;

      setLiveRunnerStage(response.errandStage ?? null);
      setRunnerRouteStopIndex(
        Number.isFinite(Number(response.routeStopIndex))
          ? Math.max(0, Math.floor(Number(response.routeStopIndex)))
          : 0,
      );

      if (response.location) {
        const latitude = Number(response.location.latitude);
        const longitude = Number(response.location.longitude);
        const capturedAtMs = Date.parse(response.location.capturedAt);

        if (
          Number.isFinite(latitude) &&
          latitude >= -90 &&
          latitude <= 90 &&
          Number.isFinite(longitude) &&
          longitude >= -180 &&
          longitude <= 180 &&
          Number.isFinite(capturedAtMs)
        ) {
          const previous = lastRunnerMapLocationRef.current;

          // Never let an out-of-order response move the live marker backwards.
          if (isRunnerFixTimestampOrdered(previous?.capturedAtMs ?? null, capturedAtMs)) {
            const nextPoint = { latitude, longitude };
            const nextRegion = { ...nextPoint, latitudeDelta: 0.001, longitudeDelta: 0.001 };
            const isNewFix = !previous || capturedAtMs > previous.capturedAtMs;
            let animatedCoordinate = runnerAnimatedCoordinateRef.current;

            if (!animatedCoordinate) {
              animatedCoordinate = new AnimatedRegion(nextRegion);
              runnerAnimatedCoordinateRef.current = animatedCoordinate;
            } else if (isNewFix) {
              animatedCoordinate.stopAnimation(() => {});

              const captureGapMs = previous
                ? capturedAtMs - previous.capturedAtMs
                : 0;
              const shouldAnimate = shouldAnimateRunnerFix(
                previous?.capturedAtMs ?? null,
                previous?.isFresh === true,
                capturedAtMs,
                response.location.isFresh,
              );

              if (shouldAnimate) {
                const animationDuration = Math.min(
                  3_800,
                  Math.max(900, captureGapMs),
                );
                Animated.parallel([
                  Animated.timing(animatedCoordinate.latitude, {
                    toValue: nextPoint.latitude,
                    duration: animationDuration,
                    useNativeDriver: false,
                  }),
                  Animated.timing(animatedCoordinate.longitude, {
                    toValue: nextPoint.longitude,
                    duration: animationDuration,
                    useNativeDriver: false,
                  }),
                ]).start();
              } else {
                animatedCoordinate.setValue(nextRegion);
              }
            }

            lastRunnerMapLocationRef.current = {
              ...nextPoint,
              capturedAtMs,
              isFresh: response.location.isFresh,
            };
            setRunner(nextPoint);
            setRunnerCapturedAt(response.location.capturedAt);
            setRunnerLocationIsFresh(response.location.isFresh);

            setRunnerMarkerRotation(
              getRunnerMarkerRotation(
                response.location.headingDegrees,
                response.location.speedMetersPerSecond,
                response.location.isFresh,
                runnerMarkerTransportType,
              ),
            );
          } else {
            // Keep the newer point; the older payload must not change its freshness.
          }
        } else {
          setRunnerLocationIsFresh(false);
          setRunnerMarkerRotation(null);
        }
      } else {
        runnerAnimatedCoordinateRef.current?.stopAnimation(() => {});
        runnerAnimatedCoordinateRef.current = null;
        lastRunnerMapLocationRef.current = null;
        setRunner(null);
        setRunnerCapturedAt(null);
        setRunnerLocationIsFresh(false);
        setRunnerMarkerRotation(null);
      }

      // Keep the Runner's saved Mapbox ETA even when GPS is unavailable.
      // The API returns the last persisted navigation snapshot.
      setRunnerNavigationProgress(response.navigationProgress ?? null);
    } catch {
      // Keep the last location visible, but never present it as freshly updated.
      if (isCurrentRunnerLocationRequest(requestEpoch, runnerLocationEpochRef.current)) {
        setRunnerLocationIsFresh(false);
        setRunnerMarkerRotation(null);
      }
    } finally {
      if (isCurrentRunnerLocationRequest(requestEpoch, runnerLocationEpochRef.current)) {
        runnerLocationRequestInFlightRef.current = false;
        setLocationLoading(false);
      }
    }
  }, [id, runnerTrackingActive, runnerMarkerTransportType]);

  useEffect(() => {
    if (!runnerTrackingActive) return;
    void refreshRunnerLocation();
    const timer = setInterval(() => { void refreshRunnerLocation(); }, 4000);
    return () => clearInterval(timer);
  }, [refreshRunnerLocation, runnerTrackingActive]);

  useEffect(() => {
    if (!lifecycle.lifecycle || !lifecycle.status || !id || isRunnerUiPreview) return;

    const runnerAtDestination =
      lifecycle.status === "in_progress" &&
      lifecycle.runner?.errandStage === "delivery_arrived";
    const runnerSubmittedCompletion = lifecycle.status === "completion_submitted";

    if (runnerAtDestination || runnerSubmittedCompletion) {
      if (!completionNavigationRef.current) {
        completionNavigationRef.current = true;
        router.replace({
          pathname: "/(app)/errand/[id]/completion-payment",
          params: { id },
        } as never);
      }
      return;
    }

    if (["cancelled", "disputed", "completed"].includes(lifecycle.status)) {
      router.replace({ pathname: "/(app)/errand/[id]", params: { id, details: "1" } } as never);
    }
  }, [id, isRunnerUiPreview, lifecycle.lifecycle, lifecycle.status, lifecycle.runner?.errandStage]);
function frameRoute() {
  const points = [
    ...(route.length ? route : []),
    ...(pickup ? [pickup] : []),
    ...routeStops,
    ...(destination ? [destination] : []),
    ...(runner ? [runner] : []),
  ];

  if (!points.length || !mapRef.current) return;

  if (points.length === 1) {
    mapRef.current.animateToRegion(
      {
        ...points[0],
        latitudeDelta: 0.02,
        longitudeDelta: 0.02,
      },
      350,
    );

    return;
  }

  const sheetObstruction = Math.max(
    0,
    sheetHeightRef.current,
  );

  const edgePadding = {
    top: spacing.xxxl * 2 + spacing.sm,
    right: spacing.lg,
    bottom: sheetObstruction + spacing.lg,
    left: spacing.lg,
  };

  mapRef.current.fitToCoordinates(points, {
    edgePadding,
    animated: true,
  });
}
useEffect(() => {
  frameRouteRef.current = frameRoute;
}, [route, pickup, destination, runner, spacing]);

useEffect(() => {
  const routeGeometryChanged =
    lastFramedRouteKeyRef.current !== trackingRouteFrameKey;

  if (
    !shouldFrameCustomerTrackingRoute(
      mapReady,
      viewportHeight,
      route.length,
      routeGeometryChanged || !framed.current,
    )
  ) {
    return;
  }

  lastFramedRouteKeyRef.current = trackingRouteFrameKey;
  framed.current = true;
  frameRouteRef.current();
}, [mapReady, viewportHeight, route.length, trackingRouteFrameKey]);

// The first Runner fix may arrive after the route has already been framed.
// Fit once more so the Customer can see the Runner and the destination together.
useEffect(() => {
  if (!mapReady || !runner || runnerMarkerHasBeenFramedRef.current) return;
  runnerMarkerHasBeenFramedRef.current = true;
  frameRouteRef.current();
}, [mapReady, runner?.latitude, runner?.longitude]);

const dispatchStatus = isRunnerUiPreview
  ? "accepted"
  : lifecycle.dispatch?.status ?? "searching";

const runnerStage =
  runnerForDisplay?.errandStage ?? null;

const effectiveRunnerStage = liveRunnerStage ?? runnerStage;

const activeTripStopAdditionOnly =
  ["pickup_en_route", "pickup_arrived", "delivery_in_progress"].includes(
    effectiveRunnerStage ?? "",
  );

const canEditTrackedRoute =
  errand?.category === "pickup_delivery" &&
  !["delivery_arrived", "completed"].includes(effectiveRunnerStage ?? "") &&
  !["completion_submitted", "completed", "cancelled", "disputed"].includes(lifecycle.status ?? "") &&
  !["awaiting_runner", "awaiting_payment"].includes(
    errand.pending_route_change?.status ?? "",
  );

const canEditPickupLocation =
  canEditTrackedRoute &&
  !["pickup_arrived", "delivery_in_progress", "delivery_arrived", "completed"].includes(
    effectiveRunnerStage ?? "",
  );

const canEditDropoffLocation =
  canEditTrackedRoute &&
  !["delivery_arrived", "completed"].includes(effectiveRunnerStage ?? "");

  const runnerNavigationEtaSeconds =
  runnerNavigationProgress &&
  (
    (
      runnerStage === "accepted" ||
      runnerStage === "pickup_en_route"
    ) &&
    runnerNavigationProgress.stage === "pickup"
    ||
    runnerStage === "delivery_in_progress" &&
    runnerNavigationProgress.stage === "delivery"
  )
    ? runnerNavigationProgress.etaSeconds
    : null;

  const verificationForDisplay =
  isRunnerUiPreview
    ? {
        phase: "pickup" as const,
        code: RUNNER_UI_PREVIEW_DETAILS.pickupCode,
      }
    : customerVerification;

    const currentDropoffCopyKey =
  verificationForDisplay?.phase === "dropoff" &&
  typeof verificationForDisplay.code === "string"
    ? `${id}:dropoff:${verificationForDisplay.code}`
    : null;

const copyDropoffCode = async () => {
  if (
    verificationForDisplay?.phase !== "dropoff" ||
    typeof verificationForDisplay.code !== "string" ||
    !/^\d{4}$/.test(verificationForDisplay.code)
  ) {
    return;
  }

  try {
    await Clipboard.setStringAsync(verificationForDisplay.code);

    setCopiedVerificationKey(
      `${id}:dropoff:${verificationForDisplay.code}`,
    );
  } catch {
    showOverlay({
      type: "error",
      title: "Could not copy code",
      message: "SaMi could not copy the verification code. Please try again.",
      showState: false,
    });
  }
};

const stageTitle = runnerStage
  ? RUNNER_STAGE_LABELS[runnerStage]
  : null;

const panelTitle =
  dispatchStatus === "searching"
    ? "Finding your Runner"
    : dispatchStatus === "offering"
      ? "Runner contacted"
      : dispatchStatus === "accepted" && !lifecycle.runner
        ? "Connecting your Runner"
        : dispatchStatus === "accepted"
          ? stageTitle || "Runner accepted"
          : dispatchStatus === "exhausted"
            ? "No Runner available"
            : "Delivery update";

const panelDescription =
  dispatchStatus === "searching"
    ? "SaMi is matching your delivery with an eligible nearby Runner."
    : dispatchStatus === "offering"
      ? "SaMi has contacted a Runner and is waiting for their response."
      : dispatchStatus === "accepted" && !lifecycle.runner
        ? "A Runner has accepted. SaMi is confirming the Runner's details."
        : dispatchStatus === "accepted" && runnerStage
          ? RUNNER_STAGE_DESCRIPTIONS[runnerStage]
          : dispatchStatus === "exhausted"
            ? "SaMi could not find an available eligible Runner within the search window."
            : "Your delivery status is being updated.";

const statusLabel =
  dispatchStatus === "searching"
    ? "SEARCHING"
    : dispatchStatus === "offering"
      ? "CONTACTING"
      : dispatchStatus === "accepted"
        ? "RUNNER FOUND"
        : dispatchStatus === "exhausted"
          ? "SEARCH ENDED"
          : "UPDATING";

const statusBackground =
  dispatchStatus === "accepted"
    ? colors.successSoft
    : dispatchStatus === "exhausted"
      ? colors.warningSoft
      : colors.blueSoft;

const statusForeground =
  dispatchStatus === "accepted"
    ? colors.success
    : dispatchStatus === "exhausted"
      ? colors.warning
      : colors.blue;

const remainingSeconds =
  lifecycle.dispatch?.remainingSeconds ?? null;

const showSearchCountdown =
  dispatchStatus === "searching" ||
  dispatchStatus === "offering";


const savedPaymentMethod =
  errand?.service_payment_method ?? "cash";

const paymentMethodLabel =
  savedPaymentMethod === "in_app"
    ? "M-PESA"
    : "Cash";

const paymentIcon =
  savedPaymentMethod === "in_app"
    ? "phone-portrait-outline"
    : "cash-outline";

const rawServiceFeeAmount = errand?.service_fee_amount;

const serviceFeeAmount =
  rawServiceFeeAmount === null ||
  rawServiceFeeAmount === undefined
    ? null
    : Number(rawServiceFeeAmount);

const paymentAmountText =
  serviceFeeAmount !== null &&
  Number.isFinite(serviceFeeAmount)
    ? `KES ${serviceFeeAmount.toLocaleString("en-KE", {
        maximumFractionDigits: 2,
      })}`
    : "Amount unavailable";

const paymentCategoryLabel =
  errand?.category === "shopping"
    ? "Shop & Deliver"
    : "Pick Up & Deliver";

const pendingRouteChange = errand?.pending_route_change ?? null;
const pendingRouteAmount = Number(pendingRouteChange?.additionalPaymentAmount ?? 0);
const pendingRoutePaymentWaiting =
  pendingRouteChange?.status === "awaiting_payment" &&
  pendingRouteChange.paymentStatus === "pending";

async function payPendingRouteChange() {
  if (
    !id ||
    !pendingRouteChange?.id ||
    pendingRoutePaymentBusy ||
    pendingRouteChange.status !== "awaiting_payment" ||
    !(pendingRouteAmount > 0)
  ) return;

  setPendingRoutePaymentBusy(true);
  try {
    const account = await dispatchGet<{ user?: { phone?: string | null } }>("me");
    const phone = account.user?.phone?.trim() || "";
    if (!phone) {
      throw new Error("Your SaMi account has no registered mobile number. Update your phone number before paying for this route change.");
    }

    const checkout = await apiRequest<{
      ok?: boolean;
      status?: string;
      customerMessage?: string;
      message?: string;
    }>("/api/payments/mpesa/checkout", {
      method: "POST",
      body: {
        errandId: id,
        phone,
        routeChangeId: pendingRouteChange.id,
      },
    });

    showOverlay({
      type: "info",
      title: "Additional M-PESA payment",
      message:
        checkout.customerMessage ||
        checkout.message ||
        "Check your phone and complete the M-PESA prompt. The requested route change will only become active after payment is confirmed.",
      showState: false,
    });
    void loadErrand();
  } catch (cause) {
    showOverlay({
      type: "error",
      title: "Could not start payment",
      message:
        cause instanceof Error
          ? cause.message
          : "The additional route payment could not be started.",
      showState: false,
    });
  } finally {
    setPendingRoutePaymentBusy(false);
  }
}

        function openRouteEditor(
  editTarget: "pickup" | "delivery" | "add_stop" | "stops" | "all" = "all",
  stopOptions?: { removeIndex?: number; focusIndex?: number },
) {
  if (
    !canEditTrackedRoute ||
    (editTarget === "pickup" && !canEditPickupLocation) ||
    (editTarget === "delivery" && !canEditDropoffLocation)
  ) return;
  if (!id || !errand || !pickup || !destination) {
    showOverlay({
      type: "error",
      title: "Route unavailable",
      message:
        "The saved pickup and destination could not be loaded. Please try again.",
      showState: false,
    });
    return;
  }

  router.push({
    pathname: "/(app)/services/route",
    params: {
      mode: "send",
      liveTrackingEdit: "1",
      errandId: id,

      pickupLat: String(pickup.latitude),
      pickupLng: String(pickup.longitude),
      pickupLabel: errand.pickup_location || "Pickup location",

      deliveryLat: String(destination.latitude),
      deliveryLng: String(destination.longitude),
      deliveryLabel:
        errand.destination_location || "Drop-off location",

      transportType: errand.transport_type || "",
      transportFareAmount: String(
        errand.transport_fare_amount ?? "",
      ),
      serviceFeeAmount: String(errand.service_fee_amount ?? ""),
      itemSize: errand.item_size || "none",
      itemBudgetAmount: String(errand.item_budget_amount ?? "0"),
      priority: errand.priority || "standard",

      routeDistanceKm: String(
        routeMetrics.distanceKm ?? "",
      ),
      routeDurationSeconds: String(
        routeMetrics.durationSeconds ?? "",
      ),
      routeStops: JSON.stringify(
        (errand.route_stops ?? []).map((stop) => ({
          label: stop.label,
          latitude: Number(stop.latitude),
          longitude: Number(stop.longitude),
        })),
      ),
      routeEditable: "1",
      routeEditTarget: editTarget,
      activeTripStopAdditionOnly: activeTripStopAdditionOnly ? "1" : "0",
      completedStopsCount: String(runnerRouteStopIndex),
      removeStopIndex:
        stopOptions?.removeIndex !== undefined
          ? String(stopOptions.removeIndex)
          : "",
      focusStopIndex:
        stopOptions?.focusIndex !== undefined
          ? String(stopOptions.focusIndex)
          : "",
      addStopOnOpen: editTarget === "add_stop" ? "1" : "0",

      accountMode: "personal",
      servicePaymentMethod:
        savedPaymentMethod === "in_app" ? "in_app" : "cash",
    },
  } as never);
}

  const mapStyle: any[] = isDark ? [
    { elementType: "geometry", stylers: [{ color: "#18283B" }] },
    { elementType: "labels.text.fill", stylers: [{ color: "#A9B8CC" }] },
    { elementType: "labels.text.stroke", stylers: [{ color: "#18283B" }] },
    { featureType: "road", elementType: "geometry", stylers: [{ color: "#30445D" }] },
    { featureType: "water", elementType: "geometry", stylers: [{ color: "#0B1728" }] },
  ] : [
    { elementType: "geometry", stylers: [{ color: "#F1F5FA" }] },
    { elementType: "labels.text.fill", stylers: [{ color: "#53657B" }] },
    { featureType: "road", elementType: "geometry", stylers: [{ color: "#FFFFFF" }] },
    { featureType: "water", elementType: "geometry", stylers: [{ color: "#DDEAF7" }] },
  ];

  if (loading && !errand) return <SafeAreaView style={common.screen}><ActivityIndicator style={{ flex: 1 }} color={colors.blue} /></SafeAreaView>;
  if (!errand) return <SafeAreaView style={common.screen}><Text style={common.error}>{error || "Delivery details are unavailable."}</Text></SafeAreaView>;

  return (
    <SafeAreaView style={[common.screen, { backgroundColor: colors.paper }]}>
      <StatusBar barStyle={isDark ? "light-content" : "dark-content"} />
<KeyboardAvoidingView
  style={{ flex: 1 }}
  behavior={Platform.OS === "ios" ? "padding" : "height"}
  keyboardVerticalOffset={0}
>
      <View
  style={{ flex: 1 }}
  onLayout={(event) => {
    const measuredHeight = event.nativeEvent.layout.height;

    setViewportHeight((previous) =>
      Math.abs(previous - measuredHeight) < 1
        ? previous
        : measuredHeight,
    );
  }}
>
        <MapView
          ref={mapRef}
          provider={PROVIDER_GOOGLE}
          style={{ flex: 1 }}
          initialRegion={{ latitude: pickup?.latitude ?? -1.286389, longitude: pickup?.longitude ?? 36.817223, latitudeDelta: 0.04, longitudeDelta: 0.04 }}
          customMapStyle={mapStyle}
          mapType="standard"
          rotateEnabled
          pitchEnabled={false}
          zoomEnabled
          scrollEnabled
          loadingEnabled
          showsCompass={false}
          showsMyLocationButton={false}
          toolbarEnabled={false}
          onMapReady={() => {
          setMapReady(true);
        }}
        >
          {pickup ? <Marker coordinate={pickup} title="Pickup" description={errand.pickup_location || "Pickup location"} pinColor={colors.blue} /> : null}
          {Array.isArray(errand.route_stops) ? errand.route_stops.map((stop, index) => {
            const latitude = asNumber(stop.latitude);
            const longitude = asNumber(stop.longitude);
            return latitude === null || longitude === null ? null : (
              <Marker
                key={`tracking-route-stop-${index}`}
                coordinate={{ latitude, longitude }}
                title={`Stop ${index + 1}`}
                description={stop.label}
                pinColor={colors.amber}
              />
            );
          }) : null}
          {destination ? <Marker coordinate={destination} title="Drop-off" description={errand.destination_location || "Drop-off location"} pinColor={colors.amber} /> : null}
{runner &&
  runnerAnimatedCoordinateRef.current &&
  runnerMarkerTransportType ? (
  <AnimatedRunnerMarker
    coordinate={runnerAnimatedCoordinateRef.current}
    anchor={{ x: 0.5, y: 0.5 }}
    flat
    rotation={runnerMarkerRotation ?? 0}
    zIndex={20}
    accessibilityLabel={
      runnerMarkerTransportType === "bicycle"
        ? "Runner on bicycle"
        : runnerMarkerTransportType === "motorbike"
          ? "Runner on motorbike"
          : "Runner in vehicle"
    }
  >
    <View pointerEvents="none" style={{ alignItems: "center", justifyContent: "center" }}>
      {runnerMarkerTransportType === "motorbike" ? (
        <MaterialCommunityIcons
          name="motorbike"
          size={32}
          color={runnerLocationIsFresh ? colors.blue : colors.textMuted}
        />
      ) : (
        <Ionicons
          name={runnerMarkerTransportType === "bicycle" ? "bicycle" : "car"}
          size={32}
          color={runnerLocationIsFresh ? colors.blue : colors.textMuted}
        />
      )}
    </View>
  </AnimatedRunnerMarker>
) : null}
          {route.length > 1 ? <Polyline coordinates={route} strokeColor={colors.blue} strokeWidth={5} lineCap="round" lineJoin="round" /> : null}
        </MapView>

<Pressable
  accessibilityRole="button"
  accessibilityLabel={
    sheetExpanded
      ? "Collapse tracking panel"
      : "Tracking is locked"
  }
  accessibilityState={{ disabled: !sheetExpanded }}
  disabled={!sheetExpanded}
 onPress={() => snapSheet(0)}
  style={{
    position: "absolute",
    top: spacing.md,
    left: spacing.md,
    width: 46,
    height: 46,
    borderRadius: 23,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    opacity: sheetExpanded ? 1 : 0.65,
  }}
>
  <Ionicons
    name={sheetExpanded ? "chevron-down" : "lock-closed"}
    size={21}
    color={colors.text}
  />
</Pressable>
<Animated.View
  style={{
    position: "absolute",
    right: spacing.md,
    bottom: Animated.add(sheetHeight, spacing.md),
  }}
>
  <Pressable
    accessibilityRole="button"
    accessibilityLabel="Recenter tracking map"
    onPress={frameRoute}
    style={{
      width: spacing.xxl * 2,
      height: spacing.xxl * 2,
      borderRadius: spacing.xxl,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.surfaceElevated,
      borderWidth: 1,
      borderColor: colors.border,
    }}
  >
    <Ionicons
      name="locate-outline"
      size={21}
      color={colors.blue}
    />
  </Pressable>
</Animated.View>

     <Animated.View
  style={{
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: sheetHeight,
    backgroundColor: colors.surfaceElevated,
    borderTopLeftRadius: spacing.xxl,
    borderTopRightRadius: spacing.xxl,
    borderTopWidth: 1,
    borderColor: colors.border,
    paddingBottom: spacing.md,
    shadowColor: "#000000",
    shadowOpacity: 0.12,
    shadowRadius: spacing.md,
    elevation: 8,
    overflow: "hidden",
  }}
  {...sheetPanResponder.panHandlers}
>
{/* FULL-WIDTH SHEET DRAG AREA */}
<View
  onLayout={(event) => {
    setSheetHandleHeight(event.nativeEvent.layout.height);
  }}
  style={{
    width: "100%",
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  }}
>
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        sheetExpanded
          ? "Collapse tracking details"
          : "Expand tracking details"
      }
      accessibilityState={{ expanded: sheetExpanded }}
     onPress={() => {
  const nextLevel =
    sheetLevel === 0
      ? 1
      : sheetLevel === 1
        ? 2
        : 0;

  snapSheet(nextLevel);
}}
      hitSlop={spacing.md}
      style={{
        width: "100%",
        height: "100%",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <View
        style={{
          width: spacing.xxl * 2,
          height: spacing.xs,
          borderRadius: spacing.xs,
          backgroundColor: colors.border,
        }}
      />
    </Pressable>
  </View>

{/* CONTENT-SIZED TRACKING PANEL */}
<View
  onLayout={(event) => {
    const measuredHeight = Math.ceil(
      event.nativeEvent.layout.height,
    );

    setSheetContentHeight((previous) =>
      Math.abs(previous - measuredHeight) < 1
        ? previous
        : measuredHeight,
    );
  }}
  style={{
    paddingHorizontal: spacing.lg,
    gap: spacing.md,
  }}
>
{/* COLLAPSED RUNNER CONTACT SECTION */}
<View style={{ gap: spacing.md }}>
  {!runnerForDisplay ? (
    <View
      style={[
        common.card,
        {
          gap: spacing.md,
        },
      ]}
    >
      <View style={{ gap: spacing.xs }}>
        <Text
          style={[
            common.title,
            { fontSize: 23 },
          ]}
        >
          {dispatchStatus === "offering"
            ? "Runner contacted"
            : dispatchStatus === "searching"
              ? "Finding your Runner"
              : panelTitle}
        </Text>

        <Text style={common.subtitle}>
          {dispatchStatus === "offering"
            ? "Waiting for runner to confirm"
            : panelDescription}
        </Text>
      </View>

      {showSearchCountdown && lifecycle.canCancel ? (
        <Pressable
          accessibilityRole="button"
          disabled={cancelling}
          onPress={cancelSearch}
          style={{
            alignSelf: "center",
            paddingVertical: spacing.sm,
            paddingHorizontal: spacing.xl,
          }}
        >
          <Text
            style={{
              color: colors.red,
              fontSize: 14,
              fontWeight: "800",
              textAlign: "center",
            }}
          >
            {cancelling
              ? "Cancelling delivery…"
              : "Cancel delivery"}
          </Text>
        </Pressable>
      ) : null}
    </View>
  ) : null}

  {/* CONNECTING RUNNER */}
  {dispatchStatus === "accepted" && !runnerForDisplay ? (
    <View
      style={[
        common.card,
        {
          alignItems: "center",
          paddingVertical: spacing.xl,
        },
      ]}
    >
      <ActivityIndicator
        size="large"
        color={colors.blue}
      />

      <Text style={common.label}>
        Connecting your Runner
      </Text>

      <Text
        style={[
          common.subtitle,
          { textAlign: "center" },
        ]}
      >
        Your Runner has accepted. Their profile is being prepared.
      </Text>
    </View>
  ) : null}

 {/* ACCEPTED RUNNER — PICKUP SUMMARY */}
{runnerForDisplay ? (
  <View
    style={[
      common.card,
      {
        gap: spacing.md,
      },
    ]}
  >
    {/* PICKUP ETA AND RUNNER PHOTO */}
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
      }}
    >
      <View style={{ gap: spacing.xs }}>
<Text style={common.subtitle}>
  {runnerStage === "delivery_in_progress"
    ? "Delivery ETA"
    : runnerStage === "delivery_arrived"
      ? "Delivery status"
      : runnerStage === "pickup_arrived"
        ? "Pickup status"
        : "Pickup ETA"}
</Text>

{runnerStage === "pickup_arrived" ||
runnerStage === "delivery_arrived" ? (
  <Text
    style={{
      color: colors.text,
      fontSize: 29,
      fontWeight: "900",
      fontVariant: ["tabular-nums"],
    }}
  >
    Arrived
  </Text>
) : runnerNavigationEtaSeconds !== null ? (
  <Text
    style={{
      color: colors.text,
      fontSize: 29,
      fontWeight: "900",
      fontVariant: ["tabular-nums"],
    }}
  >
    {`${Math.max(1, Math.round(runnerNavigationEtaSeconds / 60))} mins`}
  </Text>
) : null}
      </View>

<View
  style={{
    position: "relative",
  }}
>
  {(
    isRunnerUiPreview
      ? runnerForDisplay.photoUrl
      : customerRunnerPhotoUrl
  ) ? (
    <Image
      source={{
        uri: isRunnerUiPreview
          ? runnerForDisplay.photoUrl!
          : customerRunnerPhotoUrl!,
      }}
      style={{
        width: spacing.xxxl * 2,
        height: spacing.xxxl * 2,
        borderRadius: spacing.xxxl,
        backgroundColor: colors.blueSoft,
        borderWidth: lifecycle.runner?.verified ? 2 : 0,
        borderColor: colors.success,
      }}
      resizeMode="cover"
    />
  ) : (
    <View
      style={{
        width: spacing.xxxl * 2,
        height: spacing.xxxl * 2,
        borderRadius: spacing.xxxl,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: colors.blueSoft,
        borderWidth: lifecycle.runner?.verified ? 2 : 0,
        borderColor: colors.success,
      }}
    >
      <Text
        style={{
          color: colors.navy,
          fontSize: 18,
          fontWeight: "900",
        }}
      >
        {runnerForDisplay.fullName
          .trim()
          .split(/\s+/)
          .slice(0, 2)
          .map((part) => part[0] || "")
          .join("")
          .toUpperCase()}
      </Text>
    </View>
  )}

  {lifecycle.runner?.verified ? (
    <View
      style={{
        position: "absolute",
        right: -3,
        bottom: -3,
        width: 25,
        height: 25,
        borderRadius: 13,
        backgroundColor: colors.success,
        borderWidth: 2,
        borderColor: colors.surfaceElevated,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Ionicons
        name="checkmark"
        size={14}
        color={colors.white}
      />
    </View>
  ) : null}
</View>
              
    </View>

          {/* VEHICLE DETAILS */}
    {isRunnerUiPreview ? (
      <View style={{ gap: spacing.xs }}>
        <Text
          style={{
            color: colors.text,
            fontSize: 15,
            fontWeight: "900",
          }}
        >
          {[
            RUNNER_UI_PREVIEW_DETAILS.vehicleRegistration,
            RUNNER_UI_PREVIEW_DETAILS.vehicleColour,
            RUNNER_UI_PREVIEW_DETAILS.vehicleModel,
          ].join(" · ")}
        </Text>

        <Text style={common.subtitle}>
          {runnerForDisplay.fullName}
        </Text>

        <Text
          style={{
            color: colors.textMuted,
            fontSize: 10,
            fontWeight: "800",
            letterSpacing: 0.8,
          }}
        >
          PREVIEW DATA
        </Text>
      </View>
    ) : (
      <View style={{ gap: spacing.xs }}>
        <Text
          style={{
            color: customerRunnerVehicle
              ? colors.text
              : colors.textMuted,
            fontSize: 15,
            fontWeight: "900",
          }}
        >
          {customerRunnerVehicleLoading
            ? "Loading vehicle details…"
            : customerRunnerVehicle
              ? [
                  customerRunnerVehicle.registration,
                  customerRunnerVehicle.model,
                ]
                  .filter(
                    (value): value is string =>
                      typeof value === "string" &&
                      value.trim().length > 0,
                  )
                  .map((value) => value.trim())
                  .join(" · ") ||
                getRunnerVehicleTypeLabel(
                  customerRunnerVehicle.vehicleType,
                )
              : "Vehicle details unavailable"}
        </Text>

        <Text style={common.subtitle}>
          {runnerForDisplay.fullName}
        </Text>
      </View>
    )}

{/* CUSTOMER PICKUP / DROP-OFF VERIFICATION CODE */}
{verificationForDisplay &&
  (
    verificationForDisplay.phase === "pickup" ||
    verificationForDisplay.phase === "dropoff"
  ) &&
  typeof verificationForDisplay.code === "string" &&
  /^\d{4}$/.test(verificationForDisplay.code) ? (
    <View
      style={{
        backgroundColor: colors.blueSoft,
        borderRadius: spacing.lg,
        borderWidth: 1,
        borderColor: colors.blue,
        padding: spacing.md,
        gap: spacing.sm,
      }}
    >
      <Text
        style={{
          color: colors.navy,
          fontSize: 11,
          fontWeight: "800",
          textAlign: "center",
        }}
      >
        {verificationForDisplay.phase === "pickup"
          ? "PICKUP CODE FOR YOUR RUNNER"
          : "DROP-OFF CODE FOR YOUR RUNNER"}
      </Text>

      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: spacing.sm,
        }}
      >
<View
  style={{
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.md,
  }}
>
  {/* FOUR-DIGIT VERIFICATION CODE */}
  <View
    style={{
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: spacing.sm,
    }}
  >
    {verificationForDisplay.code
      .split("")
      .map((digit, index) => (
        <View
          key={`${index}-${digit}`}
          style={{
            minWidth: spacing.xxxl,
            height: spacing.xxxl + spacing.sm,
            borderRadius: spacing.sm,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.blue,
          }}
        >
          <Text
            style={{
              color: colors.white,
              fontSize: 19,
              fontWeight: "900",
              fontVariant: ["tabular-nums"],
            }}
          >
            {digit}
          </Text>
        </View>
      ))}
  </View>

  {/* COPY ICON — DROP-OFF ONLY */}
  {verificationForDisplay.phase === "dropoff" ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Copy drop-off verification code"
      onPress={copyDropoffCode}
      style={{
        width: 40,
        height: 40,
        borderRadius: 20,
        backgroundColor: colors.blueSoft,
        borderWidth: 1,
        borderColor: colors.blue,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Ionicons
        name={
          copiedVerificationKey === currentDropoffCopyKey
            ? "checkmark"
            : "copy-outline"
        }
        size={19}
        color={colors.navy}
      />
    </Pressable>
  ) : null}
</View>
      </View>

      <Text
        style={{
          color: colors.textMuted,
          fontSize: 12,
          fontWeight: "600",
          textAlign: "center",
        }}
      >
        {verificationForDisplay.phase === "pickup"
          ? "Tell this code to your Runner at pickup."
          : "Tell this code to your Runner or Send this code to the receiver. They must give it to your Runner when delivery arrives."}
      </Text>
    </View>
  ) : null}

{/* SINGLE-ROW RUNNER CHAT, UNREAD BADGE AND CALL */}
<View
  style={{
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  }}
>
  {/* MESSAGE INPUT WITH SEND ICON */}
  <View
    style={{
      flex: 1,
      minWidth: 0,
      height: 48,
      flexDirection: "row",
      alignItems: "center",
      borderRadius: spacing.xxxl,
      backgroundColor: colors.input,
      borderWidth: 1,
      borderColor: colors.border,
      paddingLeft: spacing.lg,
      paddingRight: spacing.xs,
    }}
  >
    <TextInput
      value={runnerChatDraft}
      onChangeText={setRunnerChatDraft}
      placeholder="Chat with Runner…"
      placeholderTextColor={colors.textMuted}
      editable={canMessageRunner && !runnerChatSending}
      maxLength={4000}
      returnKeyType="send"
      blurOnSubmit={false}
      onSubmitEditing={() => {
        void sendRunnerQuickMessage();
      }}
      style={{
        flex: 1,
        minWidth: 0,
        color: colors.text,
        fontSize: 13,
        paddingVertical: 0,
      }}
    />

    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Send message to Runner"
      disabled={
        !runnerChatDraft.trim() ||
        runnerChatSending ||
        !canMessageRunner
      }
      onPress={() => {
        void sendRunnerQuickMessage();
      }}
      style={{
        width: 38,
        height: 38,
        borderRadius: 19,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: colors.blue,
        opacity:
          !runnerChatDraft.trim() ||
          runnerChatSending ||
          !canMessageRunner
            ? 0.45
            : 1,
      }}
    >
      {runnerChatSending ? (
        <ActivityIndicator
          size="small"
          color="#FFFFFF"
        />
      ) : (
        <Ionicons
          name="send"
          size={17}
          color="#FFFFFF"
        />
      )}
    </Pressable>
  </View>

  {/* RED UNREAD BADGE — OPENS FULL CHAT */}
  {runnerChatUnreadCount > 0 ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${runnerChatUnreadCount} unread Runner messages. Open conversation`}
      onPress={() =>
        router.push({
          pathname: "/(app)/errand/[id]/messages",
          params: { id },
        } as never)
      }
      style={{
        minWidth: 30,
        height: 30,
        paddingHorizontal:
          runnerChatUnreadCount > 9 ? 7 : 0,
        borderRadius: 15,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: colors.red,
      }}
    >
      <Text
        style={{
          color: "#FFFFFF",
          fontSize: 12,
          fontWeight: "900",
          fontVariant: ["tabular-nums"],
        }}
      >
        {runnerChatUnreadCount > 99
          ? "99+"
          : runnerChatUnreadCount}
      </Text>
    </Pressable>
  ) : null}

  {/* CALL BUTTON */}
  <Pressable
    accessibilityRole="button"
    accessibilityLabel="Call Runner"
onPress={openRunnerContactActions}
    style={{
      width: 48,
      height: 48,
      borderRadius: 24,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.input,
      borderWidth: 1,
      borderColor: colors.border,
    }}
  >
    <Ionicons
      name="call"
      size={20}
      color={colors.text}
    />
  </Pressable>
</View>
  </View>
) : null}

  {/* ROUTE */}
  <View style={common.card}>
    <Text style={common.label}>ROUTE</Text>

    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: spacing.md }}>
      <Ionicons name="radio-button-on" size={19} color={colors.blue} />
      <View style={{ flex: 1, gap: spacing.xs }}>
        <Text style={common.eyebrow}>PICK UP</Text>
        <Text style={{ color: colors.text, fontSize: 13, fontWeight: "700" }}>
          {errand.pickup_location || "Pickup location"}
        </Text>
      </View>
      {canEditPickupLocation ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Edit pickup"
          onPress={() => openRouteEditor("pickup")}
          hitSlop={8}
          style={{ padding: spacing.xs }}
        >
          <Ionicons name="pencil-outline" size={17} color={colors.blue} />
        </Pressable>
      ) : null}
    </View>

    {Array.isArray(errand.route_stops) ? errand.route_stops.map((stop, index) => {
      const stopCanBeChanged =
        canEditTrackedRoute && index >= runnerRouteStopIndex;
      return (
        <View
          key={`route-stop-${index}`}
          style={{ flexDirection: "row", alignItems: "flex-start", gap: spacing.md }}
        >
          <Ionicons name="flag-outline" size={18} color={colors.amber} />
          <View style={{ flex: 1, gap: spacing.xs }}>
            <Text style={common.eyebrow}>
              STOP {index + 1}{index < runnerRouteStopIndex ? " · COMPLETED" : ""}
            </Text>
            <Text style={{ color: colors.text, fontSize: 13, fontWeight: "700" }}>
              {stop.label}
            </Text>
          </View>
          {stopCanBeChanged ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Edit stop ${index + 1}`}
              onPress={() => openRouteEditor("stops", { focusIndex: index })}
              hitSlop={8}
              style={{ padding: spacing.xs }}
            >
              <Ionicons name="pencil-outline" size={17} color={colors.blue} />
            </Pressable>
          ) : null}
          {stopCanBeChanged ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Remove stop ${index + 1}`}
              onPress={() => openRouteEditor("stops", { removeIndex: index })}
              hitSlop={8}
              style={{ padding: spacing.xs }}
            >
              <Ionicons name="trash-outline" size={17} color={colors.red} />
            </Pressable>
          ) : null}
        </View>
      );
    }) : null}

    {canEditTrackedRoute && (errand.route_stops?.length ?? 0) < 5 ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Add stop to route"
        onPress={() => openRouteEditor("add_stop")}
        style={{
          minHeight: 34,
          flexDirection: "row",
          alignItems: "center",
          alignSelf: "flex-start",
          gap: spacing.xs,
        }}
      >
        <Ionicons name="add-circle-outline" size={18} color={colors.blue} />
        <Text style={{ color: colors.blue, fontSize: 13, fontWeight: "800" }}>
          Add stop
        </Text>
      </Pressable>
    ) : null}

    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: spacing.md }}>
      <Ionicons name="location" size={19} color={colors.amber} />
      <View style={{ flex: 1, gap: spacing.xs }}>
        <Text style={common.eyebrow}>DROP OFF</Text>
        <Text style={{ color: colors.text, fontSize: 13, fontWeight: "700" }}>
          {errand.destination_location || "Drop-off location"}
        </Text>
      </View>
      {canEditDropoffLocation ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Edit drop-off"
          onPress={() => openRouteEditor("delivery")}
          hitSlop={8}
          style={{ padding: spacing.xs }}
        >
          <Ionicons name="pencil-outline" size={17} color={colors.blue} />
        </Pressable>
      ) : null}
    </View>

    {pendingRouteChange?.status === "awaiting_runner" ? (
      <View
        style={{
          padding: spacing.md,
          borderRadius: spacing.lg,
          backgroundColor: colors.blueSoft,
          borderWidth: 1,
          borderColor: colors.border,
          gap: spacing.xs,
        }}
      >
        <Text style={{ color: colors.text, fontSize: 13, fontWeight: "900" }}>
          Waiting for Runner approval
        </Text>
        <Text style={{ color: colors.textMuted, fontSize: 12, lineHeight: 18 }}>
          {pendingRouteChange.status === "awaiting_runner"
            ? "Your requested stops are waiting for your Runner's approval. The current route remains active until the Runner accepts."
            : "Your requested route change is waiting for its additional M-PESA payment to be confirmed. The current route remains active until payment is verified."}
        </Text>
        {Number(pendingRouteChange.cashDueAmount ?? 0) > 0 ? (
          <Text style={{ color: colors.text, fontSize: 12, lineHeight: 18, fontWeight: "700" }}>
            No additional M-PESA payment is required for these stops. If approved, KES {Number(pendingRouteChange.cashDueAmount).toLocaleString("en-KE", { maximumFractionDigits: 2 })} is collected by the Runner in cash at completion.
          </Text>
        ) : null}
        {pendingRouteChange.pickupLabel &&
        pendingRouteChange.pickupLabel !== errand.pickup_location ? (
          <Text style={{ color: colors.text, fontSize: 12, fontWeight: "700" }}>
            Proposed pickup: {pendingRouteChange.pickupLabel}
          </Text>
        ) : null}
        {pendingRouteChange.deliveryLabel &&
        pendingRouteChange.deliveryLabel !== errand.destination_location ? (
          <Text style={{ color: colors.text, fontSize: 12, fontWeight: "700" }}>
            Proposed drop-off: {pendingRouteChange.deliveryLabel}
          </Text>
        ) : null}
        {(pendingRouteChange.addedStops ?? []).map((stop, index) => (
          <Text key={`pending-stop-${index}`} style={{ color: colors.text, fontSize: 12, fontWeight: "700" }}>
            {index + 1}. {stop.label}
          </Text>
        ))}
      </View>
    ) : null}

    {pendingRouteChange?.status === "awaiting_payment" ? (
      <View
        style={{
          padding: spacing.md,
          borderRadius: spacing.lg,
          backgroundColor: colors.blueSoft,
          borderWidth: 1,
          borderColor: colors.border,
          gap: spacing.sm,
        }}
      >
        <Text style={{ color: colors.text, fontSize: 13, fontWeight: "900" }}>
          {pendingRouteChange.runnerApprovalStatus === "accepted"
            ? "Runner approved the route change"
            : "Route change awaiting payment"}
        </Text>
        <Text style={{ color: colors.textMuted, fontSize: 12, lineHeight: 18 }}>
          {pendingRouteChange.runnerApprovalStatus === "accepted"
            ? "The Runner approved this route change. It will become active after any additional M-PESA payment is confirmed."
            : "The route will not change until the additional in-app service fee is confirmed."}
        </Text>
        {pendingRouteChange.pickupLabel &&
        pendingRouteChange.pickupLabel !== errand.pickup_location ? (
          <Text style={{ color: colors.text, fontSize: 12, fontWeight: "700" }}>
            Proposed pickup: {pendingRouteChange.pickupLabel}
          </Text>
        ) : null}
        {pendingRouteChange.deliveryLabel &&
        pendingRouteChange.deliveryLabel !== errand.destination_location ? (
          <Text style={{ color: colors.text, fontSize: 12, fontWeight: "700" }}>
            Proposed drop-off: {pendingRouteChange.deliveryLabel}
          </Text>
        ) : null}
        {(pendingRouteChange.addedStops ?? []).map((stop, index) => (
          <Text key={`payment-pending-stop-${index}`} style={{ color: colors.text, fontSize: 12, fontWeight: "700" }}>
            {index + 1}. {stop.label}
          </Text>
        ))}
        {pendingRoutePaymentWaiting ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
            <ActivityIndicator size="small" color={colors.blue} />
            <Text style={{ color: colors.textMuted, fontSize: 12, fontWeight: "700" }}>
              M-PESA prompt sent. Waiting for confirmation.
            </Text>
          </View>
        ) : pendingRouteAmount > 0 ? (
          <>
            <Text style={{ color: colors.text, fontSize: 18, fontWeight: "900", fontVariant: ["tabular-nums"] }}>
              Additional amount: KES {pendingRouteAmount.toLocaleString("en-KE", { maximumFractionDigits: 2 })}
            </Text>
            <Pressable
              accessibilityRole="button"
              disabled={pendingRoutePaymentBusy}
              onPress={() => void payPendingRouteChange()}
              style={{
                minHeight: 48,
                borderRadius: spacing.md,
                alignItems: "center",
                justifyContent: "center",
                flexDirection: "row",
                gap: spacing.sm,
                backgroundColor: colors.navy,
                opacity: pendingRoutePaymentBusy ? 0.65 : 1,
              }}
            >
              {pendingRoutePaymentBusy ? (
                <ActivityIndicator color={colors.white} />
              ) : (
                <Text style={{ color: colors.white, fontSize: 14, fontWeight: "900" }}>
                  Pay additional amount
                </Text>
              )}
            </Pressable>
          </>
        ) : (
          <Text style={{ color: colors.textMuted, fontSize: 12 }}>
            No additional payment is due for this route change.
          </Text>
        )}
      </View>
    ) : null}

    {pendingRouteChange?.status === "declined" ? (
      <View style={{ padding: spacing.md, borderRadius: spacing.lg, backgroundColor: colors.warningSoft, gap: spacing.xs }}>
        <Text style={{ color: colors.text, fontSize: 13, fontWeight: "900" }}>
          Runner declined the route change
        </Text>
        <Text style={{ color: colors.textMuted, fontSize: 12 }}>
          Your original route remains active. You can request a different route change.
        </Text>
      </View>
    ) : null}

    {manualPaymentReviewRequired && errand?.service_payment_method === "in_app" && errand.payment_status !== "paid" ? (
      <View style={{
        padding: spacing.md,
        borderRadius: spacing.lg,
        backgroundColor: colors.warningSoft,
        borderWidth: 1,
        borderColor: colors.warning,
        gap: spacing.sm,
      }}>
        <Text style={{ color: colors.text, fontSize: 13, fontWeight: "900" }}>
          M-PESA payment needs verification
        </Text>
        <Text style={{ color: colors.textMuted, fontSize: 12, lineHeight: 18 }}>
          Safaricom has not returned a final result yet. SaMi can check the original payment request again. This does not start a new M-PESA charge.
        </Text>
        {paymentReconciliationError ? (
          <Text style={{ color: colors.warning, fontSize: 12, lineHeight: 18 }}>
            {paymentReconciliationError}
          </Text>
        ) : null}
        <Pressable
          accessibilityRole="button"
          disabled={paymentReconciliationBusy}
          onPress={() => void reconcileCustomerPayment()}
          style={{
            minHeight: 46,
            borderRadius: spacing.md,
            alignItems: "center",
            justifyContent: "center",
            flexDirection: "row",
            gap: spacing.sm,
            backgroundColor: colors.navy,
            opacity: paymentReconciliationBusy ? 0.65 : 1,
          }}
        >
          {paymentReconciliationBusy ? (
            <ActivityIndicator color={colors.white} />
          ) : (
            <Text style={{ color: colors.white, fontSize: 13, fontWeight: "900" }}>
              Check M-PESA payment
            </Text>
          )}
        </Pressable>
      </View>
    ) : null}
  </View>
  
{/* PAYMENT METHOD */}
{sheetLevel >= 1 ? (
  <View style={common.card}>
    <Text style={common.label}>PAYMENT METHOD</Text>
    <Text style={{ color: colors.text, fontSize: 13, fontWeight: "800" }}>
      {paymentCategoryLabel}
    </Text>

    <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
      <Ionicons name={paymentIcon} size={22} color={colors.text} />
      <Text style={{ flex: 1, color: colors.text, fontSize: 14, fontWeight: "700" }}>
        {paymentMethodLabel}
      </Text>
      <Text
        style={{
          color: colors.text,
          fontSize: 14,
          fontWeight: "900",
          fontVariant: ["tabular-nums"],
        }}
      >
        {paymentAmountText}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Explain payment method"
        onPress={() => showOverlay({
          type: "info",
          title: paymentMethodLabel === "Cash" ? "Cash payment" : "M-PESA payment",
          message: paymentMethodLabel === "Cash"
            ? `You will pay ${paymentAmountText} in cash to your Runner for Pick Up & Deliver.`
            : `Your Pick Up & Deliver service fee is ${paymentAmountText}. M-PESA payment is confirmed by the payment provider.`,
          showState: false,
          primaryAction: {
            label: "Got it",
            onClick: hideOverlay,
          },
        })}
        hitSlop={8}
        style={{ padding: spacing.xs }}
      >
        <Ionicons name="information-circle-outline" size={20} color={colors.textMuted} />
      </Pressable>
    </View>
    {savedPaymentMethod === "in_app" ? (
  <Text
    style={{
      color:
        errand?.payment_status === "paid"
          ? colors.green
          : manualPaymentReviewRequired
            ? colors.warning
            : colors.textMuted,
      fontSize: 12,
      fontWeight: "700",
    }}
  >
    {errand?.payment_status === "paid"
      ? "Paid · M-PESA confirmation received"
      : manualPaymentReviewRequired
        ? "Verification required · Do not pay again"
        : errand?.app_payment_checkout_status === "failed"
          ? "Payment failed · Not confirmed"
          : errand?.payment_status === "pending" ||
              errand?.app_payment_checkout_status === "initiated"
            ? "Awaiting M-PESA confirmation"
            : "Payment not yet confirmed"}
  </Text>
) : null}
  </View>
) : null}

{/* COMPACT RETRY ACTION */}
{dispatchStatus === "exhausted" ? (
  <Pressable
    accessibilityRole="button"
    accessibilityLabel="Retry Runner search"
    disabled={retrying}
    onPress={retrySearch}
    style={{
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      alignSelf: "flex-start",
      gap: spacing.sm,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
      minHeight: spacing.xxxl + spacing.sm,
      borderRadius: spacing.lg,
      borderWidth: 1,
      borderColor: colors.warning,
      opacity: retrying ? 0.6 : 1,
    }}
  >
    {retrying ? (
      <ActivityIndicator
        size="small"
        color={colors.warning}
      />
    ) : (
      <Ionicons
        name="refresh-outline"
        size={17}
        color={colors.warning}
      />
    )}

    <Text
      style={{
        color: colors.warning,
        fontSize: 12,
        fontWeight: "800",
      }}
    >
      {retrying ? "Restarting search…" : "Try again"}
    </Text>
  </Pressable>
) : null}


{/* THIRD POSITION — MORE */}
{sheetLevel === 2 ? (
  <View
    style={[
      common.card,
      {
        gap: spacing.sm,
      },
    ]}
  >
<Text
  style={{
    color: colors.text,
    fontSize: 15,
    fontWeight: "800",
  }}
>
  More
</Text>

<View>
        

{/* SHARE DELIVERY DETAILS */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Share delivery details"
          accessibilityHint="Share the errand reference, status and route addresses using another app."
          onPress={() => void shareDeliveryDetails()}
          style={{
            minHeight: spacing.xxxl * 1.5,
            flexDirection: "row",
            alignItems: "center",
            gap: spacing.md,
            borderBottomWidth: 1,
            borderBottomColor: colors.border,
          }}
        >
          <Ionicons
            name="share-outline"
            size={20}
            color={colors.text}
          />

          <Text
            style={{
              flex: 1,
              color: colors.text,
              fontSize: 13,
              fontWeight: "600",
            }}
          >
            Share delivery details
          </Text>

          <Ionicons
            name="chevron-forward"
            size={17}
            color={colors.textMuted}
          />
        </Pressable>

        {/* CONTACT RUNNER */}
        <Pressable
          accessibilityRole="button"
          onPress={openRunnerContactActions}
          style={{
            minHeight: spacing.xxxl * 1.5,
            flexDirection: "row",
            alignItems: "center",
            gap: spacing.md,
            borderBottomWidth: 1,
            borderBottomColor: colors.border,
          }}
        >
          <Ionicons
            name="chatbubble-ellipses-outline"
            size={20}
            color={colors.text}
          />

          <Text
            style={{
              flex: 1,
              color: colors.text,
              fontSize: 13,
              fontWeight: "600",
            }}
          >
            Contact Runner
          </Text>

          <Ionicons
            name="chevron-forward"
            size={17}
            color={colors.textMuted}
          />
        </Pressable>

        {/* CANCEL DELIVERY — AVAILABLE ONLY BEFORE PICKUP HANDOFF */}
        {lifecycle.canCancel ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Cancel delivery"
            disabled={cancelling}
            onPress={cancelSearch}
            style={{
              minHeight: spacing.xxxl * 1.5,
              flexDirection: "row",
              alignItems: "center",
              gap: spacing.md,
              opacity: cancelling ? 0.55 : 1,
            }}
          >
            {cancelling ? (
              <ActivityIndicator size="small" color={colors.red} />
            ) : (
              <Ionicons name="close-circle-outline" size={20} color={colors.red} />
            )}
            <Text style={{ flex: 1, color: colors.red, fontSize: 13, fontWeight: "700" }}>
              {cancelling ? "Cancelling delivery…" : "Cancel delivery"}
            </Text>
            <Ionicons name="chevron-forward" size={17} color={colors.textMuted} />
          </Pressable>
        ) : null}
    </View>
  </View>
) : null}


  {/* RUNNER LOCATION FEEDBACK */}
  {runnerCapturedAt ? (
    <Text
      style={{
        color: colors.textMuted,
        fontSize: 11,
        textAlign: "center",
      }}
    >
      {runnerLocationIsFresh
        ? "Runner location updated "
        : "Runner last seen "}
      {new Date(runnerCapturedAt).toLocaleTimeString()}
    </Text>
  ) : lifecycle.runner ? (
    <Text
      style={{
        color: colors.textMuted,
        fontSize: 11,
        textAlign: "center",
      }}
    >
      {locationLoading
        ? "Updating Runner location…"
        : "Waiting for the next fresh Runner location"}
    </Text>
  ) : null}

</View>
</View>
</Animated.View>
      </View>
    </KeyboardAvoidingView>
    <Modal
  visible={runnerContactActionsVisible}
  transparent
  animationType="fade"
  statusBarTranslucent
  onRequestClose={() => setRunnerContactActionsVisible(false)}
>
  <View
    style={{
      flex: 1,
      justifyContent: "flex-end",
      backgroundColor: "rgba(0,0,0,0.48)",
    }}
  >
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Close contact options"
      onPress={() => setRunnerContactActionsVisible(false)}
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
      }}
    />

    <View
      style={{
        backgroundColor: colors.surfaceElevated,
        borderTopLeftRadius: 24,
        borderTopRightRadius: 24,
        paddingHorizontal: spacing.lg,
        paddingTop: spacing.lg,
        paddingBottom: spacing.xl,
        borderWidth: 1,
        borderColor: colors.border,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: spacing.xs,
        }}
      >
        <Text
          style={{
            color: colors.text,
            fontSize: 17,
            fontWeight: "800",
          }}
        >
          Contact Runner
        </Text>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close contact options"
          onPress={() => setRunnerContactActionsVisible(false)}
          hitSlop={10}
          style={{
            width: 34,
            height: 34,
            borderRadius: 17,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.input,
          }}
        >
          <Ionicons
            name="close"
            size={19}
            color={colors.text}
          />
        </Pressable>
      </View>

      <Text
        style={{
          color: colors.textMuted,
          fontSize: 12,
          marginBottom: spacing.md,
        }}
      >
        Choose how you would like to contact your Runner.
      </Text>

      {/* MESSAGE */}
      <Pressable
        accessibilityRole="button"
        onPress={openRunnerMessages}
        style={{
          minHeight: 66,
          flexDirection: "row",
          alignItems: "center",
          gap: spacing.md,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
        }}
      >
        <View
          style={{
            width: 42,
            height: 42,
            borderRadius: 21,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.blueSoft,
          }}
        >
          <Ionicons
            name="chatbubble-ellipses-outline"
            size={20}
            color={colors.blue}
          />
        </View>

        <View style={{ flex: 1 }}>
          <Text
            style={{
              color: colors.text,
              fontSize: 14,
              fontWeight: "700",
            }}
          >
            Message
          </Text>
          <Text
            style={{
              color: colors.textMuted,
              fontSize: 12,
              marginTop: 3,
            }}
          >
            Open your conversation
          </Text>
        </View>

        <Ionicons
          name="chevron-forward"
          size={18}
          color={colors.textMuted}
        />
      </Pressable>

      {/* IN-APP CALL */}
      <Pressable
        accessibilityRole="button"
        onPress={openRunnerDataCall}
        style={{
          minHeight: 66,
          flexDirection: "row",
          alignItems: "center",
          gap: spacing.md,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
        }}
      >
        <View
          style={{
            width: 42,
            height: 42,
            borderRadius: 21,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.blueSoft,
          }}
        >
          <Ionicons
            name="call-outline"
            size={20}
            color={colors.blue}
          />
        </View>

        <View style={{ flex: 1 }}>
          <Text
            style={{
              color: colors.text,
              fontSize: 14,
              fontWeight: "700",
            }}
          >
            Call in app
          </Text>
          <Text
            style={{
              color: colors.textMuted,
              fontSize: 12,
              marginTop: 3,
            }}
          >
            Use an internet connection
          </Text>
        </View>

        <Ionicons
          name="chevron-forward"
          size={18}
          color={colors.textMuted}
        />
      </Pressable>

      {/* CELLULAR CALL */}
      <Pressable
        accessibilityRole="button"
        onPress={() => {
          void callRunnerCellular();
        }}
        style={{
          minHeight: 66,
          flexDirection: "row",
          alignItems: "center",
          gap: spacing.md,
        }}
      >
        <View
          style={{
            width: 42,
            height: 42,
            borderRadius: 21,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.blueSoft,
          }}
        >
          <Ionicons
            name="phone-portrait-outline"
            size={20}
            color={colors.blue}
          />
        </View>

        <View style={{ flex: 1 }}>
          <Text
            style={{
              color: colors.text,
              fontSize: 14,
              fontWeight: "700",
            }}
          >
            Cellular
          </Text>
          <Text
            style={{
              color: colors.textMuted,
              fontSize: 12,
              marginTop: 3,
            }}
          >
            Call using your phone network
          </Text>
        </View>

        <Ionicons
          name="chevron-forward"
          size={18}
          color={colors.textMuted}
        />
      </Pressable>
    </View>
  </View>
</Modal>
    </SafeAreaView>
  );
}