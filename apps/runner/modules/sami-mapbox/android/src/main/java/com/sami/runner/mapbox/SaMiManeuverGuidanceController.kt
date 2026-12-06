package com.sami.runner.mapbox

import android.content.Context
import android.view.View

import com.mapbox.navigation.base.ExperimentalPreviewMapboxNavigationAPI
import com.mapbox.navigation.base.formatter.DistanceFormatterOptions
import com.mapbox.navigation.base.trip.model.RouteProgress
import com.mapbox.navigation.core.formatter.MapboxDistanceFormatter
import com.mapbox.navigation.tripdata.maneuver.api.MapboxManeuverApi
import com.mapbox.navigation.tripdata.shield.model.RouteShieldCallback
import com.mapbox.navigation.ui.components.maneuver.model.ManeuverPrimaryOptions
import com.mapbox.navigation.ui.components.maneuver.model.ManeuverSecondaryOptions
import com.mapbox.navigation.ui.components.maneuver.model.ManeuverSubOptions
import com.mapbox.navigation.ui.components.maneuver.model.ManeuverViewOptions
import com.mapbox.navigation.ui.components.maneuver.view.MapboxManeuverView

/**
 * Owns SaMi's native Mapbox maneuver guidance component.
 *
 * Responsibilities:
 * - Generate maneuver instructions from Navigation SDK progress.
 * - Render primary, secondary and upcoming maneuvers.
 * - Retrieve and render Mapbox road shields.
 * - Deduplicate shield requests for the active instruction.
 * - Reject stale asynchronous shield responses.
 * - Preserve valid shields across normal progress refreshes.
 * - Keep the view hidden when maneuver data is invalid.
 */
@OptIn(ExperimentalPreviewMapboxNavigationAPI::class)
internal class SaMiManeuverGuidanceController(
    context: Context,
    val view: MapboxManeuverView,
) {

    private val formatterOptions =
        DistanceFormatterOptions.Builder(
            context.applicationContext,
        ).build()

    private val maneuverApi = MapboxManeuverApi(
        MapboxDistanceFormatter(formatterOptions),
    )

    // Serializes road-shield request identity and generation.
    private val roadShieldStateLock = Any()
    private var lastRoadShieldRequestKey: String? = null
    private var roadShieldRequestGeneration = 0L

    @Volatile
    private var disposed = false

    // Accessed and updated on the view's UI thread.
    private var renderCurrentRoadShields: (() -> Unit)? = null

    /**
     * Apply SaMi's native maneuver panel typography.
     */
    init {
        view.updateManeuverViewOptions(
            ManeuverViewOptions.Builder()
                .primaryManeuverOptions(
                    ManeuverPrimaryOptions.Builder()
                        .textAppearance(R.style.SaMiManeuverPrimaryText)
                        .build(),
                )
                .secondaryManeuverOptions(
                    ManeuverSecondaryOptions.Builder()
                        .textAppearance(R.style.SaMiManeuverSecondaryText)
                        .build(),
                )
                .subManeuverOptions(
                    ManeuverSubOptions.Builder()
                        .textAppearance(R.style.SaMiManeuverSubText)
                        .build(),
                )
                .stepDistanceTextAppearance(
                    R.style.SaMiManeuverDistanceText,
                )
                .build(),
        )

        view.visibility = View.GONE
    }

    /**
     * Update maneuver instructions and manage road-shield requests.
     */
    fun update(progress: RouteProgress) {
        if (disposed) return

        val result = maneuverApi.getManeuvers(progress)

        result.fold(
            { _ ->
                invalidateRoadShieldRequest()

                view.post {
                    if (disposed) return@post

                    renderCurrentRoadShields = null
                    view.visibility = View.GONE
                }

                Unit
            },
            { maneuvers ->
                if (maneuvers.isEmpty()) {
                    invalidateRoadShieldRequest()

                    view.post {
                        if (disposed) return@post

                        renderCurrentRoadShields = null
                        view.visibility = View.GONE
                    }
                } else {
                    val requestKey = roadShieldRequestKey(progress)
                    val requestGeneration = beginRoadShieldRequest(requestKey)

                    view.post {
                        if (disposed) return@post

                        if (requestGeneration != null) {
                            renderCurrentRoadShields = null
                        }

                        view.renderManeuvers(result)
                        renderCurrentRoadShields?.invoke()
                        view.visibility = View.VISIBLE
                    }

                    requestGeneration?.let { generation ->
                        maneuverApi.getRoadShields(
                            "mapbox",
                            "standard",
                            maneuvers,
                            RouteShieldCallback { shields ->
                                if (isRoadShieldRequestCurrent(generation)) {
                                    view.post {
                                        if (
                                            !isRoadShieldRequestCurrent(generation)
                                        ) {
                                            return@post
                                        }

                                        renderCurrentRoadShields = {
                                            view.renderManeuverWith(shields)
                                        }

                                        renderCurrentRoadShields?.invoke()
                                    }
                                }
                            },
                        )
                    }
                }

                Unit
            },
        )
    }
    /**
     * Identifies the instruction for which road shields are requested.
     */
    private fun roadShieldRequestKey(
        progress: RouteProgress,
    ): String {
        val legProgress = progress.currentLegProgress
        val stepProgress = legProgress?.currentStepProgress

        return listOf(
            progress.navigationRoute.id,
            legProgress?.legIndex ?: -1,
            stepProgress?.stepIndex ?: -1,
            stepProgress?.instructionIndex ?: -1,
        ).joinToString(":")
    }

    /**
     * Starts a shield request only when the active instruction changes.
     *
     * Returns null when the instruction is unchanged or the controller
     * has already been disposed.
     */
    private fun beginRoadShieldRequest(
        requestKey: String,
    ): Long? {
        return synchronized(roadShieldStateLock) {
            if (disposed || requestKey == lastRoadShieldRequestKey) {
                null
            } else {
                lastRoadShieldRequestKey = requestKey
                roadShieldRequestGeneration += 1L
                roadShieldRequestGeneration
            }
        }
    }

    /**
     * Confirms that an asynchronous shield response is still current.
     */
    private fun isRoadShieldRequestCurrent(
        requestGeneration: Long,
    ): Boolean {
        return synchronized(roadShieldStateLock) {
            !disposed &&
                requestGeneration == roadShieldRequestGeneration
        }
    }

    /**
     * Invalidates pending requests when the active guidance becomes invalid.
     */
    private fun invalidateRoadShieldRequest() {
        synchronized(roadShieldStateLock) {
            roadShieldRequestGeneration += 1L
            lastRoadShieldRequestKey = null
        }
    }

    fun hide() {
        if (disposed) return

        invalidateRoadShieldRequest()

        view.post {
            if (disposed) return@post

            renderCurrentRoadShields = null
            view.visibility = View.GONE
        }
    }

    fun dispose() {
        val shouldDispose = synchronized(roadShieldStateLock) {
            if (disposed) {
                false
            } else {
                disposed = true
                roadShieldRequestGeneration += 1L
                lastRoadShieldRequestKey = null
                true
            }
        }

        if (!shouldDispose) return

        maneuverApi.cancel()

        view.post {
            renderCurrentRoadShields = null
            view.visibility = View.GONE
        }
    }
}
