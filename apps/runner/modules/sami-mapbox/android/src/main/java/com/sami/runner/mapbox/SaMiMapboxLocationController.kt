package com.sami.runner.mapbox

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.view.View

import com.mapbox.geojson.Point
import com.mapbox.maps.CameraOptions
import com.mapbox.maps.EdgeInsets
import com.mapbox.maps.ImageHolder
import com.mapbox.maps.MapView
import com.mapbox.common.Cancelable
import com.mapbox.android.gestures.MoveGestureDetector
import com.mapbox.maps.plugin.gestures.OnMoveListener
import com.mapbox.maps.plugin.gestures.OnRotateListener
import com.mapbox.maps.plugin.gestures.OnScaleListener
import com.mapbox.maps.plugin.gestures.OnShoveListener
import com.mapbox.android.gestures.RotateGestureDetector
import com.mapbox.android.gestures.StandardScaleGestureDetector
import com.mapbox.android.gestures.ShoveGestureDetector
import com.mapbox.maps.plugin.gestures.gestures
import com.mapbox.maps.plugin.LocationPuck2D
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
 * Heading policy:
 * - Reliable GPS course is preferred while moving.
 * - A fresh, calibrated device compass is used when stationary
 *   or when GPS course is unavailable.
 * - Stale or invalid compass readings are ignored.
 *
 * Incoming preview location marker:
 * - Uses a larger custom 2D directional arrow.
 * - The arrow rotates using the bearing supplied by SaMi Location.
 * - White outline improves visibility against different road surfaces.
 *
 * Camera behavior:
 * - Follow mode: north-up camera.
 * - Navigation mode: follows the Runner and rotates using the
 *   selected heading source.
 * - Free mode: route preview owns the camera.
 *
 * Follow and preview remain flat; active navigation uses a fixed,
 * gentle perspective pitch without extruded 3D buildings. This controller
 * never starts another device GPS or compass provider.
 */
internal class SaMiMapboxLocationController(
    private val mapView: MapView,
    private val diagnostics: SaMiMapboxDiagnostics,
) {
    private val provider = SaMiMapboxLocationProvider()

    private val defaultLocationPuck =
        createDefault2DPuck(withBearing = true)

    /**
     * Custom bearing image used only for incoming errand previews.
     * The image points north by default; Mapbox rotates it using
     * PuckBearing.COURSE and the bearing supplied by SaMi Location.
     */
    private val incomingRunnerPuck = LocationPuck2D(
        bearingImage = ImageHolder.from(
            createIncomingRunnerArrowBitmap(),
        ),
    )

    private data class MatchedLocationFix(
        val latitude: Double,
        val longitude: Double,
        val bearing: Double?,
        val receivedAtMillis: Long,
    )

    private var latestConfig: SaMiMapboxConfig? = null
    private var matchedLocationFix: MatchedLocationFix? = null

    private data class NavigationMotionSample(
        val latitude: Double,
        val longitude: Double,
        val timestampMillis: Long,
        val movementBearing: Double?,
    )

    private var previousNavigationMotionSample: NavigationMotionSample? = null
    private var consistentNavigationMotionFixes = 0
    private var navigationMovementConfirmed = false

    private var lastCameraLatitude: Double? = null
    private var lastCameraLongitude: Double? = null
    private var lastCameraUpdateAt = 0L
    private var lastRecenterRequestId = 0
    private var lastCameraMode: String? = null

    // Navigation follow yields to deliberate map exploration. The override
    // remains active after finger-up so GPS updates cannot snap the map back.
    private var manualNavigationCameraOverride = false
    private var navigationCameraRequested = false
    private var cameraEaseCancelable: Cancelable? = null
    private var smoothedNavigationBearing: Double? = null

    private fun yieldNavigationCameraToGesture() {
        if (!navigationCameraRequested) return
        cameraEaseCancelable?.cancel()
        cameraEaseCancelable = null
        manualNavigationCameraOverride = true
    }

    // The shared map view is resized as the errand sheet expands/collapses.
    // Invalidate the previous camera fix so the next live location update
    // reapplies the navigation framing for the new viewport dimensions.
    private val mapPanGestureListener = object : OnMoveListener {
        override fun onMoveBegin(detector: MoveGestureDetector) {
            if (navigationCameraRequested) {
                // Let the native map own the camera while the user explores.
                yieldNavigationCameraToGesture()
            }
        }

        // false lets Mapbox perform the user's pan normally.
        override fun onMove(detector: MoveGestureDetector): Boolean = false

        override fun onMoveEnd(detector: MoveGestureDetector) {
            // Deliberately keep follow paused until the recenter action.
        }
    }

    private val mapRotateGestureListener = object : OnRotateListener {
        override fun onRotateBegin(detector: RotateGestureDetector) {
            yieldNavigationCameraToGesture()
        }
        override fun onRotate(detector: RotateGestureDetector) = Unit
        override fun onRotateEnd(detector: RotateGestureDetector) = Unit
    }

    private val mapScaleGestureListener = object : OnScaleListener {
        override fun onScaleBegin(detector: StandardScaleGestureDetector) {
            yieldNavigationCameraToGesture()
        }
        override fun onScale(detector: StandardScaleGestureDetector) = Unit
        override fun onScaleEnd(detector: StandardScaleGestureDetector) = Unit
    }

    private val mapShoveGestureListener = object : OnShoveListener {
        override fun onShoveBegin(detector: ShoveGestureDetector) {
            yieldNavigationCameraToGesture()
        }
        override fun onShove(detector: ShoveGestureDetector) = Unit
        override fun onShoveEnd(detector: ShoveGestureDetector) = Unit
    }

    private val mapLayoutChangeListener = View.OnLayoutChangeListener {
        _, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom ->
        val newWidth = right - left
        val newHeight = bottom - top
        val oldWidth = oldRight - oldLeft
        val oldHeight = oldBottom - oldTop

        if (newWidth > 0 && newHeight > 0 &&
            (newWidth != oldWidth || newHeight != oldHeight)
        ) {
            // The errand sheet changes the map viewport while it expands or
            // collapses. Never turn those layout frames into camera recenter
            // requests during navigation; wait for confirmed Runner movement.
            if (lastCameraMode != "navigation") {
                lastCameraLatitude = null
                lastCameraLongitude = null
                lastCameraUpdateAt = 0L
            }
        }
    }

    init {
        mapView.addOnLayoutChangeListener(mapLayoutChangeListener)
        mapView.gestures.addOnMoveListener(mapPanGestureListener)
        mapView.gestures.addOnRotateListener(mapRotateGestureListener)
        mapView.gestures.addOnScaleListener(mapScaleGestureListener)
        mapView.gestures.addOnShoveListener(mapShoveGestureListener)
        mapView.gestures.updateSettings {
            scrollEnabled = true
            scrollDecelerationEnabled = true
            pinchToZoomEnabled = true
            pinchToZoomDecelerationEnabled = true
            rotateEnabled = true
            rotateDecelerationEnabled = true
            pitchEnabled = true
            quickZoomEnabled = true
        }
        mapView.location.setLocationProvider(provider)

        mapView.location.updateSettings {
            locationPuck = defaultLocationPuck
            puckBearing = PuckBearing.COURSE
            puckBearingEnabled = true
            enabled = false
        }
    }

    fun update(config: SaMiMapboxConfig) {
        navigationCameraRequested =
            config.navigationActive || config.cameraMode == "navigation"
        latestConfig = config
        val navigationSessionActive =
            config.navigationActive || config.cameraMode == "navigation"
        val matchedLocation = matchedLocationFix?.takeIf {
            navigationSessionActive &&
                System.currentTimeMillis() - it.receivedAtMillis <= MATCHED_LOCATION_MAX_AGE_MS
        }

        val enabled =
            config.showUserLocation && config.hasUserLocation

        val selectedPuck =
            if (
                config.routePreviewMode == "incoming" ||
                config.routePreviewMode == "pickup" ||
                config.cameraMode == "navigation"
            ) {
                incomingRunnerPuck
            } else {
                defaultLocationPuck
            }

        mapView.location.updateSettings {
            locationPuck = selectedPuck
            puckBearing = PuckBearing.COURSE
            puckBearingEnabled = true
            pulsingEnabled = config.locationPulsingEnabled
            this.enabled = enabled
        }

        if (!enabled) return

        val latitude = matchedLocation?.latitude ?: config.userLatitude
        val longitude = matchedLocation?.longitude ?: config.userLongitude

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

        val navigationCameraSession =
            config.navigationActive || config.cameraMode == "navigation"
        val movementConfirmed = if (navigationCameraSession) {
            updateNavigationMovementConfidence(
                latitude = latitude,
                longitude = longitude,
                speedMetersPerSecond = speed,
                horizontalAccuracyMeters = config.userHorizontalAccuracyMeters,
                nowMillis = System.currentTimeMillis(),
            )
        } else {
            resetNavigationMovementConfidence()
            false
        }

        val matchedBearing = matchedLocation?.bearing?.takeIf {
            it.isFinite() && it >= 0.0 && it < 360.0
        }
        val gpsCourse = matchedBearing ?: if (
            config.hasUserBearing &&
            config.userBearing.isFinite() &&
            config.userBearing >= 0.0 &&
            config.userBearing < 360.0
        ) {
            normalizeBearing(config.userBearing)
        } else {
            null
        }

        val compassHeading = freshCompassHeading(config)

        /*
         * Select the bearing supplied to Mapbox's 2D location puck.
         *
         * Moving: GPS course has priority.
         * Stationary: calibrated device compass has priority.
         * Fallback: retain GPS course when compass is unavailable.
         */
        val puckBearing = when {
            navigationCameraSession && movementConfirmed &&
                speed >= MIN_HEADING_SPEED_METERS_PER_SECOND &&
                gpsCourse != null -> gpsCourse

            navigationCameraSession -> null

            speed >= MIN_HEADING_SPEED_METERS_PER_SECOND &&
                gpsCourse != null -> gpsCourse

            compassHeading != null -> compassHeading

            else -> gpsCourse
        }

        // Keep Mapbox's puck synchronized with SaMi's single location
        // stream. No device location provider is created here.
        provider.update(
            latitude = latitude,
            longitude = longitude,
            bearing = puckBearing,
        )

        if (!config.screenActive || !mapView.isAttachedToWindow) return

        val explicitRecenter =
            lastRecenterRequestId != config.recenterRequestId

        if (explicitRecenter) {
            manualNavigationCameraOverride = false
        }

        val navigationCamera =
            config.navigationActive ||
                config.cameraMode == "navigation"

        val followCamera =
            navigationCamera ||
                config.cameraMode == "follow"

        // A mode change takes over camera ownership immediately.
        val modeChanged = lastCameraMode != config.cameraMode

        if (modeChanged) {
            lastCameraMode = config.cameraMode
            manualNavigationCameraOverride = false
        }

        // A user pan takes camera ownership for this navigation view. This
        // prevents automatic GPS/matcher updates from fighting the gesture.
        if (navigationCamera && manualNavigationCameraOverride && !explicitRecenter) {
            return
        }

        // In free mode, the route-fit camera owns the frame.
        if (!followCamera && !explicitRecenter) return

        if (
            navigationCamera &&
            !movementConfirmed &&
            !modeChanged &&
            !explicitRecenter
        ) {
            return
        }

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

        val currentBearing =
            normalizeBearing(currentCamera.bearing)

        // Recenter and mode changes should resume from the user's current
        // camera orientation, not a stale pre-gesture smoothing value.
        if (explicitRecenter || modeChanged) {
            smoothedNavigationBearing = currentBearing
        }

        /*
         * Navigation camera orientation policy:
         *
         * 1. Use GPS course while moving at a reliable speed.
         * 2. Otherwise use a fresh calibrated compass heading.
         * 3. If neither is reliable, retain the current camera bearing.
         *
         * Follow mode intentionally remains north-up.
         */
        // In navigation mode, rotate only after real movement is confirmed.
        // A stationary compass is intentionally not allowed to spin the map.
        val navigationHeading = if (
            movementConfirmed &&
                speed >= MIN_HEADING_SPEED_METERS_PER_SECOND &&
                gpsCourse != null
        ) {
            gpsCourse
        } else {
            null
        }

        val targetBearing = if (navigationCamera && navigationHeading != null) {
            val previousBearing = smoothedNavigationBearing ?: currentBearing
            val headingDelta = shortestAngleDifference(previousBearing, navigationHeading)
            normalizeBearing(
                previousBearing + headingDelta * NAVIGATION_BEARING_SMOOTHING_FACTOR,
            ).also { smoothedNavigationBearing = it }
        } else {
            currentBearing.also { smoothedNavigationBearing = it }
        }

        val targetZoom = when {
            navigationCamera && (movementConfirmed || modeChanged || explicitRecenter) ->
                navigationZoom(speed)
            navigationCamera -> currentCamera.zoom
            explicitRecenter -> currentCamera.zoom.coerceAtLeast(15.5)
            else -> currentCamera.zoom
        }

        val locationMoved = if (navigationCamera) {
            movementConfirmed && hasMovedEnough(latitude, longitude)
        } else {
            hasMovedEnough(latitude, longitude)
        }

        val headingChanged =
            navigationCamera &&
                movementConfirmed &&
                abs(
                    shortestAngleDifference(
                        currentBearing,
                        targetBearing,
                    ),
                ) >= MIN_HEADING_CHANGE_DEGREES

        val zoomChanged =
            navigationCamera &&
                (movementConfirmed || modeChanged || explicitRecenter) &&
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
                .zoom(
                    targetZoom.coerceIn(
                        MIN_NAVIGATION_ZOOM,
                        MAX_NAVIGATION_ZOOM,
                    ),
                )
                .bearing(targetBearing)
                .pitch(if (navigationCamera) NAVIGATION_CAMERA_PITCH_DEGREES else 0.0)
                .padding(viewportPadding)
                .build()

            cameraEaseCancelable?.cancel()
            cameraEaseCancelable = mapView.mapboxMap.easeTo(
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
     * Confirms actual travel before allowing the navigation camera to follow.
     * A single GPS jump or compass fluctuation is not enough: the Runner must
     * produce two directionally consistent movement samples with usable
     * location accuracy. This is specifically used by accepted-errand
     * navigation; the incoming preview's one-time route fit is unchanged.
     */
    private fun updateNavigationMovementConfidence(
        latitude: Double,
        longitude: Double,
        speedMetersPerSecond: Double,
        horizontalAccuracyMeters: Double,
        nowMillis: Long,
    ): Boolean {
        if (!latitude.isFinite() || latitude !in -90.0..90.0) {
            resetNavigationMovementConfidence()
            return false
        }
        if (!longitude.isFinite() || longitude !in -180.0..180.0) {
            resetNavigationMovementConfidence()
            return false
        }

        // Reject clearly poor fixes. Zero means accuracy was not supplied.
        if (
            horizontalAccuracyMeters.isFinite() &&
            horizontalAccuracyMeters > 0.0 &&
            horizontalAccuracyMeters > MAX_NAVIGATION_HORIZONTAL_ACCURACY_METERS
        ) {
            resetNavigationMovementConfidence()
            return false
        }

        val previous = previousNavigationMotionSample
        if (previous == null) {
            previousNavigationMotionSample = NavigationMotionSample(
                latitude, longitude, nowMillis, null,
            )
            consistentNavigationMotionFixes = 0
            navigationMovementConfirmed = false
            return false
        }

        val elapsedMillis = nowMillis - previous.timestampMillis
        if (elapsedMillis < MIN_MOTION_SAMPLE_INTERVAL_MS) {
            return navigationMovementConfirmed
        }
        if (elapsedMillis > MAX_MOTION_SAMPLE_GAP_MS) {
            previousNavigationMotionSample = NavigationMotionSample(
                latitude, longitude, nowMillis, null,
            )
            consistentNavigationMotionFixes = 0
            navigationMovementConfirmed = false
            return false
        }

        val displacementMeters = distanceMeters(
            previous.latitude,
            previous.longitude,
            latitude,
            longitude,
        )
        val elapsedSeconds = elapsedMillis / 1000.0
        val measuredSpeed = displacementMeters / elapsedSeconds
        val speedSignalIsMoving = speedMetersPerSecond >= MIN_CONFIRMED_MOVEMENT_SPEED_MPS
        val displacementSignalIsMoving = measuredSpeed >= MIN_CONFIRMED_MOVEMENT_SPEED_MPS

        val maximumPlausibleDisplacement = maxOf(
            12.0,
            maxOf(speedMetersPerSecond, measuredSpeed) * elapsedSeconds * 2.5 + 8.0,
        )

        if (
            displacementMeters < MIN_CONSISTENT_DISPLACEMENT_METERS ||
            displacementMeters > maximumPlausibleDisplacement ||
            (!speedSignalIsMoving && !displacementSignalIsMoving)
        ) {
            previousNavigationMotionSample = NavigationMotionSample(
                latitude, longitude, nowMillis, null,
            )
            consistentNavigationMotionFixes = 0
            navigationMovementConfirmed = false
            return false
        }

        val movementBearing = bearingBetween(
            previous.latitude,
            previous.longitude,
            latitude,
            longitude,
        )
        val directionIsConsistent = previous.movementBearing == null ||
            abs(
                shortestAngleDifference(
                    previous.movementBearing,
                    movementBearing,
                ),
            ) <= MAX_CONSECUTIVE_MOVEMENT_BEARING_DELTA_DEGREES

        consistentNavigationMotionFixes = if (directionIsConsistent) {
            consistentNavigationMotionFixes + 1
        } else {
            1
        }

        previousNavigationMotionSample = NavigationMotionSample(
            latitude,
            longitude,
            nowMillis,
            movementBearing,
        )
        navigationMovementConfirmed =
            consistentNavigationMotionFixes >= REQUIRED_CONSISTENT_MOVEMENT_FIXES

        return navigationMovementConfirmed
    }

    private fun resetNavigationMovementConfidence() {
        previousNavigationMotionSample = null
        consistentNavigationMotionFixes = 0
        navigationMovementConfirmed = false
    }

    private fun bearingBetween(
        latitudeA: Double,
        longitudeA: Double,
        latitudeB: Double,
        longitudeB: Double,
    ): Double {
        val latA = Math.toRadians(latitudeA)
        val latB = Math.toRadians(latitudeB)
        val deltaLongitude = Math.toRadians(longitudeB - longitudeA)
        val y = sin(deltaLongitude) * cos(latB)
        val x = cos(latA) * sin(latB) -
            sin(latA) * cos(latB) * cos(deltaLongitude)
        return normalizeBearing(Math.toDegrees(atan2(y, x)))
    }

    /**
     * Creates a large, flat directional arrow for the incoming
     * offer preview. Its bearing is handled by Mapbox's 2D puck.
     *
     * It is deliberately drawn as a bitmap in code so no additional
     * Android GPS provider, 3D model or external image asset is needed.
     */
    private fun createIncomingRunnerArrowBitmap(): Bitmap {
        val bitmap = Bitmap.createBitmap(
            RUNNER_ARROW_BITMAP_SIZE,
            RUNNER_ARROW_BITMAP_SIZE,
            Bitmap.Config.ARGB_8888,
        )

        val canvas = Canvas(bitmap)

        val outerPath = Path().apply {
            moveTo(48f, 4f)
            lineTo(91f, 83f)
            lineTo(53f, 67f)
            lineTo(48f, 94f)
            lineTo(43f, 67f)
            lineTo(5f, 83f)
            close()
        }

        val shadowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.BLACK
            setShadowLayer(
                5f,
                0f,
                3f,
                Color.argb(95, 0, 0, 0),
            )
        }

        val outlinePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            style = Paint.Style.FILL
        }

        val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.rgb(23, 105, 218)
            style = Paint.Style.FILL
        }

        // Draw a slight shadow, followed by the white outer silhouette.
        canvas.drawPath(outerPath, shadowPaint)
        canvas.drawPath(outerPath, outlinePaint)

        // Inset blue arrow preserves a clean white border.
        val innerPath = Path().apply {
            moveTo(48f, 14f)
            lineTo(79f, 73f)
            lineTo(55f, 62f)
            lineTo(48f, 81f)
            lineTo(41f, 62f)
            lineTo(17f, 73f)
            close()
        }

        canvas.drawPath(innerPath, fillPaint)

        // Small white centre mark makes the runner's exact location
        // easier to identify without obscuring the arrow direction.
        val centrePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            style = Paint.Style.FILL
        }

        canvas.drawCircle(
            48f,
            53f,
            5f,
            centrePaint,
        )

        return bitmap
    }

    /**
     * Receives the Navigation SDK's enhanced position, which is snapped to
     * the active route or the road network when Mapbox can confidently match it.
     * SaMi Location remains the only hardware location source.
     */
    fun updateMatchedLocation(
        latitude: Double,
        longitude: Double,
        bearing: Double?,
    ) {
        if (!latitude.isFinite() || latitude !in -90.0..90.0) return
        if (!longitude.isFinite() || longitude !in -180.0..180.0) return

        val config = latestConfig ?: return
        if (!config.navigationActive && config.cameraMode != "navigation") return

        val safeBearing = bearing?.takeIf {
            it.isFinite() && it >= 0.0 && it < 360.0
        }

        matchedLocationFix = MatchedLocationFix(
            latitude = latitude,
            longitude = longitude,
            bearing = safeBearing,
            receivedAtMillis = System.currentTimeMillis(),
        )

        // Re-run the normal camera path using the matched fix. This preserves
        // all existing screen/lifecycle gates and keeps the puck and camera aligned.
        update(config)
    }

    /**
     * Returns a compass heading only when:
     * - The heading is explicitly marked valid.
     * - The value is a finite angle from 0 through 359.999...
     * - The reading is recent.
     * - Expo reports at least medium calibration.
     */
    private fun freshCompassHeading(
        config: SaMiMapboxConfig,
    ): Double? {
        if (!config.hasUserCompassHeading) return null

        val heading = config.userCompassHeading
        val timestamp = config.userCompassTimestamp
        val calibration = config.userCompassCalibration

        if (
            !heading.isFinite() ||
            heading < 0.0 ||
            heading >= 360.0
        ) {
            return null
        }

        if (!timestamp.isFinite() || timestamp <= 0.0) {
            return null
        }

        if (
            !calibration.isFinite() ||
            calibration < MIN_COMPASS_CALIBRATION
        ) {
            return null
        }

        val age = System.currentTimeMillis() - timestamp

        if (age < 0L || age > MAX_COMPASS_AGE_MS) {
            return null
        }

        return normalizeBearing(heading)
    }

    /**
     * Speed-based zoom:
     * - At rest: 18.0
     * - Slow city: 17.7
     * - Urban: 17.3
     * - Suburban: 16.9
     * - Highway: 16.5
     */
    private fun navigationZoom(
        speedMetersPerSecond: Double,
    ): Double {
        // Keep the runner close enough to read intersections and road labels.
        // Gradually widen the view as speed rises, like a turn-by-turn map.
        return when {
            speedMetersPerSecond < 2.5 -> 18.0
            speedMetersPerSecond < 7.0 -> 17.7
            speedMetersPerSecond < 13.0 -> 17.3
            speedMetersPerSecond < 22.0 -> 16.9
            else -> 16.5
        }
    }

    /**
     * Positions the Runner above the bottom card while retaining
     * enough visible map area for the forward route.
     *
     * All EdgeInsets values are pixels.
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

        // The MapView is already resized to end above the expandable sheet.
        // Do not reserve a second fake bottom panel inside that viewport.
        // A large top look-ahead inset positions the 2D runner puck low in
        // the map, leaving most of the screen to show the real road ahead.
        val topPadding = height * NAVIGATION_TOP_LOOKAHEAD_RATIO
        val bottomPadding = height * NAVIGATION_BOTTOM_SAFE_RATIO

        val horizontalPadding = minOf(
            HORIZONTAL_PADDING_DP * density,
            width * MAX_HORIZONTAL_PADDING_RATIO,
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

        if (
            previousLatitude == null ||
            previousLongitude == null
        ) {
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
        val c = 2.0 * atan2(
            sqrt(safeA),
            sqrt(1.0 - safeA),
        )

        return earthRadiusMeters * c
    }

    private fun normalizeBearing(value: Double): Double {
        val normalized = value % 360.0
        return if (normalized < 0.0) {
            normalized + 360.0
        } else {
            normalized
        }
    }

    private fun shortestAngleDifference(
        from: Double,
        to: Double,
    ): Double {
        return (to - from + 540.0) % 360.0 - 180.0
    }

    fun dispose() {
        mapView.removeOnLayoutChangeListener(mapLayoutChangeListener)
        runCatching { mapView.gestures.removeOnMoveListener(mapPanGestureListener) }
        runCatching { mapView.gestures.removeOnRotateListener(mapRotateGestureListener) }
        runCatching { mapView.gestures.removeOnScaleListener(mapScaleGestureListener) }
        runCatching { mapView.gestures.removeOnShoveListener(mapShoveGestureListener) }
        cameraEaseCancelable?.cancel()
        cameraEaseCancelable = null
        runCatching {
            mapView.gestures.removeOnMoveListener(mapPanGestureListener)
        }

        runCatching {
            mapView.location.updateSettings {
                enabled = false
            }
        }

        provider.clear()

        latestConfig = null
        matchedLocationFix = null
        resetNavigationMovementConfidence()
        lastCameraLatitude = null
        lastCameraLongitude = null
        lastCameraUpdateAt = 0L
        lastCameraMode = null
        manualNavigationCameraOverride = false
        navigationCameraRequested = false
    }

    private companion object {
        // ── Runner marker ────────────────────────────────────────────
        const val RUNNER_ARROW_BITMAP_SIZE = 96

        // ── Camera movement gating ───────────────────────────────────

        const val MIN_CAMERA_MOVEMENT_METERS = 3.0
        const val MIN_CAMERA_UPDATE_INTERVAL_MS = 750L

        // Ignore low-speed GPS course jitter; the matched point and fresh
        // calibrated compass provide the fallback when moving slowly.
        const val MIN_HEADING_SPEED_METERS_PER_SECOND = 1.2
        const val MIN_CONFIRMED_MOVEMENT_SPEED_MPS = 1.0
        const val MIN_CONSISTENT_DISPLACEMENT_METERS = 1.5
        const val MIN_MOTION_SAMPLE_INTERVAL_MS = 500L
        const val MAX_MOTION_SAMPLE_GAP_MS = 2_800L
        const val MAX_NAVIGATION_HORIZONTAL_ACCURACY_METERS = 25.0
        const val MAX_CONSECUTIVE_MOVEMENT_BEARING_DELTA_DEGREES = 55.0
        const val REQUIRED_CONSISTENT_MOVEMENT_FIXES = 2

        const val MIN_HEADING_CHANGE_DEGREES = 2.5
        const val NAVIGATION_BEARING_SMOOTHING_FACTOR = 0.32
        const val MIN_ZOOM_CHANGE = 0.20

        const val MIN_NAVIGATION_ZOOM = 16.0
        const val MAX_NAVIGATION_ZOOM = 18.5
        const val NAVIGATION_CAMERA_PITCH_DEGREES = 45.0

        // ── Compass validation ───────────────────────────────────────

        // Expo calibration: 0 unknown, 1 low, 2 medium, 3 high.
        const val MIN_COMPASS_CALIBRATION = 2.0

        // Reject readings older than 2.5 seconds.
        const val MAX_COMPASS_AGE_MS = 2_500L
        const val MATCHED_LOCATION_MAX_AGE_MS = 2_500L

        // ── Animation duration ────────────────────────────────────────

        const val FOLLOW_ANIMATION_MS = 650L
        const val RECENTER_ANIMATION_MS = 600L
        const val MODE_CHANGE_ANIMATION_MS = 500L

        // ── Viewport padding ──────────────────────────────────────────

        // Navigation viewport framing

        // Keeps the runner in the lower third of the map viewport,
        // with enough forward space to read upcoming intersections.
        const val NAVIGATION_TOP_LOOKAHEAD_RATIO = 0.48
        const val NAVIGATION_BOTTOM_SAFE_RATIO = 0.04

        const val HORIZONTAL_PADDING_DP = 24.0
        const val MAX_HORIZONTAL_PADDING_RATIO = 0.10
    }
}