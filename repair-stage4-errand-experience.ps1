$ErrorActionPreference = 'Stop'

$repoRoot = (Get-Location).Path
$relativePath = 'apps/runner/src/features/runner-dashboard/components/RunnerErrandExperience.tsx'
$targetPath = Join-Path $repoRoot ($relativePath -replace '/', [IO.Path]::DirectorySeparatorChar)

if (-not (Test-Path -LiteralPath $targetPath)) {
    throw 'Run this script from the SaMi repository root (C:\dev\sami-assist-web).'
}

# The previous Stage 4 attempt created a full pre-patch backup. Use its
# RunnerErrandExperience snapshot so the partially inserted JSX is not layered
# with another patch. Keep a copy of the partial file before restoring it.
$sourceBackup = Get-ChildItem -Path $repoRoot -Directory -Filter '.stage4-navigation-ui-backup-*' |
    Sort-Object LastWriteTime -Descending |
    ForEach-Object {
        $candidate = Join-Path $_.FullName 'file-09.bak'
        if (Test-Path -LiteralPath $candidate) {
            $candidateContent = [IO.File]::ReadAllText($candidate)
            if ($candidateContent.Contains('styles.voiceGuidanceControl') -and $candidateContent.Contains('navigationDistanceLabel')) {
                [PSCustomObject]@{ Path = $candidate; Folder = $_.FullName }
            }
        }
    } |
    Select-Object -First 1

if (-not $sourceBackup) {
    throw 'Could not locate the original RunnerErrandExperience.tsx backup (file-09.bak). No files were changed.'
}

$repairStamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$repairBackupDir = Join-Path $repoRoot ".stage4-navigation-ui-repair-backup-$repairStamp"
New-Item -ItemType Directory -Force -Path $repairBackupDir | Out-Null
Copy-Item -LiteralPath $targetPath -Destination (Join-Path $repairBackupDir 'RunnerErrandExperience.partial.tsx') -Force

$sourceContent = [IO.File]::ReadAllText($sourceBackup.Path)
if (-not $sourceContent.Contains('styles.voiceGuidanceControl')) {
    throw 'The located backup is not the expected pre-UI-patch file. No source file was changed.'
}
[IO.File]::WriteAllText($targetPath, $sourceContent, [Text.UTF8Encoding]::new($false))

function Read-Target {
    return [IO.File]::ReadAllText($targetPath)
}

function Write-Target([string]$Content) {
    $existing = [IO.File]::ReadAllText($targetPath)
    $newline = if ($existing.Contains("`r`n")) { "`r`n" } else { "`n" }
    $Content = $Content.Replace("`r`n", "`n")
    if ($newline -eq "`r`n") { $Content = $Content.Replace("`n", "`r`n") }
    [IO.File]::WriteAllText($targetPath, $Content, [Text.UTF8Encoding]::new($false))
}

function Replace-RegexOnce([string]$Pattern, [string]$Replacement, [string]$Description) {
    $content = Read-Target
    $matches = [regex]::Matches($content, $Pattern)
    if ($matches.Count -ne 1) {
        throw "Patch check failed for '$Description': expected exactly one match, found $($matches.Count). Original snapshot remains saved in $($sourceBackup.Folder)."
    }
    $updated = [regex]::Replace($content, $Pattern, $Replacement, [Text.RegularExpressions.RegexOptions]::Singleline, [TimeSpan]::FromSeconds(2))
    Write-Target $updated
}

# 1. Phone dialer and menu actions use the existing Runner dashboard state.
Replace-RegexOnce '(?m)^\s*BackHandler,\r?\n' "  Alert,`r`n  BackHandler,`r`n  Linking,`r`n" 'Alert and Linking imports'

$destructureReplacement = '$1setVoiceInstruction,' + "`r`n" + '$1voiceGuidanceMuted,' + "`r`n" + '$1setVoiceGuidanceMuted,' + "`r`n" + '$1setCameraFollowing,' + "`r`n" + '$1setMapRecenterRequestId,' + "`r`n" + '$1reportNavigationIssue,' + "`r`n" + '$1loadDashboard,'
Replace-RegexOnce '(?m)^(\s*)setVoiceInstruction,\r?\n\s*voiceGuidanceMuted,\r?\n\s*setVoiceGuidanceMuted,\r?\n\s*loadDashboard,' $destructureReplacement 'dashboard action destructuring'

# 2. Never render the literal "null" in the ETA secondary line.
Replace-RegexOnce '(?m)^([ \t]*): `\$\{navigationDistanceLabel\} · `\$\{arrivalTimeLabel\}`;' '$1: `$${navigationDistanceLabel ?? "Distance pending"} · $${arrivalTimeLabel}`;' 'ETA distance fallback'

# 3. Remove the old mute pill from the sheet; sound control now sits on the map edge.
$mutePattern = '(?s)<Pressable\b(?:(?!</Pressable>).)*?styles\.voiceGuidanceControl(?:(?!</Pressable>).)*?</Pressable>\s*'
$muteContent = Read-Target
$muteMatches = [regex]::Matches($muteContent, $mutePattern)
if ($muteMatches.Count -ne 1) {
    throw "Expected one old sheet voice-guidance control, found $($muteMatches.Count). Original snapshot remains saved in $($sourceBackup.Folder)."
}
Write-Target ([regex]::Replace($muteContent, $mutePattern, "`r`n", [Text.RegularExpressions.RegexOptions]::Singleline))

# 4. Open a three-part collapsed ETA row: customer call | ETA | actions menu.
$summaryOpenPattern = '(?m)^([ \t]*)<View style=\{styles\.sheetSummary\}>$'
$summaryOpenReplacement = @'
$1<View style={{ flexDirection: "row", alignItems: "center", gap: 8, width: "100%" }}>
$1  <Pressable
$1    accessibilityRole="button"
$1    accessibilityLabel="Call customer"
$1    onPress={() => {
$1      const phone = job?.customerPhone?.trim();
$1      if (!phone) {
$1        Alert.alert("Customer phone unavailable", "A contact number has not been provided for this errand.");
$1        return;
$1      }
$1      void Linking.openURL(`tel:${phone}`).catch(() => {
$1        Alert.alert("Call unavailable", "Your device could not open the phone dialer.");
$1      });
$1    }}
$1    style={({ pressed }) => ({ width: 43, height: 43, borderRadius: 22, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.paper, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.7 : 1 })}
$1  >
$1    <Ionicons name="call-outline" size={20} color={colors.text} />
$1  </Pressable>
$1  <View style={[styles.sheetSummary, { flex: 1, minWidth: 0 }]}>
'@
Replace-RegexOnce $summaryOpenPattern $summaryOpenReplacement 'collapsed ETA row opening and customer call control'

# The closing View immediately before offRouteNotice is the ETA summary.
# Add the menu control there and close the enclosing horizontal row.
$summaryClosePattern = '(?m)^([ \t]*)</View>[ \t]*\r?\n(?:[ \t]*\r?\n)?[ \t]*\{offRouteNotice \? \('
$summaryCloseReplacement = @'
$1</View>
$1<Pressable
$1  accessibilityRole="button"
$1  accessibilityLabel="Errand actions menu"
$1  onPress={() => Alert.alert("Navigation options", "Choose an action.", [
$1    { text: voiceGuidanceMuted ? "Unmute voice guidance" : "Mute voice guidance", onPress: () => setVoiceGuidanceMuted((current) => !current) },
$1    { text: "Recenter navigation", onPress: () => { setCameraFollowing(true); setMapRecenterRequestId((current) => current + 1); } },
$1    { text: "Report a road issue", onPress: () => Alert.alert("Report a road issue", "Choose what you can see ahead.", [
$1      { text: "Accident", onPress: () => void reportNavigationIssue("accident").catch((error) => Alert.alert("Report not sent", error instanceof Error ? error.message : "Try again.")) },
$1      { text: "Road hazard", onPress: () => void reportNavigationIssue("road_hazard").catch((error) => Alert.alert("Report not sent", error instanceof Error ? error.message : "Try again.")) },
$1      { text: "Road closure", onPress: () => void reportNavigationIssue("road_closure").catch((error) => Alert.alert("Report not sent", error instanceof Error ? error.message : "Try again.")) },
$1      { text: "Heavy traffic", onPress: () => void reportNavigationIssue("heavy_traffic").catch((error) => Alert.alert("Report not sent", error instanceof Error ? error.message : "Try again.")) },
$1      { text: "Cancel", style: "cancel" },
$1    ]) },
$1    { text: "Close", style: "cancel" },
$1  ])}
$1  style={({ pressed }) => ({ width: 43, height: 43, borderRadius: 22, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.paper, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.7 : 1 })}
$1>
$1  <Ionicons name="menu" size={22} color={colors.text} />
$1</Pressable>
$1</View>
$1
$1{offRouteNotice ? (
'@
Replace-RegexOnce $summaryClosePattern $summaryCloseReplacement 'collapsed ETA row actions menu and wrapper closure'

# 5. Remove the old non-interactive call/menu icons from the customer-name row.
$oldActions = @'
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
$content = Read-Target
$normalized = $content.Replace("`r`n", "`n")
$oldNormalized = $oldActions.Replace("`r`n", "`n")
$count = ([regex]::Matches($normalized, [regex]::Escape($oldNormalized))).Count
if ($count -ne 1) {
    throw "Expected one old customer-row call/menu group, found $count. Original snapshot remains saved in $($sourceBackup.Folder)."
}
$updated = $normalized.Replace($oldNormalized, '')
if ($content.Contains("`r`n")) { $updated = $updated.Replace("`n", "`r`n") }
Write-Target $updated

# 6. Verify all UI elements and state bindings exist exactly where expected.
$final = Read-Target
$checks = @(
    'accessibilityLabel="Call customer"',
    'Linking.openURL(`tel:${phone}`)',
    'accessibilityLabel="Errand actions menu"',
    'setMapRecenterRequestId((current) => current + 1)',
    'reportNavigationIssue("road_hazard")',
    'Distance pending'
)
foreach ($check in $checks) {
    if (-not $final.Contains($check)) {
        throw "Final verification failed: RunnerErrandExperience.tsx is missing '$check'. Original snapshot remains saved in $($sourceBackup.Folder)."
    }
}
if ($final.Contains('styles.voiceGuidanceControl')) {
    throw 'Final verification failed: old sheet mute control remains in the component.'
}
if ($final.Contains('styles.sheetUtilityActions')) {
    throw 'Final verification failed: old customer-row call/menu controls remain in the component.'
}

Write-Host ''
Write-Host 'RunnerErrandExperience.tsx repaired successfully.' -ForegroundColor Green
Write-Host "Restored from source snapshot: $($sourceBackup.Path)"
Write-Host "Partial-file backup: $repairBackupDir"
Write-Host 'The call action opens the phone dialer; the ETA row now has call, ETA, and menu controls.'
Write-Host 'No other source files were modified by this repair script. No commit or push was performed.'
