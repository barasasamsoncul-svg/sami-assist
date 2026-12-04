
package com.sami.runner.mapbox

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path

import com.mapbox.maps.ImageHolder
import com.mapbox.maps.MapView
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
        val receivedAtMillis: Long,
    )

    private var latestConfig: SaMiMapboxConfig? = null
    private var matchedLocationFix: MatchedLocationFix? = null

    init {
        // SaMi remains the only location source for the map puck.
        mapView.location.setLocationProvider(provider)

        mapView.location.updateSettings {
            locationPuck = defaultLocationPuck
            puckBearing = PuckBearing.COURSE
            puckBearingEnabled = true
            enabled = false
        }

        // Keep the map strictly 2D. Navigation camera pitch is also
        // disabled independently in SaMiNavigationCameraController.
        mapView.gestures.updateSettings {
            scrollEnabled = true
            scrollDecelerationEnabled = true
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
                now - it.receivedAtMillis in 0L..MATCHED_LOCATION_MAX_AGE_MS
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

        val speed = config.userSpeedMetersPerSecond
            .takeIf { it.isFinite() && it >= 0.0 }
            ?: 0.0

        val matchedBearing = matchedLocation?.bearing?.takeIf {
            it.isFinite() && it >= 0.0 && it < 360.0
        }

        val gpsCourse = matchedBearing ?: if (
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

        /*
         * Puck bearing policy:
         *
         * During navigation, prefer the Navigation SDK's enhanced
         * road-matched bearing, then the SaMi GPS course.
         *
         * Outside navigation, use GPS course while moving, then a
         * fresh calibrated compass heading as the fallback.
         */
        val puckBearing = when {
            navigationSessionActive -> gpsCourse ?: compassHeading

            speed >= MIN_HEADING_SPEED_METERS_PER_SECOND &&
                gpsCourse != null -> gpsCourse

            compassHeading != null -> compassHeading

            else -> gpsCourse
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
    ) {
        if (!latitude.isFinite() || latitude !in -90.0..90.0) return
        if (!longitude.isFinite() || longitude !in -180.0..180.0) return

        val config = latestConfig ?: return

        if (!usesEnhancedLocation(config)) {
            return
        }

        val safeBearing = bearing?.takeIf {
            it.isFinite() && it >= 0.0 && it < 360.0
        }

        matchedLocationFix = MatchedLocationFix(
            latitude = latitude,
            longitude = longitude,
            bearing = safeBearing,
            receivedAtMillis = System.currentTimeMillis(),
        )

        // Reapply the current display configuration using the enhanced fix.
        // Camera following is handled separately by NavigationCamera.
        update(config)
    }

    /**
     * Returns a compass heading only when:
     * - The heading is explicitly marked valid.
     * - The value is a finite angle from 0 through 359.999...
     * - The reading is recent.
     * - Expo reports at least medium calibration.
     */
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
    }

    private companion object {
        const val RUNNER_ARROW_BITMAP_SIZE = 96

        const val MIN_HEADING_SPEED_METERS_PER_SECOND = 1.2

        const val MIN_COMPASS_CALIBRATION = 2.0
        const val MAX_COMPASS_AGE_MS = 2_500L
        const val MATCHED_LOCATION_MAX_AGE_MS = 2_500L
    }
}
