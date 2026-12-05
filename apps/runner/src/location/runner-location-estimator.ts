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

export function createRunnerLocationEstimator() {
  let filteredSpeed: number | null = null;
  let lastSpeedTimestamp: number | null = null;

  let stationary = false;
  let stationarySamples = 0;
  let movingSamples = 0;

  let lastStableBearing: number | null = null;
  let lastBearingTimestamp: number | null = null;

  function reset(): void {
    filteredSpeed = null;
    lastSpeedTimestamp = null;

    stationary = false;
    stationarySamples = 0;
    movingSamples = 0;

    lastStableBearing = null;
    lastBearingTimestamp = null;
  }

  function estimate(
    fix: RunnerLocationFix,
  ): RunnerLocationFix {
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