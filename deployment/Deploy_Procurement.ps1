# =============================================================================
# Samchuk Hospital Procurement Standalone — One-Click Deployment & Auto-Rollback V1.1
# File: deployment/Deploy_Procurement.ps1
# Target Server: Windows Server 2025 Standard (10.2.0.23:4102)
# Database Server: MySQL/MariaDB (10.1.0.201:3306)
# Reference Architecture: Sam_Att-V2-Standalone
# =============================================================================
#
# Strict 13-Step Deployment Sequence (P0-05 & P0-06):
#   1. Read-Only Preflight (OS, Runtime, Disk, Port 4102 Ownership, Cert, .env)
#   2. Verify Git Repository (Fail-Closed on Local Modifications)
#   3. Fetch Target Commit
#   4. Create Versioned Staging Release
#   5. Install Dependencies (npm ci from package-lock.json in Staging)
#   6. Lint, Isolated Test (Never loads Production Credentials), and Build
#   7. Strict Read-Only Database Audit (Controlled .env loading via PROCUREMENT_ENV_FILE)
#   8. Backup Existing Application Release, Config & Service XML
#   9. Stop Target Service Only (ProcurementStandalone)
#  10. Activate Validated Release
#  11. Start Target Service
#  12. Verify Health, Certificate SAN, DB Engine=mysql, Frontend Assets & Release Identity
#  13. Automatic Application Rollback on Failure (with Verified Health & Commit Identity)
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
$serviceDir = "$InstallRoot\Service"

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

function Assert-NativeExitCode {
    param([string]$StepDescription)
    if ($LASTEXITCODE -ne 0) {
        throw "[FAIL-CLOSED] Native command failed during '$StepDescription' with Exit Code $LASTEXITCODE."
    }
}

function Resolve-ProductionEnvFile {
    if (Test-Path "$configDir\.env.production") { return "$configDir\.env.production" }
    if (Test-Path "$configDir\.env") { return "$configDir\.env" }
    if (Test-Path "$appDir\.env") { return "$appDir\.env" }
    throw "[PREFLIGHT FAIL] Missing production configuration file at $configDir\.env.production, $configDir\.env, or $appDir\.env"
}

function Test-PortOwnedByTargetService {
    param([int]$TargetPort, [string]$TargetServiceName)
    $conns = Get-NetTCPConnection -LocalPort $TargetPort -State Listen -ErrorAction SilentlyContinue
    if (-not $conns) {
        return $true
    }
    $owningPid = $conns[0].OwningProcess
    $svcCim = Get-CimInstance Win32_Service -Filter "Name='$TargetServiceName'" -ErrorAction SilentlyContinue
    $svcPid = if ($svcCim) { [int]$svcCim.ProcessId } else { 0 }

    if ($svcPid -gt 0) {
        if ($owningPid -eq $svcPid) {
            Write-DeployLog "Port $TargetPort is currently owned by service '$TargetServiceName' wrapper (PID: $owningPid)." "INFO"
            return $true
        }
        $procCim = Get-CimInstance Win32_Process -Filter "ProcessId=$owningPid" -ErrorAction SilentlyContinue
        if ($procCim -and [int]$procCim.ParentProcessId -eq $svcPid) {
            Write-DeployLog "Port $TargetPort is currently owned by child node.exe process (PID: $owningPid, Parent Service PID: $svcPid) of '$TargetServiceName'." "INFO"
            return $true
        }
    }

    $foreignProc = Get-Process -Id $owningPid -ErrorAction SilentlyContinue
    $foreignName = if ($foreignProc) { $foreignProc.ProcessName } else { "Unknown" }
    throw "[PREFLIGHT FAIL] Port $TargetPort is occupied by foreign process PID=$owningPid ($foreignName) not owned by service '$TargetServiceName'. Refusing to proceed."
}

function Invoke-AppRollback {
    param([string]$SourceReleaseDir)
    Write-DeployLog "=== [STEP 13] INITIATING AUTOMATIC CLEAN APPLICATION ROLLBACK ===" "WARN"
    if (-not $SourceReleaseDir -or -not (Test-Path $SourceReleaseDir)) {
        Write-DeployLog "Rollback release directory '$SourceReleaseDir' not found. Rollback FAILED." "ERROR"
        return $false
    }

    $metaFile = Join-Path $SourceReleaseDir "release_metadata.json"
    $expectedPrevCommit = ""
    if (Test-Path $metaFile) {
        try {
            $metaObj = Get-Content -Path $metaFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($metaObj.gitCommit) { $expectedPrevCommit = [string]$metaObj.gitCommit }
        } catch {
            Write-DeployLog "Warning: Could not parse release_metadata.json in $SourceReleaseDir" "WARN"
        }
    }

    try {
        # 1. Verify Previous Release Backup Integrity BEFORE touching $appDir
        $backupAppDir = Join-Path $SourceReleaseDir "App"
        if (-not (Test-Path $backupAppDir) -or -not (Test-Path "$backupAppDir\package.json")) {
            throw "Missing or incomplete '$backupAppDir' backup folder during rollback."
        }

        # 2. Stop Target Service Only
        & "$PSScriptRoot\..\scripts\stop-service.ps1" -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
        Assert-NativeExitCode "Rollback: Stop Service $ServiceName"

        # 3. P0-07: Clean Release Directory Replacement — Remove failed $appDir completely so NO files,
        #    dist bundles, or node_modules from the failed release remain.
        if (Test-Path $appDir) {
            Write-DeployLog "Removing failed release directory '$appDir' completely before restoring previous release..." "INFO"
            Remove-Item -Path $appDir -Recurse -Force
        }
        New-Item -ItemType Directory -Path $appDir -Force | Out-Null

        # 4. Restore Previous Release Files into Clean $appDir
        Copy-Item -Path "$backupAppDir\*" -Destination $appDir -Recurse -Force
        if (Test-Path $metaFile) {
            Copy-Item -Path $metaFile -Destination "$appDir\release_metadata.json" -Force
        }
        Write-DeployLog "Cleanly restored previous application release ($expectedPrevCommit) from $backupAppDir into fresh $appDir" "INFO"

        # 5. Ensure dependencies match restored package-lock.json
        if (-not (Test-Path "$appDir\node_modules")) {
            Write-DeployLog "Restoring dependencies deterministically from package-lock.json via npm ci in $appDir..." "INFO"
            Push-Location $appDir
            try {
                & npm ci
                Assert-NativeExitCode "Rollback: npm ci dependency restoration"
            } finally {
                Pop-Location
            }
        }

        if (-not (Test-Path "$appDir\dist\index.html")) {
            Write-DeployLog "Rebuilding frontend bundle for restored release in $appDir..." "INFO"
            Push-Location $appDir
            try {
                & npm run build
                Assert-NativeExitCode "Rollback: npm run build"
            } finally {
                Pop-Location
            }
        }

        # 6. Restore Previous Configuration if present
        if (Test-Path "$SourceReleaseDir\Config\.env") {
            if (-not (Test-Path $configDir)) { New-Item -ItemType Directory -Path $configDir -Force | Out-Null }
            Copy-Item -Path "$SourceReleaseDir\Config\.env" -Destination "$configDir\.env" -Force
            Copy-Item -Path "$SourceReleaseDir\Config\.env" -Destination "$appDir\.env" -Force
            Write-DeployLog "Restored previous .env configuration." "INFO"
        }

        # 7. Restore Service Configuration XML if present
        if (Test-Path "$SourceReleaseDir\Service\$ServiceName.xml") {
            if (-not (Test-Path $serviceDir)) { New-Item -ItemType Directory -Path $serviceDir -Force | Out-Null }
            Copy-Item -Path "$SourceReleaseDir\Service\$ServiceName.xml" -Destination "$serviceDir\$ServiceName.xml" -Force
            Write-DeployLog "Restored previous WinSW service configuration XML." "INFO"
        }

        # 8. Start Previous Release
        & "$PSScriptRoot\..\scripts\start-service.ps1" -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
        Assert-NativeExitCode "Rollback: Start Service $ServiceName"
        Start-Sleep -Seconds 4

        # 9. Verify Previous Git Commit & Full Health Check
        if ($expectedPrevCommit) {
            & "$PSScriptRoot\..\scripts\check-health.ps1" -HostIp $HostIp -Port $Port -ServiceName $ServiceName -InstallRoot $InstallRoot -ExpectedCommit $expectedPrevCommit
        } else {
            & "$PSScriptRoot\..\scripts\check-health.ps1" -HostIp $HostIp -Port $Port -ServiceName $ServiceName -InstallRoot $InstallRoot
        }
        Assert-NativeExitCode "Rollback: Post-Rollback Health & Commit Verification"

        Write-DeployLog "=== [ROLLBACK VERIFIED] Clean previous release (Commit: $expectedPrevCommit) restored and verified healthy ===" "PASS"
        return $true
    } catch {
        Write-DeployLog "CRITICAL: Rollback failed verification: $($_.Exception.Message)" "ERROR"
        return $false
    }
}

Write-DeployLog "Starting Samchuk Procurement Standalone Deployment Pipeline V1.1 (Timestamp: $timestamp)"
Write-DeployLog "Parameters: CheckOnly=$CheckOnly, DryRun=$DryRun, Install=$Install, Update=$Update, Rollback=$Rollback, ApproveMigrations=$ApproveMigrations, TargetCommit=$TargetCommit"

# Handle Explicit Rollback Mode (-Rollback)
if ($Rollback) {
    $latestBackup = Get-ChildItem -Path "$BackupRoot\Releases" -Directory -ErrorAction SilentlyContinue |
        Sort-Object CreationTime -Descending | Select-Object -First 1
    if (-not $latestBackup) {
        Write-DeployLog "[FAIL] No previous release backups found in $BackupRoot\Releases" "ERROR"
        exit 1
    }
    $rbOk = Invoke-AppRollback -SourceReleaseDir $latestBackup.FullName
    if (-not $rbOk) {
        exit 1
    }
    exit 0
}

$sourceRepoRoot = (Resolve-Path "$PSScriptRoot\..").Path

# =============================================================================
# STEP 1 — READ-ONLY PREFLIGHT
# =============================================================================
Write-DeployLog "=== [STEP 1/13] READ-ONLY PREFLIGHT ==="

$osInfo = Get-CimInstance Win32_OperatingSystem
Write-DeployLog "OS Version: $($osInfo.Caption) ($($osInfo.Version))"

$nodeVer = & node -v
Assert-NativeExitCode "node -v"
$npmVer = & npm -v
Assert-NativeExitCode "npm -v"
$gitVer = & git --version
Assert-NativeExitCode "git --version"
Write-DeployLog "Runtime: Node.js $nodeVer | NPM $npmVer | $gitVer"

# Check Free Disk Space on target drive (Minimum 2 GB required)
$driveLetter = ($InstallRoot -split ":")[0]
$disk = Get-PSDrive -Name $driveLetter -ErrorAction SilentlyContinue
if ($disk) {
    $freeGb = [math]::Round($disk.Free / 1GB, 2)
    Write-DeployLog "Drive ${driveLetter}: Free Space = ${freeGb} GB"
    if ($freeGb -lt 2) {
        throw "[PREFLIGHT FAIL] Insufficient disk space on ${driveLetter}: (${freeGb} GB free, minimum 2 GB required)."
    }
}

# Verify Port 4102 is either free or owned exclusively by ProcurementStandalone
Test-PortOwnedByTargetService -TargetPort $Port -TargetServiceName $ServiceName | Out-Null

# Verify Production .env Configuration exists
$prodEnvFile = Resolve-ProductionEnvFile
Write-DeployLog "Verified Production Configuration File: $prodEnvFile" "PASS"

# Verify HTTPS Certificate & Private Key
$certPath = if (Test-Path "$certDir\procurement.crt") { "$certDir\procurement.crt" } else { "$certDir\server.crt" }
$keyPath  = if (Test-Path "$certDir\procurement.key") { "$certDir\procurement.key" } else { "$certDir\server.key" }
& "$sourceRepoRoot\scripts\check-certificate.ps1" -CertPath $certPath -KeyPath $keyPath -ExpectedIp $HostIp
Assert-NativeExitCode "check-certificate.ps1"

Write-DeployLog "[STEP 1 PASS] Read-only preflight checks passed." "PASS"

# If -CheckOnly is requested, run Step 7 Read-Only Database Audit and exit without modifying anything
if ($CheckOnly) {
    Write-DeployLog "=== [CHECK-ONLY MODE] Running Read-Only Database Schema Audit ==="
    Push-Location $sourceRepoRoot
    try {
        $prevEnvFile = $env:PROCUREMENT_ENV_FILE
        $env:PROCUREMENT_ENV_FILE = $prodEnvFile
        & npx tsx scripts/db-schema-audit.ts
        Assert-NativeExitCode "Read-Only Database Schema Audit (-CheckOnly)"
    } finally {
        $env:PROCUREMENT_ENV_FILE = $prevEnvFile
        Pop-Location
    }
    Write-DeployLog "CheckOnly completed successfully. No application, service, or database state was modified." "PASS"
    exit 0
}

# =============================================================================
# STEP 2 — VERIFY GIT REPOSITORY (FAIL-CLOSED ON DIRTY WORKING TREE)
# =============================================================================
Write-DeployLog "=== [STEP 2/13] VERIFY GIT REPOSITORY ==="
$previousCommit = "unknown"
$resolvedTargetCommit = "local-source"

Push-Location $sourceRepoRoot
try {
    if (-not (Test-Path ".git")) {
        throw "[FAIL-CLOSED] Directory '$sourceRepoRoot' is not a Git repository (.git missing)."
    }

    $dirty = & git status --porcelain
    Assert-NativeExitCode "git status --porcelain"
    if ($dirty) {
        Write-DeployLog "Uncommitted local modifications detected in repository:`n$dirty" "ERROR"
        throw "[FAIL-CLOSED] Working tree has local modifications. Deployment halted to protect local changes."
    }

    $currentBranch = (& git rev-parse --abbrev-ref HEAD).Trim()
    Assert-NativeExitCode "git rev-parse --abbrev-ref HEAD"
    $previousCommit = (& git rev-parse --short HEAD).Trim()
    Assert-NativeExitCode "git rev-parse --short HEAD"
    $resolvedTargetCommit = $previousCommit
    Write-DeployLog "Verified clean Git repository on branch '$currentBranch' (Current Commit: $previousCommit)" "PASS"
} finally {
    Pop-Location
}

# =============================================================================
# STEP 3 — FETCH TARGET COMMIT
# =============================================================================
Write-DeployLog "=== [STEP 3/13] FETCH TARGET COMMIT ==="
Push-Location $sourceRepoRoot
try {
    if ($Update -or $TargetCommit) {
        & git fetch origin
        Assert-NativeExitCode "git fetch origin"

        if ($TargetCommit) {
            $resolvedTargetCommit = (& git rev-parse --short $TargetCommit).Trim()
            Assert-NativeExitCode "git rev-parse --short $TargetCommit"
        } else {
            $upstreamRef = "origin/$currentBranch"
            $resolvedTargetCommit = (& git rev-parse --short $upstreamRef).Trim()
            Assert-NativeExitCode "git rev-parse --short $upstreamRef"
        }

        if (-not $DryRun) {
            if ($TargetCommit) {
                & git checkout $TargetCommit
                Assert-NativeExitCode "git checkout $TargetCommit"
            } else {
                & git merge --ff-only "origin/$currentBranch"
                Assert-NativeExitCode "git merge --ff-only"
            }
        }
    }
    Write-DeployLog "Target Commit resolved to: $resolvedTargetCommit (Previous Commit: $previousCommit)" "PASS"
} finally {
    Pop-Location
}

# =============================================================================
# STEP 4 — CREATE VERSIONED STAGING RELEASE
# =============================================================================
Write-DeployLog "=== [STEP 4/13] CREATE STAGING RELEASE ==="
$stagingReleaseDir = "$StagingRoot\Release_${timestamp}_${resolvedTargetCommit}"
New-Item -ItemType Directory -Path $stagingReleaseDir -Force | Out-Null

Copy-Item -Path "$sourceRepoRoot\*" -Destination $stagingReleaseDir -Exclude @(".git", "node_modules", "dist", "data", "logs", "Logs", "Backups") -Recurse -Force
if (-not (Test-Path "$stagingReleaseDir\package.json") -or -not (Test-Path "$stagingReleaseDir\package-lock.json")) {
    throw "[FAIL-CLOSED] Staging release at $stagingReleaseDir is missing package.json or package-lock.json."
}
Write-DeployLog "Created isolated staging release directory: $stagingReleaseDir" "PASS"

# =============================================================================
# STEP 5 — INSTALL DEPENDENCIES IN STAGING (DETERMINISTIC npm ci)
# =============================================================================
Write-DeployLog "=== [STEP 5/13] INSTALL DEPENDENCIES (npm ci) ==="
Push-Location $stagingReleaseDir
try {
    & npm ci
    Assert-NativeExitCode "Staging: npm ci"
    Write-DeployLog "[STEP 5 PASS] Dependencies installed deterministically in staging." "PASS"
} finally {
    Pop-Location
}

# =============================================================================
# STEP 6 — LINT, ISOLATED AUTOMATED TESTS & PRODUCTION BUILD IN STAGING
# =============================================================================
Write-DeployLog "=== [STEP 6/13] LINT, TEST (ISOLATED FROM PROD CREDENTIALS) & BUILD ==="
Push-Location $stagingReleaseDir
try {
    & npm run lint
    Assert-NativeExitCode "Staging: npm run lint"

    # CRITICAL (P0-05): Isolate automated tests from production .env and MySQL credentials
    $savedNodeEnv = $env:NODE_ENV
    $savedDbEngine = $env:PROCUREMENT_DB_ENGINE
    $savedSqlitePath = $env:PROCUREMENT_SQLITE_PATH
    $savedDbHost = $env:PROCUREMENT_DB_HOST
    $savedDbUser = $env:PROCUREMENT_DB_USER
    $savedDbPass = $env:PROCUREMENT_DB_PASSWORD
    $savedEnvFile = $env:PROCUREMENT_ENV_FILE
    try {
        $env:NODE_ENV = "test"
        $env:PROCUREMENT_DB_ENGINE = "sqlite"
        $env:PROCUREMENT_SQLITE_PATH = ":memory:"
        $env:PROCUREMENT_DB_HOST = ""
        $env:PROCUREMENT_DB_USER = ""
        $env:PROCUREMENT_DB_PASSWORD = ""
        $env:PROCUREMENT_ENV_FILE = ""

        & npm test
        Assert-NativeExitCode "Staging: npm test (Isolated SQLite in-memory)"
    } finally {
        $env:NODE_ENV = $savedNodeEnv
        $env:PROCUREMENT_DB_ENGINE = $savedDbEngine
        $env:PROCUREMENT_SQLITE_PATH = $savedSqlitePath
        $env:PROCUREMENT_DB_HOST = $savedDbHost
        $env:PROCUREMENT_DB_USER = $savedDbUser
        $env:PROCUREMENT_DB_PASSWORD = $savedDbPass
        $env:PROCUREMENT_ENV_FILE = $savedEnvFile
    }

    & npm run build
    Assert-NativeExitCode "Staging: npm run build"

    if (-not (Test-Path "$stagingReleaseDir\dist\index.html")) {
        throw "[FAIL-CLOSED] Frontend build did not produce dist\index.html in staging."
    }
    $assetFiles = Get-ChildItem -Path "$stagingReleaseDir\dist\assets" -File -ErrorAction SilentlyContinue
    if (-not $assetFiles -or $assetFiles.Count -eq 0) {
        throw "[FAIL-CLOSED] Frontend build did not produce compiled JS/CSS bundles in dist\assets."
    }
    Write-DeployLog "[STEP 6 PASS] Lint, Isolated Tests, and Frontend Build verified ($($assetFiles.Count) asset bundles)." "PASS"
} finally {
    Pop-Location
}

# =============================================================================
# STEP 7 — STRICT READ-ONLY DATABASE AUDIT (CONTROLLED .ENV LOADING)
# =============================================================================
Write-DeployLog "=== [STEP 7/13] STRICT DATABASE COMPATIBILITY AUDIT ==="
Push-Location $stagingReleaseDir
try {
    $prevEnvFile = $env:PROCUREMENT_ENV_FILE
    $env:PROCUREMENT_ENV_FILE = $prodEnvFile

    if ($ApproveMigrations -and -not $DryRun) {
        Write-DeployLog "Explicit -ApproveMigrations flag provided. Executing safe non-destructive schema migration..." "WARN"
        & npx tsx scripts/db-migrate.ts --approve-migrations
        Assert-NativeExitCode "Approved Database Schema Migration"
    }

    & npx tsx scripts/db-schema-audit.ts
    Assert-NativeExitCode "Strict Read-Only Database Schema Audit"
    Write-DeployLog "[STEP 7 PASS] Production database schema verified compatible." "PASS"
} finally {
    $env:PROCUREMENT_ENV_FILE = $prevEnvFile
    Pop-Location
}

if ($DryRun) {
    Write-DeployLog "=== [DRY-RUN COMPLETE] Staging build and database compatibility verified. Live service and application untouched. ===" "PASS"
    exit 0
}

# =============================================================================
# STEP 8 — BACKUP EXISTING APPLICATION RELEASE, CONFIG & SERVICE XML
# =============================================================================
Write-DeployLog "=== [STEP 8/13] BACKUP EXISTING APPLICATION ==="
$releaseBackupDir = "$BackupRoot\Releases\Release_${timestamp}_${previousCommit}"
New-Item -ItemType Directory -Path "$releaseBackupDir\App" -Force | Out-Null
New-Item -ItemType Directory -Path "$releaseBackupDir\Config" -Force | Out-Null
New-Item -ItemType Directory -Path "$releaseBackupDir\Service" -Force | Out-Null

if (Test-Path $appDir) {
    Copy-Item -Path "$appDir\*" -Destination "$releaseBackupDir\App" -Recurse -Force
}
if (Test-Path $prodEnvFile) {
    Copy-Item -Path $prodEnvFile -Destination "$releaseBackupDir\Config\.env" -Force
}
if (Test-Path "$serviceDir\$ServiceName.xml") {
    Copy-Item -Path "$serviceDir\$ServiceName.xml" -Destination "$releaseBackupDir\Service\$ServiceName.xml" -Force
}

$backupMeta = @{
    backedUpAt   = (Get-Date).ToString("o")
    gitCommit    = $previousCommit
    buildVersion = "2.0.0-${previousCommit}"
    nodeVersion  = $nodeVer
    serviceName  = $ServiceName
    port         = $Port
} | ConvertTo-Json
Set-Content -Path "$releaseBackupDir\release_metadata.json" -Value $backupMeta -Encoding UTF8
Write-DeployLog "[STEP 8 PASS] Full release backup archived at: $releaseBackupDir" "PASS"

# =============================================================================
# STEP 9 through STEP 12 — SERVICE STOP, ACTIVATE RELEASE, START & VERIFY HEALTH
# =============================================================================
try {
    # STEP 9 — STOP TARGET SERVICE ONLY
    Write-DeployLog "=== [STEP 9/13] STOP TARGET SERVICE ($ServiceName) ==="
    $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if ($svc -and $svc.Status -ne 'Stopped') {
        & "$sourceRepoRoot\scripts\stop-service.ps1" -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
        Assert-NativeExitCode "stop-service.ps1"
    }

    # STEP 10 — ACTIVATE VALIDATED RELEASE (P0-07: Clean Release Directory Replacement)
    Write-DeployLog "=== [STEP 10/13] ACTIVATE VALIDATED RELEASE (CLEAN DIRECTORY SWITCH) ==="
    if (-not (Test-Path "$stagingReleaseDir\dist\index.html") -or -not (Test-Path "$stagingReleaseDir\package-lock.json")) {
        throw "[FAIL-CLOSED] Staging release at '$stagingReleaseDir' is incomplete. Aborting directory switch."
    }
    if (Test-Path $appDir) {
        Remove-Item -Path $appDir -Recurse -Force
    }
    New-Item -ItemType Directory -Path $appDir -Force | Out-Null
    Copy-Item -Path "$stagingReleaseDir\*" -Destination $appDir -Recurse -Force
    Copy-Item -Path $prodEnvFile -Destination "$appDir\.env" -Force

    $activeMeta = @{
        deployedAt   = (Get-Date).ToString("o")
        gitCommit    = $resolvedTargetCommit
        previousCommit = $previousCommit
        buildVersion = "2.0.0-${resolvedTargetCommit}"
        nodeVersion  = $nodeVer
        serviceName  = $ServiceName
        port         = $Port
    } | ConvertTo-Json
    Set-Content -Path "$appDir\release_metadata.json" -Value $activeMeta -Encoding UTF8
    Write-DeployLog "[STEP 10 PASS] Cleanly activated staging release ($resolvedTargetCommit) into fresh $appDir" "PASS"

    # STEP 11 — START TARGET SERVICE
    Write-DeployLog "=== [STEP 11/13] START TARGET SERVICE ($ServiceName) ==="
    if ($Install -or -not $svc) {
        & "$appDir\scripts\install-windows-service.ps1" -ServiceName $ServiceName -InstallRoot $InstallRoot -BackupRoot $BackupRoot -Port $Port
        Assert-NativeExitCode "install-windows-service.ps1"
    }
    & "$appDir\scripts\start-service.ps1" -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
    Assert-NativeExitCode "start-service.ps1"
    Start-Sleep -Seconds 4

    # STEP 12 — VERIFY HEALTH AND RELEASE IDENTITY
    Write-DeployLog "=== [STEP 12/13] VERIFY HEALTH AND RELEASE IDENTITY ==="
    & "$appDir\scripts\check-health.ps1" -HostIp $HostIp -Port $Port -ServiceName $ServiceName -InstallRoot $InstallRoot -ExpectedCommit $resolvedTargetCommit
    Assert-NativeExitCode "check-health.ps1"

    Write-DeployLog "=== [DEPLOYMENT COMPLETED SUCCESSFULLY: Commit $resolvedTargetCommit Active on Port $Port] ===" "PASS"
    exit 0
} catch {
    Write-DeployLog "Deployment failed during activation or health verification: $($_.Exception.Message)" "ERROR"
    $rollbackSucceeded = Invoke-AppRollback -SourceReleaseDir $releaseBackupDir
    if (-not $rollbackSucceeded) {
        Write-DeployLog "FATAL: Both deployment and automatic rollback failed. Immediate administrator action required." "ERROR"
        exit 2
    }
    exit 1
}
