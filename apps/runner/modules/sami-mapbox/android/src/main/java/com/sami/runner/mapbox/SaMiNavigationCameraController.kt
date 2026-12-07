package com.sami.runner.mapbox

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.mapbox.common.location.Location
import com.mapbox.geojson.LineString
import com.mapbox.geojson.Point
import com.mapbox.maps.EdgeInsets
import com.mapbox.maps.MapView
import com.mapbox.maps.plugin.animation.camera
import com.mapbox.navigation.base.route.NavigationRoute
import com.mapbox.navigation.base.trip.model.RouteProgress
import com.mapbox.navigation.ui.maps.camera.NavigationCamera
import com.mapbox.navigation.ui.maps.camera.data.FollowingFrameOptions
import com.mapbox.navigation.ui.maps.camera.data.MapboxNavigationViewportDataSource
import com.mapbox.navigation.ui.maps.camera.lifecycle.NavigationBasicGesturesHandler
import com.mapbox.navigation.ui.maps.camera.state.NavigationCameraState
import com.mapbox.navigation.ui.maps.camera.state.NavigationCameraStateChangedObserver
import com.mapbox.navigation.ui.maps.camera.transition.NavigationCameraTransitionOptions
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Owns navigation camera behavior for one MapView lifecycle.
 *
 * Camera ownership:
 * - NavigationCamera owns the camera while following or showing overview.
 * - Gestures hand camera ownership to the user by moving NavigationCamera
 *   to IDLE.
 * - Following resumes only after an explicit recenter or a new session.
 *
 * Location:
 * - Receives enhanced Navigation SDK locations.
 * - Mapbox provides the best matched location when possible and falls
 *   back to the raw location when a better match cannot be calculated.
 * - The viewport follows location and bearing even when no route exists.
 *
 * Route:
 * - Route geometry is used to frame upcoming road geometry.
 * - Losing the route clears stale route framing data.
 * - Losing the route does not stop following, remove navigation pitch,
 *   or disable location-based bearing updates while turn-by-turn mode
 *   remains active.
 *
 * Presentation:
 * - Active turn-by-turn mode uses a 50-degree camera pitch.
 * - Dashboard follow uses a flat camera.
 * - Map buildings and map layers remain 2D.
 */
internal class SaMiNavigationCameraController(
    private val mapView: MapView,
    private val onCameraStateChanged: (NavigationCameraState) -> Unit = {},
) {

    private val mainHandler = Handler(Looper.getMainLooper())

    private val viewportDataSource =
        MapboxNavigationViewportDataSource(mapView.mapboxMap)

    private val navigationCamera = NavigationCamera(
        mapView.mapboxMap,
        mapView.camera,
        viewportDataSource,
    )

    private val navigationGesturesHandler =
        NavigationBasicGesturesHandler(navigationCamera)

    private val followingStateTransitionOptions =
        NavigationCameraTransitionOptions.Builder()
            .maxDuration(900L)
            .build()

    private val followingFrameTransitionOptions =
        NavigationCameraTransitionOptions.Builder()
            .maxDuration(1_000L)
            .build()

    private var navigationEnabled = false
    private var navigationGuidanceMode = false
    private var navigationPitchActive = false

    private var hasLocation = false
    private var hasRoute = false

    private var followAfterNextLocation = false
    private var overviewRequested = false
    private var northUpEnabled = false
    private var disposed = false

    private var cameraState = NavigationCameraState.IDLE

    private var latestSpeedMetersPerSecond = 0.0
    private var smoothedFreeDriveZoom: Double? = null
    private var lastZoomUpdateAtMillis = 0L

    private var lookAheadGeometryKey: String? = null
    private var lookAheadCoordinates: List<Point> = emptyList()
    private var lookAheadCumulativeMeters = DoubleArray(0)

    private var viewportDirty = false
    private var viewportEvaluationPending = false
    private var lastViewportEvaluationAtMillis = 0L

    private val viewportEvaluationRunnable = Runnable {
        viewportEvaluationPending = false

        if (disposed || !viewportDirty) {
            return@Runnable
        }

        val elapsed =
            SystemClock.uptimeMillis() - lastViewportEvaluationAtMillis

        if (elapsed < MIN_VIEWPORT_EVALUATION_INTERVAL_MS) {
            scheduleViewportEvaluation()
            return@Runnable
        }

        evaluateViewportNow()
    }

    private val cameraStateObserver =
        NavigationCameraStateChangedObserver { state ->
            cameraState = state
            onCameraStateChanged(state)
        }

    init {
        configureFollowingViewport()

        mapView.camera.addCameraAnimationsLifecycleListener(
            navigationGesturesHandler,
        )

        navigationCamera.registerNavigationCameraStateChangeObserver(
            cameraStateObserver,
        )

        onCameraStateChanged(cameraState)
    }

    private fun dispatchToMain(action: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            action()
        } else {
            mainHandler.post {
                if (!disposed) {
                    action()
                }
            }
        }
    }

    private fun configureFollowingViewport() {
        val density =
            mapView.resources.displayMetrics.density
                .takeIf { it.isFinite() && it > 0f }
                ?.toDouble()
                ?: 1.0

        viewportDataSource.followingPadding = EdgeInsets(
            160.0 * density,
            24.0 * density,
            72.0 * density,
            24.0 * density,
        )

        viewportDataSource.overviewPadding = EdgeInsets(
            160.0 * density,
            24.0 * density,
            72.0 * density,
            24.0 * density,
        )

        val followingOptions =
            viewportDataSource.options.followingFrameOptions

        followingOptions.defaultPitch = FREE_DRIVE_PITCH_DEGREES
        followingOptions.pitchUpdatesAllowed = true
        followingOptions.bearingUpdatesAllowed = true

        followingOptions.bearingSmoothing.enabled = true
        followingOptions.bearingSmoothing.maxBearingAngleDiff = 18.0

        followingOptions.zoomUpdatesAllowed = true
        followingOptions.minZoom = 12.5
        followingOptions.maxZoom = 17.2

        followingOptions.focalPoint =
            FollowingFrameOptions.FocalPoint(0.5, 0.82)

        followingOptions.maximizeViewableGeometryWhenPitchZero = false

        viewportDataSource.evaluate()
        lastViewportEvaluationAtMillis = SystemClock.uptimeMillis()
    }

    /**
     * "navigation" keeps perspective pitch even when route data is absent.
     * "follow" uses the flat dashboard-follow camera.
     * "free" leaves preview framing to the route-preview controller.
     */
    fun setNavigationMode(mode: String) {
        dispatchToMain {
            if (disposed) return@dispatchToMain

            val shouldUseNavigationPitch = mode == "navigation"

            if (navigationGuidanceMode == shouldUseNavigationPitch) {
                return@dispatchToMain
            }

            navigationGuidanceMode = shouldUseNavigationPitch
            navigationPitchActive =
                navigationEnabled && navigationGuidanceMode

            viewportDataSource.options.followingFrameOptions.defaultPitch =
                if (navigationPitchActive) {
                    NAVIGATION_PITCH_DEGREES
                } else {
                    FREE_DRIVE_PITCH_DEGREES
                }

            updateFollowingZoomOverride()
            scheduleViewportEvaluation()
        }
    }

    /**
     * Receives current SaMi speed.
     *
     * Dashboard follow can use speed-based zoom.
     * Turn-by-turn navigation uses the Navigation SDK's following zoom.
     */
    fun updateSpeed(speedMetersPerSecond: Double) {
        dispatchToMain {
            if (disposed) return@dispatchToMain

            latestSpeedMetersPerSecond =
                speedMetersPerSecond.takeIf {
                    it.isFinite() && it >= 0.0
                } ?: 0.0

            updateFollowingZoomOverride()
            scheduleViewportEvaluation()
        }
    }

    private fun calculateSpeedZoom(speed: Double): Double {
        val safeSpeed = speed.coerceIn(0.0, 35.0)

        return when {
            safeSpeed <= 5.0 ->
                17.2 - (safeSpeed / 5.0) * 0.35

            safeSpeed <= 12.0 ->
                16.85 - ((safeSpeed - 5.0) / 7.0) * 0.75

            safeSpeed <= 22.0 ->
                16.1 - ((safeSpeed - 12.0) / 10.0) * 0.8

            else ->
                (15.3 - ((safeSpeed - 22.0) / 13.0) * 0.5)
                    .coerceAtLeast(14.8)
        }
    }

    private fun updateFollowingZoomOverride() {
        if (disposed) return

        if (navigationGuidanceMode || hasRoute) {
            viewportDataSource.followingZoomPropertyOverride(null)
            return
        }

        val targetZoom =
            calculateSpeedZoom(latestSpeedMetersPerSecond)

        val now = SystemClock.uptimeMillis()

        val previousZoom =
            smoothedFreeDriveZoom
                ?: runCatching {
                    mapView.mapboxMap.cameraState.zoom
                }.getOrDefault(targetZoom)

        val elapsedMillis =
            if (lastZoomUpdateAtMillis == 0L) {
                0.0
            } else {
                (now - lastZoomUpdateAtMillis)
                    .coerceIn(0L, 5_000L)
                    .toDouble()
            }

        val alpha =
            if (lastZoomUpdateAtMillis == 0L) {
                1.0
            } else {
                (elapsedMillis / (1_000.0 + elapsedMillis))
                    .coerceIn(0.12, 0.65)
            }

        val nextZoom =
            previousZoom + (targetZoom - previousZoom) * alpha

        smoothedFreeDriveZoom = nextZoom
        lastZoomUpdateAtMillis = now

        viewportDataSource.followingZoomPropertyOverride(nextZoom)
    }

    /**
     * Receives the enhanced Navigation SDK location.
     *
     * The viewport uses this location for both position and bearing.
     * Mapbox falls back to raw location when it cannot calculate a
     * better matched location.
     */
    fun updateLocation(location: Location) {
        dispatchToMain {
            if (disposed) return@dispatchToMain

            hasLocation = true

            viewportDataSource.onLocationChanged(location)

            updateFollowingZoomOverride()
            scheduleViewportEvaluation()

            applyPendingCameraRequest()
        }
    }

    /**
     * Supplies the primary route to the viewport.
     *
     * A missing route clears stale route framing data, but does not
     * disable following or remove navigation pitch.
     */
    fun updateRoute(route: NavigationRoute?) {
        dispatchToMain {
            if (disposed) return@dispatchToMain

            if (route == null) {
                clearRouteData()
                return@dispatchToMain
            }

            cacheLookAheadGeometry(route)

            hasRoute = true

            viewportDataSource.onRouteChanged(route)

            navigationPitchActive =
                navigationEnabled && navigationGuidanceMode

            viewportDataSource.options.followingFrameOptions.defaultPitch =
                if (navigationPitchActive) {
                    NAVIGATION_PITCH_DEGREES
                } else {
                    FREE_DRIVE_PITCH_DEGREES
                }

            updateFollowingZoomOverride()
            scheduleViewportEvaluation()

            applyPendingCameraRequest()
        }
    }

    /**
     * Removes stale route context without interrupting navigation.
     */
    private fun clearRouteData() {
        if (disposed || !hasRoute) return

        hasRoute = false

        lookAheadGeometryKey = null
        lookAheadCoordinates = emptyList()
        lookAheadCumulativeMeters = DoubleArray(0)

        viewportDataSource.additionalPointsToFrameForFollowing(
            emptyList(),
        )

        viewportDataSource.clearRouteData()

        navigationPitchActive =
            navigationEnabled && navigationGuidanceMode

        viewportDataSource.options.followingFrameOptions.defaultPitch =
            if (navigationPitchActive) {
                NAVIGATION_PITCH_DEGREES
            } else {
                FREE_DRIVE_PITCH_DEGREES
            }

        updateFollowingZoomOverride()
        scheduleViewportEvaluation()

        // If the camera was displaying a route overview, return to
        // location following because the route needed for the overview
        // is no longer available. Do not reclaim IDLE after a gesture.
        if (
            navigationEnabled &&
            (
                cameraState == NavigationCameraState.OVERVIEW ||
                    cameraState ==
                    NavigationCameraState.TRANSITION_TO_OVERVIEW
                )
        ) {
            overviewRequested = false
            followAfterNextLocation = true
            applyPendingCameraRequest()
        }
    }

    /**
     * Updates the viewport with current route progress and upcoming
     * route geometry. It does not directly animate the map camera.
     */
    fun updateRouteProgress(progress: RouteProgress) {
        dispatchToMain {
            if (disposed || !hasRoute) return@dispatchToMain

            cacheLookAheadGeometry(progress.navigationRoute)

            viewportDataSource.onRouteProgressChanged(progress)

            val lookAheadPoints = buildLookAheadPoints(
                progress.distanceTraveled.toDouble(),
            )

            viewportDataSource.additionalPointsToFrameForFollowing(
                lookAheadPoints,
            )

            scheduleViewportEvaluation()
        }
    }

    private fun cacheLookAheadGeometry(route: NavigationRoute?) {
        val encodedGeometry =
            route?.directionsRoute?.geometry()?.trim().orEmpty()

        if (encodedGeometry == lookAheadGeometryKey) {
            return
        }

        lookAheadGeometryKey = encodedGeometry

        val coordinates =
            try {
                if (encodedGeometry.isBlank()) {
                    emptyList()
                } else {
                    LineString.fromPolyline(
                        encodedGeometry,
                        ROUTE_POLYLINE_PRECISION,
                    ).coordinates()
                }
            } catch (_: Exception) {
                emptyList()
            }

        lookAheadCoordinates = coordinates

        if (coordinates.size < 2) {
            lookAheadCumulativeMeters = DoubleArray(0)
            return
        }

        val cumulativeDistances = DoubleArray(coordinates.size)

        for (index in 1 until coordinates.size) {
            cumulativeDistances[index] =
                cumulativeDistances[index - 1] +
                    distanceBetweenPointsMeters(
                        coordinates[index - 1],
                        coordinates[index],
                    )
        }

        lookAheadCumulativeMeters = cumulativeDistances
    }

    private fun buildLookAheadPoints(
        distanceTraveledMeters: Double,
    ): List<Point> {
        if (
            !distanceTraveledMeters.isFinite() ||
            lookAheadCoordinates.size < 2 ||
            lookAheadCumulativeMeters.size != lookAheadCoordinates.size
        ) {
            return emptyList()
        }

        val totalDistance = lookAheadCumulativeMeters.last()

        val currentDistance =
            distanceTraveledMeters.coerceIn(0.0, totalDistance)

        val targetDistance =
            (currentDistance + ROUTE_LOOK_AHEAD_METERS)
                .coerceAtMost(totalDistance)

        if (targetDistance - currentDistance < 1.0) {
            return emptyList()
        }

        val points = mutableListOf<Point>()

        var sampleDistance =
            currentDistance + ROUTE_LOOK_AHEAD_SAMPLE_METERS

        while (sampleDistance < targetDistance) {
            pointAtRouteDistance(sampleDistance)?.let(points::add)
            sampleDistance += ROUTE_LOOK_AHEAD_SAMPLE_METERS
        }

        pointAtRouteDistance(targetDistance)?.let(points::add)

        return points
    }

    private fun pointAtRouteDistance(
        distanceMeters: Double,
    ): Point? {
        val coordinates = lookAheadCoordinates
        val cumulative = lookAheadCumulativeMeters

        if (
            coordinates.size < 2 ||
            cumulative.size != coordinates.size ||
            !distanceMeters.isFinite()
        ) {
            return null
        }

        val target = distanceMeters.coerceIn(
            0.0,
            cumulative.last(),
        )

        for (index in 1..coordinates.lastIndex) {
            val startDistance = cumulative[index - 1]
            val endDistance = cumulative[index]

            if (target > endDistance) continue

            val segmentDistance = endDistance - startDistance

            if (segmentDistance <= 0.000001) continue

            val fraction =
                ((target - startDistance) / segmentDistance)
                    .coerceIn(0.0, 1.0)

            val start = coordinates[index - 1]
            val end = coordinates[index]

            return Point.fromLngLat(
                start.longitude() +
                    (end.longitude() - start.longitude()) * fraction,
                start.latitude() +
                    (end.latitude() - start.latitude()) * fraction,
            )
        }

        return coordinates.last()
    }

    private fun distanceBetweenPointsMeters(
        start: Point,
        end: Point,
    ): Double {
        val startLatitude = Math.toRadians(start.latitude())
        val endLatitude = Math.toRadians(end.latitude())

        val latitudeDifference = endLatitude - startLatitude

        val longitudeDifference = Math.toRadians(
            end.longitude() - start.longitude(),
        )

        val sinLatitude = sin(latitudeDifference / 2.0)
        val sinLongitude = sin(longitudeDifference / 2.0)

        val haversine =
            sinLatitude * sinLatitude +
                cos(startLatitude) *
                cos(endLatitude) *
                sinLongitude *
                sinLongitude

        return 2.0 * EARTH_RADIUS_METERS *
            atan2(
                sqrt(haversine.coerceIn(0.0, 1.0)),
                sqrt((1.0 - haversine).coerceIn(0.0, 1.0)),
            )
    }

    private fun scheduleViewportEvaluation() {
        if (disposed) return

        viewportDirty = true

        if (viewportEvaluationPending) {
            return
        }

        val now = SystemClock.uptimeMillis()
        val elapsed = now - lastViewportEvaluationAtMillis

        val delay =
            (MIN_VIEWPORT_EVALUATION_INTERVAL_MS - elapsed)
                .coerceAtLeast(0L)

        viewportEvaluationPending = true

        mainHandler.postDelayed(
            viewportEvaluationRunnable,
            delay,
        )
    }

    private fun evaluateViewportNow() {
        if (disposed || !viewportDirty) {
            return
        }

        mainHandler.removeCallbacks(viewportEvaluationRunnable)

        viewportEvaluationPending = false
        viewportDirty = false

        viewportDataSource.evaluate()
        lastViewportEvaluationAtMillis = SystemClock.uptimeMillis()
    }

    /**
     * This method is called repeatedly by renderer synchronization.
     * It only starts or stops camera following when the enabled state
     * actually changes. Ordinary location updates must not restart the
     * FOLLOWING transition.
     */
    fun setNavigationEnabled(enabled: Boolean) {
        dispatchToMain {
            if (disposed || navigationEnabled == enabled) {
                return@dispatchToMain
            }

            navigationEnabled = enabled
            navigationPitchActive =
                enabled && navigationGuidanceMode

            viewportDataSource.options.followingFrameOptions.defaultPitch =
                if (navigationPitchActive) {
                    NAVIGATION_PITCH_DEGREES
                } else {
                    FREE_DRIVE_PITCH_DEGREES
                }

            updateFollowingZoomOverride()
            scheduleViewportEvaluation()

            if (enabled) {
                overviewRequested = false
                followAfterNextLocation = true
                applyPendingCameraRequest()
            } else {
                followAfterNextLocation = false
                overviewRequested = false

                navigationCamera.requestNavigationCameraToIdle()
            }
        }
    }

    fun showOverview() {
        dispatchToMain {
            if (disposed || !navigationEnabled) {
                return@dispatchToMain
            }

            followAfterNextLocation = false
            overviewRequested = true

            applyPendingCameraRequest()
        }
    }

    fun recenter() {
        dispatchToMain {
            if (disposed || !navigationEnabled) {
                return@dispatchToMain
            }

            overviewRequested = false
            followAfterNextLocation = true

            applyPendingCameraRequest()
        }
    }

    /**
     * North-up locks bearing at zero.
     * Disabling north-up restores location/course-based rotation.
     */
    fun setNorthUp(enabled: Boolean) {
        dispatchToMain {
            if (disposed || northUpEnabled == enabled) {
                return@dispatchToMain
            }

            northUpEnabled = enabled

            viewportDataSource.followingBearingPropertyOverride(
                if (enabled) 0.0 else null,
            )

            scheduleViewportEvaluation()

            if (navigationEnabled) {
                overviewRequested = false
                followAfterNextLocation = true
                applyPendingCameraRequest()
            }
        }
    }

    private fun applyPendingCameraRequest() {
        if (
            disposed ||
            !navigationEnabled ||
            !hasLocation
        ) {
            return
        }

        if (overviewRequested) {
            if (!hasRoute) {
                return
            }

            overviewRequested = false

            evaluateViewportNow()
            navigationCamera.requestNavigationCameraToOverview()
            return
        }

        if (!followAfterNextLocation) {
            return
        }

        followAfterNextLocation = false

        evaluateViewportNow()

        navigationCamera.requestNavigationCameraToFollowing(
            followingStateTransitionOptions,
            followingFrameTransitionOptions,
        )
    }

    fun currentCameraState(): NavigationCameraState = cameraState

    fun dispose() {
        if (disposed) return

        disposed = true

        navigationEnabled = false
        navigationGuidanceMode = false
        navigationPitchActive = false

        followAfterNextLocation = false
        overviewRequested = false

        viewportDirty = false
        viewportEvaluationPending = false

        mainHandler.removeCallbacks(
            viewportEvaluationRunnable,
        )

        runCatching {
            navigationCamera.requestNavigationCameraToIdle()
        }

        runCatching {
            mapView.camera.removeCameraAnimationsLifecycleListener(
                navigationGesturesHandler,
            )
        }

        runCatching {
            navigationCamera.unregisterNavigationCameraStateChangeObserver(
                cameraStateObserver,
            )
        }

        runCatching {
            viewportDataSource.onDestroy()
        }

        hasLocation = false
        hasRoute = false

        lookAheadGeometryKey = null
        lookAheadCoordinates = emptyList()
        lookAheadCumulativeMeters = DoubleArray(0)
    }

    private companion object {
        const val ROUTE_POLYLINE_PRECISION = 6

        const val EARTH_RADIUS_METERS = 6_371_000.0

        const val ROUTE_LOOK_AHEAD_METERS = 3_000.0

        const val ROUTE_LOOK_AHEAD_SAMPLE_METERS = 500.0

        const val NAVIGATION_PITCH_DEGREES = 50.0

        const val FREE_DRIVE_PITCH_DEGREES = 0.0

        const val MIN_VIEWPORT_EVALUATION_INTERVAL_MS = 250L
    }
}