package com.sami.runner.mapbox

import android.content.Context
import android.graphics.Color

import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

internal object SaMiMapboxDefaults {
    const val DEFAULT_LATITUDE = -1.2921
    const val DEFAULT_LONGITUDE = 36.8219
    const val STANDARD_STYLE = "mapbox://styles/mapbox/standard"
}

/**
 * Expo native view that hosts one Mapbox MapView directly.
 *
 * Each native-window attachment gets a fresh MapView because the previous
 * view-tree lifecycle owner may be destroyed when Android sleeps, locks,
 * or replaces the host window. SaMi preserves camera state across replacement.
 *
 * Route rendering supports:
 * 1. Single-leg routes: origin → destination.
 * 2. Waypoint routes: origin → waypoint → destination.
 *
  * The basemap disables 3D objects; active navigation may use
 * a tilted perspective camera.
 */
class SaMiMapboxView(
    context: Context,
    appContext: AppContext,
) : ExpoView(context, appContext) {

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
        onNavigationStatusChanged = { payload ->
            onNavigationStatusChanged(payload)
        },
        onRouteChanged = { payload ->
            onRouteChanged(toEventPayload(payload))
        },
        onVoiceInstructionChanged = { payload ->
            onVoiceInstructionChanged(toEventPayload(payload))
        },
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
            it.copy(
                mapStyleURL = value.trim().ifBlank {
                  SaMiMapboxDefaults.STANDARD_STYLE
                },
            )
        }
    }

    fun setMapStylePreset(value: String) {
    updateConfig {
        it.copy(mapStylePreset = value)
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

    fun setRenderSurface(
        @Suppress("UNUSED_PARAMETER") value: String,
    ) {
        updateConfig { it.copy(renderSurface = "texture") }
    }

    // ── SaMi location ────────────────────────────────────────────────

    /**
     * Receives location fixes from SaMi Location.
     * This view never starts its own device-location provider.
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

    /** GPS direction of travel. */
    fun setUserBearing(value: Double) {
        updateConfig { it.copy(userBearing = value) }
    }

    fun setUserSpeedMetersPerSecond(value: Double) {
        updateConfig {
            it.copy(userSpeedMetersPerSecond = value)
        }
    }

    fun setUserHorizontalAccuracyMeters(value: Double) {
        updateConfig {
            it.copy(userHorizontalAccuracyMeters = value)
        }
    }

    fun setUserLocationTimestamp(value: Double) {
    updateConfig {
        it.copy(userLocationTimestamp = value)
    }
}

    fun setHasUserBearing(value: Boolean) {
        updateConfig { it.copy(hasUserBearing = value) }
    }

    // ── Independent device compass ───────────────────────────────────

    /** Device orientation in degrees, separate from GPS course. */
    fun setUserCompassHeading(value: Double) {
        updateConfig {
            it.copy(userCompassHeading = value)
        }
    }

    /** Indicates whether the supplied device heading is valid. */
    fun setHasUserCompassHeading(value: Boolean) {
        updateConfig {
            it.copy(hasUserCompassHeading = value)
        }
    }

    /** Expo compass calibration status (0–3). */
    fun setUserCompassCalibration(value: Double) {
        updateConfig {
            it.copy(userCompassCalibration = value)
        }
    }

    /** Time of the compass reading, in milliseconds. */
    fun setUserCompassTimestamp(value: Double) {
        updateConfig {
            it.copy(userCompassTimestamp = value)
        }
    }

    fun setRecenterRequestId(value: Int) {
        updateConfig { it.copy(recenterRequestId = value) }
    }
    fun setOverviewRequestId(value: Int) {
        updateConfig { it.copy(overviewRequestId = value) }
    }

    fun setNorthUp(value: Boolean) {
        updateConfig { it.copy(northUp = value) }
    }
    // ── Map controls ─────────────────────────────────────────────────

    fun setShowCompass(value: Boolean) {
        updateConfig { it.copy(showCompass = value) }
    }

    fun setShowScaleBar(
        @Suppress("UNUSED_PARAMETER") value: Boolean,
    ) = Unit

    fun setScreenActive(value: Boolean) {
        updateConfig { it.copy(screenActive = value) }
    }

    fun setNavigationActive(value: Boolean) {
        updateConfig { it.copy(navigationActive = value) }
    }

    fun setCameraMode(value: String) {
        updateConfig { it.copy(cameraMode = value) }
    }

    /**
     * Controls route presentation independently of camera ownership.
     *
     * "incoming" enables the incoming-offer route policy.
     * "default" preserves the existing route behavior.
     */
     fun setRoutePreviewMode(value: String) {
        updateConfig {
            it.copy(
                routePreviewMode = when (value) {
                    "incoming" -> "incoming"
                    "pickup" -> "pickup"
                    else -> "default"
                },
            )
        }
 }
    fun setPuckBearing(
        @Suppress("UNUSED_PARAMETER") value: String,
    ) = Unit

    fun setLocationPulsingEnabled(value: Boolean) {
        updateConfig { it.copy(locationPulsingEnabled = value) }
    }

    // ── Single-leg route ─────────────────────────────────────────────

    fun setHasRouteDestination(value: Boolean) {
        updateConfig { it.copy(hasRouteDestination = value) }
    }

    fun setRouteDestinationLatitude(value: Double) {
        updateConfig {
            it.copy(routeDestinationLatitude = value)
        }
    }

    fun setRouteDestinationLongitude(value: Double) {
        updateConfig {
            it.copy(routeDestinationLongitude = value)
        }
    }

    fun setRouteDestinationLabel(value: String) {
        updateConfig { it.copy(routeDestinationLabel = value) }
    }

    // ── Waypoint (optional second leg) ───────────────────────────────

    fun setHasRouteWaypoint(value: Boolean) {
        updateConfig { it.copy(hasRouteWaypoint = value) }
    }

    fun setRouteWaypointLatitude(value: Double) {
        updateConfig {
            it.copy(routeWaypointLatitude = value)
        }
    }

    fun setRouteWaypointLongitude(value: Double) {
        updateConfig {
            it.copy(routeWaypointLongitude = value)
        }
    }

    fun setRouteWaypointLabel(value: String) {
        updateConfig { it.copy(routeWaypointLabel = value) }
    }

    // ── Route and voice settings ──────────────────────────────────────

    fun setRouteProfile(value: String) {
        updateConfig { it.copy(routeProfile = value) }
    }

    fun setRoutePreference(value: String) {
        updateConfig {
            it.copy(routePreference = if (value == "fastest") "fastest" else "shortest")
        }
    }

    fun setVoiceGuidanceMuted(value: Boolean) {
        updateConfig { it.copy(voiceGuidanceMuted = value) }
    }

    /**
     * Expo EventDispatcher accepts non-null values only.
     * Optional route/voice fields are omitted when they have no value.
     */
    private fun toEventPayload(
        payload: Map<String, Any?>,
    ): Map<String, Any> {
        val safePayload = mutableMapOf<String, Any>()

        payload.forEach { (key, value) ->
            if (value != null) {
                safePayload[key] = value
            }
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