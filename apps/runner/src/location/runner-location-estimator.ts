

import type { RunnerLocationFix } from "./runner-location-service";
import type { RunnerMotionSample } from "./runner-motion-service";

const STATIONARY_ENTER_SPEED_MPS = 0.5;
const MOVING_EXIT_SPEED_MPS = 0.9;

const STATIONARY_CONFIRMATION_SAMPLES = 2;
const MOVING_CONFIRMATION_SAMPLES = 2;

const SPEED_SMOOTHING_TIME_CONSTANT_MS = 1_800;
const MAX_SPEED_HOLD_AGE_MS = 5_000;

const MIN_COURSE_SPEED_MPS = 1.5;
const MAX_COURSE_ACCURACY_METERS = 45;
const MAX_COURSE_AGE_MS = 10_000;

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

const EARTH_RADIUS_METERS = 6_371_000;

const MAX_PENDING_MOTION_SAMPLES = 200;
const MAX_MOTION_SAMPLE_AGE_MS = 1_500;
const MAX_MOTION_SAMPLE_GAP_MS = 250;
const MAX_INERTIAL_PREDICTION_GAP_MS = 2_000;

const MAX_DEVICE_ROTATION_RATE_DEG_S = 90;
const MAX_CALIBRATION_ROTATION_RATE_DEG_S = 20;
const MIN_CALIBRATION_SPEED_MPS = 4;
const MAX_CALIBRATION_ACCURACY_METERS = 25;

const ACCELERATION_DEADBAND_MPS2 = 0.16;
const MAX_LINEAR_ACCELERATION_MPS2 = 4.5;
const ACCELERATION_FILTER_ALPHA = 0.35;

const YAW_CALIBRATION_ALPHA = 0.035;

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

type FusionState = {
  latitude: number;
  longitude: number;
  timestamp: number;
  velocityEastMps: number;
  velocityNorthMps: number;
};

type HorizontalAcceleration = {
  east: number;
  north: number;
};

type RotationMatrix = {
  m11: number;
  m12: number;
  m13: number;
  m21: number;
  m22: number;
  m23: number;
  m31: number;
  m32: number;
  m33: number;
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

function clamp(
  value: number,
  minimum: number,
  maximum: number,
): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function toRadians(value: number): number {
  return (value * Math.PI) / 180;
}

function toDegrees(value: number): number {
  return (value * 180) / Math.PI;
}

function normalizeRadians(value: number): number {
  const fullCircle = Math.PI * 2;

  return (
    ((value % fullCircle) + fullCircle) %
    fullCircle
  );
}

function shortestRadians(
  from: number,
  to: number,
): number {
  const fullCircle = Math.PI * 2;

  return (
    ((to - from + Math.PI) % fullCircle +
      fullCircle) %
      fullCircle -
    Math.PI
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

  const safeHaversine = clamp(haversine, 0, 1);

  return (
    EARTH_RADIUS_METERS *
    2 *
    Math.atan2(
      Math.sqrt(safeHaversine),
      Math.sqrt(1 - safeHaversine),
    )
  );
}

function moveByEastNorth(
  latitude: number,
  longitude: number,
  eastMeters: number,
  northMeters: number,
): {
  latitude: number;
  longitude: number;
} {
  const longitudeScale = Math.max(
    0.1,
    Math.cos(toRadians(latitude)),
  );

  return {
    latitude:
      latitude +
      toDegrees(northMeters / EARTH_RADIUS_METERS),

    longitude:
      longitude +
      toDegrees(
        eastMeters /
          (EARTH_RADIUS_METERS * longitudeScale),
      ),
  };
}

/**
 * Android Expo SDK 58 maps native orientation values as:
 *
 * alpha = -azimuth
 * beta  = -pitch
 * gamma = roll
 *
 * The matrix therefore reconstructs:
 *
 * Rz(azimuth) * Rx(pitch) * Ry(roll)
 *
 * This transformation is intentionally Android-only.
 * iOS has a different CoreMotion attitude convention and
 * must not reuse this matrix without separate validation.
 */
function createDeviceRotationMatrix(
  sample: RunnerMotionSample,
  enableAndroidInertialFusion: boolean,
): RotationMatrix | null {
  if (!enableAndroidInertialFusion) {
    return null;
  }

  const rotation = sample.rotation;

  if (
    !rotation ||
    !Number.isFinite(rotation.alpha) ||
    !Number.isFinite(rotation.beta) ||
    !Number.isFinite(rotation.gamma)
  ) {
    return null;
  }

  // Correct Expo Android's native sign convention.
  const alpha = -rotation.alpha;
  const beta = -rotation.beta;
  const gamma = rotation.gamma;

  const cosAlpha = Math.cos(alpha);
  const sinAlpha = Math.sin(alpha);

  const cosBeta = Math.cos(beta);
  const sinBeta = Math.sin(beta);

  const cosGamma = Math.cos(gamma);
  const sinGamma = Math.sin(gamma);

  return {
    m11:
      cosAlpha * cosGamma -
      sinAlpha * sinBeta * sinGamma,

    m12:
      -cosBeta * sinAlpha,

    m13:
      cosGamma * sinAlpha * sinBeta +
      cosAlpha * sinGamma,

    m21:
      cosGamma * sinAlpha +
      cosAlpha * sinBeta * sinGamma,

    m22:
      cosAlpha * cosBeta,

    m23:
      sinAlpha * sinGamma -
      cosAlpha * cosGamma * sinBeta,

    m31:
      -cosBeta * sinGamma,

    m32:
      sinBeta,

    m33:
      cosBeta * cosGamma,
  };
}

function getRotationRateMagnitude(
  sample: RunnerMotionSample,
): number | null {
  const rate = sample.rotationRate;

  if (
    !rate ||
    !Number.isFinite(rate.alpha) ||
    !Number.isFinite(rate.beta) ||
    !Number.isFinite(rate.gamma)
  ) {
    return null;
  }

  return Math.sqrt(
    rate.alpha ** 2 +
    rate.beta ** 2 +
    rate.gamma ** 2,
  );
}

function applyAccelerationDeadband(
  value: number,
): number {
  const absolute = Math.abs(value);

  if (absolute <= ACCELERATION_DEADBAND_MPS2) {
    return 0;
  }

  return (
    Math.sign(value) *
    (absolute - ACCELERATION_DEADBAND_MPS2)
  );
}

function capAccelerationMagnitude(
  acceleration: HorizontalAcceleration,
): HorizontalAcceleration {
  const magnitude = Math.sqrt(
    acceleration.east ** 2 +
    acceleration.north ** 2,
  );

  if (
    !Number.isFinite(magnitude) ||
    magnitude <= MAX_LINEAR_ACCELERATION_MPS2 ||
    magnitude === 0
  ) {
    return acceleration;
  }

  const scale =
    MAX_LINEAR_ACCELERATION_MPS2 / magnitude;

  return {
    east: acceleration.east * scale,
    north: acceleration.north * scale,
  };
}

export function createRunnerLocationEstimator(
  now: () => number = Date.now,
  enableAndroidInertialFusion: boolean = false,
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

  let fusionState: FusionState | null = null;

  let deviceToNorthOffsetRadians: number | null = null;

  let lastFusionAcceleration: HorizontalAcceleration | null =
    null;

  let filteredFusionAcceleration: HorizontalAcceleration | null =
    null;

  let lastProcessedMotionSample: RunnerMotionSample | null =
    null;

  let lastQueuedMotionTimestamp = 0;

  let pendingMotionSamples: RunnerMotionSample[] = [];

  let lastGpsMeasurement: AcceptedPosition | null = null;

  function resetFusionState(): void {
    fusionState = null;

    deviceToNorthOffsetRadians = null;

    lastFusionAcceleration = null;
    filteredFusionAcceleration = null;

    lastProcessedMotionSample = null;

    lastQueuedMotionTimestamp = 0;
    pendingMotionSamples = [];

    lastGpsMeasurement = null;
  }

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

    resetFusionState();
  }

  function addMotionSample(
    sample: RunnerMotionSample,
  ): void {
    // Until a platform-specific attitude transform has been
    // validated, do not attempt inertial prediction on iOS.
    if (!enableAndroidInertialFusion) return;

    if (
      !Number.isFinite(sample.timestamp) ||
      sample.timestamp <= 0 ||
      sample.timestamp <= lastQueuedMotionTimestamp
    ) {
      return;
    }

    if (
      now() - sample.timestamp >
      MAX_MOTION_SAMPLE_AGE_MS
    ) {
      return;
    }

    lastQueuedMotionTimestamp = sample.timestamp;

    pendingMotionSamples.push(sample);

    if (
      pendingMotionSamples.length >
      MAX_PENDING_MOTION_SAMPLES
    ) {
      pendingMotionSamples =
        pendingMotionSamples.slice(
          -MAX_PENDING_MOTION_SAMPLES,
        );
    }
  }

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

    const accuracy =
      fix.horizontalAccuracyMeters ?? 25;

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

    const alpha = clamp(
      rawAlpha,
      POSITION_SMOOTHING_MIN_ALPHA,
      POSITION_SMOOTHING_MAX_ALPHA,
    );

    const longitudeDelta =
      ((fix.longitude - previous.longitude + 540) % 360) -
      180;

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

  function calibrateDeviceHeading(
    sample: RunnerMotionSample | null,
    gpsBearing: number,
  ): void {
    if (!sample) return;

    const sampleAge = now() - sample.timestamp;

    if (
      sampleAge < -MAX_FUTURE_FIX_CLOCK_SKEW_MS ||
      sampleAge > MAX_MOTION_SAMPLE_AGE_MS
    ) {
      return;
    }

    const rotationRate = getRotationRateMagnitude(sample);

    if (
      rotationRate !== null &&
      rotationRate > MAX_CALIBRATION_ROTATION_RATE_DEG_S
    ) {
      return;
    }

    const matrix = createDeviceRotationMatrix(
  sample,
  enableAndroidInertialFusion,
);

    if (!matrix) return;

    // Device Y axis is the handset's top edge.
    const deviceForwardHeading = Math.atan2(
      matrix.m12,
      matrix.m22,
    );

    const gpsHeadingRadians = toRadians(gpsBearing);

    const candidateOffset = normalizeRadians(
      gpsHeadingRadians - deviceForwardHeading,
    );

    if (deviceToNorthOffsetRadians === null) {
      deviceToNorthOffsetRadians = candidateOffset;
      return;
    }

    const difference = shortestRadians(
      deviceToNorthOffsetRadians,
      candidateOffset,
    );

    deviceToNorthOffsetRadians = normalizeRadians(
      deviceToNorthOffsetRadians +
        difference * YAW_CALIBRATION_ALPHA,
    );
  }

  function getHorizontalAcceleration(
    sample: RunnerMotionSample,
  ): HorizontalAcceleration | null {
   if (
  !enableAndroidInertialFusion ||
  deviceToNorthOffsetRadians === null
) {
  return null;
}

    const acceleration = sample.acceleration;

    if (
      !acceleration ||
      !Number.isFinite(acceleration.x) ||
      !Number.isFinite(acceleration.y) ||
      !Number.isFinite(acceleration.z)
    ) {
      return null;
    }

    const rotationRate = getRotationRateMagnitude(sample);

    if (
      rotationRate !== null &&
      rotationRate > MAX_DEVICE_ROTATION_RATE_DEG_S
    ) {
      return null;
    }

    const matrix = createDeviceRotationMatrix(
  sample,
  enableAndroidInertialFusion,
);

    if (!matrix) return null;

    const referenceEast =
      matrix.m11 * acceleration.x +
      matrix.m12 * acceleration.y +
      matrix.m13 * acceleration.z;

    const referenceNorth =
      matrix.m21 * acceleration.x +
      matrix.m22 * acceleration.y +
      matrix.m23 * acceleration.z;

    const cosine = Math.cos(deviceToNorthOffsetRadians);
    const sine = Math.sin(deviceToNorthOffsetRadians);

    const east = applyAccelerationDeadband(
      cosine * referenceEast +
        sine * referenceNorth,
    );

    const north = applyAccelerationDeadband(
      -sine * referenceEast +
        cosine * referenceNorth,
    );

    if (
      !Number.isFinite(east) ||
      !Number.isFinite(north)
    ) {
      return null;
    }

    return capAccelerationMagnitude({
      east,
      north,
    });
  }

  function integrateFusionTo(
    targetTimestamp: number,
  ): void {
    if (!fusionState) return;

    const elapsedMilliseconds =
      targetTimestamp - fusionState.timestamp;

    if (
      !Number.isFinite(elapsedMilliseconds) ||
      elapsedMilliseconds <= 0
    ) {
      return;
    }

    if (
      elapsedMilliseconds >
      MAX_INERTIAL_PREDICTION_GAP_MS
    ) {
      fusionState.timestamp = targetTimestamp;

      lastFusionAcceleration = null;
      filteredFusionAcceleration = null;

      return;
    }

    const elapsedSeconds =
      elapsedMilliseconds / 1_000;

    const acceleration =
      elapsedMilliseconds <= MAX_MOTION_SAMPLE_GAP_MS
        ? lastFusionAcceleration
        : null;

    const accelerationEast =
      acceleration?.east ?? 0;

    const accelerationNorth =
      acceleration?.north ?? 0;

    const eastDisplacement =
      fusionState.velocityEastMps * elapsedSeconds +
      0.5 *
        accelerationEast *
        elapsedSeconds ** 2;

    const northDisplacement =
      fusionState.velocityNorthMps * elapsedSeconds +
      0.5 *
        accelerationNorth *
        elapsedSeconds ** 2;

    let nextVelocityEast =
      fusionState.velocityEastMps +
      accelerationEast * elapsedSeconds;

    let nextVelocityNorth =
      fusionState.velocityNorthMps +
      accelerationNorth * elapsedSeconds;

    const velocityMagnitude = Math.sqrt(
      nextVelocityEast ** 2 +
        nextVelocityNorth ** 2,
    );

    if (
      velocityMagnitude > MAX_PLAUSIBLE_SPEED_MPS
    ) {
      const scale =
        MAX_PLAUSIBLE_SPEED_MPS / velocityMagnitude;

      nextVelocityEast *= scale;
      nextVelocityNorth *= scale;
    }

    const nextPosition = moveByEastNorth(
      fusionState.latitude,
      fusionState.longitude,
      eastDisplacement,
      northDisplacement,
    );

    fusionState = {
      latitude: nextPosition.latitude,
      longitude: nextPosition.longitude,
      timestamp: targetTimestamp,
      velocityEastMps: nextVelocityEast,
      velocityNorthMps: nextVelocityNorth,
    };

    if (
      elapsedMilliseconds >
      MAX_MOTION_SAMPLE_GAP_MS
    ) {
      lastFusionAcceleration = null;
      filteredFusionAcceleration = null;
    }
  }

  function processMotionSamplesUntil(
    gpsTimestamp: number,
  ): number {
    let usableAccelerationSamples = 0;

    while (
      pendingMotionSamples.length > 0 &&
      pendingMotionSamples[0].timestamp <= gpsTimestamp
    ) {
      const sample = pendingMotionSamples.shift();

      if (!sample) continue;

      if (
        lastProcessedMotionSample &&
        sample.timestamp <=
          lastProcessedMotionSample.timestamp
      ) {
        continue;
      }

      if (!fusionState) {
        lastProcessedMotionSample = sample;
        continue;
      }

      integrateFusionTo(sample.timestamp);

      const acceleration =
        getHorizontalAcceleration(sample);

      if (!acceleration) {
        lastFusionAcceleration = null;
        filteredFusionAcceleration = null;
      } else {
        if (!filteredFusionAcceleration) {
          filteredFusionAcceleration = acceleration;
        } else {
          filteredFusionAcceleration = {
            east:
              filteredFusionAcceleration.east +
              ACCELERATION_FILTER_ALPHA *
                (
                  acceleration.east -
                  filteredFusionAcceleration.east
                ),

            north:
              filteredFusionAcceleration.north +
              ACCELERATION_FILTER_ALPHA *
                (
                  acceleration.north -
                  filteredFusionAcceleration.north
                ),
          };
        }

        lastFusionAcceleration =
          filteredFusionAcceleration;

        usableAccelerationSamples += 1;
      }

      lastProcessedMotionSample = sample;
    }

    pendingMotionSamples =
      pendingMotionSamples.filter(
        (sample) =>
          gpsTimestamp - sample.timestamp <=
          MAX_MOTION_SAMPLE_AGE_MS,
      );

    return usableAccelerationSamples;
  }

  function getCalibrationSample(
    gpsTimestamp: number,
  ): RunnerMotionSample | null {
    let best: RunnerMotionSample | null = null;

    for (const sample of pendingMotionSamples) {
      if (
        sample.timestamp <= gpsTimestamp &&
        (
          !best ||
          sample.timestamp > best.timestamp
        )
      ) {
        best = sample;
      }
    }

    const processed = lastProcessedMotionSample;

    if (
      processed &&
      processed.timestamp <= gpsTimestamp &&
      (
        !best ||
        processed.timestamp > best.timestamp
      )
    ) {
      best = processed;
    }

    return best;
  }

  function initializeFusionState(
    position: SmoothedPosition,
    fix: RunnerLocationFix,
    courseIsReliable: boolean,
  ): void {
    let velocityEastMps = 0;
    let velocityNorthMps = 0;

    if (
      courseIsReliable &&
      isValidSpeed(fix.speedMetersPerSecond) &&
      isValidBearing(fix.bearing)
    ) {
      const bearingRadians = toRadians(fix.bearing);

      velocityEastMps =
        fix.speedMetersPerSecond *
        Math.sin(bearingRadians);

      velocityNorthMps =
        fix.speedMetersPerSecond *
        Math.cos(bearingRadians);
    }

    fusionState = {
      latitude: position.latitude,
      longitude: position.longitude,
      timestamp: fix.timestamp,
      velocityEastMps,
      velocityNorthMps,
    };
  }

  function correctFusionWithGps(
    gpsPosition: SmoothedPosition,
    fix: RunnerLocationFix,
    courseIsReliable: boolean,
    previousGps: AcceptedPosition | null,
  ): void {
    if (!fusionState) return;

    const latitudeRadians = toRadians(
      fusionState.latitude,
    );

    const innovationNorth =
      toRadians(
        gpsPosition.latitude -
          fusionState.latitude,
      ) * EARTH_RADIUS_METERS;

    const innovationEast =
      toRadians(
        gpsPosition.longitude -
          fusionState.longitude,
      ) *
      EARTH_RADIUS_METERS *
      Math.max(0.1, Math.cos(latitudeRadians));

    const accuracy =
      fix.horizontalAccuracyMeters ?? 20;

    const gpsPositionGain = clamp(
      0.85 * Math.exp(-accuracy / 35) + 0.1,
      0.2,
      0.9,
    );

    const correctedPosition = moveByEastNorth(
      fusionState.latitude,
      fusionState.longitude,
      innovationEast * gpsPositionGain,
      innovationNorth * gpsPositionGain,
    );

    fusionState.latitude = correctedPosition.latitude;
    fusionState.longitude = correctedPosition.longitude;

    if (stationary) {
      fusionState.velocityEastMps = 0;
      fusionState.velocityNorthMps = 0;

      lastFusionAcceleration = null;
      filteredFusionAcceleration = null;
    } else if (
      courseIsReliable &&
      isValidSpeed(fix.speedMetersPerSecond) &&
      isValidBearing(fix.bearing)
    ) {
      const bearingRadians = toRadians(fix.bearing);

      const gpsVelocityEast =
        fix.speedMetersPerSecond *
        Math.sin(bearingRadians);

      const gpsVelocityNorth =
        fix.speedMetersPerSecond *
        Math.cos(bearingRadians);

      const velocityGain = clamp(
        0.75 * Math.exp(-accuracy / 50) + 0.15,
        0.35,
        0.9,
      );

      fusionState.velocityEastMps =
        fusionState.velocityEastMps *
          (1 - velocityGain) +
        gpsVelocityEast * velocityGain;

      fusionState.velocityNorthMps =
        fusionState.velocityNorthMps *
          (1 - velocityGain) +
        gpsVelocityNorth * velocityGain;
    } else if (previousGps) {
      const elapsedSeconds =
        (fix.timestamp - previousGps.timestamp) / 1_000;

      if (
        Number.isFinite(elapsedSeconds) &&
        elapsedSeconds >= 0.5 &&
        elapsedSeconds <= 5
      ) {
        const displacementNorth =
          toRadians(
            fix.latitude - previousGps.latitude,
          ) * EARTH_RADIUS_METERS;

        const displacementEast =
          toRadians(
            fix.longitude - previousGps.longitude,
          ) *
          EARTH_RADIUS_METERS *
          Math.max(
            0.1,
            Math.cos(
              toRadians(previousGps.latitude),
            ),
          );

        const gpsVelocityEast =
          displacementEast / elapsedSeconds;

        const gpsVelocityNorth =
          displacementNorth / elapsedSeconds;

        const measuredSpeed = Math.sqrt(
          gpsVelocityEast ** 2 +
            gpsVelocityNorth ** 2,
        );

        if (
          Number.isFinite(measuredSpeed) &&
          measuredSpeed <= MAX_PLAUSIBLE_SPEED_MPS
        ) {
          const velocityGain = 0.2;

          fusionState.velocityEastMps =
            fusionState.velocityEastMps *
              (1 - velocityGain) +
            gpsVelocityEast * velocityGain;

          fusionState.velocityNorthMps =
            fusionState.velocityNorthMps *
              (1 - velocityGain) +
            gpsVelocityNorth * velocityGain;
        }
      }
    }

    fusionState.timestamp = fix.timestamp;
  }

  function estimate(
    fix: RunnerLocationFix,
  ): RunnerLocationFix | null {
    if (!acceptPosition(fix)) {
      return null;
    }

    const previousGps = lastGpsMeasurement;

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

    let estimatedSpeed = stationary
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

    if (
      courseIsReliable &&
      isValidBearing(rawBearing)
    ) {
      lastStableBearing = normalizeBearing(rawBearing);
      lastBearingTimestamp = timestamp;
    }

    if (
      courseIsReliable &&
      isValidBearing(rawBearing) &&
      rawSpeed !== null &&
      rawSpeed >= MIN_CALIBRATION_SPEED_MPS &&
      (
        accuracy === null ||
        accuracy <= MAX_CALIBRATION_ACCURACY_METERS
      )
    ) {
      calibrateDeviceHeading(
        getCalibrationSample(timestamp),
        rawBearing,
      );
    }

    if (!fusionState) {
      initializeFusionState(
        position,
        fix,
        courseIsReliable,
      );
    }

    const usableMotionSamples =
      processMotionSamplesUntil(timestamp);
const motionFusionActive =
  enableAndroidInertialFusion &&
  deviceToNorthOffsetRadians !== null &&
  usableMotionSamples > 0;

    if (motionFusionActive && fusionState) {
      integrateFusionTo(timestamp);

      correctFusionWithGps(
        position,
        fix,
        courseIsReliable,
        previousGps,
      );

      const inertialSpeed = Math.sqrt(
        fusionState.velocityEastMps ** 2 +
          fusionState.velocityNorthMps ** 2,
      );

      if (
        !stationary &&
        Number.isFinite(inertialSpeed) &&
        inertialSpeed <= MAX_PLAUSIBLE_SPEED_MPS
      ) {
        estimatedSpeed =
          estimatedSpeed === null
            ? inertialSpeed
            : estimatedSpeed * 0.75 +
              inertialSpeed * 0.25;
      }
    } else {
      initializeFusionState(
        position,
        fix,
        courseIsReliable,
      );
    }

    lastGpsMeasurement = {
      latitude: fix.latitude,
      longitude: fix.longitude,
      timestamp: fix.timestamp,
      horizontalAccuracyMeters:
        fix.horizontalAccuracyMeters,
      speedMetersPerSecond:
        fix.speedMetersPerSecond,
    };

    const bearingIsFresh =
      lastBearingTimestamp !== null &&
      timestamp >= lastBearingTimestamp &&
      timestamp - lastBearingTimestamp <=
        MAX_COURSE_AGE_MS;

    let outputBearing: number | null =
      bearingIsFresh
        ? lastStableBearing
        : null;

    if (
      motionFusionActive &&
      fusionState &&
      !stationary
    ) {
      const inertialSpeed = Math.sqrt(
        fusionState.velocityEastMps ** 2 +
          fusionState.velocityNorthMps ** 2,
      );

      if (
        inertialSpeed >= MIN_COURSE_SPEED_MPS
      ) {
        const inertialBearing = normalizeBearing(
          toDegrees(
            Math.atan2(
              fusionState.velocityEastMps,
              fusionState.velocityNorthMps,
            ),
          ),
        );

        if (!bearingIsFresh) {
          outputBearing = inertialBearing;
        }
      }
    }

    const outputPosition =
      motionFusionActive && fusionState
        ? fusionState
        : position;

    return {
      ...fix,

      latitude: outputPosition.latitude,
      longitude: outputPosition.longitude,

      speedMetersPerSecond: estimatedSpeed,

      bearing: outputBearing,
    };
  }

  return {
    estimate,
    addMotionSample,
    reset,
  };
}
