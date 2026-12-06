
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
 * - Render official maneuver icons and lane guidance.
 * - Display primary, secondary and upcoming maneuvers.
 * - Retrieve and render Mapbox road shields.
 * - Keep the view hidden until valid maneuver data is available.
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

    /**
     * Render road shields when Mapbox returns them.
     */
    private val roadShieldCallback = RouteShieldCallback { shields ->
        view.post {
            view.renderManeuverWith(shields)
        }
    }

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
     * Update maneuver instructions and request road shields.
     */
    fun update(progress: RouteProgress) {
        val result = maneuverApi.getManeuvers(progress)

        result.fold(
            { _ ->
                view.post {
                    view.visibility = View.GONE
                }
            },
            { maneuvers ->
                if (maneuvers.isEmpty()) {
                    view.post {
                        view.visibility = View.GONE
                    }
                } else {
                    // Render maneuver instructions immediately.
                    view.post {
                        view.renderManeuvers(result)
                        view.visibility = View.VISIBLE
                    }

                    // Request Mapbox-designed shields.
                    // Mapbox falls back to legacy shields when available.
                    maneuverApi.getRoadShields(
                        "mapbox",
                        "standard",
                        maneuvers,
                        roadShieldCallback,
                    )
                }
            },
        )
    }

    fun hide() {
        view.post {
            view.visibility = View.GONE
        }
    }

    fun dispose() {
        maneuverApi.cancel()

        view.post {
            view.visibility = View.GONE
        }
    }
}
