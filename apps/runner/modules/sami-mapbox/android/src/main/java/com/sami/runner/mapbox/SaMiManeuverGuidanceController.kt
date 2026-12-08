package com.sami.runner.mapbox

import android.content.Context
import android.view.View
import android.widget.TextView

import com.mapbox.navigation.base.ExperimentalPreviewMapboxNavigationAPI
import com.mapbox.navigation.base.formatter.DistanceFormatterOptions
import com.mapbox.navigation.base.trip.model.RouteProgress
import com.mapbox.navigation.base.trip.model.RouteProgressState
import com.mapbox.navigation.core.formatter.MapboxDistanceFormatter
import com.mapbox.navigation.tripdata.maneuver.api.MapboxManeuverApi
import com.mapbox.navigation.tripdata.shield.model.RouteShieldCallback
import com.mapbox.navigation.ui.components.maneuver.model.ManeuverPrimaryOptions
import com.mapbox.navigation.ui.components.maneuver.model.ManeuverSecondaryOptions
import com.mapbox.navigation.ui.components.maneuver.model.ManeuverSubOptions
import com.mapbox.navigation.ui.components.maneuver.model.ManeuverViewOptions
import com.mapbox.navigation.ui.components.maneuver.view.MapboxManeuverView

@OptIn(ExperimentalPreviewMapboxNavigationAPI::class)
internal class SaMiManeuverGuidanceController(
    context: Context,
    val view: MapboxManeuverView,
    val reroutingView: TextView,
) {

    private val formatterOptions =
        DistanceFormatterOptions.Builder(
            context.applicationContext,
        ).build()

    private val maneuverApi = MapboxManeuverApi(
        MapboxDistanceFormatter(formatterOptions),
    )

    private val roadShieldStateLock = Any()
    private var lastRoadShieldRequestKey: String? = null
    private var roadShieldRequestGeneration = 0L

    @Volatile
    private var disposed = false

    private var renderCurrentRoadShields: (() -> Unit)? = null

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

    fun update(progress: RouteProgress) {
        if (disposed) return

        // OFF_ROUTE progress is a fast fallback. The RerouteController
        // state observer owns the full fetch lifecycle and hides this banner
        // only when the request is fetched, failed or interrupted.
        if (progress.currentState == RouteProgressState.OFF_ROUTE) {
            setRerouting(true)
            return
        }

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

                        if (view.visibility == View.VISIBLE) {
                            view.animate()
                                .alpha(0f)
                                .setDuration(BANNER_FADE_DURATION_MS)
                                .withEndAction {
                                    if (!disposed) {
                                        view.visibility = View.GONE
                                        view.alpha = 0f
                                    }
                                }
                                .start()
                        }
                    }
                } else {
                    val requestKey = roadShieldRequestKey(progress)
                    val requestGeneration = beginRoadShieldRequest(requestKey)

                    /*
                     * Important:
                     *
                     * Maneuver progress must be rendered on every SDK
                     * progress update. The same instruction can remain
                     * active while its remaining distance and duration
                     * continue changing.
                     *
                     * Road-shield downloads remain deduplicated by
                     * requestKey, independently of maneuver rendering.
                     */
                    view.post {
                        if (disposed) return@post

                        // A new step/leg/route invalidates the previous
                        // shield renderer while its replacement loads.
                        if (requestGeneration != null) {
                            renderCurrentRoadShields = null
                        }

                        // Always render the latest maneuver progress.
                        view.renderManeuvers(result)

                        // Reapply the current shield when one is available.
                        renderCurrentRoadShields?.invoke()

                        if (view.visibility != View.VISIBLE) {
                            view.alpha = 0f
                            view.visibility = View.VISIBLE
                            view.animate()
                                .alpha(1f)
                                .setDuration(BANNER_FADE_DURATION_MS)
                                .start()
                        } else {
                            view.alpha = 1f
                        }
                    }

                    // Fetch shields only when the road/step request key changes.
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

    fun setRerouting(rerouting: Boolean) {
        if (disposed) return

        if (rerouting) {
            invalidateRoadShieldRequest()
        }

        view.post {
            if (disposed) return@post

            if (rerouting) {
                view.animate().cancel()
                view.alpha = 0f
                view.visibility = View.GONE
                reroutingView.text = "Rerouting…"
                reroutingView.alpha = 1f
                reroutingView.visibility = View.VISIBLE
                reroutingView.bringToFront()
            } else {
                reroutingView.animate()
                    .alpha(0f)
                    .setDuration(BANNER_FADE_DURATION_MS)
                    .withEndAction {
                        if (!disposed) {
                            reroutingView.visibility = View.GONE
                            reroutingView.alpha = 1f
                        }
                    }
                    .start()
            }
        }
    }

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

    private fun isRoadShieldRequestCurrent(
        requestGeneration: Long,
    ): Boolean {
        return synchronized(roadShieldStateLock) {
            !disposed &&
                requestGeneration == roadShieldRequestGeneration
        }
    }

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
            reroutingView.visibility = View.GONE
            if (disposed) return@post

            renderCurrentRoadShields = null

            view.animate()
                .alpha(0f)
                .setDuration(BANNER_FADE_DURATION_MS)
                .withEndAction {
                    if (!disposed) {
                        view.visibility = View.GONE
                        view.alpha = 0f
                    }
                }
                .start()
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
            reroutingView.visibility = View.GONE
            view.visibility = View.GONE
        }
    }

    private companion object {
        const val BANNER_FADE_DURATION_MS = 180L
    }
}