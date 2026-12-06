$ErrorActionPreference = 'Stop'

$repoRoot = (Get-Location).Path
$relativePath = 'apps/runner/src/features/runner-dashboard/components/RunnerErrandExperience.tsx'
$targetPath = Join-Path $repoRoot ($relativePath -replace '/', [IO.Path]::DirectorySeparatorChar)

if (-not (Test-Path -LiteralPath $targetPath)) {
    throw 'Run this script from the SaMi repository root (C:\dev\sami-assist-web).'
}

# Use the intact pre-navigation-UI snapshot made by the earlier patch script.
# This avoids layering any of the failed partial ETA-row edits on top of one another.
$sourceBackup = Get-ChildItem -Path $repoRoot -Directory -Filter '.stage4-navigation-ui-backup-*' |
    Sort-Object LastWriteTime -Descending |
    ForEach-Object {
        $candidate = Join-Path $_.FullName 'file-09.bak'
        if (Test-Path -LiteralPath $candidate) {
            $candidateText = [IO.File]::ReadAllText($candidate)
            if ($candidateText.Contains('styles.voiceGuidanceControl') -and
                $candidateText.Contains('navigationDistanceLabel') -and
                $candidateText.Contains('styles.sheetUtilityActions')) {
                [PSCustomObject]@{ Path = $candidate; Folder = $_.FullName }
            }
        }
    } |
    Select-Object -First 1

if (-not $sourceBackup) {
    throw 'Could not find the intact RunnerErrandExperience snapshot (file-09.bak). No source file was changed.'
}

$originalCurrent = [IO.File]::ReadAllText($targetPath)
$newline = if ($originalCurrent.Contains("`r`n")) { "`r`n" } else { "`n" }
$working = [IO.File]::ReadAllText($sourceBackup.Path).Replace("`r`n", "`n")

function Replace-ExactOnce {
    param(
        [string]$Content,
        [string]$OldText,
        [string]$NewText,
        [string]$Description
    )
    $count = ([regex]::Matches($Content, [regex]::Escape($OldText))).Count
    if ($count -ne 1) {
        throw "Preflight failed for '$Description': expected one match, found $count. The live source has not been changed."
    }
    return $Content.Replace($OldText, $NewText)
}

# 1. Phone dialer feedback and Linking API. Do not duplicate imports.
$importOld = "  BackHandler,`n"
$importNew = "  Alert,`n  BackHandler,`n  Linking,`n"
$working = Replace-ExactOnce $working $importOld $importNew 'React Native Alert/Linking imports'

# 2. The bottom-right hamburger opens the existing Runner workspace.
# It does not contain compass, sound, or road-report actions: those stay on the map edge.
$destructureOld = "    setVoiceInstruction,`n    voiceGuidanceMuted,`n    setVoiceGuidanceMuted,`n    loadDashboard,`n"
$destructureNew = "    setVoiceInstruction,`n    setWorkspaceExpanded,`n    loadDashboard,`n"
$working = Replace-ExactOnce $working $destructureOld $destructureNew 'dashboard state destructuring'

# 3. Prevent the ETA line from ever rendering a literal null distance.
# Match the whole summary expression with whitespace tolerance. The source has
# had several formatting-only changes, so do not use a literal full-line match.
$etaPattern = '(?s)(const\s+summarySecondary\s*=\s*isWaitingAtPickup\s*\|\|\s*stage\s*===\s*"completion_submitted"\s*\?\s*""\s*:\s*)`\s*\$\{navigationDistanceLabel(?:\s*\?\?\s*"Distance pending")?\}\s*·\s*\$\{arrivalTimeLabel\}`;'
$etaRegex = [regex]::new($etaPattern)
$etaMatches = $etaRegex.Matches($working)
if ($etaMatches.Count -ne 1) {
    throw "Preflight failed for 'ETA distance fallback': expected one summary expression, found $($etaMatches.Count). The live source has not been changed."
}
$etaMatch = $etaMatches[0]
$etaReplacement = $etaMatch.Groups[1].Value + '`' + '${navigationDistanceLabel ?? "Distance pending"} · ${arrivalTimeLabel}' + '`;'
$working = $working.Remove($etaMatch.Index, $etaMatch.Length).Insert($etaMatch.Index, $etaReplacement)

# 4. Remove the old sheet-level mute pill. Sound remains on the map right edge.
$mutePattern = '(?s)<Pressable\b(?:(?!</Pressable>).)*?styles\.voiceGuidanceControl(?:(?!</Pressable>).)*?</Pressable>\s*'
$muteMatches = [regex]::Matches($working, $mutePattern)
if ($muteMatches.Count -ne 1) {
    throw "Preflight failed for the old sheet mute control: expected one match, found $($muteMatches.Count). The live source has not been changed."
}
$working = [regex]::Replace($working, $mutePattern, "`n", [Text.RegularExpressions.RegexOptions]::Singleline)

# 5. Replace the centered-only ETA block with: call | ETA | hamburger.
$summaryOpen = @'
    <View style={styles.sheetSummary}>
'@
$summaryOpenReplacement = @'
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, width: "100%" }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Call customer"
        onPress={() => {
          const phone = job?.customerPhone?.trim();
          if (!phone) {
            Alert.alert("Customer phone unavailable", "A contact number has not been provided for this errand.");
            return;
          }
          void Linking.openURL(`tel:${phone}`).catch(() => {
            Alert.alert("Call unavailable", "Your device could not open the phone dialer.");
          });
        }}
        style={({ pressed }) => ({ width: 43, height: 43, borderRadius: 22, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.paper, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.7 : 1 })}
      >
        <Ionicons name="call-outline" size={20} color={colors.text} />
      </Pressable>

      <View style={[styles.sheetSummary, { flex: 1, minWidth: 0 }]}>
'@
$working = Replace-ExactOnce $working $summaryOpen $summaryOpenReplacement 'collapsed ETA row opening'

# 6. Close the inner ETA summary, place the hamburger at its right edge,
# then close the horizontal row before the off-route notice.
$closePattern = [regex]::new('(?m)^(?<indent>[ \t]*)</View>[ \t]*\r?\n(?:[ \t]*\r?\n)?[ \t]*(?<notice>\{offRouteNotice \? \()')
$closeMatches = $closePattern.Matches($working)
if ($closeMatches.Count -ne 1) {
    throw "Preflight failed for the ETA row closing point: expected one match, found $($closeMatches.Count). The live source has not been changed."
}
$closeMatch = $closeMatches[0]
$indent = $closeMatch.Groups['indent'].Value
$menuClose = @'
</View>
<Pressable
  accessibilityRole="button"
  accessibilityLabel="Open Runner menu"
  accessibilityHint="Opens the existing Runner workspace. Navigation controls remain on the map."
  onPress={() => setWorkspaceExpanded(true)}
  style={({ pressed }) => ({ width: 43, height: 43, borderRadius: 22, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.paper, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.7 : 1 })}
>
  <Ionicons name="menu" size={22} color={colors.text} />
</Pressable>
</View>
{offRouteNotice ? (
'@
$menuClose = $menuClose.Replace("`n", "`n$indent")
$menuClose = $menuClose.TrimEnd([char[]]@([char]13, [char]10))
$working = $working.Remove($closeMatch.Index, $closeMatch.Length).Insert($closeMatch.Index, $indent + $menuClose)

# 7. Remove the old static call/menu icons from the expanded customer row.
$oldCustomerActions = @'
        <View style={styles.sheetUtilityActions}>
          <View
            accessibilityLabel="Call customer"
            style={[
              styles.utilityIcon,
              {
                backgroundColor: colors.paper,
                borderColor: colors.border,
              },
            ]}
          >
            <Ionicons name="call-outline" size={19} color={colors.text} />
          </View>
          <View
            accessibilityLabel="Errand menu"
            style={[
              styles.utilityIcon,
              {
                backgroundColor: colors.paper,
                borderColor: colors.border,
              },
            ]}
          >
            <Ionicons name="menu" size={21} color={colors.text} />
          </View>
        </View>
'@
$working = Replace-ExactOnce $working $oldCustomerActions '' 'old customer-row call/menu icons'

# 8. Validate the complete component before replacing the live file.
$required = @(
    'accessibilityLabel="Call customer"',
    'Linking.openURL(`tel:${phone}`)',
    'accessibilityLabel="Open Runner menu"',
    'onPress={() => setWorkspaceExpanded(true)}',
    'Distance pending'
)
foreach ($token in $required) {
    if (-not $working.Contains($token)) {
        throw "Final preflight failed: missing '$token'. The live source has not been changed."
    }
}
if ($working.Contains('styles.voiceGuidanceControl')) {
    throw 'Final preflight failed: the old sheet-level sound control remains. The live source has not been changed.'
}
if ($working.Contains('<View style={styles.sheetUtilityActions}>')) {
    throw 'Final preflight failed: old customer-row icons remain. The live source has not been changed.'
}
if (([regex]::Matches($working, 'accessibilityLabel="Call customer"')).Count -ne 1) {
    throw 'Final preflight failed: call button count is not exactly one. The live source has not been changed.'
}
if (([regex]::Matches($working, 'accessibilityLabel="Open Runner menu"')).Count -ne 1) {
    throw 'Final preflight failed: hamburger button count is not exactly one. The live source has not been changed.'
}

# 9. Confirm the rest of the Stage 4 UI/API patch and migration are already present.
$mapLayerPath = Join-Path $repoRoot 'apps/runner/src/features/runner-dashboard/components/RunnerDashboardMapLayer.tsx'
$typesPath = Join-Path $repoRoot 'apps/runner/modules/sami-mapbox/src/SaMiMapbox.types.ts'
$hookPath = Join-Path $repoRoot 'apps/runner/src/features/runner-dashboard/useRunnerDashboard.ts'
$reportRoutePath = Join-Path $repoRoot 'app/api/runner/navigation-reports/route.ts'
$migrationPath = Join-Path $repoRoot 'apps/runner/database/migrations/2026-12-07-runner-navigation-reports.sql'
foreach ($requiredPath in @($mapLayerPath, $typesPath, $hookPath, $reportRoutePath, $migrationPath)) {
    if (-not (Test-Path -LiteralPath $requiredPath)) {
        throw "Stage 4 prerequisite is missing: $requiredPath. The RunnerErrandExperience source has not been changed."
    }
}
$mapLayerText = [IO.File]::ReadAllText($mapLayerPath)
$typesText = [IO.File]::ReadAllText($typesPath)
$hookText = [IO.File]::ReadAllText($hookPath)
$reportRouteText = [IO.File]::ReadAllText($reportRoutePath)
$migrationText = [IO.File]::ReadAllText($migrationPath)
$stage4Checks = @(
    [PSCustomObject]@{ Content = $mapLayerText; Token = 'Switch to north-up compass mode'; Description = 'map compass toggle' },
    [PSCustomObject]@{ Content = $mapLayerText; Token = 'voiceGuidanceMuted ? "Unmute voice navigation"'; Description = 'map sound control' },
    [PSCustomObject]@{ Content = $mapLayerText; Token = 'reportNavigationIssue("road_hazard")'; Description = 'map road-report control' },
    [PSCustomObject]@{ Content = $mapLayerText; Token = 'km/h'; Description = 'left-side speedometer' },
    [PSCustomObject]@{ Content = $typesText; Token = 'northUp?: boolean'; Description = 'native north-up prop' },
    [PSCustomObject]@{ Content = $hookText; Token = 'nearbyNavigationReports'; Description = 'nearby road-report state' },
    [PSCustomObject]@{ Content = $reportRouteText; Token = 'export async function POST'; Description = 'road-report API' },
    [PSCustomObject]@{ Content = $migrationText; Token = 'CREATE TABLE IF NOT EXISTS public.runner_navigation_reports'; Description = 'Runner DB migration' }
)
foreach ($check in $stage4Checks) {
    if (-not $check.Content.Contains($check.Token)) {
        throw "Stage 4 prerequisite check failed: $($check.Description). The RunnerErrandExperience source has not been changed."
    }
}

# 10. Keep both the current partial file and the original source snapshot safe.
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupDir = Join-Path $repoRoot ".stage4-navigation-ui-finalize-backup-$stamp"
New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
Copy-Item -LiteralPath $targetPath -Destination (Join-Path $backupDir 'RunnerErrandExperience.before-finalize.tsx') -Force
Copy-Item -LiteralPath $sourceBackup.Path -Destination (Join-Path $backupDir 'RunnerErrandExperience.original-snapshot.tsx') -Force

if ($newline -eq "`r`n") {
    $working = $working.Replace("`n", "`r`n")
}
$tempPath = "$targetPath.stage4-tmp"
[IO.File]::WriteAllText($tempPath, $working, [Text.UTF8Encoding]::new($false))
Move-Item -LiteralPath $tempPath -Destination $targetPath -Force

Write-Host ''
Write-Host 'Stage 4 Runner errand overlay completed.' -ForegroundColor Green
Write-Host 'Bottom overlay: customer call | ETA | hamburger.'
Write-Host 'Hamburger opens the existing Runner workspace.'
Write-Host 'Compass, sound, and road-report controls stay on the right map edge; live speed stays on the left map edge.'
Write-Host 'Old call/menu icons were removed from the customer detail row.'
Write-Host "Backup folder: $backupDir"
Write-Host 'Only RunnerErrandExperience.tsx was written by this finalization script. No commit or push was performed.'
