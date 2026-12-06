package com.sami.runner.mapbox

import android.content.Context
import android.view.View

import com.mapbox.navigation.base.ExperimentalPreviewMapboxNavigationAPI
import com.mapbox.navigation.base.formatter.DistanceFormatterOptions
import com.mapbox.navigation.core.formatter.MapboxDistanceFormatter
import com.mapbox.navigation.base.trip.model.RouteProgress
import com.mapbox.navigation.tripdata.maneuver.api.MapboxManeuverApi
import com.mapbox.navigation.ui.components.maneuver.view.MapboxManeuverView

/**
 * Owns SaMi's native Mapbox maneuver guidance component.
 *
 * Responsibilities:
 * - Generate maneuver instructions from Navigation SDK progress.
 * - Render official maneuver icons and lane guidance.
 * - Display primary, secondary and upcoming maneuvers.
 * - Keep the view hidden until valid maneuver data is available.
 *
 * Rendering is integrated separately from route arrows and camera control.
 */
@OptIn(ExperimentalPreviewMapboxNavigationAPI::class)
internal class SaMiManeuverGuidanceController(
    context: Context,
) {
    private val formatterOptions =
        DistanceFormatterOptions.Builder(
            context.applicationContext,
        ).build()

    private val maneuverApi = MapboxManeuverApi(
        MapboxDistanceFormatter(formatterOptions),
    )

    val view = MapboxManeuverView(context).apply {
        visibility = View.GONE
    }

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
                    view.post {
                        view.renderManeuvers(result)
                        view.visibility = View.VISIBLE
                    }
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