/**
 * SaMi Mapbox — Expo module barrel.
 *
 * Screens and hooks import the map view and every event/prop type
 * through this single path:
 *
 *   import {
 *     SaMiMapboxView,
 *     type SaMiRouteChangedEvent,
 *     type SaMiMapboxViewProps,
 *   } from "@/modules/sami-mapbox/src";
 *
 * Native surfaces:
 *   iOS    — ios/SaMiMapboxView.swift + ios/SaMiRouteGuidanceController.swift
 *   Android — SaMiMapboxView.kt + SaMiMapboxRenderer.kt + SaMiRouteGuidanceController.kt
 *
 * Type contract:
 *   ./SaMiMapbox.types.ts  — the only source of truth for prop shapes
 *   and event payloads. Adding a new prop or event = declare it in
 *   types.ts AND list it here. Nothing else in the app needs to change.
 */

export { default as SaMiMapboxView } from "./SaMiMapboxView";

export type {
  // ── View contract ──────────────────────────────────────────────────
  SaMiMapboxViewProps,
  SaMiMapRenderSurface,
  SaMiMapCameraMode,
  SaMiPuckBearing,
  SaMiRouteProfile,
  SaMiRoutePreference,
  SaMiRoutePreviewMode,
  SaMiMapStylePreset,
  SaMiRouteStatus,

  // ── Camera ─────────────────────────────────────────────────────────
  SaMiCameraEvent,

  // ── Diagnostics ────────────────────────────────────────────────────
  SaMiMapReadyEvent,
  SaMiMapErrorEvent,
  SaMiMapDiagnosticEvent,

  // ── Interaction ────────────────────────────────────────────────────
  SaMiMapTapEvent,

  // ── Location ───────────────────────────────────────────────────────
  SaMiMapLocationEvent,

  // ── Navigation ─────────────────────────────────────────────────────
  SaMiNavigationCameraState,
  SaMiNavigationStatusEvent,
  SaMiRouteChangedEvent,
  SaMiVoiceInstructionChangedEvent,

  // ── Route legs (per-leg breakdowns for waypoint routes) ────────────
  SaMiRouteLegSummary,
} from "./SaMiMapbox.types";