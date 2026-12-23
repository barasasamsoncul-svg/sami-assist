[CmdletBinding()]
param(
    [string]$RepoRoot = (Get-Location).Path,
    [switch]$SkipProductionDatabaseRepair
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$ExpectedCommit = '8eabe3f9437f296587880d24ff9248ac09dc78a7'
$VercelProject = 'sami-assist'
$VercelScope = 'barasasamsoncul-svgs-projects'
$VercelTeamId = 'team_yxi71dkqZbJqaIEB4I8kHYCP'
$Timestamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$BackupRoot = Join-Path $env:TEMP "sami-communications-backup-$Timestamp"
$script:BackupMap = @{}
$script:ChangedFiles = [System.Collections.Generic.List[string]]::new()
$Utf8NoBom = [System.Text.UTF8Encoding]::new($false)

function Write-Step([string]$Message) {
    Write-Host "`n=== $Message ===" -ForegroundColor Cyan
}

function Assert-Command([string]$Name) {
    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        throw "Required command '$Name' was not found on PATH."
    }
}

function Backup-File([string]$RelativePath) {
    $fullPath = Join-Path $RepoRoot $RelativePath
    if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
        throw "Expected file is missing: $RelativePath"
    }

    if (-not $script:BackupMap.ContainsKey($RelativePath)) {
        $backupPath = Join-Path $BackupRoot ($RelativePath -replace '[\\/]', '__')
        Copy-Item -LiteralPath $fullPath -Destination $backupPath -Force
        $script:BackupMap[$RelativePath] = $backupPath
    }
}

function Replace-ExactText(
    [string]$RelativePath,
    [string]$OldText,
    [string]$NewText,
    [int]$ExpectedCount = 1
) {
    $fullPath = Join-Path $RepoRoot $RelativePath
    $original = [System.IO.File]::ReadAllText($fullPath)
    $newline = if ($original.Contains("`r`n")) { "`r`n" } else { "`n" }
    $normalized = $original.Replace("`r`n", "`n")
    $oldNormalized = $OldText.Replace("`r`n", "`n")
    $newNormalized = $NewText.Replace("`r`n", "`n")
    $count = [regex]::Matches($normalized, [regex]::Escape($oldNormalized)).Count

    if ($count -ne $ExpectedCount) {
        throw "Safe patch stopped: '$RelativePath' expected $ExpectedCount exact match(es), found $count. No fuzzy replacement was attempted."
    }

    Backup-File $RelativePath
    $updated = $normalized.Replace($oldNormalized, $newNormalized)
    if ($newline -ne "`n") {
        $updated = $updated.Replace("`n", $newline)
    }
    [System.IO.File]::WriteAllText($fullPath, $updated, $Utf8NoBom)
    if (-not $script:ChangedFiles.Contains($RelativePath)) {
        $script:ChangedFiles.Add($RelativePath)
    }
}

function Update-AppJson([string]$RelativePath, [string]$Application) {
    $fullPath = Join-Path $RepoRoot $RelativePath
    $json = Get-Content -LiteralPath $fullPath -Raw | ConvertFrom-Json

    if ($Application -eq 'Customer') {
        if ($json.expo.ios.infoPlist.PSObject.Properties.Name -contains 'UIBackgroundModes') {
            $json.expo.ios.infoPlist.PSObject.Properties.Remove('UIBackgroundModes')
        }
    }
    elseif ($Application -eq 'Runner') {
        if ($json.expo.ios.infoPlist.UIBackgroundModes) {
            $json.expo.ios.infoPlist.UIBackgroundModes = @(
                $json.expo.ios.infoPlist.UIBackgroundModes | Where-Object { $_ -ne 'audio' }
            )
        }
    }
    else {
        throw "Unknown app config target: $Application"
    }

    $json.expo.android.permissions = @(
        $json.expo.android.permissions | Where-Object {
            $_ -ne 'FOREGROUND_SERVICE_MICROPHONE'
        }
    )

    if ($json.expo.android.permissions -notcontains 'RECORD_AUDIO') {
        throw "$Application app.json unexpectedly lacks RECORD_AUDIO. Refusing to save."
    }
    if ($json.expo.android.permissions -notcontains 'MODIFY_AUDIO_SETTINGS') {
        throw "$Application app.json unexpectedly lacks MODIFY_AUDIO_SETTINGS. Refusing to save."
    }
    if ($Application -eq 'Runner' -and $json.expo.ios.infoPlist.UIBackgroundModes -notcontains 'location') {
        throw 'Runner iOS background location mode was not preserved. Refusing to save.'
    }

    Backup-File $RelativePath
    $serialized = ConvertTo-Json -InputObject $json -Depth 100
    [System.IO.File]::WriteAllText($fullPath, ($serialized + [Environment]::NewLine), $Utf8NoBom)
    if (-not $script:ChangedFiles.Contains($RelativePath)) {
        $script:ChangedFiles.Add($RelativePath)
    }
}

function Restore-Backups {
    foreach ($relativePath in $script:BackupMap.Keys) {
        $fullPath = Join-Path $RepoRoot $relativePath
        Copy-Item -LiteralPath $script:BackupMap[$relativePath] -Destination $fullPath -Force
    }
}

function Invoke-External([string]$Executable, [string[]]$Arguments, [string]$WorkingDirectory) {
    Push-Location $WorkingDirectory
    try {
        & $Executable @Arguments
        if ($LASTEXITCODE -ne 0) {
            throw "Command failed ($LASTEXITCODE): $Executable $($Arguments -join ' ')"
        }
    }
    finally {
        Pop-Location
    }
}

function Invoke-ProductionDatabaseRepair {
    $temporaryEnv = Join-Path $env:TEMP "sami-production-$Timestamp.env"
    $databaseScript = Join-Path $env:TEMP "sami-db-repair-$Timestamp.cjs"

    try {
        $vercelLink = Join-Path $RepoRoot '.vercel/project.json'
        if (-not (Test-Path -LiteralPath $vercelLink)) {
            Write-Host 'Linking this checkout to the existing Vercel project (no deployment will be created)...'
            Invoke-External 'npx' @('--yes', 'vercel@latest', 'link', '--yes', '--project', $VercelProject, '--scope', $VercelScope) $RepoRoot
        }
        else {
            $link = Get-Content -LiteralPath $vercelLink -Raw | ConvertFrom-Json
            if ($link.projectName -ne $VercelProject) {
                throw "This checkout is linked to Vercel project '$($link.projectName)', not '$VercelProject'. Refusing to pull another project's production secrets."
            }
            if ($link.orgId -and $link.orgId -ne $VercelTeamId) {
                throw 'The local Vercel project link belongs to a different team. Refusing to pull production secrets.'
            }
        }

        Write-Host 'Pulling production environment variables into a temporary file. Secret values will not be displayed...'
        Invoke-External 'npx' @('--yes', 'vercel@latest', 'env', 'pull', $temporaryEnv, '--environment', 'production', '--yes', '--scope', $VercelScope) $RepoRoot

        if (-not (Test-Path -LiteralPath (Join-Path $RepoRoot 'node_modules/pg'))) {
            throw "The root pg package is not installed at '$RepoRoot\node_modules\pg'. Install the repository's root dependencies before running the database verification."
        }

        $dbCode = @'
const fs = require('fs');
const path = require('path');
const { Client } = require(path.join(process.argv[3], 'node_modules', 'pg'));

function parseEnv(file) {
  const result = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    let value = match[2].trim();
    if (value.startsWith('"') && value.endsWith('"')) {
      try { value = JSON.parse(value); } catch { value = value.slice(1, -1); }
    } else if (value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1);
    }
    result[match[1]] = value;
  }
  return result;
}

async function connect(url, label) {
  if (!url) throw new Error(`${label} database URL is missing from the production Vercel environment.`);
  const client = new Client({
    connectionString: url,
    connectionTimeoutMillis: 15000,
    query_timeout: 20000,
    application_name: 'sami-communications-repair'
  });
  await client.connect();
  return client;
}

async function hasMigration(client, version) {
  const result = await client.query(
    'SELECT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = $1) AS present',
    [version]
  );
  return result.rows[0].present === true;
}

async function applyMigration(client, root, relativeFile, version, label) {
  const wasRecorded = await hasMigration(client, version);
  const file = path.join(root, relativeFile);
  if (!fs.existsSync(file)) throw new Error(`Migration file is missing: ${relativeFile}`);
  // These checked-in migrations use IF NOT EXISTS / ON CONFLICT, so replaying
  // them is safe and also repairs a stale migration ledger if a table is absent.
  await client.query(fs.readFileSync(file, 'utf8'));
  if (!(await hasMigration(client, version))) {
    throw new Error(`${label}: migration SQL completed but its version was not recorded.`);
  }
  console.log(wasRecorded
    ? `${label}: existing schema rechecked with its idempotent migration.`
    : `${label}: missing migration applied from the repository's existing SQL file.`);
}

async function assertColumns(client, table, requiredColumns, label) {
  const result = await client.query(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`,
    [table]
  );
  const columns = new Set(result.rows.map(row => row.column_name));
  const missing = requiredColumns.filter(column => !columns.has(column));
  if (missing.length) throw new Error(`${label}: ${table} is missing required column(s): ${missing.join(', ')}`);
}

async function main() {
  const envFile = process.argv[2];
  const root = process.argv[3];
  const env = parseEnv(envFile);
  let customer;
  let runner;
  try {
    customer = await connect(env.DATABASE_URL, 'Customer');
    const customerIdentity = await customer.query('SELECT current_database() AS database_name');
    const customerDb = customerIdentity.rows[0].database_name;
    if (customerDb !== 'sami-production') {
      throw new Error(`DATABASE_URL resolved to '${customerDb}', not the verified SaMi Customer production database 'sami-production'. No Customer migration was applied.`);
    }
    const customerMigrations = await customer.query("SELECT to_regclass('public.schema_migrations') AS table_name");
    if (!customerMigrations.rows[0].table_name) throw new Error('Customer production database has no public.schema_migrations table. Refusing to invent migration state.');

    await applyMigration(
      customer,
      root,
      'database/migrations/2026-12-22-customer-runner-push-devices.sql',
      '2026-12-22-customer-runner-push-devices',
      'Customer push-device storage'
    );
    await assertColumns(customer, 'notification_push_devices', [
      'id', 'account_type', 'account_id', 'expo_push_token', 'device_platform',
      'is_active', 'last_seen_at', 'created_at', 'updated_at'
    ], 'Customer production');

    runner = await connect(env.RUNNER_DATABASE_URL, 'Runner');
    const runnerIdentity = await runner.query('SELECT current_database() AS database_name');
    const runnerDb = runnerIdentity.rows[0].database_name;
    if (runnerDb === customerDb) throw new Error('RUNNER_DATABASE_URL unexpectedly points to the Customer production database. Refusing cross-application migration.');
    const runnerMigrations = await runner.query("SELECT to_regclass('public.schema_migrations') AS table_name");
    if (!runnerMigrations.rows[0].table_name) throw new Error('Runner database has no public.schema_migrations table. Refusing to invent migration state.');

    const runnerMigrationsToCheck = [
      ['apps/runner/database/migrations/2026-12-12-runner-errand-messaging.sql', '2026-12-12-runner-errand-messaging', 'Runner messaging'],
      ['apps/runner/database/migrations/2026-12-20-runner-job-voice-calls.sql', '2026-12-20-runner-job-voice-calls', 'Runner voice calls'],
      ['apps/runner/database/migrations/2026-12-20-runner-message-read-receipts.sql', '2026-12-20-runner-message-read-receipts', 'Customer read receipts'],
      ['apps/runner/database/migrations/2026-12-22-runner-message-read-receipts.sql', '2026-12-22-runner-message-read-receipts', 'Runner read receipts']
    ];
    for (const [file, version, label] of runnerMigrationsToCheck) {
      await applyMigration(runner, root, file, version, label);
    }

    const runnerTables = await runner.query(`
      SELECT
        to_regclass('public.runner_job_messages') AS messages,
        to_regclass('public.runner_job_voice_calls') AS calls,
        to_regclass('public.runner_job_voice_signals') AS signals
    `);
    const row = runnerTables.rows[0];
    if (!row.messages || !row.calls || !row.signals) {
      throw new Error('Runner database is still missing one or more required messaging/voice-call tables after applying the tracked migrations.');
    }
    await assertColumns(runner, 'runner_job_messages', [
      'id', 'job_id', 'customer_errand_ref', 'runner_id', 'sender_type',
      'sender_ref', 'sender_name', 'message', 'created_at', 'customer_read_at', 'runner_read_at'
    ], 'Runner database');
    await assertColumns(runner, 'runner_job_voice_calls', [
      'id', 'job_id', 'customer_errand_ref', 'customer_id', 'runner_id',
      'caller_type', 'caller_ref', 'callee_type', 'callee_ref', 'status',
      'created_at', 'answered_at', 'ended_at', 'updated_at'
    ], 'Runner database');
    await assertColumns(runner, 'runner_job_voice_signals', [
      'id', 'call_id', 'from_type', 'from_ref', 'signal_type', 'payload', 'created_at'
    ], 'Runner database');

    console.log(`Customer database verified: ${customerDb}; push-device table and columns are ready.`);
    console.log(`Runner database verified: ${runnerDb}; messaging, receipts and voice-call schemas are ready.`);
  } finally {
    if (runner) await runner.end().catch(() => undefined);
    if (customer) await customer.end().catch(() => undefined);
  }
}

main().catch(error => {
  console.error(`Database preflight failed: ${error.message}`);
  process.exitCode = 1;
});
'@
        [System.IO.File]::WriteAllText($databaseScript, $dbCode, $Utf8NoBom)
        & node $databaseScript $temporaryEnv $RepoRoot
        if ($LASTEXITCODE -ne 0) {
            throw 'Production database verification/repair failed. No application source files have been changed.'
        }
    }
    finally {
        if (Test-Path -LiteralPath $temporaryEnv) { Remove-Item -LiteralPath $temporaryEnv -Force }
        if (Test-Path -LiteralPath $databaseScript) { Remove-Item -LiteralPath $databaseScript -Force }
    }
}

$validationSucceeded = $false
$envFileToClean = $null

try {
    Write-Step 'Preflight: repository and toolchain'
    if (-not (Test-Path -LiteralPath (Join-Path $RepoRoot '.git'))) {
        throw "Run this script from the SaMi repository root, or pass -RepoRoot. Current path: $RepoRoot"
    }
    Assert-Command 'git'
    Assert-Command 'node'
    Assert-Command 'npm'
    Assert-Command 'npx'

    $RepoRoot = (& git -C $RepoRoot rev-parse --show-toplevel).Trim()
    if ($LASTEXITCODE -ne 0) { throw 'Could not resolve the Git repository root.' }

    $nodeVersion = (& node --version).Trim()
    $npmVersion = (& npm --version).Trim()
    Write-Host "Node: $nodeVersion | npm: $npmVersion"

    Write-Step 'Preflight: latest verified main commit'
    Invoke-External 'git' @('fetch', 'origin', 'main') $RepoRoot
    $localHead = (& git -C $RepoRoot rev-parse HEAD).Trim()
    $remoteHead = (& git -C $RepoRoot rev-parse origin/main).Trim()
    if ($localHead -ne $remoteHead) {
        throw "Local HEAD ($localHead) is not equal to origin/main ($remoteHead). Pull the latest main first; this script will not patch an older or divergent tree."
    }
    if ($remoteHead -ne $ExpectedCommit) {
        throw "origin/main is now $remoteHead, while this repair was prepared for verified commit $ExpectedCommit. No files were changed; the repair needs to be re-based against the newer source."
    }
    Write-Host "Verified source commit: $remoteHead"

    $targetPaths = @(
      'apps/mobile/app.json',
      'apps/runner/app.json',
      'apps/runner/package.json',
      'apps/runner/package-lock.json',
      'apps/mobile/app/(app)/errand/[id]/messages.tsx',
      'apps/runner/app/(app)/errand/[id]/messages.tsx',
      'apps/mobile/src/features/errands/customer-voice-call.ts',
      'apps/runner/app/(app)/errand/[id]/voice-call.tsx',
      'apps/runner/src/features/runner-voice-calls/RunnerIncomingVoiceCallListener.tsx',
      'lib/notifications/expo-push.ts',
      'app/api/customer/errands/[id]/voice-call/route.ts',
      'app/api/runner/jobs/[id]/voice-call/route.ts'
    )
    $literalTargetPaths = @($targetPaths | ForEach-Object { ":(literal)$_" })
    $dirtyTargets = @(& git -C $RepoRoot status --porcelain -- $literalTargetPaths)
    if ($dirtyTargets.Count -gt 0) {
        $details = $dirtyTargets -join [Environment]::NewLine
        throw "One or more files this script needs to patch already have local changes. Nothing was overwritten:`n$details"
    }

    if (-not $SkipProductionDatabaseRepair) {
        Write-Step 'Production database: verify/apply the existing tracked migrations'
        Invoke-ProductionDatabaseRepair
    }
    else {
        Write-Warning 'Production database repair was explicitly skipped. Source and build checks will still run, but the production push-device table is not verified by this run.'
    }

    New-Item -ItemType Directory -Path $BackupRoot -Force | Out-Null

    Write-Step 'Patch: push notification expiry'
    $PatchOld = @'
  body: string;
  data: Record<string, string>;
};
'@
    $PatchNew = @'
  body: string;
  data: Record<string, string>;
  ttlSeconds?: number;
};
'@
    Replace-ExactText 'lib/notifications/expo-push.ts' $PatchOld $PatchNew
    $PatchOld = @'
    if (devices.rows.length === 0) {
      return;
    }

    for (
'@

    $PatchNew = @'
    if (devices.rows.length === 0) {
      return;
    }

    const requestedTtl = input.ttlSeconds ?? 86400;
    const ttlSeconds = Number.isFinite(requestedTtl)
      ? Math.min(86400, Math.max(1, Math.floor(requestedTtl)))
      : 86400;

    for (
'@

    Replace-ExactText 'lib/notifications/expo-push.ts' $PatchOld $PatchNew
    $PatchOld = @'
        channelId: "messages",
        ttl: 86400,
        data: input.data,
'@

    $PatchNew = @'
        channelId: "messages",
        ttl: ttlSeconds,
        data: input.data,
'@

    Replace-ExactText 'lib/notifications/expo-push.ts' $PatchOld $PatchNew
    $PatchOld = @'
    body: "Customer is calling you.",
    data: {
'@

    $PatchNew = @'
    body: "Customer is calling you.",
    ttlSeconds: 45,
    data: {
'@

    Replace-ExactText 'app/api/customer/errands/[id]/voice-call/route.ts' $PatchOld $PatchNew
    $PatchOld = @'
    body: "Your Runner is calling you.",
    data: {
'@

    $PatchNew = @'
    body: "Your Runner is calling you.",
    ttlSeconds: 45,
    data: {
'@

    Replace-ExactText 'app/api/runner/jobs/[id]/voice-call/route.ts' $PatchOld $PatchNew
    Write-Step 'Patch: server-side call failure state'
    $PatchOld = @'
    if (action === "end" || action === "reject") {
'@
    $PatchNew = @'
    if (action === "end" || action === "reject" || action === "fail") {
'@
    Replace-ExactText 'app/api/customer/errands/[id]/voice-call/route.ts' $PatchOld $PatchNew
    $PatchOld = @'
        const nextStatus =
          action === "reject" ? "rejected" : "ended";
'@
    $PatchNew = @'
        const nextStatus =
          action === "reject" ? "rejected" : action === "fail" ? "failed" : "ended";
'@
    Replace-ExactText 'app/api/customer/errands/[id]/voice-call/route.ts' $PatchOld $PatchNew
    $PatchOld = @'
    if (action === "reject" || action === "end") {
'@
    $PatchNew = @'
    if (action === "reject" || action === "end" || action === "fail") {
'@
    Replace-ExactText 'app/api/runner/jobs/[id]/voice-call/route.ts' $PatchOld $PatchNew
    $PatchOld = @'
        const nextStatus =
          action === "reject" ? "rejected" : "ended";
'@
    $PatchNew = @'
        const nextStatus =
          action === "reject" ? "rejected" : action === "fail" ? "failed" : "ended";
'@
    Replace-ExactText 'app/api/runner/jobs/[id]/voice-call/route.ts' $PatchOld $PatchNew
    Write-Step 'Patch: recover transient call disconnects and close genuinely failed calls'
    $PatchOld = @'
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let pollBusy = false;
'@
    $PatchNew = @'
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let disconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pollBusy = false;
'@
    Replace-ExactText 'apps/mobile/src/features/errands/customer-voice-call.ts' $PatchOld $PatchNew
    $PatchOld = @'
      setRemoteAudioReady(false);
    }

    async function requestMicrophonePermission() {
'@

    $PatchNew = @'
      setRemoteAudioReady(false);
    }

    function terminateFailedConnection() {
      const activeCallId = callIdRef.current;
      const activeStatus = callStatusRef.current;

      if (activeCallId && activeStatus && !isTerminal(activeStatus)) {
        void apiRequest(endpoint, {
          method: "POST",
          body: { action: "fail", callId: activeCallId },
        }).catch((cause) => {
          console.warn(
            "[SaMi Customer Voice] Failed-call status update failed.",
            cause instanceof Error ? cause.message : "Unknown error",
          );
        });
      }

      if (cancelled) return;

      callStatusRef.current = "failed";
      setCall((current) => current ? { ...current, status: "failed" } : current);
      setPeerState("failed");
      setError("The call connection was lost. Please try again.");
      stopLocalCallResources();
    }

    async function requestMicrophonePermission() {
'@

    Replace-ExactText 'apps/mobile/src/features/errands/customer-voice-call.ts' $PatchOld $PatchNew
    $PatchOld = @'
        peer.onconnectionstatechange = () => {
          const state =
            peer.connectionState ||
            peer.iceConnectionState ||
            "new";

          if (cancelled) return;

          setPeerState(state);

          if (state === "connected") {
            if (!connectedAtRef.current) {
              connectedAtRef.current = Date.now();
            }

            setError("");
          } else if (
            state === "failed" ||
            state === "disconnected"
          ) {
            console.warn(
              `[SaMi Customer Voice] WebRTC connection state: ${state}.`,
            );
          }
        };
'@

    $PatchNew = @'
        peer.onconnectionstatechange = () => {
          const state =
            peer.connectionState ||
            peer.iceConnectionState ||
            "new";

          if (cancelled) return;

          setPeerState(state);

          if (state === "connected") {
            if (disconnectTimer) {
              clearTimeout(disconnectTimer);
              disconnectTimer = null;
            }
            if (!connectedAtRef.current) {
              connectedAtRef.current = Date.now();
            }
            setError("");
          } else if (state === "disconnected") {
            if (!disconnectTimer) {
              disconnectTimer = setTimeout(() => {
                disconnectTimer = null;
                if (!cancelled && peer.connectionState === "disconnected") {
                  terminateFailedConnection();
                }
              }, 15000);
            }
          } else if (state === "failed") {
            if (disconnectTimer) {
              clearTimeout(disconnectTimer);
              disconnectTimer = null;
            }
            terminateFailedConnection();
          } else if (disconnectTimer) {
            clearTimeout(disconnectTimer);
            disconnectTimer = null;
          }
        };
'@

    Replace-ExactText 'apps/mobile/src/features/errands/customer-voice-call.ts' $PatchOld $PatchNew
    $PatchOld = @'
    return () => {
      cancelled = true;
      startedRef.current = false;
      stopAudioSession();

      if (pollTimer) clearInterval(pollTimer);
'@

    $PatchNew = @'
    return () => {
      const cleanupCallId = callIdRef.current;
      const cleanupStatus = callStatusRef.current;
      if (
        !finishingRef.current &&
        cleanupCallId &&
        cleanupStatus &&
        !isTerminal(cleanupStatus)
      ) {
        void apiRequest(endpoint, {
          method: "POST",
          body: { action: "end", callId: cleanupCallId },
        }).catch(() => undefined);
      }

      cancelled = true;
      startedRef.current = false;
      stopAudioSession();

      if (disconnectTimer) clearTimeout(disconnectTimer);
      if (pollTimer) clearInterval(pollTimer);
'@

    Replace-ExactText 'apps/mobile/src/features/errands/customer-voice-call.ts' $PatchOld $PatchNew
    $PatchOld = @'
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let pollBusy = false;
'@

    $PatchNew = @'
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let disconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pollBusy = false;
'@

    Replace-ExactText 'apps/runner/app/(app)/errand/[id]/voice-call.tsx' $PatchOld $PatchNew
    $PatchOld = @'
      setRemoteAudioReady(false);
    }

    async function flushRemoteCandidates(
'@

    $PatchNew = @'
      setRemoteAudioReady(false);
    }

    function terminateFailedConnection() {
      const activeCallId = callIdRef.current;
      const activeStatus = callStatusRef.current;

      if (activeCallId && activeStatus && !isTerminal(activeStatus)) {
        void apiRequest(endpoint, {
          method: "POST",
          body: { action: "fail", callId: activeCallId },
        }).catch((cause) => {
          console.warn(
            "[SaMi Runner Voice] Failed-call status update failed.",
            cause instanceof Error ? cause.message : "Unknown error",
          );
        });
      }

      if (cancelled) return;

      callStatusRef.current = "failed";
      setCall((current) => current ? { ...current, status: "failed" } : current);
      setPeerState("failed");
      setError("The call connection was lost. Please try again.");
      stopLocalCallResources();
    }

    async function flushRemoteCandidates(
'@

    Replace-ExactText 'apps/runner/app/(app)/errand/[id]/voice-call.tsx' $PatchOld $PatchNew
    $PatchOld = @'
        peer.onconnectionstatechange = () => {
          const state =
            peer.connectionState ||
            peer.iceConnectionState ||
            "new";

          if (cancelled) return;

          setPeerState(state);

          if (state === "connected") {
            if (!connectedAtRef.current) {
              connectedAtRef.current = Date.now();
            }

            setError("");
          } else if (
            state === "failed" ||
            state === "disconnected"
          ) {
            console.warn(
              `[SaMi Runner Voice] WebRTC connection state: ${state}.`,
            );
          }
        };
'@

    $PatchNew = @'
        peer.onconnectionstatechange = () => {
          const state =
            peer.connectionState ||
            peer.iceConnectionState ||
            "new";

          if (cancelled) return;

          setPeerState(state);

          if (state === "connected") {
            if (disconnectTimer) {
              clearTimeout(disconnectTimer);
              disconnectTimer = null;
            }
            if (!connectedAtRef.current) {
              connectedAtRef.current = Date.now();
            }
            setError("");
          } else if (state === "disconnected") {
            if (!disconnectTimer) {
              disconnectTimer = setTimeout(() => {
                disconnectTimer = null;
                if (!cancelled && peer.connectionState === "disconnected") {
                  terminateFailedConnection();
                }
              }, 15000);
            }
          } else if (state === "failed") {
            if (disconnectTimer) {
              clearTimeout(disconnectTimer);
              disconnectTimer = null;
            }
            terminateFailedConnection();
          } else if (disconnectTimer) {
            clearTimeout(disconnectTimer);
            disconnectTimer = null;
          }
        };
'@

    Replace-ExactText 'apps/runner/app/(app)/errand/[id]/voice-call.tsx' $PatchOld $PatchNew
    $PatchOld = @'
   return () => {
  cancelled = true;

  stopAudioSession();

  if (pollTimer) clearInterval(pollTimer);
'@

    $PatchNew = @'
   return () => {
  const cleanupCallId = callIdRef.current;
  const cleanupStatus = callStatusRef.current;
  if (
    !finishingRef.current &&
    cleanupCallId &&
    cleanupStatus &&
    !isTerminal(cleanupStatus)
  ) {
    void apiRequest(endpoint, {
      method: "POST",
      body: { action: "end", callId: cleanupCallId },
    }).catch(() => undefined);
  }

  cancelled = true;

  stopAudioSession();

  if (disconnectTimer) clearTimeout(disconnectTimer);
  if (pollTimer) clearInterval(pollTimer);
'@

    Replace-ExactText 'apps/runner/app/(app)/errand/[id]/voice-call.tsx' $PatchOld $PatchNew
    Write-Step 'Patch: Runner incoming-call polling only while foregrounded'
    $PatchOld = @'
import {
  ActivityIndicator,
'@
    $PatchNew = @'
import {
  AppState,
  ActivityIndicator,
'@
    Replace-ExactText 'apps/runner/src/features/runner-voice-calls/RunnerIncomingVoiceCallListener.tsx' $PatchOld $PatchNew
    $PatchOld = @'
  const pollBusyRef = useRef(false);
  const handledCallIdsRef = useRef<Set<string>>(new Set());

  const pollIncomingCalls = useCallback(async () => {
    if (pollBusyRef.current) return;
'@
    $PatchNew = @'
  const pollBusyRef = useRef(false);
  const handledCallIdsRef = useRef<Set<string>>(new Set());
  const appStateRef = useRef(AppState.currentState);

  const pollIncomingCalls = useCallback(async () => {
    if (pollBusyRef.current || appStateRef.current !== "active") return;
'@
    Replace-ExactText 'apps/runner/src/features/runner-voice-calls/RunnerIncomingVoiceCallListener.tsx' $PatchOld $PatchNew
    $PatchOld = @'
  useEffect(() => {
    void pollIncomingCalls();

    const timer = setInterval(() => {
      void pollIncomingCalls();
    }, 4000);

    return () => {
      clearInterval(timer);
    };
  }, [pollIncomingCalls]);
'@
    $PatchNew = @'
  useEffect(() => {
    void pollIncomingCalls();

    const timer = setInterval(() => {
      if (appStateRef.current === "active") {
        void pollIncomingCalls();
      }
    }, 4000);

    const subscription = AppState.addEventListener("change", (nextState) => {
      appStateRef.current = nextState;
      if (nextState === "active") {
        void pollIncomingCalls();
      }
    });

    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [pollIncomingCalls]);
'@
    Replace-ExactText 'apps/runner/src/features/runner-voice-calls/RunnerIncomingVoiceCallListener.tsx' $PatchOld $PatchNew
    Write-Step 'Patch: optimistic chat delivery in both apps'
    $PatchOld = @'
          setMessages(nextMessages);
          setChatError("");
'@
    $PatchNew = @'
          setMessages((current) => {
            const pendingMessages = current.filter((item) => item.id.startsWith("pending-"));
            return [...nextMessages, ...pendingMessages];
          });
          setChatError("");
'@
    Replace-ExactText 'apps/mobile/app/(app)/errand/[id]/messages.tsx' $PatchOld $PatchNew
    $PatchOld = @'
const sendMessage = useCallback(async () => {
  const message = draft.trim();

  if (
    conversationUnavailable ||
    !errandId ||
    !message ||
    sending
  ) {
    return;
  }

  setSending(true);
  setChatError("");

  try {
    const sentMessage =
      await sendCustomerRunnerMessage(
        errandId,
        message,
      );

    setMessages((current) => {
      if (
        current.some(
          (item) => item.id === sentMessage.id,
        )
      ) {
        return current;
      }

      return [...current, sentMessage];
    });

    setDraft("");
  } catch (cause) {
    if (isConversationUnavailable(cause)) {
      setConversationUnavailable(true);
      setConversation(null);
      setMessages([]);
      setDraft("");
      setCallOptionsOpen(false);
      setChatError("");
      return;
    }

    setChatError(
      cause instanceof Error
        ? cause.message
        : "Your message could not be sent. Please try again.",
    );
  } finally {
    setSending(false);
  }
}, [
  errandId,
  draft,
  sending,
  conversationUnavailable,
]);
'@

    $PatchNew = @'
const sendMessage = useCallback(async () => {
  const message = draft.trim();

  if (
    conversationUnavailable ||
    !errandId ||
    !message ||
    sending
  ) {
    return;
  }

  const pendingMessageId = `pending-${Date.now()}`;
  const optimisticMessage: CustomerRunnerMessage = {
    id: pendingMessageId,
    senderType: "customer",
    senderRef: conversation?.customer.id ?? "customer",
    senderName: conversation?.customer.name ?? "You",
    message,
    createdAt: new Date().toISOString(),
    readAt: null,
  };

  setSending(true);
  setChatError("");
  setMessages((current) => [...current, optimisticMessage]);
  setDraft("");

  try {
    const sentMessage = await sendCustomerRunnerMessage(errandId, message);

    setMessages((current) => {
      const withoutPending = current.filter((item) => item.id !== pendingMessageId);
      if (withoutPending.some((item) => item.id === sentMessage.id)) {
        return withoutPending;
      }
      return [...withoutPending, sentMessage];
    });
  } catch (cause) {
    setMessages((current) => current.filter((item) => item.id !== pendingMessageId));
    setDraft((current) => current || message);

    if (isConversationUnavailable(cause)) {
      setConversationUnavailable(true);
      setConversation(null);
      setMessages([]);
      setDraft("");
      setCallOptionsOpen(false);
      setChatError("");
      return;
    }

    setChatError(
      cause instanceof Error
        ? cause.message
        : "Your message could not be sent. Please try again.",
    );
  } finally {
    setSending(false);
  }
}, [
  errandId,
  draft,
  sending,
  conversationUnavailable,
  conversation,
]);
'@

    Replace-ExactText 'apps/mobile/app/(app)/errand/[id]/messages.tsx' $PatchOld $PatchNew
    $PatchOld = @'
      setMessages(nextMessages);

      if (unreadCount > 0) {
'@

    $PatchNew = @'
      setMessages((current) => {
        const pendingMessages = current.filter((item) => item.id.startsWith("pending-"));
        return [...nextMessages, ...pendingMessages];
      });

      if (unreadCount > 0) {
'@

    Replace-ExactText 'apps/runner/app/(app)/errand/[id]/messages.tsx' $PatchOld $PatchNew
    $PatchOld = @'
  const sendMessage = useCallback(async () => {
    const message = draft.trim();

    if (
      conversationUnavailable ||
      !endpoint ||
      !message ||
      sending
    ) {
      return;
    }

    setSending(true);

    try {
      const result = await apiRequest<{ message: ConversationMessage }>(
        endpoint,
        {
          method: "POST",
          body: { message },
        },
      );

      setMessages((current) => {
        if (current.some((item) => item.id === result.message.id)) {
          return current;
        }

        return [...current, result.message];
      });

      setDraft("");
    } catch (cause) {
      if (isConversationUnavailable(cause)) {
        setConversationUnavailable(true);
        setConversation(null);
        setMessages([]);
        setDraft("");
        setCallOptionsOpen(false);
        return;
      }

      showOverlay({
        type: "error",
        title: "Message not sent",
        message: readableError(
          cause,
          "Your message could not be sent. Please try again.",
        ),
        primaryAction: {
          label: "Try again",
          onClick: () => void sendMessage(),
        },
        secondaryAction: {
          label: "Close",
        },
      });
    } finally {
      setSending(false);
    }
  }, [
    draft,
    endpoint,
    sending,
    showOverlay,
    conversationUnavailable,
  ]);
'@

    $PatchNew = @'
  const sendMessage = useCallback(async () => {
    const message = draft.trim();

    if (
      conversationUnavailable ||
      !endpoint ||
      !message ||
      sending
    ) {
      return;
    }

    const pendingMessageId = `pending-${Date.now()}`;
    const optimisticMessage: ConversationMessage = {
      id: pendingMessageId,
      senderType: "runner",
      senderRef: conversation?.runner.id ?? "runner",
      senderName: conversation?.runner.name ?? "You",
      message,
      createdAt: new Date().toISOString(),
      readAt: null,
    };

    setSending(true);
    setMessages((current) => [...current, optimisticMessage]);
    setDraft("");

    try {
      const result = await apiRequest<{ message: ConversationMessage }>(
        endpoint,
        {
          method: "POST",
          body: { message },
        },
      );

      setMessages((current) => {
        const withoutPending = current.filter((item) => item.id !== pendingMessageId);
        if (withoutPending.some((item) => item.id === result.message.id)) {
          return withoutPending;
        }
        return [...withoutPending, result.message];
      });
    } catch (cause) {
      setMessages((current) => current.filter((item) => item.id !== pendingMessageId));
      setDraft((current) => current || message);

      if (isConversationUnavailable(cause)) {
        setConversationUnavailable(true);
        setConversation(null);
        setMessages([]);
        setDraft("");
        setCallOptionsOpen(false);
        return;
      }

      showOverlay({
        type: "error",
        title: "Message not sent",
        message: readableError(
          cause,
          "Your message could not be sent. Please try again.",
        ),
        primaryAction: {
          label: "Try again",
          onClick: () => void sendMessage(),
        },
        secondaryAction: {
          label: "Close",
        },
      });
    } finally {
      setSending(false);
    }
  }, [
    draft,
    endpoint,
    sending,
    showOverlay,
    conversationUnavailable,
    conversation,
  ]);
'@

    Replace-ExactText 'apps/runner/app/(app)/errand/[id]/messages.tsx' $PatchOld $PatchNew
    Write-Step 'Patch: app permissions for foreground-only in-app calls'
    Update-AppJson 'apps/mobile/app.json' 'Customer'
    Update-AppJson 'apps/runner/app.json' 'Runner'

    Write-Step 'Patch: deactivate push tokens rejected as unregistered'
    $PatchOld = @'
      tickets.forEach((ticket, index) => {
        if (ticket.status === "error") {
          console.warn(
            "[SaMi Push] Expo rejected a notification ticket.",
            {
              deviceId: batch[index]?.id,
              error: ticket.details?.error ?? "unknown",
              message: ticket.message ?? "No details supplied.",
            },
          );
        }
      });
'@
    $PatchNew = @'
      const invalidDeviceIds = tickets.reduce<string[]>((ids, ticket, index) => {
        if (
          ticket.status === "error" &&
          ticket.details?.error === "DeviceNotRegistered" &&
          batch[index]?.id
        ) {
          ids.push(batch[index]!.id);
        }
        return ids;
      }, []);

      tickets.forEach((ticket, index) => {
        if (ticket.status === "error") {
          console.warn(
            "[SaMi Push] Expo rejected a notification ticket.",
            {
              deviceId: batch[index]?.id,
              error: ticket.details?.error ?? "unknown",
              message: ticket.message ?? "No details supplied.",
            },
          );
        }
      });

      if (invalidDeviceIds.length > 0) {
        await query(
          `UPDATE public.notification_push_devices
           SET is_active = false, updated_at = now()
           WHERE id = ANY($1::uuid[])`,
          [invalidDeviceIds],
        );
      }
'@
    Replace-ExactText 'lib/notifications/expo-push.ts' $PatchOld $PatchNew
    Write-Step 'Update Runner Expo SDK-compatible package versions'
    Backup-File 'apps/runner/package.json'
    Backup-File 'apps/runner/package-lock.json'
    Invoke-External 'npx' @('expo', 'install', '--fix') (Join-Path $RepoRoot 'apps/runner')

    Write-Step 'Validate patches and project'
    Invoke-External 'git' @('diff', '--check') $RepoRoot
    Invoke-External 'npm' @('test') $RepoRoot
    Invoke-External 'npm' @('--prefix', 'apps/mobile', 'run', 'typecheck') $RepoRoot
    Invoke-External 'npm' @('--prefix', 'apps/runner', 'run', 'typecheck') $RepoRoot
    Invoke-External 'npx' @('expo', 'install', '--check') (Join-Path $RepoRoot 'apps/mobile')
    Invoke-External 'npx' @('expo', 'install', '--check') (Join-Path $RepoRoot 'apps/runner')
    Invoke-External 'npx' @('expo-doctor') (Join-Path $RepoRoot 'apps/mobile')
    Invoke-External 'npx' @('expo-doctor') (Join-Path $RepoRoot 'apps/runner')
    Invoke-External 'npm' @('run', 'build:vercel') $RepoRoot

    $validationSucceeded = $true

    Write-Step 'Repair completed successfully'
    Write-Host 'All targeted source/config changes are applied and validation passed.' -ForegroundColor Green
    Write-Host "Backup copies: $BackupRoot"
    Write-Host 'Changed files:'
    foreach ($file in $script:ChangedFiles) { Write-Host "  $file" }
    Write-Host "`nGit status (nothing has been committed or pushed):" -ForegroundColor Yellow
    & git -C $RepoRoot status --short
    Write-Host "`nThe script did not build or upload an APK and did not commit or push anything." -ForegroundColor Yellow
}
catch {
    Write-Host "`nREPAIR STOPPED: $($_.Exception.Message)" -ForegroundColor Red
    if ($script:BackupMap.Count -gt 0 -and -not $validationSucceeded) {
        Write-Warning 'Restoring all backed-up source, configuration and dependency files because the repair did not pass validation...'
        Restore-Backups
        Write-Host 'Backed-up files restored. Any additive database migrations already applied remain in place.' -ForegroundColor Yellow
        try {
            Invoke-External 'npm' @('ci') (Join-Path $RepoRoot 'apps/runner')
        }
        catch {
            Write-Warning 'Runner npm ci could not restore node_modules automatically. Package files were restored; run npm ci in apps/runner before continuing.'
        }
    }
    throw
}
