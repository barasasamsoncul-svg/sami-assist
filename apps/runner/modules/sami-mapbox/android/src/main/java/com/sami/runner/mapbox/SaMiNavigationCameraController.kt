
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
/**
 * Owns navigation camera behavior for one MapView lifecycle.
 *
 * Responsibilities:
 * - Follow the Navigation SDK's enhanced, road-matched location.
 * - Frame the active route and upcoming maneuvers.
 * - Yield camera ownership to gestures and external camera interactions.
 * - Resume following only after an explicit recenter request.
 *
 * Camera pitch is fixed at zero. This controller does not use 3D framing.
 */
internal class SaMiNavigationCameraController(
    private val mapView: MapView,
    private val onCameraStateChanged: (NavigationCameraState) -> Unit = {},
) {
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
     * Configures the 2D following frame.
     *
     * Zoom updates remain enabled so the Navigation SDK can adapt framing
     * around upcoming maneuvers and route geometry.
     * Pitch updates are disabled to keep the map flat.
     */
    private fun configureFollowingViewport() {
        val density = mapView.resources.displayMetrics.density
            .takeIf { it.isFinite() && it > 0f }
            ?.toDouble()
            ?: 1.0

        viewportDataSource.followingPadding = EdgeInsets(
            96.0 * density,
            24.0 * density,
            24.0 * density,
            24.0 * density,
        )

        val followingOptions =
            viewportDataSource.options.followingFrameOptions

        followingOptions.defaultPitch = 0.0
        followingOptions.pitchUpdatesAllowed = false
        followingOptions.zoomUpdatesAllowed = true
        followingOptions.focalPoint =
            FollowingFrameOptions.FocalPoint(0.5, 0.68)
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
        requestFollowingWhenReady()
    }

    /**
     * Supplies the current primary route to the viewport data source.
     * Passing null clears route framing data.
     */
    fun updateRoute(route: NavigationRoute?) {
        if (disposed) return

        if (route == null) {
            hasRoute = false
            viewportDataSource.clearRouteData()
        } else {
            hasRoute = true
            viewportDataSource.onRouteChanged(route)
        }

        viewportDataSource.evaluate()
    }

    /**
     * Supplies route progress so the Navigation SDK can adjust the
     * following frame for the current step and upcoming maneuver.
     */
    fun updateRouteProgress(progress: RouteProgress) {
        if (disposed || !hasRoute) return

        viewportDataSource.onRouteProgressChanged(progress)
        viewportDataSource.evaluate()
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
            followAfterNextLocation = true
            requestFollowingWhenReady()
        } else {
            followAfterNextLocation = false
            navigationCamera.requestNavigationCameraToIdle()
        }
    }

    /**
     * Explicit user recenter action.
     *
     * This is the only action that resumes following after the user
     * manually explores the map.
     */
    fun recenter() {
        if (disposed || !navigationEnabled) return

        followAfterNextLocation = true
        requestFollowingWhenReady()
    }

 private fun requestFollowingWhenReady() {
    if (
        disposed ||
        !navigationEnabled ||
        !hasLocation ||
        !followAfterNextLocation
    ) {
        return
    }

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
}
