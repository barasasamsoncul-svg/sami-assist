package com.sami.runner.mapbox

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Expo registration surface for SaMi's custom native Mapbox view. */
class SaMiMapboxModule : Module() {
    override fun definition() = ModuleDefinition {
        Name("SaMiMapbox")

        View(SaMiMapboxView::class) {
            Name("SaMiMapbox")

            Events(
                "onMapReady",
                "onMapError",
                "onCameraChanged",
                "onMapTap",
                "onLocationChanged",
                "onNavigationStatusChanged",
                "onRouteChanged",
                "onVoiceInstructionChanged",
                "onMapDiagnostic",
            )

            Prop("accessToken", "") { view: SaMiMapboxView, value: String ->
                view.setAccessToken(value)
            }

            Prop("mapStyleURL", SaMiMapboxDefaults.DAY_STYLE) { view: SaMiMapboxView, value: String ->
                view.setMapStyle(value)
            }

            Prop("initialLatitude", SaMiMapboxDefaults.DEFAULT_LATITUDE) { view: SaMiMapboxView, value: Double ->
                view.setInitialLatitude(value)
            }

            Prop("initialLongitude", SaMiMapboxDefaults.DEFAULT_LONGITUDE) { view: SaMiMapboxView, value: Double ->
                view.setInitialLongitude(value)
            }

            Prop("initialZoom", 14.5) { view: SaMiMapboxView, value: Double ->
                view.setInitialZoom(value)
            }

            Prop("initialBearing", 0.0) { view: SaMiMapboxView, value: Double ->
                view.setInitialBearing(value)
            }

            Prop("renderSurface", "texture") { view: SaMiMapboxView, value: String ->
                view.setRenderSurface(value)
            }

            // Location props inject fixes from SaMi Location into the Mapbox
            // puck. They do not start another device-location source or trip session.
            Prop("showUserLocation", false) { view: SaMiMapboxView, value: Boolean ->
                view.setShowUserLocation(value)
            }
            Prop("hasUserLocation", false) { view: SaMiMapboxView, value: Boolean ->
                view.setHasUserLocation(value)
            }
            Prop("userLatitude", -1.2921) { view: SaMiMapboxView, value: Double ->
                view.setUserLatitude(value)
            }
            Prop("userLongitude", 36.8219) { view: SaMiMapboxView, value: Double ->
                view.setUserLongitude(value)
            }
            Prop("userBearing", 0.0) { view: SaMiMapboxView, value: Double ->
                view.setUserBearing(value)
            }
            Prop("userSpeedMetersPerSecond", 0.0) { view: SaMiMapboxView, value: Double ->
                view.setUserSpeedMetersPerSecond(value)
            }
            Prop("userHorizontalAccuracyMeters", 0.0) { view: SaMiMapboxView, value: Double ->
                view.setUserHorizontalAccuracyMeters(value)
            }
            Prop("hasUserBearing", false) { view: SaMiMapboxView, value: Boolean ->
                view.setHasUserBearing(value)
            }
            Prop("recenterRequestId", 0) { view: SaMiMapboxView, value: Int ->
                view.setRecenterRequestId(value)
            }
            Prop("showCompass", true) { view: SaMiMapboxView, value: Boolean ->
                view.setShowCompass(value)
            }
            Prop("showScaleBar", false) { view: SaMiMapboxView, value: Boolean ->
                view.setShowScaleBar(value)
            }
            Prop("screenActive", true) { view: SaMiMapboxView, value: Boolean ->
                view.setScreenActive(value)
            }
            Prop("navigationActive", false) { view: SaMiMapboxView, value: Boolean ->
                view.setNavigationActive(value)
            }
            Prop("cameraMode", "free") { view: SaMiMapboxView, value: String ->
                view.setCameraMode(value)
            }
            Prop("puckBearing", "course") { view: SaMiMapboxView, value: String ->
                view.setPuckBearing(value)
            }
            Prop("locationPulsingEnabled", false) { view: SaMiMapboxView, value: Boolean ->
                view.setLocationPulsingEnabled(value)
            }

            // ── Single-leg route ─────────────────────────────────────
            //
            // Destination is the final stop. Clearing hasRouteDestination
            // returns the map to a preview-only state.
            Prop("hasRouteDestination", false) { view: SaMiMapboxView, value: Boolean ->
                view.setHasRouteDestination(value)
            }
            Prop("routeDestinationLatitude", 0.0) { view: SaMiMapboxView, value: Double ->
                view.setRouteDestinationLatitude(value)
            }
            Prop("routeDestinationLongitude", 0.0) { view: SaMiMapboxView, value: Double ->
                view.setRouteDestinationLongitude(value)
            }
            Prop("routeDestinationLabel", "") { view: SaMiMapboxView, value: String ->
                view.setRouteDestinationLabel(value)
            }

            // ── Waypoint (optional second leg) ────────────────────────
            //
            // When hasRouteWaypoint && hasRouteDestination, the route
            // becomes origin → waypoint → destination. This is what the
            // incoming errand preview uses so the map renders the full
            // pickup → dropoff journey, not just the run to pickup.
            //
            // Waypoint is ignored without a destination — matches the
            // TypeScript contract in SaMiMapbox.types.ts. The renderer
            // forwards these values to SaMiRouteGuidanceController,
            // which emits per-leg summaries (`waypointLeg` /
            // `destinationLeg`) in the route event.
            Prop("hasRouteWaypoint", false) { view: SaMiMapboxView, value: Boolean ->
                view.setHasRouteWaypoint(value)
            }
            Prop("routeWaypointLatitude", 0.0) { view: SaMiMapboxView, value: Double ->
                view.setRouteWaypointLatitude(value)
            }
            Prop("routeWaypointLongitude", 0.0) { view: SaMiMapboxView, value: Double ->
                view.setRouteWaypointLongitude(value)
            }
            Prop("routeWaypointLabel", "") { view: SaMiMapboxView, value: String ->
                view.setRouteWaypointLabel(value)
            }

            Prop("routeProfile", "driving-traffic") { view: SaMiMapboxView, value: String ->
                view.setRouteProfile(value)
            }
            Prop("voiceGuidanceMuted", false) { view: SaMiMapboxView, value: Boolean ->
                view.setVoiceGuidanceMuted(value)
            }

            OnViewDidUpdateProps { view: SaMiMapboxView ->
                view.applyUpdatedProps()
            }

            OnViewDestroys { view: SaMiMapboxView ->
                view.dispose()
            }
        }
    }
}