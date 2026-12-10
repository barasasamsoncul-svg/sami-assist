
package com.sami.runner.mapbox

import android.content.Context
import android.graphics.Color
import android.view.View
import android.widget.TextView
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView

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
import com.mapbox.navigation.ui.components.maneuver.view.MapboxUpcomingManeuverAdapter

@OptIn(ExperimentalPreviewMapboxNavigationAPI::class)
internal class SaMiManeuverGuidanceController(
    context: Context,
    val view: MapboxManeuverView,
    val upcomingView: RecyclerView,
    val upcomingStatusView: TextView,
    val reroutingView: TextView,
) {

    private val formatterOptions =
        DistanceFormatterOptions.Builder(
            context.applicationContext,
        ).build()

    private val maneuverApi = MapboxManeuverApi(
        MapboxDistanceFormatter(formatterOptions),
    )

    private val upcomingAdapter =
        MapboxUpcomingManeuverAdapter(context)

    private val roadShieldStateLock = Any()
    private var lastRoadShieldRequestKey: String? = null
    private var roadShieldRequestGeneration = 0L

    @Volatile
    private var disposed = false

    private var renderCurrentRoadShields: (() -> Unit)? = null

    init {

val maneuverViewOptions =
    ManeuverViewOptions.Builder()
        .maneuverBackgroundColor(android.R.color.black)
        .subManeuverBackgroundColor(android.R.color.black)
        .upcomingManeuverBackgroundColor(android.R.color.black)
        .turnIconManeuver(R.style.SaMiManeuverTurnIcon)
        .laneGuidanceTurnIconManeuver(
            R.style.SaMiManeuverTurnIcon,
        )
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
        .build()

view.updateManeuverViewOptions(maneuverViewOptions)

// Keep the main banner dedicated to the current maneuver.
// Lane guidance remains enabled.
view.upcomingManeuverRenderingEnabled = false

val upcomingManeuverViewOptions =
    ManeuverViewOptions.Builder()
        .maneuverBackgroundColor(android.R.color.black)
        .subManeuverBackgroundColor(android.R.color.black)
        .upcomingManeuverBackgroundColor(android.R.color.black)
        .turnIconManeuver(R.style.SaMiManeuverTurnIcon)
        .laneGuidanceTurnIconManeuver(
            R.style.SaMiManeuverTurnIcon,
        )
        .primaryManeuverOptions(
            ManeuverPrimaryOptions.Builder()
                .textAppearance(
                    R.style.SaMiUpcomingManeuverPrimaryText,
                )
                .build(),
        )
        .secondaryManeuverOptions(
            ManeuverSecondaryOptions.Builder()
                .textAppearance(
                    R.style.SaMiUpcomingManeuverSecondaryText,
                )
                .build(),
        )
        .subManeuverOptions(
            ManeuverSubOptions.Builder()
                .textAppearance(
                    R.style.SaMiUpcomingManeuverPrimaryText,
                )
                .build(),
        )
        .stepDistanceTextAppearance(
            R.style.SaMiUpcomingManeuverDistanceText,
        )
        .build()

upcomingAdapter.updateManeuverViewOptions(
    upcomingManeuverViewOptions,
)


        upcomingView.apply {
            layoutManager = LinearLayoutManager(
                context,
                RecyclerView.VERTICAL,
                false,
            )
            adapter = upcomingAdapter
            isNestedScrollingEnabled = false
            overScrollMode = View.OVER_SCROLL_NEVER
            itemAnimator = null
            setBackgroundColor(Color.BLACK)
            visibility = View.GONE
        }

        view.visibility = View.GONE
        reroutingView.visibility = View.GONE
    }

 
fun update(progress: RouteProgress) {
    if (disposed) return

    val hasReachedFinalDestination =
        progress.currentState == RouteProgressState.COMPLETE &&
            progress.remainingWaypoints <= 0

    if (hasReachedFinalDestination) {
        hide()
        return
    }

    if (progress.currentState == RouteProgressState.OFF_ROUTE) {
        setRerouting(true)
        
        return
    }

    val result = maneuverApi.getManeuvers(progress)

    result.fold(
        { _ ->
            // A transient Maneuver API error is not proof that the
            // current instructions are invalid.
            //
            // Preserve the last valid current and upcoming instructions.
            // Route changes and rerouting handle their own invalidation.
            Unit
        },
        { maneuvers ->
            if (maneuvers.isEmpty()) {
                // An empty response while tracking is not sufficient
                // evidence that the destination has been reached.
                // Preserve the last valid instruction until a valid
                // replacement or final-destination state arrives.
                Unit
            } else {
                val requestKey = roadShieldRequestKey(progress)
                val requestGeneration =
                    beginRoadShieldRequest(requestKey)

                view.post {
                    if (disposed) return@post

                    if (requestGeneration != null) {
                        renderCurrentRoadShields = null

                        // Discard shields belonging to the previous
                        // route step before rendering the new preview.
                        upcomingAdapter.updateShields(emptySet())
// First item is current. Second item is the next turn.
val nextManeuver = maneuvers.drop(1).take(1)

upcomingAdapter.addUpcomingManeuvers(nextManeuver)

if (nextManeuver.isEmpty()) {
    // There is no further turn instruction, but navigation
    // has not confirmed arrival. Keep the secondary banner.
    upcomingView.visibility = View.GONE
    upcomingStatusView.visibility = View.GONE

    upcomingStatusView.text = "Continue to destination"
    upcomingStatusView.visibility = View.VISIBLE
} else {
    upcomingStatusView.visibility = View.GONE
    upcomingView.visibility = View.VISIBLE
}
                    // Refresh the main instruction on every progress
                    // update so its remaining distance stays current.
                    view.renderManeuvers(result)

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

                // Download shields only when the route/leg/step/
                // instruction key changes.
                requestGeneration?.let { generation ->
                    maneuverApi.getRoadShields(
                        "mapbox",
                        "standard",
                        maneuvers,
                        RouteShieldCallback { shields ->
                            if (
                                isRoadShieldRequestCurrent(generation)
                            ) {
                                view.post {
                                    if (
                                        !isRoadShieldRequestCurrent(
                                            generation,
                                        )
                                    ) {
                                        return@post
                                    }

                                    // The upcoming adapter accepts
                                    // Set<RouteShield>, while the
                                    // callback returns Expected results.
                                    val previewShields =
                                        shields.mapNotNull { expected ->
                                            expected.value?.shield
                                        }.toSet()

                                    upcomingAdapter.updateShields(
                                        previewShields,
                                    )

                                    // Preserve the original full shield
                                    // response for the main banner.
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

                // The previous route's preview is temporarily invalid.
                upcomingView.visibility = View.GONE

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
            upcomingView.visibility = View.GONE
            upcomingStatusView.visibility = View.GONE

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
            upcomingView.visibility = View.GONE
            upcomingStatusView.visibility = View.GONE
            reroutingView.visibility = View.GONE
            view.visibility = View.GONE
        }
    }

    private companion object {
        const val BANNER_FADE_DURATION_MS = 180L
    }
}
