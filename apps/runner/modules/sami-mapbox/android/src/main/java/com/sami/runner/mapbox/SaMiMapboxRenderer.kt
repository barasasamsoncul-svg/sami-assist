package com.sami.runner.mapbox
import android.graphics.drawable.GradientDrawable
import androidx.recyclerview.widget.RecyclerView
import android.view.Gravity
import android.graphics.Color
import android.graphics.Typeface
import android.widget.FrameLayout
import android.widget.TextView
import android.content.Context
import android.content.ContextWrapper
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.LayoutInflater
import com.mapbox.navigation.ui.components.maneuver.view.MapboxManeuverView
import android.view.ViewGroup
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.findViewTreeLifecycleOwner
import com.mapbox.bindgen.ExpectedFactory
import com.mapbox.common.Cancelable
import com.mapbox.common.MapboxOptions
import com.mapbox.common.location.DeviceLocationProviderFactory
import com.mapbox.common.location.Location
import com.mapbox.navigation.base.options.LocationOptions
import com.mapbox.navigation.base.options.LocationOptions.LocationProviderType
import com.mapbox.navigation.core.MapboxNavigation
import com.mapbox.navigation.core.reroute.RerouteState
import com.mapbox.navigation.core.reroute.RerouteController.RerouteStateObserver
import com.mapbox.navigation.core.trip.session.LocationMatcherResult
import com.mapbox.navigation.core.trip.session.LocationObserver
import com.mapbox.navigation.base.options.NavigationOptions
import com.mapbox.navigation.core.lifecycle.MapboxNavigationApp
import com.mapbox.navigation.core.lifecycle.MapboxNavigationObserver
import com.mapbox.navigation.core.directions.session.RoutesObserver
import com.mapbox.navigation.core.trip.session.RouteProgressObserver
import com.mapbox.geojson.Point
import com.mapbox.maps.CameraOptions
import com.mapbox.maps.MapInitOptions
import com.mapbox.maps.MapView
import com.mapbox.maps.plugin.Plugin
import com.mapbox.maps.renderer.RendererSetupErrorListener
import com.mapbox.maps.plugin.attribution.attribution
import com.mapbox.maps.plugin.compass.compass
import com.mapbox.maps.plugin.compass.OnCompassClickListener
import com.mapbox.maps.plugin.gestures.gestures
import com.mapbox.maps.plugin.logo.logo

internal data class SaMiMapboxConfig(
    val accessToken: String = "",
    val mapStyleURL: String = SaMiMapboxDefaults.STANDARD_STYLE,
    val mapStylePreset: String = "day",
    val initialLatitude: Double = SaMiMapboxDefaults.DEFAULT_LATITUDE,
    val initialLongitude: Double = SaMiMapboxDefaults.DEFAULT_LONGITUDE,
    val initialZoom: Double = 14.5,
    val initialBearing: Double = 0.0,
    val renderSurface: String = "texture",
    val screenActive: Boolean = true,
    val showScaleBar: Boolean = true,
    val showCompass: Boolean = true,
    val showUserLocation: Boolean = false,
    val hasUserLocation: Boolean = false,
    val userLatitude: Double = SaMiMapboxDefaults.DEFAULT_LATITUDE,
    val userLongitude: Double = SaMiMapboxDefaults.DEFAULT_LONGITUDE,
    val userBearing: Double = 0.0,
    val hasUserBearing: Boolean = false,

    // Independent device compass information.
    val userCompassHeading: Double = 0.0,
    val hasUserCompassHeading: Boolean = false,
    val userCompassCalibration: Double = -1.0,
    val userCompassTimestamp: Double = 0.0,

    val cameraMode: String = "free",
    val routePreviewMode: String = "default",
    val locationPulsingEnabled: Boolean = false,
    val recenterRequestId: Int = 0,
    val overviewRequestId: Int = 0,
    val northUp: Boolean = false,
    val userSpeedMetersPerSecond: Double = 0.0,
    val userHorizontalAccuracyMeters: Double = 0.0,
    val userLocationTimestamp: Double = 0.0,
    val navigationActive: Boolean = false,
    // Single-leg route.
    val hasRouteDestination: Boolean = false,
    val routeDestinationLatitude: Double = 0.0,
    val routeDestinationLongitude: Double = 0.0,
    val routeDestinationLabel: String = "",

    // Optional waypoint (second leg).
    val hasRouteWaypoint: Boolean = false,
    val routeWaypointLatitude: Double = 0.0,
    val routeWaypointLongitude: Double = 0.0,
    val routeWaypointLabel: String = "",

    val routeProfile: String = "driving-traffic",
    val routePreference: String = "shortest",
    val voiceGuidanceMuted: Boolean = false,
)

/**
 * Owns the native Mapbox surface and rendering lifecycle.
 *
 * Camera ownership:
 *
 *   SaMiNavigationCameraController
 *     - Owns all follow and active-navigation camera movement.
 *     - Uses enhanced Navigation SDK locations.
 *     - Owns following, overview and gesture hand-off.
 *
 *   SaMiRouteGuidanceController
 *     - Owns the camera only in free mode.
 *     - Fits the incoming route preview.
 *     - Never overrides NavigationCamera in follow/navigation mode.
 *
 *   This renderer
 *     - Routes prop updates through the correct controllers.
 *     - Keeps initial camera configuration separate from live camera state.
 *     - Keeps SaMi Location as the only hardware GPS source.
 *
 * Initial camera values are consumed when a MapView is created.
 * They are never reapplied to an existing MapView during ordinary
 * React prop updates.
 */
internal class SaMiMapboxRenderer(
    context: Context,
    private val diagnostics: SaMiMapboxDiagnostics,
    private val onReady: (Map<String, Any>) -> Unit,
    private val onError: (String) -> Unit,
    private val onCameraChanged: (Map<String, Any>) -> Unit,
    private val onMapTap: (Map<String, Any>) -> Unit,
    private val onNavigationStatusChanged: (Map<String, Any>) -> Unit,
    private val onRouteChanged: (Map<String, Any?>) -> Unit,
    private val onVoiceInstructionChanged: (Map<String, Any?>) -> Unit,
) {
    private val context = context
    private val mainHandler = Handler(Looper.getMainLooper())

    private var host: ViewGroup? = null
    private var hostAttached = false
    private var disposed = false
    private var config = SaMiMapboxConfig()

    private var mapView: MapView? = null
    private var restoredCamera: CameraOptions? = null

    private var styleController: SaMiMapboxStyleController? = null
    private var locationController: SaMiMapboxLocationController? = null
    private var routeGuidanceController: SaMiRouteGuidanceController? = null
    private var navigationCameraController: SaMiNavigationCameraController? = null
    private var maneuverGuidanceController: SaMiManeuverGuidanceController? = null

    private var navigationCameraState = "IDLE"
    private var compassClickListener: OnCompassClickListener? = null
    private var lastNavigationCameraRecenterRequestId = 0
    private var lastNavigationCameraOverviewRequestId = 0

    private val voiceGuidanceController =
        SaMiVoiceGuidanceController(context) { payload ->
            onVoiceInstructionChanged(payload)
        }

    private var mapboxNavigation: MapboxNavigation? = null
    private var rerouteInProgress = false

    private val navigationRerouteStateObserver =
        RerouteStateObserver { state ->
            val isFetchingRoute = state == RerouteState.FetchingRoute

            mainHandler.post {
                if (disposed) return@post

                rerouteInProgress = isFetchingRoute
                maneuverGuidanceController?.setRerouting(isFetchingRoute)
            }
        }
    private var navigationLifecycleOwner: LifecycleOwner? = null
    private var navigationOwnerAttached = false
    private var navigationObserverRegistered = false
    private var tripSessionStarted = false

    private var lastRouteKey: String? = null
    private var lastObservedNavigationRouteId: String? = null
    private var lastAcceptedEnhancedLocationTimestampMillis = 0L

private val navigationLocationObserver = object : LocationObserver {
    override fun onNewRawLocation(rawLocation: Location) = Unit

    override fun onNewLocationMatcherResult(
        locationMatcherResult: LocationMatcherResult,
    ) {
        val enhanced = locationMatcherResult.enhancedLocation

        val enhancedAgeMillis =
            System.currentTimeMillis() - enhanced.timestamp

        if (enhancedAgeMillis !in -1_000L..2_500L) {
            return
        }

        if (
            enhanced.timestamp <=
                lastAcceptedEnhancedLocationTimestampMillis
        ) {
            return
        }

        lastAcceptedEnhancedLocationTimestampMillis =
            enhanced.timestamp

        val point = Point.fromLngLat(
            enhanced.longitude,
            enhanced.latitude,
        )

        val enhancedBearing = enhanced.bearing?.takeIf {
            it.isFinite() && it >= 0.0 && it < 360.0
        }

        val enhancedSpeed = enhanced.speed?.takeIf {
            it.isFinite() && it >= 0.0
        }

        // Navigation camera receives the enhanced fix.
        navigationCameraController?.updateLocation(enhanced)

        // Puck receives the exact same enhanced fix.
        SaMiMapboxNavigationLocationProviderHolder.shared
            .updateMatchedMapLocation(enhanced)

        // Route tracking receives metadata from that same fix.
        routeGuidanceController?.updateMatchedLocation(
            point = point,
            bearingDegrees = enhancedBearing,
            speedMetersPerSecond = enhancedSpeed,
            timestampMillis = enhanced.timestamp,
        )
    }
}
    /**
     * Keeps NavigationCamera viewport data synchronized with the selected
     * route, including alternative-route changes and Mapbox rerouting.
     */
    private val navigationCameraRoutesObserver = RoutesObserver { result ->
        val primaryRoute = result.navigationRoutes.firstOrNull()
        val primaryRouteId = primaryRoute?.id

        if (primaryRouteId != lastObservedNavigationRouteId) {
            voiceGuidanceController.onRouteChanged()
            maneuverGuidanceController?.hide()
            lastObservedNavigationRouteId = primaryRouteId
        }

        navigationCameraController?.updateRoute(primaryRoute)
    }

    /**
     * Supplies live route progress to the viewport engine.
     */
    private val navigationCameraRouteProgressObserver =
        RouteProgressObserver { progress ->
            navigationCameraController?.updateRouteProgress(progress)
            maneuverGuidanceController?.update(progress)
        }

    private val navigationObserver = object : MapboxNavigationObserver {
override fun onAttached(mapboxNavigation: MapboxNavigation) {
    this@SaMiMapboxRenderer.mapboxNavigation = mapboxNavigation

    lastAcceptedEnhancedLocationTimestampMillis = 0L

            routeGuidanceController?.attach(mapboxNavigation)
            voiceGuidanceController.attach(mapboxNavigation)

            mapboxNavigation
                .getRerouteController()
                ?.registerRerouteStateObserver(
                    navigationRerouteStateObserver,
                )

            mapboxNavigation.registerLocationObserver(
                navigationLocationObserver,
            )

            mapboxNavigation.registerRoutesObserver(
                navigationCameraRoutesObserver,
            )

            mapboxNavigation.registerRouteProgressObserver(
                navigationCameraRouteProgressObserver,
            )

            syncNavigationState()
        }

        override fun onDetached(mapboxNavigation: MapboxNavigation) {
            if (this@SaMiMapboxRenderer.mapboxNavigation !== mapboxNavigation) {
                return
            }

            runCatching {
                mapboxNavigation
                    .getRerouteController()
                    ?.unregisterRerouteStateObserver(
                        navigationRerouteStateObserver,
                    )
            }
            rerouteInProgress = false

            runCatching {
                mapboxNavigation.unregisterLocationObserver(
                    navigationLocationObserver,
                )
            }

            runCatching {
                mapboxNavigation.unregisterRoutesObserver(
                    navigationCameraRoutesObserver,
                )
            }

            runCatching {
                mapboxNavigation.unregisterRouteProgressObserver(
                    navigationCameraRouteProgressObserver,
                )
            }

            navigationCameraController?.setNavigationEnabled(false)

            runCatching {
                mapboxNavigation.stopTripSession()
            }

            tripSessionStarted = false

SaMiMapboxNavigationLocationProviderHolder.shared.reset()

routeGuidanceController?.detach()
voiceGuidanceController.detach()

            lastObservedNavigationRouteId = null
            maneuverGuidanceController?.hide()

            this@SaMiMapboxRenderer.mapboxNavigation = null
            navigationCameraState = "IDLE"

            onNavigationStatusChanged(
                mapOf(
                    "active" to false,
                    "mode" to "idle",
                    "cameraState" to navigationCameraState,
                ),
            )
        }
    }

    private var mapLoaded = false
    private var firstFrameRendered = false
    private var readyDispatched = false
    private var firstUsableLayoutLogged = false

    private var mapGeneration = 0
    private var recreationSequence = 0L
    private var styleRetryAttempts = 0
    private var pendingStyleRetry: Runnable? = null

    private val subscriptions = mutableListOf<Cancelable>()

    private val layoutChangeListener = View.OnLayoutChangeListener {
        view,
        left,
        top,
        right,
        bottom,
        oldLeft,
        oldTop,
        oldRight,
        oldBottom,
        ->
        val width = right - left
        val height = bottom - top

        if (width > 0 && height > 0 && !firstUsableLayoutLogged) {
            firstUsableLayoutLogged = true

            diagnostics.info(
                code = "map_view_has_size",
                message = "Native MapView has a non-zero layout: ${width}x${height} px.",
                surface = config.renderSurface,
            )
        }

        maybeDispatchReady(view as? MapView)
    }

    private val rendererSetupErrorListener =
        RendererSetupErrorListener { error ->
            val message =
                "Mapbox renderer setup failed. EGL error code: ${error.eglErrorCode}."

            diagnostics.error(
                code = "renderer_setup_failed",
                message = message,
                surface = config.renderSurface,
            )

            onError(message)
        }

    /**
     * Applies new configuration without resetting the live map camera.
     *
     * initialLatitude, initialLongitude, initialZoom and initialBearing
     * are initialization inputs only. The current camera belongs to
     * NavigationCamera, route preview or explicit map controls.
     */
    fun update(nextConfig: SaMiMapboxConfig) {
        if (disposed) return

        val previous = config
        config = normalize(nextConfig)

        if (!hostAttached) return

        if (config.accessToken.isBlank()) {
            reportError(
                code = "missing_access_token",
                message = "SaMi Maps requires EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN.",
            )
            return
        }

        host?.let { ensureNavigationAttached(it) }

        if (
            mapView != null &&
            previous.accessToken != config.accessToken
        ) {
            diagnostics.info(
                code = "access_token_changed",
                message = "Recreating MapView after an access token change.",
                surface = config.renderSurface,
            )

            recreateMapView("access_token_changed")
            return
        }

        if (mapView == null) {
            createMapView()
            return
        }

        if (previous.renderSurface != config.renderSurface) {
            diagnostics.info(
                code = "render_surface_change",
                message = "Recreating MapView to use the ${config.renderSurface} rendering surface.",
                surface = config.renderSurface,
            )

            recreateMapView("render_surface_changed")
            return
        }

        if (previous.mapStyleURL != config.mapStyleURL) {
            cancelPendingStyleRetry()
            styleRetryAttempts = 0

            val currentMapView = mapView ?: return

            styleController?.applyStyle(
                mapView = currentMapView,
                styleUri = config.mapStyleURL,
                surface = config.renderSurface,
                beforeLoad = {
                    mapLoaded = false
                    firstFrameRendered = false
                    readyDispatched = false
                },
            )
        }

        if (
            previous.mapStylePreset != config.mapStylePreset &&
            mapLoaded
        ) {
            mapView?.let { currentMapView ->
                styleController?.applyStandardStyleConfig(
                    mapView = currentMapView,
                    lightPreset = config.mapStylePreset,
                    surface = config.renderSurface,
                )
            }
        }

        // The map stays mounted while an incoming preview becomes an
        // accepted errand. Apply native compass visibility on prop updates.
        mapView?.compass?.updateSettings {
            enabled = config.showCompass
            clickable = true
            fadeWhenFacingNorth = false
        }

        // Do not call setCamera() when initial camera props change.
        // They may contain a snapshot of the live NavigationCamera frame.
        // Explicit movement is handled by the camera controllers.

        locationController?.update(config)
        syncNavigationState()
    }

    fun onHostAttached(parent: ViewGroup) {
        if (disposed) return

        if (mapView != null) {
            captureCameraStateForRestore(mapView)
            cancelPendingStyleRetry()
            destroyCurrentMapView()
        }

        host = parent
        hostAttached = true

        ensureNavigationAttached(parent)

        diagnostics.info(
            code = "native_host_attached",
            message = "SaMi Maps native ExpoView attached; creating a fresh MapView for this window lifecycle.",
            surface = config.renderSurface,
        )

        if (config.accessToken.isNotBlank()) {
            createMapView()
        }
    }

    /**
     * Preserves the actual live camera state, including navigation pitch.
     *
     * Camera pitch is perspective framing. It does not enable 3D
     * buildings or change the 2D basemap style.
     */
    private fun captureCameraStateForRestore(candidate: MapView?) {
        val currentMapView = candidate ?: return

        runCatching {
            val state = currentMapView.mapboxMap.cameraState

            restoredCamera = CameraOptions.Builder()
                .center(state.center)
                .zoom(state.zoom)
                .bearing(state.bearing)
                .pitch(state.pitch)
                .build()
        }.onFailure { error ->
            diagnostics.warning(
                code = "map_camera_snapshot_failed",
                message = error.message
                    ?: "Could not snapshot the current camera before replacing MapView.",
                surface = config.renderSurface,
            )
        }
    }

    fun onHostDetached() {
        if (!hostAttached) return

        hostAttached = false
        recreationSequence += 1L

        cancelPendingStyleRetry()

        firstFrameRendered = false
        readyDispatched = false

        captureCameraStateForRestore(mapView)

        diagnostics.info(
            code = "native_host_detached",
            message = "SaMi Maps host detached; disposing this MapView and preserving its camera for a fresh view on reattachment.",
            surface = config.renderSurface,
        )

        destroyCurrentMapView()
    }

    fun dispose() {
        if (disposed) return

        disposed = true
        hostAttached = false
        recreationSequence += 1L

        cancelPendingStyleRetry()
        destroyCurrentMapView()

        voiceGuidanceController.dispose()

        mapboxNavigation?.let { navigation ->
            if (tripSessionStarted) {
                runCatching {
                    navigation.stopTripSession()
                }
            }
        }

        tripSessionStarted = false

        if (navigationObserverRegistered) {
            runCatching {
                MapboxNavigationApp.unregisterObserver(navigationObserver)
            }

            navigationObserverRegistered = false
        }

        if (navigationOwnerAttached) {
            navigationLifecycleOwner?.let { owner ->
                runCatching {
                    MapboxNavigationApp.detach(owner)
                }
            }

            navigationOwnerAttached = false
        }

        navigationLifecycleOwner = null
        mapboxNavigation = null
        host = null

        diagnostics.info(
            code = "renderer_disposed",
            message = "SaMi Maps renderer disposed.",
            surface = config.renderSurface,
        )
    }

    private fun ensureNavigationAttached(parent: ViewGroup) {
        if (config.accessToken.isBlank()) return

        val owner =
            parent.findViewTreeLifecycleOwner()
                ?: resolveLifecycleOwner(parent.context)

        if (owner == null) {
            diagnostics.warning(
                code = "navigation_lifecycle_owner_missing",
                message = "Mapbox Navigation is waiting for the native Activity lifecycle owner.",
                surface = config.renderSurface,
            )
            return
        }

        try {
            MapboxOptions.accessToken = config.accessToken

            if (!MapboxNavigationApp.isSetup()) {
                MapboxNavigationApp.setup {
                    NavigationOptions.Builder(context.applicationContext)
                        .locationOptions(
                            LocationOptions.Builder()
                                .locationProviderFactory(
                                    DeviceLocationProviderFactory { _ ->
                                        ExpectedFactory.createValue(
                                            SaMiMapboxNavigationLocationProviderHolder.shared,
                                        )
                                    },
                                    LocationProviderType.REAL,
                                )
                                .build(),
                        )
                        .build()
                }

                navigationAppConfigured = true
            } else if (!navigationAppConfigured) {
                throw IllegalStateException(
                    "Mapbox Navigation was initialized outside SaMi's single-location provider. Refusing to attach to avoid a second GPS source.",
                )
            }

            if (navigationLifecycleOwner !== owner) {
                if (navigationOwnerAttached) {
                    navigationLifecycleOwner?.let { previous ->
                        runCatching {
                            MapboxNavigationApp.detach(previous)
                        }
                    }
                }

                navigationLifecycleOwner = owner
                navigationOwnerAttached = false
            }

            if (!navigationOwnerAttached) {
                MapboxNavigationApp.attach(owner)
                navigationOwnerAttached = true
            }

            if (!navigationObserverRegistered) {
                MapboxNavigationApp.registerObserver(navigationObserver)
                navigationObserverRegistered = true
            }

            syncNavigationState()
        } catch (error: Exception) {
            diagnostics.error(
                code = "navigation_sdk_initialization_failed",
                message = error.message
                    ?: "SaMi turn-by-turn navigation could not be initialized.",
                surface = config.renderSurface,
            )

            onError(
                error.message
                    ?: "SaMi turn-by-turn navigation could not be initialized.",
            )
        }
    }

    private fun resolveLifecycleOwner(candidate: Context): LifecycleOwner? {
        var current: Context? = candidate

        while (current != null) {
            if (current is LifecycleOwner) {
                return current
            }

            current = (current as? ContextWrapper)?.baseContext
        }

        return null
    }

    /**
     * Applies SaMi Location fixes and the current errand route.
     *
     * Order:
     * 1. Feed the SDK location provider.
     * 2. Start or stop the Navigation SDK trip session.
     * 3. Set camera mode before enabling following.
     * 4. Apply north-up state and speed.
     * 5. Process explicit recenter and overview requests.
     * 6. Establish route-preview camera ownership.
     * 7. Push route targets and origin into route guidance.
     * 8. Apply voice mute state.
     * 9. Emit navigation status.
     *
     * The camera mode is applied before navigation following is enabled.
     * This ensures active guidance keeps its perspective pitch even if
     * the route is temporarily unavailable.
     */
    private fun currentNavigationModeFromConfig(): String {
        val hasDestination =
            config.hasRouteDestination &&
                config.routeDestinationLatitude.isFinite() &&
                config.routeDestinationLatitude in -90.0..90.0 &&
                config.routeDestinationLongitude.isFinite() &&
                config.routeDestinationLongitude in -180.0..180.0

        return when {
            hasDestination -> "active_guidance"
            config.navigationActive -> "free_drive"
            else -> "idle"
        }
    }

    private fun dispatchNavigationStatus(mode: String) {
        onNavigationStatusChanged(
            mapOf(
                "active" to config.navigationActive,
                "mode" to mode,
                "cameraState" to navigationCameraState,
                "northUp" to config.northUp,
            ),
        )
    }

    private fun syncNavigationState() {
        val navigation = mapboxNavigation ?: return

        // 1. Feed SaMi's existing location into the Navigation SDK provider.
        if (config.hasUserLocation) {
            SaMiMapboxNavigationLocationProviderHolder.shared.updateFromSaMiLocation(
                latitude = config.userLatitude,
                longitude = config.userLongitude,
                bearing = if (config.hasUserBearing) {
                    config.userBearing
                } else {
                    null
                },
                speedMetersPerSecond = config.userSpeedMetersPerSecond,
                horizontalAccuracyMeters = config.userHorizontalAccuracyMeters,
                locationTimestampMillis = config.userLocationTimestamp,
            )
        }

        // 2. Determine whether Navigation SDK location tracking is required.
        val cameraNavigationEnabled =
            config.navigationActive ||
                config.cameraMode == "follow" ||
                config.cameraMode == "navigation"

        // 3. Manage the trip session.
        if (cameraNavigationEnabled && !tripSessionStarted) {
            runCatching {
                navigation.startTripSession()
            }.onSuccess {
                tripSessionStarted = true
            }.onFailure { error ->
                diagnostics.error(
                    code = "navigation_trip_session_start_failed",
                    message = error.message
                        ?: "Navigation tracking could not be started.",
                    surface = config.renderSurface,
                )

                onError(
                    error.message
                        ?: "Navigation tracking could not be started.",
                )
            }
        } else if (!cameraNavigationEnabled && tripSessionStarted) {
            runCatching {
                navigation.stopTripSession()
            }

            tripSessionStarted = false
        }

        // 4. NavigationCamera is the sole camera owner in follow/navigation.
        // The mode must be applied before enabling following.
        navigationCameraController?.setNavigationMode(
            config.cameraMode,
        )

        // A tilted camera is reserved for active turn-by-turn guidance.
        // This changes camera perspective only; the basemap remains flat 2D.
        mapView?.let { currentMapView ->
            SaMiMapboxCameraController.setPitchGestureEnabled(
                currentMapView,
                enabled = config.cameraMode == "navigation",
            )
        }

        navigationCameraController?.updateSpeed(
            config.userSpeedMetersPerSecond,
        )

        navigationCameraController?.setNorthUp(
            config.northUp,
        )

        navigationCameraController?.setNavigationEnabled(
            cameraNavigationEnabled,
        )

        // 5. Explicit recenter resumes FOLLOWING after manual exploration.
        if (
            lastNavigationCameraRecenterRequestId !=
            config.recenterRequestId
        ) {
            lastNavigationCameraRecenterRequestId =
                config.recenterRequestId

            navigationCameraController?.recenter()
        }

        // Route overview is an explicit camera request.
        if (
            lastNavigationCameraOverviewRequestId !=
            config.overviewRequestId
        ) {
            lastNavigationCameraOverviewRequestId =
                config.overviewRequestId

            navigationCameraController?.showOverview()
        }

        // 6. Set route-preview ownership before changing route targets.
        routeGuidanceController?.setCameraMode(config.cameraMode)
        routeGuidanceController?.setRoutePreviewMode(config.routePreviewMode)
        routeGuidanceController?.setRoutePreference(config.routePreference)

        // 7. Validate route destination.
        val destination = if (
            config.hasRouteDestination &&
            config.routeDestinationLatitude.isFinite() &&
            config.routeDestinationLatitude in -90.0..90.0 &&
            config.routeDestinationLongitude.isFinite() &&
            config.routeDestinationLongitude in -180.0..180.0
        ) {
            Point.fromLngLat(
                config.routeDestinationLongitude,
                config.routeDestinationLatitude,
            )
        } else {
            null
        }

        if (destination == null) {
            maneuverGuidanceController?.hide()
        }

        val waypoint = if (
            config.hasRouteDestination &&
            config.hasRouteWaypoint &&
            config.routeWaypointLatitude.isFinite() &&
            config.routeWaypointLatitude in -90.0..90.0 &&
            config.routeWaypointLongitude.isFinite() &&
            config.routeWaypointLongitude in -180.0..180.0
        ) {
            Point.fromLngLat(
                config.routeWaypointLongitude,
                config.routeWaypointLatitude,
            )
        } else {
            null
        }

        val destinationKey = destination?.let {
            "d:${it.latitude()},${it.longitude()},${config.routeProfile}"
        } ?: "d:null"

        val waypointKey = waypoint?.let {
            "w:${it.latitude()},${it.longitude()}"
        } ?: "w:null"

        val routeKey = "$destinationKey|$waypointKey"

        if (routeKey != lastRouteKey) {
            voiceGuidanceController.onRouteChanged()
            lastRouteKey = routeKey
        }

        routeGuidanceController?.setDestination(
            point = destination,
            label = config.routeDestinationLabel,
            profile = config.routeProfile,
        )

        routeGuidanceController?.setWaypoint(
            point = waypoint,
            label = config.routeWaypointLabel,
        )

        // 8. Navigation-active state.
        routeGuidanceController?.setNavigationActive(
            config.navigationActive,
        )

        // 9. Feed the current SaMi origin fix.
        if (config.hasUserLocation) {
            routeGuidanceController?.updateOrigin(
                Point.fromLngLat(
                    config.userLongitude,
                    config.userLatitude,
                ),
            )
        }

        // 10. Voice mute state.
        voiceGuidanceController.setMuted(config.voiceGuidanceMuted)

        // 11. Navigation status.
        dispatchNavigationStatus(
            mode = when {
                destination != null -> "active_guidance"
                config.navigationActive -> "free_drive"
                else -> "idle"
            },
        )
    }

    private fun createMapView() {
        if (disposed || mapView != null) return

        val parent = host

        if (
            !hostAttached ||
            parent == null ||
            !parent.isAttachedToWindow
        ) {
            return
        }

        if (config.accessToken.isBlank()) {
            reportError(
                code = "missing_access_token",
                message = "SaMi Maps requires EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN.",
            )
            return
        }

        try {
            MapboxOptions.accessToken = config.accessToken

            val pluginsWithoutScaleBar =
                MapInitOptions.defaultPluginList.filterNot { plugin ->
                    plugin.id == Plugin.MAPBOX_SCALEBAR_PLUGIN_ID
                }

            val initOptions = MapInitOptions(
                context = context,
                plugins = pluginsWithoutScaleBar,
                cameraOptions = restoredCamera
                    ?: SaMiMapboxCameraController.createInitialCamera(config),
                textureView = true,
                styleUri = config.mapStyleURL,
            )

            val createdMapView = MapView(context, initOptions)

            createdMapView.layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )

            mapView = createdMapView
            mapGeneration += 1

            mapLoaded = false
            firstFrameRendered = false
            readyDispatched = false
            firstUsableLayoutLogged = false
            styleRetryAttempts = 0

            styleController =
                SaMiMapboxStyleController(diagnostics).also {
                    it.recordInitialStyle(config.mapStyleURL)
                }

            createdMapView.addRendererSetupErrorListener(
                rendererSetupErrorListener,
            )

            createdMapView.addOnLayoutChangeListener(
                layoutChangeListener,
            )

            configureMapControls(createdMapView)
            attachManeuverGuidanceView(createdMapView)

            // One NavigationCamera instance belongs to this MapView lifecycle.
            navigationCameraController =
                SaMiNavigationCameraController(createdMapView) { state ->
                    navigationCameraState = state.name

                    dispatchNavigationStatus(
                        mode = currentNavigationModeFromConfig(),
                    )
                }

            locationController =
              SaMiMapboxLocationController(
              createdMapView,
                )

            routeGuidanceController =
                SaMiRouteGuidanceController(
                    context = context,
                    mapView = createdMapView,
                    onRouteEvent = onRouteChanged,
                )

            // Restore the active route if Navigation was attached before
            // the native MapView was created.
            mapboxNavigation
                ?.getNavigationRoutes()
                ?.firstOrNull()
                ?.let { route ->
                    navigationCameraController?.updateRoute(route)
                }

            mapboxNavigation?.let {
                routeGuidanceController?.attach(it)
            }

            mapboxNavigation?.let {
                voiceGuidanceController.attach(it)
            }

            subscribeToMapEvents(
                createdMapView,
                mapGeneration,
            )

            parent.addView(
                createdMapView,
                ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                ),
            )

            parent.requestLayout()
            parent.invalidate()

            diagnostics.info(
                code = "map_view_created",
                message = "Created Mapbox Maps SDK MapView (generation $mapGeneration) directly inside the ExpoView.",
                surface = config.renderSurface,
            )

            // Location first, then route — same ordering invariant as update().
            locationController?.update(config)
            syncNavigationState()
        } catch (error: Exception) {
            destroyCurrentMapView()

            reportError(
                code = "map_view_creation_failed",
                message = error.message
                    ?: "SaMi Maps could not create the native MapView.",
            )
        }
    }

    private fun configureMapControls(nativeMapView: MapView) {
        SaMiMapboxCameraController.applyTwoDimensionalGesturePolicy(
            nativeMapView,
        )

        nativeMapView.logo.enabled = true
        nativeMapView.attribution.enabled = true

        val density =
            nativeMapView.resources.displayMetrics.density
                .takeIf { it.isFinite() && it > 0f }
                ?: 1f

        // Keep Mapbox's native compass as the only compass control. It
        // lives between Sound and Google Maps in the right-side stack.
        nativeMapView.compass.updateSettings {
            enabled = config.showCompass
            clickable = true
            fadeWhenFacingNorth = false
            position = Gravity.BOTTOM or Gravity.RIGHT
            marginBottom = 120f * density
            marginRight = 16f * density
        }

        compassClickListener?.let { previous ->
            runCatching {
                nativeMapView.compass.removeCompassClickListener(previous)
            }
        }

        val listener = OnCompassClickListener {
            // Mapbox's native compass click recentres north. On the next
            // press, re-enable direction-of-travel following.
            val nextNorthUp = !config.northUp
            config = config.copy(northUp = nextNorthUp)
            navigationCameraController?.setNorthUp(nextNorthUp)
            dispatchNavigationStatus(
                mode = currentNavigationModeFromConfig(),
            )
        }

        compassClickListener = listener
        nativeMapView.compass.addCompassClickListener(listener)
    }

private fun attachManeuverGuidanceView(
    nativeMapView: MapView,
) {
    val maneuverView =
        LayoutInflater.from(context).inflate(
            R.layout.sami_maneuver_guidance,
            nativeMapView,
            false,
        ) as MapboxManeuverView

    val density =
        nativeMapView.resources.displayMetrics.density
            .takeIf { it.isFinite() && it > 0f }
            ?: 1f
val upcomingManeuversView = RecyclerView(context).apply {
    visibility = View.GONE
    isNestedScrollingEnabled = false
    overScrollMode = View.OVER_SCROLL_NEVER
    itemAnimator = null

    background = GradientDrawable().apply {
        shape = GradientDrawable.RECTANGLE
        setColor(Color.BLACK)
        cornerRadius = 12f * density
        setStroke(
            (1f * density).toInt(),
            Color.rgb(55, 55, 55),
        )
    }

    clipToOutline = true
    elevation = 8f * density
}

   val upcomingStatusView = TextView(context).apply {
    setTextColor(Color.WHITE)
    textSize = 14f
    setTypeface(typeface, Typeface.BOLD)
    gravity = Gravity.CENTER_VERTICAL

    setPadding(
        (14f * density).toInt(),
        (10f * density).toInt(),
        (14f * density).toInt(),
        (10f * density).toInt(),
    )

    background = GradientDrawable().apply {
        shape = GradientDrawable.RECTANGLE
        setColor(Color.BLACK)
        cornerRadius = 12f * density
        setStroke(
            (1f * density).toInt(),
            Color.rgb(55, 55, 55),
        )
    }

    clipToOutline = true
    elevation = 8f * density
    visibility = View.GONE
}

    val reroutingView = TextView(context).apply {
        text = "Rerouting…"
        setTextColor(Color.WHITE)
        textSize = 18f
        setTypeface(typeface, Typeface.BOLD)
        gravity = Gravity.CENTER
        setPadding(
            (18f * density).toInt(),
            (18f * density).toInt(),
            (18f * density).toInt(),
            (18f * density).toInt(),
        )
        setBackgroundColor(Color.BLACK)
        elevation = 12f * density
        visibility = View.GONE
    }

val controller = SaMiManeuverGuidanceController(
    context = context,
    view = maneuverView,
    upcomingView = upcomingManeuversView,
    upcomingStatusView = upcomingStatusView,
    reroutingView = reroutingView,
)

    val statusBarResource =
        nativeMapView.resources.getIdentifier(
            "status_bar_height",
            "dimen",
            "android",
        )

    val statusBarHeightPx =
        if (statusBarResource > 0) {
            nativeMapView.resources.getDimensionPixelSize(
                statusBarResource,
            )
        } else {
            (24f * density).toInt()
        }

    val mainLayoutParams = FrameLayout.LayoutParams(
        FrameLayout.LayoutParams.MATCH_PARENT,
        FrameLayout.LayoutParams.WRAP_CONTENT,
        Gravity.TOP or Gravity.CENTER_HORIZONTAL,
    ).apply {
        leftMargin = (12f * density).toInt()
        rightMargin = (12f * density).toInt()
        topMargin = statusBarHeightPx + (8f * density).toInt()
    }

    // Compact, left-aligned upcoming-turn preview.
    val upcomingLayoutParams = FrameLayout.LayoutParams(
        (260f * density).toInt(),
        FrameLayout.LayoutParams.WRAP_CONTENT,
        Gravity.TOP or Gravity.START,
    ).apply {
        leftMargin = (12f * density).toInt()
    }

    nativeMapView.addView(
        controller.view,
        mainLayoutParams,
    )
    
    nativeMapView.addView(
    controller.upcomingStatusView,
    FrameLayout.LayoutParams(upcomingLayoutParams),
    )

    nativeMapView.addView(
        controller.reroutingView,
        mainLayoutParams,
    )

    nativeMapView.addView(
        controller.upcomingView,
        upcomingLayoutParams,
    )

    // Keep the preview directly below the main banner. The main banner
    // can grow or shrink when lane guidance becomes available.
    val upcomingGapPx = (8f * density).toInt()

   controller.view.addOnLayoutChangeListener {
        _, _, _, _, bottom, _, _, _, _ ->

    val nextTopMargin = bottom + upcomingGapPx

    listOf(
        controller.upcomingView,
        controller.upcomingStatusView,
    ).forEach { preview ->
        val params =
            preview.layoutParams as? FrameLayout.LayoutParams
                ?: return@forEach

        if (params.topMargin != nextTopMargin) {
            params.topMargin = nextTopMargin
            preview.layoutParams = params
        }
    }
}

   controller.view.post {
    val nextTopMargin =
        controller.view.bottom + upcomingGapPx

    listOf(
        controller.upcomingView,
        controller.upcomingStatusView,
    ).forEach { preview ->
        val params =
            preview.layoutParams as? FrameLayout.LayoutParams
                ?: return@forEach

        params.topMargin = nextTopMargin
        preview.layoutParams = params
    }
}

    maneuverGuidanceController = controller
    controller.setRerouting(rerouteInProgress)
}

    private fun subscribeToMapEvents(
        nativeMapView: MapView,
        generation: Int,
    ) {
        subscriptions += nativeMapView.mapboxMap.subscribeMapLoaded {
            if (
                generation != mapGeneration ||
                disposed
            ) {
                return@subscribeMapLoaded
            }

            nativeMapView.post {
                if (
                    generation != mapGeneration ||
                    disposed
                ) {
                    return@post
                }

                mapLoaded = true

                styleController?.applyStandardStyleConfig(
                    mapView = nativeMapView,
                    lightPreset = config.mapStylePreset,
                    surface = config.renderSurface,
                )

                routeGuidanceController?.onStyleLoaded()

                styleRetryAttempts = 0
                cancelPendingStyleRetry()

                diagnostics.info(
                    code = "map_loaded",
                    message = "Mapbox reported that the style and visible map tiles have loaded.",
                    surface = config.renderSurface,
                )

                maybeDispatchReady(nativeMapView)
            }
        }

        subscriptions += nativeMapView.mapboxMap.subscribeMapLoadingError {
            error ->
            if (
                generation != mapGeneration ||
                disposed
            ) {
                return@subscribeMapLoadingError
            }

            val message = error.message
                ?: "Mapbox reported an unspecified style or tile loading error."

            nativeMapView.post {
                if (
                    generation != mapGeneration ||
                    disposed
                ) {
                    return@post
                }

                reportError(
                    code = "map_loading_error",
                    message = message,
                )

                scheduleStyleRetry(
                    nativeMapView,
                    generation,
                )
            }
        }

        subscriptions += nativeMapView.mapboxMap.subscribeRenderFrameFinished {
            if (
                generation != mapGeneration ||
                disposed
            ) {
                return@subscribeRenderFrameFinished
            }

            nativeMapView.post {
                if (
                    generation != mapGeneration ||
                    disposed
                ) {
                    return@post
                }

                if (!mapLoaded) return@post

                if (!firstFrameRendered) {
                    firstFrameRendered = true

                    diagnostics.info(
                        code = "first_render_frame_after_map_loaded",
                        message = "Mapbox completed a render frame after the active style and visible tiles loaded.",
                        surface = config.renderSurface,
                    )
                }

                maybeDispatchReady(nativeMapView)
            }
        }

        subscriptions += nativeMapView.mapboxMap.subscribeCameraChanged {
            if (
                generation != mapGeneration ||
                disposed
            ) {
                return@subscribeCameraChanged
            }

            nativeMapView.post {
                if (
                    generation != mapGeneration ||
                    disposed
                ) {
                    return@post
                }

                // Store the real camera for lifecycle restoration only.
                captureCameraStateForRestore(nativeMapView)

                onCameraChanged(
                    SaMiMapboxCameraController.cameraPayload(
                        nativeMapView,
                    ),
                )
            }
        }

        nativeMapView.gestures.addOnMapClickListener { point: Point ->
            if (
                generation == mapGeneration &&
                !disposed
            ) {
                nativeMapView.post {
                    if (
                        generation != mapGeneration ||
                        disposed
                    ) {
                        return@post
                    }

                    routeGuidanceController?.selectAlternativeRouteAt(point)

                    onMapTap(
                        mapOf(
                            "latitude" to point.latitude(),
                            "longitude" to point.longitude(),
                        ),
                    )
                }
            }

            true
        }
    }

    private fun scheduleStyleRetry(
        nativeMapView: MapView,
        generation: Int,
    ) {
        if (styleRetryAttempts >= MAX_STYLE_RETRIES) {
            diagnostics.error(
                code = "map_style_retry_exhausted",
                message = "Mapbox style loading failed after $MAX_STYLE_RETRIES automatic retries. Check connectivity and the configured public Mapbox token.",
                surface = config.renderSurface,
            )
            return
        }

        styleRetryAttempts += 1

        val attempt = styleRetryAttempts
        val delayMs = 1_500L * attempt

        cancelPendingStyleRetry()

        val retry = Runnable {
            pendingStyleRetry = null

            if (
                disposed ||
                !hostAttached ||
                generation != mapGeneration
            ) {
                return@Runnable
            }

            if (
                mapView !== nativeMapView ||
                !nativeMapView.isAttachedToWindow
            ) {
                return@Runnable
            }

            if (
                nativeMapView.width <= 0 ||
                nativeMapView.height <= 0
            ) {
                return@Runnable
            }

            diagnostics.warning(
                code = "map_style_retry",
                message = "Retrying Mapbox style ${config.mapStyleURL} (attempt $attempt of $MAX_STYLE_RETRIES).",
                surface = config.renderSurface,
            )

            styleController?.retryStyle(
                mapView = nativeMapView,
                styleUri = config.mapStyleURL,
                surface = config.renderSurface,
                beforeLoad = {
                    mapLoaded = false
                    firstFrameRendered = false
                    readyDispatched = false
                },
            )
        }

        pendingStyleRetry = retry
        mainHandler.postDelayed(retry, delayMs)

        diagnostics.warning(
            code = "map_style_retry_scheduled",
            message = "Mapbox style loading failed; retry $attempt of $MAX_STYLE_RETRIES is scheduled in ${delayMs}ms.",
            surface = config.renderSurface,
        )
    }

    private fun cancelPendingStyleRetry() {
        pendingStyleRetry?.let {
            mainHandler.removeCallbacks(it)
        }

        pendingStyleRetry = null
    }

    private fun maybeDispatchReady(candidate: MapView?) {
        val currentMapView = candidate ?: return

        if (disposed || readyDispatched) return
        if (!hostAttached || !currentMapView.isAttachedToWindow) return
        if (currentMapView.width <= 0 || currentMapView.height <= 0) return
        if (!mapLoaded || !firstFrameRendered) return

        readyDispatched = true

        val payload = mapOf(
            "ready" to true,
            "styleLoaded" to true,
            "firstFrameRendered" to true,
            "renderSurface" to config.renderSurface,
            "width" to currentMapView.width,
            "height" to currentMapView.height,
            "generation" to mapGeneration,
        )

        diagnostics.info(
            code = "map_ready_verified",
            message = "SaMi Maps is ready: style loaded, first frame rendered, and native view has a non-zero size.",
            surface = config.renderSurface,
        )

        onReady(payload)
    }

    private fun recreateMapView(reason: String) {
        if (disposed || !hostAttached) return

        val targetHost = host ?: return
        val request = ++recreationSequence
        val oldGeneration = mapGeneration

        diagnostics.info(
            code = "map_view_recreation_started",
            message = "Starting MapView recreation ($reason); current generation=$oldGeneration.",
            surface = config.renderSurface,
        )

        cancelPendingStyleRetry()
        destroyCurrentMapView()

        diagnostics.info(
            code = "map_view_recreation_deferred",
            message = "Old MapView has been detached and destroyed; replacement is scheduled for the next UI frame.",
            surface = config.renderSurface,
        )

        targetHost.postOnAnimation {
            if (request != recreationSequence) {
                return@postOnAnimation
            }

            if (
                disposed ||
                !hostAttached ||
                host !== targetHost
            ) {
                return@postOnAnimation
            }

            if (mapView != null) {
                return@postOnAnimation
            }

            if (!targetHost.isAttachedToWindow) {
                diagnostics.warning(
                    code = "map_view_recreation_host_detached",
                    message = "Replacement MapView was not created because the native host detached before the next frame.",
                    surface = config.renderSurface,
                )
                return@postOnAnimation
            }

            createMapView()
        }
    }

    private fun destroyCurrentMapView() {
        cancelPendingStyleRetry()

        subscriptions.forEach { cancelable ->
            runCatching {
                cancelable.cancel()
            }
        }

        subscriptions.clear()

        val currentMapView = mapView
        mapView = null

        navigationCameraController?.dispose()
        navigationCameraController = null

        maneuverGuidanceController?.dispose()
        maneuverGuidanceController = null

        styleController = null

        locationController?.dispose()
        locationController = null

        routeGuidanceController?.dispose()
        routeGuidanceController = null

        if (currentMapView != null) {
            currentMapView.removeOnLayoutChangeListener(
                layoutChangeListener,
            )

            runCatching {
                currentMapView.removeRendererSetupErrorListener(
                    rendererSetupErrorListener,
                )
            }

            val parent = currentMapView.parent as? ViewGroup

            if (parent != null) {
                runCatching {
                    parent.removeView(currentMapView)
                }.onFailure { error ->
                    diagnostics.warning(
                        code = "map_view_detach_warning",
                        message = error.message
                            ?: "Android could not detach the previous MapView from the parent.",
                        surface = config.renderSurface,
                    )
                }
            }

            if (currentMapView.isAttachedToWindow) {
                diagnostics.warning(
                    code = "map_view_still_attached_before_destroy",
                    message = "MapView still reports window attachment after parent removal; destroying defensively.",
                    surface = config.renderSurface,
                )
            }

            runCatching {
                currentMapView.onDestroy()
            }.onFailure { error ->
                diagnostics.warning(
                    code = "map_view_destroy_warning",
                    message = error.message
                        ?: "Mapbox MapView cleanup returned a warning.",
                    surface = config.renderSurface,
                )
            }
        }

        mapLoaded = false
        firstFrameRendered = false
        readyDispatched = false
        firstUsableLayoutLogged = false
        styleRetryAttempts = 0
    }

    private fun reportError(
        code: String,
        message: String,
    ) {
        diagnostics.error(
            code = code,
            message = message,
            surface = config.renderSurface,
        )

        onError(message)
    }

    private fun normalize(input: SaMiMapboxConfig): SaMiMapboxConfig {
        val latitude =
            input.initialLatitude.takeIf {
                it.isFinite() && it in -90.0..90.0
            } ?: SaMiMapboxDefaults.DEFAULT_LATITUDE

        val longitude =
            input.initialLongitude.takeIf {
                it.isFinite() && it in -180.0..180.0
            } ?: SaMiMapboxDefaults.DEFAULT_LONGITUDE

        val zoom =
            input.initialZoom.takeIf {
                it.isFinite()
            } ?: 14.5

        val bearing =
            input.initialBearing.takeIf {
                it.isFinite()
            } ?: 0.0

        val style =
            input.mapStyleURL.trim().ifBlank {
                SaMiMapboxDefaults.STANDARD_STYLE
            }

        val surface = "texture"

        val userLatitude =
            input.userLatitude.takeIf {
                it.isFinite() && it in -90.0..90.0
            } ?: SaMiMapboxDefaults.DEFAULT_LATITUDE

        val userLongitude =
            input.userLongitude.takeIf {
                it.isFinite() && it in -180.0..180.0
            } ?: SaMiMapboxDefaults.DEFAULT_LONGITUDE

        val userBearing =
            input.userBearing.takeIf {
                it.isFinite() && it >= 0.0 && it < 360.0
            } ?: 0.0

        val userCompassHeading =
            input.userCompassHeading.takeIf {
                it.isFinite() && it >= 0.0 && it < 360.0
            } ?: 0.0

        val hasUserCompassHeading =
            input.hasUserCompassHeading &&
                input.userCompassHeading.isFinite() &&
                input.userCompassHeading >= 0.0 &&
                input.userCompassHeading < 360.0

        val userCompassCalibration =
            input.userCompassCalibration.takeIf {
                it.isFinite() && it in 0.0..3.0
            } ?: -1.0

        val userCompassTimestamp =
            input.userCompassTimestamp.takeIf {
                it.isFinite() && it > 0.0
            } ?: 0.0

        val cameraMode =
            input.cameraMode.takeIf {
                it == "free" ||
                    it == "follow" ||
                    it == "navigation"
            } ?: "free"

        val routePreviewMode =
            input.routePreviewMode.takeIf {
                it == "default" ||
                    it == "incoming" ||
                    it == "pickup"
            } ?: "default"

        val lightPreset =
            input.mapStylePreset.takeIf {
                it == "day" || it == "night"
            } ?: "day"

        return input.copy(
            accessToken = input.accessToken.trim(),
            mapStyleURL = style,
            mapStylePreset = lightPreset,
            initialLatitude = latitude,
            initialLongitude = longitude,
            initialZoom = zoom.coerceIn(2.0, 20.0),
            initialBearing = bearing,
            renderSurface = surface,
            screenActive = input.screenActive,
            userLatitude = userLatitude,
            userLongitude = userLongitude,
            userBearing = userBearing,
            hasUserCompassHeading = hasUserCompassHeading,
            userCompassHeading = userCompassHeading,
            userCompassCalibration = userCompassCalibration,
            userCompassTimestamp = userCompassTimestamp,
            cameraMode = cameraMode,
            routePreviewMode = routePreviewMode,
        )
    }

    private companion object {
        const val MAX_STYLE_RETRIES = 3

        @Volatile
        var navigationAppConfigured = false
    }
}
