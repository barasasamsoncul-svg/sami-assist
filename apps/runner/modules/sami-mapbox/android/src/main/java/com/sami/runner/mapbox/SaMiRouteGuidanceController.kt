package com.sami.runner.mapbox

import android.util.Log
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.content.Context
import android.graphics.Color

import com.mapbox.maps.extension.style.expressions.dsl.generated.literal
import com.mapbox.maps.extension.style.expressions.dsl.generated.interpolate
import com.mapbox.maps.extension.style.layers.properties.generated.IconAnchor
import com.mapbox.maps.plugin.annotation.annotations
import com.mapbox.maps.plugin.annotation.generated.PointAnnotation
import com.mapbox.maps.plugin.annotation.generated.PointAnnotationManager
import com.mapbox.maps.plugin.annotation.generated.PointAnnotationOptions
import com.mapbox.maps.plugin.annotation.generated.createPointAnnotationManager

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
import com.mapbox.navigation.ui.maps.route.line.model.RouteLineScaleExpressions
import com.mapbox.navigation.base.trip.model.RouteProgressState
import com.mapbox.navigation.ui.maps.route.arrow.api.MapboxRouteArrowApi
import com.mapbox.navigation.ui.maps.route.arrow.api.MapboxRouteArrowView
import com.mapbox.navigation.ui.maps.route.arrow.model.RouteArrowOptions

import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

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
 * - Detect arrival at the destination and emit a one-shot event.
 *
 * Route modes:
 *   • Single-leg (default): destination only. Route = origin → destination.
 *   • Two-leg with waypoint: destination + waypoint. Route =
 *     origin → waypoint → destination. Per-leg summaries are emitted
 *     via `waypointLeg` / `destinationLeg` in every route event.
 *
 * Camera ownership:
 *   • cameraMode == "free"       — this controller owns the camera and
 *                                  fits the route preview.
 *   • cameraMode == "follow"     — location controller owns the camera
 *                                  (north-up follow). Preview fit is skipped.
 *   • cameraMode == "navigation" — location controller owns the camera
 *                                  (bearing = course, Google-Maps style).
 *                                  Preview fit is skipped.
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

    /**
     * Route palette:
     *
     * Primary:
     * - Google Maps-style blue for normal roads.
     * - Amber for moderate congestion.
     * - Red for heavy congestion.
     * - Dark red for severe congestion.
     *
     * Alternatives:
     * - Translucent charcoal for normal roads.
     * - Translucent red shades for congested sections.
     *
     * The traffic layer is rendered above the primary route layer.
     * A narrower traffic layer preserves a visible blue edge around
     * traffic segments.
     */
    private val routeLineColorResources =
        RouteLineColorResources.Builder()

            // ---------------------------------------------------------
            // PRIMARY ROUTE — Google Maps-style blue
            // ---------------------------------------------------------

            .routeDefaultColor(
                Color.parseColor("#1A73E8")
            )
            .routeCasingColor(
                Color.parseColor("#F8FFFFFF")
            )

            // Keep the already-travelled section transparent.
            // This prevents a stale route trace behind the runner.
            .routeLineTraveledColor(Color.TRANSPARENT)

            // Normal traffic remains blue.
            .routeLowCongestionColor(
                Color.parseColor("#1A73E8")
            )

            // Moderate traffic: amber/orange.
            .routeModerateCongestionColor(
                Color.parseColor("#F9AB00")
            )

            // Heavy traffic: clear red.
            .routeHeavyCongestionColor(
                Color.parseColor("#EA4335")
            )

            // Severe traffic: deeper red.
            .routeSevereCongestionColor(
                Color.parseColor("#B3261E")
            )

            // Unknown traffic: retain primary blue.
            .routeUnknownCongestionColor(
                Color.parseColor("#1A73E8")
            )

            // ---------------------------------------------------------
            // ALTERNATIVE ROUTES — translucent charcoal
            // ---------------------------------------------------------
.alternativeRouteDefaultColor(
    Color.parseColor("#99404B5F")
)
.alternativeRouteCasingColor(
    Color.parseColor("#CFFFFFFF")
)

.alternativeRouteLowCongestionColor(
    Color.parseColor("#99404B5F")
)

.alternativeRouteModerateCongestionColor(
    Color.parseColor("#99B3261E")
)
.alternativeRouteHeavyCongestionColor(
    Color.parseColor("#B3EA4335")
)
.alternativeRouteSevereCongestionColor(
    Color.parseColor("#D9B3261E")
)
.alternativeRouteUnknownCongestionColor(
    Color.parseColor("#99404B5F")
)

            .build()

    /**
     * Scale expressions are multipliers applied to the SDK's route
     * layer scaling behaviour. This keeps route thickness responsive
     * to zoom while making the primary path much more prominent.
     *
     * Primary route:
     * - Casing: 2.00x
     * - Blue route: 1.70x
     * - Traffic overlay: 1.45x
     *
     * Alternative routes:
     * - Casing: 1.20x
     * - Route: 0.95x
     * - Traffic: 0.90x
     */
    /**
     * Zoom-responsive route widths, expressed in Mapbox style pixels.
     *
     * The primary route is deliberately prominent at navigation zoom:
     * - White casing provides separation from the basemap.
     * - Blue route is thick enough to remain visible while moving.
     * - Traffic overlay is narrower so the main route colour remains
     *   visible around its edges.
     *
     * Alternative routes remain substantially thinner and muted.
     */
    private val routeLineScaleExpressions =
        RouteLineScaleExpressions.Builder()

            // ---------------------------------------------------------
            // PRIMARY ROUTE CASING — white outer edge
            // ---------------------------------------------------------
            .routeCasingLineScaleExpression(
                interpolate {
                    linear()
                    zoom()

                    stop {
                        literal(4.0)
                        literal(5.0)
                    }
                    stop {
                        literal(10.0)
                        literal(7.0)
                    }
                    stop {
                        literal(13.0)
                        literal(10.5)
                    }
                    stop {
                        literal(16.0)
                        literal(15.5)
                    }
                    stop {
                        literal(19.0)
                        literal(20.0)
                    }
                    stop {
                        literal(22.0)
                        literal(24.0)
                    }
                }
            )

            // ---------------------------------------------------------
            // PRIMARY ROUTE — thick Google Maps-style blue
            // ---------------------------------------------------------
            .routeLineScaleExpression(
                interpolate {
                    linear()
                    zoom()

                    stop {
                        literal(4.0)
                        literal(3.4)
                    }
                    stop {
                        literal(10.0)
                        literal(5.0)
                    }
                    stop {
                        literal(13.0)
                        literal(8.0)
                    }
                    stop {
                        literal(16.0)
                        literal(12.6)
                    }
                    stop {
                        literal(19.0)
                        literal(16.5)
                    }
                    stop {
                        literal(22.0)
                        literal(20.0)
                    }
                }
            )

            // ---------------------------------------------------------
            // PRIMARY TRAFFIC — narrower than the blue route
            // ---------------------------------------------------------
            .routeTrafficLineScaleExpression(
                interpolate {
                    linear()
                    zoom()

                    stop {
                        literal(4.0)
                        literal(2.4)
                    }
                    stop {
                        literal(10.0)
                        literal(3.8)
                    }
                    stop {
                        literal(13.0)
                        literal(6.0)
                    }
                    stop {
                        literal(16.0)
                        literal(10.0)
                    }
                    stop {
                        literal(19.0)
                        literal(13.3)
                    }
                    stop {
                        literal(22.0)
                        literal(16.5)
                    }
                }
            )

            // ---------------------------------------------------------
            // ALTERNATIVE ROUTE CASING
            // ---------------------------------------------------------
.alternativeRouteCasingLineScaleExpression(
    interpolate {
        linear()
        zoom()

        stop {
            literal(4.0)
            literal(5.0)
        }
        stop {
            literal(10.0)
            literal(7.0)
        }
        stop {
            literal(13.0)
            literal(10.5)
        }
        stop {
            literal(16.0)
            literal(15.5)
        }
        stop {
            literal(19.0)
            literal(20.0)
        }
        stop {
            literal(22.0)
            literal(24.0)
        }
    }
)

            // ---------------------------------------------------------
            // ALTERNATIVE ROUTE — muted charcoal
            // ---------------------------------------------------------
.alternativeRouteLineScaleExpression(
    interpolate {
        linear()
        zoom()

        stop {
            literal(4.0)
            literal(3.4)
        }
        stop {
            literal(10.0)
            literal(5.0)
        }
        stop {
            literal(13.0)
            literal(8.0)
        }
        stop {
            literal(16.0)
            literal(12.6)
        }
        stop {
            literal(19.0)
            literal(16.5)
        }
        stop {
            literal(22.0)
            literal(20.0)
        }
    }
)

            // ---------------------------------------------------------
            // ALTERNATIVE TRAFFIC — narrower translucent overlay
            // ---------------------------------------------------------
            .alternativeRouteTrafficLineScaleExpression(
                interpolate {
                    linear()
                    zoom()

                    stop {
                        literal(4.0)
                        literal(1.4)
                    }
                    stop {
                        literal(10.0)
                        literal(2.1)
                    }
                    stop {
                        literal(13.0)
                        literal(3.2)
                    }
                    stop {
                        literal(16.0)
                        literal(4.8)
                    }
                    stop {
                        literal(19.0)
                        literal(6.5)
                    }
                    stop {
                        literal(22.0)
                        literal(8.2)
                    }
                }
            )

            .build()

    private val routeLineView = MapboxRouteLineView(
        MapboxRouteLineViewOptions.Builder(context)

            .routeLineColorResources(
                routeLineColorResources
            )

            .scaleExpressions(
                routeLineScaleExpressions
            )

            // Keep traffic transitions visible but not abrupt.
            .displaySoftGradientForTraffic(true)
            .softGradientTransition(12.0)

            .build()
    )

    // Calculates the arrow for the upcoming navigation maneuver.
    private val routeArrowApi = MapboxRouteArrowApi()

    // Renders the calculated arrow on the active route.
    private val routeArrowView = MapboxRouteArrowView(
        RouteArrowOptions.Builder(context).build()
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

    // Tracks the primary SDK route independently of traffic refreshes.
    private var activeNavigationRouteId: String? = null

    // Rejects progress-render callbacks that belong to older updates.
    private var routeProgressRenderGeneration = 0L

    // Rejects route-draw callbacks that belong to older route requests.
    private var routeDrawGeneration = 0L

    private data class RouteGeometryCache(
        val encodedGeometry: String,
        val coordinates: List<Point>,
        val cumulativeDistancesMeters: DoubleArray,
        val totalDistanceMeters: Double,
    )

    private data class RouteProjection(
        val alongRouteMeters: Double,
        val remainingRouteMeters: Double,
        val deviationMeters: Double,
        val segmentBearingDegrees: Double,
    )

    private var activeRouteGeometry: RouteGeometryCache? = null
    private var latestMatchedPoint: Point? = null

    private enum class OffRouteStatus(val eventValue: String) {
        ON_ROUTE("on_route"),
        SUSPECTED_OFF_ROUTE("suspected_off_route"),
        OFF_ROUTE("off_route"),
        RECOVERING("recovering"),
    }

    private var offRouteStatus = OffRouteStatus.ON_ROUTE

    private var latestMatchedBearingDegrees: Double? = null
    private var latestMatchedSpeedMetersPerSecond: Double? = null

    private var latestMatchedLocationAtMillis = 0L
    private var latestMatchedLocationSequence = 0L
    private var lastEvaluatedLocationSequence = 0L
    private var lastOffRouteSampleAtMillis = 0L

    private var offRouteCandidateSamples = 0
    private var recoveryCandidateSamples = 0

    private var latestHeadingDifferenceDegrees: Double? = null

    private var pendingRouteRequestId: Long? = null
    private var requestGeneration = 0
    private var lastRequestAttemptAt = 0L
    private var observersRegistered = false
    private var disposed = false
    private var routeActive = false

    // ── Camera ownership ─────────────────────────────────────────────
    //
    // Mirrors SaMiMapboxConfig.cameraMode. Set by the renderer on
    // every sync so the controller knows whether it owns the frame.

    private var cameraMode = "free"

    // Explicit preview intent. "free" camera mode is also used by
    // non-incoming screens, so it must not be used to infer offer preview.
    private var routePreviewMode = "default"
    private var routePreference = "shortest"
    private var manualRouteSelection = false

    // ── Incoming pickup marker ────────────────────────────────────────

    private var pickupAnnotationManager: PointAnnotationManager? = null
    private var pickupAnnotation: PointAnnotation? = null

    private var pickupMarkerLatitude: Double? = null
    private var pickupMarkerLongitude: Double? = null

    private val pickupMarkerBitmap: Bitmap by lazy {
        createPickupMarkerBitmap()
    }

     // ── Arrival detection ────────────────────────────────────────────

    private var arrivalEmitted = false
    private var waypointArrivalEmitted = false

    // Tracks the last SDK leg index observed. When the SDK advances
    // this from N to N+1, the Runner has reached the current leg's
    // endpoint (the waypoint on a two-leg route).
    private var lastObservedLegIndex = 0

    // ── Per-leg summaries ────────────────────────────────────────────

    private var activeWaypointLeg: Map<String, Double>? = null
    private var activeDestinationLeg: Map<String, Double>? = null

    /** False for incoming preview; true after accepted navigation starts. */
    private var navigationActive = false

    /** Prevents preview fitting from repeatedly taking camera control. */
    private var previewCameraFitted = false

    val isGuidanceActive: Boolean
        get() = routeActive

    private val hasActiveWaypoint: Boolean
        get() = waypoint != null && destination != null

    /* ------------------------------------------------------------------ */
    /* CAMERA OWNERSHIP                                                   */
    /* ------------------------------------------------------------------ */

    fun setCameraMode(mode: String) {
        if (disposed) return

        val normalized = when (mode) {
            "follow", "navigation" -> mode
            else -> "free"
        }

        if (cameraMode == normalized) return

        val previous = cameraMode
        cameraMode = normalized

        if (normalized == "free" && previous != "free") {
            previewCameraFitted = false

            if (!navigationActive) {
                latestRoutes.firstOrNull()?.let { route ->
                    fitPreviewCamera(route)
                }
            }
        } else if (normalized != "free") {
            previewCameraFitted = true
        }
    }

    /**
     * Selects route presentation without changing camera ownership.
     */
    fun setRoutePreviewMode(mode: String) {
        if (disposed) return

        val normalized = when (mode) {
            "incoming" -> "incoming"
            "pickup" -> "pickup"
            else -> "default"
        }

        if (routePreviewMode == normalized) return

        routePreviewMode = normalized

        if (normalized == "incoming") {
            syncPickupMarker()
        } else {
            removePickupMarker()
        }

        if (
            normalized != "default" &&
            !manualRouteSelection &&
            latestRoutes.size > 1
        ) {
            navigation?.setNavigationRoutes(
                prioritizeRoutes(latestRoutes)
            )
        }
    }

    /**
     * Orders route candidates by the selected preference while preserving
     * alternatives for route-line display and direct map-tap selection.
     */
    fun setRoutePreference(preference: String) {
        if (disposed) return

        val normalized = if (preference == "fastest") "fastest" else "shortest"
        if (routePreference == normalized) return

        routePreference = normalized
        manualRouteSelection = false

        if (latestRoutes.size > 1) {
            navigation?.setNavigationRoutes(prioritizeRoutes(latestRoutes))
        }
    }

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

        previewCameraFitted = cameraMode != "free"

        if (cameraMode == "free") {
            latestRoutes.firstOrNull()?.let { route ->
                fitPreviewCamera(route)
            }
        }
    }

    private fun usesEnhancedLocation(): Boolean {
        return navigationActive ||
            cameraMode == "follow" ||
            cameraMode == "navigation"
    }

    /* ------------------------------------------------------------------ */
    /* ROUTE OBSERVER                                                     */
    /* ------------------------------------------------------------------ */
    private val routesObserver = object : RoutesObserver {
        override fun onRoutesChanged(result: RoutesUpdatedResult) {
            if (disposed) return

            val incomingRoutes = result.navigationRoutes
            val routes = prioritizeRoutes(incomingRoutes)

            // Keep Mapbox's alternative candidates. Reorder only when the
            // selected preference changes which candidate should be primary.
            if (
                routes.size > 1 &&
                routes.firstOrNull()?.id != incomingRoutes.firstOrNull()?.id
            ) {
                navigation?.setNavigationRoutes(routes)
                return
            }

            val nextPrimaryRouteId = routes.firstOrNull()?.id

            if (nextPrimaryRouteId != activeNavigationRouteId) {
                activeNavigationRouteId = nextPrimaryRouteId
                routeProgressRenderGeneration += 1L

                // Do not reset arrival tracking here.
                // A route ID change can represent a reroute or refresh
                // within the same errand, not a new journey.

                if (nextPrimaryRouteId != null) {
                    val clearGeneration = routeProgressRenderGeneration
                    val clearArrows = routeArrowApi.clearArrows()

                    mapView.post {
                        if (
                            disposed ||
                            clearGeneration != routeProgressRenderGeneration
                        ) {
                            return@post
                        }

                        mapView.mapboxMap.style?.let { style ->
                            routeArrowView.render(style, clearArrows)
                        }
                    }
                }
            }

            if (routes.isEmpty()) {
                latestRoutes = emptyList()
                resetOffRouteState()
                activeRouteGeometry = null
                clearLegCaches()
                routeActive = false

                // Arrival flags deliberately survive temporary route clears.
                // A genuinely new errand resets them in setDestination/setWaypoint.

                clearRenderedRoute()

                emitRouteEvent(
                    status = if (destination == null) {
                        "idle"
                    } else {
                        "waiting_for_location"
                    }
                )
                return
            }

            val previousGeometry = activeRouteGeometry?.encodedGeometry

            latestRoutes = routes
            activeRouteGeometry = routeGeometryFor(routes.firstOrNull())

            if (previousGeometry != activeRouteGeometry?.encodedGeometry) {
                resetOffRouteState()
            }

            routeActive = true

            // Do not reset arrival flags on route refresh, rerouting,
            // or alternative-route updates.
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

        if (progress.navigationRoute.id != activeNavigationRouteId) {
            return@RouteProgressObserver
        }

        routeProgressRenderGeneration += 1L
        val progressGeneration = routeProgressRenderGeneration
        val routeDrawGenerationAtProgress = routeDrawGeneration

        val maneuverArrowUpdate =
            routeArrowApi.addUpcomingManeuverArrow(progress)

        mapView.post {
            if (
                disposed ||
                progressGeneration != routeProgressRenderGeneration ||
                routeDrawGenerationAtProgress != routeDrawGeneration
            ) {
                return@post
            }

            mapView.mapboxMap.style?.let { style ->
                routeArrowView.renderManeuverUpdate(
                    style,
                    maneuverArrowUpdate,
                )
            }
        }

        routeLineApi.updateWithRouteProgress(progress) { update ->
            mapView.post {
                if (
                    disposed ||
                    progressGeneration != routeProgressRenderGeneration ||
                    routeDrawGenerationAtProgress != routeDrawGeneration
                ) {
                    return@post
                }

                mapView.mapboxMap.style?.let { style ->
                    routeLineView.renderRouteLineUpdate(style, update)
                    routeLineView.showTraffic(style)
                }
            }
        }

        val currentStepProgress =
            progress.currentLegProgress?.currentStepProgress

        val bannerInstructions = progress.bannerInstructions
        val currentStepManeuver = currentStepProgress?.step?.maneuver()

        val routeSummary = latestRoutes.firstOrNull()?.directionsRoute

        // Compare the live remaining ETA with the remaining typical ETA.
        // durationTypical is supplied by Mapbox for driving-traffic routes
        // in supported traffic-coverage regions; do not infer congestion
        // when that baseline is unavailable.
        val typicalRemainingSeconds = routeSummary
            ?.durationTypical()
            ?.let { typicalDuration ->
                typicalDuration *
                    (1.0 - progress.fractionTraveled.toDouble())
                        .coerceIn(0.0, 1.0)
            }

        val trafficDelaySeconds = typicalRemainingSeconds
            ?.takeIf { it > 0.0 }
            ?.let {
                (progress.durationRemaining - it).coerceAtLeast(0.0)
            }

        val trafficLevel = if (
            routingProfile != DirectionsCriteria.PROFILE_DRIVING_TRAFFIC ||
            typicalRemainingSeconds == null ||
            typicalRemainingSeconds <= 0.0
        ) {
            "unknown"
        } else {
            val etaRatio =
                progress.durationRemaining / typicalRemainingSeconds

            when {
                etaRatio >= 1.45 -> "severe"
                etaRatio >= 1.25 -> "heavy"
                etaRatio >= 1.10 -> "moderate"
                else -> "normal"
            }
        }

        val routeGeometry = routeGeometryFor(progress.navigationRoute)
        val freshMatchedPoint = latestMatchedPointIfFresh()

        val projectedPosition = freshMatchedPoint?.let { matchedPoint ->
            routeGeometry?.let { geometry ->
                projectPointOntoRoute(
                    point = matchedPoint,
                    geometry = geometry,
                    expectedAlongRouteMeters =
                        progress.distanceTraveled.toDouble(),
                )
            }
        }

        evaluateOffRouteState(
            progressState = progress.currentState,
            projection = projectedPosition,
        )

        val currentLegIndex = progress.currentLegProgress?.legIndex
        val finalLegIndex =
            progress.navigationRoute.directionsRoute.legs()?.lastIndex

        val routeProgressComplete =
            progress.currentState == RouteProgressState.COMPLETE

        // Intermediate waypoint arrival.
        //
        // A two-leg route is:
        //   leg 0: runner → pickup
        //   leg 1: pickup → drop-off
        //
        // The tracker starts at 0 and follows progress across route ID
        // changes. This detects the transition into leg 1 once, without
        // relying on a nullable previous index.
        val previousLegIndex = lastObservedLegIndex

        val waypointLegReached =
            hasActiveWaypoint &&
                currentLegIndex != null &&
                previousLegIndex < 1 &&
                currentLegIndex >= 1

        val waypointArrivalNotice =
            waypointLegReached && !waypointArrivalEmitted

        if (currentLegIndex != null) {
            lastObservedLegIndex = currentLegIndex
        }

        if (waypointArrivalNotice) {
            waypointArrivalEmitted = true
        }

        // Final destination arrival — fires once when the last leg completes.
        val routeIsComplete =
            routeProgressComplete &&
                currentLegIndex != null &&
                finalLegIndex != null &&
                currentLegIndex == finalLegIndex

        val arrivalNotice = routeIsComplete && !arrivalEmitted

        if (arrivalNotice) {
            arrivalEmitted = true
        }

        onRouteEvent(
            mapOf(
                "status" to "active",
                "destinationLabel" to destinationLabel,
                "routeDistanceMeters" to routeSummary?.distance(),
                "routeDurationSeconds" to routeSummary?.duration(),
                "waypointLeg" to activeWaypointLeg,
                "destinationLeg" to activeDestinationLeg,
                "arrivalNotice" to arrivalNotice,
                "waypointArrivalNotice" to waypointArrivalNotice,

                "routeProjectionAlongMeters" to projectedPosition?.alongRouteMeters,
                "routeProjectionRemainingMeters" to projectedPosition?.remainingRouteMeters,
                "routeProjectionDeviationMeters" to projectedPosition?.deviationMeters,
                "routeProjectionBearingDegrees" to projectedPosition?.segmentBearingDegrees,

                "offRouteStatus" to offRouteStatus.eventValue,
                "offRouteConfirmed" to (
                    offRouteStatus == OffRouteStatus.OFF_ROUTE ||
                        offRouteStatus == OffRouteStatus.RECOVERING
                    ),
                "mapboxOffRoute" to (
                    progress.currentState == RouteProgressState.OFF_ROUTE
                    ),
                "offRouteDeviationMeters" to projectedPosition?.deviationMeters,
                "offRouteHeadingDifferenceDegrees" to latestHeadingDifferenceDegrees,
                "offRouteCandidateSamples" to offRouteCandidateSamples,
                "offRouteRecoverySamples" to recoveryCandidateSamples,

                "distanceRemainingMeters" to progress.distanceRemaining,
                "durationRemainingSeconds" to progress.durationRemaining,
                "trafficDelaySeconds" to trafficDelaySeconds,
                "trafficLevel" to trafficLevel,
                "fractionTraveled" to progress.fractionTraveled,
                "nextInstruction" to bannerInstructions?.primary()?.text(),
                "secondaryInstruction" to bannerInstructions?.secondary()?.text(),
                "maneuverType" to currentStepManeuver?.type(),
                "maneuverModifier" to currentStepManeuver?.modifier(),
                "maneuverExit" to currentStepManeuver?.exit(),
                "stepDistanceRemainingMeters" to currentStepProgress?.distanceRemaining,
                "stepDurationRemainingSeconds" to currentStepProgress?.durationRemaining,
                "stepFractionTraveled" to currentStepProgress?.fractionTraveled,
                "routeProgressState" to if (routeIsComplete) {
                    "complete"
                } else {
                    progress.currentState.name
                },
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
        activeNavigationRouteId = existingRoutes.firstOrNull()?.id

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

       val enhancedLocationExpected = usesEnhancedLocation()

       if (routeActive && !enhancedLocationExpected) {
         updateTravelledRouteLine(point)
         }

        requestRouteWhenReady()
    }

    private fun updateTravelledRouteLine(point: Point) {
        if (disposed || !routeActive) return

        val update = routeLineApi.updateTraveledRouteLine(point)

        mapView.post {
            if (disposed) return@post

            mapView.mapboxMap.style?.let { style ->
                routeLineView.renderRouteLineUpdate(style, update)
            }
        }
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
            DirectionsCriteria.PROFILE_CYCLING ->
                DirectionsCriteria.PROFILE_CYCLING
            else ->
                DirectionsCriteria.PROFILE_DRIVING_TRAFFIC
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
        manualRouteSelection = false

        syncPickupMarker()
        routeActive = false
        latestRoutes = emptyList()
        activeRouteGeometry = null
        resetOffRouteState()
        lastRequestAttemptAt = 0L
        previewCameraFitted = cameraMode != "free"
        arrivalEmitted = false
        waypointArrivalEmitted = false
        lastObservedLegIndex = 0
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
        resetOffRouteState()
        activeRouteGeometry = null
        lastRequestAttemptAt = 0L
         previewCameraFitted = cameraMode != "free"
        arrivalEmitted = false
        waypointArrivalEmitted = false
        lastObservedLegIndex = 0
        clearLegCaches()

        navigation?.setNavigationRoutes(emptyList())
        clearRenderedRoute()

        if (destination == null) {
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

        routeArrowView.render(
            style,
            routeArrowApi.redraw(),
        )

        refreshPickupMarkerForStyle()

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

        val orderedRoutes = prioritizeRoutes(routes)
        val primaryRoute = orderedRoutes.firstOrNull() ?: return
        val renderGeneration = ++routeDrawGeneration

        // The selected route is primary; Mapbox's available alternatives remain
        // as muted lines and can be selected directly by tapping the map.
        val alternativesMetadata =
            currentNavigation.getAlternativeMetadataFor(orderedRoutes)

        routeLineApi.setNavigationRoutes(
            orderedRoutes,
            alternativesMetadata,
        ) { drawData ->
            mapView.post {
                if (
                    disposed ||
                    renderGeneration != routeDrawGeneration
                ) {
                    return@post
                }

                mapView.mapboxMap.style?.let { style ->
                    routeLineView.renderRouteDrawData(style, drawData)
                    routeLineView.showTraffic(style)
                }

                if (
                    cameraMode == "free" &&
                    !navigationActive &&
                    !previewCameraFitted
                ) {
                    fitPreviewCamera(primaryRoute)
                }
            }
        }
    }

    /* ------------------------------------------------------------------ */
    /* LEG CACHE HELPERS                                                  */
    /* ------------------------------------------------------------------ */

    private fun populateLegCaches(route: DirectionsRoute?) {
        if (!hasActiveWaypoint || route == null) {
            clearLegCaches()
            return
        }

        val legs = route.legs()
        if (legs == null || legs.size < 2) {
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
    /* INCOMING PICKUP MARKER                                             */
    /* ------------------------------------------------------------------ */

    private fun syncPickupMarker() {
        if (disposed) return

        if (routePreviewMode != "incoming") {
            removePickupMarker()
            return
        }

        val target = destination

        if (target == null) {
            removePickupMarker()
            return
        }

        if (mapView.mapboxMap.style == null) return

        try {
            val manager = pickupAnnotationManager
                ?: mapView.annotations.createPointAnnotationManager().also {
                    pickupAnnotationManager = it
                }

            val latitude = target.latitude()
            val longitude = target.longitude()

            val markerAlreadyAtTarget =
                pickupAnnotation != null &&
                    pickupMarkerLatitude == latitude &&
                    pickupMarkerLongitude == longitude

            if (markerAlreadyAtTarget) return

            removePickupMarker()

            val options = PointAnnotationOptions()
                .withPoint(target)
                .withIconImage(pickupMarkerBitmap)
                .withIconAnchor(IconAnchor.BOTTOM)
                .withIconSize(PICKUP_MARKER_ICON_SIZE)

            pickupAnnotation = manager.create(options)

            pickupMarkerLatitude = latitude
            pickupMarkerLongitude = longitude
        } catch (error: Exception) {
            Log.w(
                "SaMiPickupMarker",
                "The incoming pickup marker could not be created.",
                error,
            )
        }
    }

    private fun removePickupMarker() {
        val annotation = pickupAnnotation
        val manager = pickupAnnotationManager

        if (annotation != null && manager != null) {
            runCatching {
                manager.delete(annotation)
            }
        }

        pickupAnnotation = null
        pickupMarkerLatitude = null
        pickupMarkerLongitude = null
    }

    private fun refreshPickupMarkerForStyle() {
        disposePickupMarkerManager()
        syncPickupMarker()
    }

    private fun disposePickupMarkerManager() {
        removePickupMarker()

        val manager = pickupAnnotationManager
        pickupAnnotationManager = null

        if (manager != null) {
            runCatching {
                mapView.annotations.removeAnnotationManager(manager)
            }
        }
    }

    /**
     * Creates a red destination pin with a white outline and centre.
     */
    private fun createPickupMarkerBitmap(): Bitmap {
        val bitmap = Bitmap.createBitmap(
            PICKUP_MARKER_BITMAP_WIDTH,
            PICKUP_MARKER_BITMAP_HEIGHT,
            Bitmap.Config.ARGB_8888,
        )

        bitmap.density = Bitmap.DENSITY_NONE

        val canvas = Canvas(bitmap)

        val outerPath = Path().apply {
            moveTo(48f, 116f)
            cubicTo(39f, 103f, 10f, 70f, 10f, 42f)
            cubicTo(10f, 20f, 27f, 4f, 48f, 4f)
            cubicTo(69f, 4f, 86f, 20f, 86f, 42f)
            cubicTo(86f, 70f, 57f, 103f, 48f, 116f)
            close()
        }

        val shadowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.BLACK
            setShadowLayer(
                6f,
                0f,
                3f,
                Color.argb(105, 0, 0, 0),
            )
        }

        val whitePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            style = Paint.Style.FILL
        }

        val redPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.rgb(218, 45, 45)
            style = Paint.Style.FILL
        }

        canvas.drawPath(outerPath, shadowPaint)
        canvas.drawPath(outerPath, whitePaint)

        val innerPath = Path().apply {
            moveTo(48f, 105f)
            cubicTo(40f, 93f, 17f, 67f, 17f, 42f)
            cubicTo(17f, 24f, 30f, 11f, 48f, 11f)
            cubicTo(66f, 11f, 79f, 24f, 79f, 42f)
            cubicTo(79f, 67f, 56f, 93f, 48f, 105f)
            close()
        }

        canvas.drawPath(innerPath, redPaint)
        canvas.drawCircle(48f, 42f, 14f, whitePaint)
        canvas.drawCircle(48f, 42f, 6f, redPaint)

        return bitmap
    }

    /* ------------------------------------------------------------------ */
    /* INCOMING ROUTE PREVIEW CAMERA                                      */
    /* ------------------------------------------------------------------ */

    private fun fitPreviewCamera(route: NavigationRoute) {
        if (disposed || navigationActive || previewCameraFitted) return
        if (cameraMode != "free") return

        val encodedGeometry = route.directionsRoute.geometry()?.trim().orEmpty()
        if (encodedGeometry.isBlank()) return

        val coordinates = try {
            LineString.fromPolyline(
                encodedGeometry,
                POLYLINE_PRECISION,
            ).coordinates()
        } catch (_: Exception) {
            emptyList()
        }

        if (coordinates.size < 2) return

        mapView.post {
            if (disposed || navigationActive || previewCameraFitted) {
                return@post
            }
            if (cameraMode != "free") return@post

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

            val topPadding = mapHeight * PREVIEW_TOP_PADDING_RATIO
            val horizontalPadding = PREVIEW_HORIZONTAL_PADDING_DP * density

            val desiredBottomPadding =
                (panelHeightDp + PREVIEW_PANEL_EXTRA_PADDING_DP) * density

            val maximumBottomPadding = mapHeight * MAX_BOTTOM_PADDING_RATIO
            val bottomPadding =
                desiredBottomPadding.coerceAtMost(maximumBottomPadding)

            val availableHeight = mapHeight - topPadding - bottomPadding
            if (availableHeight < mapHeight * MIN_VISIBLE_MAP_RATIO) {
                return@post
            }

            val viewportPadding = EdgeInsets(
                topPadding,
                horizontalPadding.toDouble(),
                bottomPadding,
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
                        cameraMode != "free" ||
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

                    mapView.mapboxMap.easeTo(
                        flatCamera,
                        animationOptions,
                    )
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

        routeDrawGeneration += 1L
        routeProgressRenderGeneration += 1L

        val clearGeneration = routeDrawGeneration
        val clearArrows = routeArrowApi.clearArrows()

        routeLineApi.clearRouteLine { clearData ->
            mapView.post {
                if (
                    disposed ||
                    clearGeneration != routeDrawGeneration
                ) {
                    return@post
                }

                mapView.mapboxMap.style?.let { style ->
                    routeLineView.renderClearRouteLineValue(style, clearData)
                    routeArrowView.render(style, clearArrows)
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
            .roundaboutExits(true)
            .voiceInstructions(true)
            .voiceUnits(DirectionsCriteria.METRIC)
            .language("en")
           .alternatives(true)
           .enableRefresh(
           routingProfile == DirectionsCriteria.PROFILE_DRIVING_TRAFFIC
           )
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

                    manualRouteSelection = false
                    val routesToActivate = prioritizeRoutes(routes)
                    currentNavigation.setNavigationRoutes(routesToActivate)
                }

                override fun onFailure(
                    reasons: List<RouterFailure>,
                    routeOptions: RouteOptions,
                ) {
                    if (disposed || generation != requestGeneration) return

                    pendingRouteRequestId = null
                    routeActive = false
                    latestRoutes = emptyList()
                    activeRouteGeometry = null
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
                        status = if (destination == null) {
                            "idle"
                        } else {
                            "waiting_for_location"
                        }
                    )
                }
            }
        )

        pendingRouteRequestId = requestId
    }

    /**
     * Sort route candidates so the requested preference becomes primary.
     * driving-traffic durations are traffic-adjusted when coverage exists.
     */
    private fun prioritizeRoutes(
        routes: List<NavigationRoute>,
    ): List<NavigationRoute> {
        if (routes.size < 2 || manualRouteSelection) return routes

        return if (routePreference == "fastest") {
            routes.sortedWith(
                compareBy<NavigationRoute> {
                    it.directionsRoute.duration()
                        ?.takeIf { duration -> duration.isFinite() && duration >= 0.0 }
                        ?: Double.POSITIVE_INFINITY
                }.thenBy {
                    it.directionsRoute.distance()
                        ?.takeIf { distance -> distance.isFinite() && distance > 0.0 }
                        ?: Double.POSITIVE_INFINITY
                }
            )
        } else {
            routes.sortedWith(
                compareBy<NavigationRoute> {
                    it.directionsRoute.distance()
                        ?.takeIf { distance -> distance.isFinite() && distance > 0.0 }
                        ?: Double.POSITIVE_INFINITY
                }.thenBy {
                    it.directionsRoute.duration()
                        ?.takeIf { duration -> duration.isFinite() && duration >= 0.0 }
                        ?: Double.POSITIVE_INFINITY
                }
            )
        }
    }

    /**
     * Select an alternative when the map is tapped close to its geometry.
     */
    fun selectAlternativeRouteAt(tapPoint: Point): Boolean {
        if (disposed || latestRoutes.size < 2) return false

        val camera = runCatching {
            mapView.mapboxMap.cameraState
        }.getOrNull() ?: return false

        val density = mapView.resources.displayMetrics.density
            .takeIf { it.isFinite() && it > 0f }
            ?.toDouble() ?: 1.0

        val latitudeScale =
            cos(Math.toRadians(tapPoint.latitude())).coerceAtLeast(0.1)

        val metersPerPixel =
            156543.03392 * latitudeScale / Math.pow(2.0, camera.zoom)

        val hitRadiusMeters =
            (20.0 * density * metersPerPixel).coerceIn(12.0, 60.0)

        val ranked = latestRoutes.mapIndexedNotNull { index, route ->
            val distance = distanceFromPointToRouteMeters(tapPoint, route)
            if (distance.isFinite()) index to distance else null
        }.sortedBy { it.second }

        val nearest = ranked.firstOrNull() ?: return false
        if (nearest.second > hitRadiusMeters) return false

        val secondNearest = ranked.getOrNull(1)
        if (secondNearest != null && secondNearest.second - nearest.second < 5.0) {
            return false
        }

        if (nearest.first == 0) return true

        val selected = latestRoutes[nearest.first]

        val reorderedRoutes =
            listOf(selected) + latestRoutes.filterIndexed { index, _ ->
                index != nearest.first
            }

        val currentNavigation = navigation ?: return false

        manualRouteSelection = true
        currentNavigation.setNavigationRoutes(reorderedRoutes)

        return true
    }

    private fun latestMatchedPointIfFresh(
        nowMillis: Long = System.currentTimeMillis(),
    ): Point? {
        val matchedAt = latestMatchedLocationAtMillis

        if (matchedAt <= 0L) return null

        val age = nowMillis - matchedAt

        if (
            age < 0L ||
            age > MAX_MATCHED_LOCATION_AGE_MS
        ) {
            return null
        }

        return latestMatchedPoint
    }

    private fun routeGeometryFor(
        route: NavigationRoute?,
    ): RouteGeometryCache? {
        val encodedGeometry =
            route?.directionsRoute?.geometry()?.trim().orEmpty()

        if (encodedGeometry.isBlank()) return null

        activeRouteGeometry
            ?.takeIf { it.encodedGeometry == encodedGeometry }
            ?.let { return it }

        val coordinates = try {
            LineString.fromPolyline(
                encodedGeometry,
                POLYLINE_PRECISION,
            ).coordinates()
        } catch (_: Exception) {
            return null
        }

        if (coordinates.size < 2) return null

        val cumulativeDistances = DoubleArray(coordinates.size)

        for (index in 1..coordinates.lastIndex) {
            cumulativeDistances[index] =
                cumulativeDistances[index - 1] +
                    distanceBetweenRoutePointsMeters(
                        coordinates[index - 1],
                        coordinates[index],
                    )
        }

        val totalDistance = cumulativeDistances.last()

        if (!totalDistance.isFinite() || totalDistance <= 0.0) {
            return null
        }

        return RouteGeometryCache(
            encodedGeometry = encodedGeometry,
            coordinates = coordinates,
            cumulativeDistancesMeters = cumulativeDistances,
            totalDistanceMeters = totalDistance,
        ).also {
            activeRouteGeometry = it
        }
    }

    private fun projectPointOntoRoute(
        point: Point,
        geometry: RouteGeometryCache,
        expectedAlongRouteMeters: Double?,
    ): RouteProjection? {
        if (
            !point.latitude().isFinite() ||
            !point.longitude().isFinite() ||
            geometry.coordinates.size < 2
        ) {
            return null
        }

        val latitudeRadians = Math.toRadians(point.latitude())

        val metersPerLatitudeDegree =
            Math.PI / 180.0 * EARTH_RADIUS_METERS

        val metersPerLongitudeDegree =
            metersPerLatitudeDegree *
                kotlin.math.abs(cos(latitudeRadians))
                    .coerceAtLeast(0.000001)

        val expectedDistance = expectedAlongRouteMeters
            ?.takeIf { it.isFinite() && it >= 0.0 }
            ?.coerceIn(0.0, geometry.totalDistanceMeters)

        var bestScore = Double.POSITIVE_INFINITY
        var bestProjection: RouteProjection? = null

        for (index in 0 until geometry.coordinates.lastIndex) {
            val start = geometry.coordinates[index]
            val end = geometry.coordinates[index + 1]

            val startX =
                (start.longitude() - point.longitude()) *
                    metersPerLongitudeDegree

            val startY =
                (start.latitude() - point.latitude()) *
                    metersPerLatitudeDegree

            val endX =
                (end.longitude() - point.longitude()) *
                    metersPerLongitudeDegree

            val endY =
                (end.latitude() - point.latitude()) *
                    metersPerLatitudeDegree

            val deltaX = endX - startX
            val deltaY = endY - startY

            val segmentLengthSquared =
                deltaX * deltaX + deltaY * deltaY

            if (segmentLengthSquared <= 0.000001) continue

            val fraction = (
                -(startX * deltaX + startY * deltaY) /
                    segmentLengthSquared
                ).coerceIn(0.0, 1.0)

            val closestX = startX + fraction * deltaX
            val closestY = startY + fraction * deltaY

            val deviationMeters =
                kotlin.math.hypot(closestX, closestY)

            val segmentLengthMeters =
                geometry.cumulativeDistancesMeters[index + 1] -
                    geometry.cumulativeDistancesMeters[index]

            val alongRouteMeters =
                geometry.cumulativeDistancesMeters[index] +
                    segmentLengthMeters * fraction

            val continuityPenalty = expectedDistance?.let {
                kotlin.math.abs(alongRouteMeters - it) * 0.08
            } ?: 0.0

            val score = deviationMeters + continuityPenalty

            if (score >= bestScore) continue

            val segmentBearing = (
                Math.toDegrees(atan2(deltaX, deltaY)) + 360.0
                ) % 360.0

            bestScore = score

            bestProjection = RouteProjection(
                alongRouteMeters = alongRouteMeters,
                remainingRouteMeters = (
                    geometry.totalDistanceMeters - alongRouteMeters
                    ).coerceAtLeast(0.0),
                deviationMeters = deviationMeters,
                segmentBearingDegrees = segmentBearing,
            )
        }

        return bestProjection
    }

    private fun evaluateOffRouteState(
        progressState: RouteProgressState,
        projection: RouteProjection?,
    ) {
        if (latestMatchedPointIfFresh() == null) {
            offRouteCandidateSamples = 0
            recoveryCandidateSamples = 0
            lastEvaluatedLocationSequence = latestMatchedLocationSequence

            when (offRouteStatus) {
                OffRouteStatus.SUSPECTED_OFF_ROUTE ->
                    offRouteStatus = OffRouteStatus.ON_ROUTE

                OffRouteStatus.RECOVERING ->
                    offRouteStatus = OffRouteStatus.OFF_ROUTE

                else -> Unit
            }

            latestHeadingDifferenceDegrees = null
            return
        }

        if (
            progressState != RouteProgressState.TRACKING &&
            progressState != RouteProgressState.OFF_ROUTE
        ) {
            offRouteCandidateSamples = 0
            recoveryCandidateSamples = 0
            lastEvaluatedLocationSequence = latestMatchedLocationSequence

            when (offRouteStatus) {
                OffRouteStatus.SUSPECTED_OFF_ROUTE ->
                    offRouteStatus = OffRouteStatus.ON_ROUTE

                OffRouteStatus.RECOVERING ->
                    offRouteStatus = OffRouteStatus.OFF_ROUTE

                else -> Unit
            }

            latestHeadingDifferenceDegrees = null
            return
        }

        val sequence = latestMatchedLocationSequence

        if (
            sequence <= 0L ||
            sequence == lastEvaluatedLocationSequence
        ) {
            return
        }

        lastEvaluatedLocationSequence = sequence

        val now = latestMatchedLocationAtMillis

        if (
            lastOffRouteSampleAtMillis > 0L &&
            now - lastOffRouteSampleAtMillis > MAX_OFF_ROUTE_SAMPLE_GAP_MS
        ) {
            offRouteCandidateSamples = 0
            recoveryCandidateSamples = 0

            when (offRouteStatus) {
                OffRouteStatus.SUSPECTED_OFF_ROUTE ->
                    offRouteStatus = OffRouteStatus.ON_ROUTE

                OffRouteStatus.RECOVERING ->
                    offRouteStatus = OffRouteStatus.OFF_ROUTE

                else -> Unit
            }
        }

        lastOffRouteSampleAtMillis = now

        val deviation = projection
            ?.deviationMeters
            ?.takeIf { it.isFinite() && it >= 0.0 }

        val speed = latestMatchedSpeedMetersPerSecond ?: 0.0

        val routeBearing = projection
            ?.segmentBearingDegrees
            ?.takeIf { it.isFinite() }

        val runnerBearing = latestMatchedBearingDegrees
            ?.takeIf { it.isFinite() }

        val headingDifference = if (
            speed >= MIN_OFF_ROUTE_HEADING_SPEED_METERS_PER_SECOND &&
            routeBearing != null &&
            runnerBearing != null
        ) {
            val delta =
                (runnerBearing - routeBearing + 540.0) % 360.0 - 180.0

            kotlin.math.abs(delta)
        } else {
            null
        }

        latestHeadingDifferenceDegrees = headingDifference

        val sdkReportsOffRoute =
            progressState == RouteProgressState.OFF_ROUTE

        val strongGeometricDeviation =
            deviation != null &&
                deviation >= OFF_ROUTE_STRONG_DEVIATION_METERS

        val headingCorroboratedDeviation =
            deviation != null &&
                deviation >= OFF_ROUTE_HEADING_DEVIATION_METERS &&
                headingDifference != null &&
                headingDifference >= OFF_ROUTE_HEADING_MISMATCH_DEGREES

        val offRouteCandidate =
            sdkReportsOffRoute ||
                strongGeometricDeviation ||
                headingCorroboratedDeviation

        val recoveredSample =
            progressState == RouteProgressState.TRACKING &&
                deviation != null &&
                deviation <= ON_ROUTE_RECOVERY_DEVIATION_METERS

        if (
            offRouteStatus == OffRouteStatus.OFF_ROUTE ||
            offRouteStatus == OffRouteStatus.RECOVERING
        ) {
            if (recoveredSample) {
                recoveryCandidateSamples += 1
                offRouteStatus = OffRouteStatus.RECOVERING

                if (
                    recoveryCandidateSamples >=
                    OFF_ROUTE_RECOVERY_REQUIRED_SAMPLES
                ) {
                    offRouteStatus = OffRouteStatus.ON_ROUTE
                    offRouteCandidateSamples = 0
                    recoveryCandidateSamples = 0
                }
            } else {
                recoveryCandidateSamples = 0
                offRouteStatus = OffRouteStatus.OFF_ROUTE
            }

            return
        }

        if (offRouteCandidate) {
            offRouteCandidateSamples += 1
            recoveryCandidateSamples = 0

            offRouteStatus =
                if (
                    offRouteCandidateSamples >=
                    OFF_ROUTE_CONFIRMATION_REQUIRED_SAMPLES
                ) {
                    OffRouteStatus.OFF_ROUTE
                } else {
                    OffRouteStatus.SUSPECTED_OFF_ROUTE
                }

            return
        }

        offRouteCandidateSamples = 0

        if (
            progressState == RouteProgressState.TRACKING &&
            deviation != null &&
            deviation < OFF_ROUTE_STRONG_DEVIATION_METERS
        ) {
            offRouteStatus = OffRouteStatus.ON_ROUTE
        }
    }

    private fun resetOffRouteState() {
        offRouteStatus = OffRouteStatus.ON_ROUTE
        offRouteCandidateSamples = 0
        recoveryCandidateSamples = 0
        lastOffRouteSampleAtMillis = 0L
        lastEvaluatedLocationSequence = latestMatchedLocationSequence
        latestHeadingDifferenceDegrees = null
    }

    private fun distanceBetweenRoutePointsMeters(
        start: Point,
        end: Point,
    ): Double {
        val meanLatitudeRadians = Math.toRadians(
            (start.latitude() + end.latitude()) / 2.0,
        )

        val deltaX =
            Math.toRadians(end.longitude() - start.longitude()) *
                cos(meanLatitudeRadians)

        val deltaY =
            Math.toRadians(end.latitude() - start.latitude())

        return sqrt(deltaX * deltaX + deltaY * deltaY) *
            EARTH_RADIUS_METERS
    }

    private fun distanceFromPointToRouteMeters(
        point: Point,
        route: NavigationRoute,
    ): Double {
        val encodedGeometry =
            route.directionsRoute.geometry()?.trim().orEmpty()

        if (encodedGeometry.isBlank()) return Double.POSITIVE_INFINITY

        val coordinates = try {
            LineString.fromPolyline(
                encodedGeometry,
                POLYLINE_PRECISION,
            ).coordinates()
        } catch (_: Exception) {
            return Double.POSITIVE_INFINITY
        }

        if (coordinates.size < 2) return Double.POSITIVE_INFINITY

        val latitudeMetersPerDegree = 111_132.0
        val longitudeMetersPerDegree =
            111_320.0 * cos(Math.toRadians(point.latitude())).coerceAtLeast(0.1)

        var minimumDistance = Double.POSITIVE_INFINITY

        for (index in 0 until coordinates.lastIndex) {
            val start = coordinates[index]
            val end = coordinates[index + 1]

            val startX =
                (start.longitude() - point.longitude()) *
                    longitudeMetersPerDegree
            val startY =
                (start.latitude() - point.latitude()) *
                    latitudeMetersPerDegree

            val endX =
                (end.longitude() - point.longitude()) *
                    longitudeMetersPerDegree
            val endY =
                (end.latitude() - point.latitude()) *
                    latitudeMetersPerDegree

            val deltaX = endX - startX
            val deltaY = endY - startY

            val lengthSquared = deltaX * deltaX + deltaY * deltaY

            val fraction = if (lengthSquared <= 0.000001) {
                0.0
            } else {
                (
                    -(startX * deltaX + startY * deltaY) /
                        lengthSquared
                    ).coerceIn(0.0, 1.0)
            }

            val closestX = startX + fraction * deltaX
            val closestY = startY + fraction * deltaY

            minimumDistance = minOf(
                minimumDistance,
                sqrt(closestX * closestX + closestY * closestY),
            )
        }

        return minimumDistance
    }

    /**
     * Receives the enhanced road-matched position from Mapbox Navigation.
     *
     * During follow or active navigation, this is the preferred
     * location source for the travelled-route line.
     */
    fun updateMatchedLocation(
        point: Point,
        bearingDegrees: Double? = null,
        speedMetersPerSecond: Double? = null,
    ) {
        if (disposed || !usesEnhancedLocation()) return

        latestMatchedPoint = point
        latestOrigin = point

        latestMatchedBearingDegrees = bearingDegrees?.takeIf {
            it.isFinite() && it >= 0.0 && it < 360.0
        }

        latestMatchedSpeedMetersPerSecond =
            speedMetersPerSecond?.takeIf {
                it.isFinite() && it >= 0.0
            }

        latestMatchedLocationAtMillis = System.currentTimeMillis()
        latestMatchedLocationSequence += 1L

        if (!routeActive) return

        updateTravelledRouteLine(point)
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
        activeNavigationRouteId = null
        routeProgressRenderGeneration += 1L
        routeDrawGeneration += 1L
    }

    fun dispose() {
        if (disposed) return

        disposed = true
        disposePickupMarkerManager()
        requestGeneration += 1
        detach()

        runCatching {
            routeLineApi.cancel()
            routeLineView.cancel()
        }

        destination = null
        latestOrigin = null
        latestRoutes = emptyList()
        activeRouteGeometry = null
        latestMatchedPoint = null
        routeActive = false
        previewCameraFitted = false
        arrivalEmitted = false
        waypointArrivalEmitted = false
        resetOffRouteState()

        latestMatchedBearingDegrees = null
        latestMatchedSpeedMetersPerSecond = null
        latestMatchedLocationAtMillis = 0L
        latestMatchedLocationSequence = 0L

        clearLegCaches()
    }

    /* ------------------------------------------------------------------ */
    /* EVENTS                                                             */
    /* ------------------------------------------------------------------ */

    private fun emitRouteEvent(
        status: String,
        message: String? = null,
    ) {
        val routeSummary =
            latestRoutes.firstOrNull()?.directionsRoute

        onRouteEvent(
            mapOf(
                "status" to status,
                "destinationLabel" to destinationLabel,
                "message" to message,
                "routeDistanceMeters" to routeSummary?.distance(),
                "routeDurationSeconds" to routeSummary?.duration(),
                "alternativeRoutesAvailable" to (latestRoutes.size > 1),
                "waypointLeg" to activeWaypointLeg,
                "destinationLeg" to activeDestinationLeg,
            )
        )
    }

    private companion object {
        const val ROUTE_RETRY_INTERVAL_MS = 30_000L
        const val POLYLINE_PRECISION = 6

        const val PICKUP_MARKER_BITMAP_WIDTH = 96
        const val PICKUP_MARKER_BITMAP_HEIGHT = 120
        const val PICKUP_MARKER_ICON_SIZE = 1.0

        const val PREVIEW_PANEL_RATIO = 0.42
        const val PREVIEW_PANEL_MIN_HEIGHT_DP = 300.0
        const val PREVIEW_PANEL_MAX_HEIGHT_DP = 380.0
        const val PREVIEW_PANEL_EXTRA_PADDING_DP = 24.0

        const val PREVIEW_TOP_PADDING_RATIO = 0.26
        const val PREVIEW_HORIZONTAL_PADDING_DP = 34.0

        const val MAX_BOTTOM_PADDING_RATIO = 0.72
        const val MIN_VISIBLE_MAP_RATIO = 0.12

        const val PREVIEW_MAX_ZOOM = 16.5
        const val PREVIEW_CAMERA_ANIMATION_MS = 650L

        const val EARTH_RADIUS_METERS = 6_371_000.0

        const val OFF_ROUTE_STRONG_DEVIATION_METERS = 60.0
        const val OFF_ROUTE_HEADING_DEVIATION_METERS = 35.0
        const val OFF_ROUTE_HEADING_MISMATCH_DEGREES = 55.0
        const val MIN_OFF_ROUTE_HEADING_SPEED_METERS_PER_SECOND = 2.5

        const val ON_ROUTE_RECOVERY_DEVIATION_METERS = 20.0

        const val OFF_ROUTE_CONFIRMATION_REQUIRED_SAMPLES = 3
        const val OFF_ROUTE_RECOVERY_REQUIRED_SAMPLES = 3

        const val MAX_OFF_ROUTE_SAMPLE_GAP_MS = 8_000L
        const val MAX_MATCHED_LOCATION_AGE_MS = 2_500L
    }
}