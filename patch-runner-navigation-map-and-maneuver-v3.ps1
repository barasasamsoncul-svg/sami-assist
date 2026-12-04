$ErrorActionPreference = 'Stop'
# V3: ASCII patch anchors and UTF-8 BOM for Windows PowerShell 5.1.

function Replace-Once {
    param(
        [Parameter(Mandatory=$true)][string]$Content,
        [Parameter(Mandatory=$true)][string]$Old,
        [Parameter(Mandatory=$true)][AllowEmptyString()][string]$New,
        [Parameter(Mandatory=$true)][string]$Label
    )
    $count = ([regex]::Matches($Content, [regex]::Escape($Old))).Count
    if ($count -ne 1) {
        throw "Patch anchor '$Label' must occur exactly once; found $count. No files have been written yet."
    }
    return $Content.Replace($Old, $New)
}

function Replace-Between {
    param(
        [Parameter(Mandatory=$true)][string]$Content,
        [Parameter(Mandatory=$true)][string]$StartMarker,
        [Parameter(Mandatory=$true)][string]$EndMarker,
        [Parameter(Mandatory=$true)][string]$Replacement,
        [Parameter(Mandatory=$true)][string]$Label
    )
    $start = $Content.IndexOf($StartMarker, [StringComparison]::Ordinal)
    if ($start -lt 0) { throw "Start marker not found for '$Label'. No files have been written yet." }
    if ($Content.IndexOf($StartMarker, $start + $StartMarker.Length, [StringComparison]::Ordinal) -ge 0) {
        throw "Start marker is not unique for '$Label'. No files have been written yet."
    }
    $end = $Content.IndexOf($EndMarker, $start, [StringComparison]::Ordinal)
    if ($end -lt 0) { throw "End marker not found for '$Label'. No files have been written yet." }
    return $Content.Substring(0, $start) + $Replacement + $Content.Substring($end)
}

# Resolve the current local repository. This script never calls git add,
# git commit, git push, or any GitHub API.
$repoRoot = (& git rev-parse --show-toplevel 2>$null | Select-Object -First 1)
if (-not $repoRoot) {
    throw "Run this script from inside your local SaMi repository."
}
$repoRoot = $repoRoot.Trim()
$branch = (& git -C $repoRoot branch --show-current).Trim()
if ($branch -ne 'main') {
    throw "Expected local branch 'main', found '$branch'. Switch to main before applying this patch."
}

$relativeFiles = @(
    'apps/runner/src/features/runner-dashboard/components/RunnerDashboardMapLayer.tsx',
    'apps/runner/src/features/runner-dashboard/styles.ts',
    'apps/runner/modules/sami-mapbox/src/SaMiMapbox.types.ts',
    'apps/runner/modules/sami-mapbox/android/src/main/java/com/sami/runner/mapbox/SaMiMapboxRenderer.kt',
    'apps/runner/modules/sami-mapbox/android/src/main/java/com/sami/runner/mapbox/SaMiRouteGuidanceController.kt',
    'apps/runner/modules/sami-mapbox/android/src/main/java/com/sami/runner/mapbox/SaMiMapboxLocationController.kt'
)

$paths = @{}
$originals = @{}
$originalBytes = @{}
$hadUtf8Bom = @{}
$updated = @{}
$lineEndings = @{}
$utf8 = [System.Text.UTF8Encoding]::new($false)
foreach ($relative in $relativeFiles) {
    $full = Join-Path $repoRoot ($relative -replace '/', [IO.Path]::DirectorySeparatorChar)
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
        throw "Required source file is missing: $relative. No files have been written."
    }
    $paths[$relative] = $full
    $sourceBytes = [IO.File]::ReadAllBytes($full)
    $originalBytes[$relative] = $sourceBytes
    $hadUtf8Bom[$relative] = (
        $sourceBytes.Length -ge 3 -and
        $sourceBytes[0] -eq 0xEF -and
        $sourceBytes[1] -eq 0xBB -and
        $sourceBytes[2] -eq 0xBF
    )
    $originals[$relative] = [IO.File]::ReadAllText($full, [Text.Encoding]::UTF8)
    $lineEndings[$relative] = if ($originals[$relative].Contains("`r`n")) { "`r`n" } else { "`n" }
    # Normalize only in memory so exact patch anchors work with either LF or CRLF.
    $updated[$relative] = $originals[$relative].Replace("`r`n", "`n")
}

# 1) Shared Mapbox view: keep the shortest pickup road after acceptance,
# and render the next-turn banner in the same visual hierarchy as the reference.
$mapPath = $relativeFiles[0]
$map = $updated[$mapPath]
$helperAnchor = "type Props = {"
$helper = @'
function getManeuverIconName(instruction: string) {
  const value = instruction.toLowerCase();

  if (/u[\s-]?turn|turn around/.test(value)) return "return-down-back";
  if (/roundabout|rotary/.test(value)) return "refresh";
  if (/\bmerge\b/.test(value)) return "git-merge";
  if (/\bleft\b/.test(value)) return "return-up-back";
  if (/\bright\b/.test(value)) return "return-up-forward";

  return "arrow-up";
}

'@
$map = Replace-Once $map $helperAnchor ($helper + $helperAnchor) 'maneuver icon helper insertion'

$map = Replace-Once $map '    routePanelStatusText,' '' 'remove obsolete maneuver status label'
$map = Replace-Once $map '    routeInstruction,' '' 'use direct Mapbox instruction event only'
$map = Replace-Once $map '    routeSecondaryInstruction,' '' 'remove unused secondary banner instruction'
$map = Replace-Once $map '    routeRemainingDistance,' '' 'remove obsolete remaining distance card metric'
$map = Replace-Once $map '    routeRemainingTime,' '' 'remove obsolete ETA card metric'
$map = Replace-Once $map '    setVoiceGuidanceMuted,' '' 'remove unused banner mute setter'

$oldCameraMode = @'
  const mapCameraMode = activeRouteTarget
    ? "navigation"
    : incomingPreviewActive
      ? "free"
      : navigationActive || cameraFollowing
        ? "follow"
        : "free";
'@
$newCameraMode = @'
  const mapCameraMode = activeRouteTarget
    ? "navigation"
    : incomingPreviewActive
      ? "free"
      : navigationActive || cameraFollowing
        ? "follow"
        : "free";

  // Keep the selected shortest pickup route through acceptance. The native
  // controller removes the incoming pickup marker but retains that same road.
  const mapRoutePreviewMode = incomingPreviewActive
    ? "incoming"
    : activeRouteTarget?.stage === "pickup"
      ? "pickup"
      : "default";

  const maneuverDistanceLabel =
    routeState.status === "active" &&
    nextManeuverDistance &&
    nextManeuverDistance !== "—"
      ? nextManeuverDistance
      : routeState.status === "error"
        ? "Route unavailable"
        : "…";

  const maneuverInstructionLabel =
    routeState.status === "active"
      ? routeState.nextInstruction?.trim() || routeState.secondaryInstruction?.trim() || " "
      : routeState.status === "error"
        ? routeState.message || "Route unavailable"
        : "Calculating route…";
'@
$map = Replace-Once $map $oldCameraMode $newCameraMode 'pickup route mode and live maneuver labels'

$oldBannerStart = '      {/* TURN-BY-TURN MANEUVER CARD'
$oldBannerEnd = '      {/* Compass / recenter control sits above the active errand sheet. */}'
$newBanner = @'
      {/* Turn instruction: live Mapbox step distance and instruction. */}
      {authorized && activeRouteTarget ? (
        <View
          pointerEvents="none"
          style={[
            styles.maneuverCard,
            {
              top: insets.top + 10,
              backgroundColor: colors.navy,
              borderColor: colors.navy,
            },
          ]}
        >
          <View style={styles.maneuverMainRow}>
            <View style={styles.maneuverIcon}>
              <Ionicons
                name={getManeuverIconName(maneuverInstructionLabel)}
                size={48}
                color="#FFFFFF"
              />
            </View>

            <View style={styles.maneuverCopy}>
              <Text
                style={styles.maneuverDistance}
                numberOfLines={1}
              >
                {maneuverDistanceLabel}
              </Text>
              <Text
                style={styles.maneuverInstruction}
                numberOfLines={2}
              >
                {maneuverInstructionLabel}
              </Text>
            </View>
          </View>
        </View>
      ) : null}

'@
$map = Replace-Between $map $oldBannerStart $oldBannerEnd $newBanner 'replace maneuver banner'
$map = Replace-Once $map 'routePreviewMode={incomingPreviewActive ? "incoming" : "default"}' 'routePreviewMode={mapRoutePreviewMode}' 'keep pickup route mode after accept'
$updated[$mapPath] = $map

# 2) Reference-matched maneuver banner geometry. The bottom sheet styles are
# deliberately not touched.
$stylePath = $relativeFiles[1]
$styles = $updated[$stylePath]
$oldStyleStart = '  maneuverCard: {'
$oldStyleEnd = '  mapControlsCompass: {'
$newStyles = @'
  maneuverCard: {
    position: "absolute",
    left: 10,
    right: 10,
    zIndex: 12,
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 18,
    paddingVertical: 15,
    elevation: 12,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.22,
    shadowRadius: 10,
  },

  maneuverMainRow: {
    minHeight: 76,
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
  },

  maneuverIcon: {
    width: 64,
    height: 64,
    alignItems: "center",
    justifyContent: "center",
  },

  maneuverCopy: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },

  maneuverDistance: {
    color: "#FFFFFF",
    fontSize: 27,
    lineHeight: 32,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
  },

  maneuverInstruction: {
    color: "#FFFFFF",
    fontSize: 18,
    lineHeight: 23,
    fontWeight: "700",
  },

'@
$styles = Replace-Between $styles $oldStyleStart $oldStyleEnd $newStyles 'replace maneuver styles only'
$updated[$stylePath] = $styles

# 3) Add a native route presentation for the accepted pickup leg. It keeps
# shortest-route selection but drops the incoming-only pickup pin.
$typePath = $relativeFiles[2]
$types = $updated[$typePath]
$types = Replace-Once $types 'export type SaMiRoutePreviewMode = "default" | "incoming";' 'export type SaMiRoutePreviewMode = "default" | "incoming" | "pickup";' 'route preview type'
$updated[$typePath] = $types

$rendererPath = $relativeFiles[3]
$renderer = $updated[$rendererPath]
$renderer = Replace-Once $renderer '    it == "default" || it == "incoming"' '    it == "default" || it == "incoming" || it == "pickup"' 'native route mode validation'
$updated[$rendererPath] = $renderer

$routePath = $relativeFiles[4]
$route = $updated[$routePath]
$oldRouteModeFunction = @'
/**
 * Selects route presentation without changing camera ownership.
 *
 * "incoming" means this is an offer preview and only the shortest
 * available road route should be activated. "default" preserves
 * the full route set for existing map experiences.
 */
fun setRoutePreviewMode(mode: String) {
    if (disposed) return

    val normalized = if (mode == "incoming") "incoming" else "default"

    if (routePreviewMode == normalized) return

    routePreviewMode = normalized

    if (normalized == "incoming") {
        syncPickupMarker()

        if (!navigationActive && latestRoutes.size > 1) {
            val shortest = selectShortestRoute(latestRoutes)
            val currentNavigation = navigation

            if (shortest != null && currentNavigation != null) {
                currentNavigation.setNavigationRoutes(listOf(shortest))
            }
        }
    } else {
        removePickupMarker()
    }
}
'@
$newRouteModeFunction = @'
/**
 * Selects route presentation without changing camera ownership.
 * "incoming" previews the pickup with its offer marker. "pickup" keeps
 * the same shortest road route after acceptance while removing that marker.
 */
fun setRoutePreviewMode(mode: String) {
    if (disposed) return

    val normalized = when (mode) {
        "incoming" -> "incoming"
        "pickup" -> "pickup"
        else -> "default"
    }

    if (routePreviewMode == normalized) return

    routePreviewMode = normalized

    if (normalized == "incoming") {
        syncPickupMarker()
    } else {
        removePickupMarker()
    }

    // Both incoming preview and accepted pickup navigation use the same
    // shortest Mapbox road route so the route does not jump on acceptance.
    if (normalized != "default" && latestRoutes.size > 1) {
        val shortest = selectShortestRoute(latestRoutes)
        val currentNavigation = navigation

        if (shortest != null && currentNavigation != null) {
            currentNavigation.setNavigationRoutes(listOf(shortest))
        }
    }
}
'@
$route = Replace-Once $route $oldRouteModeFunction $newRouteModeFunction 'native shortest pickup mode function'
$route = Replace-Once $route 'if (routePreviewMode == "incoming" && !navigationActive) {' 'if (routePreviewMode == "incoming" || routePreviewMode == "pickup") {' 'shortest route request selection'
$updated[$routePath] = $route

# 4) Keep the directional runner arrow across the offer -> pickup navigation
# handoff and all active navigation legs.
$locationPath = $relativeFiles[5]
$location = $updated[$locationPath]
$location = Replace-Once $location "import android.graphics.Path`n" "import android.graphics.Path`nimport android.view.View`n" 'layout listener import'
$oldCameraModeField = @'
    private var lastCameraMode: String? = null
'@
$newCameraModeField = @'
    private var lastCameraMode: String? = null

    // The shared map view is resized as the errand sheet expands/collapses.
    // Invalidate the previous camera fix so the next live location update
    // reapplies the navigation framing for the new viewport dimensions.
    private val mapLayoutChangeListener = View.OnLayoutChangeListener {
        _, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom ->
        val newWidth = right - left
        val newHeight = bottom - top
        val oldWidth = oldRight - oldLeft
        val oldHeight = oldBottom - oldTop

        if (newWidth > 0 && newHeight > 0 &&
            (newWidth != oldWidth || newHeight != oldHeight)
        ) {
            lastCameraLatitude = null
            lastCameraLongitude = null
            lastCameraUpdateAt = 0L
        }
    }
'@
$location = Replace-Once $location $oldCameraModeField $newCameraModeField 'invalidate camera when shared map viewport resizes'

$oldInit = @'
    init {
        mapView.location.setLocationProvider(provider)
'@
$newInit = @'
    init {
        mapView.addOnLayoutChangeListener(mapLayoutChangeListener)
        mapView.location.setLocationProvider(provider)
'@
$location = Replace-Once $location $oldInit $newInit 'register map viewport listener'

$oldDispose = @'
    fun dispose() {
        runCatching {
'@
$newDispose = @'
    fun dispose() {
        mapView.removeOnLayoutChangeListener(mapLayoutChangeListener)

        runCatching {
'@
$location = Replace-Once $location $oldDispose $newDispose 'remove map viewport listener'

$oldPuckSelection = @'
            if (config.routePreviewMode == "incoming") {
'@
$newPuckSelection = @'
            if (
                config.routePreviewMode == "incoming" ||
                config.routePreviewMode == "pickup" ||
                config.cameraMode == "navigation"
            ) {
'@
$location = Replace-Once $location $oldPuckSelection $newPuckSelection 'consistent 2D runner arrow'

# Reduce low-speed zoom so more real road geometry remains visible ahead.
$oldZoom = @'
        return when {
            speedMetersPerSecond < 2.5 -> 17.3
            speedMetersPerSecond < 7.0 -> 16.8
            speedMetersPerSecond < 13.0 -> 16.3
            speedMetersPerSecond < 22.0 -> 15.8
            else -> 15.3
        }
'@
$newZoom = @'
        return when {
            speedMetersPerSecond < 2.5 -> 16.3
            speedMetersPerSecond < 7.0 -> 16.0
            speedMetersPerSecond < 13.0 -> 15.7
            speedMetersPerSecond < 22.0 -> 15.4
            else -> 15.1
        }
'@
$location = Replace-Once $location $oldZoom $newZoom 'navigation zoom scale'

$oldViewport = @'
    private fun navigationViewportPadding(): EdgeInsets {
        val width = mapView.width.toDouble()
        val height = mapView.height.toDouble()

        if (width <= 0.0 || height <= 0.0) {
            return EdgeInsets(0.0, 0.0, 0.0, 0.0)
        }

        val density = mapView.resources.displayMetrics.density
            .takeIf { it.isFinite() && it > 0f }
            ?.toDouble()
            ?: 1.0

        val screenHeightDp = height / density

        val panelHeightDp =
            (screenHeightDp * PREVIEW_PANEL_RATIO).coerceIn(
                PREVIEW_PANEL_MIN_HEIGHT_DP,
                PREVIEW_PANEL_MAX_HEIGHT_DP,
            )

        val topPadding = height * TOP_PADDING_RATIO

        val horizontalPadding = minOf(
            HORIZONTAL_PADDING_DP * density,
            width * MAX_HORIZONTAL_PADDING_RATIO,
        )

        val desiredBottomPadding =
            (panelHeightDp + PANEL_EXTRA_PADDING_DP) * density

        val minimumVisibleMapHeight =
            height * MIN_VISIBLE_MAP_RATIO

        val maximumBottomPadding =
            (height - topPadding - minimumVisibleMapHeight)
                .coerceAtLeast(0.0)

        val bottomPadding =
            desiredBottomPadding.coerceAtMost(maximumBottomPadding)

        return EdgeInsets(
            topPadding,
            horizontalPadding,
            bottomPadding,
            horizontalPadding,
        )
    }
'@
$newViewport = @'
    private fun navigationViewportPadding(): EdgeInsets {
        val width = mapView.width.toDouble()
        val height = mapView.height.toDouble()

        if (width <= 0.0 || height <= 0.0) {
            return EdgeInsets(0.0, 0.0, 0.0, 0.0)
        }

        val density = mapView.resources.displayMetrics.density
            .takeIf { it.isFinite() && it > 0f }
            ?.toDouble()
            ?: 1.0

        // The MapView is already resized to end above the expandable sheet.
        // Do not reserve a second fake bottom panel inside that viewport.
        // A large top look-ahead inset positions the 2D runner puck low in
        // the map, leaving most of the screen to show the real road ahead.
        val topPadding = height * NAVIGATION_TOP_LOOKAHEAD_RATIO
        val bottomPadding = height * NAVIGATION_BOTTOM_SAFE_RATIO

        val horizontalPadding = minOf(
            HORIZONTAL_PADDING_DP * density,
            width * MAX_HORIZONTAL_PADDING_RATIO,
        )

        return EdgeInsets(
            topPadding,
            horizontalPadding,
            bottomPadding,
            horizontalPadding,
        )
    }
'@
$location = Replace-Once $location $oldViewport $newViewport 'navigation camera viewport framing'
$newConstants = @'
        // Navigation viewport framing

        // Keeps the runner around the lower fifth of the visible map,
        // similar to a dedicated turn-by-turn navigation camera.
        const val NAVIGATION_TOP_LOOKAHEAD_RATIO = 0.66
        const val NAVIGATION_BOTTOM_SAFE_RATIO = 0.04

        const val HORIZONTAL_PADDING_DP = 24.0
        const val MAX_HORIZONTAL_PADDING_RATIO = 0.10
'@
$location = Replace-Between $location '        const val PREVIEW_PANEL_RATIO = 0.42' '    }' $newConstants 'navigation camera constants'
$updated[$locationPath] = $location

# Validate all intended changes before writing any file.
$checks = [ordered]@{
    'turn icon helper' = $updated[$mapPath].Contains('function getManeuverIconName')
    'top maneuver banner moved to safe top' = $updated[$mapPath].Contains('top: insets.top + 10')
    'live next-turn distance' = $updated[$mapPath].Contains('{maneuverDistanceLabel}')
    'live Mapbox instruction' = $updated[$mapPath].Contains('{maneuverInstructionLabel}')
    'pickup route continuity in JS' = $updated[$mapPath].Contains('activeRouteTarget?.stage === "pickup"')
    'new pickup route type' = $updated[$typePath].Contains('"default" | "incoming" | "pickup"')
    'native accepts pickup mode' = $updated[$rendererPath].Contains('it == "default" || it == "incoming" || it == "pickup"')
    'native shortest pickup route' = $updated[$routePath].Contains('routePreviewMode == "incoming" || routePreviewMode == "pickup"')
    'native arrow stays for navigation' = $updated[$locationPath].Contains('config.cameraMode == "navigation"')
    'camera marker lower in viewport' = $updated[$locationPath].Contains('NAVIGATION_TOP_LOOKAHEAD_RATIO = 0.66')
    'map zoom widened' = $updated[$locationPath].Contains('speedMetersPerSecond < 2.5 -> 16.3')
}
$failed = @($checks.GetEnumerator() | Where-Object { -not $_.Value })
if ($failed.Count -gt 0) {
    $failed | ForEach-Object { Write-Host "FAILED: $($_.Key)" -ForegroundColor Red }
    throw 'Patch validation failed. No files have been written.'
}

# Prevent accidental overwrites if a source file changed while preparing this patch.
foreach ($relative in $relativeFiles) {
    $current = [IO.File]::ReadAllText($paths[$relative], [Text.Encoding]::UTF8)
    if ($current -cne $originals[$relative]) {
        throw "Source changed during patch preparation: $relative. No files have been written."
    }
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupRoot = Join-Path $env:TEMP "SaMiRunnerNavigationBackup-$stamp"
foreach ($relative in $relativeFiles) {
    $full = $paths[$relative]
    $backup = Join-Path $backupRoot ($relative -replace '/', [IO.Path]::DirectorySeparatorChar)
    $backupDirectory = Split-Path -Parent $backup
    New-Item -ItemType Directory -Path $backupDirectory -Force | Out-Null
    [IO.File]::Copy($full, $backup, $false)
}

try {
    foreach ($relative in $relativeFiles) {
        $output = $updated[$relative]
        if ($lineEndings[$relative] -eq "`r`n") { $output = $output.Replace("`n", "`r`n") }
        $outputBytes = $utf8.GetBytes($output)
        if ($hadUtf8Bom[$relative]) {
            $bom = [byte[]](0xEF, 0xBB, 0xBF)
            $outputBytes = [byte[]]($bom + $outputBytes)
        }
        [IO.File]::WriteAllBytes($paths[$relative], $outputBytes)
    }
} catch {
    foreach ($relative in $relativeFiles) {
        [IO.File]::WriteAllBytes($paths[$relative], $originalBytes[$relative])
    }
    throw "A write failed; original source files were restored. $($_.Exception.Message)"
}

Write-Host ''
Write-Host 'SaMi Runner navigation map + maneuver patch applied locally.' -ForegroundColor Green
Write-Host 'Bottom sheet files were not changed.' -ForegroundColor Cyan
Write-Host "Source backups: $backupRoot" -ForegroundColor Cyan
Write-Host 'Files updated:' -ForegroundColor Cyan
$relativeFiles | ForEach-Object { Write-Host "  - $_" }
Write-Host ''
Write-Host 'Validation:' -ForegroundColor Cyan
$checks.GetEnumerator() | ForEach-Object { Write-Host "  PASS  $($_.Key)" -ForegroundColor Green }
Write-Host ''
Write-Host 'Important: native Mapbox camera and route-selection code changed.' -ForegroundColor Yellow
Write-Host 'A new EAS production APK is required before this navigation-camera change can run on devices; OTA alone cannot install Kotlin changes.' -ForegroundColor Yellow
Write-Host 'No Git commit, push, or GitHub edit was performed.' -ForegroundColor Cyan
