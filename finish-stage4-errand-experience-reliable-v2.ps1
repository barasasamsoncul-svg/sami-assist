$ErrorActionPreference = 'Stop'

$repoRoot = (Get-Location).Path
$relativePath = 'apps/runner/src/features/runner-dashboard/components/RunnerErrandExperience.tsx'
$targetPath = Join-Path $repoRoot ($relativePath -replace '/', [IO.Path]::DirectorySeparatorChar)

if (-not (Test-Path -LiteralPath $targetPath)) {
    throw 'Run this script from C:\dev\sami-assist-web.'
}

# Always build from the known pre-navigation-UI snapshot, not from a partially
# patched live component. Do not restore or modify any other source file.
$sourceBackup = Get-ChildItem -Path $repoRoot -Directory -Filter '.stage4-navigation-ui-backup-*' |
    Sort-Object LastWriteTime -Descending |
    ForEach-Object {
        $candidate = Join-Path $_.FullName 'file-09.bak'
        if (Test-Path -LiteralPath $candidate) {
            $candidateText = [IO.File]::ReadAllText($candidate)
            if ($candidateText.Contains('const summarySecondary =') -and
                $candidateText.Contains('styles.voiceGuidanceControl') -and
                $candidateText.Contains('styles.sheetUtilityActions')) {
                [PSCustomObject]@{ Path = $candidate; Folder = $_.FullName }
            }
        }
    } |
    Select-Object -First 1

if (-not $sourceBackup) {
    throw 'Could not locate the original file-09.bak snapshot. No source file was changed.'
}

$liveBefore = [IO.File]::ReadAllText($targetPath)
$newline = if ($liveBefore.Contains("`r`n")) { "`r`n" } else { "`n" }
$working = [IO.File]::ReadAllText($sourceBackup.Path).Replace("`r`n", "`n")

function Assert-OneOccurrence {
    param([string]$Text, [string]$Token, [string]$Description)
    $first = $Text.IndexOf($Token, [System.StringComparison]::Ordinal)
    if ($first -lt 0) { throw "Preflight failed: missing $Description. No source file was changed." }
    $second = $Text.IndexOf($Token, $first + $Token.Length, [System.StringComparison]::Ordinal)
    if ($second -ge 0) { throw "Preflight failed: $Description occurs more than once. No source file was changed." }
    return $first
}

function Remove-JsxViewBlock {
    param([string]$Text, [string]$OpeningTag, [string]$Description)
    $start = Assert-OneOccurrence $Text $OpeningTag $Description
    $cursor = $start
    $depth = 0
    while ($true) {
        $nextOpen = $Text.IndexOf('<View', $cursor, [System.StringComparison]::Ordinal)
        $nextClose = $Text.IndexOf('</View>', $cursor, [System.StringComparison]::Ordinal)
        if ($nextClose -lt 0) { throw "Could not find closing View for $Description. No source file was changed." }
        if ($nextOpen -ge 0 -and $nextOpen -lt $nextClose) {
            $depth++
            $cursor = $nextOpen + 5
        } else {
            $depth--
            $cursor = $nextClose + 7
            if ($depth -eq 0) {
                return $Text.Remove($start, $cursor - $start)
            }
        }
    }
}

# 1. Add Alert and Linking to the existing React Native import, only if absent.
$rnImportEnd = $working.IndexOf('} from "react-native";', [System.StringComparison]::Ordinal)
if ($rnImportEnd -lt 0) { throw 'Could not locate the React Native import closing line. No source file was changed.' }
$rnImportStart = $working.LastIndexOf('import {', $rnImportEnd, [System.StringComparison]::Ordinal)
if ($rnImportStart -lt 0) { throw 'Could not locate the React Native import declaration. No source file was changed.' }
$rnImportBlock = $working.Substring($rnImportStart, $rnImportEnd - $rnImportStart)
$importsToAdd = @()
if ($rnImportBlock -notmatch '(?m)^\s*Alert\s*,?\s*$') { $importsToAdd += '  Alert,' }
if ($rnImportBlock -notmatch '(?m)^\s*Linking\s*,?\s*$') { $importsToAdd += '  Linking,' }
if ($importsToAdd.Count -gt 0) {
    $insertImports = "`n" + ($importsToAdd -join "`n")
    $working = $working.Insert($rnImportStart + 'import {'.Length, $insertImports)
}

# 2. Update only this component's dashboard destructuring.
$dashboardEnd = Assert-OneOccurrence $working '} = dashboard;' 'the dashboard destructuring terminator'
$dashboardStart = $working.LastIndexOf('const {', $dashboardEnd, [System.StringComparison]::Ordinal)
if ($dashboardStart -lt 0) { throw 'Could not find dashboard destructuring start. No source file was changed.' }
$dashboardBlock = $working.Substring($dashboardStart, $dashboardEnd - $dashboardStart)
if (-not $dashboardBlock.Contains('setWorkspaceExpanded,')) {
    if (-not $dashboardBlock.Contains('setVoiceInstruction,')) { throw 'setVoiceInstruction anchor missing from dashboard destructuring. No source file was changed.' }
    $dashboardBlock = $dashboardBlock.Replace('setVoiceInstruction,', "setVoiceInstruction,`n    setWorkspaceExpanded,")
}
$dashboardBlock = $dashboardBlock.Replace("    voiceGuidanceMuted,`n", '')
$dashboardBlock = $dashboardBlock.Replace("    setVoiceGuidanceMuted,`n", '')
$working = $working.Remove($dashboardStart, $dashboardEnd - $dashboardStart).Insert($dashboardStart, $dashboardBlock)

# 3. Normalize the ETA distance label first. This also rejects the literal
# strings "null" and "undefined" so neither can appear in the ETA strip.
$distanceStart = Assert-OneOccurrence $working 'const navigationDistanceLabel =' 'the navigation distance declaration'
$distanceEnd = $working.IndexOf(';', $distanceStart, [System.StringComparison]::Ordinal)
if ($distanceEnd -lt 0) { throw 'Could not find the end of the navigation distance declaration. No source file was changed.' }
$distanceReplacement = @'
const navigationDistanceCandidate =
    dashboard.routeRemainingDistance !== "—"
      ? dashboard.routeRemainingDistance
      : formatRouteDistance(
          routeState.routeProjectionRemainingMeters ??
            routeState.distanceRemainingMeters ??
            routeState.routeDistanceMeters,
        );
  const navigationDistanceLabel =
    typeof navigationDistanceCandidate === "string" &&
    navigationDistanceCandidate.trim() !== "" &&
    navigationDistanceCandidate.trim().toLowerCase() !== "null" &&
    navigationDistanceCandidate.trim().toLowerCase() !== "undefined"
      ? navigationDistanceCandidate.trim()
      : null;
'@
$working = $working.Remove($distanceStart, ($distanceEnd - $distanceStart) + 1).Insert($distanceStart, $distanceReplacement)

# 4. Replace the complete ETA summary declaration by boundaries, not a brittle
# regex or a particular whitespace/template-literal spelling.
$etaStart = Assert-OneOccurrence $working 'const summarySecondary =' 'the ETA summary declaration'
$etaEnd = $working.IndexOf(';', $etaStart, [System.StringComparison]::Ordinal)
if ($etaEnd -lt 0) { throw 'Could not find the end of the ETA summary declaration. No source file was changed.' }
$etaReplacement = @'
const summarySecondary =
    isWaitingAtPickup || stage === "completion_submitted"
      ? ""
      : `${navigationDistanceLabel ?? "Distance pending"} · ${arrivalTimeLabel}`;
'@
$working = $working.Remove($etaStart, ($etaEnd - $etaStart) + 1).Insert($etaStart, $etaReplacement)

# 5. Remove the former sheet-level mute pill. Sound is a standalone control on
# the right edge of the map, never inside the hamburger menu.
$muteUse = Assert-OneOccurrence $working 'styles.voiceGuidanceControl,' 'the old sheet-level voice control JSX reference'
$muteOpen = $working.LastIndexOf('<Pressable', $muteUse, [System.StringComparison]::Ordinal)
$muteCloseStart = $working.IndexOf('</Pressable>', $muteUse, [System.StringComparison]::Ordinal)
if ($muteOpen -lt 0 -or $muteCloseStart -lt 0) { throw 'Could not isolate the old sheet-level voice control. No source file was changed.' }
$muteClose = $muteCloseStart + '</Pressable>'.Length
while ($muteClose -lt $working.Length -and ($working[$muteClose] -eq "`r" -or $working[$muteClose] -eq "`n" -or $working[$muteClose] -eq ' ' -or $working[$muteClose] -eq "`t")) { $muteClose++ }
$working = $working.Remove($muteOpen, $muteClose - $muteOpen)

# 6. Turn the collapsed ETA area into exactly: customer call | ETA | hamburger.
$summaryOpen = Assert-OneOccurrence $working '<View style={styles.sheetSummary}>' 'the collapsed ETA summary opening'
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
$working = $working.Remove($summaryOpen, '<View style={styles.sheetSummary}>'.Length).Insert($summaryOpen, $summaryOpenReplacement)

# Insert the hamburger immediately after the inner summary View and before the
# off-route notice; no compass, sound, or report actions are put in this menu.
$noticeStart = Assert-OneOccurrence $working '{offRouteNotice ? (' 'the collapsed off-route notice anchor'
$summaryClose = $working.LastIndexOf('</View>', $noticeStart, [System.StringComparison]::Ordinal)
if ($summaryClose -lt 0) { throw 'Could not find the closing tag for the collapsed ETA summary. No source file was changed.' }
$summaryCloseEnd = $summaryClose + '</View>'.Length
$menuInsert = @'

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open Runner menu"
        accessibilityHint="Opens the Runner workspace. Compass, sound and road-report controls remain on the map."
        onPress={() => setWorkspaceExpanded(true)}
        style={({ pressed }) => ({ width: 43, height: 43, borderRadius: 22, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.paper, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.7 : 1 })}
      >
        <Ionicons name="menu" size={22} color={colors.text} />
      </Pressable>
    </View>
'@
$working = $working.Insert($summaryCloseEnd, $menuInsert)

# 7. Remove the old static call/menu icons from the expanded customer row.
$working = Remove-JsxViewBlock $working '<View style={styles.sheetUtilityActions}>' 'the old expanded customer-row action icons'

# 8. Validate all expected component behavior before touching the live file.
$requiredComponentTokens = @(
    'accessibilityLabel="Call customer"',
    'Linking.openURL(`tel:${phone}`)',
    'accessibilityLabel="Open Runner menu"',
    'onPress={() => setWorkspaceExpanded(true)}',
    'navigationDistanceLabel ?? "Distance pending"'
)
foreach ($token in $requiredComponentTokens) {
    if (-not $working.Contains($token)) { throw "Final preflight failed: component is missing '$token'. No source file was changed." }
}
if ($working.Contains('styles.voiceGuidanceControl')) { throw 'Final preflight failed: old sheet mute pill remains. No source file was changed.' }
if ($working.Contains('styles.sheetUtilityActions')) { throw 'Final preflight failed: old customer-row controls remain. No source file was changed.' }
if (([regex]::Matches($working, 'accessibilityLabel="Call customer"')).Count -ne 1) { throw 'Final preflight failed: expected exactly one customer call button. No source file was changed.' }
if (([regex]::Matches($working, 'accessibilityLabel="Open Runner menu"')).Count -ne 1) { throw 'Final preflight failed: expected exactly one hamburger control. No source file was changed.' }

# 9. Verify that the already-applied map-edge controls and Runner migration are
# present. This prevents declaring this component complete in isolation.
$checks = @(
    @{ Path = 'apps/runner/src/features/runner-dashboard/components/RunnerDashboardMapLayer.tsx'; Token = 'km/h'; Name = 'left-edge live speedometer' },
    @{ Path = 'apps/runner/src/features/runner-dashboard/components/RunnerDashboardMapLayer.tsx'; Token = 'Switch to north-up compass mode'; Name = 'right-edge compass control' },
    @{ Path = 'apps/runner/src/features/runner-dashboard/components/RunnerDashboardMapLayer.tsx'; Token = 'Mute voice navigation'; Name = 'right-edge sound control' },
    @{ Path = 'apps/runner/src/features/runner-dashboard/components/RunnerDashboardMapLayer.tsx'; Token = 'Road reports'; Name = 'right-edge road-report control' },
    @{ Path = 'apps/runner/modules/sami-mapbox/src/SaMiMapbox.types.ts'; Token = 'northUp?: boolean'; Name = 'native north-up camera prop' },
    @{ Path = 'apps/runner/src/features/runner-dashboard/useRunnerDashboard.ts'; Token = 'reportNavigationIssue'; Name = 'road-report dashboard action' },
    @{ Path = 'app/api/runner/navigation-reports/route.ts'; Token = 'export async function POST'; Name = 'road-report API' },
    @{ Path = 'apps/runner/database/migrations/2026-12-07-runner-navigation-reports.sql'; Token = 'runner_navigation_reports'; Name = 'Runner migration in migration directory' },
    @{ Path = 'apps/runner/src/api.ts'; Token = 'customerPhone'; Name = 'active-job customer phone field' },
    @{ Path = 'app/api/runner/jobs/route.ts'; Token = 'customer_phone'; Name = 'active-job phone projection' }
)
foreach ($check in $checks) {
    $checkPath = Join-Path $repoRoot $check.Path
    if (-not (Test-Path -LiteralPath $checkPath)) { throw "Stage 4 preflight failed: missing $($check.Name) at $($check.Path). RunnerErrandExperience was not written." }
    $checkText = [IO.File]::ReadAllText($checkPath)
    if (-not $checkText.Contains($check.Token)) { throw "Stage 4 preflight failed: $($check.Name) was not found in $($check.Path). RunnerErrandExperience was not written." }
}

# 10. Back up both the current live version and the source snapshot, then write
# atomically. This script modifies RunnerErrandExperience.tsx only.
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupDir = Join-Path $repoRoot ".stage4-navigation-ui-finalize-backup-$stamp"
New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
Copy-Item -LiteralPath $targetPath -Destination (Join-Path $backupDir 'RunnerErrandExperience.before-finalize.tsx') -Force
Copy-Item -LiteralPath $sourceBackup.Path -Destination (Join-Path $backupDir 'RunnerErrandExperience.original-snapshot.tsx') -Force

if ($newline -eq "`r`n") { $working = $working.Replace("`n", "`r`n") }
$tempPath = "$targetPath.stage4-tmp"
[IO.File]::WriteAllText($tempPath, $working, [Text.UTF8Encoding]::new($false))
Move-Item -LiteralPath $tempPath -Destination $targetPath -Force

Write-Host ''
Write-Host 'RunnerErrandExperience.tsx finalized successfully.' -ForegroundColor Green
Write-Host 'Bottom overlay: Call | ETA | Hamburger.'
Write-Host 'Map edges: Speed on left; Compass, Sound and Road report on right.'
Write-Host 'The hamburger opens the existing Runner workspace; it does not contain navigation controls.'
Write-Host 'Old call/menu icons were removed from the expanded customer row.'
Write-Host 'Runner migration verified in apps/runner/database/migrations/.'
Write-Host "Backup folder: $backupDir"
Write-Host 'Only RunnerErrandExperience.tsx was changed by this script. No commit or push was performed.'
