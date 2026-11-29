
package com.sami.runner.mapbox

import com.mapbox.geojson.Point
import com.mapbox.maps.CameraOptions
import com.mapbox.maps.EdgeInsets
import com.mapbox.maps.MapView
import com.mapbox.maps.plugin.PuckBearing
import com.mapbox.maps.plugin.animation.MapAnimationOptions.Companion.mapAnimationOptions
import com.mapbox.maps.plugin.animation.easeTo
import com.mapbox.maps.plugin.locationcomponent.createDefault2DPuck
import com.mapbox.maps.plugin.locationcomponent.location
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Connects SaMi's single Expo Location stream to Mapbox.
 *
 * Preview:
 * - Displays the live location puck.
 * - Does not take camera control away from the route-preview camera.
 *
 * Active navigation:
 * - Follows the Runner's live location.
 * - Uses the GPS course when it is reliable.
 * - Dynamically adjusts zoom according to speed.
 * - Keeps the Runner visible above the bottom errand panel.
 * - Always uses a flat 2D camera.
 *
 * This controller never starts a second GPS provider.
 */
internal class SaMiMapboxLocationController(
    private val mapView: MapView,
    private val diagnostics: SaMiMapboxDiagnostics,
) {
    private val provider = SaMiMapboxLocationProvider()

    private var lastCameraLatitude: Double? = null
    private var lastCameraLongitude: Double? = null
    private var lastCameraUpdateAt = 0L
    private var lastRecenterRequestId = 0

    init {
        // Register SaMi's provider before enabling the Mapbox location component.
        // This prevents Mapbox from creating a separate device-location stream.
        mapView.location.setLocationProvider(provider)

        mapView.location.updateSettings {
            locationPuck = createDefault2DPuck(withBearing = true)
            puckBearing = PuckBearing.COURSE
            puckBearingEnabled = false
            enabled = false
        }
    }

    fun update(config: SaMiMapboxConfig) {
        val enabled = config.showUserLocation && config.hasUserLocation

        mapView.location.updateSettings {
            puckBearing = PuckBearing.COURSE
            puckBearingEnabled = config.hasUserBearing
            pulsingEnabled = config.locationPulsingEnabled
            this.enabled = enabled
        }

        if (!enabled) return

        val latitude = config.userLatitude
        val longitude = config.userLongitude

        if (
            !latitude.isFinite() ||
            latitude !in -90.0..90.0 ||
            !longitude.isFinite() ||
            longitude !in -180.0..180.0
        ) {
            return
        }

        val speed = config.userSpeedMetersPerSecond
            .takeIf { it.isFinite() && it >= 0.0 }
            ?: 0.0

        val bearing = if (
            config.hasUserBearing &&
            config.userBearing.isFinite()
        ) {
            normalizeBearing(config.userBearing)
        } else {
            null
        }

        // Keep Mapbox's puck and Navigation SDK provider synchronized with
        // SaMi's one location stream, even when this map is not on screen.
        provider.update(
            latitude = latitude,
            longitude = longitude,
            bearing = bearing,
        )

        if (!config.screenActive || !mapView.isAttachedToWindow) return

        val explicitRecenter =
            lastRecenterRequestId != config.recenterRequestId

        val navigationCamera =
            config.navigationActive || config.cameraMode == "navigation"

        val followCamera =
            navigationCamera || config.cameraMode == "follow"

        // Incoming route preview uses cameraMode="free". Its route-fit camera
        // must retain control until the Runner accepts the errand.
        if (!followCamera && !explicitRecenter) return

        val currentCamera = try {
            mapView.mapboxMap.cameraState
        } catch (error: Exception) {
            diagnostics.warning(
                code = "location_camera_state_failed",
                message = error.message
                    ?: "Map camera state could not be read.",
            )
            return
        }

        val currentBearing = normalizeBearing(currentCamera.bearing)

        // Use GPS course only when the Runner is actually moving.
        // At very low speed GPS heading can fluctuate and rotate the map
        // unnecessarily while the Runner is stationary.
        val targetBearing = if (
            navigationCamera &&
            bearing != null &&
            speed >= MIN_HEADING_SPEED_METERS_PER_SECOND
        ) {
            bearing
        } else {
            currentBearing
        }

        val targetZoom = when {
            navigationCamera -> navigationZoom(speed)
            explicitRecenter -> currentCamera.zoom.coerceAtLeast(15.5)
            else -> currentCamera.zoom
        }

        val locationMoved = hasMovedEnough(latitude, longitude)

        val headingChanged =
            navigationCamera &&
                abs(shortestAngleDifference(currentBearing, targetBearing)) >=
                MIN_HEADING_CHANGE_DEGREES

        val zoomChanged =
            navigationCamera &&
                abs(currentCamera.zoom - targetZoom) >= MIN_ZOOM_CHANGE

        if (
            !locationMoved &&
            !headingChanged &&
            !zoomChanged &&
            !explicitRecenter
        ) {
            return
        }

        val now = System.currentTimeMillis()

        // Avoid fighting the map with a new animation for every tiny GPS fix.
        if (
            !explicitRecenter &&
            lastCameraUpdateAt > 0L &&
            now - lastCameraUpdateAt < MIN_CAMERA_UPDATE_INTERVAL_MS
        ) {
            return
        }

        val viewportPadding = if (navigationCamera) {
            navigationViewportPadding()
        } else {
            EdgeInsets(0.0, 0.0, 0.0, 0.0)
        }

        try {
            val cameraOptions = CameraOptions.Builder()
                .center(Point.fromLngLat(longitude, latitude))
                .zoom(targetZoom.coerceIn(MIN_NAVIGATION_ZOOM, MAX_NAVIGATION_ZOOM))
                .bearing(targetBearing)
                .pitch(0.0)
                .padding(viewportPadding)
                .build()

            mapView.mapboxMap.easeTo(
                cameraOptions,
                mapAnimationOptions {
                    duration(
                        if (explicitRecenter) {
                            RECENTER_ANIMATION_MS
                        } else {
                            FOLLOW_ANIMATION_MS
                        },
                    )
                },
            )

            lastCameraLatitude = latitude
            lastCameraLongitude = longitude
            lastCameraUpdateAt = now
            lastRecenterRequestId = config.recenterRequestId
        } catch (error: Exception) {
            diagnostics.warning(
                code = "location_camera_update_failed",
                message = error.message
                    ?: "Map camera could not follow the latest SaMi location fix.",
            )
        }
    }

    /**
     * Speed-based zoom keeps nearby roads readable at low speeds and
     * progressively shows more road ahead as the Runner moves faster.
     */
    private fun navigationZoom(speedMetersPerSecond: Double): Double {
        return when {
            speedMetersPerSecond < 2.5 -> 17.0
            speedMetersPerSecond < 7.0 -> 16.6
            speedMetersPerSecond < 13.0 -> 16.1
            speedMetersPerSecond < 22.0 -> 15.6
            else -> 15.1
        }
    }

    /**
     * The errand information panel covers the lower part of the screen.
     * Camera padding moves the useful map viewport above that obstruction.
     *
     * Padding values are in pixels, as required by Mapbox EdgeInsets.
     */
    private fun navigationViewportPadding(): EdgeInsets {
        val width = mapView.width.toDouble()
        val height = mapView.height.toDouble()

        if (width <= 0.0 || height <= 0.0) {
            return EdgeInsets(0.0, 0.0, 0.0, 0.0)
        }

        val density = mapView.resources.displayMetrics.density
            .takeIf { it.isFinite() && it > 0f }
            ?.toDouble()
            ?: 1.0

        val screenHeightDp = height / density

        // Keep this aligned with the full-screen errand panel.
        val panelHeightDp = (screenHeightDp * PREVIEW_PANEL_RATIO).coerceIn(
            PREVIEW_PANEL_MIN_HEIGHT_DP,
            PREVIEW_PANEL_MAX_HEIGHT_DP,
        )

        val topPadding = minOf(
            TOP_PADDING_DP * density,
            height * MAX_TOP_PADDING_RATIO,
        )

        val horizontalPadding = minOf(
            HORIZONTAL_PADDING_DP * density,
            width * MAX_HORIZONTAL_PADDING_RATIO,
        )

        val desiredBottomPadding =
            (panelHeightDp + PANEL_EXTRA_PADDING_DP) * density

        // Keep some usable map area on shorter devices.
        val minimumVisibleMapHeight = height * MIN_VISIBLE_MAP_RATIO
        val maximumBottomPadding =
            (height - topPadding - minimumVisibleMapHeight).coerceAtLeast(0.0)

        val bottomPadding = desiredBottomPadding.coerceAtMost(
            maximumBottomPadding,
        )

        return EdgeInsets(
            topPadding,
            horizontalPadding,
            bottomPadding,
            horizontalPadding,
        )
    }

    private fun hasMovedEnough(
        latitude: Double,
        longitude: Double,
    ): Boolean {
        val previousLatitude = lastCameraLatitude
        val previousLongitude = lastCameraLongitude

        if (previousLatitude == null || previousLongitude == null) {
            return true
        }

        return distanceMeters(
            previousLatitude,
            previousLongitude,
            latitude,
            longitude,
        ) >= MIN_CAMERA_MOVEMENT_METERS
    }

    private fun distanceMeters(
        latitudeA: Double,
        longitudeA: Double,
        latitudeB: Double,
        longitudeB: Double,
    ): Double {
        val earthRadiusMeters = 6_371_000.0

        val latA = Math.toRadians(latitudeA)
        val latB = Math.toRadians(latitudeB)
        val deltaLat = Math.toRadians(latitudeB - latitudeA)
        val deltaLon = Math.toRadians(longitudeB - longitudeA)

        val a =
            sin(deltaLat / 2.0) * sin(deltaLat / 2.0) +
                cos(latA) * cos(latB) *
                sin(deltaLon / 2.0) * sin(deltaLon / 2.0)

        val safeA = a.coerceIn(0.0, 1.0)
        val c = 2.0 * atan2(sqrt(safeA), sqrt(1.0 - safeA))

        return earthRadiusMeters * c
    }

    private fun normalizeBearing(value: Double): Double {
        val normalized = value % 360.0
        return if (normalized < 0.0) normalized + 360.0 else normalized
    }

    private fun shortestAngleDifference(
        from: Double,
        to: Double,
    ): Double {
        val difference = (to - from + 540.0) % 360.0 - 180.0
        return difference
    }

    fun dispose() {
        runCatching {
            mapView.location.updateSettings {
                enabled = false
            }
        }

        provider.clear()

        lastCameraLatitude = null
        lastCameraLongitude = null
        lastCameraUpdateAt = 0L
    }

    private companion object {
        const val MIN_CAMERA_MOVEMENT_METERS = 1.5
        const val MIN_CAMERA_UPDATE_INTERVAL_MS = 450L

        const val MIN_HEADING_SPEED_METERS_PER_SECOND = 1.0
        const val MIN_HEADING_CHANGE_DEGREES = 3.0
        const val MIN_ZOOM_CHANGE = 0.20

        const val MIN_NAVIGATION_ZOOM = 14.5
        const val MAX_NAVIGATION_ZOOM = 18.0

        const val FOLLOW_ANIMATION_MS = 520L
        const val RECENTER_ANIMATION_MS = 650L

        const val PREVIEW_PANEL_RATIO = 0.52
        const val PREVIEW_PANEL_MIN_HEIGHT_DP = 340.0
        const val PREVIEW_PANEL_MAX_HEIGHT_DP = 470.0
        const val PANEL_EXTRA_PADDING_DP = 24.0

        const val TOP_PADDING_DP = 72.0
        const val HORIZONTAL_PADDING_DP = 24.0

        const val MAX_TOP_PADDING_RATIO = 0.12
        const val MAX_HORIZONTAL_PADDING_RATIO = 0.10
        const val MIN_VISIBLE_MAP_RATIO = 0.14
    }
}
