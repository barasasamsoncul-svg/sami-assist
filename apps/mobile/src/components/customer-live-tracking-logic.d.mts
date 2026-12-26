export declare function isCurrentRunnerLocationRequest(
  requestEpoch: number,
  currentEpoch: number,
): boolean;

export declare function isRunnerFixTimestampOrdered(
  previousCapturedAtMs: number | null,
  nextCapturedAtMs: number,
): boolean;

export declare function shouldAnimateRunnerFix(
  previousCapturedAtMs: number | null,
  previousIsFresh: boolean,
  nextCapturedAtMs: number,
  nextIsFresh: boolean,
): boolean;

export declare function getRunnerMarkerRotation(
  headingDegrees: number | null,
  speedMetersPerSecond: number | null,
  isFresh: boolean,
  transportType: "bicycle" | "motorbike" | "vehicle" | null | undefined,
): number | null;

export declare function shouldFrameCustomerTrackingRoute(
  mapReady: boolean,
  viewportHeight: number,
  routePointCount: number,
  routeNeedsFrame: boolean,
): boolean;

export declare function getRunnerTransportMarkerType(
  vehicleType: string | null | undefined,
): "bicycle" | "motorbike" | "vehicle" | null;
