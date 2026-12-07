package com.sami.runner.mapbox

import com.mapbox.geojson.Point
import com.mapbox.maps.CameraOptions
import com.mapbox.maps.MapView
import com.mapbox.maps.plugin.gestures.gestures

/** Camera configuration for the standalone 2D SaMi Maps renderer. */
internal object SaMiMapboxCameraController {
    fun createInitialCamera(config: SaMiMapboxConfig): CameraOptions {
        // Google Maps behaviour: start at the runner's actual position
        // the moment a fix exists, not at a configured default. Falls
        // back to the configured initial coordinates while the first
        // GPS fix is still in flight.
        val centerLatitude = if (config.hasUserLocation) {
            config.userLatitude
        } else {
            config.initialLatitude
        }

        val centerLongitude = if (config.hasUserLocation) {
            config.userLongitude
        } else {
            config.initialLongitude
        }

        // North-up mode overrides the initial bearing. Matches Google
        // Maps, which starts facing north when north-up is enabled
        // regardless of what the compass is pointing at.
        val bearing = if (config.northUp) {
            0.0
        } else {
            normalizeBearing(config.initialBearing)
        }

        return CameraOptions.Builder()
            .center(Point.fromLngLat(centerLongitude, centerLatitude))
            .zoom(config.initialZoom.coerceIn(2.0, 20.0))
            .bearing(bearing)
            // Initial and dashboard camera starts top-down.
            // NavigationCamera applies perspective pitch during active guidance.
            .pitch(0.0)
            .build()
    }

    /**
     * One-shot policy applied when the MapView is first created.
     *
     * Pitch is locked by default. This matches the dashboard and
     * incoming-errand preview views, which are deliberately 2D.
     *
     * Active navigation can re-enable pitch via
     * [setPitchGestureEnabled] so the runner can tilt the map the
     * same way Google Maps allows during turn-by-turn guidance.
     */
    fun applyTwoDimensionalGesturePolicy(mapView: MapView) {
        mapView.gestures.pitchEnabled = false
    }

    /**
     * Google Maps parity — manual pitch gesture toggled by camera mode.
     *
     *   • free       — locked (preview)
     *   • follow     — locked (dashboard north-up)
     *   • navigation — unlocked (runner can tilt to see ahead)
     *
     * Called from SaMiMapboxRenderer.syncNavigationState on every
     * cameraMode change. No-ops when the current value matches.
     */
    fun setPitchGestureEnabled(
        mapView: MapView,
        enabled: Boolean,
    ) {
        if (mapView.gestures.pitchEnabled == enabled) return
        mapView.gestures.pitchEnabled = enabled
    }

    fun cameraPayload(mapView: MapView): Map<String, Any> {
        val state = mapView.mapboxMap.cameraState

        return mapOf(
            "latitude" to state.center.latitude(),
            "longitude" to state.center.longitude(),
            "zoom" to state.zoom,
            "bearing" to state.bearing,
            "pitch" to state.pitch,
        )
    }

    private fun normalizeBearing(value: Double): Double {
        val normalized = value % 360.0
        return if (normalized < 0.0) normalized + 360.0 else normalized
    }
}
