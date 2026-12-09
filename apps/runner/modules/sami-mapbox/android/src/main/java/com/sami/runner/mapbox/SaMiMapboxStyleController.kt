
package com.sami.runner.mapbox

import com.mapbox.maps.MapView
import com.mapbox.bindgen.Value

/**
 * Owns Mapbox style changes and bounded renderer retries.
 *
 * The Standard basemap uses a light, faded 2D presentation for
 * navigation. Route geometry, camera state and compass ownership
 * remain outside this controller.
 */
internal class SaMiMapboxStyleController(
    private val diagnostics: SaMiMapboxDiagnostics,
) {
    private var requestedStyleUri: String? = null

    fun recordInitialStyle(styleUri: String) {
        requestedStyleUri = styleUri
    }

    fun applyStyle(
        mapView: MapView,
        styleUri: String,
        surface: String,
        beforeLoad: () -> Unit,
    ) {
        if (styleUri == requestedStyleUri) return

        requestedStyleUri = styleUri
        loadStyle(mapView, styleUri, surface, beforeLoad)
    }

    /**
     * Applies SaMi's Google Maps-inspired Standard basemap configuration.
     *
     * Preserve the normal road palette, road hierarchy, place labels and
     * transit context. The route line supplies navigation emphasis; 3D
     * buildings, trees, landmarks and other extrusions remain disabled.
     */
    fun applyStandardStyleConfig(
        mapView: MapView,
        lightPreset: String,
        surface: String,
    ) {
        val safePreset =
            if (lightPreset == "night") "night" else "day"

        try {
            mapView.mapboxMap.getStyle { style ->
                try {
                    val importId = "basemap"

                    // Light daytime appearance, with a muted basemap.
                    style.setStyleImportConfigProperty(
                        importId,
                        "lightPreset",
                        Value.valueOf(safePreset),
                    )

                    style.setStyleImportConfigProperty(
                        importId,
                        "theme",
                        Value.valueOf("default"),
                    )

                    // Keep the road network readable for navigation.
                    style.setStyleImportConfigProperty(
                        importId,
                        "showRoadLabels",
                        Value.valueOf(true),
                    )

                    style.setStyleImportConfigProperty(
                        importId,
                        "showPlaceLabels",
                        Value.valueOf(true),
                    )

                    // Avoid excessive lane-level and elevated-road detail.
                    style.setStyleImportConfigProperty(
                        importId,
                        "showHdRoads",
                        Value.valueOf(true),
                    )

                    // Keep useful POIs, but use the lowest supported density.
                    style.setStyleImportConfigProperty(
                        importId,
                        "showPointOfInterestLabels",
                        Value.valueOf(true),
                    )

                    style.setStyleImportConfigProperty(
                        importId,
                        "densityPointOfInterestLabels",
                        Value.valueOf(1.0),
                    )

                    // Remove nonessential visual clutter.
                    style.setStyleImportConfigProperty(
                        importId,
                        "showTransitLabels",
                        Value.valueOf(true),
                    )

                    style.setStyleImportConfigProperty(
                        importId,
                        "showLandmarkIcons",
                        Value.valueOf(false),
                    )

                    style.setStyleImportConfigProperty(
                        importId,
                        "showLandmarkIconLabels",
                        Value.valueOf(false),
                    )

                    style.setStyleImportConfigProperty(
                        importId,
                        "showAdminBoundaries",
                        Value.valueOf(false),
                    )

                    // Preserve pedestrian paths for relevant runner routes.
                    style.setStyleImportConfigProperty(
                        importId,
                        "showPedestrianRoads",
                        Value.valueOf(true),
                    )

                    // Flat basemap: no 3D buildings, trees or landmarks.
                    style.setStyleImportConfigProperty(
                        importId,
                        "show3dObjects",
                        Value.valueOf(false),
                    )

                    style.setStyleImportConfigProperty(
                        importId,
                        "show3dBuildings",
                        Value.valueOf(false),
                    )

                    style.setStyleImportConfigProperty(
                        importId,
                        "show3dLandmarks",
                        Value.valueOf(false),
                    )

                    style.setStyleImportConfigProperty(
                        importId,
                        "show3dTrees",
                        Value.valueOf(false),
                    )

                    diagnostics.info(
                        code = "standard_style_config_applied",
                        message =
                            "Applied full-colour Standard road styling with useful road and transit detail; 3D objects disabled.",
                        surface = surface,
                    )
                } catch (error: Exception) {
                    diagnostics.error(
                        code = "standard_style_config_failed",
                        message = error.message
                            ?: "Could not configure the Standard basemap.",
                        surface = surface,
                    )
                }
            }
        } catch (error: Exception) {
            diagnostics.error(
                code = "standard_style_access_failed",
                message = error.message
                    ?: "Could not access the loaded Mapbox Standard style.",
                surface = surface,
            )
        }
    }

    /**
     * Force a retry for the currently requested style after
     * a Mapbox loading error.
     */
    fun retryStyle(
        mapView: MapView,
        styleUri: String,
        surface: String,
        beforeLoad: () -> Unit,
    ) {
        requestedStyleUri = null
        applyStyle(mapView, styleUri, surface, beforeLoad)
    }

    private fun loadStyle(
        mapView: MapView,
        styleUri: String,
        surface: String,
        beforeLoad: () -> Unit,
    ) {
        beforeLoad()

        diagnostics.info(
            code = "style_change_requested",
            message = "Requesting Mapbox style $styleUri",
            surface = surface,
        )

        try {
            mapView.mapboxMap.loadStyle(styleUri) {
                diagnostics.info(
                    code = "style_load_callback",
                    message =
                        "Mapbox style callback completed for $styleUri",
                    surface = surface,
                )
            }
        } catch (error: Exception) {
            diagnostics.error(
                code = "style_change_exception",
                message = error.message
                    ?: "Mapbox could not change the map style.",
                surface = surface,
            )
        }
    }
}
