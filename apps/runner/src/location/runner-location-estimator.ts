
import type { RunnerLocationFix } from "./runner-location-service";

const STATIONARY_ENTER_SPEED_MPS = 0.5;
const MOVING_EXIT_SPEED_MPS = 0.9;

const STATIONARY_CONFIRMATION_SAMPLES = 2;
const MOVING_CONFIRMATION_SAMPLES = 2;

const SPEED_SMOOTHING_TIME_CONSTANT_MS = 1_800;
const MAX_SPEED_HOLD_AGE_MS = 5_000;

const MIN_COURSE_SPEED_MPS = 1.5;
const MAX_COURSE_ACCURACY_METERS = 45;
const MAX_COURSE_AGE_MS = 10_000;

// Position integrity limits.
const MAX_POSITION_ACCURACY_METERS = 45;
const MAX_POSITION_FIX_AGE_MS = 15_000;
const MAX_FUTURE_FIX_CLOCK_SKEW_MS = 5_000;
const MAX_POSITION_SMOOTHING_GAP_MS = 6_000;

const POSITION_SMOOTHING_MIN_ALPHA = 0.82;
const POSITION_SMOOTHING_MAX_ALPHA = 0.98;
const MAX_PLAUSIBLE_SPEED_MPS = 45;
const MIN_PLAUSIBLE_SPEED_MPS = 4.5;
const SPEED_ALLOWANCE_MPS = 8;

const POSITION_JUMP_BASE_ALLOWANCE_METERS = 20;
const MIN_POSITION_ACCURACY_ALLOWANCE_METERS = 10;
const MAX_POSITION_ACCURACY_ALLOWANCE_METERS = 25;

type AcceptedPosition = {
  latitude: number;
  longitude: number;
  timestamp: number;
  horizontalAccuracyMeters: number | null;
  speedMetersPerSecond: number | null;
};

type SmoothedPosition = {
  latitude: number;
  longitude: number;
  timestamp: number;
};

function normalizeBearing(value: number): number {
  return ((value % 360) + 360) % 360;
}

function isValidBearing(
  value: number | null,
): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value < 360
  );
}

function isValidSpeed(
  value: number | null,
): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0
  );
}

function isValidCoordinate(
  latitude: number,
  longitude: number,
): boolean {
  return (
    Number.isFinite(latitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    Number.isFinite(longitude) &&
    longitude >= -180 &&
    longitude <= 180
  );
}

function isAcceptableAccuracy(
  accuracy: number | null,
): boolean {
  return (
    accuracy === null ||
    (
      Number.isFinite(accuracy) &&
      accuracy >= 0 &&
      accuracy <= MAX_POSITION_ACCURACY_METERS
    )
  );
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

  const toRadians = (value: number) =>
    (value * Math.PI) / 180;

  const latitudeDelta = toRadians(
    second.latitude - first.latitude,
  );

  const longitudeDelta = toRadians(
    second.longitude - first.longitude,
  );

  const firstLatitude = toRadians(first.latitude);
  const secondLatitude = toRadians(second.latitude);

  const haversine =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(firstLatitude) *
      Math.cos(secondLatitude) *
      Math.sin(longitudeDelta / 2) ** 2;

  const safeHaversine = Math.min(
    1,
    Math.max(0, haversine),
  );

  return (
    earthRadius *
    2 *
    Math.atan2(
      Math.sqrt(safeHaversine),
      Math.sqrt(1 - safeHaversine),
    )
  );
}

export function createRunnerLocationEstimator(
  now: () => number = Date.now,
) {
  let filteredSpeed: number | null = null;
  let lastSpeedTimestamp: number | null = null;

  let stationary = false;
  let stationarySamples = 0;
  let movingSamples = 0;

  let lastStableBearing: number | null = null;
  let lastBearingTimestamp: number | null = null;

  let lastAcceptedPosition: AcceptedPosition | null = null;
  let smoothedPosition: SmoothedPosition | null = null;
  function reset(): void {
    filteredSpeed = null;
    lastSpeedTimestamp = null;

    stationary = false;
    stationarySamples = 0;
    movingSamples = 0;

    lastStableBearing = null;
    lastBearingTimestamp = null;

    lastAcceptedPosition = null;
    smoothedPosition = null;
  }

  /**
   * Rejects invalid, inaccurate, stale and physically implausible fixes.
   *
   * This stage validates coordinates but does not smooth them.
   */
  function acceptPosition(
    fix: RunnerLocationFix,
  ): boolean {
    if (
      !isValidCoordinate(
        fix.latitude,
        fix.longitude,
      )
    ) {
      return false;
    }

    if (
      !Number.isFinite(fix.timestamp) ||
      fix.timestamp <= 0
    ) {
      return false;
    }
        const fixAgeMilliseconds = now() - fix.timestamp;

    if (
      !Number.isFinite(fixAgeMilliseconds) ||
      fixAgeMilliseconds > MAX_POSITION_FIX_AGE_MS ||
      fixAgeMilliseconds < -MAX_FUTURE_FIX_CLOCK_SKEW_MS
    ) {
      return false;
    }
    if (
      !isAcceptableAccuracy(
        fix.horizontalAccuracyMeters,
      )
    ) {
      return false;
    }

    const previous = lastAcceptedPosition;

    if (previous) {
      const elapsedMilliseconds =
        fix.timestamp - previous.timestamp;

      // Reject duplicate and out-of-order GPS timestamps.
      if (
        !Number.isFinite(elapsedMilliseconds) ||
        elapsedMilliseconds <= 0
      ) {
        return false;
      }

      const elapsedSeconds =
        elapsedMilliseconds / 1_000;

      const previousSpeed = isValidSpeed(
        previous.speedMetersPerSecond,
      )
        ? previous.speedMetersPerSecond
        : filteredSpeed ?? 0;

      // Use the previous accepted speed, not the incoming
      // speed, so a GPS spike cannot justify its own jump.
      const plausibleSpeed = Math.min(
        MAX_PLAUSIBLE_SPEED_MPS,
        Math.max(
          MIN_PLAUSIBLE_SPEED_MPS,
          previousSpeed + SPEED_ALLOWANCE_MPS,
        ),
      );

      const currentAccuracy =
        fix.horizontalAccuracyMeters ?? 10;

      const previousAccuracy =
        previous.horizontalAccuracyMeters ?? 10;

      const accuracyAllowance = Math.min(
        MAX_POSITION_ACCURACY_ALLOWANCE_METERS,
        Math.max(
          MIN_POSITION_ACCURACY_ALLOWANCE_METERS,
          (currentAccuracy + previousAccuracy) / 2,
        ),
      );

      const maximumPlausibleDistance =
        POSITION_JUMP_BASE_ALLOWANCE_METERS +
        plausibleSpeed * elapsedSeconds +
        accuracyAllowance;

      const measuredDistance = distanceBetweenMeters(
        previous,
        fix,
      );

      if (
        !Number.isFinite(measuredDistance) ||
        measuredDistance > maximumPlausibleDistance
      ) {
        return false;
      }
    }

    // Advance the reference position only after acceptance.
    // Rejected fixes must never become the next comparison point.
    lastAcceptedPosition = {
      latitude: fix.latitude,
      longitude: fix.longitude,
      timestamp: fix.timestamp,
      horizontalAccuracyMeters:
        fix.horizontalAccuracyMeters,
      speedMetersPerSecond:
        fix.speedMetersPerSecond,
    };

    return true;
  }
  

  /**
   * Smooths accepted GPS coordinates using an accuracy-adaptive
   * exponential filter.
   *
   * High-confidence GPS receives more weight.
   * Lower-confidence GPS receives more filtering.
   *
   * Long gaps reset the filter to avoid stale-position lag.
   */
  function smoothPosition(
    fix: RunnerLocationFix,
  ): SmoothedPosition {
    const previous = smoothedPosition;

    if (!previous) {
      smoothedPosition = {
        latitude: fix.latitude,
        longitude: fix.longitude,
        timestamp: fix.timestamp,
      };

      return smoothedPosition;
    }

    const elapsed = fix.timestamp - previous.timestamp;

    if (
      !Number.isFinite(elapsed) ||
      elapsed <= 0 ||
      elapsed > MAX_POSITION_SMOOTHING_GAP_MS
    ) {
      smoothedPosition = {
        latitude: fix.latitude,
        longitude: fix.longitude,
        timestamp: fix.timestamp,
      };

      return smoothedPosition;
    }

    const accuracy = fix.horizontalAccuracyMeters ?? 25;

    const smoothingTimeConstant =
      accuracy <= 8
        ? 250
        : accuracy <= 20
          ? 450
          : accuracy <= 35
            ? 700
            : 1_000;

    const rawAlpha =
      1 - Math.exp(-elapsed / smoothingTimeConstant);

    const alpha = Math.min(
      POSITION_SMOOTHING_MAX_ALPHA,
      Math.max(
        POSITION_SMOOTHING_MIN_ALPHA,
        rawAlpha,
      ),
    );

    const longitudeDelta =
      ((fix.longitude - previous.longitude + 540) % 360) - 180;

    const nextPosition: SmoothedPosition = {
      latitude:
        previous.latitude +
        (fix.latitude - previous.latitude) * alpha,

      longitude:
        previous.longitude +
        longitudeDelta * alpha,

      timestamp: fix.timestamp,
    };

    smoothedPosition = nextPosition;

    return nextPosition;
  }


  function estimate(
    fix: RunnerLocationFix,
  ): RunnerLocationFix | null {
  if (!acceptPosition(fix)) {
  return null;
}

const position = smoothPosition(fix);

const timestamp = fix.timestamp;
    const rawSpeed = isValidSpeed(
      fix.speedMetersPerSecond,
    )
      ? fix.speedMetersPerSecond
      : null;

    if (rawSpeed !== null) {
      if (rawSpeed <= STATIONARY_ENTER_SPEED_MPS) {
        stationarySamples += 1;
        movingSamples = 0;

        if (
          stationarySamples >=
          STATIONARY_CONFIRMATION_SAMPLES
        ) {
          stationary = true;
        }
      } else if (rawSpeed >= MOVING_EXIT_SPEED_MPS) {
        movingSamples += 1;
        stationarySamples = 0;

        if (
          movingSamples >=
          MOVING_CONFIRMATION_SAMPLES
        ) {
          stationary = false;
        }
      } else {
        stationarySamples = 0;
        movingSamples = 0;
      }

      const elapsed =
        lastSpeedTimestamp === null
          ? 0
          : timestamp - lastSpeedTimestamp;

      if (stationary) {
        filteredSpeed = 0;
      } else if (
        filteredSpeed === null ||
        elapsed <= 0 ||
        elapsed > 10_000
      ) {
        filteredSpeed = rawSpeed;
      } else {
        const alpha =
          1 -
          Math.exp(
            -elapsed /
              SPEED_SMOOTHING_TIME_CONSTANT_MS,
          );

        filteredSpeed =
          filteredSpeed +
          alpha * (rawSpeed - filteredSpeed);
      }

      lastSpeedTimestamp = timestamp;
    }

    const speedIsFresh =
      lastSpeedTimestamp !== null &&
      timestamp >= lastSpeedTimestamp &&
      timestamp - lastSpeedTimestamp <=
        MAX_SPEED_HOLD_AGE_MS;

    const estimatedSpeed = stationary
      ? 0
      : speedIsFresh
        ? filteredSpeed
        : null;

    const accuracy = fix.horizontalAccuracyMeters;

    const accuracyIsAcceptable =
      accuracy === null ||
      (
        Number.isFinite(accuracy) &&
        accuracy >= 0 &&
        accuracy <= MAX_COURSE_ACCURACY_METERS
      );

    const rawBearing = fix.bearing;

    const courseIsReliable =
      !stationary &&
      rawSpeed !== null &&
      rawSpeed >= MIN_COURSE_SPEED_MPS &&
      accuracyIsAcceptable &&
      isValidBearing(rawBearing);

    if (courseIsReliable && isValidBearing(rawBearing)) {
      lastStableBearing = normalizeBearing(rawBearing);
      lastBearingTimestamp = timestamp;
    }

    const bearingIsFresh =
      lastBearingTimestamp !== null &&
      timestamp >= lastBearingTimestamp &&
      timestamp - lastBearingTimestamp <=
        MAX_COURSE_AGE_MS;

return {
  ...fix,

  latitude: position.latitude,
  longitude: position.longitude,

  speedMetersPerSecond: estimatedSpeed,

  bearing: bearingIsFresh
    ? lastStableBearing
    : null,
};
  }

  return {
    estimate,
    reset,
  };
}
