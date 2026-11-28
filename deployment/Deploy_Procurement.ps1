# =============================================================================
# Samchuk Hospital Procurement Standalone — One-Click Deployment & Rollback
# File: deployment/Deploy_Procurement.ps1
# Target Server: Windows Server 2025 Standard (10.2.0.23:4102)
# Database Server: MySQL/MariaDB (10.1.0.201:3306)
# Reference Architecture: Sam_Att-V2-Standalone
# =============================================================================

param(
    [switch]$CheckOnly,
    [switch]$DryRun,
    [switch]$Install,
    [switch]$Update,
    [switch]$Rollback,
    [string]$TargetCommit = "",
    [switch]$ApproveMigrations,
    [string]$ServiceName = "ProcurementStandalone",
    [string]$InstallRoot = "D:\WebApps\Procurement",
    [string]$BackupRoot  = "D:\Backups\Procurement",
    [string]$StagingRoot = "D:\Deployments\Procurement",
    [string]$HostIp      = "10.2.0.23",
    [int]$Port           = 4102
)

$ErrorActionPreference = "Stop"
$timestamp = Get-Date -Format "yyyyMMdd_HHmmss"
$appDir = "$InstallRoot\App"
$configDir = "$InstallRoot\Config"
$logDir = "$InstallRoot\Logs"
$certDir = "$InstallRoot\Certs"
$releaseBackupDir = "$BackupRoot\Releases\Release_$timestamp"

if (-not (Test-Path $logDir)) {
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
}
$deployLogFile = "$logDir\deployment_$timestamp.log"

function Write-DeployLog {
    param([string]$Message, [string]$Level = "INFO")
    $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] [$Level] $Message"
    Write-Host $line -ForegroundColor $(switch ($Level) { "ERROR" { "Red" } "WARN" { "Yellow" } "PASS" { "Green" } default { "Cyan" } })
    Add-Content -Path $deployLogFile -Value $line -Encoding UTF8
}

function Invoke-AppRollback {
    param([string]$SourceReleaseDir)
    Write-DeployLog "=== [STEP 8] INITIATING AUTOMATIC APPLICATION ROLLBACK ===" "WARN"
    if (-not (Test-Path $SourceReleaseDir)) {
        Write-DeployLog "Rollback directory $SourceReleaseDir not found. Manual intervention required." "ERROR"
        return
    }
    try {
        & "$PSScriptRoot\..\scripts\stop-service.ps1" -ServiceName $ServiceName -InstallRoot $InstallRoot
        if (Test-Path "$SourceReleaseDir\App") {
            Copy-Item -Path "$SourceReleaseDir\App\*" -Destination $appDir -Recurse -Force
            Write-DeployLog "Restored previous application release from $SourceReleaseDir\App" "PASS"
        }
        if (Test-Path "$SourceReleaseDir\Config\.env") {
            Copy-Item -Path "$SourceReleaseDir\Config\.env" -Destination "$appDir\.env" -Force
            Write-DeployLog "Restored previous .env configuration" "PASS"
        }
        & "$PSScriptRoot\..\scripts\start-service.ps1" -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
        Start-Sleep -Seconds 3
        & "$PSScriptRoot\..\scripts\check-health.ps1" -HostIp $HostIp -Port $Port -ServiceName $ServiceName
        Write-DeployLog "=== [ROLLBACK COMPLETE] Previous release restored and verified healthy ===" "PASS"
    } catch {
        Write-DeployLog "Rollback encountered an error: $($_.Exception.Message)" "ERROR"
    }
}

Write-DeployLog "Starting Samchuk Procurement Standalone Deployment Pipeline (Timestamp: $timestamp)"
Write-DeployLog "Parameters: CheckOnly=$CheckOnly, DryRun=$DryRun, Install=$Install, Update=$Update, Rollback=$Rollback, ApproveMigrations=$ApproveMigrations"

# Handle Explicit Rollback Mode (-Rollback)
if ($Rollback) {
    $latestBackup = Get-ChildItem -Path "$BackupRoot\Releases" -Directory -ErrorAction SilentlyContinue |
        Sort-Object CreationTime -Descending | Select-Object -First 1
    if (-not $latestBackup) {
        throw "[FAIL] No previous release backups found in $BackupRoot\Releases"
    }
    Invoke-AppRollback -SourceReleaseDir $latestBackup.FullName
    exit 0
}

# =============================================================================
# STEP 1 — PREFLIGHT CHECK
# =============================================================================
Write-DeployLog "=== [STEP 1] PREFLIGHT CHECK ==="

$osInfo = Get-CimInstance Win32_OperatingSystem
Write-DeployLog "OS Version: $($osInfo.Caption) ($($osInfo.Version))"

$nodeVer = & node -v
$npmVer  = & npm -v
$gitVer  = & git --version
Write-DeployLog "Runtime: Node.js $nodeVer | NPM $npmVer | $gitVer"

# Check Free Disk Space on D: (Minimum 2 GB required)
$driveLetter = ($InstallRoot -split ":")[0]
$disk = Get-PSDrive -Name $driveLetter -ErrorAction SilentlyContinue
if ($disk) {
    $freeGb = [math]::Round($disk.Free / 1GB, 2)
    Write-DeployLog "Drive ${driveLetter}: Free Space = ${freeGb} GB"
    if ($freeGb -lt 2) {
        throw "[PREFLIGHT FAIL] Insufficient disk space on ${driveLetter}: (${freeGb} GB free, minimum 2 GB required)."
    }
}

# Check Port 4102 Availability (allow if owned by ProcurementStandalone itself)
$portConn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($portConn) {
    $owningPid = $portConn[0].OwningProcess
    Write-DeployLog "Port $Port is currently listening under PID $owningPid" "WARN"
}

# Verify HTTPS Certificate & Private Key
& "$PSScriptRoot\..\scripts\check-certificate.ps1" -CertPath "$certDir\server.crt" -KeyPath "$certDir\server.key" -ExpectedIp $HostIp

# Verify .env Configuration & Read-Only Database Schema Compatibility
$envFile = if (Test-Path "$configDir\.env") { "$configDir\.env" } else { "$appDir\.env" }
if (-not (Test-Path $envFile)) {
    throw "[PREFLIGHT FAIL] Missing production .env file at $configDir\.env or $appDir\.env"
}

Push-Location $PSScriptRoot\..
try {
    & npx tsx scripts/db-schema-audit.ts
    if ($LASTEXITCODE -ne 0) {
        throw "[PREFLIGHT FAIL] Read-Only Database Schema Compatibility Audit failed (Exit Code: $LASTEXITCODE)."
    }
} finally {
    Pop-Location
}

Write-DeployLog "[STEP 1 PASS] All preflight checks and read-only database compatibility checks succeeded." "PASS"

if ($CheckOnly) {
    Write-DeployLog "CheckOnly flag specified. Exiting after successful Preflight Check." "PASS"
    exit 0
}

# =============================================================================
# STEP 2 — GITHUB UPDATE (Safe Fast-Forward Fetch & Pull Only)
# =============================================================================
Write-DeployLog "=== [STEP 2] GITHUB SOURCE VERIFICATION ==="
Push-Location $PSScriptRoot\..
try {
    if (Test-Path ".git") {
        $dirty = & git status --porcelain
        if ($dirty) {
            Write-DeployLog "Working tree has local modifications. Refusing destructive git reset." "WARN"
        }
        $currentBranch = & git rev-parse --abbrev-ref HEAD
        $currentCommit = & git rev-parse --short HEAD
        Write-DeployLog "Current Git Branch: $currentBranch (Commit: $currentCommit)"

        if (-not $DryRun -and $Update) {
            & git fetch origin
            if ($TargetCommit) {
                & git checkout $TargetCommit
            } else {
                & git pull --ff-only
            }
        }
    }
} finally {
    Pop-Location
}

# =============================================================================
# STEP 3 — BACKUP CURRENT RELEASE & CONFIGURATION
# =============================================================================
Write-DeployLog "=== [STEP 3] BACKING UP CURRENT RELEASE ==="
if (-not $DryRun) {
    New-Item -ItemType Directory -Path "$releaseBackupDir\App" -Force | Out-Null
    New-Item -ItemType Directory -Path "$releaseBackupDir\Config" -Force | Out-Null
    New-Item -ItemType Directory -Path "$releaseBackupDir\Service" -Force | Out-Null

    if (Test-Path "$appDir\dist") {
        Copy-Item -Path "$appDir\*" -Destination "$releaseBackupDir\App" -Exclude "node_modules" -Recurse -Force
    }
    if (Test-Path $envFile) {
        Copy-Item -Path $envFile -Destination "$releaseBackupDir\Config\.env" -Force
    }
    if (Test-Path "$InstallRoot\Service\$ServiceName.xml") {
        Copy-Item -Path "$InstallRoot\Service\$ServiceName.xml" -Destination "$releaseBackupDir\Service\$ServiceName.xml" -Force
    }

    $meta = @{
        backedUpAt = (Get-Date).ToString("o")
        nodeVersion = $nodeVer
        serviceName = $ServiceName
        port = $Port
    } | ConvertTo-Json
    Set-Content -Path "$releaseBackupDir\release_metadata.json" -Value $meta -Encoding UTF8
    Write-DeployLog "Saved application release backup to: $releaseBackupDir" "PASS"
}

# =============================================================================
# STEP 4 — DEPENDENCIES (npm ci)
# =============================================================================
Write-DeployLog "=== [STEP 4] INSTALLING DEPENDENCIES (npm ci) ==="
Push-Location $PSScriptRoot\..
try {
    if (-not (Test-Path "package-lock.json")) {
        throw "[FAIL-CLOSED] package-lock.json is missing. Deterministic npm ci requires package-lock.json."
    }
    if (-not $DryRun) {
        & npm ci
        if ($LASTEXITCODE -ne 0) {
            throw "npm ci failed with exit code $LASTEXITCODE"
        }
    }
} finally {
    Pop-Location
}

# =============================================================================
# STEP 5 — VALIDATION (TypeScript Lint, Automated Tests & Production Build)
# =============================================================================
Write-DeployLog "=== [STEP 5] VALIDATION & PRODUCTION BUILD ==="
Push-Location $PSScriptRoot\..
try {
    & npm run lint
    if ($LASTEXITCODE -ne 0) { throw "TypeScript lint check failed." }

    & npm test
    if ($LASTEXITCODE -ne 0) { throw "Automated regression test suite failed." }

    & npm run build
    if ($LASTEXITCODE -ne 0) { throw "Frontend production build failed." }

    if ($ApproveMigrations -and -not $DryRun) {
        Write-DeployLog "Explicit -ApproveMigrations flag provided. Running safe schema migrations..." "WARN"
        & npx tsx scripts/db-migrate.ts --approve-migrations
        if ($LASTEXITCODE -ne 0) { throw "Approved database migration failed." }
    }
} finally {
    Pop-Location
}
Write-DeployLog "[STEP 5 PASS] Lint, Automated Tests, and Production Build succeeded." "PASS"

if ($DryRun) {
    Write-DeployLog "DryRun completed successfully. No service state was changed." "PASS"
    exit 0
}

# =============================================================================
# STEP 6 & 7 — STAGING DEPLOY, SERVICE RESTART & HEALTH CHECK (WITH AUTO-ROLLBACK)
# =============================================================================
Write-DeployLog "=== [STEP 6] DEPLOYING RELEASE TO $appDir ==="
try {
    $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if ($svc -and $svc.Status -ne 'Stopped') {
        & "$PSScriptRoot\..\scripts\stop-service.ps1" -ServiceName $ServiceName -InstallRoot $InstallRoot
    }

    if (-not (Test-Path $appDir)) {
        New-Item -ItemType Directory -Path $appDir -Force | Out-Null
    }

    $sourceRoot = Resolve-Path "$PSScriptRoot\.."
    if ($sourceRoot.Path -ne (Resolve-Path $appDir -ErrorAction SilentlyContinue).Path) {
        Copy-Item -Path "$($sourceRoot.Path)\*" -Destination $appDir -Exclude @(".git", "data", "logs") -Recurse -Force
    }

    if (Test-Path "$configDir\.env") {
        Copy-Item -Path "$configDir\.env" -Destination "$appDir\.env" -Force
    }

    if ($Install -or -not $svc) {
        & "$PSScriptRoot\..\scripts\install-windows-service.ps1" -ServiceName $ServiceName -InstallRoot $InstallRoot -BackupRoot $BackupRoot -Port $Port
    }

    & "$PSScriptRoot\..\scripts\start-service.ps1" -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
    Start-Sleep -Seconds 4

    Write-DeployLog "=== [STEP 7] VERIFYING PRODUCTION HEALTH CHECK ==="
    & "$PSScriptRoot\..\scripts\check-health.ps1" -HostIp $HostIp -Port $Port -ServiceName $ServiceName
    Write-DeployLog "=== [DEPLOYMENT COMPLETED SUCCESSFULLY] ===" "PASS"
} catch {
    Write-DeployLog "Deployment or Health Check failed: $($_.Exception.Message)" "ERROR"
    Invoke-AppRollback -SourceReleaseDir $releaseBackupDir
    exit 1
}
