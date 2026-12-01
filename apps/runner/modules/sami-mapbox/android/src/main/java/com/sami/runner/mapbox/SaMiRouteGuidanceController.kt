package com.sami.runner.mapbox

import android.content.Context
import android.graphics.Color

import com.mapbox.api.directions.v5.DirectionsCriteria
import com.mapbox.api.directions.v5.models.DirectionsRoute
import com.mapbox.api.directions.v5.models.RouteLeg
import com.mapbox.api.directions.v5.models.RouteOptions
import com.mapbox.geojson.LineString
import com.mapbox.geojson.Point
import com.mapbox.maps.CameraOptions
import com.mapbox.maps.EdgeInsets
import com.mapbox.maps.MapView
import com.mapbox.maps.plugin.animation.MapAnimationOptions
import com.mapbox.maps.plugin.animation.easeTo
import com.mapbox.navigation.base.extensions.applyDefaultNavigationOptions
import com.mapbox.navigation.base.route.NavigationRoute
import com.mapbox.navigation.base.route.NavigationRouterCallback
import com.mapbox.navigation.base.route.RouterFailure
import com.mapbox.navigation.base.route.RouterOrigin
import com.mapbox.navigation.core.MapboxNavigation
import com.mapbox.navigation.core.directions.session.RoutesObserver
import com.mapbox.navigation.core.directions.session.RoutesUpdatedResult
import com.mapbox.navigation.core.trip.session.RouteProgressObserver
import com.mapbox.navigation.ui.maps.route.line.api.MapboxRouteLineApi
import com.mapbox.navigation.ui.maps.route.line.api.MapboxRouteLineView
import com.mapbox.navigation.ui.maps.route.line.model.MapboxRouteLineApiOptions
import com.mapbox.navigation.ui.maps.route.line.model.MapboxRouteLineViewOptions
import com.mapbox.navigation.ui.maps.route.line.model.RouteLineColorResources

/**
 * Manages real Mapbox Navigation SDK route guidance for SaMi Runner.
 *
 * Responsibilities:
 * - Calculate road-network routes.
 * - Activate Navigation SDK routes.
 * - Render primary and alternative routes.
 * - Update the route line as the runner moves.
 * - Observe route progress and SDK rerouting.
 * - Frame the complete road route during an incoming-errand preview.
 *
 * Route modes:
 *   • Single-leg (default): destination only. Route = origin → destination.
 *   • Two-leg with waypoint: destination + waypoint. Route =
 *     origin → waypoint → destination. Per-leg summaries are emitted
 *     via `waypointLeg` / `destinationLeg` in every route event.
 *
 * The per-leg summaries give screens an accurate "run to pickup" ETA and
 * "pickup → dropoff" trip distance without recomputing. They are cached
 * once per route activation and repeated on every progress update so the
 * incoming screen's ETA pill stays stable across ticks.
 *
 * Preview framing does not start a Navigation SDK trip session.
 */
internal class SaMiRouteGuidanceController(
    context: Context,
    private val mapView: MapView,
    private val onRouteEvent: (Map<String, Any?>) -> Unit,
) {

    private val routeLineApi = MapboxRouteLineApi(
        MapboxRouteLineApiOptions.Builder()
            .vanishingRouteLineEnabled(true)
            .build()
    )

    private val routeLineView = MapboxRouteLineView(
        MapboxRouteLineViewOptions.Builder(context)
            .routeLineColorResources(
                RouteLineColorResources.Builder()
                    .routeDefaultColor(Color.parseColor("#287DFF"))
                    .routeCasingColor(Color.parseColor("#00143D"))
                    .routeLineTraveledColor(Color.parseColor("#75B5FF"))
                    .routeLowCongestionColor(Color.parseColor("#4A9BFF"))
                    .routeModerateCongestionColor(Color.parseColor("#287DFF"))
                    .routeHeavyCongestionColor(Color.parseColor("#1B60CF"))
                    .routeSevereCongestionColor(Color.parseColor("#123F91"))
                    .routeUnknownCongestionColor(Color.parseColor("#287DFF"))
                    .alternativeRouteDefaultColor(Color.parseColor("#8ABEFF"))
                    .alternativeRouteCasingColor(Color.parseColor("#17345E"))
                    .alternativeRouteLowCongestionColor(Color.parseColor("#9CCAFF"))
                    .alternativeRouteModerateCongestionColor(Color.parseColor("#82B9FA"))
                    .alternativeRouteHeavyCongestionColor(Color.parseColor("#689DE6"))
                    .alternativeRouteSevereCongestionColor(Color.parseColor("#4B7FC9"))
                    .alternativeRouteUnknownCongestionColor(Color.parseColor("#8ABEFF"))
                    .build(),
            )
            .displaySoftGradientForTraffic(true)
            .softGradientTransition(24.0)
            .routeLineBelowLayerId("road-label-navigation")
            .build()
    )

    private var navigation: MapboxNavigation? = null

    // ── Route state ──────────────────────────────────────────────────
    private var destination: Point? = null
    private var destinationLabel = ""
    private var waypoint: Point? = null
    private var waypointLabel = ""
    private var routingProfile = DirectionsCriteria.PROFILE_DRIVING_TRAFFIC
    private var latestOrigin: Point? = null
    private var latestRoutes: List<NavigationRoute> = emptyList()
    private var pendingRouteRequestId: Long? = null
    private var requestGeneration = 0
    private var lastRequestAttemptAt = 0L
    private var observersRegistered = false
    private var disposed = false
    private var routeActive = false

    // ── Per-leg summaries ────────────────────────────────────────────
    //
    // Populated once per route activation from the DirectionsRoute legs
    // and repeated on every progress emit so the incoming screen's ETA
    // pill never falls back to "Calculating route…".
    //
    // shape: { "durationSeconds": Double, "distanceMeters": Double }
    // matches `SaMiRouteLegSummary` in TypeScript.

    private var activeWaypointLeg: Map<String, Double>? = null
    private var activeDestinationLeg: Map<String, Double>? = null

    /** False for incoming preview; true after accepted navigation starts. */
    private var navigationActive = false

    /** Prevents preview fitting from repeatedly taking camera control. */
    private var previewCameraFitted = false

    val isGuidanceActive: Boolean
        get() = routeActive

    /** True only when both a waypoint and a destination are set. */
    private val hasActiveWaypoint: Boolean
        get() = waypoint != null && destination != null

    /* ------------------------------------------------------------------ */
    /* NAVIGATION MODE                                                    */
    /* ------------------------------------------------------------------ */

    fun setNavigationActive(active: Boolean) {
        if (disposed || navigationActive == active) return

        navigationActive = active

        if (active) {
            previewCameraFitted = true
            return
        }

        previewCameraFitted = false
        latestRoutes.firstOrNull()?.let { route ->
            fitPreviewCamera(route)
        }
    }

    /* ------------------------------------------------------------------ */
    /* ROUTE OBSERVER                                                     */
    /* ------------------------------------------------------------------ */

    private val routesObserver = object : RoutesObserver {
        override fun onRoutesChanged(result: RoutesUpdatedResult) {
            if (disposed) return

            val routes = result.navigationRoutes
            if (routes.isEmpty()) {
                latestRoutes = emptyList()
                clearLegCaches()
                routeActive = false
                clearRenderedRoute()
                emitRouteEvent(
                    status = if (destination == null) "idle" else "waiting_for_location"
                )
                return
            }

            latestRoutes = routes
            routeActive = true
            populateLegCaches(routes.firstOrNull()?.directionsRoute)
            renderRoutes(routes)
            emitRouteEvent(status = "active")
        }
    }

    /* ------------------------------------------------------------------ */
    /* ROUTE PROGRESS                                                     */
    /* ------------------------------------------------------------------ */

    private val routeProgressObserver = RouteProgressObserver { progress ->
        if (disposed) return@RouteProgressObserver

        routeLineApi.updateWithRouteProgress(progress) { update ->
            mapView.post {
                if (disposed) return@post
                mapView.mapboxMap.style?.let { style ->
                    routeLineView.renderRouteLineUpdate(style, update)
                    routeLineView.showTraffic(style)
                }
            }
        }

        val currentStepProgress =
            progress.currentLegProgress?.currentStepProgress
        val bannerInstructions = progress.bannerInstructions

        val routeSummary = latestRoutes.firstOrNull()?.directionsRoute

        onRouteEvent(
            mapOf(
                "status" to "active",
                "destinationLabel" to destinationLabel,

                // Total route distance and ETA from Mapbox.
                "routeDistanceMeters" to routeSummary?.distance(),
                "routeDurationSeconds" to routeSummary?.duration(),

                // Per-leg summaries (null when no waypoint is active).
                // Repeated on every progress tick so the incoming screen's
                // ETA pill stays stable — the values don't flicker to null.
                "waypointLeg" to activeWaypointLeg,
                "destinationLeg" to activeDestinationLeg,

                // Remaining navigation values.
                "distanceRemainingMeters" to progress.distanceRemaining,
                "durationRemainingSeconds" to progress.durationRemaining,
                "fractionTraveled" to progress.fractionTraveled,
                "nextInstruction" to bannerInstructions?.primary()?.text(),
                "secondaryInstruction" to bannerInstructions?.secondary()?.text(),
                "stepDistanceRemainingMeters" to currentStepProgress?.distanceRemaining,
                "stepDurationRemainingSeconds" to currentStepProgress?.durationRemaining,
                "stepFractionTraveled" to currentStepProgress?.fractionTraveled,
                "routeProgressState" to progress.currentState.name,
            )
        )
    }

    /* ------------------------------------------------------------------ */
    /* ATTACH NAVIGATION                                                  */
    /* ------------------------------------------------------------------ */

    fun attach(mapboxNavigation: MapboxNavigation) {
        if (disposed) return

        if (navigation === mapboxNavigation && observersRegistered) return

        detach()
        navigation = mapboxNavigation
        mapboxNavigation.registerRoutesObserver(routesObserver)
        mapboxNavigation.registerRouteProgressObserver(routeProgressObserver)
        observersRegistered = true

        val existingRoutes = mapboxNavigation.getNavigationRoutes()
        if (existingRoutes.isNotEmpty()) {
            latestRoutes = existingRoutes
            routeActive = true
            populateLegCaches(existingRoutes.firstOrNull()?.directionsRoute)
            renderRoutes(existingRoutes)
        } else {
            routeActive = false
            clearLegCaches()
            requestRouteWhenReady()
        }
    }

    /* ------------------------------------------------------------------ */
    /* LIVE LOCATION                                                      */
    /* ------------------------------------------------------------------ */

    fun updateOrigin(point: Point) {
        if (disposed) return
        latestOrigin = point

        if (routeActive) {
            val update = routeLineApi.updateTraveledRouteLine(point)
            mapView.post {
                if (disposed) return@post
                mapView.mapboxMap.style?.let { style ->
                    routeLineView.renderRouteLineUpdate(style, update)
                }
            }
        }

        requestRouteWhenReady()
    }

    /* ------------------------------------------------------------------ */
    /* DESTINATION                                                        */
    /* ------------------------------------------------------------------ */

    fun setDestination(
        point: Point?,
        label: String,
        profile: String,
    ) {
        if (disposed) return

        val normalizedProfile = when (profile) {
            DirectionsCriteria.PROFILE_CYCLING -> DirectionsCriteria.PROFILE_CYCLING
            else -> DirectionsCriteria.PROFILE_DRIVING_TRAFFIC
        }

        val unchanged =
            destination?.latitude() == point?.latitude() &&
                destination?.longitude() == point?.longitude() &&
                routingProfile == normalizedProfile

        destinationLabel = label.trim()
        if (unchanged) return

        requestGeneration += 1
        cancelPendingRequest()

        destination = point
        routingProfile = normalizedProfile
        routeActive = false
        latestRoutes = emptyList()
        lastRequestAttemptAt = 0L
        previewCameraFitted = false
        clearLegCaches()

        navigation?.setNavigationRoutes(emptyList())
        clearRenderedRoute()

        if (point == null) {
            emitRouteEvent("idle")
            return
        }

        emitRouteEvent("waiting_for_location")
        requestRouteWhenReady()
    }

    /* ------------------------------------------------------------------ */
    /* WAYPOINT                                                           */
    /* ------------------------------------------------------------------ */

    /**
     * Sets or clears the intermediate waypoint (pickup, in the incoming
     * errand preview).
     *
     * When both waypoint and destination are set, the route becomes
     * origin → waypoint → destination and per-leg summaries appear in
     * every route event.
     *
     * Ignored without a destination — no route exists for the waypoint
     * to be an intermediate stop of. Matches the TypeScript contract
     * in `SaMiMapbox.types.ts`.
     *
     * Deduplicates: an unchanged waypoint is a cheap no-op, so the
     * renderer can safely call this on every sync.
     */
    fun setWaypoint(point: Point?, label: String) {
        if (disposed) return

        val unchanged =
            waypoint?.latitude() == point?.latitude() &&
                waypoint?.longitude() == point?.longitude()

        waypointLabel = label.trim()
        if (unchanged) return

        requestGeneration += 1
        cancelPendingRequest()

        waypoint = point
        routeActive = false
        latestRoutes = emptyList()
        lastRequestAttemptAt = 0L
        previewCameraFitted = false
        clearLegCaches()

        navigation?.setNavigationRoutes(emptyList())
        clearRenderedRoute()

        if (destination == null) {
            // Waypoint alone has no route to re-calculate.
            emitRouteEvent("idle")
            return
        }

        emitRouteEvent("waiting_for_location")
        requestRouteWhenReady()
    }

    /* ------------------------------------------------------------------ */
    /* MAP STYLE                                                          */
    /* ------------------------------------------------------------------ */

    fun onStyleLoaded() {
        if (disposed) return
        val style = mapView.mapboxMap.style ?: return
        routeLineView.initializeLayers(style)

        if (latestRoutes.isNotEmpty()) {
            renderRoutes(latestRoutes)
        } else {
            requestRouteWhenReady()
        }
    }

    /* ------------------------------------------------------------------ */
    /* RENDER ROUTES                                                      */
    /* ------------------------------------------------------------------ */

    private fun renderRoutes(routes: List<NavigationRoute>) {
        val currentNavigation = navigation ?: return
        if (disposed || routes.isEmpty()) return

        val alternativesMetadata = currentNavigation.getAlternativeMetadataFor(routes)

        routeLineApi.setNavigationRoutes(routes, alternativesMetadata) { drawData ->
            mapView.post {
                if (disposed) return@post

                mapView.mapboxMap.style?.let { style ->
                    routeLineView.renderRouteDrawData(style, drawData)
                    routeLineView.showTraffic(style)
                }

                if (!navigationActive && !previewCameraFitted) {
                    fitPreviewCamera(routes.first())
                }
            }
        }
    }

    /* ------------------------------------------------------------------ */
    /* LEG CACHE HELPERS                                                  */
    /* ------------------------------------------------------------------ */

    /**
     * Populates the per-leg summary caches from the route's legs.
     *
     * Only meaningful when a waypoint is active. For a 3-coordinate route
     * (origin → waypoint → destination), Mapbox returns two legs:
     *   • legs[0] — origin → waypoint  (waypointLeg)
     *   • legs[1] — waypoint → destination (destinationLeg)
     *
     * For single-leg routes, both caches stay null and only the totals
     * are emitted. That preserves the previous single-leg behavior
     * byte-for-byte.
     */
    private fun populateLegCaches(route: DirectionsRoute?) {
        if (!hasActiveWaypoint || route == null) {
            clearLegCaches()
            return
        }

        val legs = route.legs()
        if (legs == null || legs.size < 2) {
            // Defensive: a waypoint route should always yield 2 legs.
            // If Mapbox ever returns fewer, fall back to single-leg
            // emission rather than pretending we have per-leg data.
            clearLegCaches()
            return
        }

        activeWaypointLeg = makeLegSummary(legs[0])
        activeDestinationLeg = makeLegSummary(legs[1])
    }

    private fun clearLegCaches() {
        activeWaypointLeg = null
        activeDestinationLeg = null
    }

    /**
     * Converts a MapboxDirections RouteLeg into the payload shape declared
     * by `SaMiRouteLegSummary` in `SaMiMapbox.types.ts`.
     *
     * Both fields come back nullable from Mapbox — nulls are treated as
     * "leg has no numeric summary" and the entire leg is omitted from the
     * event rather than being partially populated.
     */
    private fun makeLegSummary(leg: RouteLeg?): Map<String, Double>? {
        if (leg == null) return null

        val distance = leg.distance()
        val duration = leg.duration()

        if (distance == null || duration == null) return null
        if (!distance.isFinite() || !duration.isFinite()) return null

        return mapOf(
            "durationSeconds" to duration,
            "distanceMeters" to distance,
        )
    }

    /* ------------------------------------------------------------------ */
    /* INCOMING ROUTE PREVIEW CAMERA                                      */
    /* ------------------------------------------------------------------ */

    private fun fitPreviewCamera(route: NavigationRoute) {
        if (disposed || navigationActive || previewCameraFitted) return

        val encodedGeometry = route.directionsRoute.geometry()?.trim().orEmpty()
        if (encodedGeometry.isBlank()) return

        val coordinates = try {
            LineString.fromPolyline(encodedGeometry, POLYLINE_PRECISION).coordinates()
        } catch (_: Exception) {
            emptyList()
        }

        if (coordinates.size < 2) return

        mapView.post {
            if (disposed || navigationActive || previewCameraFitted) return@post

            val mapWidth = mapView.width
            val mapHeight = mapView.height
            if (mapWidth <= 0 || mapHeight <= 0) return@post

            val density = mapView.resources.displayMetrics.density
                .takeIf { it.isFinite() && it > 0f } ?: 1f

            val screenHeightDp = mapHeight / density
            val panelHeightDp = (screenHeightDp * PREVIEW_PANEL_RATIO).coerceIn(
                PREVIEW_PANEL_MIN_HEIGHT_DP,
                PREVIEW_PANEL_MAX_HEIGHT_DP,
            )

            val topPadding = PREVIEW_TOP_PADDING_DP * density
            val horizontalPadding = PREVIEW_HORIZONTAL_PADDING_DP * density
            val desiredBottomPadding =
                (panelHeightDp + PREVIEW_PANEL_EXTRA_PADDING_DP) * density
            val maximumBottomPadding = mapHeight * MAX_BOTTOM_PADDING_RATIO
            val bottomPadding = desiredBottomPadding.coerceAtMost(maximumBottomPadding)

            val availableHeight = mapHeight - topPadding - bottomPadding
            if (availableHeight < mapHeight * MIN_VISIBLE_MAP_RATIO) return@post

            // Apply the sheet obstruction as viewport padding, not route padding.
            val viewportPadding = EdgeInsets(
                topPadding.toDouble(),
                horizontalPadding.toDouble(),
                bottomPadding.toDouble(),
                horizontalPadding.toDouble(),
            )

            val baseCamera = CameraOptions.Builder()
                .bearing(0.0)
                .pitch(0.0)
                .padding(viewportPadding)
                .build()

            try {
                mapView.mapboxMap.cameraForCoordinates(
                    coordinates,
                    baseCamera,
                    null,
                    PREVIEW_MAX_ZOOM,
                    null,
                ) { fittedCamera ->
                    if (
                        disposed ||
                        navigationActive ||
                        !mapView.isAttachedToWindow
                    ) {
                        return@cameraForCoordinates
                    }

                    val flatCamera = CameraOptions.Builder()
                        .center(fittedCamera.center)
                        .zoom(fittedCamera.zoom)
                        .bearing(0.0)
                        .pitch(0.0)
                        .padding(viewportPadding)
                        .build()

                    previewCameraFitted = true

                    val animationOptions = MapAnimationOptions.Builder()
                        .duration(PREVIEW_CAMERA_ANIMATION_MS)
                        .build()

                    mapView.mapboxMap.easeTo(flatCamera, animationOptions)
                }
            } catch (_: Exception) {
                previewCameraFitted = false
            }
        }
    }

    /* ------------------------------------------------------------------ */
    /* CLEAR RENDERED ROUTE                                               */
    /* ------------------------------------------------------------------ */

    private fun clearRenderedRoute() {
        if (disposed) return

        routeLineApi.clearRouteLine { clearData ->
            mapView.post {
                if (disposed) return@post
                mapView.mapboxMap.style?.let { style ->
                    routeLineView.renderClearRouteLineValue(style, clearData)
                }
            }
        }
    }

    /* ------------------------------------------------------------------ */
    /* ROUTE REQUEST                                                      */
    /* ------------------------------------------------------------------ */

    private fun requestRouteWhenReady() {
        if (disposed) return
        if (destination == null) return
        if (routeActive) return
        if (pendingRouteRequestId != null) return

        val currentNavigation = navigation ?: return
        val origin = latestOrigin ?: return
        val target = destination ?: return
        val now = System.currentTimeMillis()

        if (
            lastRequestAttemptAt > 0L &&
            now - lastRequestAttemptAt < ROUTE_RETRY_INTERVAL_MS
        ) {
            return
        }

        lastRequestAttemptAt = now
        val generation = requestGeneration
        emitRouteEvent("requesting")

        /*
         * Coordinate chain:
         *   • Without waypoint: [origin, destination]
         *   • With waypoint:    [origin, waypoint, destination]
         *
         * Mapbox returns one route with N legs. For the two-waypoint case,
         * leg 0 is origin → waypoint and leg 1 is waypoint → destination,
         * which is exactly the shape we need for the per-leg summaries.
         */
        val coordinateChain = if (hasActiveWaypoint) {
            listOf(origin, waypoint!!, target)
        } else {
            listOf(origin, target)
        }

        val routeOptions = RouteOptions.builder()
            .applyDefaultNavigationOptions()
            .profile(routingProfile)
            .coordinatesList(coordinateChain)
            .steps(true)
            .bannerInstructions(true)
            .voiceInstructions(true)
            .voiceUnits(DirectionsCriteria.METRIC)
            .language("en")
            .alternatives(true)
            .build()

        val requestId = currentNavigation.requestRoutes(
            routeOptions,
            object : NavigationRouterCallback {
                override fun onRoutesReady(
                    routes: List<NavigationRoute>,
                    @RouterOrigin routerOrigin: String,
                ) {
                    if (
                        disposed ||
                        generation != requestGeneration ||
                        navigation !== currentNavigation
                    ) {
                        return
                    }

                    pendingRouteRequestId = null

                    if (routes.isEmpty()) {
                        routeActive = false
                        latestRoutes = emptyList()
                        clearLegCaches()
                        emitRouteEvent(
                            status = "error",
                            message = "Mapbox returned no usable route.",
                        )
                        return
                    }

                    // With a stopped trip session this remains a route preview.
                    // routesObserver.onRoutesChanged will populate the leg
                    // caches and emit the "active" event.
                    currentNavigation.setNavigationRoutes(routes)
                }

                override fun onFailure(
                    reasons: List<RouterFailure>,
                    routeOptions: RouteOptions,
                ) {
                    if (disposed || generation != requestGeneration) return

                    pendingRouteRequestId = null
                    routeActive = false
                    latestRoutes = emptyList()
                    clearLegCaches()

                    emitRouteEvent(
                        status = "error",
                        message = "Mapbox could not calculate a route. Check your connection and destination.",
                    )
                }

                override fun onCanceled(
                    routeOptions: RouteOptions,
                    @RouterOrigin routerOrigin: String,
                ) {
                    if (disposed || generation != requestGeneration) return

                    pendingRouteRequestId = null
                    emitRouteEvent(
                        status = if (destination == null) "idle" else "waiting_for_location"
                    )
                }
            }
        )

        pendingRouteRequestId = requestId
    }

    /* ------------------------------------------------------------------ */
    /* CANCEL REQUEST                                                     */
    /* ------------------------------------------------------------------ */

    private fun cancelPendingRequest() {
        val requestId = pendingRouteRequestId ?: return
        pendingRouteRequestId = null
        runCatching { navigation?.cancelRouteRequest(requestId) }
    }

    /* ------------------------------------------------------------------ */
    /* LIFECYCLE                                                          */
    /* ------------------------------------------------------------------ */

    fun detach() {
        cancelPendingRequest()
        val currentNavigation = navigation

        if (currentNavigation != null && observersRegistered) {
            runCatching {
                currentNavigation.unregisterRoutesObserver(routesObserver)
                currentNavigation.unregisterRouteProgressObserver(routeProgressObserver)
            }
        }

        observersRegistered = false
        navigation = null
    }

    fun dispose() {
        if (disposed) return

        disposed = true
        requestGeneration += 1
        detach()

        runCatching {
            routeLineApi.cancel()
            routeLineView.cancel()
        }

        destination = null
        latestOrigin = null
        latestRoutes = emptyList()
        routeActive = false
        previewCameraFitted = false
        clearLegCaches()
    }

    /* ------------------------------------------------------------------ */
    /* EVENTS                                                             */
    /* ------------------------------------------------------------------ */

    private fun emitRouteEvent(status: String, message: String? = null) {
        val routeSummary = latestRoutes.firstOrNull()?.directionsRoute

        onRouteEvent(
            mapOf(
                "status" to status,
                "destinationLabel" to destinationLabel,
                "message" to message,
                "routeDistanceMeters" to routeSummary?.distance(),
                "routeDurationSeconds" to routeSummary?.duration(),
                "waypointLeg" to activeWaypointLeg,
                "destinationLeg" to activeDestinationLeg,
            )
        )
    }

    private companion object {
        const val ROUTE_RETRY_INTERVAL_MS = 30_000L
        const val POLYLINE_PRECISION = 6

        const val PREVIEW_PANEL_RATIO = 0.52
        const val PREVIEW_PANEL_MIN_HEIGHT_DP = 340.0
        const val PREVIEW_PANEL_MAX_HEIGHT_DP = 470.0
        const val PREVIEW_PANEL_EXTRA_PADDING_DP = 24.0

        const val PREVIEW_TOP_PADDING_DP = 72.0
        const val PREVIEW_HORIZONTAL_PADDING_DP = 34.0

        const val MAX_BOTTOM_PADDING_RATIO = 0.72
        const val MIN_VISIBLE_MAP_RATIO = 0.12

        const val PREVIEW_MAX_ZOOM = 16.5
        const val PREVIEW_CAMERA_ANIMATION_MS = 650L
    }
}