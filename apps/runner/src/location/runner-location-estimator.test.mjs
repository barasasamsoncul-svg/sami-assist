
import assert from "node:assert/strict";
import test from "node:test";

import {
  createRunnerLocationEstimator,
} from "./runner-location-estimator.ts";

const BASE_FIX = {
  latitude: -1.2921,
  longitude: 36.8219,
  bearing: null,
  compassHeading: null,
  compassCalibration: null,
  compassTimestamp: null,
  speedMetersPerSecond: 0,
  horizontalAccuracyMeters: 5,
  timestamp: 1_700_000_000_000,
  enhanced: false,
};

function makeFix(overrides = {}) {
  return {
    ...BASE_FIX,
    ...overrides,
  };
}

function moveNorth(fix, meters) {
  return {
    ...fix,
    latitude: fix.latitude + meters / 111_320,
  };
}
function createTestEstimator() {
  let currentTime = BASE_FIX.timestamp;

  const estimator = createRunnerLocationEstimator(
    () => currentTime,
  );

  return {
    estimate(fix) {
      currentTime = fix.timestamp;
      return estimator.estimate(fix);
    },

    estimateAtCurrentTime(fix) {
      return estimator.estimate(fix);
    },

    setCurrentTime(timestamp) {
      currentTime = timestamp;
    },

    reset() {
      estimator.reset();
    },
  };
}
test("accepts the first valid GPS fix", () => {
  const estimator =createTestEstimator();

  const result = estimator.estimate(makeFix());

  assert.ok(result);
  assert.equal(result.latitude, BASE_FIX.latitude);
  assert.equal(result.longitude, BASE_FIX.longitude);
});

test("accepts plausible movement between consecutive fixes", () => {
  const estimator = createTestEstimator();

  const first = makeFix();
  const second = moveNorth(
    makeFix({
      timestamp: first.timestamp + 2_000,
      speedMetersPerSecond: 5,
    }),
    12,
  );

  assert.ok(estimator.estimate(first));
  assert.ok(estimator.estimate(second));
});

test("rejects a large GPS position jump", () => {
  const estimator = createTestEstimator();

  const first = makeFix();
  const jumped = moveNorth(
    makeFix({
      timestamp: first.timestamp + 2_000,
      speedMetersPerSecond: 0,
    }),
    150,
  );

  assert.ok(estimator.estimate(first));
  assert.equal(estimator.estimate(jumped), null);
});
test("a rejected jump does not replace the last accepted position", () => {
  const estimator = createTestEstimator();
  const controlEstimator = createTestEstimator();

  const first = makeFix();

  const jumped = moveNorth(
    makeFix({
      timestamp: first.timestamp + 2_000,
    }),
    150,
  );

  const recovery = moveNorth(
    makeFix({
      timestamp: first.timestamp + 4_000,
    }),
    15,
  );

  // Both estimators start with the same accepted position.
  assert.ok(estimator.estimate(first));
  assert.ok(controlEstimator.estimate(first));

  // Only the primary estimator receives the rejected jump.
  assert.equal(estimator.estimate(jumped), null);

  // Both then receive the same valid recovery fix.
  const recovered = estimator.estimate(recovery);
  const expected = controlEstimator.estimate(recovery);

  assert.ok(recovered);
  assert.ok(expected);

  // The rejected jump must not alter the accepted or smoothed position history.
  assert.equal(recovered.latitude, expected.latitude);
  assert.equal(recovered.longitude, expected.longitude);
});

test("rejects fixes with accuracy worse than 45 metres", () => {
  const estimator = createTestEstimator();

  const inaccurate = makeFix({
    horizontalAccuracyMeters: 46,
  });

  assert.equal(estimator.estimate(inaccurate), null);

  const accurate = makeFix({
    horizontalAccuracyMeters: 10,
  });

  assert.ok(estimator.estimate(accurate));
});

test("rejects out-of-order GPS timestamps", () => {
  const estimator = createTestEstimator();

  const first = makeFix();

  const older = makeFix({
    timestamp: first.timestamp - 1_000,
  });

  assert.ok(estimator.estimate(first));
  assert.equal(estimator.estimate(older), null);
});

test("reset allows a new independent location sequence", () => {
  const estimator = createTestEstimator();

  const first = makeFix();

  assert.ok(estimator.estimate(first));

  estimator.reset();

  const newSequence = makeFix({
    latitude: -1.3000,
    timestamp: first.timestamp - 60_000,
  });

  assert.ok(estimator.estimate(newSequence));
});


test("smooths lower-confidence GPS coordinates", () => {
 const estimator = createTestEstimator();

  const first = makeFix({
    horizontalAccuracyMeters: 45,
  });

  const second = moveNorth(
    makeFix({
      timestamp: first.timestamp + 2_000,
      horizontalAccuracyMeters: 45,
      speedMetersPerSecond: 5,
    }),
    20,
  );

  assert.ok(estimator.estimate(first));

  const result = estimator.estimate(second);

  assert.ok(result);

  const rawMovement =
    (second.latitude - first.latitude) * 111_320;

  const smoothedMovement =
    (result.latitude - first.latitude) * 111_320;

  assert.ok(smoothedMovement > 0);
  assert.ok(smoothedMovement < rawMovement);
});

test("high-confidence GPS receives more weight than lower-confidence GPS", () => {
  const highAccuracyEstimator =
    createTestEstimator();

  const lowAccuracyEstimator =
   createTestEstimator();

  const first = makeFix();

  const highAccuracyFirst = {
    ...first,
    horizontalAccuracyMeters: 5,
  };

  const lowAccuracyFirst = {
    ...first,
    horizontalAccuracyMeters: 45,
  };

  highAccuracyEstimator.estimate(highAccuracyFirst);
  lowAccuracyEstimator.estimate(lowAccuracyFirst);

  const highAccuracyResult = highAccuracyEstimator.estimate(
    moveNorth(
      makeFix({
        timestamp: first.timestamp + 2_000,
        horizontalAccuracyMeters: 5,
        speedMetersPerSecond: 5,
      }),
      20,
    ),
  );

  const lowAccuracyResult = lowAccuracyEstimator.estimate(
    moveNorth(
      makeFix({
        timestamp: first.timestamp + 2_000,
        horizontalAccuracyMeters: 45,
        speedMetersPerSecond: 5,
      }),
      20,
    ),
  );

  assert.ok(highAccuracyResult);
  assert.ok(lowAccuracyResult);

  assert.ok(
    highAccuracyResult.latitude >
      lowAccuracyResult.latitude,
  );
});

test("long GPS gaps reset position smoothing", () => {
  const estimator = createTestEstimator();

  const first = makeFix();

  estimator.estimate(first);

  const next = moveNorth(
    makeFix({
      timestamp: first.timestamp + 10_000,
      horizontalAccuracyMeters: 10,
    }),
    30,
  );

  const result = estimator.estimate(next);

  assert.ok(result);
  assert.equal(result.latitude, next.latitude);
  assert.equal(result.longitude, next.longitude);
});

test("reset clears position smoothing history", () => {
  const estimator = createTestEstimator();

  const first = makeFix();

  estimator.estimate(first);
  estimator.reset();

  const next = makeFix({
    latitude: -1.3000,
    timestamp: first.timestamp - 5_000,
  });

  const result = estimator.estimate(next);

  assert.ok(result);
  assert.equal(result.latitude, next.latitude);
  assert.equal(result.longitude, next.longitude);
});
test("requires two consecutive slow fixes before entering stationary state", () => {
  const estimator = createTestEstimator();

  const first = estimator.estimate(
    makeFix({
      speedMetersPerSecond: 0.2,
    }),
  );

  assert.ok(first);
  assert.equal(first.speedMetersPerSecond, 0.2);

  const second = estimator.estimate(
    makeFix({
      timestamp: BASE_FIX.timestamp + 2_000,
      speedMetersPerSecond: 0.2,
    }),
  );

  assert.ok(second);
  assert.equal(second.speedMetersPerSecond, 0);
});

test("requires two consecutive moving fixes before leaving stationary state", () => {
  const estimator = createTestEstimator();

  const firstSlow = makeFix({
    speedMetersPerSecond: 0.2,
  });

  estimator.estimate(firstSlow);

  const secondSlow = estimator.estimate(
    makeFix({
      timestamp: firstSlow.timestamp + 2_000,
      speedMetersPerSecond: 0.2,
    }),
  );

  assert.ok(secondSlow);
  assert.equal(secondSlow.speedMetersPerSecond, 0);

  const firstMoving = estimator.estimate(
    makeFix({
      timestamp: firstSlow.timestamp + 4_000,
      speedMetersPerSecond: 4,
    }),
  );

  assert.ok(firstMoving);
  assert.equal(firstMoving.speedMetersPerSecond, 0);

  const secondMoving = estimator.estimate(
    makeFix({
      timestamp: firstSlow.timestamp + 6_000,
      speedMetersPerSecond: 4,
    }),
  );

  assert.ok(secondMoving);
  assert.ok(secondMoving.speedMetersPerSecond > 0);
});

test("transition-band speed resets moving confirmation samples", () => {
  const estimator = createTestEstimator();

  const first = makeFix({
    speedMetersPerSecond: 0.2,
  });

  estimator.estimate(first);

  estimator.estimate(
    makeFix({
      timestamp: first.timestamp + 2_000,
      speedMetersPerSecond: 0.2,
    }),
  );

  // First moving sample: not enough to leave stationary state.
  const firstMoving = estimator.estimate(
    makeFix({
      timestamp: first.timestamp + 4_000,
      speedMetersPerSecond: 4,
    }),
  );

  assert.ok(firstMoving);
  assert.equal(firstMoving.speedMetersPerSecond, 0);

  // A transition-band sample must reset moving confirmation.
  const transitionBand = estimator.estimate(
    makeFix({
      timestamp: first.timestamp + 6_000,
      speedMetersPerSecond: 0.7,
    }),
  );

  assert.ok(transitionBand);
  assert.equal(transitionBand.speedMetersPerSecond, 0);

  // One new moving sample must still not exit stationary state.
  const newFirstMoving = estimator.estimate(
    makeFix({
      timestamp: first.timestamp + 8_000,
      speedMetersPerSecond: 4,
    }),
  );

  assert.ok(newFirstMoving);
  assert.equal(newFirstMoving.speedMetersPerSecond, 0);

  // The second consecutive moving sample can now exit stationary state.
  const newSecondMoving = estimator.estimate(
    makeFix({
      timestamp: first.timestamp + 10_000,
      speedMetersPerSecond: 4,
    }),
  );

  assert.ok(newSecondMoving);
  assert.ok(newSecondMoving.speedMetersPerSecond > 0);
});

test("stale GPS speed is not retained as current movement", () => {
  const estimator = createTestEstimator();

  const first = estimator.estimate(
    makeFix({
      speedMetersPerSecond: 4,
    }),
  );

  assert.ok(first);
  assert.equal(first.speedMetersPerSecond, 4);

  const stale = estimator.estimate(
    makeFix({
      timestamp: BASE_FIX.timestamp + 6_000,
      speedMetersPerSecond: null,
    }),
  );

  assert.ok(stale);
  assert.equal(stale.speedMetersPerSecond, null);
});
test("does not accept GPS course below the 1.5 m/s threshold", () => {
  const estimator = createTestEstimator();

  const result = estimator.estimate(
    makeFix({
      bearing: 90,
      speedMetersPerSecond: 1.49,
    }),
  );

  assert.ok(result);
  assert.equal(result.bearing, null);
});

test("accepts GPS course at the 1.5 m/s threshold", () => {
  const estimator = createTestEstimator();

  const result = estimator.estimate(
    makeFix({
      bearing: 359,
      speedMetersPerSecond: 1.5,
    }),
  );

  assert.ok(result);
  assert.equal(result.bearing, 359);
});

test("rejects invalid GPS course bearings", () => {
  for (const invalidBearing of [360, -1, Number.NaN]) {
    const estimator = createTestEstimator();

    const result = estimator.estimate(
      makeFix({
        bearing: invalidBearing,
        speedMetersPerSecond: 5,
      }),
    );

    assert.ok(result);
    assert.equal(result.bearing, null);
  }
});

test("expires GPS course after ten seconds without a reliable update", () => {
  const estimator = createTestEstimator();

  const first = estimator.estimate(
    makeFix({
      bearing: 120,
      speedMetersPerSecond: 5,
    }),
  );

  assert.ok(first);
  assert.equal(first.bearing, 120);

  const stale = estimator.estimate(
    makeFix({
      timestamp: BASE_FIX.timestamp + 10_001,
      bearing: null,
      speedMetersPerSecond: null,
    }),
  );

  assert.ok(stale);
  assert.equal(stale.bearing, null);
});

test("keeps compass heading separate from GPS course", () => {
  const estimator = createTestEstimator();

  const result = estimator.estimate(
    makeFix({
      bearing: null,
      compassHeading: 270,
      compassCalibration: 3,
      compassTimestamp: BASE_FIX.timestamp,
      speedMetersPerSecond: 0.2,
    }),
  );

  assert.ok(result);

  // Compass heading remains available as an independent field.
  assert.equal(result.compassHeading, 270);

  // It must not be substituted into the GPS course field.
  assert.equal(result.bearing, null);
});
test("rejects a first GPS fix older than 15 seconds", () => {
  const estimator = createTestEstimator();
  const fix = makeFix();

  estimator.setCurrentTime(fix.timestamp + 15_001);

  assert.equal(estimator.estimateAtCurrentTime(fix), null);
});

test("rejects a GPS fix more than 5 seconds ahead of device time", () => {
  const estimator = createTestEstimator();
  const fix = makeFix();

  estimator.setCurrentTime(fix.timestamp - 5_001);

  assert.equal(estimator.estimateAtCurrentTime(fix), null);
});

test("accepts GPS fixes at the stale and future-clock boundaries", () => {
  const staleEstimator = createTestEstimator();
  const staleFix = makeFix();

  staleEstimator.setCurrentTime(staleFix.timestamp + 15_000);

  assert.ok(staleEstimator.estimateAtCurrentTime(staleFix));

  const futureEstimator = createTestEstimator();
  const futureFix = makeFix();

  futureEstimator.setCurrentTime(futureFix.timestamp - 5_000);

  assert.ok(futureEstimator.estimateAtCurrentTime(futureFix));
});