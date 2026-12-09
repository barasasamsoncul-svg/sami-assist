
package com.sami.runner.mapbox

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import com.mapbox.maps.plugin.gestures.gestures
import com.mapbox.maps.ImageHolder
import com.mapbox.maps.MapView
import com.mapbox.maps.MapboxExperimental
import com.mapbox.maps.plugin.LocationPuck2D
import com.mapbox.maps.plugin.PuckBearing
import com.mapbox.maps.plugin.locationcomponent.createDefault2DPuck
import com.mapbox.maps.plugin.locationcomponent.location

/**
 * Connects SaMi's single Expo Location stream to Mapbox's 2D location puck.
 *
 * Responsibilities:
 * - Keep the puck synchronized with SaMi's location stream.
 * - Prefer Navigation SDK enhanced, road-matched fixes during navigation.
 * - Use GPS course while moving and a fresh calibrated compass heading
 *   as a fallback outside active navigation.
 * - Display the custom directional marker for incoming errand previews.
 *
 * Camera ownership is deliberately excluded from this class.
 * SaMiNavigationCameraController owns navigation camera movement,
 * following state, and gesture hand-off.
 *
 * This controller never starts another device GPS or compass provider.
 */
@OptIn(MapboxExperimental::class)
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
    val speedMetersPerSecond: Double?,
    val timestampMillis: Long,
)
private var latestConfig: SaMiMapboxConfig? = null
private var matchedLocationFix: MatchedLocationFix? = null

// Bearing stabilization state.
private var lastStableBearing: Double? = null
private var lastBearingUpdateAtMillis = 0L

    init {
        // SaMi remains the only location source for the map puck.
        mapView.location.setLocationProvider(provider)

        mapView.location.updateSettings {
            locationPuck = defaultLocationPuck
            puckBearing = PuckBearing.COURSE
            puckBearingEnabled = true
            enabled = false
        }

        // Start dashboard and preview gestures top-down. The renderer
        // enables pitch gestures only in active turn-by-turn navigation.
        // Camera tilt is independent from the basemap's flat 2D styling.
        mapView.gestures.updateSettings {
            scrollEnabled = true
            scrollDecelerationEnabled = true
            // Use Android OverScroller physics for a natural, fast map fling.
            useNativeFlingDeceleration = true
            pinchToZoomEnabled = true
            pinchToZoomDecelerationEnabled = true
            rotateEnabled = true
            rotateDecelerationEnabled = true
            pitchEnabled = false
            quickZoomEnabled = true
        }
    }

    /**
     * The puck and NavigationCamera must consume the same enhanced fix
     * whenever the Navigation SDK trip session is used for camera following.
     * Incoming route previews stay on the raw SaMi location stream.
     */
    private fun usesEnhancedLocation(config: SaMiMapboxConfig): Boolean =
        config.navigationActive ||
            config.cameraMode == "follow" ||
            config.cameraMode == "navigation"

    /**
     * Applies the latest SaMi location and display configuration.
     *
     * A recent Navigation SDK matched fix takes priority over the raw
     * Expo location while navigation is active.
     */
    fun update(config: SaMiMapboxConfig) {
        latestConfig = config

        val navigationSessionActive = usesEnhancedLocation(config)

        val now = System.currentTimeMillis()
val matchedLocation = matchedLocationFix?.takeIf {
    navigationSessionActive &&
        now - it.timestampMillis in -1_000L..MATCHED_LOCATION_MAX_AGE_MS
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
                // During navigation, keep the puck on the last road-matched
        // position until a fresh enhanced location is available.
        // Never switch the displayed puck back to raw GPS.
        if (navigationSessionActive && matchedLocation == null) {
            return
        }
         // Reject unreliable raw GPS fixes.
// A fresh Navigation SDK matched location takes priority.
val rawAccuracyMeters =
    config.userHorizontalAccuracyMeters
        .takeIf { it.isFinite() && it > 0.0 }

if (
    matchedLocation == null &&
    rawAccuracyMeters != null &&
    rawAccuracyMeters > MAX_RAW_LOCATION_ACCURACY_METERS
) {
    return
}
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

       val speed = (
    matchedLocation?.speedMetersPerSecond
        ?: config.userSpeedMetersPerSecond.takeIf {
            it.isFinite() && it >= 0.0
        }
        ?: 0.0
)

val matchedBearing = matchedLocation?.bearing?.takeIf {
    it.isFinite() && it >= 0.0 && it < 360.0
}

val rawGpsCourse = if (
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

// Prefer Mapbox's enhanced road-matched bearing.
// Fall back to GPS course, then calibrated compass.
val puckBearing = if (matchedBearing != null) {
    // Matched SDK bearing is already stabilized upstream in
    // SaMiMapboxNavigationLocationProvider. Do not smooth twice.
    matchedBearing
} else {
    stabilizeBearing(
        candidateBearing = rawGpsCourse,
        speedMetersPerSecond = speed,
        fallbackBearing = compassHeading,
    )
}

provider.update(
    latitude = latitude,
    longitude = longitude,
    bearing = puckBearing,
)
    }
    /**
     * Receives the Navigation SDK's enhanced position, which is snapped
     * to the active route or road network when Mapbox can confidently
     * match it.
     *
     * This updates the location puck only. It does not move the camera.
     */
fun updateMatchedLocation(
    latitude: Double,
    longitude: Double,
    bearing: Double?,
    speedMetersPerSecond: Double?,
    timestampMillis: Long,
) {
        if (!latitude.isFinite() || latitude !in -90.0..90.0) return
        if (!longitude.isFinite() || longitude !in -180.0..180.0) return
        val locationAgeMillis =
    System.currentTimeMillis() - timestampMillis

if (
    timestampMillis <= 0L ||
    locationAgeMillis !in -1_000L..MATCHED_LOCATION_MAX_AGE_MS
) {
    return
}
        val config = latestConfig ?: return

        if (!usesEnhancedLocation(config)) {
            return
        }

        val safeBearing = bearing?.takeIf {
            it.isFinite() && it >= 0.0 && it < 360.0
        }
      val safeSpeed = speedMetersPerSecond?.takeIf {
    it.isFinite() && it >= 0.0
}

matchedLocationFix = MatchedLocationFix(
    latitude = latitude,
    longitude = longitude,
    bearing = safeBearing,
    speedMetersPerSecond = safeSpeed,
    timestampMillis = timestampMillis,
)


        // Reapply the current display configuration using the enhanced fix.
        // Camera following is handled separately by NavigationCamera.
        update(config)
    }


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
 * Stabilizes the runner's directional bearing.
 *
 * Behaviour:
 * - Below 1.5 m/s, freeze the last accepted bearing.
 * - At initialization, use calibrated compass heading if available.
 * - While moving, interpolate along the shortest angular path.
 * - Never introduce a 359-degree rotation when crossing North.
 */
private fun stabilizeBearing(
    candidateBearing: Double?,
    speedMetersPerSecond: Double,
    fallbackBearing: Double?,
): Double? {
    val now = System.currentTimeMillis()
    val previous = lastStableBearing

    val isMoving =
        speedMetersPerSecond.isFinite() &&
            speedMetersPerSecond >=
            MIN_BEARING_SPEED_METERS_PER_SECOND

    // Do not allow noisy GPS or compass readings to rotate
    // the marker while the runner is stationary.
  if (!isMoving && previous != null) {
    // Follow fresh, calibrated compass rotation at rest.
    // Falls back to the frozen bearing when no fresh compass is available.
    return fallbackBearing ?: previous
}

    val targetCandidate = if (isMoving) {
        candidateBearing ?: fallbackBearing
    } else {
        fallbackBearing
    }

    val target = targetCandidate
        ?.takeIf {
            it.isFinite() &&
                it >= 0.0 &&
                it < 360.0
        }
        ?.let(::normalizeBearing)
        ?: return previous

    // First valid direction establishes the initial orientation.
    if (previous == null) {
        lastStableBearing = target
        lastBearingUpdateAtMillis = now
        return target
    }

    // Calculate the shortest angular distance.
    val delta =
        ((target - previous + 540.0) % 360.0) - 180.0

    val elapsedMillis =
        (now - lastBearingUpdateAtMillis)
            .coerceAtLeast(0L)
            .toDouble()

    // Time-aware exponential smoothing with bounded response.
    val alpha = (
        elapsedMillis /
            (BEARING_SMOOTHING_TIME_CONSTANT_MS + elapsedMillis)
        ).coerceIn(
            MIN_BEARING_SMOOTHING_ALPHA,
            MAX_BEARING_SMOOTHING_ALPHA,
        )

    val smoothedBearing = normalizeBearing(
        previous + delta * alpha,
    )

    lastStableBearing = smoothedBearing
    lastBearingUpdateAtMillis = now

    return smoothedBearing
}

    /**
     * Creates a large, flat directional arrow for the incoming
     * offer preview. Its bearing is handled by Mapbox's 2D puck.
     *
     * It is deliberately drawn as a bitmap in code so no additional
     * location provider, 3D model or external image asset is needed.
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

        canvas.drawPath(outerPath, shadowPaint)
        canvas.drawPath(outerPath, outlinePaint)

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

    private fun normalizeBearing(value: Double): Double {
        val normalized = value % 360.0
        return if (normalized < 0.0) {
            normalized + 360.0
        } else {
            normalized
        }
    }

    fun dispose() {
        runCatching {
            mapView.location.updateSettings {
                enabled = false
            }
        }

        provider.clear()

        latestConfig = null
        matchedLocationFix = null
        lastStableBearing = null
        lastBearingUpdateAtMillis = 0L
    }

private companion object {
    const val RUNNER_ARROW_BITMAP_SIZE = 96

    const val MAX_RAW_LOCATION_ACCURACY_METERS = 45.0

    const val MIN_BEARING_SPEED_METERS_PER_SECOND = 1.5

    const val BEARING_SMOOTHING_TIME_CONSTANT_MS = 450.0
    const val MIN_BEARING_SMOOTHING_ALPHA = 0.18
    const val MAX_BEARING_SMOOTHING_ALPHA = 0.72

    const val MIN_COMPASS_CALIBRATION = 2.0
    const val MAX_COMPASS_AGE_MS = 2_500L
    const val MATCHED_LOCATION_MAX_AGE_MS = 2_500L
   }
}