$ErrorActionPreference = 'Stop'

$repoRoot = (& git rev-parse --show-toplevel 2>$null).Trim()
if (-not $repoRoot) {
    throw 'Run this script from inside the SaMi repository.'
}

$relativePath = 'apps/runner/modules/sami-mapbox/android/src/main/java/com/sami/runner/mapbox/SaMiRouteGuidanceController.kt'
$targetPath = Join-Path $repoRoot ($relativePath -replace '/', [IO.Path]::DirectorySeparatorChar)
if (-not (Test-Path -LiteralPath $targetPath)) {
    throw "Target file not found: $targetPath"
}

function Replace-Once {
    param(
        [string]$Text,
        [string]$Old,
        [string]$New,
        [string]$Label
    )
    $count = ([regex]::Matches($Text, [regex]::Escape($Old))).Count
    if ($count -ne 1) {
        throw "Expected exactly one match for '$Label'; found $count. No file was written."
    }
    return $Text.Replace($Old, $New)
}

function Replace-Section {
    param(
        [string]$Text,
        [string]$StartMarker,
        [string]$EndMarker,
        [string]$Replacement,
        [string]$Label
    )
    $start = $Text.IndexOf($StartMarker, [StringComparison]::Ordinal)
    if ($start -lt 0) { throw "Start marker not found for '$Label'. No file was written." }
    $end = $Text.IndexOf($EndMarker, $start + $StartMarker.Length, [StringComparison]::Ordinal)
    if ($end -lt 0) { throw "End marker not found for '$Label'. No file was written." }
    return $Text.Substring(0, $start) + $Replacement + $Text.Substring($end)
}

# Start from the checked-out HEAD version so the malformed intermediate edits
# are replaced in one operation while all unrelated controller code is kept.
$source = (& git -C $repoRoot show "HEAD:$relativePath" | Out-String)
if ($LASTEXITCODE -ne 0 -or -not $source) {
    throw "Could not read HEAD:$relativePath. No file was written."
}
$source = $source -replace "`r`n", "`n"

$fieldsReplacement = @'
    private var latestRoutes: List<NavigationRoute> = emptyList()

    // Tracks the primary SDK route independently of traffic refreshes.
    private var activeNavigationRouteId: String? = null

    // Rejects progress-render callbacks that belong to older updates.
    private var routeProgressRenderGeneration = 0L

    // Rejects route-draw callbacks that belong to older route requests.
    private var routeDrawGeneration = 0L
'@
$source = Replace-Once -Text $source `
    -Old '    private var latestRoutes: List<NavigationRoute> = emptyList()' `
    -New $fieldsReplacement `
    -Label 'route generation fields'

$routesObserver = @'
    private val routesObserver = object : RoutesObserver {
        override fun onRoutesChanged(result: RoutesUpdatedResult) {
            if (disposed) return

            val routes = result.navigationRoutes
            val nextPrimaryRouteId = routes.firstOrNull()?.id

            // Only invalidate maneuver arrows when the primary route
            // identity actually changes. Traffic annotation refreshes
            // must not interrupt guidance.
            if (nextPrimaryRouteId != activeNavigationRouteId) {
                activeNavigationRouteId = nextPrimaryRouteId
                routeProgressRenderGeneration += 1L

                if (nextPrimaryRouteId != null) {
                    val clearGeneration = routeProgressRenderGeneration
                    val clearArrows = routeArrowApi.clearArrows()

                    mapView.post {
                        if (
                            disposed ||
                            clearGeneration != routeProgressRenderGeneration
                        ) {
                            return@post
                        }

                        mapView.mapboxMap.style?.let { style ->
                            routeArrowView.render(style, clearArrows)
                        }
                    }
                }
            }

            if (routes.isEmpty()) {
                latestRoutes = emptyList()
                resetOffRouteState()
                activeRouteGeometry = null
                clearLegCaches()
                routeActive = false
                arrivalEmitted = false
                clearRenderedRoute()

                emitRouteEvent(
                    status = if (destination == null) {
                        "idle"
                    } else {
                        "waiting_for_location"
                    }
                )
                return
            }

            val previousGeometry = activeRouteGeometry?.encodedGeometry

            latestRoutes = routes
            activeRouteGeometry = routeGeometryFor(routes.firstOrNull())

            // Reset progress assessment when the selected route geometry changes.
            if (previousGeometry != activeRouteGeometry?.encodedGeometry) {
                resetOffRouteState()
            }

            routeActive = true
            // Fresh route = new arrival opportunity.
            arrivalEmitted = false
            populateLegCaches(routes.firstOrNull()?.directionsRoute)
            renderRoutes(routes)
            emitRouteEvent(status = "active")
        }
    }

'@
$source = Replace-Section -Text $source `
    -StartMarker '    private val routesObserver = object : RoutesObserver {' `
    -EndMarker "    /* ------------------------------------------------------------------ */`n    /* ROUTE PROGRESS" `
    -Replacement $routesObserver `
    -Label 'routes observer'

$progressStartMarker = '    private val routeProgressObserver = RouteProgressObserver { progress ->'
$progressStart = $source.IndexOf($progressStartMarker, [StringComparison]::Ordinal)
$currentStepMarker = 'val currentStepProgress ='
$currentStepStart = if ($progressStart -ge 0) { $source.IndexOf($currentStepMarker, $progressStart, [StringComparison]::Ordinal) } else { -1 }
if ($progressStart -lt 0 -or $currentStepStart -lt 0) {
    throw 'Could not locate the route-progress observer boundaries. No file was written.'
}
$progressPrefix = @'
    private val routeProgressObserver = RouteProgressObserver { progress ->
        if (disposed) return@RouteProgressObserver

        // Ignore progress belonging to a route that is no longer primary.
        if (progress.navigationRoute.id != activeNavigationRouteId) {
            return@RouteProgressObserver
        }

        routeProgressRenderGeneration += 1L
        val progressGeneration = routeProgressRenderGeneration
        val routeDrawGenerationAtProgress = routeDrawGeneration

        // Calculate the upcoming maneuver arrow independently of route-line
        // calculation so its visual update is not delayed by that callback.
        val maneuverArrowUpdate =
            routeArrowApi.addUpcomingManeuverArrow(progress)

        mapView.post {
            if (
                disposed ||
                progressGeneration != routeProgressRenderGeneration ||
                routeDrawGenerationAtProgress != routeDrawGeneration
            ) {
                return@post
            }

            mapView.mapboxMap.style?.let { style ->
                routeArrowView.renderManeuverUpdate(
                    style,
                    maneuverArrowUpdate,
                )
            }
        }

        // Update the vanishing route line using the latest progress.
        routeLineApi.updateWithRouteProgress(progress) { update ->
            mapView.post {
                if (
                    disposed ||
                    progressGeneration != routeProgressRenderGeneration ||
                    routeDrawGenerationAtProgress != routeDrawGeneration
                ) {
                    return@post
                }

                mapView.mapboxMap.style?.let { style ->
                    routeLineView.renderRouteLineUpdate(style, update)
                    routeLineView.showTraffic(style)
                }
            }
        }

        val currentStepProgress =
'@
$source = $source.Substring(0, $progressStart) + $progressPrefix + $source.Substring($currentStepStart + $currentStepMarker.Length)

$attachReplacement = @'
        val existingRoutes = mapboxNavigation.getNavigationRoutes()
        activeNavigationRouteId = existingRoutes.firstOrNull()?.id
'@
$source = Replace-Once -Text $source `
    -Old '        val existingRoutes = mapboxNavigation.getNavigationRoutes()' `
    -New $attachReplacement `
    -Label 'attach route identity'

$renderRoutes = @'
    private fun renderRoutes(routes: List<NavigationRoute>) {
        val currentNavigation = navigation ?: return
        if (disposed || routes.isEmpty()) return

        val renderGeneration = ++routeDrawGeneration
        val alternativesMetadata = currentNavigation.getAlternativeMetadataFor(routes)

        routeLineApi.setNavigationRoutes(routes, alternativesMetadata) { drawData ->
            mapView.post {
                if (
                    disposed ||
                    renderGeneration != routeDrawGeneration
                ) {
                    return@post
                }

                mapView.mapboxMap.style?.let { style ->
                    routeLineView.renderRouteDrawData(style, drawData)
                    routeLineView.showTraffic(style)
                }

                // Only fit the preview in free mode. In follow or
                // navigation mode the location controller owns the
                // camera and this must not override it.
                if (
                    cameraMode == "free" &&
                    !navigationActive &&
                    !previewCameraFitted
                ) {
                    fitPreviewCamera(routes.first())
                }
            }
        }
    }

'@
$source = Replace-Section -Text $source `
    -StartMarker '    private fun renderRoutes(routes: List<NavigationRoute>) {' `
    -EndMarker "    /* ------------------------------------------------------------------ */`n    /* LEG CACHE HELPERS" `
    -Replacement $renderRoutes `
    -Label 'route drawing'

$clearRenderedRoute = @'
    private fun clearRenderedRoute() {
        if (disposed) return

        routeDrawGeneration += 1L
        routeProgressRenderGeneration += 1L

        val clearGeneration = routeDrawGeneration
        val clearArrows = routeArrowApi.clearArrows()

        routeLineApi.clearRouteLine { clearData ->
            mapView.post {
                if (
                    disposed ||
                    clearGeneration != routeDrawGeneration
                ) {
                    return@post
                }

                mapView.mapboxMap.style?.let { style ->
                    routeLineView.renderClearRouteLineValue(style, clearData)
                    routeArrowView.render(style, clearArrows)
                }
            }
        }
    }

'@
$source = Replace-Section -Text $source `
    -StartMarker '    private fun clearRenderedRoute() {' `
    -EndMarker "    /* ------------------------------------------------------------------ */`n    /* ROUTE REQUEST" `
    -Replacement $clearRenderedRoute `
    -Label 'route clearing'

$detachReplacement = @'
        observersRegistered = false
        navigation = null
        activeNavigationRouteId = null
        routeProgressRenderGeneration += 1L
        routeDrawGeneration += 1L
'@
$source = Replace-Once -Text $source `
    -Old "        observersRegistered = false`n        navigation = null" `
    -New $detachReplacement `
    -Label 'detach generation invalidation'

# Structural checks run before writing. If any check fails, the current file
# remains untouched and the script stops with a clear error.
foreach ($name in @('activeNavigationRouteId', 'routeProgressRenderGeneration', 'routeDrawGeneration')) {
    $count = ([regex]::Matches($source, "private var $name")).Count
    if ($count -ne 1) {
        throw "Structural check failed: expected one '$name' declaration, found $count. No file was written."
    }
}
if (([regex]::Matches($source, 'routeDrawGenerationAtProgress != routeDrawGeneration')).Count -ne 2) {
    throw 'Expected both route-progress callbacks to have the route-draw generation guard. No file was written.'
}
if (-not $source.Contains('fitPreviewCamera(routes.first())')) {
    throw 'Preview camera fitting was not preserved. No file was written.'
}

$backupPath = "$targetPath.pre-stage4-backup"
Copy-Item -LiteralPath $targetPath -Destination $backupPath -Force
$source = $source.TrimEnd([char[]]@([char]13, [char]10)) + [Environment]::NewLine
Set-Content -LiteralPath $targetPath -Value $source -Encoding utf8 -NoNewline

Write-Host 'Rebuilt the complete SaMiRouteGuidanceController.kt from the checked-out HEAD source.' -ForegroundColor Green
Write-Host 'Included route identity tracking and stale route/progress callback guards.' -ForegroundColor Green
Write-Host 'Restored and retained the existing preview-camera fitting behaviour.' -ForegroundColor Green
Write-Host "Backup saved to: $backupPath"
Write-Host "Updated file: $targetPath"
