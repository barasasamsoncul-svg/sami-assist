package com.sami.runner.mapbox

import android.content.Context
import android.graphics.Color

import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

internal object SaMiMapboxDefaults {
    const val DEFAULT_LATITUDE = -1.2921
    const val DEFAULT_LONGITUDE = 36.8219
    const val DAY_STYLE = "mapbox://styles/mapbox/navigation-day-v1"
    const val NIGHT_STYLE = "mapbox://styles/mapbox/navigation-night-v1"
}

/**
 * Expo native view that hosts one Mapbox MapView directly. Each native-window
 * attachment gets a fresh MapView because the prior view-tree lifecycle owner
 * may be destroyed when Android sleeps, locks, or replaces the host window.
 * SaMi preserves camera state across that native view replacement.
 *
 * Route rendering — two modes:
 *
 *   1. Single-leg (default)
 *      Set `hasRouteDestination` + `routeDestination*`. The map draws
 *      origin → destination and emits `routeDurationSeconds` /
 *      `routeDistanceMeters` for the whole route.
 *
 *   2. Two-leg with waypoint
 *      Additionally set `hasRouteWaypoint` + `routeWaypoint*`. The map
 *      draws origin → waypoint → destination and emits both the total
 *      summary AND per-leg `waypointLeg` / `destinationLeg` breakdowns.
 *      Used by the incoming errand preview so the map shows the full
 *      pickup → dropoff journey, not just the run to pickup.
 *
 * The waypoint is ignored when `hasRouteDestination` is false. That matches
 * the TypeScript contract in `SaMiMapbox.types.ts`.
 */
class SaMiMapboxView(
    context: Context,
    appContext: AppContext,
) : ExpoView(context, appContext) {

    /**
     * This ExpoView owns a native MapView child. Yoga still controls this
     * ExpoView's outer bounds, while Android measures and lays out its child
     * after MapView is inserted or requests layout.
     */
    override val shouldUseAndroidLayout: Boolean = true

    val onMapReady by EventDispatcher()
    val onMapError by EventDispatcher()
    val onCameraChanged by EventDispatcher()
    val onMapTap by EventDispatcher()
    val onLocationChanged by EventDispatcher()
    val onNavigationStatusChanged by EventDispatcher()
    val onRouteChanged by EventDispatcher()
    val onVoiceInstructionChanged by EventDispatcher()
    val onMapDiagnostic by EventDispatcher()

    private var config = SaMiMapboxConfig()

    private val diagnostics = SaMiMapboxDiagnostics { payload ->
        onMapDiagnostic(payload)
    }

    private val renderer = SaMiMapboxRenderer(
        context = context,
        diagnostics = diagnostics,
        onReady = { payload -> onMapReady(payload) },
        onError = { message -> onMapError(mapOf("message" to message)) },
        onCameraChanged = { payload -> onCameraChanged(payload) },
        onMapTap = { payload -> onMapTap(payload) },
        onNavigationStatusChanged = { payload -> onNavigationStatusChanged(payload) },
        onRouteChanged = { payload -> onRouteChanged(toEventPayload(payload)) },
        onVoiceInstructionChanged = { payload -> onVoiceInstructionChanged(toEventPayload(payload)) },
    )

    init {
        setBackgroundColor(Color.TRANSPARENT)
        clipChildren = false
        clipToPadding = false
    }

    fun setAccessToken(value: String) {
        updateConfig { it.copy(accessToken = value) }
    }

    fun setMapStyle(value: String) {
        updateConfig {
            it.copy(mapStyleURL = value.trim().ifBlank { SaMiMapboxDefaults.DAY_STYLE })
        }
    }

    fun setInitialLatitude(value: Double) {
        updateConfig { it.copy(initialLatitude = value) }
    }

    fun setInitialLongitude(value: Double) {
        updateConfig { it.copy(initialLongitude = value) }
    }

    fun setInitialZoom(value: Double) {
        updateConfig { it.copy(initialZoom = value) }
    }

    fun setInitialBearing(value: Double) {
        updateConfig { it.copy(initialBearing = value) }
    }

    fun setRenderSurface(@Suppress("UNUSED_PARAMETER") value: String) {
        updateConfig { it.copy(renderSurface = "texture") }
    }

    /**
     * Receives location fixes from SaMi Location. This view never starts its own
     * device-location provider or Navigation SDK trip session.
     */
    fun setShowUserLocation(value: Boolean) {
        updateConfig { it.copy(showUserLocation = value) }
    }

    fun setHasUserLocation(value: Boolean) {
        updateConfig { it.copy(hasUserLocation = value) }
    }

    fun setUserLatitude(value: Double) {
        updateConfig { it.copy(userLatitude = value) }
    }

    fun setUserLongitude(value: Double) {
        updateConfig { it.copy(userLongitude = value) }
    }

    fun setUserBearing(value: Double) {
        updateConfig { it.copy(userBearing = value) }
    }

    fun setUserSpeedMetersPerSecond(value: Double) {
        updateConfig { it.copy(userSpeedMetersPerSecond = value) }
    }

    fun setUserHorizontalAccuracyMeters(value: Double) {
        updateConfig { it.copy(userHorizontalAccuracyMeters = value) }
    }

    fun setHasUserBearing(value: Boolean) {
        updateConfig { it.copy(hasUserBearing = value) }
    }

    fun setRecenterRequestId(value: Int) {
        updateConfig { it.copy(recenterRequestId = value) }
    }
    fun setShowCompass(@Suppress("UNUSED_PARAMETER") value: Boolean) = Unit
    fun setShowScaleBar(@Suppress("UNUSED_PARAMETER") value: Boolean) = Unit
    fun setScreenActive(value: Boolean) {
        updateConfig { it.copy(screenActive = value) }
    }
    fun setNavigationActive(value: Boolean) {
        updateConfig { it.copy(navigationActive = value) }
    }
    fun setCameraMode(value: String) {
        updateConfig { it.copy(cameraMode = value) }
    }
    fun setPuckBearing(@Suppress("UNUSED_PARAMETER") value: String) = Unit
    fun setLocationPulsingEnabled(value: Boolean) {
        updateConfig { it.copy(locationPulsingEnabled = value) }
    }

    // ── Single-leg route ─────────────────────────────────────────────
    //
    // Destination is the final stop. Setting `hasRouteDestination = false`
    // clears any active route and returns the map to a preview-only state.

    fun setHasRouteDestination(value: Boolean) {
        updateConfig { it.copy(hasRouteDestination = value) }
    }
    fun setRouteDestinationLatitude(value: Double) {
        updateConfig { it.copy(routeDestinationLatitude = value) }
    }
    fun setRouteDestinationLongitude(value: Double) {
        updateConfig { it.copy(routeDestinationLongitude = value) }
    }
    fun setRouteDestinationLabel(value: String) {
        updateConfig { it.copy(routeDestinationLabel = value) }
    }

    // ── Waypoint (optional second leg) ────────────────────────────────
    //
    // When `hasRouteWaypoint` is true AND `hasRouteDestination` is true,
    // the route becomes origin → waypoint → destination. This is what the
    // incoming errand preview uses so the map renders the full
    // pickup → dropoff journey, not just the run to pickup.
    //
    // Waypoint is ignored when `hasRouteDestination` is false — matches
    // the TypeScript contract in SaMiMapbox.types.ts.
    //
    // The renderer forwards these to SaMiRouteGuidanceController, which
    // emits per-leg summaries (`waypointLeg` / `destinationLeg`) in the
    // route event.

    fun setHasRouteWaypoint(value: Boolean) {
        updateConfig { it.copy(hasRouteWaypoint = value) }
    }
    fun setRouteWaypointLatitude(value: Double) {
        updateConfig { it.copy(routeWaypointLatitude = value) }
    }
    fun setRouteWaypointLongitude(value: Double) {
        updateConfig { it.copy(routeWaypointLongitude = value) }
    }
    fun setRouteWaypointLabel(value: String) {
        updateConfig { it.copy(routeWaypointLabel = value) }
    }

    fun setRouteProfile(value: String) {
        updateConfig { it.copy(routeProfile = value) }
    }
    fun setVoiceGuidanceMuted(value: Boolean) {
        updateConfig { it.copy(voiceGuidanceMuted = value) }
    }

    /**
     * Expo EventDispatcher accepts non-null values only. Optional fields from
     * Mapbox route/voice controllers are omitted when they have no value.
     */
    private fun toEventPayload(payload: Map<String, Any?>): Map<String, Any> {
        val safePayload = mutableMapOf<String, Any>()
        payload.forEach { (key, value) ->
            if (value != null) safePayload[key] = value
        }
        return safePayload
    }

    fun applyUpdatedProps() {
        renderer.update(config)
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        renderer.onHostAttached(this)
        renderer.update(config)
    }

    override fun onDetachedFromWindow() {
        renderer.onHostDetached()
        super.onDetachedFromWindow()
    }

    fun dispose() {
        renderer.dispose()
    }

    private inline fun updateConfig(
        transform: (SaMiMapboxConfig) -> SaMiMapboxConfig,
    ) {
        config = transform(config)
    }
}