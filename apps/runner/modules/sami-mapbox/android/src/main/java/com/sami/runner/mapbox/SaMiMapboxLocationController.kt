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
 * Camera behavior — Google-Maps-style in every mode:
 *
 * • follow mode:
 *   Follows the puck north-up, keeps the Runner above the
 *   bottom card, does not rotate with course.
 *
 * • navigation mode:
 *   Follows the puck with bearing = course. Zoom adapts to
 *   speed (17.3 at rest → 15.3 at highway speed). Runner sits
 *   above the bottom card, route extends forward.
 *
 * • free mode:
 *   No camera control. Route preview owns the frame.
 *
 * The same controller handles incoming-errand preview
 * (cameraMode="navigation", navigationActive=false), active
 * navigation (navigationActive=true), and idle dashboard follow
 * (cameraMode="follow"). No camera takeover between modes beyond
 * the first tick.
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
    private var lastCameraMode: String? = null

    init {
        mapView.location.setLocationProvider(provider)

        mapView.location.updateSettings {
            locationPuck = createDefault2DPuck(withBearing = true)
            puckBearing = PuckBearing.COURSE
            puckBearingEnabled = true
            enabled = false
        }
    }

    fun update(config: SaMiMapboxConfig) {
        val enabled = config.showUserLocation && config.hasUserLocation

        mapView.location.updateSettings {
            puckBearing = PuckBearing.COURSE
            puckBearingEnabled = true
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
        // SaMi's single location stream, regardless of whether the map is
        // currently visible.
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

        // A mode change always takes over the camera immediately, even if
        // no new fix has arrived. This is what makes the transition from
        // wide preview → Google-Maps follow feel instant instead of
        // waiting for the next tick.
        val modeChanged = lastCameraMode != config.cameraMode
        if (modeChanged) {
            lastCameraMode = config.cameraMode
        }

        // In free mode, the route-fit camera owns the frame. Do not
        // override it unless the screen explicitly asked for a recenter.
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

        // Rotate with GPS course only when moving. Below walking speed,
        // course is noise and rotating would feel jittery.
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
            !modeChanged &&
            !locationMoved &&
            !headingChanged &&
            !zoomChanged &&
            !explicitRecenter
        ) {
            return
        }

        val now = System.currentTimeMillis()

        if (
            !modeChanged &&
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
                        when {
                            explicitRecenter -> RECENTER_ANIMATION_MS
                            modeChanged -> MODE_CHANGE_ANIMATION_MS
                            else -> FOLLOW_ANIMATION_MS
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
     * Speed-based zoom matched to Google Maps:
     *   • At rest            → 17.3  (neighborhood detail)
     *   • Slow city (20 km/h) → ~16.8
     *   • Urban (40 km/h)     → ~16.3
     *   • Suburban (70 km/h)  → ~15.8
     *   • Highway (90 km/h)   → 15.3
     */
    private fun navigationZoom(speedMetersPerSecond: Double): Double {
        return when {
            speedMetersPerSecond < 2.5 -> 17.3
            speedMetersPerSecond < 7.0 -> 16.8
            speedMetersPerSecond < 13.0 -> 16.3
            speedMetersPerSecond < 22.0 -> 15.8
            else -> 15.3
        }
    }

    /**
     * Google Maps-style viewport padding.
     *
     * FollowPuck centers the puck inside (top, H - bottom). We want the
     * puck at roughly 40-45% from the top so the route extends upward
     * into the upper half of the screen, and the card stays out of the
     * puck's way.
     *
     *     topPadding + (H - bottomPadding - topPadding) / 2 = puckY
     *
     * Solving for puckY ≈ 0.42H:
     *     topPadding - bottomPadding = -0.16H
     *     topPadding = bottomPadding - 0.16H
     *
     * With bottomPadding = card (0.42H) + 24dp breathing:
     *     topPadding ≈ 0.26H + 24dp
     *
     * The old code used a fixed topPadding of 72dp, which combined with
     * a 340-470dp bottomPadding pushed the puck into the top third of
     * the screen. That is not Google Maps behavior. The ratios below
     * keep the puck near the card, with route visible above.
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

        // Card height as a fraction of the screen. The incoming errand
        // card is roughly 40% of the viewport on standard phones; active
        // navigation keeps the same card. Both render the puck above it.
        val panelHeightDp = (screenHeightDp * PREVIEW_PANEL_RATIO).coerceIn(
            PREVIEW_PANEL_MIN_HEIGHT_DP,
            PREVIEW_PANEL_MAX_HEIGHT_DP,
        )

        // Top padding is a fraction of the screen, not a fixed dp value.
        // This scales correctly on both compact phones and tall tablets.
        val topPadding = height * TOP_PADDING_RATIO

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
        lastCameraMode = null
    }

    private companion object {
        // ── Camera movement gating ───────────────────────────────────────
        const val MIN_CAMERA_MOVEMENT_METERS = 1.5
        const val MIN_CAMERA_UPDATE_INTERVAL_MS = 350L

        const val MIN_HEADING_SPEED_METERS_PER_SECOND = 1.0
        const val MIN_HEADING_CHANGE_DEGREES = 3.0
        const val MIN_ZOOM_CHANGE = 0.20

        const val MIN_NAVIGATION_ZOOM = 14.5
        const val MAX_NAVIGATION_ZOOM = 18.0

        // ── Animation duration ───────────────────────────────────────────
        //
        // Google Maps uses ~350-400ms transitions. The old 520ms felt
        // sluggish on every follow tick.
        const val FOLLOW_ANIMATION_MS = 400L
        const val RECENTER_ANIMATION_MS = 600L
        const val MODE_CHANGE_ANIMATION_MS = 500L

        // ── Viewport padding ─────────────────────────────────────────────
        //
        // Card height (as a fraction of screen) matched to the incoming
        // errand card. The old 0.52 overshot by ~50%, pushing the puck
        // into the top third of the screen.
        const val PREVIEW_PANEL_RATIO = 0.42
        const val PREVIEW_PANEL_MIN_HEIGHT_DP = 300.0
        const val PREVIEW_PANEL_MAX_HEIGHT_DP = 380.0
        const val PANEL_EXTRA_PADDING_DP = 24.0

        // Top padding as a fraction of screen. Combined with the bottom
        // padding above, this positions the puck at ~42-45% from the
        // top with route visible ahead. Google Maps shows the puck at
        // ~55-60% (smaller card); 40-45% is the closest we can get
        // while keeping a 40% card clear.
        const val TOP_PADDING_RATIO = 0.26

        const val HORIZONTAL_PADDING_DP = 24.0
        const val MAX_HORIZONTAL_PADDING_RATIO = 0.10
        const val MIN_VISIBLE_MAP_RATIO = 0.14
    }
}