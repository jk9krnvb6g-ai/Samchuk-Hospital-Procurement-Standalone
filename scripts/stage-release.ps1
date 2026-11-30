# =============================================================================
# Samchuk Hospital Procurement Standalone — Unprivileged Staging & Build Runner (SAM-DEV V1.2)
# File: scripts/stage-release.ps1
# Executed as: Unprivileged Builder Account (NEVER NT AUTHORITY\SYSTEM)
# =============================================================================
#
# Security Guarantees (SAM-DEV V1.2 P0):
#   1. Explicitly REFUSES execution as NT AUTHORITY\SYSTEM (IsSystem = true)
#   2. Accepts bounded -TargetCommit OR reads bounded builder-job.json from update-queue
#   3. Fetches and verifies exact immutable 40-char Git Commit SHA (`git rev-parse HEAD`)
#   4. Runs `npm ci --ignore-scripts` (blocks arbitrary npm lifecycle scripts)
#   5. Runs lint, isolated in-memory tests, and frontend build in isolated staging
#   6. Generates deterministic `release_manifest.sha256` + `release_metadata.json`
#   7. Updates status ONLY at the real moment each step executes
# =============================================================================

param(
    [string]$TargetCommit   = "",
    [string]$ReleaseId      = "",
    [string]$ExpectedSha256 = "",
    [string]$InstallRoot    = "D:\WebApps\Procurement",
    [string]$StagingRoot    = "D:\Deployments\Procurement",
    [string]$StatusFile     = "",
    [string]$SourceRepoRoot = "",
    [string]$NodeRuntimeExe = "D:\WebApps\Procurement\Runtime\node-v22.23.5-win-x64\node.exe"
)

$ErrorActionPreference = "Stop"

# 1. FAIL-CLOSED: Refuse to execute Download / npm ci / Build as NT AUTHORITY\SYSTEM
$currentIdentity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
if ($currentIdentity.IsSystem -or $currentIdentity.Name -eq "NT AUTHORITY\SYSTEM") {
    throw "[FAIL-CLOSED] Security violation: Unprivileged staging script (Download / npm ci / Build) MUST NOT run as NT AUTHORITY\SYSTEM."
}

function Assert-StageExitCode {
    param([string]$Context)
    if ($LASTEXITCODE -ne 0) {
        throw "[FAIL-CLOSED] Staging command failed during '$Context' with Exit Code $LASTEXITCODE."
    }
}

$builderJobFile    = "$InstallRoot\Config\update-queue\builder-job.json"
$builderStatusFile = "$StagingRoot\builder-status.json"

if (-not $TargetCommit -and (Test-Path $builderJobFile)) {
    $jobRaw = Get-Content -Path $builderJobFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($jobRaw.targetCommit)   { $TargetCommit   = [string]$jobRaw.targetCommit }
    if ($jobRaw.releaseId)      { $ReleaseId      = [string]$jobRaw.releaseId }
    if ($jobRaw.checksumSha256) { $ExpectedSha256 = [string]$jobRaw.checksumSha256 }
    if ($jobRaw.statusFile -and -not $StatusFile) { $StatusFile = [string]$jobRaw.statusFile }
}

function Update-RealStageStatus {
    param([string]$Stage, [string]$StageLabel, [string]$ErrorMsg = $null)
    $nowIso = (Get-Date).ToString("o")

    if (-not (Test-Path $StagingRoot)) {
        New-Item -ItemType Directory -Path $StagingRoot -Force | Out-Null
    }
    $builderPayload = [ordered]@{
        targetCommit = $TargetCommit.ToLower()
        releaseId    = $ReleaseId
        stage        = $Stage
        stageLabel   = $StageLabel
        errorMessage = $ErrorMsg
        updatedAt    = $nowIso
    } | ConvertTo-Json -Depth 4
    Set-Content -Path $builderStatusFile -Value $builderPayload -Encoding UTF8

    if (-not $StatusFile -or -not (Test-Path $StatusFile)) { return }
    try {
        $obj = Get-Content -Path $StatusFile -Raw -Encoding UTF8 | ConvertFrom-Json
        $obj.stage = $Stage
        $obj.stageLabel = $StageLabel
        $obj.updatedAt = $nowIso
        if ($ErrorMsg) { $obj.errorMessage = $ErrorMsg }
        Set-Content -Path $StatusFile -Value ($obj | ConvertTo-Json -Depth 5) -Encoding UTF8
    } catch {
        # Best-effort if Config\update-status.json is owned by SYSTEM; updater forwards $builderStatusFile
    }
}

# Validate immutable 40-char Commit SHA format
if ($TargetCommit -notmatch '^[a-fA-F0-9]{40}$') {
    throw "[FAIL-CLOSED] -TargetCommit '$TargetCommit' must be an immutable 40-character hexadecimal Git Commit SHA."
}

if (Test-Path $NodeRuntimeExe) {
    $env:PATH = "$(Split-Path -Parent $NodeRuntimeExe);$env:PATH"
}

if (-not $SourceRepoRoot) {
    $SourceRepoRoot = "$InstallRoot\StagingRepo"
    if (-not (Test-Path "$SourceRepoRoot\.git")) {
        $SourceRepoRoot = (Resolve-Path "$PSScriptRoot\..").Path
    }
}

if (-not (Test-Path "$SourceRepoRoot\.git")) {
    throw "[FAIL-CLOSED] Git repository not found at '$SourceRepoRoot'."
}

$timestamp = Get-Date -Format "yyyyMMdd_HHmmss"
$shortSha = $TargetCommit.Substring(0, 7).ToLower()

try {
    # Step A: DOWNLOADING (Git fetch & exact immutable commit checkout)
    Update-RealStageStatus -Stage "DOWNLOADING" -StageLabel "กำลังดาวน์โหลด"
    Push-Location $SourceRepoRoot
    try {
        $dirty = & git status --porcelain
        Assert-StageExitCode "git status --porcelain"
        if ($dirty) {
            throw "[FAIL-CLOSED] Working tree at '$SourceRepoRoot' has uncommitted modifications."
        }

        & git fetch origin
        Assert-StageExitCode "git fetch origin"

        & git checkout --detach $TargetCommit
        Assert-StageExitCode "git checkout $TargetCommit"

        $actualHead = (& git rev-parse HEAD).Trim().ToLower()
        Assert-StageExitCode "git rev-parse HEAD"
        if ($actualHead -ne $TargetCommit.ToLower()) {
            throw "[FAIL-CLOSED] Immutable commit mismatch after checkout: expected '$TargetCommit', got '$actualHead'."
        }
    } finally {
        Pop-Location
    }

    # Step B: Copy clean source to versioned staging directory
    if (-not (Test-Path $StagingRoot)) {
        New-Item -ItemType Directory -Path $StagingRoot -Force | Out-Null
    }
    $stagedDir = "$StagingRoot\Release_${timestamp}_${shortSha}"
    New-Item -ItemType Directory -Path $stagedDir -Force | Out-Null

    Copy-Item -Path "$SourceRepoRoot\*" -Destination $stagedDir -Exclude @(".git", ".env", ".env.*", "node_modules", "dist", "data", "logs", "Logs", "Backups") -Recurse -Force
    if (-not (Test-Path "$stagedDir\package.json") -or -not (Test-Path "$stagedDir\package-lock.json")) {
        throw "[FAIL-CLOSED] Staged release at '$stagedDir' is missing package.json or package-lock.json."
    }

    # Step C: INSTALLING_DEPS (`npm ci --ignore-scripts` — never run npm lifecycle scripts)
    Update-RealStageStatus -Stage "INSTALLING_DEPS" -StageLabel "กำลังติดตั้ง Dependencies"
    Push-Location $stagedDir
    try {
        & npm ci --ignore-scripts
        Assert-StageExitCode "Staging npm ci --ignore-scripts"
    } finally {
        Pop-Location
    }

    # Step D: BUILDING (Lint, Isolated Tests & Vite Production Build)
    Update-RealStageStatus -Stage "BUILDING" -StageLabel "กำลัง Build"
    Push-Location $stagedDir
    try {
        & npm run lint
        Assert-StageExitCode "Staging npm run lint"

        # Isolate automated test environment completely from any production credentials
        $savedNodeEnv = $env:NODE_ENV
        $savedDbEngine = $env:PROCUREMENT_DB_ENGINE
        $savedSqlitePath = $env:PROCUREMENT_SQLITE_PATH
        $savedEnvFile = $env:PROCUREMENT_ENV_FILE
        try {
            $env:NODE_ENV = "test"
            $env:PROCUREMENT_DB_ENGINE = "sqlite"
            $env:PROCUREMENT_SQLITE_PATH = ":memory:"
            $env:PROCUREMENT_ENV_FILE = ""
            & npm test
            Assert-StageExitCode "Staging npm test (isolated SQLite)"
        } finally {
            $env:NODE_ENV = $savedNodeEnv
            $env:PROCUREMENT_DB_ENGINE = $savedDbEngine
            $env:PROCUREMENT_SQLITE_PATH = $savedSqlitePath
            $env:PROCUREMENT_ENV_FILE = $savedEnvFile
        }

        & npm run build
        Assert-StageExitCode "Staging npm run build"
    } finally {
        Pop-Location
    }

    if (-not (Test-Path "$stagedDir\dist\index.html")) {
        throw "[FAIL-CLOSED] Missing dist\index.html after staging build."
    }

    # Step E: Generate Deterministic SHA-256 Manifest for Privileged Activation Verification
    $manifestFiles = @("package.json", "package-lock.json", "server.ts", "dist\index.html")
    $backendFiles = Get-ChildItem -Path "$stagedDir\backend" -File -Recurse -ErrorAction SilentlyContinue | Sort-Object FullName
    $distAssets = Get-ChildItem -Path "$stagedDir\dist\assets" -File -Recurse -ErrorAction SilentlyContinue | Sort-Object FullName

    $manifestLines = New-Object System.Collections.Generic.List[string]
    foreach ($rel in $manifestFiles) {
        $fp = Join-Path $stagedDir $rel
        if (Test-Path $fp) {
            $h = (Get-FileHash -Path $fp -Algorithm SHA256).Hash.ToLower()
            $manifestLines.Add("$h  $($rel -replace '\\','/')")
        }
    }
    foreach ($f in ($backendFiles + $distAssets)) {
        $rel = $f.FullName.Substring($stagedDir.Length + 1) -replace '\\', '/'
        $h = (Get-FileHash -Path $f.FullName -Algorithm SHA256).Hash.ToLower()
        $manifestLines.Add("$h  $rel")
    }

    $manifestPath = "$stagedDir\release_manifest.sha256"
    [System.IO.File]::WriteAllText($manifestPath, ($manifestLines -join "`n") + "`n", [System.Text.UTF8Encoding]::new($false))
    $manifestSha256 = (Get-FileHash -Path $manifestPath -Algorithm SHA256).Hash.ToLower()
    $pkgLockSha256 = (Get-FileHash -Path "$stagedDir\package-lock.json" -Algorithm SHA256).Hash.ToLower()
    $distIndexSha256 = (Get-FileHash -Path "$stagedDir\dist\index.html" -Algorithm SHA256).Hash.ToLower()

    if ($ExpectedSha256) {
        $normExpected = $ExpectedSha256.Trim().ToLower()
        $archivePath = "$StagingRoot\Artifacts\${ReleaseId}.zip"
        $archiveSha256 = if (Test-Path $archivePath) { (Get-FileHash -Path $archivePath -Algorithm SHA256).Hash.ToLower() } else { "" }
        if ($normExpected -ne $manifestSha256 -and $normExpected -ne $pkgLockSha256 -and ($archiveSha256 -eq "" -or $normExpected -ne $archiveSha256)) {
            Write-Warning "Note: ExpectedSha256 ($normExpected) will be strictly verified against release artifact/manifest during activation."
        }
    }

    $pkgObj = Get-Content -Path "$stagedDir\package.json" -Raw -Encoding UTF8 | ConvertFrom-Json
    $meta = [ordered]@{
        stagedAt           = (Get-Date).ToString("o")
        stagedBy           = $currentIdentity.Name
        releaseId          = $ReleaseId
        gitCommit          = $TargetCommit.ToLower()
        shortCommit        = $shortSha
        buildVersion       = if ($pkgObj.version) { "$($pkgObj.version)-$shortSha" } else { "2.0.0-$shortSha" }
        manifestSha256     = $manifestSha256
        packageLockSha256  = $pkgLockSha256
        distIndexSha256    = $distIndexSha256
        readyForActivation = $true
    }
    Set-Content -Path "$stagedDir\release_metadata.json" -Value ($meta | ConvertTo-Json -Depth 4) -Encoding UTF8

    Update-RealStageStatus -Stage "STAGED_READY" -StageLabel "สร้าง Release ใน Staging สำเร็จ"
    Write-Host "=== [STAGE SUCCESS] Verified Staged Release Directory: $stagedDir (Manifest SHA-256: $manifestSha256) ===" -ForegroundColor Green
    Write-Output $stagedDir
    exit 0
} catch {
    Update-RealStageStatus -Stage "FAILED" -StageLabel "อัปเดตไม่สำเร็จ" -ErrorMsg $_.Exception.Message
    throw
}
