import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState } from "react-native";
import { router, useFocusEffect, useIsFocused } from "expo-router";
import * as Location from "expo-location";
import {
  requestRunnerCurrentLocation,
  requestRunnerLocationPermissions,
  startRunnerLocationTracking,
  stopRunnerLocationTracking,
  subscribeToRunnerLocation,
  publishRunnerLocationNow,
} from "@/location/runner-location-service";

import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  isRunnerDeviceRotating,
  startRunnerMotionTracking,
  stopRunnerMotionTracking,
} from "@/location/runner-motion-service";
import {
  acceptRunnerJob,
  createRunnerNavigationReport,
  getRunnerNavigationReports,
  clearRunnerSession,
  declineRunnerJob,
  getIncomingErrand,
  getRunnerJobs,
  getRunnerMe,
  setRunnerAvailability,
  saveRunnerNavigationProgress,
  updateRunnerJobStatus,
  apiRequest,
  type RunnerJob,
  type RunnerMe,
  type RunnerNavigationReport,
  type RunnerNavigationReportCategory,
} from "@/api";
import { useRunnerTheme } from "@/theme";
import { unregisterRunnerPushToken } from "@/features/notifications/RunnerPushNotificationRegistration";
import { getNativeVoipRegistration } from "@/features/notifications/sami-voip-native";
import type {
  ActiveRouteTarget,
  Coordinates,
  JobsState,
  MapLocation,
  NavigationMode,
} from "./types";
import { DEFAULT_COORDINATES } from "./types";
import {
  formatRouteDistance,
  formatRouteDuration,
  isRestrictedAccount,
  isSessionError,
} from "./utils";
import type {
  SaMiCameraEvent,
  SaMiNavigationCameraState,
  SaMiRouteChangedEvent,
  SaMiRoutePreference,
  SaMiRouteProfile,
  SaMiVoiceInstructionChangedEvent,
} from "../../../modules/sami-mapbox/src";
import type { RunnerDashboardSection } from "@/components/RunnerDashboardChrome";

const ACTIVE_STATUSES = ["accepted", "in_progress"];
const TRACKING_STATUSES = ["accepted", "in_progress"];
const MAPBOX_STANDARD_STYLE = "mapbox://styles/mapbox/standard";

export function useRunnerDashboard() {
  const isDashboardFocused = useIsFocused();
  const { colors, mode } = useRunnerTheme();
  const insets = useSafeAreaInsets();

  const initialAppIsActive = AppState.currentState === "active";
  const [appIsActive, setAppIsActive] = useState(initialAppIsActive);
  const appIsActiveRef = useRef(initialAppIsActive);

  const [runner, setRunner] = useState<RunnerMe | null>(null);

  const [jobs, setJobs] = useState<JobsState>({
    offers: [],
    active: [],
  });

  // Incoming errands are Admin dispatch assignments, separate from
  // the promotional Offers & Rewards feature.
  const [incomingErrand, setIncomingErrand] =
    useState<RunnerJob | null>(null);
  const [incomingErrandBusy, setIncomingErrandBusy] =
    useState<"accept" | "decline" | null>(null);
  const [incomingErrandError, setIncomingErrandError] =
    useState("");

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [availabilityBusy, setAvailabilityBusy] = useState(false);
  const [jobBusyId, setJobBusyId] = useState("");
  const [locationBusy, setLocationBusy] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [workspaceExpanded, setWorkspaceExpanded] = useState(false);
  const [runnerMenuOpen, setRunnerMenuOpen] = useState(false);

  const [error, setError] = useState("");
  const [mapError, setMapError] = useState("");
  const [mapReady, setMapReady] = useState(false);
  const [mapRenderRevision, setMapRenderRevision] = useState(0);

  const mapCameraRef = useRef<SaMiCameraEvent>({
    latitude: DEFAULT_COORDINATES.latitude,
    longitude: DEFAULT_COORDINATES.longitude,
    zoom: 15.5,
    bearing: 0,
    pitch: 0,
  });

  const rememberMapCamera = useCallback((camera: SaMiCameraEvent) => {
    mapCameraRef.current = camera;
  }, []);

  const [cameraFollowing, setCameraFollowing] = useState(false);
  const [mapRecenterRequestId, setMapRecenterRequestId] = useState(0);
  const [mapOverviewRequestId, setMapOverviewRequestId] = useState(0);
  const [northUp, setNorthUp] = useState(false);
  const [routePreference, setRoutePreference] =
    useState<SaMiRoutePreference>("shortest");
  const [nearbyNavigationReports, setNearbyNavigationReports] = useState<RunnerNavigationReport[]>([]);
  const [location, setLocation] = useState<MapLocation | null>(null);
  const locationRef = useRef<MapLocation | null>(null);
  locationRef.current = location;
  const [currentLocationName, setCurrentLocationName] = useState("");
  const [compassHeading, setCompassHeading] = useState<{
  heading: number;
  calibration: number;
  timestamp: number;
} | null>(null);

  const lastReverseGeocodeAtRef = useRef(0);
  const reverseGeocodeInFlightRef = useRef(false);
  const initialLocationAttemptedRef = useRef(false);
  const initialMapCenterSetRef = useRef(false);
  const dashboardFocusedRef = useRef(isDashboardFocused);

  dashboardFocusedRef.current = isDashboardFocused;
   const lastRoutedIncomingErrandIdRef =
  useRef<string | null>(null);

const syncIncomingErrand = useCallback(
  (nextErrand: RunnerJob | null) => {
    const nextId = nextErrand?.id ?? null;

    const isNewIncomingErrand =
      nextId !== null &&
      nextId !== lastRoutedIncomingErrandIdRef.current;

    lastRoutedIncomingErrandIdRef.current = nextId;

    // Bring the Runner back to the dashboard when a new
    // automatic-dispatch offer arrives on another page.
    if (
      isNewIncomingErrand &&
      !dashboardFocusedRef.current
    ) {
      router.dismissAll();
    }

    setIncomingErrand(nextErrand);
  },
  [],
);
  const [navigationMode, setNavigationMode] =
    useState<NavigationMode>("idle");
    const [navigationCameraState, setNavigationCameraState] =
  useState<SaMiNavigationCameraState>("IDLE");

  const [routeState, setRouteState] =
    useState<SaMiRouteChangedEvent>({
      status: "idle",
    });

      const lastNavigationProgressSentRef = useRef<{
    key: string;
    at: number;
  }>({
    key: "",
    at: 0,
  });

  const navigationProgressInFlightRef =
    useRef<string | null>(null);

  const [voiceInstruction, setVoiceInstruction] =
    useState<SaMiVoiceInstructionChangedEvent | null>(null);

  const [voiceGuidanceMuted, setVoiceGuidanceMuted] =
    useState(false);

  const mountedRef = useRef(true);
  const loadInFlightRef = useRef(false);
  const logoutInFlightRef = useRef(false);

  const activeJob = useMemo(
    () =>
      jobs.active.find((job) =>
        ACTIVE_STATUSES.includes(String(job.status)),
      ) ?? null,
    [jobs.active],
  );

  const activeJobIsTrackable =
    Boolean(activeJob) &&
    TRACKING_STATUSES.includes(String(activeJob?.status));

  const approved = runner?.verificationStatus === "approved";
  const restricted = isRestrictedAccount(runner?.accountStatus);
  const isOnline = runner?.availability.isOnline === true;

  const authorized =
    Boolean(runner) &&
    approved &&
    runner?.accountStatus === "active" &&
    runner?.profileComplete === true;

  // While an assignment is awaiting a decision, show its route preview
  // without running the Navigation SDK trip session or voice guidance.
  const navigationActive =
    authorized &&
    (isOnline || activeJobIsTrackable) &&
    !incomingErrand;

  const displayCoordinates =
    location ?? DEFAULT_COORDINATES;

  const onlineLabel = !authorized
    ? restricted
      ? "RESTRICTED"
      : "PENDING"
    : isOnline
      ? "ONLINE"
      : "OFFLINE";

 const canChangeAvailability =
  Boolean(authorized) &&
  !availabilityBusy &&
  !signingOut &&
  !activeJob;

  const mapStyleURL = MAPBOX_STANDARD_STYLE;
const mapStylePreset: "day" | "night" =
  mode === "dark" ? "night" : "day";
  /*
   * An accepted errand routes the Runner to pickup.
   * Once started, the route target changes to delivery.
   * Completion-submitted errands do not keep an active route.
   */
const activeRouteTarget = useMemo<ActiveRouteTarget | null>(() => {
  if (!activeJob) {
    return null;
  }

  const stage = activeJob.errandStage ?? null;

  const isPickupStage =
    stage === "accepted" ||
    stage === "pickup_en_route" ||
    stage === "pickup_arrived" ||
    (!stage && activeJob.status === "accepted");

  const isDeliveryStage =
    stage === "delivery_in_progress" ||
    stage === "delivery_arrived" ||
    (!stage && activeJob.status === "in_progress");

  if (!isPickupStage && !isDeliveryStage) {
    return null;
  }

  const routeStops = activeJob.routeStops ?? [];
  const routeStopIndex = Math.max(0, Number(activeJob.routeStopIndex ?? 0));
  const nextRouteStop =
    isDeliveryStage && routeStopIndex < routeStops.length
      ? routeStops[routeStopIndex]
      : null;

  const coordinates = isPickupStage
    ? activeJob.pickupCoordinates
    : nextRouteStop
      ? { latitude: nextRouteStop.latitude, longitude: nextRouteStop.longitude }
      : activeJob.destinationCoordinates;

  const latitude = coordinates?.latitude;
  const longitude = coordinates?.longitude;

  if (
    typeof latitude !== "number" ||
    typeof longitude !== "number" ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180
  ) {
    return null;
  }

  return {
    latitude,
    longitude,
    label: isPickupStage
      ? activeJob.pickupLabel
      : nextRouteStop?.label || activeJob.destinationLabel,
    stage: isPickupStage ? "pickup" : "delivery",
  };
}, [activeJob]);

  // The incoming route is only a pickup preview. It is not an accepted trip.
  const incomingRouteTarget = useMemo<ActiveRouteTarget | null>(() => {
    if (!incomingErrand || activeJob) return null;

    const latitude = incomingErrand.pickupCoordinates?.latitude;
    const longitude = incomingErrand.pickupCoordinates?.longitude;

    if (
      typeof latitude !== "number" ||
      typeof longitude !== "number" ||
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    ) {
      return null;
    }

    return {
      latitude,
      longitude,
      label: incomingErrand.pickupLabel,
      stage: "pickup",
    };
  }, [incomingErrand, activeJob]);

  const showIncomingErrand = Boolean(
    incomingErrand && authorized && !activeJob,
  );

  const activeJobNeedsRoute = Boolean(
  activeJob &&
    (
      activeJob.errandStage === "accepted" ||
      activeJob.errandStage === "pickup_en_route" ||
      activeJob.errandStage === "pickup_arrived" ||
      activeJob.errandStage === "delivery_in_progress" ||
      activeJob.errandStage === "delivery_arrived" ||
      (!activeJob.errandStage &&
        (
          activeJob.status === "accepted" ||
          activeJob.status === "in_progress"
        ))
    ),
);

  const routeCoordinatesMissing =
    Boolean(activeJobNeedsRoute && !activeRouteTarget);

  const routeProfile: SaMiRouteProfile =
    runner?.vehicleType === "bike" ||
    runner?.vehicleType === "bicycle"
      ? "cycling"
      : "driving-traffic";

  const routeInstruction =
    routeState.nextInstruction?.trim() ||
    voiceInstruction?.instruction?.trim() ||
    "Follow the highlighted route";

  const routeSecondaryInstruction =
    routeState.secondaryInstruction?.trim() || "";

  const nextManeuverDistance =
    formatRouteDistance(routeState.stepDistanceRemainingMeters);

  const routeRemainingDistance = formatRouteDistance(
  routeState.routeProjectionRemainingMeters ??
    routeState.distanceRemainingMeters,
);

  const routeRemainingTime =
    formatRouteDuration(routeState.durationRemainingSeconds);

  const routePanelStatusText =
    routeState.status === "requesting"
      ? "Calculating route"
      : routeState.status === "waiting_for_location"
        ? "Waiting for GPS"
        : routeState.status === "error"
          ? "Route unavailable"
          : routeState.status === "active"
            ? activeRouteTarget?.stage === "pickup"
              ? "NAVIGATING TO PICKUP"
              : activeJob?.routeStops?.[Math.max(0, Number(activeJob.routeStopIndex ?? 0))]
                ? "NAVIGATING TO STOP"
                : "NAVIGATING TO DELIVERY"
            : "Preparing navigation";
/*
 * Clear route guidance only when a new errand starts,
 * the route changes from pickup to delivery, or the
 * active route is removed.
 *
 * Arrival alone must not clear the displayed route.
 */
useEffect(() => {
  setRouteState({ status: "idle" });
  setVoiceInstruction(null);
}, [
  activeJob?.id,
  activeRouteTarget?.stage,
  activeRouteTarget?.latitude,
  activeRouteTarget?.longitude,
  activeRouteTarget?.label,
  incomingErrand?.id,
]);

useEffect(() => {
  if (
    !activeJob?.id ||
    !activeRouteTarget ||
    routeState.status !== "active"
  ) {
    return;
  }

  const stage = activeRouteTarget.stage;
  const currentStage = activeJob.errandStage;

  // Only publish ETA for the Runner's current journey.
  const stageMatches =
    (stage === "pickup" &&
      (currentStage === "accepted" ||
        currentStage === "pickup_en_route")) ||
    (stage === "delivery" &&
      currentStage === "delivery_in_progress");

  if (!stageMatches) {
    return;
  }

  // Use the same remaining-time and distance values
  // displayed by the Runner navigation interface.
  const etaSeconds =
    routeState.durationRemainingSeconds ??
    routeState.routeDurationSeconds;

  const distanceMeters =
    routeState.routeProjectionRemainingMeters ??
    routeState.distanceRemainingMeters;

  if (
    typeof etaSeconds !== "number" ||
    !Number.isFinite(etaSeconds) ||
    etaSeconds < 0 ||
    typeof distanceMeters !== "number" ||
    !Number.isFinite(distanceMeters) ||
    distanceMeters < 0
  ) {
    return;
  }

  const key = `${activeJob.id}:${stage}`;
  const now = Date.now();

  const previous = lastNavigationProgressSentRef.current;

  // A new errand or a change from pickup to delivery
  // can publish immediately. Otherwise, wait five seconds.
  if (
    previous.key === key &&
    now - previous.at < 5000
  ) {
    return;
  }

  if (navigationProgressInFlightRef.current === key) {
    return;
  }

  lastNavigationProgressSentRef.current = {
    key,
    at: now,
  };

  navigationProgressInFlightRef.current = key;

  void saveRunnerNavigationProgress(activeJob.id, {
    stage,
    etaSeconds: Math.round(etaSeconds),
    distanceRemainingMeters: Math.round(distanceMeters),
  })
    .catch((cause) => {
      console.warn(
        "[SaMi Runner] Navigation progress could not be synchronized.",
        cause instanceof Error ? cause.message : "Unknown error",
      );
    })
    .finally(() => {
      if (navigationProgressInFlightRef.current === key) {
        navigationProgressInFlightRef.current = null;
      }
    });
}, [
  activeJob?.id,
  activeJob?.errandStage,
  activeRouteTarget?.stage,
  routeState.status,
  routeState.durationRemainingSeconds,
  routeState.routeDurationSeconds,
  routeState.routeProjectionRemainingMeters,
  routeState.distanceRemainingMeters,
]);

  /*
   * The Home route remains mounted underneath pushed Runner pages.
   * Keep its native map active for as long as the app is foregrounded;
   * screen focus controls page data refresh, not map lifetime.
   */
  const mapScreenActive = appIsActive;

  const shouldTrackRunnerLocation = Boolean(
    runner &&
      authorized &&
      (isOnline || activeJobIsTrackable) &&
      !signingOut,
  );

  useEffect(() => {
    // Do not stop a persisted shift while the dashboard is temporarily
    // unmounted. Explicit offline and sign-out actions stop the task.
    if (!runner || loading) return;

    if (shouldTrackRunnerLocation) {
      void startRunnerLocationTracking().catch(async (cause) => {
        if (isOnline && !activeJobIsTrackable) {
          const rollback = await setRunnerAvailability(false).catch(() => null);

          if (rollback?.availability && mountedRef.current) {
            setRunner((current) =>
              current
                ? {
                    ...current,
                    availability: rollback.availability,
                  }
                : current,
            );
          }
        }

        if (mountedRef.current) {
          setError(
            cause instanceof Error
              ? cause.message
              : "Live Runner location could not be started.",
          );
        }
      });
    } else {
      void stopRunnerLocationTracking().catch(() => undefined);
    }
  }, [
    runner,
    loading,
    shouldTrackRunnerLocation,
    isOnline,
    activeJobIsTrackable,
  ]);


  useEffect(() => {
    const shouldUseMotion =
      appIsActive &&
      authorized &&
      activeJobIsTrackable &&
      !signingOut;

    if (shouldUseMotion) {
      void startRunnerMotionTracking();
    } else {
      stopRunnerMotionTracking();
    }

    return () => {
      stopRunnerMotionTracking();
    };
  }, [
    appIsActive,
    authorized,
    activeJobIsTrackable,
    signingOut,
  ]);

   
    // Compass subscription. Supplies userCompassHeading, etc., to the
  // native map controller's fallback bearing logic. Runs whenever
  // the screen might display a puck — including the incoming-errand
  // preview where the motion service is not active.
  useEffect(() => {
    let subscription: Location.LocationSubscription | null = null;
    let cancelled = false;

    async function startCompass() {
      try {
        const permission =
          await Location.getForegroundPermissionsAsync();

        if (!permission.granted || cancelled) return;

        subscription = await Location.watchHeadingAsync((heading) => {
          if (!mountedRef.current || cancelled) return;

          // During active navigation, prefer the road-matched GPS
          // course while moving. Only consume compass heading when
          // the puck would otherwise freeze — i.e., at rest or when
          // the user is intentionally rotating the device.
          //
          // Motion service returns false during previews (it isn't
          // running) so this check passes through there.
          const rotating = isRunnerDeviceRotating();

          // Use trueHeading when available (needs magnetometer +
          // GPS for declination correction). Fall back to magHeading.
          const rawHeading =
            heading.trueHeading >= 0
              ? heading.trueHeading
              : heading.magHeading;

          if (
            !Number.isFinite(rawHeading) ||
            rawHeading < 0 ||
            rawHeading >= 360
          ) {
            return;
          }

          // expo-location returns accuracy 0-3.
          // 0 = poor (ignore), 3 = high confidence.
          const calibration = heading.accuracy ?? 0;

          // Reject when calibration is too poor AND not rotating —
          // uncalibrated magnetometer with no rotation signal is
          // almost certainly noise.
          if (calibration < 1 && !rotating) return;

          setCompassHeading({
            heading: rawHeading,
            calibration,
            timestamp: Date.now(),
          });
        });
      } catch {
        // Compass is optional. GPS course still drives the puck
        // while moving. Only the at-rest rotation experience is
        // lost.
      }
    }

    void startCompass();

    return () => {
      cancelled = true;
      subscription?.remove();
      subscription = null;
      setCompassHeading(null);
    };
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener(
      "change",
      (nextState) => {
        const nextIsActive = nextState === "active";
        const wasActive = appIsActiveRef.current;

        appIsActiveRef.current = nextIsActive;
        setAppIsActive(nextIsActive);

        // Recreate only the dashboard's native map view after returning from
        // another app. Preserve the last camera and keep all map plumbing intact.
        if (nextIsActive && !wasActive) {
          setMapReady(false);
          setMapError("");
          setMapRenderRevision((current) => current + 1);
        }
      },
    );

    return () => {
      subscription.remove();
    };
  }, []);

  /* ------------------------------------------------------------------ */
  /* NAVIGATION                                                          */
  /* ------------------------------------------------------------------ */

  const goToSignedOut = useCallback(() => {
    void stopRunnerLocationTracking().catch(() => undefined);
    router.dismissAll();

    router.replace({
      pathname: "/",
      params: { signedOut: "1" },
    });
  }, []);

  const goToProfile = useCallback(() => {
    router.push("/(app)/profile-setup");
  }, []);

  const goToApplicationStatus = useCallback(() => {
    router.push("/(app)/profile-setup?mode=status");
  }, []);

  /* ------------------------------------------------------------------ */
  /* DASHBOARD DATA                                                      */
  /* ------------------------------------------------------------------ */

  const loadDashboard = useCallback(
    async (refresh = false) => {
      if (
        loadInFlightRef.current ||
        logoutInFlightRef.current
      ) {
        return;
      }

      loadInFlightRef.current = true;

      if (refresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }

      setError("");

      try {
        const [
          meResult,
          jobsResult,
          incomingResult,
        ] = await Promise.all([
          getRunnerMe(),
          getRunnerJobs(),
          getIncomingErrand()
            .then((value) => ({
              ok: true as const,
              value,
            }))
            .catch(() => ({
              ok: false as const,
              value: null,
            })),
        ]);

        if (!mountedRef.current) return;

        const nextJobs: JobsState = {
          offers: Array.isArray(jobsResult.offers)
            ? jobsResult.offers
            : [],
          active: Array.isArray(jobsResult.active)
            ? jobsResult.active
            : [],
        };

        setRunner(meResult.runner);
        setJobs(nextJobs);

        const hasActiveJob = nextJobs.active.some((job) =>
          ACTIVE_STATUSES.includes(String(job.status)),
        );

        if (hasActiveJob) {
          syncIncomingErrand(null);
        } else if (incomingResult.ok) {
          syncIncomingErrand(incomingResult.value);
          setIncomingErrandError("");
        }

        if (!meResult.runner.profileComplete) {
          router.replace("/(app)/profile-setup");
          return;
        }

        if (
          meResult.runner.verificationStatus !== "approved" &&
          meResult.runner.availability.isOnline
        ) {
          setRunner((current) =>
            current
              ? {
                  ...current,
                  availability: {
                    ...current.availability,
                    isOnline: false,
                  },
                }
              : current,
          );
        }
      } catch (cause) {
        if (!mountedRef.current) return;

        const message =
          cause instanceof Error
            ? cause.message
            : "Your Runner dashboard could not be loaded.";

        if (isSessionError(message)) {
          goToSignedOut();
          return;
        }

        setError(message);
      } finally {
        loadInFlightRef.current = false;

        if (mountedRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [goToSignedOut, syncIncomingErrand],
  );

  useFocusEffect(
    useCallback(() => {
      // Focus refreshes dashboard data, but does not mark the still-mounted
      // Home route as unmounted when another page is pushed above it.
      void loadDashboard();
    }, [loadDashboard]),
    
  );

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Offers and active-trip state must not depend on reopening a screen.
  // Refresh only while this dashboard is focused and the app is foregrounded.
  const shouldPollRunnerJobs = Boolean(
    isDashboardFocused &&
      authorized &&
      (isOnline || activeJob) &&
      !signingOut,
  );

  useEffect(() => {
    if (!shouldPollRunnerJobs) return;

    let disposed = false;
    let requestInFlight = false;

    const refreshRunnerJobs = async () => {
      if (
        disposed ||
        !mountedRef.current ||
        AppState.currentState !== "active" ||
        requestInFlight
      ) {
        return;
      }

      requestInFlight = true;

      try {
        const result = await getRunnerJobs();

        if (disposed || !mountedRef.current) return;

        setJobs({
          offers: Array.isArray(result.offers)
            ? result.offers
            : [],
          active: Array.isArray(result.active)
            ? result.active
            : [],
        });
      } catch (cause) {
        if (disposed || !mountedRef.current) return;

        const message =
          cause instanceof Error
            ? cause.message
            : "Runner errands could not be refreshed.";

        if (isSessionError(message)) {
          goToSignedOut();
        }

        // Transient polling errors are intentionally non-blocking. The next
        // poll or the user's manual refresh can recover without a modal loop.
      } finally {
        requestInFlight = false;
      }
    };

    // Active errands refresh quickly so live route proposals and Runner
    // approval decisions appear without waiting for the general dashboard poll.
    const timer = setInterval(() => {
      void refreshRunnerJobs();
    }, activeJob ? 5000 : 20000);

    const appStateSubscription = AppState.addEventListener(
      "change",
      (state) => {
        if (state === "active") {
          void refreshRunnerJobs();
        }
      },
    );

    return () => {
      disposed = true;
      clearInterval(timer);
      appStateSubscription.remove();
    };
  }, [shouldPollRunnerJobs, activeJob?.id, goToSignedOut]);

// Keep automatic-dispatch incoming errands monitored while
// the Runner browses other pages in the foreground.
const shouldPollIncomingErrand = Boolean(
  appIsActive &&
    authorized &&
    !activeJob &&
    (isOnline || incomingErrand) &&
    !signingOut,
);

  useEffect(() => {
    if (!shouldPollIncomingErrand) return;

    let disposed = false;
    let requestInFlight = false;

    const refreshIncomingErrand = async () => {
      if (
        disposed ||
        !mountedRef.current ||
        AppState.currentState !== "active" ||
        requestInFlight
      ) {
        return;
      }

      requestInFlight = true;

      try {
        const result = await getIncomingErrand();

        if (disposed || !mountedRef.current) return;

        syncIncomingErrand(result);
        setIncomingErrandError("");
      } catch (cause) {
        if (disposed || !mountedRef.current) return;

        const message =
          cause instanceof Error
            ? cause.message
            : "Incoming errand could not be refreshed.";

        if (isSessionError(message)) {
          goToSignedOut();
        }

        // Retain the visible assignment during transient network errors.
      } finally {
        requestInFlight = false;
      }
    };

    void refreshIncomingErrand();

    const timer = setInterval(() => {
      void refreshIncomingErrand();
    }, 1500);

    const appStateSubscription = AppState.addEventListener(
      "change",
      (state) => {
        if (state === "active") {
          void refreshIncomingErrand();
        }
      },
    );

    return () => {
      disposed = true;
      clearInterval(timer);
      appStateSubscription.remove();
    };
  }, [shouldPollIncomingErrand,syncIncomingErrand, goToSignedOut]);

  /* ------------------------------------------------------------------ */
  /* LOCATION                                                            */
  /* ------------------------------------------------------------------ */

  const updateCurrentLocationName = useCallback(async (coordinates: Coordinates) => {
    const now = Date.now();

    if (
      reverseGeocodeInFlightRef.current ||
      now - lastReverseGeocodeAtRef.current < 60000
    ) {
      return;
    }

    lastReverseGeocodeAtRef.current = now;
    reverseGeocodeInFlightRef.current = true;

    try {
      const results = await Location.reverseGeocodeAsync(coordinates);
      const address = results[0];

      const locality = [
        address?.district,
        address?.subregion,
        address?.city,
        address?.name,
      ].find((value) =>
        typeof value === "string" &&
        value.trim().length > 0,
      );

      if (locality && mountedRef.current) {
        setCurrentLocationName(locality.trim());
      }
    } catch {
      // Keep the saved service area as a fallback if reverse geocoding fails.
    } finally {
      reverseGeocodeInFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    return subscribeToRunnerLocation((fix) => {
      if (!mountedRef.current) return;

      setLocation(fix);

      // Use the first fix already emitted by SaMi Location as the initial
      // camera target; do not start another location watcher.
      initialLocationAttemptedRef.current = true;

      if (!initialMapCenterSetRef.current) {
        initialMapCenterSetRef.current = true;
        setCameraFollowing(true);
        setMapRecenterRequestId((current) => current + 1);
      }

      if (dashboardFocusedRef.current) {
        void updateCurrentLocationName({
          latitude: fix.latitude,
          longitude: fix.longitude,
        });
      }
    });
  }, [updateCurrentLocationName]);

  /*
   * Seed the map with one current fix on Home entry when foreground location
   * permission is already granted. This does not prompt unexpectedly and does
   * not start a second tracking subscription. The existing SaMi Location
   * service remains the only provider of map location updates.
   */
  useEffect(() => {
    if (
      !isDashboardFocused ||
      !appIsActive ||
      location ||
      initialLocationAttemptedRef.current
    ) {
      return;
    }

    initialLocationAttemptedRef.current = true;
    let cancelled = false;

    const seedInitialLocation = async () => {
      const permission = await Location.getForegroundPermissionsAsync();

      if (!permission.granted) {
        initialLocationAttemptedRef.current = false;
        return;
      }

      const fix = await requestRunnerCurrentLocation();

      if (cancelled || !mountedRef.current) return;

      setLocation(fix);

      if (!initialMapCenterSetRef.current) {
        initialMapCenterSetRef.current = true;
        setCameraFollowing(true);
        setMapRecenterRequestId((current) => current + 1);
      }

      void updateCurrentLocationName({
        latitude: fix.latitude,
        longitude: fix.longitude,
      });
    };

    void seedInitialLocation().catch(() => {
      // Keep the default camera if location is unavailable. A later Home
      // focus can retry after the user grants permission or enables GPS.
      initialLocationAttemptedRef.current = false;
    });

    return () => {
      cancelled = true;

      if (!initialMapCenterSetRef.current) {
        initialLocationAttemptedRef.current = false;
      }
    };
  }, [
    isDashboardFocused,
    appIsActive,
    location,
    updateCurrentLocationName,
  ]);

  const requestCurrentLocation = useCallback(async () => {
    const fix = await requestRunnerCurrentLocation();

    const coords: Coordinates = {
      latitude: fix.latitude,
      longitude: fix.longitude,
    };

    if (mountedRef.current) {
      setLocation(fix);

      if (!initialMapCenterSetRef.current) {
        initialMapCenterSetRef.current = true;
        setCameraFollowing(true);
      }

      void updateCurrentLocationName(coords);
    }

    return {
      coords,
      position: fix,
    };
  }, [updateCurrentLocationName]);

  const locateMe = useCallback(async () => {
    if (locationBusy || signingOut) return;

    setLocationBusy(true);
    setError("");

    try {
      await requestCurrentLocation();
      setCameraFollowing(true);
      setMapRecenterRequestId((current) => current + 1);
    } catch (cause) {
      if (mountedRef.current) {
        setError(
          cause instanceof Error
            ? cause.message
            : "Your location could not be detected.",
        );
      }
    } finally {
      if (mountedRef.current) {
        setLocationBusy(false);
      }
    }
  }, [
    locationBusy,
    signingOut,
    requestCurrentLocation,
  ]);

  const reportNavigationIssue = useCallback(async (
    category: RunnerNavigationReportCategory,
  ) => {
    const currentLocation = locationRef.current;
    if (!currentLocation) {
      throw new Error("Your current location is not available yet.");
    }

    await createRunnerNavigationReport({
      category,
      latitude: currentLocation.latitude,
      longitude: currentLocation.longitude,
      jobId: activeJobIsTrackable ? activeJob?.id ?? null : null,
    });

    Alert.alert(
      "Road report sent",
      "Nearby active SaMi navigators will see this report for the next 30 minutes.",
    );
  }, [activeJob?.id, activeJobIsTrackable]);

  const shouldPollNavigationReports = Boolean(
    appIsActive &&
      navigationActive &&
      activeJobIsTrackable &&
      activeRouteTarget &&
      !signingOut,
  );

  useEffect(() => {
    if (!shouldPollNavigationReports) {
      setNearbyNavigationReports([]);
      return;
    }

    let disposed = false;
    let inFlight = false;

    const refreshReports = async () => {
      const currentLocation = locationRef.current;
      if (disposed || inFlight || !currentLocation) return;
      inFlight = true;

      try {
        const reports = await getRunnerNavigationReports({
          latitude: currentLocation.latitude,
          longitude: currentLocation.longitude,
        });
        if (!disposed) setNearbyNavigationReports(reports);
      } catch {
        // Preserve the most recently loaded reports during brief network loss.
      } finally {
        inFlight = false;
      }
    };

    void refreshReports();
    const timer = setInterval(() => void refreshReports(), 20000);

    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [shouldPollNavigationReports, activeJob?.id]);
  /* ------------------------------------------------------------------ */
  /* AVAILABILITY                                                        */
  /* ------------------------------------------------------------------ */

  const toggleAvailability = useCallback(async () => {
    if (
      !runner ||
      availabilityBusy ||
      !authorized ||
      signingOut
    ) {
      return;
    }

   if (activeJob) {
  setError(
    "Complete your active errand before changing availability.",
  );
  return;
}

    setAvailabilityBusy(true);
    setError("");

    try {
      let locationForAvailability: Parameters<
        typeof setRunnerAvailability
      >[1] = undefined;

      if (!isOnline) {
        const backgroundPermission =
          await Location.getBackgroundPermissionsAsync();

        if (!backgroundPermission.granted) {
          const continueToSettings = await new Promise<boolean>((resolve) => {
            Alert.alert(
              "Allow background location",
              "While you are online or completing an accepted errand, SaMi Runner needs to keep sharing your location when you switch apps or lock your phone. Android may open Settings so you can choose Allow all the time. Tracking stops when you go offline or finish the errand.",
              [
                {
                  text: "Not now",
                  style: "cancel",
                  onPress: () => resolve(false),
                },
                {
                  text: "Continue",
                  onPress: () => resolve(true),
                },
              ],
              {
                cancelable: true,
                onDismiss: () => resolve(false),
              },
            );
          });

          if (!continueToSettings) return;
        }

        await requestRunnerLocationPermissions();

        const result = await requestCurrentLocation();

        locationForAvailability = {
          latitude: result.coords.latitude,
          longitude: result.coords.longitude,
          accuracy: result.position.horizontalAccuracyMeters,
          heading: result.position.bearing,
          speed: result.position.speedMetersPerSecond,
        };
      }

      // The server writes online status and the initial presence location
      // in one transaction. Do not call the trip-only location endpoint first.
      const result = await setRunnerAvailability(
        !isOnline,
        locationForAvailability,
      );

      if (!mountedRef.current) return;

      setRunner((current) =>
        current
          ? {
              ...current,
              availability: result.availability,
            }
          : current,
      );

      setCameraFollowing(!isOnline);

      if (isOnline) {
        await stopRunnerLocationTracking();
      } else {
        setMapRecenterRequestId((current) => current + 1);

        try {
          await startRunnerLocationTracking();
        } catch (trackingCause) {
          // Do not leave a Runner marked online without a functioning live
          // location stream. Best-effort server rollback, then surface error.
          const rollback = await setRunnerAvailability(false).catch(
            () => null,
          );

          if (rollback?.availability) {
            setRunner((current) =>
              current
                ? {
                    ...current,
                    availability: rollback.availability,
                  }
                : current,
            );
          }

          throw trackingCause;
        }
      }

      if (!isOnline) {
        await loadDashboard(true);
      }
    } catch (cause) {
      if (!mountedRef.current) return;

      const message =
        cause instanceof Error
          ? cause.message
          : "Availability could not be updated.";

      if (isSessionError(message)) {
        goToSignedOut();
        return;
      }

      setError(message);
    } finally {
      if (mountedRef.current) {
        setAvailabilityBusy(false);
      }
    }
  }, [
    runner,
    availabilityBusy,
    authorized,
    signingOut,
    activeJob,
    isOnline,
    requestCurrentLocation,
    loadDashboard,
    goToSignedOut,
  ]);

  /* ------------------------------------------------------------------ */
  /* ERRAND ACTIONS                                                      */
  /* ------------------------------------------------------------------ */

  const acceptJob = useCallback(
    async (job: RunnerJob) => {
      if (
        !authorized ||
        !isOnline ||
        jobBusyId ||
        signingOut
      ) {
        return;
      }

      setJobBusyId(job.id);
      setError("");

      try {
        await acceptRunnerJob(job.id);

        void publishRunnerLocationNow().catch((cause) => {
          console.warn(
            "[SaMi Runner] Immediate accepted-job location publish failed.",
            cause instanceof Error ? cause.message : "Unknown location error.",
          );
        });

        if (!mountedRef.current) return;

        await loadDashboard(true);
      } catch (cause) {
        if (!mountedRef.current) return;

        const message =
          cause instanceof Error
            ? cause.message
            : "This errand could not be accepted.";

        if (isSessionError(message)) {
          goToSignedOut();
          return;
        }

        setError(message);
      } finally {
        if (mountedRef.current) {
          setJobBusyId("");
        }
      }
    },
    [
      authorized,
      isOnline,
      jobBusyId,
      signingOut,
      loadDashboard,
      goToSignedOut,
    ],
  );

  const acceptIncomingErrand = useCallback(async () => {
    if (
      !incomingErrand ||
      incomingErrandBusy ||
      !authorized ||
      !isOnline ||
      signingOut
    ) {
      return;
    }

    setIncomingErrandBusy("accept");
    setIncomingErrandError("");

    try {
      await acceptRunnerJob(incomingErrand.id);

      void publishRunnerLocationNow().catch((cause) => {
        console.warn(
          "[SaMi Runner] Immediate accepted-job location publish failed.",
          cause instanceof Error ? cause.message : "Unknown location error.",
        );
      });

      if (!mountedRef.current) return;

      await loadDashboard(true);
    } catch (cause) {
      if (!mountedRef.current) return;

      const message =
        cause instanceof Error
          ? cause.message
          : "This errand could not be accepted.";

      if (isSessionError(message)) {
        goToSignedOut();
        return;
      }

      setIncomingErrandError(message);
    } finally {
      if (mountedRef.current) {
        setIncomingErrandBusy(null);
      }
    }
  }, [
    incomingErrand,
    incomingErrandBusy,
    authorized,
    isOnline,
    signingOut,
    loadDashboard,
    goToSignedOut,
  ]);

  const declineIncomingErrand = useCallback(async () => {
    if (
      !incomingErrand ||
      incomingErrandBusy ||
      signingOut
    ) {
      return;
    }

    setIncomingErrandBusy("decline");
    setIncomingErrandError("");

    try {
      await declineRunnerJob(incomingErrand.id);

      if (!mountedRef.current) return;

      syncIncomingErrand(null);
    } catch (cause) {
      if (!mountedRef.current) return;

      const message =
        cause instanceof Error
          ? cause.message
          : "This errand could not be declined.";

      if (isSessionError(message)) {
        goToSignedOut();
        return;
      }

      setIncomingErrandError(message);
    } finally {
      if (mountedRef.current) {
        setIncomingErrandBusy(null);
      }
    }
  }, [
    incomingErrand,
    incomingErrandBusy,
    signingOut,
    goToSignedOut,
  ]);

  const advanceJob = useCallback(
    async (job: RunnerJob) => {
      if (jobBusyId || signingOut) return;

      const action =
        job.status === "accepted"
          ? "start"
          : job.status === "in_progress"
            ? "submit_completion"
            : null;

      if (!action) return;

      setJobBusyId(job.id);
      setError("");

      try {
        await updateRunnerJobStatus(job.id, action);

        if (!mountedRef.current) return;

        await loadDashboard(true);
      } catch (cause) {
        if (!mountedRef.current) return;

        const message =
          cause instanceof Error
            ? cause.message
            : "The errand status could not be updated.";

        if (isSessionError(message)) {
          goToSignedOut();
          return;
        }

        setError(message);
      } finally {
        if (mountedRef.current) {
          setJobBusyId("");
        }
      }
    },
    [
      jobBusyId,
      signingOut,
      loadDashboard,
      goToSignedOut,
    ],
  );

  /* ------------------------------------------------------------------ */
  /* SIGN OUT                                                            */
  /* ------------------------------------------------------------------ */

  const signOut = useCallback(() => {
    if (signingOut || logoutInFlightRef.current) return;

    Alert.alert(
      "Sign out",
      "Are you sure you want to sign out of SaMi Runner?",
      [
        {
          text: "Cancel",
          style: "cancel",
        },
        {
          text: "Sign out",
          style: "destructive",
          onPress: async () => {
            if (logoutInFlightRef.current) return;

            logoutInFlightRef.current = true;
            setSigningOut(true);

            try {
              await stopRunnerLocationTracking().catch(() => undefined);
              await unregisterRunnerPushToken().catch(() => undefined);

              const voipRegistration = getNativeVoipRegistration();
              if (voipRegistration.token) {
                await apiRequest("/api/notifications/voip-devices", {
                  method: "POST",
                  body: {
                    action: "unregister",
                    token: voipRegistration.token,
                    environment: voipRegistration.environment,
                  },
                }).catch(() => undefined);
              }

              await clearRunnerSession({
                voipPushToken: voipRegistration.token || undefined,
                voipEnvironment: voipRegistration.environment,
              });
            } finally {
              if (mountedRef.current) {
                router.dismissAll();

                router.replace({
                  pathname: "/",
                  params: { signedOut: "1" },
                });
              }
            }
          },
        },
      ],
    );
  }, [signingOut]);

  /* ------------------------------------------------------------------ */
  /* DERIVED DASHBOARD STATE                                             */
  /* ------------------------------------------------------------------ */

 const dashboardState = !runner
  ? loading
    ? "loading"
    : "error"
  : restricted
    ? "restricted"
    : !authorized
      ? "unverified"
      : activeJob
        ? "active"
        : jobs.offers.length > 0
          ? "offers"
          : isOnline
            ? "searching"
            : "offline";

  const greetingName =
    runner?.fullName?.trim().split(/\s+/)[0] || "Runner";

  const locationAccuracyLabel =
    location?.horizontalAccuracyMeters != null
      ? `±${Math.round(location.horizontalAccuracyMeters)} m`
      : "Waiting for GPS";

  const locationQualityLabel = location?.enhanced
    ? "Map matched"
    : location
      ? "GPS location"
      : "Locating";

  const canAcceptOffers =
    authorized && isOnline && !jobBusyId && !signingOut;

  const openDashboardSection = useCallback(
    (section: RunnerDashboardSection) => {
      if (section === "settings") {
        router.push("/(app)/settings" as never);
        return;
      }

      if (section === "notifications") {
        router.push("/(app)/notifications" as never);
        return;
      }

      router.push({
        pathname: "/(app)/runner-section",
        params: { section },
      } as never);
    },
    [],
  );

  return {
    isDashboardFocused,
    colors,
    mode,
    insets,
    appIsActive,
    runner,
    jobs,

    incomingErrand,
    incomingRouteTarget,
    showIncomingErrand,
    incomingErrandBusy,
    incomingErrandError,
    acceptIncomingErrand,
    declineIncomingErrand,

    loading,
    refreshing,
    availabilityBusy,
    jobBusyId,
    locationBusy,
    signingOut,
    workspaceExpanded,
    runnerMenuOpen,
    setRunnerMenuOpen,
    setWorkspaceExpanded,
    error,
    setError,
    mapError,
    setMapError,
    mapReady,
    setMapReady,
    mapRenderRevision,
    mapCameraRef,
    rememberMapCamera,
    cameraFollowing,
    setCameraFollowing,
    mapRecenterRequestId,
    setMapRecenterRequestId,
    mapOverviewRequestId,
    setMapOverviewRequestId,
    northUp,
    setNorthUp,
    routePreference,
    setRoutePreference,
    nearbyNavigationReports,
    reportNavigationIssue,
    location,
    currentLocationName,
    navigationMode,
    setNavigationMode,
    navigationCameraState,
    setNavigationCameraState,
    routeState,
    setRouteState,
    voiceInstruction,
    setVoiceInstruction,
    voiceGuidanceMuted,
    setVoiceGuidanceMuted,

    activeJob,
    activeJobIsTrackable,
    approved,
    restricted,
    isOnline,
    authorized,
    navigationActive,
    displayCoordinates,
    onlineLabel,
    canChangeAvailability,
    mapStyleURL,
    mapStylePreset,
    activeRouteTarget,
    activeJobNeedsRoute,
    routeCoordinatesMissing,
    routeProfile,
    routeInstruction,
    routeSecondaryInstruction,
    nextManeuverDistance,
    routeRemainingDistance,
    routeRemainingTime,
    routePanelStatusText,
    mapScreenActive,
    shouldTrackRunnerLocation,
    canAcceptOffers,
    dashboardState,
    greetingName,
    locationAccuracyLabel,
    locationQualityLabel,
        // Compass — independent of GPS course. Feeds the native
    // location controller's fallback bearing when the puck
    // would otherwise freeze at rest.
    userCompassHeading: compassHeading?.heading ?? 0,
    hasUserCompassHeading: compassHeading != null,
    userCompassCalibration: compassHeading?.calibration ?? -1,
    userCompassTimestamp: compassHeading?.timestamp ?? 0,
    goToSignedOut,
    goToProfile,
    goToApplicationStatus,
    loadDashboard,
    updateCurrentLocationName,
    requestCurrentLocation,
    locateMe,
    toggleAvailability,
    acceptJob,
    advanceJob,
    signOut,
    openDashboardSection,
  };
}