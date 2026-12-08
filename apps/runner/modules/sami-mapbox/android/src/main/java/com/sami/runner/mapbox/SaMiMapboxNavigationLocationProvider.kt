
package com.sami.runner.mapbox

import android.app.PendingIntent
import android.os.SystemClock

import com.mapbox.common.Cancelable
import com.mapbox.common.location.BaseLocationProvider
import com.mapbox.common.location.DeviceLocationProvider
import com.mapbox.common.location.GetLocationCallback
import com.mapbox.common.location.Location

/**
 * Navigation SDK adapter for SaMi's existing location stream.
 *
 * SaMi Location remains the only component that obtains device fixes.
 * The Navigation SDK subscribes to this provider, but its hardware and
 * PendingIntent entry points are intentionally inert.
 *
 * Incoming SaMi fixes are validated and their course bearing is stabilized
 * before being passed to the Navigation SDK location matcher.
 */
internal class SaMiMapboxNavigationLocationProvider :
    BaseLocationProvider(),
    DeviceLocationProvider {

    @Volatile
    private var latestLocation: Location? = null

    private var lastAcceptedFixTimestampMillis = 0L
    private var latestLocationReceivedAtElapsedRealtimeMs = 0L

    private var lastStableBearing: Double? = null
    private var lastBearingUpdateAtMillis: Long = 0L

    @Synchronized
    fun updateFromSaMiLocation(
        latitude: Double,
        longitude: Double,
        bearing: Double?,
        speedMetersPerSecond: Double?,
        horizontalAccuracyMeters: Double?,
        locationTimestampMillis: Double,
    ) {
        // Validate the original GPS fix timestamp.
        val fixTimestampMillis = locationTimestampMillis
            .takeIf { it.isFinite() && it > 0.0 }
            ?.toLong()
            ?: return

        // Reject duplicate or older fixes.
        if (fixTimestampMillis <= lastAcceptedFixTimestampMillis) {
            return
        }

        // Reject stale fixes and allow a small clock-skew tolerance.
        val fixAgeMillis =
            System.currentTimeMillis() - fixTimestampMillis

        if (fixAgeMillis !in -1_000L..MAX_LOCATION_AGE_MS) {
            return
        }

        // Validate coordinates.
        if (!latitude.isFinite() || latitude !in -90.0..90.0) {
            return
        }

        if (!longitude.isFinite() || longitude !in -180.0..180.0) {
            return
        }

        val safeSpeed = speedMetersPerSecond?.takeIf {
            it.isFinite() && it >= 0.0
        }

        val safeBearing = bearing?.takeIf {
            it.isFinite() && it >= 0.0 && it < 360.0
        }

        val stableBearing = stabilizeBearing(
            candidateBearing = safeBearing,
            speedMetersPerSecond = safeSpeed,
        )

        val builder = Location.Builder()
            .latitude(latitude)
            .longitude(longitude)
            .timestamp(fixTimestampMillis)
            .monotonicTimestamp(SystemClock.elapsedRealtimeNanos())
            .source("sami-location")

        stableBearing?.let {
            builder.bearing(it)
        }

        safeSpeed?.let {
            builder.speed(it)
        }

        horizontalAccuracyMeters
            ?.takeIf { it.isFinite() && it > 0.0 }
            ?.let {
                builder.horizontalAccuracy(it)
            }

        val location = builder.build()

        // Update the location cache and both freshness trackers together.
        latestLocation = location
        lastAcceptedFixTimestampMillis = fixTimestampMillis
        latestLocationReceivedAtElapsedRealtimeMs =
            SystemClock.elapsedRealtime()

        notifyLocationUpdate(listOf(location))
    }

    /**
     * Stabilizes GPS course before it reaches the Navigation SDK.
     *
     * - Below the movement threshold, retain the last stable direction.
     * - Reject noisy stationary GPS bearings.
     * - Smooth bearing changes while moving.
     * - Interpolate along the shortest angular path.
     */
    private fun stabilizeBearing(
        candidateBearing: Double?,
        speedMetersPerSecond: Double?,
    ): Double? {
        val previous = lastStableBearing

        val isMoving =
            speedMetersPerSecond != null &&
                speedMetersPerSecond >=
                MIN_BEARING_SPEED_METERS_PER_SECOND

        // Stationary GPS course is unreliable.
        if (!isMoving) {
            return previous
        }

        val target = candidateBearing
            ?.takeIf {
                it.isFinite() && it >= 0.0 && it < 360.0
            }
            ?.let(::normalizeBearing)
            ?: return previous

        // First reliable moving course establishes the initial direction.
        if (previous == null) {
            lastStableBearing = target
            lastBearingUpdateAtMillis = System.currentTimeMillis()
            return target
        }

        val now = System.currentTimeMillis()

        // Signed shortest angular distance in the range [-180, 180).
        val delta = ((target - previous + 540.0) % 360.0) - 180.0

        val elapsedMillis =
            (now - lastBearingUpdateAtMillis)
                .coerceAtLeast(0L)
                .toDouble()

        val alpha = (
            elapsedMillis /
                (BEARING_SMOOTHING_TIME_CONSTANT_MS + elapsedMillis)
            ).coerceIn(
                MIN_BEARING_SMOOTHING_ALPHA,
                MAX_BEARING_SMOOTHING_ALPHA,
            )

        val smoothed = normalizeBearing(
            previous + delta * alpha,
        )

        lastStableBearing = smoothed
        lastBearingUpdateAtMillis = now

        return smoothed
    }

    private fun normalizeBearing(value: Double): Double {
        val normalized = value % 360.0

        return if (normalized < 0.0) {
            normalized + 360.0
        } else {
            normalized
        }
    }

    /**
     * Returns only a recently accepted location.
     *
     * Uses the monotonic clock so changes to the device wall clock
     * cannot make a stale cached location appear fresh.
     */
    @Synchronized
    override fun getLastLocation(
        callback: GetLocationCallback,
    ): Cancelable {
        val now = SystemClock.elapsedRealtime()

        val freshLocation = latestLocation?.takeIf {
            val age =
                now - latestLocationReceivedAtElapsedRealtimeMs

            age in 0L..MAX_LAST_LOCATION_AGE_MS
        }

        callback.run(freshLocation)

        return object : Cancelable {
            override fun cancel() = Unit
        }
    }

    /**
     * The SDK must never start a platform location request behind SaMi's back.
     */
    override fun requestLocationUpdates(
        pendingIntent: PendingIntent,
    ) = Unit

    /**
     * No platform subscription was started by this provider.
     */
    override fun removeLocationUpdates(
        pendingIntent: PendingIntent,
    ) = Unit

    /**
     * Clears all cached location and bearing state when the navigation
     * session is detached.
     */
    @Synchronized
    fun reset() {
        latestLocation = null
        lastAcceptedFixTimestampMillis = 0L
        latestLocationReceivedAtElapsedRealtimeMs = 0L

        lastStableBearing = null
        lastBearingUpdateAtMillis = 0L
    }

    private companion object {
        const val MIN_BEARING_SPEED_METERS_PER_SECOND = 1.5

        const val MAX_LOCATION_AGE_MS = 2_500L
        const val MAX_LAST_LOCATION_AGE_MS = 2_500L

        const val BEARING_SMOOTHING_TIME_CONSTANT_MS = 450.0
        const val MIN_BEARING_SMOOTHING_ALPHA = 0.18
        const val MAX_BEARING_SMOOTHING_ALPHA = 0.72
    }
}

internal object SaMiMapboxNavigationLocationProviderHolder {
    val shared = SaMiMapboxNavigationLocationProvider()
}
