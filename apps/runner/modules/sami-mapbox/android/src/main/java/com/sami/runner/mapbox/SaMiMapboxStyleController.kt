package com.sami.runner.mapbox

import com.mapbox.maps.MapView
import com.mapbox.bindgen.Value

/** Owns style changes and allows a bounded renderer retry after transient failures. */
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
     
     fun applyStandardStyleConfig(
    mapView: MapView,
    lightPreset: String,
    surface: String,
) {
    val safePreset = if (lightPreset == "night") "night" else "day"

    try {
        mapView.mapboxMap.getStyle { style ->
            try {
                style.setStyleImportConfigProperty(
                   "basemap",
                    "lightPreset",
                    Value.valueOf(safePreset),
                )

                style.setStyleImportConfigProperty(
                  "basemap",
                    "show3dObjects",
                    Value.valueOf(false),
                )

                // Preserve important navigation context.
style.setStyleImportConfigProperty(
    "basemap",
    "showRoadLabels",
    Value.valueOf(true),
)
// Enable detailed road geometry where the map zoom supports it.
style.setStyleImportConfigProperty(
    "basemap",
    "showHdRoads",
    Value.valueOf(true),
)

style.setStyleImportConfigProperty(
    "basemap",
    "showPlaceLabels",
    Value.valueOf(true),
)

style.setStyleImportConfigProperty(
    "basemap",
    "showTransitLabels",
    Value.valueOf(true),
)

// Keep useful POIs visible, but reduce visual clutter.
style.setStyleImportConfigProperty(
    "basemap",
    "showPointOfInterestLabels",
    Value.valueOf(true),
)

style.setStyleImportConfigProperty(
    "basemap",
    "densityPointOfInterestLabels",
    Value.valueOf(2.0),
)

                diagnostics.info(
                    code = "standard_style_config_applied",
                    message = "Applied Standard basemap preset=$safePreset; 3D objects disabled.",
                    surface = surface,
                )
            } catch (error: Exception) {
                diagnostics.error(
                    code = "standard_style_config_failed",
                    message = error.message
                        ?: "Could not configure the Mapbox Standard basemap.",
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

    /** Force a retry for the currently requested style after a Mapbox load error. */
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
                    message = "Mapbox style callback completed for $styleUri",
                    surface = surface,
                )
            }
        } catch (error: Exception) {
            diagnostics.error(
                code = "style_change_exception",
                message = error.message ?: "Mapbox could not change the map style.",
                surface = surface,
            )
        }
    }
}
