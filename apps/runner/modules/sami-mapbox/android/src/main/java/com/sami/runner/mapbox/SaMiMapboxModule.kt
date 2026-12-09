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

            // ── Map configuration ────────────────────────────────────

            Prop("accessToken", "") { view: SaMiMapboxView, value: String ->
                view.setAccessToken(value)
            }

           Prop("mapStyleURL", SaMiMapboxDefaults.STANDARD_STYLE) { view: SaMiMapboxView, value: String ->
    view.setMapStyle(value)
}
             
            Prop("mapStylePreset", "day") { view: SaMiMapboxView, value: String ->
    view.setMapStylePreset(value)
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

            // ── SaMi location ────────────────────────────────────────
            //
            // These properties inject SaMi Location fixes into Mapbox.
            // They do not start another GPS source or trip session.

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

            /** GPS direction of travel. */
            Prop("userBearing", 0.0) { view: SaMiMapboxView, value: Double ->
                view.setUserBearing(value)
            }

            Prop("userSpeedMetersPerSecond", 0.0) { view: SaMiMapboxView, value: Double ->
                view.setUserSpeedMetersPerSecond(value)
            }

            Prop("userHorizontalAccuracyMeters", 0.0) { view: SaMiMapboxView, value: Double ->
                view.setUserHorizontalAccuracyMeters(value)
            }
            
            Prop("userLocationTimestamp", 0.0) { view: SaMiMapboxView, value: Double ->
                 view.setUserLocationTimestamp(value)
            }
            Prop("hasUserBearing", false) { view: SaMiMapboxView, value: Boolean ->
                view.setHasUserBearing(value)
            }

            // ── Independent device compass ───────────────────────────
            //
            // Compass heading is separate from GPS course.

            Prop("userCompassHeading", 0.0) { view: SaMiMapboxView, value: Double ->
                view.setUserCompassHeading(value)
            }

            Prop("hasUserCompassHeading", false) { view: SaMiMapboxView, value: Boolean ->
                view.setHasUserCompassHeading(value)
            }

            Prop("userCompassCalibration", -1.0) { view: SaMiMapboxView, value: Double ->
                view.setUserCompassCalibration(value)
            }

            Prop("userCompassTimestamp", 0.0) { view: SaMiMapboxView, value: Double ->
                view.setUserCompassTimestamp(value)
            }

            Prop("recenterRequestId", 0) { view: SaMiMapboxView, value: Int ->
                view.setRecenterRequestId(value)
            }
            Prop("overviewRequestId", 0) { view: SaMiMapboxView, value: Int ->
                view.setOverviewRequestId(value)
            }
            Prop("northUp", false) { view: SaMiMapboxView, value: Boolean ->
                view.setNorthUp(value)
            }
            // ── Map controls ─────────────────────────────────────────

            Prop("showCompass", true) { view: SaMiMapboxView, value: Boolean ->
                view.setShowCompass(value)
            }

            Prop("showScaleBar", false) { view: SaMiMapboxView, value: Boolean ->
                view.setShowScaleBar(value)
            }

            Prop("screenActive", true) { view: SaMiMapboxView, value: Boolean ->
                view.setScreenActive(value)
            }

            // ── Navigation and preview ────────────────────────────────

            Prop("navigationActive", false) { view: SaMiMapboxView, value: Boolean ->
                view.setNavigationActive(value)
            }

            Prop("cameraMode", "free") { view: SaMiMapboxView, value: String ->
                view.setCameraMode(value)
            }

            Prop("routePreviewMode", "default") { view: SaMiMapboxView, value: String ->
                view.setRoutePreviewMode(value)
            }

            Prop("puckBearing", "course") { view: SaMiMapboxView, value: String ->
                view.setPuckBearing(value)
            }

            Prop("locationPulsingEnabled", false) { view: SaMiMapboxView, value: Boolean ->
                view.setLocationPulsingEnabled(value)
            }

            // ── Single-leg route ─────────────────────────────────────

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

            // ── Waypoint (optional second leg) ───────────────────────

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

            // ── Route and voice settings ──────────────────────────────

            Prop("routeProfile", "driving-traffic") { view: SaMiMapboxView, value: String ->
                view.setRouteProfile(value)
            }

            Prop("routePreference", "shortest") { view: SaMiMapboxView, value: String ->
                view.setRoutePreference(value)
            }

            Prop("voiceGuidanceMuted", false) { view: SaMiMapboxView, value: Boolean ->
                view.setVoiceGuidanceMuted(value)
            }

            // ── Lifecycle ─────────────────────────────────────────────

            OnViewDidUpdateProps { view: SaMiMapboxView ->
                view.applyUpdatedProps()
            }

            OnViewDestroys { view: SaMiMapboxView ->
                view.dispose()
            }
        }
    }
}