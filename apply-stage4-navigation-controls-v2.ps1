$ErrorActionPreference = 'Stop'

$repoRoot = (Get-Location).Path
if (-not (Test-Path (Join-Path $repoRoot 'apps/runner/src/features/runner-dashboard/useRunnerDashboard.ts'))) {
    throw 'Run this script from the SaMi repository root (C:\dev\sami-assist-web).'
}

function Get-TargetPath([string]$RelativePath) {
    return Join-Path $repoRoot ($RelativePath -replace '/', [IO.Path]::DirectorySeparatorChar)
}

# Use a fresh backup folder and short numbered filenames. This avoids Windows
# path-length problems from flattening long source paths into backup filenames.
$backupStamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupRoot = Join-Path $repoRoot ".stage4-navigation-ui-backup-$backupStamp"
New-Item -ItemType Directory -Force -Path $backupRoot | Out-Null

function Save-Backup([string]$RelativePath, [int]$Index) {
    $source = Get-TargetPath $RelativePath
    if (-not (Test-Path -LiteralPath $source)) { throw "Required file missing: $RelativePath" }
    $destination = Join-Path $backupRoot ('file-{0:D2}.bak' -f $Index)
    Copy-Item -LiteralPath $source -Destination $destination -Force
}

function Read-Target([string]$RelativePath) {
    return [IO.File]::ReadAllText((Get-TargetPath $RelativePath))
}

function Write-Target([string]$RelativePath, [string]$Content) {
    [IO.File]::WriteAllText((Get-TargetPath $RelativePath), $Content, [Text.UTF8Encoding]::new($false))
}

function Replace-Exact(
    [string]$RelativePath,
    [string]$OldText,
    [string]$NewText,
    [int]$Expected = 1
) {
    $raw = Read-Target $RelativePath
    $newline = if ($raw.Contains("`r`n")) { "`r`n" } else { "`n" }
    $content = $raw.Replace("`r`n", "`n")
    $oldNormalized = $OldText.Replace("`r`n", "`n")
    $newNormalized = $NewText.Replace("`r`n", "`n")
    $count = ([regex]::Matches($content, [regex]::Escape($oldNormalized))).Count
    if ($count -ne $Expected) {
        $newCount = if ([string]::IsNullOrEmpty($newNormalized)) { 0 } else { ([regex]::Matches($content, [regex]::Escape($newNormalized))).Count }
        if ($count -eq 0 -and ([string]::IsNullOrEmpty($newNormalized) -or $newCount -ge 1)) {
            Write-Host "Already applied: $RelativePath" -ForegroundColor DarkGray
            return
        }
        throw "Patch precondition failed in $RelativePath. Expected $Expected occurrence(s), found $count. No further changes were applied."
    }
    $updated = $content.Replace($oldNormalized, $newNormalized)
    if ($newline -eq "`r`n") { $updated = $updated.Replace("`n", "`r`n") }
    Write-Target $RelativePath $updated
}

function Replace-FirstExact(
    [string]$RelativePath,
    [string]$OldText,
    [string]$NewText,
    [int]$Expected = 1
) {
    $raw = Read-Target $RelativePath
    $newline = if ($raw.Contains("`r`n")) { "`r`n" } else { "`n" }
    $content = $raw.Replace("`r`n", "`n")
    $oldNormalized = $OldText.Replace("`r`n", "`n")
    $newNormalized = $NewText.Replace("`r`n", "`n")
    $count = ([regex]::Matches($content, [regex]::Escape($oldNormalized))).Count
    if ($count -ne $Expected) {
        $newCount = ([regex]::Matches($content, [regex]::Escape($newNormalized))).Count
        if (($Expected -eq 2 -and $count -eq 1 -and $newCount -ge 1) -or ($count -eq 0 -and $newCount -ge 1)) {
            Write-Host "Already applied: first occurrence in $RelativePath" -ForegroundColor DarkGray
            return
        }
        throw "Patch precondition failed in $RelativePath. Expected $Expected occurrence(s), found $count. No further changes were applied."
    }

    $index = $content.IndexOf($oldNormalized, [StringComparison]::Ordinal)
    if ($index -lt 0) { throw "Patch target not found in $RelativePath." }
    $updated = $content.Substring(0, $index) + $newNormalized + $content.Substring($index + $oldNormalized.Length)
    if ($newline -eq "`r`n") { $updated = $updated.Replace("`n", "`r`n") }
    Write-Target $RelativePath $updated
}

function Replace-Regex(
    [string]$RelativePath,
    [string]$Pattern,
    [string]$Replacement,
    [int]$Expected = 1
) {
    $content = Read-Target $RelativePath
    $matches = [regex]::Matches($content, $Pattern)
    if ($matches.Count -ne $Expected) {
        throw "Regex patch precondition failed in $RelativePath. Expected $Expected occurrence(s), found $($matches.Count)."
    }
    $updated = [regex]::Replace($content, $Pattern, $Replacement, [Text.RegularExpressions.RegexOptions]::Singleline)
    Write-Target $RelativePath $updated
}

$filesToBackup = @(
    'apps/runner/modules/sami-mapbox/android/src/main/java/com/sami/runner/mapbox/SaMiNavigationCameraController.kt',
    'apps/runner/modules/sami-mapbox/android/src/main/java/com/sami/runner/mapbox/SaMiMapboxRenderer.kt',
    'apps/runner/modules/sami-mapbox/android/src/main/java/com/sami/runner/mapbox/SaMiMapboxView.kt',
    'apps/runner/modules/sami-mapbox/android/src/main/java/com/sami/runner/mapbox/SaMiMapboxModule.kt',
    'apps/runner/modules/sami-mapbox/src/SaMiMapbox.types.ts',
    'apps/runner/src/api.ts',
    'apps/runner/src/features/runner-dashboard/useRunnerDashboard.ts',
    'apps/runner/src/features/runner-dashboard/components/RunnerDashboardMapLayer.tsx',
    'apps/runner/src/features/runner-dashboard/components/RunnerErrandExperience.tsx',
    'app/api/runner/jobs/route.ts',
    'app/api/admin/errands/route.ts'
)
for ($i = 0; $i -lt $filesToBackup.Count; $i++) {
    Save-Backup $filesToBackup[$i] ($i + 1)
}
$manifest = for ($i = 0; $i -lt $filesToBackup.Count; $i++) {
    "{0:D2}`t{1}" -f ($i + 1), $filesToBackup[$i]
}
[IO.File]::WriteAllLines(
    (Join-Path $backupRoot 'manifest.txt'),
    [string[]]$manifest,
    [Text.UTF8Encoding]::new($false)
)
Write-Host "Created source backups in $backupRoot" -ForegroundColor DarkGray

# -----------------------------------------------------------------------------
# 1. Native compass mode: north-up override <-> course-following bearing.
# -----------------------------------------------------------------------------
$cameraPath = 'apps/runner/modules/sami-mapbox/android/src/main/java/com/sami/runner/mapbox/SaMiNavigationCameraController.kt'
Replace-Exact $cameraPath @'
private var overviewRequested = false
private var disposed = false
'@ @'
private var overviewRequested = false
private var northUpEnabled = false
private var disposed = false
'@
Replace-Exact $cameraPath @'
fun recenter() {
    if (disposed || !navigationEnabled) return

    overviewRequested = false
    followAfterNextLocation = true

    applyPendingCameraRequest()
}
'@ @'
fun recenter() {
    if (disposed || !navigationEnabled) return

    overviewRequested = false
    followAfterNextLocation = true

    applyPendingCameraRequest()
}

/**
 * Locks the navigation camera to north-up when enabled.
 * Clearing the override restores Mapbox's enhanced course-following bearing.
 * This is an explicit user camera action, so it resumes following after a gesture.
 */
fun setNorthUp(enabled: Boolean) {
    if (disposed || northUpEnabled == enabled) return

    northUpEnabled = enabled
    viewportDataSource.followingBearingPropertyOverride(
        if (enabled) 0.0 else null,
    )
    viewportDataSource.evaluate()

    if (navigationEnabled) {
        overviewRequested = false
        followAfterNextLocation = true
        applyPendingCameraRequest()
    }
}
'@

$rendererPath = 'apps/runner/modules/sami-mapbox/android/src/main/java/com/sami/runner/mapbox/SaMiMapboxRenderer.kt'
Replace-Exact $rendererPath @'
    val overviewRequestId: Int = 0,
    val userSpeedMetersPerSecond: Double = 0.0,
'@ @'
    val overviewRequestId: Int = 0,
    val northUp: Boolean = false,
    val userSpeedMetersPerSecond: Double = 0.0,
'@
Replace-Exact $rendererPath @'
navigationCameraController?.updateSpeed(
    config.userSpeedMetersPerSecond,
)
        navigationCameraController?.setNavigationEnabled(
'@ @'
navigationCameraController?.updateSpeed(
    config.userSpeedMetersPerSecond,
)
navigationCameraController?.setNorthUp(config.northUp)
        navigationCameraController?.setNavigationEnabled(
'@

$viewPath = 'apps/runner/modules/sami-mapbox/android/src/main/java/com/sami/runner/mapbox/SaMiMapboxView.kt'
Replace-Exact $viewPath @'
    fun setOverviewRequestId(value: Int) {
    updateConfig { it.copy(overviewRequestId = value) }
}
'@ @'
    fun setOverviewRequestId(value: Int) {
        updateConfig { it.copy(overviewRequestId = value) }
    }

    fun setNorthUp(value: Boolean) {
        updateConfig { it.copy(northUp = value) }
    }
'@

$modulePath = 'apps/runner/modules/sami-mapbox/android/src/main/java/com/sami/runner/mapbox/SaMiMapboxModule.kt'
Replace-Exact $modulePath @'
            Prop("overviewRequestId", 0) { view: SaMiMapboxView, value: Int ->
    view.setOverviewRequestId(value)
}
'@ @'
            Prop("overviewRequestId", 0) { view: SaMiMapboxView, value: Int ->
                view.setOverviewRequestId(value)
            }
            Prop("northUp", false) { view: SaMiMapboxView, value: Boolean ->
                view.setNorthUp(value)
            }
'@

$typesPath = 'apps/runner/modules/sami-mapbox/src/SaMiMapbox.types.ts'
Replace-Exact $typesPath @'
  recenterRequestId?: number;
  overviewRequestId?: number;
'@ @'
  recenterRequestId?: number;
  overviewRequestId?: number;
  /** Locks the following camera to north-up; false follows the road-matched course. */
  northUp?: boolean;
'@

# -----------------------------------------------------------------------------
# 2. Customer phone is included only on accepted/active Runner jobs.
# -----------------------------------------------------------------------------
$apiPath = 'apps/runner/src/api.ts'
Replace-Exact $apiPath @'
  customerName?: string | null;

  pickupLabel: string;
'@ @'
  customerName?: string | null;
  /** Customer contact is returned only for the Runner's accepted active errand. */
  customerPhone?: string | null;

  pickupLabel: string;
'@
Replace-Exact $apiPath @'
export type RunnerJob = {
'@ @'
export type RunnerNavigationReportCategory =
  | "accident"
  | "road_hazard"
  | "road_closure"
  | "heavy_traffic";

export type RunnerNavigationReport = {
  id: string;
  category: RunnerNavigationReportCategory;
  latitude: number;
  longitude: number;
  distanceMeters: number;
  createdAt: string;
  expiresAt: string;
};

export type RunnerJob = {
'@
Replace-Exact $apiPath @'
/* -------------------------------------------------------------------------- */
/* RUNNER LIVE LOCATION                                                       */
/* -------------------------------------------------------------------------- */
'@ @'
/* -------------------------------------------------------------------------- */
/* RUNNER NAVIGATION REPORTS                                                  */
/* -------------------------------------------------------------------------- */

export async function createRunnerNavigationReport(input: {
  category: RunnerNavigationReportCategory;
  latitude: number;
  longitude: number;
  jobId?: string | null;
}): Promise<{ ok: boolean; reportId: string; expiresAt: string }> {
  return apiRequest<{ ok: boolean; reportId: string; expiresAt: string }>("/api/runner/navigation-reports", {
    method: "POST",
    body: input,
  });
}

export async function getRunnerNavigationReports(input: {
  latitude: number;
  longitude: number;
}): Promise<RunnerNavigationReport[]> {
  const params = new URLSearchParams({
    latitude: String(input.latitude),
    longitude: String(input.longitude),
  });
  const result = await apiRequest<{ reports: RunnerNavigationReport[] }>(
    `/api/runner/navigation-reports?${params.toString()}`,
  );
  return Array.isArray(result.reports) ? result.reports : [];
}

/* -------------------------------------------------------------------------- */
/* RUNNER LIVE LOCATION                                                       */
/* -------------------------------------------------------------------------- */
'@

$jobsRoutePath = 'app/api/runner/jobs/route.ts'
Replace-Exact $jobsRoutePath @'
  customer_name: string | null;

  pickup_label: string;
'@ @'
  customer_name: string | null;
  customer_phone: string | null;

  pickup_label: string;
'@
Replace-Exact $jobsRoutePath @'
    customerName: row.customer_name?.trim() || null,

    pickupLabel: row.pickup_label,
'@ @'
    customerName: row.customer_name?.trim() || null,
    customerPhone: row.customer_phone?.trim() || null,

    pickupLabel: row.pickup_label,
'@
# The identical projection appears twice: first in the unaccepted-offers query,
# then in the accepted/active-job query. Keep phone numbers out of offer payloads.
Replace-FirstExact $jobsRoutePath @'
           j.source_projection->>'customerName' AS customer_name,

           j.pickup_label,
'@ @'
           j.source_projection->>'customerName' AS customer_name,
           NULL::text AS customer_phone,

           j.pickup_label,
'@ 2
Replace-Exact $jobsRoutePath @'
           j.source_projection->>'customerName' AS customer_name,

           j.pickup_label,
'@ @'
           j.source_projection->>'customerName' AS customer_name,
           j.source_projection->>'customerPhone' AS customer_phone,

           j.pickup_label,
'@ 1

$adminRoutePath = 'app/api/admin/errands/route.ts'
Replace-Exact $adminRoutePath @'
          customerName: cleanText(errand.customer_name, 120) || null,
          customerCategory: errand.category,
'@ @'
          customerName: cleanText(errand.customer_name, 120) || null,
          customerPhone: cleanText(errand.customer_phone, 32) || null,
          customerCategory: errand.category,
'@

# -----------------------------------------------------------------------------
# 3. Create short-lived incident reports visible to nearby active navigators.
# -----------------------------------------------------------------------------
$reportRoute = Get-TargetPath 'app/api/runner/navigation-reports/route.ts'
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $reportRoute) | Out-Null
$reportRouteContent = @'
import { NextResponse } from "next/server";

import { authenticateRunner } from "@/apps/runner/server/auth";
import { query } from "@/apps/runner/server/db";
import { errorResponse, isRecord } from "@/apps/runner/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const REPORT_CATEGORIES = new Set([
  "accident",
  "road_hazard",
  "road_closure",
  "heavy_traffic",
]);
const EARTH_RADIUS_METERS = 6_371_000;
const REPORT_RADIUS_METERS = 1_500;

function validCoordinate(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function validUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export async function GET(request: Request) {
  try {
    const auth = await authenticateRunner(request);
    if (auth.response) return auth.response;

    const params = new URL(request.url).searchParams;
    const latitude = Number(params.get("latitude"));
    const longitude = Number(params.get("longitude"));

    if (
      !validCoordinate(latitude, -90, 90) ||
      !validCoordinate(longitude, -180, 180)
    ) {
      return errorResponse("A valid current location is required.");
    }

    const result = await query<{
      id: string;
      category: string;
      latitude: number;
      longitude: number;
      distance_meters: number | string;
      created_at: string;
      expires_at: string;
    }>(
      `SELECT
         r.id::text AS id,
         r.category,
         r.latitude,
         r.longitude,
         (
           $4::double precision * 2.0 * asin(sqrt(least(1.0,
             power(sin(radians(r.latitude - $1::double precision) / 2.0), 2) +
             cos(radians($1::double precision)) *
             cos(radians(r.latitude)) *
             power(sin(radians(r.longitude - $2::double precision) / 2.0), 2)
           )))
         ) AS distance_meters,
         r.created_at::text AS created_at,
         r.expires_at::text AS expires_at
       FROM public.runner_navigation_reports AS r
       WHERE r.expires_at > now()
         AND r.created_at > now() - interval '30 minutes'
         AND r.runner_id <> $3
         AND (
           $4::double precision * 2.0 * asin(sqrt(least(1.0,
             power(sin(radians(r.latitude - $1::double precision) / 2.0), 2) +
             cos(radians($1::double precision)) *
             cos(radians(r.latitude)) *
             power(sin(radians(r.longitude - $2::double precision) / 2.0), 2)
           )))
         ) <= $5::double precision
       ORDER BY r.created_at DESC
       LIMIT 25`,
      [latitude, longitude, auth.runner.id, EARTH_RADIUS_METERS, REPORT_RADIUS_METERS],
    );

    return NextResponse.json(
      {
        reports: result.rows.map((row) => ({
          id: row.id,
          category: row.category,
          latitude: Number(row.latitude),
          longitude: Number(row.longitude),
          distanceMeters: Math.round(Number(row.distance_meters)),
          createdAt: row.created_at,
          expiresAt: row.expires_at,
        })),
      },
      { headers: { "Cache-Control": "no-store, private" } },
    );
  } catch (cause) {
    console.error(
      "[SaMi Runner] Nearby navigation reports could not be loaded.",
      cause instanceof Error ? cause.message : "unknown error",
    );
    return errorResponse("Nearby road reports could not be loaded.", 503);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await authenticateRunner(request);
    if (auth.response) return auth.response;

    const body: unknown = await request.json().catch(() => null);
    if (!isRecord(body)) return errorResponse("A valid road report is required.");

    if (
      typeof body.category !== "string" ||
      !REPORT_CATEGORIES.has(body.category) ||
      !validCoordinate(body.latitude, -90, 90) ||
      !validCoordinate(body.longitude, -180, 180)
    ) {
      return errorResponse("Choose a valid report type and use your current location.");
    }

    const jobId = typeof body.jobId === "string" && body.jobId.trim()
      ? body.jobId.trim()
      : null;

    if (jobId) {
      if (!validUuid(jobId)) return errorResponse("Invalid errand identifier.");
      const activeJob = await query<{ id: string }>(
        `SELECT id::text AS id
         FROM public.runner_jobs
         WHERE id = $1
           AND accepted_runner_id = $2
           AND status IN ('accepted', 'in_progress')
         LIMIT 1`,
        [jobId, auth.runner.id],
      );
      if (!activeJob.rows[0]) {
        return errorResponse("Only an active errand can submit this report.", 403);
      }
    } else {
      const availability = await query<{ is_online: boolean }>(
        `SELECT is_online
         FROM public.runner_availability
         WHERE runner_id = $1
         LIMIT 1`,
        [auth.runner.id],
      );
      if (availability.rows[0]?.is_online !== true) {
        return errorResponse("Go online before reporting a road issue.", 403);
      }
    }

    const recent = await query<{ id: string }>(
      `SELECT id::text AS id
       FROM public.runner_navigation_reports
       WHERE runner_id = $1
         AND created_at > now() - interval '30 seconds'
       LIMIT 1`,
      [auth.runner.id],
    );
    if (recent.rows[0]) {
      return errorResponse("Please wait briefly before sending another road report.", 429);
    }

    const inserted = await query<{ id: string; expires_at: string }>(
      `INSERT INTO public.runner_navigation_reports (
         runner_id,
         job_id,
         category,
         latitude,
         longitude,
         expires_at
       )
       VALUES ($1, $2, $3, $4, $5, now() + interval '30 minutes')
       RETURNING id::text AS id, expires_at::text AS expires_at`,
      [auth.runner.id, jobId, body.category, body.latitude, body.longitude],
    );

    const report = inserted.rows[0];
    return NextResponse.json(
      { ok: true, reportId: report.id, expiresAt: report.expires_at },
      { status: 201, headers: { "Cache-Control": "no-store, private" } },
    );
  } catch (cause) {
    console.error(
      "[SaMi Runner] Road report submission failed.",
      cause instanceof Error ? cause.message : "unknown error",
    );
    return errorResponse("The road report could not be submitted.", 503);
  }
}
'@
if (Test-Path -LiteralPath $reportRoute) {
    $existingReportRoute = [IO.File]::ReadAllText($reportRoute)
    if (-not $existingReportRoute.Contains('export async function POST')) {
        throw 'app/api/runner/navigation-reports/route.ts already exists but does not match this patch; inspect it before proceeding.'
    }
    Write-Host 'Nearby navigation report API already exists.' -ForegroundColor DarkGray
} else {
    [IO.File]::WriteAllText($reportRoute, $reportRouteContent, [Text.UTF8Encoding]::new($false))
}

$migrationPath = Get-TargetPath 'apps/runner/database/migrations/2026-12-07-runner-navigation-reports.sql'
$migrationContent = @'
BEGIN;

CREATE TABLE IF NOT EXISTS public.runner_navigation_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  runner_id uuid NOT NULL REFERENCES public.runner_accounts(id) ON DELETE CASCADE,
  job_id uuid REFERENCES public.runner_jobs(id) ON DELETE SET NULL,
  category text NOT NULL CHECK (
    category IN ('accident', 'road_hazard', 'road_closure', 'heavy_traffic')
  ),
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 minutes')
);

CREATE INDEX IF NOT EXISTS runner_navigation_reports_active_idx
  ON public.runner_navigation_reports(expires_at, created_at DESC);

CREATE INDEX IF NOT EXISTS runner_navigation_reports_runner_recent_idx
  ON public.runner_navigation_reports(runner_id, created_at DESC);

INSERT INTO public.schema_migrations(version)
VALUES ('2026-12-07-runner-navigation-reports')
ON CONFLICT (version) DO NOTHING;

COMMIT;
'@
if (Test-Path -LiteralPath $migrationPath) {
    $existingMigration = [IO.File]::ReadAllText($migrationPath)
    if (-not $existingMigration.Contains('CREATE TABLE IF NOT EXISTS public.runner_navigation_reports')) {
        throw 'Runner navigation migration already exists but does not match this patch; inspect it before proceeding.'
    }
    Write-Host 'Runner navigation migration already exists in apps/runner/database/migrations.' -ForegroundColor DarkGray
} else {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $migrationPath) | Out-Null
    [IO.File]::WriteAllText($migrationPath, $migrationContent, [Text.UTF8Encoding]::new($false))
}

# -----------------------------------------------------------------------------
# 4. Dashboard state: compass toggle, live nearby report polling, report submit.
# -----------------------------------------------------------------------------
$hookPath = 'apps/runner/src/features/runner-dashboard/useRunnerDashboard.ts'
Replace-Exact $hookPath @'
  acceptRunnerJob,
  clearRunnerSession,
'@ @'
  acceptRunnerJob,
  createRunnerNavigationReport,
  getRunnerNavigationReports,
  clearRunnerSession,
'@
Replace-Exact $hookPath @'
  type RunnerJob,
  type RunnerMe,
'@ @'
  type RunnerJob,
  type RunnerMe,
  type RunnerNavigationReport,
  type RunnerNavigationReportCategory,
'@
Replace-Exact $hookPath @'
  const [mapOverviewRequestId, setMapOverviewRequestId] = useState(0);
  const [location, setLocation] = useState<MapLocation | null>(null);
'@ @'
  const [mapOverviewRequestId, setMapOverviewRequestId] = useState(0);
  const [northUp, setNorthUp] = useState(false);
  const [nearbyNavigationReports, setNearbyNavigationReports] = useState<RunnerNavigationReport[]>([]);
  const [location, setLocation] = useState<MapLocation | null>(null);
  const locationRef = useRef<MapLocation | null>(null);
  locationRef.current = location;
'@

$hookInsert = @'
  const reportNavigationIssue = useCallback(async (
    category: RunnerNavigationReportCategory,
  ) => {
    const currentLocation = locationRef.current;
    if (!currentLocation) {
      throw new Error("Your current location is not available yet.");
    }

    await createRunnerNavigationReport({
      category,
      latitude: currentLocation.latitude,
      longitude: currentLocation.longitude,
      jobId: activeJobIsTrackable ? activeJob?.id ?? null : null,
    });

    Alert.alert(
      "Road report sent",
      "Nearby active SaMi navigators will see this report for the next 30 minutes.",
    );
  }, [activeJob?.id, activeJobIsTrackable]);

  const shouldPollNavigationReports = Boolean(
    appIsActive &&
      navigationActive &&
      activeJobIsTrackable &&
      activeRouteTarget &&
      !signingOut,
  );

  useEffect(() => {
    if (!shouldPollNavigationReports) {
      setNearbyNavigationReports([]);
      return;
    }

    let disposed = false;
    let inFlight = false;

    const refreshReports = async () => {
      const currentLocation = locationRef.current;
      if (disposed || inFlight || !currentLocation) return;
      inFlight = true;

      try {
        const reports = await getRunnerNavigationReports({
          latitude: currentLocation.latitude,
          longitude: currentLocation.longitude,
        });
        if (!disposed) setNearbyNavigationReports(reports);
      } catch {
        // Preserve the most recently loaded reports during brief network loss.
      } finally {
        inFlight = false;
      }
    };

    void refreshReports();
    const timer = setInterval(() => void refreshReports(), 20000);

    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [shouldPollNavigationReports, activeJob?.id]);

'@
Replace-Exact $hookPath @'
  /* ------------------------------------------------------------------ */
  /* AVAILABILITY                                                        */
'@ ($hookInsert + @'
  /* ------------------------------------------------------------------ */
  /* AVAILABILITY                                                        */
'@)
Replace-Exact $hookPath @'
    mapOverviewRequestId,
    setMapOverviewRequestId,
    location,
'@ @'
    mapOverviewRequestId,
    setMapOverviewRequestId,
    northUp,
    setNorthUp,
    nearbyNavigationReports,
    reportNavigationIssue,
    location,
'@

# -----------------------------------------------------------------------------
# 5. Map-layer controls: speed, north/course compass, sound, and road reports.
# -----------------------------------------------------------------------------
$mapLayerPath = 'apps/runner/src/features/runner-dashboard/components/RunnerDashboardMapLayer.tsx'
Replace-Exact $mapLayerPath @'
import { Animated, Platform, Pressable, StyleSheet, Text, View } from "react-native";
'@ @'
import { Alert, Animated, Platform, Pressable, StyleSheet, Text, View } from "react-native";
'@
Replace-Exact $mapLayerPath @'
    voiceGuidanceMuted,

    location,
'@ @'
    voiceGuidanceMuted,
    setVoiceGuidanceMuted,
    northUp,
    setNorthUp,
    nearbyNavigationReports,
    reportNavigationIssue,

    location,
'@
Replace-Exact $mapLayerPath @'
          overviewRequestId={mapOverviewRequestId}
          showCompass
'@ @'
          overviewRequestId={mapOverviewRequestId}
          northUp={northUp}
          showCompass
'@

$edgeControls = @'
{/* Google-Maps-style navigation controls stay within their own screen halves. */}
{mapNavigationActive ? (
  <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: 12,
        top: insets.top + 220,
        width: 66,
        minHeight: 56,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface,
        alignItems: "center",
        justifyContent: "center",
        paddingVertical: 7,
        elevation: 7,
      }}
    >
      <Text style={{ color: colors.text, fontSize: 19, lineHeight: 22, fontWeight: "900", fontVariant: ["tabular-nums"] }}>
        {typeof location?.speedMetersPerSecond === "number" && Number.isFinite(location.speedMetersPerSecond)
          ? Math.round(Math.max(0, location.speedMetersPerSecond) * 3.6)
          : 0}
      </Text>
      <Text style={{ color: colors.textMuted, fontSize: 9, fontWeight: "900", letterSpacing: 0.5 }}>
        km/h
      </Text>
    </View>

    <View
      style={{
        position: "absolute",
        right: 12,
        top: insets.top + 220,
        width: 52,
        maxWidth: "18%",
        alignItems: "center",
        gap: 9,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={northUp ? "Switch to heading-up compass mode" : "Switch to north-up compass mode"}
        accessibilityState={{ selected: northUp }}
        onPress={() => setNorthUp((current) => !current)}
        style={({ pressed }) => ({
          width: 48,
          height: 48,
          borderRadius: 24,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface,
          alignItems: "center",
          justifyContent: "center",
          opacity: pressed ? 0.72 : 1,
          elevation: 7,
        })}
      >
        <Ionicons name={northUp ? "compass" : "navigate"} size={24} color={colors.navy} />
        {northUp ? (
          <Text style={{ position: "absolute", top: 3, color: colors.red, fontSize: 8, fontWeight: "900" }}>N</Text>
        ) : null}
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={voiceGuidanceMuted ? "Unmute voice navigation" : "Mute voice navigation"}
        accessibilityState={{ selected: voiceGuidanceMuted }}
        onPress={() => setVoiceGuidanceMuted((current) => !current)}
        style={({ pressed }) => ({
          width: 48,
          height: 48,
          borderRadius: 24,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface,
          alignItems: "center",
          justifyContent: "center",
          opacity: pressed ? 0.72 : 1,
          elevation: 7,
        })}
      >
        <Ionicons name={voiceGuidanceMuted ? "volume-mute" : "volume-high"} size={23} color={colors.navy} />
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Road reports. ${nearbyNavigationReports.length} nearby reports. Tap to view reports or submit one.`}
        onPress={() => {
          const summary = nearbyNavigationReports.length
            ? nearbyNavigationReports.slice(0, 4).map((report) => {
                const label = report.category.replace(/_/g, " ");
                const distance = report.distanceMeters < 1000
                  ? `${Math.round(report.distanceMeters / 10) * 10} m`
                  : `${(report.distanceMeters / 1000).toFixed(1)} km`;
                return `${label} · ${distance} away`;
              }).join("\n")
            : "No nearby road reports have been received.";
          Alert.alert("Nearby road reports", summary, [
            { text: "Report an issue", onPress: () => Alert.alert("Report a road issue", "Choose what you can see ahead.", [
              { text: "Accident", onPress: () => void reportNavigationIssue("accident").catch((error) => Alert.alert("Report not sent", error instanceof Error ? error.message : "Try again.")) },
              { text: "Road hazard", onPress: () => void reportNavigationIssue("road_hazard").catch((error) => Alert.alert("Report not sent", error instanceof Error ? error.message : "Try again.")) },
              { text: "Road closure", onPress: () => void reportNavigationIssue("road_closure").catch((error) => Alert.alert("Report not sent", error instanceof Error ? error.message : "Try again.")) },
              { text: "Heavy traffic", onPress: () => void reportNavigationIssue("heavy_traffic").catch((error) => Alert.alert("Report not sent", error instanceof Error ? error.message : "Try again.")) },
              { text: "Cancel", style: "cancel" },
            ]) },
            { text: "Close", style: "cancel" },
          ]);
        }}
        style={({ pressed }) => ({
          width: 48,
          height: 48,
          borderRadius: 24,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface,
          alignItems: "center",
          justifyContent: "center",
          opacity: pressed ? 0.72 : 1,
          elevation: 7,
        })}
      >
        <Ionicons name="alert-circle-outline" size={22} color={colors.navy} />
        {nearbyNavigationReports.length > 0 ? (
          <View style={{ position: "absolute", top: -3, right: -3, minWidth: 18, height: 18, paddingHorizontal: 4, borderRadius: 9, backgroundColor: colors.red, alignItems: "center", justifyContent: "center" }}>
            <Text style={{ color: "#FFFFFF", fontSize: 10, fontWeight: "900" }}>{Math.min(nearbyNavigationReports.length, 9)}</Text>
          </View>
        ) : null}
      </Pressable>
    </View>
  </View>
) : null}

'@
Replace-Exact $mapLayerPath @'
{/* Navigation overview and recenter controls. */}
'@ ($edgeControls + @'
{/* Navigation overview and recenter controls. */}
'@)

# -----------------------------------------------------------------------------
# 6. Errand bottom overlay: call + ETA + hamburger; remove old static icons.
# -----------------------------------------------------------------------------
$errandPath = 'apps/runner/src/features/runner-dashboard/components/RunnerErrandExperience.tsx'
Replace-Exact $errandPath @'
  BackHandler,
  PanResponder,
'@ @'
  Alert,
  BackHandler,
  Linking,
  PanResponder,
'@
$errandDestructureReplacement = '$1    voiceGuidanceMuted,' + "`r`n" + '    setVoiceGuidanceMuted,' + "`r`n" + '    setCameraFollowing,' + "`r`n" + '    setMapRecenterRequestId,' + "`r`n" + '    reportNavigationIssue,' + "`r`n" + '$2'
Replace-Regex $errandPath '(?m)(^\s*setVoiceInstruction,\r?\n)(?:^\s*voiceGuidanceMuted,\r?\n^\s*setVoiceGuidanceMuted,\r?\n)?(^\s*loadDashboard,)' $errandDestructureReplacement
Replace-Exact $errandPath @'
  const navigationDistanceLabel =
    dashboard.routeRemainingDistance !== "—"
      ? dashboard.routeRemainingDistance
      : formatRouteDistance(
         routeState.routeProjectionRemainingMeters ??
  routeState.distanceRemainingMeters ??
  routeState.routeDistanceMeters
        );
'@ @'
  const navigationDistanceLabel =
    dashboard.routeRemainingDistance !== "—"
      ? dashboard.routeRemainingDistance
      : formatRouteDistance(
          routeState.routeProjectionRemainingMeters ??
            routeState.distanceRemainingMeters ??
            routeState.routeDistanceMeters,
        );
'@
Replace-Exact $errandPath @'
  const summarySecondary =
    isWaitingAtPickup || stage === "completion_submitted"
      ? ""
      : `${navigationDistanceLabel} · ${arrivalTimeLabel}`;
'@ @'
  const summarySecondary =
    isWaitingAtPickup || stage === "completion_submitted"
      ? ""
      : `${navigationDistanceLabel ?? "Distance pending"} · ${arrivalTimeLabel}`;
'@

# Remove the prior sheet-level mute control; the sound control now lives at the right map edge.
$errandContent = Read-Target $errandPath
$mutePattern = '(?s)\s*<Pressable\b(?:(?!</Pressable>).)*styles\.voiceGuidanceControl(?:(?!</Pressable>).)*</Pressable>\s*'
$muteMatches = [regex]::Matches($errandContent, $mutePattern)
if ($muteMatches.Count -gt 1) { throw 'Found multiple old sheet voice controls; review RunnerErrandExperience.tsx manually.' }
if ($muteMatches.Count -eq 1) {
    $errandContent = [regex]::Replace($errandContent, $mutePattern, "`r`n", [Text.RegularExpressions.RegexOptions]::Singleline)
    Write-Target $errandPath $errandContent
}

$oldSummaryOpen = '<View style={styles.sheetSummary}>'
$newSummaryOpen = @'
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
Replace-Exact $errandPath $oldSummaryOpen $newSummaryOpen

$summaryCloseAnchor = @'
    </View>

    {offRouteNotice ? (
'@
$summaryCloseReplacement = @'
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Errand actions menu"
        onPress={() => Alert.alert("Navigation options", "Choose an action.", [
          { text: voiceGuidanceMuted ? "Unmute voice guidance" : "Mute voice guidance", onPress: () => setVoiceGuidanceMuted((current) => !current) },
          { text: "Recenter navigation", onPress: () => { setCameraFollowing(true); setMapRecenterRequestId((current) => current + 1); } },
          { text: "Report a road issue", onPress: () => Alert.alert("Report a road issue", "Choose what you can see ahead.", [
            { text: "Accident", onPress: () => void reportNavigationIssue("accident").catch((error) => Alert.alert("Report not sent", error instanceof Error ? error.message : "Try again.")) },
            { text: "Road hazard", onPress: () => void reportNavigationIssue("road_hazard").catch((error) => Alert.alert("Report not sent", error instanceof Error ? error.message : "Try again.")) },
            { text: "Road closure", onPress: () => void reportNavigationIssue("road_closure").catch((error) => Alert.alert("Report not sent", error instanceof Error ? error.message : "Try again.")) },
            { text: "Heavy traffic", onPress: () => void reportNavigationIssue("heavy_traffic").catch((error) => Alert.alert("Report not sent", error instanceof Error ? error.message : "Try again.")) },
            { text: "Cancel", style: "cancel" },
          ]) },
          { text: "Close", style: "cancel" },
        ])}
        style={({ pressed }) => ({ width: 43, height: 43, borderRadius: 22, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.paper, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.7 : 1 })}
      >
        <Ionicons name="menu" size={22} color={colors.text} />
      </Pressable>
    </View>

    {offRouteNotice ? (
'@
Replace-Exact $errandPath $summaryCloseAnchor $summaryCloseReplacement

$oldStaticActions = @'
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
Replace-Exact $errandPath $oldStaticActions ''

# -----------------------------------------------------------------------------
# 7. Verify all intended targets were changed and write a summary.
# -----------------------------------------------------------------------------
$requiredChecks = @(
    @('apps/runner/modules/sami-mapbox/android/src/main/java/com/sami/runner/mapbox/SaMiNavigationCameraController.kt', 'fun setNorthUp(enabled: Boolean)'),
    @('apps/runner/modules/sami-mapbox/android/src/main/java/com/sami/runner/mapbox/SaMiMapboxRenderer.kt', 'setNorthUp(config.northUp)'),
    @('apps/runner/modules/sami-mapbox/src/SaMiMapbox.types.ts', 'northUp?: boolean'),
    @('apps/runner/src/features/runner-dashboard/components/RunnerDashboardMapLayer.tsx', 'Switch to north-up compass mode'),
    @('apps/runner/src/features/runner-dashboard/components/RunnerErrandExperience.tsx', 'Distance pending'),
    @('app/api/runner/navigation-reports/route.ts', 'export async function POST'),
    @('apps/runner/database/migrations/2026-12-07-runner-navigation-reports.sql', 'runner_navigation_reports')
)
foreach ($check in $requiredChecks) {
    if (-not (Test-Path (Get-TargetPath $check[0]))) { throw "Missing generated file: $($check[0])" }
    if (-not (Read-Target $check[0]).Contains($check[1])) { throw "Verification failed: $($check[0]) is missing '$($check[1])'." }
}

Write-Host ''
Write-Host 'Stage 4 navigation UI patch applied.' -ForegroundColor Green
Write-Host "Source backup directory: $backupRoot"
Write-Host 'Changed areas: native north-up/course toggle, speed/sound/report edge controls, call and menu ETA row, customer phone handoff, nearby road-report API and migration.'
Write-Host 'No Git commit or push was performed.'
