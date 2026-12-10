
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
) {
    private val provider =
    SaMiMapboxNavigationLocationProviderHolder.shared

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
    val navigationSessionActive = usesEnhancedLocation(config)

    // The shared provider controls which location may reach the puck.
    provider.setNavigationDisplayActive(navigationSessionActive)

val enabled =
    config.showUserLocation &&
        (config.hasUserLocation || navigationSessionActive)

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

    if (!enabled || navigationSessionActive) {
        // During navigation, only the enhanced matched location
        // from Navigation SDK is allowed to update the puck.
        return
    }

    // Raw GPS is allowed for the idle dashboard and route previews.
    val rawAccuracyMeters =
        config.userHorizontalAccuracyMeters
            .takeIf { it.isFinite() && it > 0.0 }

    if (
        rawAccuracyMeters != null &&
        rawAccuracyMeters > MAX_RAW_LOCATION_ACCURACY_METERS
    ) {
        return
    }

    val latitude = config.userLatitude
    val longitude = config.userLongitude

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

    val gpsCourse = config.userBearing.takeIf {
        config.hasUserBearing &&
            speed >= MIN_BEARING_SPEED_METERS_PER_SECOND &&
            it.isFinite() &&
            it >= 0.0 &&
            it < 360.0
    }

    val puckBearing =
        gpsCourse ?: freshCompassHeading(config)

    provider.updateRawMapLocation(
        latitude = latitude,
        longitude = longitude,
        bearing = puckBearing,
    )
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
}

private companion object {
    const val RUNNER_ARROW_BITMAP_SIZE = 96

    const val MAX_RAW_LOCATION_ACCURACY_METERS = 45.0

    const val MIN_BEARING_SPEED_METERS_PER_SECOND = 1.5
    const val MIN_COMPASS_CALIBRATION = 2.0
    const val MAX_COMPASS_AGE_MS = 2_500L
   }
}