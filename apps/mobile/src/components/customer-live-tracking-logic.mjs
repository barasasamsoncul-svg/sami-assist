export function isCurrentRunnerLocationRequest(requestEpoch, currentEpoch) {
  return Number.isInteger(requestEpoch) &&
    Number.isInteger(currentEpoch) &&
    requestEpoch === currentEpoch;
}

export function isRunnerFixTimestampOrdered(previousCapturedAtMs, nextCapturedAtMs) {
  if (!Number.isFinite(nextCapturedAtMs)) return false;
  return previousCapturedAtMs === null ||
    (Number.isFinite(previousCapturedAtMs) && nextCapturedAtMs >= previousCapturedAtMs);
}

export function shouldAnimateRunnerFix(
  previousCapturedAtMs,
  previousIsFresh,
  nextCapturedAtMs,
  nextIsFresh,
) {
  if (
    !Number.isFinite(previousCapturedAtMs) ||
    !Number.isFinite(nextCapturedAtMs) ||
    previousIsFresh !== true ||
    nextIsFresh !== true
  ) {
    return false;
  }

  const captureGapMs = nextCapturedAtMs - previousCapturedAtMs;
  return captureGapMs > 0 && captureGapMs <= 12_000;
}

export function getRunnerTransportMarkerType(vehicleType) {
  switch (typeof vehicleType === "string" ? vehicleType.trim().toLowerCase() : "") {
    case "bike":
    case "bicycle":
      return "bicycle";
    case "motorbike":
    case "motorcycle":
      return "motorbike";
    case "vehicle":
    case "car":
    case "van":
    case "other":
      return "vehicle";
    default:
      return null;
  }
}

export function getRunnerMarkerRotation(headingDegrees, speedMetersPerSecond, isFresh, transportType) {
  if (
    transportType !== "bicycle" &&
    transportType !== "motorbike" &&
    transportType !== "vehicle"
  ) {
    return null;
  }

  if (
    isFresh !== true ||
    !Number.isFinite(headingDegrees) ||
    headingDegrees < 0 ||
    headingDegrees >= 360 ||
    !Number.isFinite(speedMetersPerSecond) ||
    speedMetersPerSecond < 1.5
  ) {
    return null;
  }

  // Bicycle and motorbike glyphs face east; the car glyph faces north.
  return transportType === "bicycle" || transportType === "motorbike"
    ? (headingDegrees + 270) % 360
    : headingDegrees;
}

export function shouldFrameCustomerTrackingRoute(
  mapReady,
  viewportHeight,
  routePointCount,
  routeNeedsFrame,
) {
  return mapReady === true &&
    Number.isFinite(viewportHeight) &&
    viewportHeight > 0 &&
    Number.isInteger(routePointCount) &&
    routePointCount > 1 &&
    routeNeedsFrame === true;
}
