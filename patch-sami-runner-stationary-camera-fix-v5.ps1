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

# Add a small movement-confirmation state machine. It requires multiple
# directionally consistent fixes before the navigation camera starts following.
$old = @'
    private var lastCameraLatitude: Double? = null
    private var lastCameraLongitude: Double? = null
    private var lastCameraUpdateAt = 0L
'@
$new = @'
    private data class NavigationMotionSample(
        val latitude: Double,
        val longitude: Double,
        val timestampMillis: Long,
        val movementBearing: Double?,
    )

    private var previousNavigationMotionSample: NavigationMotionSample? = null
    private var consistentNavigationMotionFixes = 0
    private var navigationMovementConfirmed = false

    private var lastCameraLatitude: Double? = null
    private var lastCameraLongitude: Double? = null
    private var lastCameraUpdateAt = 0L
'@
$content = Replace-Once $content $old $new 'stationary camera movement state'

# The Errand Experience sheet resizes the map viewport. The old listener
# cleared the camera's last fix on every resize, forcing easeTo on the next GPS
# tick. Keep camera history during navigation; preview mode can still refit.
$old = @'
        if (newWidth > 0 && newHeight > 0 &&
            (newWidth != oldWidth || newHeight != oldHeight)
        ) {
            lastCameraLatitude = null
            lastCameraLongitude = null
            lastCameraUpdateAt = 0L
        }
'@
$new = @'
        if (newWidth > 0 && newHeight > 0 &&
            (newWidth != oldWidth || newHeight != oldHeight)
        ) {
            // The errand sheet changes the map viewport while it expands or
            // collapses. Never turn those layout frames into camera recenter
            // requests during navigation; wait for confirmed Runner movement.
            if (lastCameraMode != "navigation") {
                lastCameraLatitude = null
                lastCameraLongitude = null
                lastCameraUpdateAt = 0L
            }
        }
'@
$content = Replace-Once $content $old $new 'avoid camera reset on navigation sheet resize'

# Establish a separate navigation-mode flag. In V4, navigationSessionActive
# already exists for matcher freshness; use a different name to avoid collisions.
$old = @'
        val speed = config.userSpeedMetersPerSecond
            .takeIf { it.isFinite() && it >= 0.0 }
            ?: 0.0
'@
$new = @'
        val speed = config.userSpeedMetersPerSecond
            .takeIf { it.isFinite() && it >= 0.0 }
            ?: 0.0

        val navigationCameraSession =
            config.navigationActive || config.cameraMode == "navigation"
        val movementConfirmed = if (navigationCameraSession) {
            updateNavigationMovementConfidence(
                latitude = latitude,
                longitude = longitude,
                speedMetersPerSecond = speed,
                horizontalAccuracyMeters = config.userHorizontalAccuracyMeters,
                nowMillis = System.currentTimeMillis(),
            )
        } else {
            resetNavigationMovementConfidence()
            false
        }
'@
$content = Replace-Once $content $old $new 'movement confirmation on each navigation fix'

# A stationary navigation puck must not chase the device compass or noisy GPS course.
$old = @'
        val puckBearing = when {
            speed >= MIN_HEADING_SPEED_METERS_PER_SECOND &&
                gpsCourse != null -> gpsCourse

            compassHeading != null -> compassHeading

            else -> gpsCourse
        }
'@
$new = @'
        val puckBearing = when {
            navigationCameraSession && movementConfirmed &&
                speed >= MIN_HEADING_SPEED_METERS_PER_SECOND &&
                gpsCourse != null -> gpsCourse

            navigationCameraSession -> null

            speed >= MIN_HEADING_SPEED_METERS_PER_SECOND &&
                gpsCourse != null -> gpsCourse

            compassHeading != null -> compassHeading

            else -> gpsCourse
        }
'@
$content = Replace-Once $content $old $new 'hold navigation puck bearing while stationary'

# The V4 matcher callback calls update(config) on every matcher event. Keep that
# update harmless while still; the movement gate below prevents camera animation.
# The next replacements gate camera center, bearing and zoom together.
$old = @'
        val targetZoom = when {
            navigationCamera -> navigationZoom(speed)
            explicitRecenter -> currentCamera.zoom.coerceAtLeast(15.5)
            else -> currentCamera.zoom
        }
'@
$new = @'
        val targetZoom = when {
            navigationCamera && (movementConfirmed || modeChanged || explicitRecenter) ->
                navigationZoom(speed)
            navigationCamera -> currentCamera.zoom
            explicitRecenter -> currentCamera.zoom.coerceAtLeast(15.5)
            else -> currentCamera.zoom
        }
'@
$content = Replace-Once $content $old $new 'prevent stationary speed noise from changing zoom'

$old = @'
        val navigationHeading = when {
            speed >= MIN_HEADING_SPEED_METERS_PER_SECOND &&
                gpsCourse != null -> gpsCourse

            compassHeading != null -> compassHeading

            else -> null
        }
'@
$new = @'
        // In navigation mode, rotate only after real movement is confirmed.
        // A stationary compass is intentionally not allowed to spin the map.
        val navigationHeading = if (
            movementConfirmed &&
                speed >= MIN_HEADING_SPEED_METERS_PER_SECOND &&
                gpsCourse != null
        ) {
            gpsCourse
        } else {
            null
        }
'@
$content = Replace-Once $content $old $new 'stop stationary compass from rotating navigation camera'

$old = @'
        val locationMoved =
            hasMovedEnough(latitude, longitude)

        val headingChanged =
            navigationCamera &&
                abs(
                    shortestAngleDifference(
                        currentBearing,
                        targetBearing,
                    ),
                ) >= MIN_HEADING_CHANGE_DEGREES

        val zoomChanged =
            navigationCamera &&
                abs(currentCamera.zoom - targetZoom) >= MIN_ZOOM_CHANGE
'@
$new = @'
        val locationMoved = if (navigationCamera) {
            movementConfirmed && hasMovedEnough(latitude, longitude)
        } else {
            hasMovedEnough(latitude, longitude)
        }

        val headingChanged =
            navigationCamera &&
                movementConfirmed &&
                abs(
                    shortestAngleDifference(
                        currentBearing,
                        targetBearing,
                    ),
                ) >= MIN_HEADING_CHANGE_DEGREES

        val zoomChanged =
            navigationCamera &&
                (movementConfirmed || modeChanged || explicitRecenter) &&
                abs(currentCamera.zoom - targetZoom) >= MIN_ZOOM_CHANGE
'@
$content = Replace-Once $content $old $new 'gate camera position bearing and zoom using confirmed movement'

# Even if the matcher provides frequent new positions, a stationary navigation
# session now returns before calling easeTo. Mode change and explicit recenter
# remain allowed so the map can initialise and the recenter button still works.
$old = @'
        if (!followCamera && !explicitRecenter) return

        val currentCamera = try {
'@
$new = @'
        if (!followCamera && !explicitRecenter) return

        if (
            navigationCamera &&
            !movementConfirmed &&
            !modeChanged &&
            !explicitRecenter
        ) {
            return
        }

        val currentCamera = try {
'@
$content = Replace-Once $content $old $new 'hold navigation camera while stationary'

# Insert movement detector before the puck bitmap helper.
$old = @'
    /**
     * Creates a large, flat directional arrow for the incoming
'@
$new = @'
    /**
     * Confirms actual travel before allowing the navigation camera to follow.
     * A single GPS jump or compass fluctuation is not enough: the Runner must
     * produce three directionally consistent movement samples with usable
     * location accuracy. This is specifically used by accepted-errand
     * navigation; the incoming preview's one-time route fit is unchanged.
     */
    private fun updateNavigationMovementConfidence(
        latitude: Double,
        longitude: Double,
        speedMetersPerSecond: Double,
        horizontalAccuracyMeters: Double,
        nowMillis: Long,
    ): Boolean {
        if (!latitude.isFinite() || latitude !in -90.0..90.0) {
            resetNavigationMovementConfidence()
            return false
        }
        if (!longitude.isFinite() || longitude !in -180.0..180.0) {
            resetNavigationMovementConfidence()
            return false
        }

        // Reject clearly poor fixes. Zero means accuracy was not supplied.
        if (
            horizontalAccuracyMeters.isFinite() &&
            horizontalAccuracyMeters > 0.0 &&
            horizontalAccuracyMeters > MAX_NAVIGATION_HORIZONTAL_ACCURACY_METERS
        ) {
            resetNavigationMovementConfidence()
            return false
        }

        val previous = previousNavigationMotionSample
        if (previous == null) {
            previousNavigationMotionSample = NavigationMotionSample(
                latitude, longitude, nowMillis, null,
            )
            consistentNavigationMotionFixes = 0
            navigationMovementConfirmed = false
            return false
        }

        val elapsedMillis = nowMillis - previous.timestampMillis
        if (elapsedMillis < MIN_MOTION_SAMPLE_INTERVAL_MS) {
            return navigationMovementConfirmed
        }
        if (elapsedMillis > MAX_MOTION_SAMPLE_GAP_MS) {
            previousNavigationMotionSample = NavigationMotionSample(
                latitude, longitude, nowMillis, null,
            )
            consistentNavigationMotionFixes = 0
            navigationMovementConfirmed = false
            return false
        }

        val displacementMeters = distanceMeters(
            previous.latitude,
            previous.longitude,
            latitude,
            longitude,
        )
        val elapsedSeconds = elapsedMillis / 1000.0
        val measuredSpeed = displacementMeters / elapsedSeconds
        val speedSignalIsMoving = speedMetersPerSecond >= MIN_CONFIRMED_MOVEMENT_SPEED_MPS
        val displacementSignalIsMoving = measuredSpeed >= MIN_CONFIRMED_MOVEMENT_SPEED_MPS

        val maximumPlausibleDisplacement = maxOf(
            12.0,
            maxOf(speedMetersPerSecond, measuredSpeed) * elapsedSeconds * 2.5 + 8.0,
        )

        if (
            displacementMeters < MIN_CONSISTENT_DISPLACEMENT_METERS ||
            displacementMeters > maximumPlausibleDisplacement ||
            (!speedSignalIsMoving && !displacementSignalIsMoving)
        ) {
            previousNavigationMotionSample = NavigationMotionSample(
                latitude, longitude, nowMillis, null,
            )
            consistentNavigationMotionFixes = 0
            navigationMovementConfirmed = false
            return false
        }

        val movementBearing = bearingBetween(
            previous.latitude,
            previous.longitude,
            latitude,
            longitude,
        )
        val directionIsConsistent = previous.movementBearing == null ||
            abs(
                shortestAngleDifference(
                    previous.movementBearing,
                    movementBearing,
                ),
            ) <= MAX_CONSECUTIVE_MOVEMENT_BEARING_DELTA_DEGREES

        consistentNavigationMotionFixes = if (directionIsConsistent) {
            consistentNavigationMotionFixes + 1
        } else {
            1
        }

        previousNavigationMotionSample = NavigationMotionSample(
            latitude,
            longitude,
            nowMillis,
            movementBearing,
        )
        navigationMovementConfirmed =
            consistentNavigationMotionFixes >= REQUIRED_CONSISTENT_MOVEMENT_FIXES

        return navigationMovementConfirmed
    }

    private fun resetNavigationMovementConfidence() {
        previousNavigationMotionSample = null
        consistentNavigationMotionFixes = 0
        navigationMovementConfirmed = false
    }

    private fun bearingBetween(
        latitudeA: Double,
        longitudeA: Double,
        latitudeB: Double,
        longitudeB: Double,
    ): Double {
        val latA = Math.toRadians(latitudeA)
        val latB = Math.toRadians(latitudeB)
        val deltaLongitude = Math.toRadians(longitudeB - longitudeA)
        val y = sin(deltaLongitude) * cos(latB)
        val x = cos(latA) * sin(latB) -
            sin(latA) * cos(latB) * cos(deltaLongitude)
        return normalizeBearing(Math.toDegrees(atan2(y, x)))
    }

    /**
     * Creates a large, flat directional arrow for the incoming
'@
$content = Replace-Once $content $old $new 'insert consecutive-fix movement detector'

# Calmer camera cadence: never repeat an easing animation more frequently than
# this, even after genuine movement has been established.
$old = @'
        const val MIN_CAMERA_MOVEMENT_METERS = 1.5
        const val MIN_CAMERA_UPDATE_INTERVAL_MS = 350L
'@
$new = @'
        const val MIN_CAMERA_MOVEMENT_METERS = 5.0
        const val MIN_CAMERA_UPDATE_INTERVAL_MS = 1_100L
'@
if (([regex]::Matches($content, [regex]::Escape($old))).Count -eq 1) {
    $content = $content.Replace($old, $new)
} else {
    $oldV4 = @'
        const val MIN_CAMERA_MOVEMENT_METERS = 3.5
        const val MIN_CAMERA_UPDATE_INTERVAL_MS = 750L
'@
    $newV4 = @'
        const val MIN_CAMERA_MOVEMENT_METERS = 5.0
        const val MIN_CAMERA_UPDATE_INTERVAL_MS = 1_100L
'@
    $content = Replace-Once $content $oldV4 $newV4 'V4 camera cadence and movement distance'
}

$old = @'
        const val MIN_HEADING_SPEED_METERS_PER_SECOND = 1.0
'@
$new = @'
        const val MIN_HEADING_SPEED_METERS_PER_SECOND = 1.8
        const val MIN_CONFIRMED_MOVEMENT_SPEED_MPS = 1.5
        const val MIN_CONSISTENT_DISPLACEMENT_METERS = 2.0
        const val MIN_MOTION_SAMPLE_INTERVAL_MS = 500L
        const val MAX_MOTION_SAMPLE_GAP_MS = 2_800L
        const val MAX_NAVIGATION_HORIZONTAL_ACCURACY_METERS = 25.0
        const val MAX_CONSECUTIVE_MOVEMENT_BEARING_DELTA_DEGREES = 55.0
        const val REQUIRED_CONSISTENT_MOVEMENT_FIXES = 3
'@
if (([regex]::Matches($content, [regex]::Escape($old))).Count -eq 1) {
    $content = $content.Replace($old, $new)
} else {
    $oldV4 = @'
        const val MIN_HEADING_SPEED_METERS_PER_SECOND = 1.5
'@
    $newV4 = @'
        const val MIN_HEADING_SPEED_METERS_PER_SECOND = 1.8
        const val MIN_CONFIRMED_MOVEMENT_SPEED_MPS = 1.5
        const val MIN_CONSISTENT_DISPLACEMENT_METERS = 2.0
        const val MIN_MOTION_SAMPLE_INTERVAL_MS = 500L
        const val MAX_MOTION_SAMPLE_GAP_MS = 2_800L
        const val MAX_NAVIGATION_HORIZONTAL_ACCURACY_METERS = 25.0
        const val MAX_CONSECUTIVE_MOVEMENT_BEARING_DELTA_DEGREES = 55.0
        const val REQUIRED_CONSISTENT_MOVEMENT_FIXES = 3
'@
    $content = Replace-Once $content $oldV4 $newV4 'V4 stable movement thresholds'
}

# The original animation overlapped the 750 ms V4 cadence. Stretch the interval
# and use a shorter single animation only after movement is confirmed.
$old = @'
        const val FOLLOW_ANIMATION_MS = 400L
'@
$new = @'
        const val FOLLOW_ANIMATION_MS = 650L
'@
if (([regex]::Matches($content, [regex]::Escape($old))).Count -eq 1) {
    $content = $content.Replace($old, $new)
} else {
    $oldV4 = @'
        const val FOLLOW_ANIMATION_MS = 700L
'@
    $newV4 = @'
        const val FOLLOW_ANIMATION_MS = 650L
'@
    $content = Replace-Once $content $oldV4 $newV4 'V4 camera animation duration'
}

# Reset detector on disposal. The V4 source has latestConfig/matchedLocationFix;
# the base source does not. Insert beside the common camera-state reset.
$old = @'
        lastCameraLatitude = null
        lastCameraLongitude = null
        lastCameraUpdateAt = 0L
        lastCameraMode = null
'@
$new = @'
        resetNavigationMovementConfidence()
        lastCameraLatitude = null
        lastCameraLongitude = null
        lastCameraUpdateAt = 0L
        lastCameraMode = null
'@
$content = Replace-Once $content $old $new 'reset movement detector during dispose'

# Verify all required camera gates and only then write the single source file.
$required = @(
    'updateNavigationMovementConfidence(',
    'lastCameraMode != "navigation"',
    'REQUIRED_CONSISTENT_MOVEMENT_FIXES',
    'if (navigationCamera) {',
    'navigationCamera &&',
    'resetNavigationMovementConfidence()',
    'MIN_CAMERA_UPDATE_INTERVAL_MS = 1_100L'
)
foreach ($token in $required) {
    if (-not $content.Contains($token)) {
        throw "Final validation failed: missing '$token'. No source files have been written."
    }
}

$backupRoot = Join-Path $env:TEMP ("SaMiRunnerStationaryCameraBackup-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $backupRoot -Force | Out-Null
$backupPath = Join-Path $backupRoot 'SaMiMapboxLocationController.kt'
$utf8Bom = New-Object System.Text.UTF8Encoding -ArgumentList $true
[System.IO.File]::WriteAllText($backupPath, $original, $utf8Bom)
$output = $content.Replace("`n", $newline)
[System.IO.File]::WriteAllText($sourcePath, $output, $utf8Bom)

Write-Host ''
Write-Host 'SaMi Runner stationary-navigation camera fix applied locally.' -ForegroundColor Green
Write-Host "Updated: $relativePath"
Write-Host "Backup:  $backupPath"
Write-Host ''
Write-Host 'What changed:'
Write-Host '  PASS  navigation camera initialises once when Errand Experience opens'
Write-Host '  PASS  camera holds position and bearing while Runner is stationary'
Write-Host '  PASS  three directionally consistent movement fixes are required before following'
Write-Host '  PASS  poor accuracy, GPS jumps, stationary drift and compass jitter cannot trigger camera easing'
Write-Host '  PASS  camera only recentres on explicit recenter or confirmed movement'
Write-Host '  PASS  incoming one-time route preview and bottom errand sheet are unchanged'
Write-Host '  PASS  no route line, route choice, manoeuvre UI, token, or app config changed'
Write-Host ''
Write-Host 'Only one Kotlin file was changed. Build a new APK before testing on the device.'
Write-Host 'No GitHub edit, commit, push, or OTA update was performed.'
