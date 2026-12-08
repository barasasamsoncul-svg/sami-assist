
import type { RunnerJob } from "@/api";

export type JobsState = {
  offers: RunnerJob[];
  active: RunnerJob[];
};

export type Coordinates = {
  latitude: number;
  longitude: number;
};

export type ActiveRouteTarget = Coordinates & {
  label: string;
  stage: "pickup" | "delivery";
};

export type MapLocation = Coordinates & {
  /** GPS direction of travel. */
  bearing: number | null;

  /** Independent device compass heading in degrees. */
  compassHeading?: number | null;

  /** Expo compass calibration status. */
  compassCalibration?: number | null;

  /** Timestamp of the compass reading, in milliseconds. */
  compassTimestamp?: number | null;

  speedMetersPerSecond: number | null;
  horizontalAccuracyMeters: number | null;

  /** Timestamp of the original GPS fix, in milliseconds since Unix epoch. */
  timestamp: number;

  enhanced: boolean;
};

export type NavigationMode =
  | "idle"
  | "free_drive"
  | "active_guidance";

export const DEFAULT_COORDINATES: Coordinates = {
  latitude: -1.2921,
  longitude: 36.8219,
};
