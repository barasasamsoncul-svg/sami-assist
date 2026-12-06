$ErrorActionPreference = 'Stop'

$repoRoot = (Get-Location).Path
$relativePath = 'apps/runner/src/features/runner-dashboard/components/RunnerErrandExperience.tsx'
$targetPath = Join-Path $repoRoot ($relativePath -replace '/', [IO.Path]::DirectorySeparatorChar)

if (-not (Test-Path -LiteralPath $targetPath)) {
    throw 'Run this script from the SaMi repository root (C:\dev\sami-assist-web).'
}

# This repair intentionally starts from the current file. The previous repair
# restored the original snapshot before stopping, so this file should still
# contain the old sheet-level mute control and static customer-row icons.
$original = [IO.File]::ReadAllText($targetPath)
$newline = if ($original.Contains("`r`n")) { "`r`n" } else { "`n" }
$working = $original.Replace("`r`n", "`n")

function Replace-LiteralOnce {
    param(
        [string]$Content,
        [string]$OldText,
        [string]$NewText,
        [string]$Description
    )

    $count = ([regex]::Matches($Content, [regex]::Escape($OldText))).Count
    if ($count -ne 1) {
        throw "Preflight failed for '$Description': expected exactly one match, found $count. The target file has not been changed."
    }

    return $Content.Replace($OldText, $NewText)
}

# 1. Import Alert and Linking from React Native.
$importOld = @'
  BackHandler,
  PanResponder,
'@
$importNew = @'
  Alert,
  BackHandler,
  Linking,
  PanResponder,
'@
$working = Replace-LiteralOnce $working $importOld $importNew 'React Native imports'

# 2. Add the dashboard actions used by the bottom-sheet menu.
$destructureOld = @'
    setVoiceInstruction,
    voiceGuidanceMuted,
    setVoiceGuidanceMuted,
    loadDashboard,
'@
$destructureNew = @'
    setVoiceInstruction,
    voiceGuidanceMuted,
    setVoiceGuidanceMuted,
    setCameraFollowing,
    setMapRecenterRequestId,
    reportNavigationIssue,
    loadDashboard,
'@
$working = Replace-LiteralOnce $working $destructureOld $destructureNew 'dashboard action destructuring'

# 3. Make the ETA distance null-safe. Match the template literal as one exact
# fragment; do not rely on whitespace or the previous broken regex.
$working = Replace-LiteralOnce $working ': `${navigationDistanceLabel} · ${arrivalTimeLabel}`;' ': `${navigationDistanceLabel ?? "Distance pending"} · ${arrivalTimeLabel}`;' 'ETA distance fallback'

# 4. Remove the former mute button from the sheet. Mute now lives on the map edge.
$mutePattern = '(?s)<Pressable\b(?:(?!</Pressable>).)*?styles\.voiceGuidanceControl(?:(?!</Pressable>).)*?</Pressable>\s*'
$muteRegex = [regex]::new($mutePattern)
$muteMatches = $muteRegex.Matches($working)
if ($muteMatches.Count -ne 1) {
    throw "Preflight failed for 'old sheet voice-guidance control': expected exactly one match, found $($muteMatches.Count). The target file has not been changed."
}
$working = $muteRegex.Replace($working, "`n", 1)

# 5. Open the collapsed ETA row with a functional customer-call control.
$summaryOpenNew = @'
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
$working = Replace-LiteralOnce $working '<View style={styles.sheetSummary}>' $summaryOpenNew 'collapsed ETA row opening'

# 6. Close the inner summary and add the right-side menu before off-route notice.
# The local source has different indentation here from the old patch template,
# so capture and reuse the actual closing indentation.
$menuTemplate = @'
@@INDENT@@</View>
@@INDENT@@<Pressable
@@INDENT@@  accessibilityRole="button"
@@INDENT@@  accessibilityLabel="Errand actions menu"
@@INDENT@@  onPress={() => Alert.alert("Navigation options", "Choose an action.", [
@@INDENT@@    { text: voiceGuidanceMuted ? "Unmute voice guidance" : "Mute voice guidance", onPress: () => setVoiceGuidanceMuted((current) => !current) },
@@INDENT@@    { text: "Recenter navigation", onPress: () => { setCameraFollowing(true); setMapRecenterRequestId((current) => current + 1); } },
@@INDENT@@    { text: "Report a road issue", onPress: () => Alert.alert("Report a road issue", "Choose what you can see ahead.", [
@@INDENT@@      { text: "Accident", onPress: () => void reportNavigationIssue("accident").catch((error) => Alert.alert("Report not sent", error instanceof Error ? error.message : "Try again.")) },
@@INDENT@@      { text: "Road hazard", onPress: () => void reportNavigationIssue("road_hazard").catch((error) => Alert.alert("Report not sent", error instanceof Error ? error.message : "Try again.")) },
@@INDENT@@      { text: "More...", onPress: () => Alert.alert("More road issues", "Choose the issue type.", [
@@INDENT@@        { text: "Road closure", onPress: () => void reportNavigationIssue("road_closure").catch((error) => Alert.alert("Report not sent", error instanceof Error ? error.message : "Try again.")) },
@@INDENT@@        { text: "Heavy traffic", onPress: () => void reportNavigationIssue("heavy_traffic").catch((error) => Alert.alert("Report not sent", error instanceof Error ? error.message : "Try again.")) },
@@INDENT@@        { text: "Cancel", style: "cancel" },
@@INDENT@@      ]) },
@@INDENT@@    ]) },
@@INDENT@@  ])}
@@INDENT@@  style={({ pressed }) => ({ width: 43, height: 43, borderRadius: 22, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.paper, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.7 : 1 })}
@@INDENT@@>
@@INDENT@@  <Ionicons name="menu" size={22} color={colors.text} />
@@INDENT@@</Pressable>
@@INDENT@@</View>
@@INDENT@@{offRouteNotice ? (
'@
$menuPattern = '(?m)^(?<indent>[ \t]*)</View>[ \t]*\r?\n[ \t]*\{offRouteNotice \? \('
$menuRegex = [regex]::new($menuPattern)
$menuMatches = $menuRegex.Matches($working)
if ($menuMatches.Count -ne 1) {
    throw "Preflight failed for 'collapsed ETA row closing and menu': expected exactly one match, found $($menuMatches.Count). The target file has not been changed."
}
$menuMatch = $menuMatches[0]
$menuIndent = $menuMatch.Groups['indent'].Value
$menuReplacement = $menuTemplate.Replace('@@INDENT@@', $menuIndent)
$working = $working.Remove($menuMatch.Index, $menuMatch.Length).Insert($menuMatch.Index, $menuReplacement)

# 7. Remove the old, non-interactive call/menu icons from the expanded customer row.
$oldActionsPattern = '(?s)\s*<View style=\{styles\.sheetUtilityActions\}>.*?<Ionicons name="menu" size=\{21\} color=\{colors\.text\} />\s*</View>\s*</View>'
$oldActionsRegex = [regex]::new($oldActionsPattern)
$oldActionsMatches = $oldActionsRegex.Matches($working)
if ($oldActionsMatches.Count -ne 1) {
    throw "Preflight failed for 'old expanded customer-row icons': expected exactly one match, found $($oldActionsMatches.Count). The target file has not been changed."
}
$working = $oldActionsRegex.Replace($working, '', 1)

# 8. Verify the in-memory result before writing anything.
$required = @(
    'accessibilityLabel="Call customer"',
    'Linking.openURL(`tel:${phone}`)',
    'accessibilityLabel="Errand actions menu"',
    'setMapRecenterRequestId((current) => current + 1)',
    'reportNavigationIssue("road_hazard")',
    'reportNavigationIssue("road_closure")',
    'reportNavigationIssue("heavy_traffic")',
    'Distance pending'
)
foreach ($token in $required) {
    if (-not $working.Contains($token)) {
        throw "Final in-memory validation failed: missing '$token'. The target file has not been changed."
    }
}
if ($working.Contains('styles.voiceGuidanceControl')) {
    throw 'Final in-memory validation failed: old sheet mute control remains. The target file has not been changed.'
}
if ($working.Contains('styles.sheetUtilityActions')) {
    throw 'Final in-memory validation failed: old customer-row icons remain. The target file has not been changed.'
}

# Ensure one backup exists, then atomically replace the source file.
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupDir = Join-Path $repoRoot ".stage4-navigation-ui-repair-backup-$stamp"
New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
$backupPath = Join-Path $backupDir 'RunnerErrandExperience.before-repair.tsx'
Copy-Item -LiteralPath $targetPath -Destination $backupPath -Force

if ($newline -eq "`r`n") {
    $working = $working.Replace("`n", "`r`n")
}
$tempPath = "$targetPath.stage4-tmp"
[IO.File]::WriteAllText($tempPath, $working, [Text.UTF8Encoding]::new($false))
Move-Item -LiteralPath $tempPath -Destination $targetPath -Force

Write-Host ''
Write-Host 'RunnerErrandExperience.tsx repaired successfully.' -ForegroundColor Green
Write-Host "Backup: $backupPath"
Write-Host 'ETA row now contains customer call | ETA | navigation menu.'
Write-Host 'The menu provides mute/unmute, recenter, and road-report categories.'
Write-Host 'No other source files were modified. No commit or push was performed.'
