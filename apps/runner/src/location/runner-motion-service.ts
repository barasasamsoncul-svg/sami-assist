
import { DeviceMotion } from "expo-sensors";

const MOTION_UPDATE_INTERVAL_MS = 50;
const ROTATION_THRESHOLD_DEGREES_PER_SECOND = 25;
const ROTATION_HOLD_MS = 450;
const MAX_MOTION_SAMPLE_AGE_MS = 600;

type MotionSubscription = ReturnType<
  typeof DeviceMotion.addListener
>;

type AxisVector = {
  x: number;
  y: number;
  z: number;
};

type AxisRotation = {
  alpha: number;
  beta: number;
  gamma: number;
};

export type RunnerMotionSample = {
  timestamp: number;
  acceleration: AxisVector | null;
  accelerationIncludingGravity: AxisVector | null;
  rotation: AxisRotation | null;
  rotationRate: AxisRotation | null;
  orientation: number;
};

type MotionListener = (
  sample: RunnerMotionSample,
) => void;

type NativeTimestampMeasurement = {
  acceleration?: { timestamp: number } | null;
  rotation?: { timestamp: number } | null;
  accelerationIncludingGravity?: {
    timestamp: number;
  } | null;
  rotationRate?: { timestamp: number } | null;
};

let subscription: MotionSubscription | null = null;
let startInFlight: Promise<void> | null = null;

let motionRequested = false;

let latestMotionSampleAt = 0;
let lastRotationalActivityAt = 0;

let latestMotionSample: RunnerMotionSample | null = null;

let nativeToEpochOffsetMs: number | null = null;
let lastEmittedMotionTimestamp = 0;

const motionListeners = new Set<MotionListener>();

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

function normalizeVector(
  value: AxisVector | null | undefined,
): AxisVector | null {
  if (
    !value ||
    !Number.isFinite(value.x) ||
    !Number.isFinite(value.y) ||
    !Number.isFinite(value.z)
  ) {
    return null;
  }

  return {
    x: value.x,
    y: value.y,
    z: value.z,
  };
}

function normalizeRotation(
  value: AxisRotation | null | undefined,
): AxisRotation | null {
  if (
    !value ||
    !Number.isFinite(value.alpha) ||
    !Number.isFinite(value.beta) ||
    !Number.isFinite(value.gamma)
  ) {
    return null;
  }

  return {
    alpha: value.alpha,
    beta: value.beta,
    gamma: value.gamma,
  };
}

/**
 * Expo native sensor timestamps use a monotonic clock.
 *
 * GPS timestamps use epoch milliseconds.
 * Estimate the offset once and translate motion timestamps
 * into the same time domain as GPS.
 */
function getEpochTimestamp(
  measurement: NativeTimestampMeasurement,
  receivedAt: number,
): number {
  const nativeTimestampSeconds =
    finiteOrNull(
      measurement.acceleration?.timestamp,
    ) ??
    finiteOrNull(
      measurement.rotation?.timestamp,
    ) ??
    finiteOrNull(
      measurement.accelerationIncludingGravity?.timestamp,
    ) ??
    finiteOrNull(
      measurement.rotationRate?.timestamp,
    );

  if (
    nativeTimestampSeconds === null ||
    nativeTimestampSeconds <= 0
  ) {
    return Math.max(
      receivedAt,
      lastEmittedMotionTimestamp + 1,
    );
  }

  const nativeTimestampMs =
    nativeTimestampSeconds * 1_000;

  const observedOffset =
    receivedAt - nativeTimestampMs;

  if (
    !Number.isFinite(nativeTimestampMs) ||
    !Number.isFinite(observedOffset)
  ) {
    return Math.max(
      receivedAt,
      lastEmittedMotionTimestamp + 1,
    );
  }

  if (nativeToEpochOffsetMs === null) {
    nativeToEpochOffsetMs = observedOffset;
  } else {
    // Slowly compensate for small delivery-latency changes.
    const offsetError =
      observedOffset - nativeToEpochOffsetMs;

    const boundedError = Math.max(
      -100,
      Math.min(100, offsetError),
    );

    nativeToEpochOffsetMs +=
      boundedError * 0.01;
  }

  const translatedTimestamp =
    nativeTimestampMs + nativeToEpochOffsetMs;

  if (
    !Number.isFinite(translatedTimestamp) ||
    translatedTimestamp > receivedAt + 100 ||
    receivedAt - translatedTimestamp > 2_000
  ) {
    return Math.max(
      receivedAt,
      lastEmittedMotionTimestamp + 1,
    );
  }

  return Math.max(
    translatedTimestamp,
    lastEmittedMotionTimestamp + 1,
  );
}

function emitMotionSample(
  sample: RunnerMotionSample,
): void {
  latestMotionSample = sample;
  latestMotionSampleAt = sample.timestamp;
  lastEmittedMotionTimestamp = sample.timestamp;

  for (const listener of motionListeners) {
    try {
      listener(sample);
    } catch {
      // One consumer must not interrupt sensor delivery.
    }
  }
}

function resetMotionState(): void {
  latestMotionSampleAt = 0;
  lastRotationalActivityAt = 0;

  latestMotionSample = null;

  nativeToEpochOffsetMs = null;
  lastEmittedMotionTimestamp = 0;
}

export function subscribeToRunnerMotion(
  listener: MotionListener,
): () => void {
  motionListeners.add(listener);

  if (
    latestMotionSample &&
    Date.now() - latestMotionSample.timestamp <=
      MAX_MOTION_SAMPLE_AGE_MS
  ) {
    listener(latestMotionSample);
  }

  return () => {
    motionListeners.delete(listener);
  };
}

export async function startRunnerMotionTracking(): Promise<void> {
  motionRequested = true;

  if (subscription) return;
  if (startInFlight) return startInFlight;

  const starting = (async () => {
    try {
      const existingPermission =
        await DeviceMotion.getPermissionsAsync();

      const permission = existingPermission.granted
        ? existingPermission
        : await DeviceMotion.requestPermissionsAsync();

      if (!permission.granted || !motionRequested) {
        return;
      }

      const available =
        await DeviceMotion.isAvailableAsync();

      if (!available || !motionRequested) {
        return;
      }

      DeviceMotion.setUpdateInterval(
        MOTION_UPDATE_INTERVAL_MS,
      );

      const nextSubscription = DeviceMotion.addListener(
        (measurement) => {
          const receivedAt = Date.now();

          const timestamp = getEpochTimestamp(
            measurement,
            receivedAt,
          );

          const acceleration = normalizeVector(
            measurement.acceleration,
          );

          const accelerationIncludingGravity =
            normalizeVector(
              measurement.accelerationIncludingGravity,
            );

          const rotation = normalizeRotation(
            measurement.rotation,
          );

          const rotationRate = normalizeRotation(
            measurement.rotationRate,
          );

          const sample: RunnerMotionSample = {
            timestamp,
            acceleration,
            accelerationIncludingGravity,
            rotation,
            rotationRate,
            orientation: measurement.orientation,
          };

          emitMotionSample(sample);

          if (!rotationRate) return;

          // Expo reports rotationRate in degrees per second.
          const rotationMagnitude = Math.sqrt(
            rotationRate.alpha ** 2 +
            rotationRate.beta ** 2 +
            rotationRate.gamma ** 2,
          );

          if (
            rotationMagnitude >=
            ROTATION_THRESHOLD_DEGREES_PER_SECOND
          ) {
            lastRotationalActivityAt = timestamp;
          }
        },
      );

      if (!motionRequested) {
        nextSubscription.remove();
        return;
      }

      subscription = nextSubscription;
    } catch {
      // Motion sensing is optional.
      // GPS tracking must continue independently.
      subscription?.remove();
      subscription = null;

      resetMotionState();
    }
  })();

  startInFlight = starting;

  try {
    await starting;
  } finally {
    if (startInFlight === starting) {
      startInFlight = null;
    }
  }
}

export function stopRunnerMotionTracking(): void {
  motionRequested = false;

  subscription?.remove();
  subscription = null;

  resetMotionState();
}

export function isRunnerDeviceRotating(
  now = Date.now(),
): boolean {
  if (
    latestMotionSampleAt <= 0 ||
    now < latestMotionSampleAt ||
    now - latestMotionSampleAt > MAX_MOTION_SAMPLE_AGE_MS
  ) {
    return false;
  }

  return (
    lastRotationalActivityAt > 0 &&
    now >= lastRotationalActivityAt &&
    now - lastRotationalActivityAt <= ROTATION_HOLD_MS
  );
}
