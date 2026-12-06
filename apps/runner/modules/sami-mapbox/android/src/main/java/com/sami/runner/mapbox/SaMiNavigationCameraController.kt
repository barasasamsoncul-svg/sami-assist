
package com.sami.runner.mapbox

import com.mapbox.common.location.Location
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
import com.mapbox.geojson.LineString
import com.mapbox.geojson.Point
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt
/**
 * Owns navigation camera behavior for one MapView lifecycle.
 *
 * Responsibilities:
 * - Follow the Navigation SDK's enhanced, road-matched location.
 * - Frame approximately 3 km of upcoming route geometry where viewport
 *   dimensions permit.
 * - Keep the runner near the bottom of the visible navigation map.
 * - Use perspective camera framing during active route guidance.
 * - Keep free-drive mode flat.
 * - Yield camera ownership to gestures and external camera interactions.
 * - Resume following only after an explicit recenter request.
 *
 * Navigation pitch is controlled independently from the map's 3D buildings.
 */
internal class SaMiNavigationCameraController(
    private val mapView: MapView,
    private val onCameraStateChanged: (NavigationCameraState) -> Unit = {},
) {
    // Route geometry used to calculate the visible navigation look-ahead.
    private var lookAheadGeometryKey: String? = null

    private var lookAheadCoordinates: List<Point> = emptyList()

    private var lookAheadCumulativeMeters = DoubleArray(0)

    private val viewportDataSource =
        MapboxNavigationViewportDataSource(mapView.mapboxMap)

    private val navigationCamera = NavigationCamera(
        mapView.mapboxMap,
        mapView.camera,
        viewportDataSource,
    )
    
    /**
     * Mapbox's handler returns the NavigationCamera to IDLE when the
     * user interacts with the map or another camera transition begins.
     *
     * This prevents automatic location updates from fighting manual pans,
     * zooms, or rotations.
     */
    private val navigationGesturesHandler =
        NavigationBasicGesturesHandler(navigationCamera)
    private val followingStateTransitionOptions =
    NavigationCameraTransitionOptions.Builder()
        .maxDuration(1_200L)
        .build()

private val followingFrameTransitionOptions =
    NavigationCameraTransitionOptions.Builder()
        .maxDuration(750L)
        .build()
    private var navigationEnabled = false
    private var hasLocation = false
    private var hasRoute = false
   private var followAfterNextLocation = false
private var overviewRequested = false
private var northUpEnabled = false
private var disposed = false

    private var cameraState = NavigationCameraState.IDLE
    // Speed-driven zoom state for dashboard free-drive following.
private var latestSpeedMetersPerSecond = 0.0
private var smoothedFreeDriveZoom: Double? = null
private var lastZoomUpdateAtMillis = 0L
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
    // Publish the initial IDLE state as well as subsequent transitions.
onCameraStateChanged(cameraState)
    }
   /**
 * Configures the navigation following frame.
 *
 * The runner is positioned near the bottom of the available map viewport.
 * Perspective pitch is enabled for active route guidance.
 * Zoom and route framing are managed by the Navigation SDK.
 */
private fun configureFollowingViewport() {
    val density = mapView.resources.displayMetrics.density
        .takeIf { it.isFinite() && it > 0f }
        ?.toDouble()
        ?: 1.0

    // Reserve room for the upper manoeuvre instruction.
    // The bottom of the MapView changes with the errand sheet.
    viewportDataSource.followingPadding = EdgeInsets(
        160.0 * density,
        24.0 * density,
        56.0 * density,
        24.0 * density,
    )
     
     // Keep route overview geometry clear of the maneuver banner
// and the lower navigation controls.
viewportDataSource.overviewPadding = EdgeInsets(
    160.0 * density,
    24.0 * density,
    56.0 * density,
    24.0 * density,
)
    val followingOptions =
        viewportDataSource.options.followingFrameOptions

    // Free-drive starts flat. Active route guidance switches to
    // the perspective navigation pitch when its route is received.
 // Perspective navigation camera.
followingOptions.defaultPitch = FREE_DRIVE_PITCH_DEGREES
followingOptions.pitchUpdatesAllowed = true

// Allow the camera to follow enhanced location bearing.
followingOptions.bearingUpdatesAllowed = true

// Smooth camera direction using the upcoming route geometry.
// Limit deviation from the runner's actual direction.
followingOptions.bearingSmoothing.enabled = true
followingOptions.bearingSmoothing.maxBearingAngleDiff = 18.0

// Allow adaptive zoom to frame route geometry and upcoming manoeuvres.
followingOptions.zoomUpdatesAllowed = true

// Keep zoom within a useful navigation range.
// Lower zoom values show more road; higher values show more detail.
followingOptions.minZoom = 12.5
followingOptions.maxZoom = 17.2

// Anchor the runner at the bottom of the available map viewport.
followingOptions.focalPoint =
    FollowingFrameOptions.FocalPoint(0.5, 1.0)

followingOptions.maximizeViewableGeometryWhenPitchZero = false

    viewportDataSource.evaluate()
}

/**
 * Receives speed from SaMi's existing location pipeline.
 *
 * Free-drive mode uses a smoothed speed-to-zoom curve.
 * Active route guidance leaves zoom calculation to Mapbox.
 */
fun updateSpeed(speedMetersPerSecond: Double) {
    if (disposed) return

    latestSpeedMetersPerSecond =
        speedMetersPerSecond.takeIf {
            it.isFinite() && it >= 0.0
        } ?: 0.0

    updateFollowingZoomOverride()
    viewportDataSource.evaluate()
}

/**
 * Calculates a target zoom level from runner speed.
 *
 * Lower speed = closer view.
 * Higher speed = wider road visibility.
 *
 * The curve is interpolated rather than using abrupt zoom steps.
 */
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

/**
 * Applies the free-drive zoom override.
 *
 * When a route is active, Mapbox's own viewport calculations
 * control zoom so upcoming maneuvers remain correctly framed.
 *
 * No direct Mapbox camera animation is performed here.
 */
private fun updateFollowingZoomOverride() {
    if (disposed) return

    if (hasRoute) {
        viewportDataSource.followingZoomPropertyOverride(null)
        return
    }

    val targetZoom = calculateSpeedZoom(
        latestSpeedMetersPerSecond,
    )

    val now = System.currentTimeMillis()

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
     * Supplies the enhanced location produced by the Navigation SDK.
     *
     * The viewport data source uses this location for the following frame.
     * Evaluating the source does not reclaim the camera when its state is IDLE.
     */
    fun updateLocation(location: Location) {
        if (disposed) return

        hasLocation = true

        viewportDataSource.onLocationChanged(location)
        updateFollowingZoomOverride()
        viewportDataSource.evaluate()
       applyPendingCameraRequest()
    }

    /**
     * Supplies the current primary route to the viewport data source.
     * Passing null clears route framing data.
     */
fun updateRoute(route: NavigationRoute?) {
    if (disposed) return

    cacheLookAheadGeometry(route)

    if (route == null) {
        hasRoute = false

        viewportDataSource.additionalPointsToFrameForFollowing(
            emptyList(),
        )

        viewportDataSource.clearRouteData()
         overviewRequested = false
        viewportDataSource.options.followingFrameOptions.defaultPitch =
            FREE_DRIVE_PITCH_DEGREES
    } else {
        hasRoute = true

        viewportDataSource.onRouteChanged(route)

        viewportDataSource.options.followingFrameOptions.defaultPitch =
            NAVIGATION_PITCH_DEGREES
    }

   viewportDataSource.evaluate()
applyPendingCameraRequest()
}

    /**
     * Supplies route progress so the Navigation SDK can adjust the
     * following frame for the current step and upcoming maneuver.
     */
   fun updateRouteProgress(progress: RouteProgress) {
    if (disposed || !hasRoute) return

    // Keep the geometry aligned with the currently active route.
    cacheLookAheadGeometry(progress.navigationRoute)

    viewportDataSource.onRouteProgressChanged(progress)

    // Make the camera frame the route up to approximately 3 km ahead.
    val lookAheadPoints = buildLookAheadPoints(
        progress.distanceTraveled.toDouble(),
    )

    viewportDataSource.additionalPointsToFrameForFollowing(
        lookAheadPoints,
    )

    viewportDataSource.evaluate()
}

private fun cacheLookAheadGeometry(route: NavigationRoute?) {
    val encodedGeometry =
        route?.directionsRoute?.geometry()?.trim().orEmpty()

    if (encodedGeometry == lookAheadGeometryKey) return

    lookAheadGeometryKey = encodedGeometry

    val coordinates = try {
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

    // Include the exact end of the look-ahead window.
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

        val fraction = (
            (target - startDistance) / segmentDistance
        ).coerceIn(0.0, 1.0)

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

    /**
     * Enables or disables navigation camera following.
     *
     * Enabling waits for a valid location if one has not arrived yet.
     * Disabling yields to the current map frame but retains route data.
     * The RoutesObserver remains responsible for clearing route data
     * when the route itself is removed.
     */
  fun setNavigationEnabled(enabled: Boolean) {
    if (disposed || navigationEnabled == enabled) return

    navigationEnabled = enabled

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

/**
 * Requests the remaining-route overview.
 *
 * The request waits until both a valid location and route are available.
 */
fun showOverview() {
    if (disposed || !navigationEnabled) return

    followAfterNextLocation = false
    overviewRequested = true

    applyPendingCameraRequest()
}

/**
 * Explicitly returns to tilted navigation following.
 */
fun recenter() {
    if (disposed || !navigationEnabled) return

    overviewRequested = false
    followAfterNextLocation = true

    applyPendingCameraRequest()
}

/**
 * Locks the navigation camera to north-up when enabled.
 * Clearing the override restores Mapbox's enhanced course-following bearing.
 * This is an explicit user camera action, so it resumes following after a gesture.
 */
fun setNorthUp(enabled: Boolean) {
    if (disposed || northUpEnabled == enabled) return

    northUpEnabled = enabled
    viewportDataSource.followingBearingPropertyOverride(
        if (enabled) 0.0 else null,
    )
    viewportDataSource.evaluate()

    if (navigationEnabled) {
        overviewRequested = false
        followAfterNextLocation = true
        applyPendingCameraRequest()
    }
}

/**
 * Executes pending camera requests only after the required
 * location and route data have reached the viewport data source.
 */
private fun applyPendingCameraRequest() {
    if (
        disposed ||
        !navigationEnabled ||
        !hasLocation
    ) {
        return
    }

    if (overviewRequested) {
        if (!hasRoute) return

        overviewRequested = false

        viewportDataSource.evaluate()

        navigationCamera.requestNavigationCameraToOverview()
        return
    }

    if (!followAfterNextLocation) return

    followAfterNextLocation = false

    navigationCamera.requestNavigationCameraToFollowing(
        followingStateTransitionOptions,
        followingFrameTransitionOptions,
    )
}

    fun currentCameraState(): NavigationCameraState = cameraState

    /**
     * Releases listeners and viewport resources before the MapView
     * itself is destroyed.
     */
    fun dispose() {
        if (disposed) return

        disposed = true
        navigationEnabled = false
        followAfterNextLocation = false
        overviewRequested = false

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
    }
    private companion object {
    const val ROUTE_POLYLINE_PRECISION = 6

    const val EARTH_RADIUS_METERS = 6_371_000.0

    const val ROUTE_LOOK_AHEAD_METERS = 3_000.0

    const val ROUTE_LOOK_AHEAD_SAMPLE_METERS = 500.0

    const val NAVIGATION_PITCH_DEGREES = 50.0

    const val FREE_DRIVE_PITCH_DEGREES = 0.0
   }
}
