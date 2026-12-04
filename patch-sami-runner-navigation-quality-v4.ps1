$ErrorActionPreference = 'Stop'

$repoRoot = (Get-Location).Path
$requiredPaths = @(
    'apps/runner/modules/sami-mapbox/android/src/main/java/com/sami/runner/mapbox/SaMiMapboxLocationController.kt',
    'apps/runner/modules/sami-mapbox/android/src/main/java/com/sami/runner/mapbox/SaMiMapboxRenderer.kt',
    'apps/runner/modules/sami-mapbox/android/src/main/java/com/sami/runner/mapbox/SaMiRouteGuidanceController.kt'
)

foreach ($relativePath in $requiredPaths) {
    $fullPath = Join-Path $repoRoot $relativePath
    if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
        throw "Required SaMi Runner source file not found: $relativePath`nRun this script from the repository root: C:\dev\sami-assist-web"
    }
}

function Replace-Once {
    param(
        [Parameter(Mandatory = $true)][string]$Content,
        [Parameter(Mandatory = $true)][string]$Old,
        [Parameter(Mandatory = $true)][string]$New,
        [Parameter(Mandatory = $true)][string]$Label
    )

    $count = ([regex]::Matches($Content, [regex]::Escape($Old))).Count
    if ($count -ne 1) {
        throw "Patch anchor '$Label' expected exactly once, found $count. No source files have been written."
    }
    return $Content.Replace($Old, $New)
}

$original = @{}
$working = @{}
$newline = @{}
foreach ($relativePath in $requiredPaths) {
    $fullPath = Join-Path $repoRoot $relativePath
    $raw = [System.IO.File]::ReadAllText($fullPath)
    $original[$relativePath] = $raw
    $newline[$relativePath] = if ($raw.Contains("`r`n")) { "`r`n" } else { "`n" }
    $working[$relativePath] = $raw.Replace("`r`n", "`n").Replace("`r", "`n")
}

# -----------------------------------------------------------------------------
# 1) Navigation camera: use Mapbox's enhanced, road-matched location as the
#    marker/camera anchor; increase zoom detail and damp GPS-driven camera jitter.
# -----------------------------------------------------------------------------
$locationPath = $requiredPaths[0]
$c = $working[$locationPath]

$old = @'
    private var lastCameraLatitude: Double? = null
    private var lastCameraLongitude: Double? = null
    private var lastCameraUpdateAt = 0L
'@
$new = @'
    private data class MatchedLocationFix(
        val latitude: Double,
        val longitude: Double,
        val bearing: Double?,
        val receivedAtMillis: Long,
    )

    private var latestConfig: SaMiMapboxConfig? = null
    private var matchedLocationFix: MatchedLocationFix? = null

    private var lastCameraLatitude: Double? = null
    private var lastCameraLongitude: Double? = null
    private var lastCameraUpdateAt = 0L
'@
$c = Replace-Once $c $old $new 'location controller matched-fix state'

$old = @'
    fun update(config: SaMiMapboxConfig) {
        val enabled =
            config.showUserLocation && config.hasUserLocation
'@
$new = @'
    fun update(config: SaMiMapboxConfig) {
        latestConfig = config
        val navigationSessionActive =
            config.navigationActive || config.cameraMode == "navigation"
        val matchedLocation = matchedLocationFix?.takeIf {
            navigationSessionActive &&
                System.currentTimeMillis() - it.receivedAtMillis <= MATCHED_LOCATION_MAX_AGE_MS
        }

        val enabled =
            config.showUserLocation && config.hasUserLocation
'@
$c = Replace-Once $c $old $new 'location controller update header'

$old = @'
        val latitude = config.userLatitude
        val longitude = config.userLongitude
'@
$new = @'
        val latitude = matchedLocation?.latitude ?: config.userLatitude
        val longitude = matchedLocation?.longitude ?: config.userLongitude
'@
$c = Replace-Once $c $old $new 'use map-matched coordinates for puck and camera'

$old = @'
        val gpsCourse = if (
            config.hasUserBearing &&
            config.userBearing.isFinite() &&
            config.userBearing >= 0.0 &&
            config.userBearing < 360.0
        ) {
            normalizeBearing(config.userBearing)
        } else {
            null
        }
'@
$new = @'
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
'@
$c = Replace-Once $c $old $new 'prefer matched course when available'

$old = @'
    /**
     * Returns a compass heading only when:
'@
$new = @'
    /**
     * Receives the Navigation SDK's enhanced position, which is snapped to
     * the active route or the road network when Mapbox can confidently match it.
     * SaMi Location remains the only hardware location source.
     */
    fun updateMatchedLocation(
        latitude: Double,
        longitude: Double,
        bearing: Double?,
    ) {
        if (!latitude.isFinite() || latitude !in -90.0..90.0) return
        if (!longitude.isFinite() || longitude !in -180.0..180.0) return

        val config = latestConfig ?: return
        if (!config.navigationActive && config.cameraMode != "navigation") return

        val safeBearing = bearing?.takeIf {
            it.isFinite() && it >= 0.0 && it < 360.0
        }

        matchedLocationFix = MatchedLocationFix(
            latitude = latitude,
            longitude = longitude,
            bearing = safeBearing,
            receivedAtMillis = System.currentTimeMillis(),
        )

        // Re-run the normal camera path using the matched fix. This preserves
        // all existing screen/lifecycle gates and keeps the puck and camera aligned.
        update(config)
    }

    /**
     * Returns a compass heading only when:
'@
$c = Replace-Once $c $old $new 'matched location entry point'

$old = @'
        lastCameraLatitude = null
        lastCameraLongitude = null
        lastCameraUpdateAt = 0L
        lastCameraMode = null
'@
$new = @'
        latestConfig = null
        matchedLocationFix = null
        lastCameraLatitude = null
        lastCameraLongitude = null
        lastCameraUpdateAt = 0L
        lastCameraMode = null
'@
$c = Replace-Once $c $old $new 'clear matched location on dispose'

$old = @'
    private fun navigationZoom(
        speedMetersPerSecond: Double,
    ): Double {
        return when {
            speedMetersPerSecond < 2.5 -> 16.3
            speedMetersPerSecond < 7.0 -> 16.0
            speedMetersPerSecond < 13.0 -> 15.7
            speedMetersPerSecond < 22.0 -> 15.4
            else -> 15.1
        }
    }
'@
$new = @'
    private fun navigationZoom(
        speedMetersPerSecond: Double,
    ): Double {
        // Keep the runner close enough to read intersections and road labels.
        // Gradually widen the view as speed rises, like a turn-by-turn map.
        return when {
            speedMetersPerSecond < 2.5 -> 17.2
            speedMetersPerSecond < 7.0 -> 16.8
            speedMetersPerSecond < 13.0 -> 16.3
            speedMetersPerSecond < 22.0 -> 15.9
            else -> 15.5
        }
    }
'@
$c = Replace-Once $c $old $new 'navigation zoom profile'

$old = @'
        const val MIN_CAMERA_MOVEMENT_METERS = 1.5
        const val MIN_CAMERA_UPDATE_INTERVAL_MS = 350L

        // GPS course is trusted only above this speed.
        const val MIN_HEADING_SPEED_METERS_PER_SECOND = 1.0

        const val MIN_HEADING_CHANGE_DEGREES = 3.0
'@
$new = @'
        const val MIN_CAMERA_MOVEMENT_METERS = 3.5
        const val MIN_CAMERA_UPDATE_INTERVAL_MS = 750L

        // Ignore low-speed GPS course jitter; the matched point and fresh
        // calibrated compass provide the fallback when moving slowly.
        const val MIN_HEADING_SPEED_METERS_PER_SECOND = 1.5

        const val MIN_HEADING_CHANGE_DEGREES = 8.0
'@
$c = Replace-Once $c $old $new 'camera jitter thresholds'

$old = @'
        const val MAX_COMPASS_AGE_MS = 2_500L
'@
$new = @'
        const val MAX_COMPASS_AGE_MS = 2_500L
        const val MATCHED_LOCATION_MAX_AGE_MS = 2_500L
'@
$c = Replace-Once $c $old $new 'matched fix freshness window'

$old = @'
        const val FOLLOW_ANIMATION_MS = 400L
'@
$new = @'
        const val FOLLOW_ANIMATION_MS = 700L
'@
$c = Replace-Once $c $old $new 'camera easing duration'

$old = @'
        const val NAVIGATION_TOP_LOOKAHEAD_RATIO = 0.66
        const val NAVIGATION_BOTTOM_SAFE_RATIO = 0.04
'@
$new = @'
        // Keep the runner in the lower third, with a clear forward view.
        const val NAVIGATION_TOP_LOOKAHEAD_RATIO = 0.40
        const val NAVIGATION_BOTTOM_SAFE_RATIO = 0.04
'@
$c = Replace-Once $c $old $new 'navigation viewport framing'
$working[$locationPath] = $c

# -----------------------------------------------------------------------------
# 2) Renderer: subscribe to enhanced location and move the built-in Mapbox
#    compass down below the Android status-bar icons.
# -----------------------------------------------------------------------------
$rendererPath = $requiredPaths[1]
$c = $working[$rendererPath]

$old = @'
import com.mapbox.common.MapboxOptions
import com.mapbox.common.location.DeviceLocationProviderFactory
'@
$new = @'
import com.mapbox.common.MapboxOptions
import com.mapbox.common.location.DeviceLocationProviderFactory
import com.mapbox.common.location.Location
'@
$c = Replace-Once $c $old $new 'renderer common Location import'

$old = @'
import com.mapbox.navigation.core.MapboxNavigation
'@
$new = @'
import com.mapbox.navigation.core.MapboxNavigation
import com.mapbox.navigation.core.trip.session.LocationMatcherResult
import com.mapbox.navigation.core.trip.session.LocationObserver
'@
$c = Replace-Once $c $old $new 'renderer navigation location observer imports'

$old = @'
import com.mapbox.maps.plugin.attribution.attribution
import com.mapbox.maps.plugin.gestures.gestures
'@
$new = @'
import com.mapbox.maps.plugin.attribution.attribution
import com.mapbox.maps.plugin.compass.compass
import com.mapbox.maps.plugin.gestures.gestures
'@
$c = Replace-Once $c $old $new 'renderer compass plugin import'

$old = @'
    private val navigationObserver = object : MapboxNavigationObserver {
        override fun onAttached(mapboxNavigation: MapboxNavigation) {
            this@SaMiMapboxRenderer.mapboxNavigation = mapboxNavigation
            routeGuidanceController?.attach(mapboxNavigation)
            voiceGuidanceController.attach(mapboxNavigation)
            syncNavigationState()
        }
'@
$new = @'
    private val navigationLocationObserver = object : LocationObserver {
        override fun onNewRawLocation(rawLocation: Location) = Unit

        override fun onNewLocationMatcherResult(
            locationMatcherResult: LocationMatcherResult,
        ) {
            val enhanced = locationMatcherResult.enhancedLocation
            val point = Point.fromLngLat(enhanced.longitude, enhanced.latitude)

            locationController?.updateMatchedLocation(
                latitude = enhanced.latitude,
                longitude = enhanced.longitude,
                bearing = enhanced.bearing?.takeIf {
                    it.isFinite() && it >= 0.0 && it < 360.0
                },
            )
            routeGuidanceController?.updateMatchedLocation(point)
        }
    }

    private val navigationObserver = object : MapboxNavigationObserver {
        override fun onAttached(mapboxNavigation: MapboxNavigation) {
            this@SaMiMapboxRenderer.mapboxNavigation = mapboxNavigation
            routeGuidanceController?.attach(mapboxNavigation)
            voiceGuidanceController.attach(mapboxNavigation)
            mapboxNavigation.registerLocationObserver(navigationLocationObserver)
            syncNavigationState()
        }
'@
$c = Replace-Once $c $old $new 'register enhanced location observer'

$old = @'
            runCatching { mapboxNavigation.stopTripSession() }
            tripSessionStarted = false
            routeGuidanceController?.detach()
'@
$new = @'
            runCatching {
                mapboxNavigation.unregisterLocationObserver(navigationLocationObserver)
            }
            runCatching { mapboxNavigation.stopTripSession() }
            tripSessionStarted = false
            routeGuidanceController?.detach()
'@
$c = Replace-Once $c $old $new 'unregister enhanced location observer'

$old = @'
    private fun configureMapControls(nativeMapView: MapView) {
        SaMiMapboxCameraController.applyTwoDimensionalGesturePolicy(nativeMapView)
        nativeMapView.logo.enabled = true
        nativeMapView.attribution.enabled = true
    }
'@
$new = @'
    private fun configureMapControls(nativeMapView: MapView) {
        SaMiMapboxCameraController.applyTwoDimensionalGesturePolicy(nativeMapView)
        nativeMapView.logo.enabled = true
        nativeMapView.attribution.enabled = true

        // The MapView extends under the Android status bar. Move only the
        // built-in Mapbox compass below the system icons; do not move the
        // SaMi manoeuvre banner or the separate recenter control.
        val density = nativeMapView.resources.displayMetrics.density
            .takeIf { it.isFinite() && it > 0f } ?: 1f
        val statusBarResource = nativeMapView.resources.getIdentifier(
            "status_bar_height",
            "dimen",
            "android",
        )
        val statusBarHeightPx = if (statusBarResource > 0) {
            nativeMapView.resources.getDimensionPixelSize(statusBarResource).toFloat()
        } else {
            24f * density
        }
        nativeMapView.compass.updateSettings {
            marginTop = statusBarHeightPx + (14f * density)
        }
    }
'@
$c = Replace-Once $c $old $new 'Mapbox compass position below status bar'

$old = @'
                    if (generation != mapGeneration || disposed) return@post
                    onMapTap(
                        mapOf(
                            "latitude" to point.latitude(),
                            "longitude" to point.longitude(),
                        ),
                    )
'@
$new = @'
                    if (generation != mapGeneration || disposed) return@post
                    // If the tap is close to a displayed alternative route,
                    // make it the primary route before forwarding the map tap.
                    routeGuidanceController?.selectAlternativeRouteAt(point)
                    onMapTap(
                        mapOf(
                            "latitude" to point.latitude(),
                            "longitude" to point.longitude(),
                        ),
                    )
'@
$c = Replace-Once $c $old $new 'tap-to-select alternative route'
$working[$rendererPath] = $c

# -----------------------------------------------------------------------------
# 3) Route guidance: make the travelled segment truly disappear, keep all route
#    alternatives, choose the shortest available option by default, and let a
#    runner tap a visible alternative line to activate it.
# -----------------------------------------------------------------------------
$routePath = $requiredPaths[2]
$c = $working[$routePath]

$old = @'
import com.mapbox.navigation.base.trip.model.RouteProgressState
'@
$new = @'
import com.mapbox.navigation.base.trip.model.RouteProgressState
import kotlin.math.cos
import kotlin.math.sqrt
'@
$c = Replace-Once $c $old $new 'route geometry distance math imports'

$old = @'
                    .routeLineTraveledColor(Color.parseColor("#75B5FF"))
'@
$new = @'
                    // Fully hide the already-travelled segment. A blue
                    // travelled color leaves a visible trace behind the Runner.
                    .routeLineTraveledColor(Color.TRANSPARENT)
'@
$c = Replace-Once $c $old $new 'transparent travelled route line'

$old = @'
private var routePreviewMode = "default"
'@
$new = @'
private var routePreviewMode = "default"
private var manualRouteSelection = false
'@
$c = Replace-Once $c $old $new 'remember manual route choice'

$old = @'
    if (normalized != "default" && latestRoutes.size > 1) {
        val shortest = selectShortestRoute(latestRoutes)
        val currentNavigation = navigation

        if (shortest != null && currentNavigation != null) {
            currentNavigation.setNavigationRoutes(listOf(shortest))
        }
    }
'@
$new = @'
    if (
        normalized != "default" &&
        !manualRouteSelection &&
        latestRoutes.size > 1
    ) {
        navigation?.setNavigationRoutes(prioritizeShortestRoute(latestRoutes))
    }
'@
$c = Replace-Once $c $old $new 'keep alternative routes when selecting shortest primary'

$old = @'
destination = point
routingProfile = normalizedProfile
'@
$new = @'
destination = point
      routingProfile = normalizedProfile
      manualRouteSelection = false
'@
$c = Replace-Once $c $old $new 'reset user route choice for a new destination'

$old = @'
                    val routesToActivate =
    if (routePreviewMode == "incoming" || routePreviewMode == "pickup") {
        selectShortestRoute(routes)?.let(::listOf) ?: routes.take(1)
    } else {
        routes
    }

currentNavigation.setNavigationRoutes(routesToActivate)
'@
$new = @'
                    val routesToActivate =
                        if (
                            (routePreviewMode == "incoming" || routePreviewMode == "pickup") &&
                            !manualRouteSelection
                        ) {
                            prioritizeShortestRoute(routes)
                        } else {
                            routes
                        }

                    // Keep the selected shortest route first, but retain all
                    // Mapbox alternatives so the Runner can inspect and tap them.
                    currentNavigation.setNavigationRoutes(routesToActivate)
'@
$c = Replace-Once $c $old $new 'activate shortest route without discarding alternatives'

$old = @'
private fun selectShortestRoute(
    routes: List<NavigationRoute>,
): NavigationRoute? {
    if (routes.isEmpty()) return null

    return routes
        .filter { route ->
            val distance = route.directionsRoute.distance()
            distance != null && distance.isFinite() && distance > 0.0
        }
        .minWithOrNull(
            compareBy<NavigationRoute> {
                it.directionsRoute.distance() ?: Double.POSITIVE_INFINITY
            }.thenBy {
                it.directionsRoute.duration()
                    ?.takeIf { duration -> duration.isFinite() && duration >= 0.0 }
                    ?: Double.POSITIVE_INFINITY
            }
        )
        ?: routes.firstOrNull()
}
'@
$new = @'
private fun selectShortestRoute(
    routes: List<NavigationRoute>,
): NavigationRoute? {
    if (routes.isEmpty()) return null

    return routes
        .filter { route ->
            val distance = route.directionsRoute.distance()
            distance != null && distance.isFinite() && distance > 0.0
        }
        .minWithOrNull(
            compareBy<NavigationRoute> {
                it.directionsRoute.distance() ?: Double.POSITIVE_INFINITY
            }.thenBy {
                it.directionsRoute.duration()
                    ?.takeIf { duration -> duration.isFinite() && duration >= 0.0 }
                    ?: Double.POSITIVE_INFINITY
            }
        )
        ?: routes.firstOrNull()
}

/**
 * Put the shortest road-distance candidate first without discarding the
 * remaining alternatives. Route distances come from traffic-aware Directions.
 */
private fun prioritizeShortestRoute(
    routes: List<NavigationRoute>,
): List<NavigationRoute> {
    val shortest = selectShortestRoute(routes) ?: return routes
    return listOf(shortest) + routes.filterNot { it == shortest }
}

/**
 * Select an alternative when the map is tapped close to its drawn geometry.
 * Taps on shared/overlapping route sections are ignored because they cannot
 * identify a unique road choice reliably.
 */
fun selectAlternativeRouteAt(tapPoint: Point): Boolean {
    if (disposed || latestRoutes.size < 2) return false

    val camera = runCatching { mapView.mapboxMap.cameraState }.getOrNull() ?: return false
    val density = mapView.resources.displayMetrics.density
        .takeIf { it.isFinite() && it > 0f }
        ?.toDouble() ?: 1.0
    val latitudeScale = cos(Math.toRadians(tapPoint.latitude())).coerceAtLeast(0.1)
    val metersPerPixel =
        156543.03392 * latitudeScale / Math.pow(2.0, camera.zoom)
    val hitRadiusMeters = (20.0 * density * metersPerPixel).coerceIn(12.0, 60.0)

    val ranked = latestRoutes.mapIndexedNotNull { index, route ->
        val distance = distanceFromPointToRouteMeters(tapPoint, route)
        if (distance.isFinite()) index to distance else null
    }.sortedBy { it.second }

    val nearest = ranked.firstOrNull() ?: return false
    if (nearest.second > hitRadiusMeters) return false

    val secondNearest = ranked.getOrNull(1)
    if (secondNearest != null && secondNearest.second - nearest.second < 5.0) {
        return false
    }

    if (nearest.first == 0) return true

    val selected = latestRoutes[nearest.first]
    val reorderedRoutes = listOf(selected) + latestRoutes.filterIndexed { index, _ ->
        index != nearest.first
    }

    val currentNavigation = navigation ?: return false
    manualRouteSelection = true
    currentNavigation.setNavigationRoutes(reorderedRoutes)
    return true
}

private fun distanceFromPointToRouteMeters(
    point: Point,
    route: NavigationRoute,
): Double {
    val encodedGeometry = route.directionsRoute.geometry()?.trim().orEmpty()
    if (encodedGeometry.isBlank()) return Double.POSITIVE_INFINITY

    val coordinates = try {
        LineString.fromPolyline(encodedGeometry, POLYLINE_PRECISION).coordinates()
    } catch (_: Exception) {
        return Double.POSITIVE_INFINITY
    }
    if (coordinates.size < 2) return Double.POSITIVE_INFINITY

    val latitudeMetersPerDegree = 111_132.0
    val longitudeMetersPerDegree =
        111_320.0 * cos(Math.toRadians(point.latitude())).coerceAtLeast(0.1)
    var minimumDistance = Double.POSITIVE_INFINITY

    for (index in 0 until coordinates.lastIndex) {
        val start = coordinates[index]
        val end = coordinates[index + 1]
        val startX = (start.longitude() - point.longitude()) * longitudeMetersPerDegree
        val startY = (start.latitude() - point.latitude()) * latitudeMetersPerDegree
        val endX = (end.longitude() - point.longitude()) * longitudeMetersPerDegree
        val endY = (end.latitude() - point.latitude()) * latitudeMetersPerDegree
        val deltaX = endX - startX
        val deltaY = endY - startY
        val lengthSquared = deltaX * deltaX + deltaY * deltaY
        val fraction = if (lengthSquared <= 0.000001) {
            0.0
        } else {
            (-(startX * deltaX + startY * deltaY) / lengthSquared).coerceIn(0.0, 1.0)
        }
        val closestX = startX + fraction * deltaX
        val closestY = startY + fraction * deltaY
        minimumDistance = minOf(
            minimumDistance,
            sqrt(closestX * closestX + closestY * closestY),
        )
    }

    return minimumDistance
}

/**
 * Feeds Mapbox's vanishing-route-line API with the map-matched position.
 * The progress observer continues to provide the route-step progress updates.
 */
fun updateMatchedLocation(point: Point) {
    if (disposed || !routeActive) return
    latestOrigin = point

    val update = routeLineApi.updateTraveledRouteLine(point)
    mapView.post {
        if (disposed) return@post
        mapView.mapboxMap.style?.let { style ->
            routeLineView.renderRouteLineUpdate(style, update)
        }
    }
}
'@
$c = Replace-Once $c $old $new 'shortest route ranking and tap selection methods'
$working[$routePath] = $c

# Final guard checks before any writes. These confirm the intended changes
# exist in the in-memory versions before any file is replaced.
if (-not $working[$locationPath].Contains('fun updateMatchedLocation(')) { throw 'Final validation failed: matched camera update. No source files have been written.' }
if (-not $working[$locationPath].Contains('MATCHED_LOCATION_MAX_AGE_MS')) { throw 'Final validation failed: matched fix expiry. No source files have been written.' }
if (-not $working[$rendererPath].Contains('registerLocationObserver(navigationLocationObserver)')) { throw 'Final validation failed: LocationObserver registration. No source files have been written.' }
if (-not $working[$rendererPath].Contains('marginTop = statusBarHeightPx + (14f * density)')) { throw 'Final validation failed: Mapbox compass inset. No source files have been written.' }
if (-not $working[$rendererPath].Contains('selectAlternativeRouteAt(point)')) { throw 'Final validation failed: map tap route selection. No source files have been written.' }
if (-not $working[$routePath].Contains('Color.TRANSPARENT')) { throw 'Final validation failed: transparent travelled route. No source files have been written.' }
if (-not $working[$routePath].Contains('prioritizeShortestRoute(routes)')) { throw 'Final validation failed: shortest primary with alternatives. No source files have been written.' }
if (-not $working[$routePath].Contains('distanceFromPointToRouteMeters')) { throw 'Final validation failed: alternative geometry hit test. No source files have been written.' }
if (-not $working[$routePath].Contains('fun updateMatchedLocation(point: Point)')) { throw 'Final validation failed: matched route-line progress. No source files have been written.' }

$backupRoot = Join-Path $env:TEMP ("SaMiRunnerNavigationQualityBackup-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $backupRoot -Force | Out-Null
$utf8Bom = New-Object System.Text.UTF8Encoding -ArgumentList $true

try {
    foreach ($relativePath in $requiredPaths) {
        $fullPath = Join-Path $repoRoot $relativePath
        $backupPath = Join-Path $backupRoot ($relativePath -replace '[\\/]', '__')
        [System.IO.File]::WriteAllText($backupPath, $original[$relativePath], $utf8Bom)
    }

    foreach ($relativePath in $requiredPaths) {
        $fullPath = Join-Path $repoRoot $relativePath
        $output = $working[$relativePath].Replace("`n", $newline[$relativePath])
        [System.IO.File]::WriteAllText($fullPath, $output, $utf8Bom)
    }
}
catch {
    foreach ($relativePath in $requiredPaths) {
        $fullPath = Join-Path $repoRoot $relativePath
        if (Test-Path -LiteralPath $fullPath) {
            [System.IO.File]::WriteAllText($fullPath, $original[$relativePath], $utf8Bom)
        }
    }
    throw "Write failed; original source contents were restored. Details: $($_.Exception.Message)"
}

Write-Host ''
Write-Host 'SaMi Runner navigation quality patch applied locally.' -ForegroundColor Green
Write-Host 'Files updated:'
$requiredPaths | ForEach-Object { Write-Host "  - $_" }
Write-Host "Backups: $backupRoot"
Write-Host ''
Write-Host 'Implemented:'
Write-Host '  PASS  compass moved below Android status-bar icons'
Write-Host '  PASS  Navigation SDK enhanced location snaps Runner puck/camera to road'
Write-Host '  PASS  matched position drives route-line vanishing progress'
Write-Host '  PASS  travelled route section becomes fully transparent'
Write-Host '  PASS  steadier camera cadence, deadbands and longer easing'
Write-Host '  PASS  closer speed-adaptive 2D navigation zoom'
Write-Host '  PASS  shortest available route is primary by default'
Write-Host '  PASS  alternative routes remain visible instead of being discarded'
Write-Host '  PASS  tapping a uniquely identifiable alternative selects it'
Write-Host '  PASS  bottom errand sheet and manoeuvre UI files untouched'
Write-Host ''
Write-Host 'No GitHub files, commits, pushes, or OTA updates were performed.'
Write-Host 'Native Kotlin changed: run Kotlin compile and build a new Android APK before device testing.'
