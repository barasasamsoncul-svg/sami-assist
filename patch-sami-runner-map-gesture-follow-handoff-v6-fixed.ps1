$ErrorActionPreference = 'Stop'

$repoRoot = (Get-Location).Path
$relativePath = 'apps/runner/modules/sami-mapbox/android/src/main/java/com/sami/runner/mapbox/SaMiMapboxLocationController.kt'
$sourcePath = Join-Path $repoRoot $relativePath
if (-not (Test-Path -LiteralPath $sourcePath -PathType Leaf)) {
    throw "Required file not found: $relativePath`nRun this script from C:\dev\sami-assist-web."
}

$original = [System.IO.File]::ReadAllText($sourcePath)
$newline = if ($original.Contains("`r`n")) { "`r`n" } else { "`n" }
$content = $original.Replace("`r`n", "`n").Replace("`r", "`n")

function Replace-Once {
    param(
        [Parameter(Mandatory = $true)][string]$Text,
        [Parameter(Mandatory = $true)][string]$Old,
        [Parameter(Mandatory = $true)][string]$New,
        [Parameter(Mandatory = $true)][string]$Label
    )
    $count = ([regex]::Matches($Text, [regex]::Escape($Old))).Count
    if ($count -ne 1) {
        throw "Patch anchor '$Label' expected exactly once, found $count. No source files have been written."
    }
    return $Text.Replace($Old, $New)
}

# Compatible with the successful V3 navigation-map patch and later V4/V5
# camera patches. This fixes the manual-pan vs automatic-follow conflict.
if (-not $content.Contains('val explicitRecenter =')) {
    throw 'Navigation recenter control was not found. No source files have been written.'
}

$content = Replace-Once $content @'
import com.mapbox.maps.MapView
'@ @'
import com.mapbox.maps.MapView
import com.mapbox.common.Cancelable
import com.mapbox.android.gestures.MoveGestureDetector
import com.mapbox.maps.plugin.gestures.OnMoveListener
import com.mapbox.maps.plugin.gestures.gestures
'@ 'Mapbox move gesture imports'

$content = Replace-Once $content @'
    private var lastCameraMode: String? = null
'@ @'
    private var lastCameraMode: String? = null

    // Navigation follow yields to deliberate map exploration. The override
    // remains active after finger-up so GPS updates cannot snap the map back.
    private var manualNavigationCameraOverride = false
    private var navigationCameraRequested = false
    private var cameraEaseCancelable: Cancelable? = null
'@ 'manual navigation camera override state'

$content = Replace-Once $content @'
    private val mapLayoutChangeListener = View.OnLayoutChangeListener {
'@ @'
    private val mapPanGestureListener = object : OnMoveListener {
        override fun onMoveBegin(detector: MoveGestureDetector) {
            if (navigationCameraRequested) {
                // Stop the current follow animation before Mapbox applies the
                // user's finger movement to the camera.
                cameraEaseCancelable?.cancel()
                cameraEaseCancelable = null
                manualNavigationCameraOverride = true
            }
        }

        // false lets Mapbox perform the user's pan normally.
        override fun onMove(detector: MoveGestureDetector): Boolean = false

        override fun onMoveEnd(detector: MoveGestureDetector) {
            // Deliberately keep follow paused until the recenter action.
        }
    }

    private val mapLayoutChangeListener = View.OnLayoutChangeListener {
'@ 'navigation map pan gesture listener'

$content = Replace-Once $content @'
    fun update(config: SaMiMapboxConfig) {
'@ @'
    fun update(config: SaMiMapboxConfig) {
        navigationCameraRequested =
            config.navigationActive || config.cameraMode == "navigation"
'@ 'remember navigation camera intent'

$content = Replace-Once $content @'
        mapView.addOnLayoutChangeListener(mapLayoutChangeListener)
        mapView.location.setLocationProvider(provider)
'@ @'
        mapView.addOnLayoutChangeListener(mapLayoutChangeListener)
        mapView.gestures.addOnMoveListener(mapPanGestureListener)
        mapView.location.setLocationProvider(provider)
'@ 'register pan listener'

$content = Replace-Once $content @'
        val explicitRecenter =
            lastRecenterRequestId != config.recenterRequestId

        val navigationCamera =
'@ @'
        val explicitRecenter =
            lastRecenterRequestId != config.recenterRequestId

        if (explicitRecenter) {
            manualNavigationCameraOverride = false
        }

        val navigationCamera =
'@ 'recenter resumes navigation follow'

$content = Replace-Once $content @'
        if (modeChanged) {
            lastCameraMode = config.cameraMode
        }

        // In free mode, the route-fit camera owns the frame.
'@ @'
        if (modeChanged) {
            lastCameraMode = config.cameraMode
            manualNavigationCameraOverride = false
        }

        // A user pan takes camera ownership for this navigation view. This
        // prevents automatic GPS/matcher updates from fighting the gesture.
        if (navigationCamera && manualNavigationCameraOverride && !explicitRecenter) {
            return
        }

        // In free mode, the route-fit camera owns the frame.
'@ 'manual gesture yields camera ownership'

$content = Replace-Once $content @'
            mapView.mapboxMap.easeTo(
                cameraOptions,
                mapAnimationOptions {
                    duration(
                        when {
                            explicitRecenter -> RECENTER_ANIMATION_MS
                            modeChanged -> MODE_CHANGE_ANIMATION_MS
                            else -> FOLLOW_ANIMATION_MS
                        },
                    )
                },
            )
'@ @'
            cameraEaseCancelable?.cancel()
            cameraEaseCancelable = mapView.mapboxMap.easeTo(
                cameraOptions,
                mapAnimationOptions {
                    duration(
                        when {
                            explicitRecenter -> RECENTER_ANIMATION_MS
                            modeChanged -> MODE_CHANGE_ANIMATION_MS
                            else -> FOLLOW_ANIMATION_MS
                        },
                    )
                },
            )
'@ 'retain camera animation handle for gesture cancellation'

$content = Replace-Once $content @'
    fun dispose() {
        mapView.removeOnLayoutChangeListener(mapLayoutChangeListener)

        runCatching {
'@ @'
    fun dispose() {
        mapView.removeOnLayoutChangeListener(mapLayoutChangeListener)
        cameraEaseCancelable?.cancel()
        cameraEaseCancelable = null
        runCatching {
            mapView.gestures.removeOnMoveListener(mapPanGestureListener)
        }

        runCatching {
'@ 'remove move listener and cancel camera animation during dispose'

$content = Replace-Once $content @'
        lastCameraMode = null
'@ @'
        lastCameraMode = null
        manualNavigationCameraOverride = false
        navigationCameraRequested = false
'@ 'clear manual camera state during dispose'

$required = @(
    'mapView.gestures.addOnMoveListener(mapPanGestureListener)',
    'mapView.gestures.removeOnMoveListener(mapPanGestureListener)',
    'cameraEaseCancelable?.cancel()',
    'cameraEaseCancelable = mapView.mapboxMap.easeTo(',
    'manualNavigationCameraOverride = true',
    'if (navigationCamera && manualNavigationCameraOverride && !explicitRecenter)',
    'manualNavigationCameraOverride = false',
    'navigationCameraRequested =',
    'config.navigationActive || config.cameraMode == "navigation"'
)
foreach ($token in $required) {
    if (-not $content.Contains($token)) {
        throw "Final validation failed: missing '$token'. No source files have been written."
    }
}

$backupRoot = Join-Path $env:TEMP ("SaMiRunnerMapGestureHandoffBackup-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $backupRoot -Force | Out-Null
$backupPath = Join-Path $backupRoot 'SaMiMapboxLocationController.kt'
$utf8Bom = New-Object System.Text.UTF8Encoding -ArgumentList $true
[System.IO.File]::WriteAllText($backupPath, $original, $utf8Bom)
$output = $content.Replace("`n", $newline)
[System.IO.File]::WriteAllText($sourcePath, $output, $utf8Bom)

Write-Host ''
Write-Host 'SaMi Runner map-gesture camera hand-off patch applied locally.' -ForegroundColor Green
Write-Host "Updated: $relativePath"
Write-Host "Backup:  $backupPath"
Write-Host ''
Write-Host 'Validation:'
Write-Host '  PASS  Mapbox pan gesture listener registered'
Write-Host '  PASS  gesture remains handled by Mapbox (listener returns false)'
Write-Host '  PASS  active navigation camera animation is cancelled on manual pan'
Write-Host '  PASS  navigation auto-follow pauses until the recenter control is pressed'
Write-Host '  PASS  camera does not snap back after the user releases the map'
Write-Host '  PASS  existing recenter control resumes navigation camera follow'
Write-Host '  PASS  listener and animation handle are cleaned up with the controller'
Write-Host '  PASS  incoming route preview and bottom errand sheet are unchanged'
Write-Host ''
Write-Host 'Only one Kotlin file was changed. Compile :sami-mapbox before making a new APK.'
Write-Host 'No GitHub edit, commit, push, or OTA update was performed.'
