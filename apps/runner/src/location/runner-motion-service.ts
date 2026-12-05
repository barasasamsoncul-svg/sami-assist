import { DeviceMotion } from "expo-sensors";

const MOTION_UPDATE_INTERVAL_MS = 50;
const ROTATION_THRESHOLD_DEGREES_PER_SECOND = 25;
const ROTATION_HOLD_MS = 450;
const MAX_MOTION_SAMPLE_AGE_MS = 600;

type MotionSubscription = ReturnType<
  typeof DeviceMotion.addListener
>;

let subscription: MotionSubscription | null = null;
let startInFlight: Promise<void> | null = null;

let motionRequested = false;
let latestMotionSampleAt = 0;
let lastRotationalActivityAt = 0;

function resetMotionState(): void {
  latestMotionSampleAt = 0;
  lastRotationalActivityAt = 0;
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

      if (!permission.granted || !motionRequested) return;

      const available =
        await DeviceMotion.isAvailableAsync();

      if (!available || !motionRequested) return;

      DeviceMotion.setUpdateInterval(
        MOTION_UPDATE_INTERVAL_MS,
      );

      const nextSubscription = DeviceMotion.addListener(
        (measurement) => {
          const now = Date.now();

          latestMotionSampleAt = now;

          const rotationRate = measurement.rotationRate;

          if (!rotationRate) return;

          const { alpha, beta, gamma } = rotationRate;

          if (
            !Number.isFinite(alpha) ||
            !Number.isFinite(beta) ||
            !Number.isFinite(gamma)
          ) {
            return;
          }

          const rotationMagnitude = Math.sqrt(
            alpha ** 2 +
            beta ** 2 +
            gamma ** 2,
          );

          if (
            rotationMagnitude >=
            ROTATION_THRESHOLD_DEGREES_PER_SECOND
          ) {
            lastRotationalActivityAt = now;
          }
        },
      );

      // Respect a stop request that occurred while permission
      // or sensor availability was being checked.
      if (!motionRequested) {
        nextSubscription.remove();
        return;
      }

      subscription = nextSubscription;
    } catch {
      // Motion sensing is optional.
      // GPS and compass tracking must continue independently.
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