
import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

import { createRunnerLocationEstimator } from "./runner-location-estimator";
import {
  isRunnerDeviceRotating,
  subscribeToRunnerMotion,
} from "./runner-motion-service";

import {
  getRunnerSession,
  publishRunnerLocation,
} from "@/api";

/**
 * One location pipeline for SaMi Runner.
 *
 * GPS remains the absolute position source.
 * IMU samples feed the GPS-anchored location estimator.
 * Compass heading remains supplementary.
 *
 * Mapbox consumes the resulting fixes through SaMi's
 * custom LocationProvider. It must not start another GPS provider.
 */
export const RUNNER_LOCATION_TASK =
  "sami-runner-live-location-v1";

const TRACKING_ENABLED_KEY =
  "sami_runner_location_tracking_enabled";

const MIN_PUBLISH_INTERVAL_MS = 5_000;
const MIN_PUBLISH_DISTANCE_METERS = 10;
const MAX_CACHED_FIX_AGE_MS = 15_000;

export type RunnerLocationFix = {
  latitude: number;
  longitude: number;

  bearing: number | null;

  compassHeading?: number | null;
  compassCalibration?: number | null;
  compassTimestamp?: number | null;

  speedMetersPerSecond: number | null;
  horizontalAccuracyMeters: number | null;

  timestamp: number;
  enhanced: false;
};

type RunnerCompassFix = {
  compassHeading: number | null;
  compassCalibration: number | null;
  compassTimestamp: number | null;
};

type LocationTaskPayload = {
  locations?: Location.LocationObject[];
};

type LocationListener = (
  fix: RunnerLocationFix,
) => void;

const listeners = new Set<LocationListener>();

let latestFix: RunnerLocationFix | null = null;

const locationEstimator =
  createRunnerLocationEstimator(
    Date.now,
    Platform.OS === "android",
  );

let latestCompassFix: RunnerCompassFix = {
  compassHeading: null,
  compassCalibration: null,
  compassTimestamp: null,
};

let headingSubscription:
  | Location.LocationSubscription
  | null = null;

let headingStartInFlight: Promise<void> | null = null;

// Foreground IMU subscription.
// The motion service owns the sensor listener.
// This service forwards samples to the location estimator.
let motionUnsubscribe: (() => void) | null = null;

let lastPublishedAt = 0;

let lastPublishedCoordinates: {
  latitude: number;
  longitude: number;
} | null = null;

let startInFlight: Promise<void> | null = null;
let stopInFlight: Promise<void> | null = null;

function finiteOrNull(
  value: number | null | undefined,
): number | null {
  return (
    typeof value === "number" &&
    Number.isFinite(value)
  )
    ? value
    : null;
}

/**
 * Connects the DeviceMotion stream to the GPS estimator.
 *
 * Safe to call more than once.
 */
function startRunnerMotionInput(): void {
  if (motionUnsubscribe) return;

  motionUnsubscribe = subscribeToRunnerMotion(
    (sample) => {
      locationEstimator.addMotionSample(sample);
    },
  );
}

/**
 * Disconnects the estimator from the motion stream.
 */
function stopRunnerMotionInput(): void {
  motionUnsubscribe?.();
  motionUnsubscribe = null;
}

function normalizeLocation(
  location: Location.LocationObject,
): RunnerLocationFix | null {
  const {
    latitude,
    longitude,
    heading,
    speed,
    accuracy,
  } = location.coords;

  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180
  ) {
    return null;
  }

  if (
    !Number.isFinite(location.timestamp) ||
    location.timestamp <= 0
  ) {
    return null;
  }

  const normalizedHeading = finiteOrNull(heading);
  const normalizedSpeed = finiteOrNull(speed);
  const normalizedAccuracy = finiteOrNull(accuracy);

  return {
    latitude,
    longitude,

    bearing:
      normalizedHeading !== null &&
      normalizedHeading >= 0 &&
      normalizedHeading < 360
        ? normalizedHeading
        : null,

    ...latestCompassFix,

    speedMetersPerSecond:
      normalizedSpeed !== null &&
      normalizedSpeed >= 0
        ? normalizedSpeed
        : null,

    horizontalAccuracyMeters:
      normalizedAccuracy !== null &&
      normalizedAccuracy >= 0
        ? normalizedAccuracy
        : null,

    timestamp: location.timestamp,

    enhanced: false,
  };
}

function distanceBetweenMeters(
  first: {
    latitude: number;
    longitude: number;
  },
  second: {
    latitude: number;
    longitude: number;
  },
): number {
  const earthRadius = 6_371_000;

  const radians = (value: number) =>
    (value * Math.PI) / 180;

  const latitudeDelta = radians(
    second.latitude - first.latitude,
  );

  const longitudeDelta = radians(
    second.longitude - first.longitude,
  );

  const a =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(radians(first.latitude)) *
      Math.cos(radians(second.latitude)) *
      Math.sin(longitudeDelta / 2) ** 2;

  return (
    earthRadius *
    2 *
    Math.atan2(
      Math.sqrt(a),
      Math.sqrt(1 - a),
    )
  );
}

function emitFix(
  fix: RunnerLocationFix,
): void {
  latestFix = fix;

  for (const listener of listeners) {
    try {
      listener(fix);
    } catch {
      // A screen listener must not interrupt
      // background location processing.
    }
  }
}

/**
 * Receives independent device compass updates.
 *
 * Prefer true north when available.
 * Fall back to magnetic north when true heading is unavailable.
 */
function emitCompassHeading(
  heading: Location.LocationHeadingObject,
): void {
  if (isRunnerDeviceRotating()) {
    latestCompassFix = {
      compassHeading: null,
      compassCalibration: null,
      compassTimestamp: null,
    };

    if (latestFix) {
      emitFix({
        ...latestFix,
        ...latestCompassFix,
      });
    }

    return;
  }

  const trueHeading = finiteOrNull(
    heading.trueHeading,
  );

  const magneticHeading = finiteOrNull(
    heading.magHeading,
  );

  const validTrueHeading =
    trueHeading !== null &&
    trueHeading >= 0 &&
    trueHeading < 360;

  const validMagneticHeading =
    magneticHeading !== null &&
    magneticHeading >= 0 &&
    magneticHeading < 360;

  const compassHeading = validTrueHeading
    ? trueHeading
    : validMagneticHeading
      ? magneticHeading
      : null;

  if (compassHeading === null) return;

  latestCompassFix = {
    compassHeading,
    compassCalibration: finiteOrNull(
      heading.accuracy,
    ),
    compassTimestamp: Date.now(),
  };

  if (latestFix) {
    emitFix({
      ...latestFix,
      ...latestCompassFix,
    });
  }
}

function shouldPublish(
  fix: RunnerLocationFix,
): boolean {
  const now = Date.now();
  const elapsed = now - lastPublishedAt;

  const movedMeters = lastPublishedCoordinates
    ? distanceBetweenMeters(
        lastPublishedCoordinates,
        fix,
      )
    : Number.POSITIVE_INFINITY;

  if (
    elapsed < MIN_PUBLISH_INTERVAL_MS &&
    movedMeters < MIN_PUBLISH_DISTANCE_METERS
  ) {
    return false;
  }

  lastPublishedAt = now;

  lastPublishedCoordinates = {
    latitude: fix.latitude,
    longitude: fix.longitude,
  };

  return true;
}

async function handleLocationTask(
  payload: LocationTaskPayload,
): Promise<void> {
  const locations = payload.locations;

  if (
    !Array.isArray(locations) ||
    locations.length === 0
  ) {
    return;
  }

  let trackingEnabled = false;

  try {
    trackingEnabled =
      (
        await SecureStore.getItemAsync(
          TRACKING_ENABLED_KEY,
        )
      ) === "1";
  } catch {
    return;
  }

  if (!trackingEnabled) return;

  const latestLocation =
    locations[locations.length - 1];

  const rawFix = normalizeLocation(
    latestLocation,
  );

  if (!rawFix) return;

  // GPS fixes are corrected using the available IMU samples.
  const estimatedFix =
    locationEstimator.estimate(rawFix);

  if (!estimatedFix) return;

  emitFix(estimatedFix);

  // Preserve raw GPS publishing behaviour.
  // The backend continues receiving actual GPS measurements.
  if (!shouldPublish(rawFix)) return;

  try {
    const session = await getRunnerSession();

    if (!session) return;

    await publishRunnerLocation({
      latitude: rawFix.latitude,
      longitude: rawFix.longitude,
      accuracy: rawFix.horizontalAccuracyMeters,
      heading: rawFix.bearing,
      speed: rawFix.speedMetersPerSecond,
    });
  } catch {
    // Retry on the next qualifying GPS update.
  }
}

// Must remain at module scope for Expo's background runtime.
if (!TaskManager.isTaskDefined(RUNNER_LOCATION_TASK)) {
  TaskManager.defineTask(
    RUNNER_LOCATION_TASK,
    async ({ data, error }) => {
      if (
        error ||
        !data ||
        typeof data !== "object"
      ) {
        return;
      }

      await handleLocationTask(
        data as LocationTaskPayload,
      );
    },
  );
}

export function subscribeToRunnerLocation(
  listener: LocationListener,
): () => void {
  listeners.add(listener);

  if (latestFix) {
    listener(latestFix);
  }

  return () => {
    listeners.delete(listener);
  };
}

/**
 * Starts the independent foreground compass stream.
 */
async function startRunnerCompassTracking(): Promise<void> {
  if (headingSubscription) return;

  if (headingStartInFlight) {
    return headingStartInFlight;
  }

  const starting = (async () => {
    try {
      headingSubscription =
        await Location.watchHeadingAsync(
          emitCompassHeading,
          () => {
            // GPS and IMU continue independently.
          },
        );
    } catch {
      headingSubscription = null;
    }
  })();

  headingStartInFlight = starting;

  try {
    await starting;
  } finally {
    if (headingStartInFlight === starting) {
      headingStartInFlight = null;
    }
  }
}

/**
 * Stops compass tracking and clears stale compass information.
 */
async function stopRunnerCompassTracking(): Promise<void> {
  if (headingStartInFlight) {
    await headingStartInFlight;
  }

  headingSubscription?.remove();
  headingSubscription = null;

  latestCompassFix = {
    compassHeading: null,
    compassCalibration: null,
    compassTimestamp: null,
  };

  if (latestFix) {
    emitFix({
      ...latestFix,
      ...latestCompassFix,
    });
  }
}

export async function requestRunnerCurrentLocation(): Promise<RunnerLocationFix> {
  if (
    latestFix &&
    Date.now() - latestFix.timestamp <=
      MAX_CACHED_FIX_AGE_MS
  ) {
    return latestFix;
  }

  const foreground =
    await Location.getForegroundPermissionsAsync();

  const permission = foreground.granted
    ? foreground
    : await Location.requestForegroundPermissionsAsync();

  if (!permission.granted) {
    throw new Error(
      "SaMi Runner needs location permission to centre the map on your current position.",
    );
  }

  const position =
    await Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.BestForNavigation,
      mayShowUserSettingsDialog: true,
    });

  const rawFix = normalizeLocation(position);

  if (!rawFix) {
    throw new Error(
      "Your device returned an invalid location. Try again.",
    );
  }

  const fix = locationEstimator.estimate(rawFix);

  if (!fix) {
    const cachedFixAge = latestFix
      ? Date.now() - latestFix.timestamp
      : Number.POSITIVE_INFINITY;

    if (
      latestFix &&
      cachedFixAge >= 0 &&
      cachedFixAge <= MAX_CACHED_FIX_AGE_MS
    ) {
      return latestFix;
    }

    throw new Error(
      "Your GPS fix is inaccurate or inconsistent with the previous position. Move to a clearer area and try again.",
    );
  }

  emitFix(fix);

  return fix;
}

/**
 * Publishes a current GPS fix immediately after an errand is accepted.
 * The continuous background task remains responsible for subsequent updates.
 */
export async function publishRunnerLocationNow(): Promise<void> {
  await startRunnerLocationTracking();

  const fix = await requestRunnerCurrentLocation();

  await publishRunnerLocation({
    latitude: fix.latitude,
    longitude: fix.longitude,
    accuracy: fix.horizontalAccuracyMeters,
    heading: fix.bearing,
    speed: fix.speedMetersPerSecond,
  });

  // Keep the background publisher's distance/time gate in sync with this
  // explicit first accepted-job update.
  lastPublishedAt = Date.now();
  lastPublishedCoordinates = {
    latitude: fix.latitude,
    longitude: fix.longitude,
  };
}

/**
 * Requests foreground and background location permissions.
 */
export async function requestRunnerLocationPermissions(): Promise<void> {
  const currentForeground =
    await Location.getForegroundPermissionsAsync();

  const foreground = currentForeground.granted
    ? currentForeground
    : await Location.requestForegroundPermissionsAsync();

  if (!foreground.granted) {
    throw new Error(
      "Location while using SaMi Runner is required before you can go online.",
    );
  }

  const currentBackground =
    await Location.getBackgroundPermissionsAsync();

  const background = currentBackground.granted
    ? currentBackground
    : await Location.requestBackgroundPermissionsAsync();

  if (!background.granted) {
    throw new Error(
      "Allow SaMi Runner to access location all the time so customer progress can continue when you switch apps or lock your phone.",
    );
  }

  if (!(await Location.hasServicesEnabledAsync())) {
    throw new Error(
      "Turn on your device's Location Services to go online.",
    );
  }
}

/**
 * Starts the single Expo GPS location stream.
 *
 * Connects the foreground IMU stream to the estimator,
 * then starts compass tracking.
 */
export async function startRunnerLocationTracking(): Promise<void> {
  if (startInFlight) return startInFlight;

  if (stopInFlight) {
    await stopInFlight;
  }

  if (startInFlight) return startInFlight;

  startInFlight = (async () => {
    const foreground =
      await Location.getForegroundPermissionsAsync();

    const background =
      await Location.getBackgroundPermissionsAsync();

    if (
      !foreground.granted ||
      !background.granted
    ) {
      throw new Error(
        "Enable foreground and background location permissions in SaMi Runner settings to resume live tracking.",
      );
    }

    if (!(await Location.hasServicesEnabledAsync())) {
      throw new Error(
        "Turn on your device's Location Services to resume live tracking.",
      );
    }

    await SecureStore.setItemAsync(
      TRACKING_ENABLED_KEY,
      "1",
    );

    try {
      const alreadyStarted =
        await Location.hasStartedLocationUpdatesAsync(
          RUNNER_LOCATION_TASK,
        );

      if (!alreadyStarted) {
        await Location.startLocationUpdatesAsync(
          RUNNER_LOCATION_TASK,
          {
            accuracy: Location.Accuracy.BestForNavigation,
            timeInterval: 1_000,
            distanceInterval: 5,
            deferredUpdatesInterval: 0,
            deferredUpdatesDistance: 0,
            pausesUpdatesAutomatically: false,
            activityType: Location.ActivityType.OtherNavigation,
            showsBackgroundLocationIndicator: true,

            ...(Platform.OS === "android"
              ? {
                  foregroundService: {
                    notificationTitle:
                      "SaMi Runner is sharing your location",
                    notificationBody:
                      "Location sharing stays active while you are online or completing an errand.",
                    notificationColor: "#000535",
                    killServiceOnDestroy: false,
                  },
                }
              : {}),
          },
        );
      }

      // Attach first. The dashboard starts DeviceMotion tracking
      // independently, and its next samples will reach the estimator.
      startRunnerMotionInput();

      // Compass is supplementary and cannot interrupt GPS tracking.
      await startRunnerCompassTracking();
    } catch (error) {
      stopRunnerMotionInput();

      await SecureStore.deleteItemAsync(
        TRACKING_ENABLED_KEY,
      ).catch(() => undefined);

      throw error;
    }
  })();

  try {
    await startInFlight;
  } finally {
    startInFlight = null;
  }
}

export async function stopRunnerLocationTracking(): Promise<void> {
  if (stopInFlight) return stopInFlight;

  if (startInFlight) {
    await startInFlight.catch(() => undefined);
  }

  if (stopInFlight) return stopInFlight;

  stopInFlight = (async () => {
    // Disconnect sensor input before resetting estimator state.
    stopRunnerMotionInput();

    await stopRunnerCompassTracking();

    await SecureStore.deleteItemAsync(
      TRACKING_ENABLED_KEY,
    ).catch(() => undefined);

    try {
      const started =
        await Location.hasStartedLocationUpdatesAsync(
          RUNNER_LOCATION_TASK,
        );

      if (started) {
        await Location.stopLocationUpdatesAsync(
          RUNNER_LOCATION_TASK,
        );
      }
    } finally {
      latestFix = null;

      lastPublishedAt = 0;
      lastPublishedCoordinates = null;

      locationEstimator.reset();
    }
  })();

  try {
    await stopInFlight;
  } finally {
    stopInFlight = null;
  }
}

export async function isRunnerLocationTrackingActive(): Promise<boolean> {
  try {
    return await Location.hasStartedLocationUpdatesAsync(
      RUNNER_LOCATION_TASK,
    );
  } catch {
    return false;
  }
}
