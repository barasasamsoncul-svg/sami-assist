$ErrorActionPreference = 'Stop'

$repoRoot = (Get-Location).Path
$requiredFiles = @(
  'app/api/admin/errands/route.ts',
  'app/api/runner/jobs/route.ts',
  'app/api/runner/errands/incoming/route.ts',
  'apps/runner/src/api.ts'
)

foreach ($relativePath in $requiredFiles) {
  $fullPath = Join-Path $repoRoot $relativePath
  if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
    throw "Required file not found: $relativePath. Run this script from the repository root."
  }
}

function Replace-Expected {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)][string]$Old,
    [Parameter(Mandatory = $true)][string]$New,
    [Parameter(Mandatory = $true)][int]$ExpectedCount
  )

  $fullPath = Join-Path $repoRoot $Path
  $content = [System.IO.File]::ReadAllText($fullPath)

  # Normalize line endings for matching, then restore the file's original style.
  $newline = if ($content.Contains("`r`n")) { "`r`n" } else { "`n" }
  $content = $content.Replace("`r`n", "`n")
  $oldNormalized = $Old.TrimEnd([char[]]"`r`n")
  $newNormalized = $New.TrimEnd([char[]]"`r`n")
  $actualCount = ([regex]::Matches($content, [regex]::Escape($oldNormalized))).Count

  if ($actualCount -ne $ExpectedCount) {
    throw "Patch stopped safely. Expected $ExpectedCount match(es) in $Path but found $actualCount. No replacement was made for this section."
  }

  $updated = $content.Replace($oldNormalized, $newNormalized)
  if ($newline -eq "`r`n") {
    $updated = $updated.Replace("`n", "`r`n")
  }

  # Preserve the original file once, so the patch can be reversed if required.
  $backupPath = $fullPath + '.customer-name-api.bak'
  if (-not (Test-Path -LiteralPath $backupPath)) {
    Copy-Item -LiteralPath $fullPath -Destination $backupPath
  }

  $encoding = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($fullPath, $updated, $encoding)
  Write-Host "Updated $Path ($ExpectedCount replacement(s))" -ForegroundColor Green
}

# 1. Snapshot the customer's display name into the existing Runner projection.
Replace-Expected `
  -Path 'app/api/admin/errands/route.ts' `
  -ExpectedCount 1 `
  -Old @'
        JSON.stringify({
          source: "admin_assignment",
          customerErrandRef: errand.id,
          customerCategory: errand.category,
          runnerServiceType: serviceType,
          assignedByAdminId: auth.user.id,
        }),
'@ `
  -New @'
        JSON.stringify({
          source: "admin_assignment",
          customerErrandRef: errand.id,
          customerName: cleanText(errand.customer_name, 120) || null,
          customerCategory: errand.category,
          runnerServiceType: serviceType,
          assignedByAdminId: auth.user.id,
        }),
'@

# 2. Return the projected name for both offered and active Runner jobs.
Replace-Expected `
  -Path 'app/api/runner/jobs/route.ts' `
  -ExpectedCount 1 `
  -Old @'
  description: string;

  pickup_label: string;
'@ `
  -New @'
  description: string;
  customer_name: string | null;

  pickup_label: string;
'@

Replace-Expected `
  -Path 'app/api/runner/jobs/route.ts' `
  -ExpectedCount 2 `
  -Old @'
           j.description,

           j.pickup_label,
'@ `
  -New @'
           j.description,
           j.source_projection->>'customerName' AS customer_name,

           j.pickup_label,
'@

Replace-Expected `
  -Path 'app/api/runner/jobs/route.ts' `
  -ExpectedCount 1 `
  -Old @'
    description: row.description,

    pickupLabel: row.pickup_label,
'@ `
  -New @'
    description: row.description,
    customerName: row.customer_name?.trim() || null,

    pickupLabel: row.pickup_label,
'@

# 3. Return the name on the high-frequency incoming-offer endpoint too.
Replace-Expected `
  -Path 'app/api/runner/errands/incoming/route.ts' `
  -ExpectedCount 1 `
  -Old @'
  description: string;

  pickup_label: string;
'@ `
  -New @'
  description: string;
  customer_name: string | null;

  pickup_label: string;
'@

Replace-Expected `
  -Path 'app/api/runner/errands/incoming/route.ts' `
  -ExpectedCount 1 `
  -Old @'
    description: row.description,

    pickupLabel: row.pickup_label,
'@ `
  -New @'
    description: row.description,
    customerName: row.customer_name?.trim() || null,

    pickupLabel: row.pickup_label,
'@

Replace-Expected `
  -Path 'app/api/runner/errands/incoming/route.ts' `
  -ExpectedCount 1 `
  -Old @'
         j.description,

         j.pickup_label,
'@ `
  -New @'
         j.description,
         j.source_projection->>'customerName' AS customer_name,

         j.pickup_label,
'@

# 4. Type the field shared by IncomingErrandScreen and RunnerErrandExperience.
Replace-Expected `
  -Path 'apps/runner/src/api.ts' `
  -ExpectedCount 1 `
  -Old @'
  title: string;
  category: string;
  description: string;

  pickupLabel: string;
'@ `
  -New @'
  title: string;
  category: string;
  description: string;
  customerName?: string | null;

  pickupLabel: string;
'@

Write-Host ''
Write-Host 'Customer name is now included in the Admin-to-Runner job projection and both Runner job APIs.' -ForegroundColor Cyan
Write-Host 'Customer rating was intentionally not added: the current rating model only stores customers rating providers.' -ForegroundColor Yellow
Write-Host 'Next, run the TypeScript checks for the web app and Runner app.' -ForegroundColor Cyan
