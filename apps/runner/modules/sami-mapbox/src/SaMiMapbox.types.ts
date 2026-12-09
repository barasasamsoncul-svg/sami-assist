import type { StyleProp, ViewStyle } from "react-native";

export type SaMiMapRenderSurface = "texture";

export type SaMiMapCameraMode = "free" | "follow" | "navigation";
export type SaMiPuckBearing = "course" | "heading";
export type SaMiRouteProfile = "driving-traffic" | "cycling";
export type SaMiRoutePreference = "shortest" | "fastest";
export type SaMiRoutePreviewMode = "default" | "incoming" | "pickup";
export type SaMiMapStylePreset = "day" | "night";

// ── Map lifecycle ─────────────────────────────────────────────────────

export type SaMiMapReadyEvent = {
  ready: boolean;
  styleLoaded?: boolean;
  firstFrameRendered?: boolean;
  renderSurface?: SaMiMapRenderSurface;
  width?: number;
  height?: number;
  generation?: number;
};

export type SaMiMapErrorEvent = {
  message: string;
};

export type SaMiMapDiagnosticEvent = {
  level: "info" | "warning" | "error";
  code: string;
  message: string;
  timestamp: number;
  surface?: SaMiMapRenderSurface;
};

// ── Camera & interaction ──────────────────────────────────────────────

export type SaMiCameraEvent = {
  latitude: number;
  longitude: number;
  zoom: number;
  bearing: number;
  pitch: number;
};

export type SaMiMapTapEvent = {
  latitude: number;
  longitude: number;
};

// ── Location ──────────────────────────────────────────────────────────

export type SaMiMapLocationEvent = {
  latitude: number;
  longitude: number;

  /** GPS direction of travel. */
  bearing: number | null;

  /** Independent device compass heading. */
  compassHeading?: number | null;

  /** Expo compass calibration status. */
  compassCalibration?: number | null;

  /** Timestamp of the most recent compass reading, in milliseconds. */
  compassTimestamp?: number | null;

  speedMetersPerSecond: number | null;
  horizontalAccuracyMeters: number | null;
  timestamp: number;
  enhanced: boolean;
};

// ── Navigation & routing ──────────────────────────────────────────────

export type SaMiNavigationCameraState =
  | "IDLE"
  | "TRANSITION_TO_FOLLOWING"
  | "FOLLOWING"
  | "TRANSITION_TO_OVERVIEW"
  | "OVERVIEW";

export type SaMiNavigationStatusEvent = {
  active: boolean;
  mode: "free_drive" | "active_guidance" | "idle";
  cameraState?: SaMiNavigationCameraState;
  /** Native Mapbox compass orientation state. */
  northUp?: boolean;
};

export type SaMiRouteStatus =
  | "idle"
  | "waiting_for_location"
  | "requesting"
  | "active"
  | "error";

/**
 * One leg of a route. When a route carries a waypoint
 * (e.g. runner → pickup → dropoff), each leg reports its own
 * duration and distance so screens can present per-leg ETAs
 * without recomputing.
 *
 * All values are road-based (Mapbox Directions), never straight-line.
 * Units: `durationSeconds` in seconds, `distanceMeters` in metres.
 */
export type SaMiRouteLegSummary = {
  durationSeconds: number;
  distanceMeters: number;
};

export type SaMiRouteChangedEvent = {
  status: SaMiRouteStatus;
  destinationLabel?: string;
  message?: string | null;

  /**
   * Full-route summary, origin → final destination.
   *
   * - When a waypoint is set, this is the sum of `waypointLeg` and
   *   `destinationLeg` (i.e. origin → waypoint → destination).
   * - When no waypoint is set, this is the single route from origin
   *   to destination and `waypointLeg` / `destinationLeg` are absent.
   */
  routeDistanceMeters?: number | null;
  routeDurationSeconds?: number | null;
  /** True when Mapbox returned at least one alternate route candidate. */
  alternativeRoutesAvailable?: boolean;

  /**
   * Origin → waypoint leg. Present only when the map is rendering a
   * waypoint route.
   *
   * Screens should prefer this leg's values when displaying the
   * "to pickup" ETA and distance. Fall back to `routeDurationSeconds` /
   * `routeDistanceMeters` when this field is absent.
   */
  waypointLeg?: SaMiRouteLegSummary | null;

  /**
   * Waypoint → final destination leg. Present only when the map is
   * rendering a waypoint route.
   *
   * This is the road distance and duration of the route after the
   * Runner reaches the waypoint.
   */
  destinationLeg?: SaMiRouteLegSummary | null;

  // ── Progress along the full route ─────────────────────────────────
  distanceRemainingMeters?: number;
  durationRemainingSeconds?: number;
  /** Traffic delay compared with typical remaining journey time. */
  trafficDelaySeconds?: number;
  /** Mapbox live-traffic ETA severity, when supported by the route profile and region. */
  trafficLevel?: "unknown" | "normal" | "moderate" | "heavy" | "severe";
  fractionTraveled?: number;

  /** Projection of the matched location onto the active route. */
routeProjectionAlongMeters?: number | null;
routeProjectionRemainingMeters?: number | null;
routeProjectionDeviationMeters?: number | null;
routeProjectionBearingDegrees?: number | null;

  // ── Next maneuver ─────────────────────────────────────────────────
  nextInstruction?: string | null;
  secondaryInstruction?: string | null;
  stepDistanceRemainingMeters?: number | null;
  stepDurationRemainingSeconds?: number | null;
  stepFractionTraveled?: number | null;
  routeProgressState?: string | null;
  offRouteStatus?:
  | "on_route"
  | "suspected_off_route"
  | "off_route"
  | "recovering";

offRouteConfirmed?: boolean;
mapboxOffRoute?: boolean;

offRouteDeviationMeters?: number | null;
offRouteHeadingDifferenceDegrees?: number | null;

offRouteCandidateSamples?: number;
offRouteRecoverySamples?: number;
maneuverType?: string | null;
maneuverModifier?: string | null;
maneuverExit?: number | null;

/**
 * One-shot: `true` only on the event that reaches the final leg's
 * destination. `false` on every other event. Reset on new route,
 * new waypoint, reattachment and dispose.
 *
 * Screens use this to show the "You have arrived" banner, vibrate,
 * or transition to the completion UI.
 */
arrivalNotice?: boolean;

/**
 * One-shot: `true` only on the event that reaches a non-final leg's
 * endpoint (pickup on a two-leg route). `false` on every other event.
 * Never `true` for single-leg routes.
 *
 * Screens use this to show "You've arrived at pickup" while the
 * Runner continues to the drop-off.
 */
waypointArrivalNotice?: boolean;
};

export type SaMiVoiceInstructionChangedEvent = {
  instruction: string;
  ssmlAnnouncement?: string | null;
  muted: boolean;
  timestamp: number;

  /**
   * `true` on the event that starts audio playback;
   * `false` on the event that finishes it.
   * Absent on instruction-only events (mute toggle, etc.).
   *
   * Screens use this to drive a "speaking" indicator, or to defer
   * other UI updates while voice is active.
   */
  speaking?: boolean;

  /**
   * Present only when speech synthesis failed and the SDK has no
   * device-TTS fallback. `instruction` on the same event carries
   * the intended text.
   *
   * Screens can show "Voice unavailable" or log for support.
   */
  voiceError?: string | null;
};

// ── View contract ─────────────────────────────────────────────────────

/**
 * Public SaMi Maps view contract.
 *
 * Route rendering:
 *
 *   1. Single-leg
 *      Set `hasRouteDestination` + `routeDestination*`. The map draws
 *      origin → destination and emits `routeDurationSeconds` /
 *      `routeDistanceMeters` for the whole route.
 *
 *   2. Two-leg with waypoint
 *      Additionally set `hasRouteWaypoint` + `routeWaypoint*`. The map
 *      draws origin → waypoint → destination and emits both the total
 *      summary AND per-leg `waypointLeg` / `destinationLeg` breakdowns.
 *
 * The incoming offer preview is single-leg: Runner → pickup.
 *
  * Navigation may use perspective pitch; Standard basemap 3D objects are disabled.
 */
export type SaMiMapboxViewProps = {
  style?: StyleProp<ViewStyle>;

  // ── Map configuration ─────────────────────────────────────────────
  accessToken: string;
  mapStyleURL?: string;
  /** Lighting preset applied to the Mapbox Standard basemap. */
  mapStylePreset?: SaMiMapStylePreset;
  initialLatitude?: number;
  initialLongitude?: number;
  initialZoom?: number;
  initialBearing?: number;
  renderSurface?: SaMiMapRenderSurface;

  /** Dashboard focus gates follow-camera movement; it does not stop the location task. */
  screenActive?: boolean;

  // ── Runner location ───────────────────────────────────────────────
  /** Feed the live fix from SaMi Location into Mapbox's puck. */
  hasUserLocation?: boolean;
  userLatitude?: number;
  userLongitude?: number;

  /** GPS direction of travel, not device compass orientation. */
  userBearing?: number;

  /** True when `userBearing` contains a valid GPS course. */
  hasUserBearing?: boolean;

  userSpeedMetersPerSecond?: number;
  userHorizontalAccuracyMeters?: number;

  /** Original GPS fix timestamp, in milliseconds since Unix epoch. */
  userLocationTimestamp?: number;

  /**
   * Independent device compass heading in degrees.
   * This is not the GPS direction of travel.
   */
  userCompassHeading?: number;

  /** True when `userCompassHeading` contains a valid heading. */
  hasUserCompassHeading?: boolean;

  /** Expo compass calibration status associated with the heading. */
  userCompassCalibration?: number;

  /** Timestamp of the compass reading, in milliseconds. */
  userCompassTimestamp?: number;

  recenterRequestId?: number;
  overviewRequestId?: number;
  /** Locks the following camera to north-up; false follows the road-matched course. */
  northUp?: boolean;

  // ── Location UI ───────────────────────────────────────────────────
  /** Enables the location puck when a valid SaMi Location fix is available. */
  showUserLocation?: boolean;
/**
 * Controls Mapbox's built-in compass. `true` (default) shows the
 * compass below the status bar. `false` hides it — useful for
 * focused navigation views and incoming-errand preview.
 */
showCompass?: boolean;
/**
 * @deprecated The scale bar is permanently removed from the map
 * (see `Plugin.MAPBOX_SCALEBAR_PLUGIN_ID` exclusion in the
 * renderer). The prop is retained for API compatibility but has
 * no effect on either platform.
 */
showScaleBar?: boolean;

  // ── Navigation ────────────────────────────────────────────────────
  /** Enables SaMi's Mapbox Navigation session; it consumes SaMi Location fixes only. */
  navigationActive?: boolean;
  /** Follow the injected SaMi Location fix when set to follow/navigation. */
  cameraMode?: SaMiMapCameraMode;
  /** Location puck orientation supplied by SaMi Location. */
  puckBearing?: SaMiPuckBearing;
  /** Enables the Mapbox puck pulse while the Runner is sharing location. */
  locationPulsingEnabled?: boolean;

  /**
   * Controls preview-only route presentation.
   *
   * "incoming" selects the shortest-distance route from Mapbox's available
   * alternatives and enables the incoming pickup marker. The default keeps
   * existing route-selection behavior for all other map experiences.
   */
  routePreviewMode?: SaMiRoutePreviewMode;

  // ── Single-leg route ──────────────────────────────────────────────
  /** Final destination; null/false clears the active route. */
  hasRouteDestination?: boolean;
  routeDestinationLatitude?: number;
  routeDestinationLongitude?: number;
  routeDestinationLabel?: string;
  routeProfile?: SaMiRouteProfile;
  /** Select primary route by road distance or traffic-adjusted duration. */
  routePreference?: SaMiRoutePreference;

  // ── Waypoint (optional second leg) ────────────────────────────────
  /**
   * When true, the route becomes origin → waypoint → destination.
   * Requires `hasRouteDestination` to also be true; ignored otherwise.
   *
   * When set, `onRouteChanged` emits per-leg summaries via
   * `waypointLeg` and `destinationLeg` in addition to the totals.
   */
  hasRouteWaypoint?: boolean;
  routeWaypointLatitude?: number;
  routeWaypointLongitude?: number;
  routeWaypointLabel?: string;

  /** Mutes spoken instructions while preserving visual guidance. */
  voiceGuidanceMuted?: boolean;

  // ── Events ────────────────────────────────────────────────────────
  onMapReady?: (event: { nativeEvent: SaMiMapReadyEvent }) => void;
  onMapError?: (event: { nativeEvent: SaMiMapErrorEvent }) => void;
  onMapDiagnostic?: (event: { nativeEvent: SaMiMapDiagnosticEvent }) => void;
  onCameraChanged?: (event: { nativeEvent: SaMiCameraEvent }) => void;
  onMapTap?: (event: { nativeEvent: SaMiMapTapEvent }) => void;

/**
 * Raw + enhanced location events.
 *
 * - iOS: fires for both enhanced (map-matched) and raw GPS fixes.
 * - Android: does not currently fire — the location stream is
 *   consumed internally by the puck and NavigationCamera controllers.
 *
 * Prefer `onCameraChanged` and `onRouteChanged` for location-derived
 * UI. Reserve this for debug screens that need raw feed visibility.
 */
onLocationChanged?: (event: { nativeEvent: SaMiMapLocationEvent }) => void;
  onNavigationStatusChanged?: (event: {
    nativeEvent: SaMiNavigationStatusEvent;
  }) => void;
  onRouteChanged?: (event: { nativeEvent: SaMiRouteChangedEvent }) => void;
  onVoiceInstructionChanged?: (event: {
    nativeEvent: SaMiVoiceInstructionChangedEvent;
  }) => void;
};