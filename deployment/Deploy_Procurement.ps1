# =============================================================================
# Samchuk Hospital Procurement Standalone — One-Click Deployment & Auto-Rollback V1.2
# File: deployment/Deploy_Procurement.ps1
# Target Server: Windows Server 2025 Standard (10.2.0.23:4102)
# Database Server: MySQL/MariaDB (10.1.0.201:3306)
# Standard: SAM-DEV V1.2
# =============================================================================
#
# Strict 13-Step Deployment Sequence (P0-05, P0-06 & Privilege Separation):
#   1. Read-Only Preflight (OS, Runtime, Disk, Port 4102 Ownership, Cert, Config\.env.production)
#   2. Verify Git Repository (Fail-Closed on Local Modifications) [skipped in -ActivateStagedOnly]
#   3. Fetch Target Commit [skipped in -ActivateStagedOnly]
#   4. Create Versioned Staging Release [skipped in -ActivateStagedOnly]
#   5. Install Dependencies (npm ci --ignore-scripts in Staging, non-SYSTEM only)
#   6. Lint, Isolated Test, and Build (Staging, non-SYSTEM only)
#   7. Strict Read-Only Database Audit (Controlled loading via PROCUREMENT_ENV_FILE)
#   8. Backup Existing Application Release, Config & Service XML (with SHA-256 metadata)
#   9. Stop Target Service Only (ProcurementStandalone)
#  10. Activate Validated Release (Reads Config\.env.production directly; never copies secrets to App\.env)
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
    [switch]$ActivateStagedOnly,
    [string]$StagedReleaseDir = "",
    [string]$TargetCommit     = "",
    [string]$StatusFile       = "",
    [switch]$ApproveMigrations,
    [string]$ServiceName      = "ProcurementStandalone",
    [string]$InstallRoot      = "D:\WebApps\Procurement",
    [string]$BackupRoot       = "D:\Backups\Procurement",
    [string]$StagingRoot      = "D:\Deployments\Procurement",
    [string]$HostIp           = "10.2.0.23",
    [int]$Port                = 4102,
    [string]$NodeRuntimeExe   = "D:\WebApps\Procurement\Runtime\node-v22.23.5-win-x64\node.exe"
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

$currentIdentity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$isSystemAccount = $currentIdentity.IsSystem -or ($currentIdentity.Name -eq "NT AUTHORITY\SYSTEM")

if (Test-Path $NodeRuntimeExe) {
    $env:PATH = "$(Split-Path -Parent $NodeRuntimeExe);$env:PATH"
}

function Write-DeployLog {
    param([string]$Message, [string]$Level = "INFO")
    $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] [$Level] $Message"
    Write-Host $line -ForegroundColor $(switch ($Level) { "ERROR" { "Red" } "WARN" { "Yellow" } "PASS" { "Green" } default { "Cyan" } })
    Add-Content -Path $deployLogFile -Value $line -Encoding UTF8
}

function Write-DeployStatusStage {
    param([string]$Stage, [string]$StageLabel)
    if (-not $StatusFile -or -not (Test-Path $StatusFile)) { return }
    try {
        $obj = Get-Content -Path $StatusFile -Raw -Encoding UTF8 | ConvertFrom-Json
        $obj.stage = $Stage
        $obj.stageLabel = $StageLabel
        $obj.updatedAt = (Get-Date).ToString("o")
        Set-Content -Path $StatusFile -Value ($obj | ConvertTo-Json -Depth 5) -Encoding UTF8
    } catch {
        # Best-effort real-time progress reporting
    }
}

function Assert-NativeExitCode {
    param([string]$StepDescription)
    if ($LASTEXITCODE -ne 0) {
        throw "[FAIL-CLOSED] Native command failed during '$StepDescription' with Exit Code $LASTEXITCODE."
    }
}

function Resolve-HelperScript {
    param([string]$ScriptName, [string]$RepoBaseDir)
    $sibling = Join-Path $PSScriptRoot $ScriptName
    if (Test-Path $sibling) { return $sibling }
    $updaterDir = "$InstallRoot\Updater\$ScriptName"
    if (Test-Path $updaterDir) { return $updaterDir }
    if ($RepoBaseDir -and (Test-Path "$RepoBaseDir\scripts\$ScriptName")) { return "$RepoBaseDir\scripts\$ScriptName" }
    $parentScripts = Join-Path (Resolve-Path "$PSScriptRoot\..").Path "scripts\$ScriptName"
    if (Test-Path $parentScripts) { return $parentScripts }
    throw "[FAIL-CLOSED] Helper script '$ScriptName' not found."
}

function Resolve-ProductionEnvFile {
    if (Test-Path "$configDir\.env.production") { return "$configDir\.env.production" }
    if (Test-Path "$configDir\.env") { return "$configDir\.env" }
    throw "[PREFLIGHT FAIL] Missing production configuration file at $configDir\.env.production or $configDir\.env"
}

function Verify-DirectoryManifestHashes {
    param([string]$TargetDir)
    $manifestPath = Join-Path $TargetDir "release_manifest.sha256"
    if (-not (Test-Path $manifestPath)) {
        throw "[FAIL-CLOSED] Missing release_manifest.sha256 in '$TargetDir'."
    }
    $lines = Get-Content -Path $manifestPath -Encoding UTF8 | Where-Object { $_.Trim().Length -gt 0 }
    if ($lines.Count -lt 4) {
        throw "[FAIL-CLOSED] Invalid or empty release_manifest.sha256 at '$manifestPath'."
    }
    foreach ($line in $lines) {
        if ($line -notmatch '^([a-fA-F0-9]{64})\s+(.+)$') {
            throw "[FAIL-CLOSED] Malformed line in release_manifest.sha256: $line"
        }
        $expectedHash = $matches[1].ToLower()
        $relFile = ($matches[2].Trim() -replace '/', '\')
        $fullPath = Join-Path $TargetDir $relFile
        if (-not (Test-Path $fullPath)) {
            throw "[FAIL-CLOSED] Missing manifest file '$relFile' in '$TargetDir'."
        }
        $actualHash = (Get-FileHash -Path $fullPath -Algorithm SHA256).Hash.ToLower()
        if ($actualHash -ne $expectedHash) {
            throw "[FAIL-CLOSED] SHA-256 mismatch on '$relFile': expected $expectedHash, got $actualHash."
        }
    }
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
    $recordedPkgHash = ""
    if (Test-Path $metaFile) {
        try {
            $metaObj = Get-Content -Path $metaFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($metaObj.gitCommit) { $expectedPrevCommit = [string]$metaObj.gitCommit }
            if ($metaObj.packageJsonSha256) { $recordedPkgHash = [string]$metaObj.packageJsonSha256 }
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
        if ($recordedPkgHash) {
            $actualPkgHash = (Get-FileHash -Path "$backupAppDir\package.json" -Algorithm SHA256).Hash.ToLower()
            if ($actualPkgHash -ne $recordedPkgHash.Trim().ToLower()) {
                throw "Backup package.json SHA-256 mismatch ($actualPkgHash != $recordedPkgHash)."
            }
        }
        if (Test-Path "$backupAppDir\release_manifest.sha256") {
            Verify-DirectoryManifestHashes -TargetDir $backupAppDir
        }
        if (-not (Test-Path "$backupAppDir\dist\index.html") -or -not (Test-Path "$backupAppDir\node_modules")) {
            if ($isSystemAccount) {
                throw "[FAIL-CLOSED] Backup at '$backupAppDir' is missing dist\index.html or node_modules; refusing to run npm as SYSTEM."
            }
        }

        # 2. Stop Target Service Only
        $stopScript = Resolve-HelperScript -ScriptName "stop-service.ps1" -RepoBaseDir $SourceReleaseDir
        & $stopScript -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
        Assert-NativeExitCode "Rollback: Stop Service $ServiceName"

        # 3. P0-07: Clean Release Directory Replacement — Remove failed $appDir completely
        if (Test-Path $appDir) {
            Write-DeployLog "Removing failed release directory '$appDir' completely before restoring previous release..." "INFO"
            Remove-Item -Path $appDir -Recurse -Force
        }
        New-Item -ItemType Directory -Path $appDir -Force | Out-Null

        # 4. Restore Previous Release Files into Clean $appDir (without copying .env secrets into App\)
        Copy-Item -Path "$backupAppDir\*" -Destination $appDir -Recurse -Force
        if (Test-Path "$appDir\.env") {
            Remove-Item -Path "$appDir\.env" -Force -ErrorAction SilentlyContinue
        }
        if (Test-Path $metaFile) {
            Copy-Item -Path $metaFile -Destination "$appDir\release_metadata.json" -Force
        }
        Write-DeployLog "Cleanly restored previous application release ($expectedPrevCommit) from $backupAppDir into fresh $appDir" "INFO"

        # 5. Fallback dependency/build only if explicitly running as non-SYSTEM and missing
        if (-not (Test-Path "$appDir\node_modules")) {
            if ($isSystemAccount) {
                throw "[FAIL-CLOSED] Restored node_modules missing and SYSTEM must never run npm ci."
            }
            Push-Location $appDir
            try {
                & npm ci --ignore-scripts
                Assert-NativeExitCode "Rollback: npm ci --ignore-scripts"
            } finally {
                Pop-Location
            }
        }
        if (-not (Test-Path "$appDir\dist\index.html")) {
            if ($isSystemAccount) {
                throw "[FAIL-CLOSED] Restored dist\index.html missing and SYSTEM must never run npm run build."
            }
            Push-Location $appDir
            try {
                & npm run build
                Assert-NativeExitCode "Rollback: npm run build"
            } finally {
                Pop-Location
            }
        }

        # 6. Restore Service Configuration XML if present (Config\.env.production remains in Config\ via PROCUREMENT_ENV_FILE)
        if (Test-Path "$SourceReleaseDir\Service\$ServiceName.xml") {
            if (-not (Test-Path $serviceDir)) { New-Item -ItemType Directory -Path $serviceDir -Force | Out-Null }
            Copy-Item -Path "$SourceReleaseDir\Service\$ServiceName.xml" -Destination "$serviceDir\$ServiceName.xml" -Force
            Write-DeployLog "Restored previous WinSW service configuration XML." "INFO"
        }

        # 7. Start Previous Release
        $startScript = Resolve-HelperScript -ScriptName "start-service.ps1" -RepoBaseDir $appDir
        & $startScript -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
        Assert-NativeExitCode "Rollback: Start Service $ServiceName"
        Start-Sleep -Seconds 4

        # 8. Verify Previous Git Commit & Full Health Check
        $healthScript = Resolve-HelperScript -ScriptName "check-health.ps1" -RepoBaseDir $appDir
        if ($expectedPrevCommit -and $expectedPrevCommit -ne "unknown") {
            $shortPrev = if ($expectedPrevCommit.Length -ge 7) { $expectedPrevCommit.Substring(0, 7) } else { $expectedPrevCommit }
            & $healthScript -HostIp $HostIp -Port $Port -ServiceName $ServiceName -InstallRoot $InstallRoot -ExpectedCommit $shortPrev
        } else {
            & $healthScript -HostIp $HostIp -Port $Port -ServiceName $ServiceName -InstallRoot $InstallRoot
        }
        Assert-NativeExitCode "Rollback: Post-Rollback Health & Commit Verification"

        Write-DeployLog "=== [ROLLBACK VERIFIED] Clean previous release (Commit: $expectedPrevCommit) restored and verified healthy ===" "PASS"
        return $true
    } catch {
        Write-DeployLog "CRITICAL: Rollback failed verification: $($_.Exception.Message)" "ERROR"
        return $false
    }
}

Write-DeployLog "Starting Samchuk Procurement Standalone Deployment Pipeline V1.2 (Timestamp: $timestamp)"
Write-DeployLog "Parameters: CheckOnly=$CheckOnly, DryRun=$DryRun, Install=$Install, Update=$Update, Rollback=$Rollback, ActivateStagedOnly=$ActivateStagedOnly, TargetCommit=$TargetCommit"

# Handle Explicit Rollback Mode (-Rollback) with exact -TargetCommit matching
if ($Rollback) {
    $allBackups = Get-ChildItem -Path "$BackupRoot\Releases" -Directory -ErrorAction SilentlyContinue | Sort-Object CreationTime -Descending
    if (-not $allBackups -or $allBackups.Count -eq 0) {
        Write-DeployLog "[FAIL] No previous release backups found in $BackupRoot\Releases" "ERROR"
        exit 1
    }

    $selectedBackup = $null
    if ($TargetCommit) {
        $normTarget = $TargetCommit.Trim().ToLower()
        $shortTarget = if ($normTarget.Length -ge 7) { $normTarget.Substring(0, 7) } else { $normTarget }
        foreach ($bk in $allBackups) {
            $mPath = Join-Path $bk.FullName "release_metadata.json"
            if (Test-Path $mPath) {
                try {
                    $mObj = Get-Content -Path $mPath -Raw -Encoding UTF8 | ConvertFrom-Json
                    $bkCommit = ([string]$mObj.gitCommit).Trim().ToLower()
                    if ($bkCommit -eq $normTarget -or ($bkCommit.Length -ge 7 -and $normTarget.StartsWith($bkCommit))) {
                        $selectedBackup = $bk
                        break
                    }
                } catch {}
            }
        }
        if (-not $selectedBackup) {
            Write-DeployLog "[FAIL-CLOSED] No verified backup release found in $BackupRoot\Releases matching approved TargetCommit '$TargetCommit' (prefix $shortTarget)." "ERROR"
            exit 1
        }
    } else {
        $selectedBackup = $allBackups | Select-Object -First 1
    }

    Write-DeployLog "Selected Rollback Backup Archive: $($selectedBackup.FullName)" "INFO"
    $rbOk = Invoke-AppRollback -SourceReleaseDir $selectedBackup.FullName
    if (-not $rbOk) {
        exit 1
    }
    exit 0
}

$sourceRepoRoot = if ($ActivateStagedOnly -and $StagedReleaseDir) { $StagedReleaseDir } else { (Resolve-Path "$PSScriptRoot\..").Path }

# =============================================================================
# STEP 1 — READ-ONLY PREFLIGHT
# =============================================================================
Write-DeployLog "=== [STEP 1/13] READ-ONLY PREFLIGHT ==="

$osInfo = Get-CimInstance Win32_OperatingSystem
Write-DeployLog "OS Version: $($osInfo.Caption) ($($osInfo.Version))"

$nodeVer = & node -v
Assert-NativeExitCode "node -v"
if (-not $ActivateStagedOnly) {
    $npmVer = & npm -v
    Assert-NativeExitCode "npm -v"
    $gitVer = & git --version
    Assert-NativeExitCode "git --version"
    Write-DeployLog "Runtime: Node.js $nodeVer | NPM $npmVer | $gitVer"
} else {
    Write-DeployLog "Runtime (Privileged Staged Activation Only): Node.js $nodeVer"
}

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

# Verify Production .env Configuration exists in Config\
$prodEnvFile = Resolve-ProductionEnvFile
Write-DeployLog "Verified Production Configuration File: $prodEnvFile" "PASS"

# Verify HTTPS Certificate & Private Key
$certPath = if (Test-Path "$certDir\procurement.crt") { "$certDir\procurement.crt" } else { "$certDir\server.crt" }
$keyPath  = if (Test-Path "$certDir\procurement.key") { "$certDir\procurement.key" } else { "$certDir\server.key" }
$certScript = Resolve-HelperScript -ScriptName "check-certificate.ps1" -RepoBaseDir $sourceRepoRoot
& $certScript -CertPath $certPath -KeyPath $keyPath -ExpectedIp $HostIp
Assert-NativeExitCode "check-certificate.ps1"

Write-DeployLog "[STEP 1 PASS] Read-only preflight checks passed." "PASS"

# If -CheckOnly is requested, run Step 7 Read-Only Database Audit and exit without modifying anything
if ($CheckOnly) {
    Write-DeployLog "=== [CHECK-ONLY MODE] Running Read-Only Database Schema Audit ==="
    Push-Location $sourceRepoRoot
    try {
        $prevEnvFile = $env:PROCUREMENT_ENV_FILE
        $env:PROCUREMENT_ENV_FILE = $prodEnvFile
        $tsxEntry = Join-Path $sourceRepoRoot "node_modules\tsx\dist\cli.mjs"
        if (Test-Path $tsxEntry) {
            & node $tsxEntry scripts/db-schema-audit.ts
        } else {
            & npx tsx scripts/db-schema-audit.ts
        }
        Assert-NativeExitCode "Read-Only Database Schema Audit (-CheckOnly)"
    } finally {
        $env:PROCUREMENT_ENV_FILE = $prevEnvFile
        Pop-Location
    }
    Write-DeployLog "CheckOnly completed successfully. No application, service, or database state was modified." "PASS"
    exit 0
}

$previousCommit = "unknown"
$resolvedTargetCommit = "local-source"
$activeMetaPrevPath = "$appDir\release_metadata.json"
if (Test-Path $activeMetaPrevPath) {
    try {
        $activeMetaObj = Get-Content -Path $activeMetaPrevPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($activeMetaObj.gitCommit) { $previousCommit = [string]$activeMetaObj.gitCommit }
    } catch {}
}

if ($ActivateStagedOnly) {
    # PRIVILEGED ACTIVATION ONLY: Verify pre-built staged directory manifest & skip Steps 2-6 completely (ZERO npm!)
    if (-not $StagedReleaseDir -or -not (Test-Path $StagedReleaseDir)) {
        throw "[FAIL-CLOSED] -ActivateStagedOnly requires an existing -StagedReleaseDir."
    }
    $stagedMetaPath = Join-Path $StagedReleaseDir "release_metadata.json"
    if (-not (Test-Path $stagedMetaPath)) {
        throw "[FAIL-CLOSED] Missing release_metadata.json in -StagedReleaseDir '$StagedReleaseDir'."
    }
    $stagedMeta = Get-Content -Path $stagedMetaPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not $stagedMeta.readyForActivation) {
        throw "[FAIL-CLOSED] Staged release '$StagedReleaseDir' is not marked readyForActivation=true."
    }
    if ($TargetCommit -and ([string]$stagedMeta.gitCommit).Trim().ToLower() -ne $TargetCommit.Trim().ToLower()) {
        throw "[FAIL-CLOSED] -StagedReleaseDir commit '$($stagedMeta.gitCommit)' does not match -TargetCommit '$TargetCommit'."
    }
    Verify-DirectoryManifestHashes -TargetDir $StagedReleaseDir
    $stagingReleaseDir = $StagedReleaseDir
    $resolvedTargetCommit = ([string]$stagedMeta.gitCommit).Trim().ToLower()
    Write-DeployLog "[PRIVILEGED ACTIVATION] Verified pre-staged release '$stagingReleaseDir' (Commit: $resolvedTargetCommit). Skipping Git/npm/Build." "PASS"
} else {
    # Standard Operator Flow: refuse running npm under SYSTEM
    if ($isSystemAccount) {
        throw "[FAIL-CLOSED] Security violation: Full Git/npm ci/Build deployment MUST NOT run as NT AUTHORITY\SYSTEM. Use stage-release.ps1 + -ActivateStagedOnly."
    }

    # =========================================================================
    # STEP 2 — VERIFY GIT REPOSITORY (FAIL-CLOSED ON DIRTY WORKING TREE)
    # =========================================================================
    Write-DeployLog "=== [STEP 2/13] VERIFY GIT REPOSITORY ==="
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
        $headSha = (& git rev-parse HEAD).Trim()
        Assert-NativeExitCode "git rev-parse HEAD"
        if ($previousCommit -eq "unknown") { $previousCommit = $headSha }
        $resolvedTargetCommit = $headSha
        Write-DeployLog "Verified clean Git repository on branch '$currentBranch' (Current Commit: $headSha)" "PASS"
    } finally {
        Pop-Location
    }

    # =========================================================================
    # STEP 3 — FETCH TARGET COMMIT
    # =========================================================================
    Write-DeployLog "=== [STEP 3/13] FETCH TARGET COMMIT ==="
    Write-DeployStatusStage -Stage "DOWNLOADING" -StageLabel "กำลังดาวน์โหลด"
    Push-Location $sourceRepoRoot
    try {
        if ($Update -or $TargetCommit) {
            & git fetch origin
            Assert-NativeExitCode "git fetch origin"

            if ($TargetCommit) {
                $resolvedTargetCommit = (& git rev-parse $TargetCommit).Trim()
                Assert-NativeExitCode "git rev-parse $TargetCommit"
            } else {
                $upstreamRef = "origin/$currentBranch"
                $resolvedTargetCommit = (& git rev-parse $upstreamRef).Trim()
                Assert-NativeExitCode "git rev-parse $upstreamRef"
            }

            if (-not $DryRun) {
                if ($TargetCommit) {
                    & git checkout --detach $resolvedTargetCommit
                    Assert-NativeExitCode "git checkout $resolvedTargetCommit"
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

    # =========================================================================
    # STEP 4 — CREATE VERSIONED STAGING RELEASE
    # =========================================================================
    Write-DeployLog "=== [STEP 4/13] CREATE STAGING RELEASE ==="
    $shortTarget = if ($resolvedTargetCommit.Length -ge 7) { $resolvedTargetCommit.Substring(0, 7) } else { $resolvedTargetCommit }
    $stagingReleaseDir = "$StagingRoot\Release_${timestamp}_${shortTarget}"
    New-Item -ItemType Directory -Path $stagingReleaseDir -Force | Out-Null

    Copy-Item -Path "$sourceRepoRoot\*" -Destination $stagingReleaseDir -Exclude @(".git", ".env", ".env.*", "node_modules", "dist", "data", "logs", "Logs", "Backups") -Recurse -Force
    if (-not (Test-Path "$stagingReleaseDir\package.json") -or -not (Test-Path "$stagingReleaseDir\package-lock.json")) {
        throw "[FAIL-CLOSED] Staging release at $stagingReleaseDir is missing package.json or package-lock.json."
    }
    Write-DeployLog "Created isolated staging release directory: $stagingReleaseDir" "PASS"

    # =========================================================================
    # STEP 5 — INSTALL DEPENDENCIES IN STAGING (DETERMINISTIC npm ci --ignore-scripts)
    # =========================================================================
    Write-DeployLog "=== [STEP 5/13] INSTALL DEPENDENCIES (npm ci --ignore-scripts) ==="
    Write-DeployStatusStage -Stage "INSTALLING_DEPS" -StageLabel "กำลังติดตั้ง Dependencies"
    Push-Location $stagingReleaseDir
    try {
        & npm ci --ignore-scripts
        Assert-NativeExitCode "Staging: npm ci --ignore-scripts"
        Write-DeployLog "[STEP 5 PASS] Dependencies installed deterministically in staging." "PASS"
    } finally {
        Pop-Location
    }

    # =========================================================================
    # STEP 6 — LINT, ISOLATED AUTOMATED TESTS & PRODUCTION BUILD IN STAGING
    # =========================================================================
    Write-DeployLog "=== [STEP 6/13] LINT, TEST (ISOLATED FROM PROD CREDENTIALS) & BUILD ==="
    Write-DeployStatusStage -Stage "BUILDING" -StageLabel "กำลัง Build"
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
}

# =============================================================================
# STEP 7 — STRICT READ-ONLY DATABASE AUDIT (CONTROLLED .ENV LOADING)
# =============================================================================
Write-DeployLog "=== [STEP 7/13] STRICT DATABASE COMPATIBILITY AUDIT ==="
Push-Location $stagingReleaseDir
try {
    $prevEnvFile = $env:PROCUREMENT_ENV_FILE
    $env:PROCUREMENT_ENV_FILE = $prodEnvFile
    $tsxEntry = Join-Path $stagingReleaseDir "node_modules\tsx\dist\cli.mjs"

    if ($ApproveMigrations -and -not $DryRun) {
        Write-DeployLog "Explicit -ApproveMigrations flag provided. Executing safe non-destructive schema migration..." "WARN"
        if (Test-Path $tsxEntry) {
            & node $tsxEntry scripts/db-migrate.ts --approve-migrations
        } else {
            & npx tsx scripts/db-migrate.ts --approve-migrations
        }
        Assert-NativeExitCode "Approved Database Schema Migration"
    }

    if (Test-Path $tsxEntry) {
        & node $tsxEntry scripts/db-schema-audit.ts
    } else {
        & npx tsx scripts/db-schema-audit.ts
    }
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
Write-DeployStatusStage -Stage "BACKING_UP" -StageLabel "กำลังสำรองระบบ"

$shortPrevBackup = if ($previousCommit.Length -ge 7) { $previousCommit.Substring(0, 7) } else { $previousCommit }
$releaseBackupDir = "$BackupRoot\Releases\Release_${timestamp}_${shortPrevBackup}"
New-Item -ItemType Directory -Path "$releaseBackupDir\App" -Force | Out-Null
New-Item -ItemType Directory -Path "$releaseBackupDir\Config" -Force | Out-Null
New-Item -ItemType Directory -Path "$releaseBackupDir\Service" -Force | Out-Null

$prevPkgHash = ""
if (Test-Path $appDir) {
    Copy-Item -Path "$appDir\*" -Destination "$releaseBackupDir\App" -Recurse -Force
    if (Test-Path "$releaseBackupDir\App\package.json") {
        $prevPkgHash = (Get-FileHash -Path "$releaseBackupDir\App\package.json" -Algorithm SHA256).Hash.ToLower()
    }
}
if (Test-Path $prodEnvFile) {
    $envDestName = Split-Path -Leaf $prodEnvFile
    Copy-Item -Path $prodEnvFile -Destination "$releaseBackupDir\Config\$envDestName" -Force
}
if (Test-Path "$serviceDir\$ServiceName.xml") {
    Copy-Item -Path "$serviceDir\$ServiceName.xml" -Destination "$releaseBackupDir\Service\$ServiceName.xml" -Force
}

$backupMeta = @{
    backedUpAt        = (Get-Date).ToString("o")
    gitCommit         = $previousCommit
    buildVersion      = "2.0.0-${shortPrevBackup}"
    packageJsonSha256 = $prevPkgHash
    nodeVersion       = $nodeVer
    serviceName       = $ServiceName
    port              = $Port
} | ConvertTo-Json
Set-Content -Path "$releaseBackupDir\release_metadata.json" -Value $backupMeta -Encoding UTF8
Write-DeployLog "[STEP 8 PASS] Full release backup archived at: $releaseBackupDir" "PASS"

# =============================================================================
# STEP 9 through STEP 12 — SERVICE STOP, ACTIVATE RELEASE, START & VERIFY HEALTH
# =============================================================================
try {
    # STEP 9 — STOP TARGET SERVICE ONLY
    Write-DeployLog "=== [STEP 9/13] STOP TARGET SERVICE ($ServiceName) ==="
    Write-DeployStatusStage -Stage "RESTARTING_SERVICE" -StageLabel "กำลัง Restart Service"
    $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if ($svc -and $svc.Status -ne 'Stopped') {
        $stopScript = Resolve-HelperScript -ScriptName "stop-service.ps1" -RepoBaseDir $sourceRepoRoot
        & $stopScript -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
        Assert-NativeExitCode "stop-service.ps1"
    }

    # STEP 10 — ACTIVATE VALIDATED RELEASE (P0-07: Clean Release Directory Replacement, NO secret copy to App\.env)
    Write-DeployLog "=== [STEP 10/13] ACTIVATE VALIDATED RELEASE (CLEAN DIRECTORY SWITCH) ==="
    if (-not (Test-Path "$stagingReleaseDir\dist\index.html") -or -not (Test-Path "$stagingReleaseDir\package-lock.json")) {
        throw "[FAIL-CLOSED] Staging release at '$stagingReleaseDir' is incomplete. Aborting directory switch."
    }
    if (Test-Path $appDir) {
        Remove-Item -Path $appDir -Recurse -Force
    }
    New-Item -ItemType Directory -Path $appDir -Force | Out-Null
    Copy-Item -Path "$stagingReleaseDir\*" -Destination $appDir -Recurse -Force
    if (Test-Path "$appDir\.env") {
        Remove-Item -Path "$appDir\.env" -Force -ErrorAction SilentlyContinue
    }

    $shortActivated = if ($resolvedTargetCommit.Length -ge 7) { $resolvedTargetCommit.Substring(0, 7) } else { $resolvedTargetCommit }
    $activeMeta = @{
        deployedAt     = (Get-Date).ToString("o")
        gitCommit      = $resolvedTargetCommit
        previousCommit = $previousCommit
        buildVersion   = "2.0.0-${shortActivated}"
        nodeVersion    = $nodeVer
        serviceName    = $ServiceName
        port           = $Port
    } | ConvertTo-Json
    Set-Content -Path "$appDir\release_metadata.json" -Value $activeMeta -Encoding UTF8
    Write-DeployLog "[STEP 10 PASS] Cleanly activated staging release ($resolvedTargetCommit) into fresh $appDir (Service reads $prodEnvFile directly via PROCUREMENT_ENV_FILE)" "PASS"

    # STEP 11 — START TARGET SERVICE
    Write-DeployLog "=== [STEP 11/13] START TARGET SERVICE ($ServiceName) ==="
    if ($Install -or -not $svc) {
        $installScript = Resolve-HelperScript -ScriptName "install-windows-service.ps1" -RepoBaseDir $appDir
        & $installScript -ServiceName $ServiceName -InstallRoot $InstallRoot -BackupRoot $BackupRoot -Port $Port
        Assert-NativeExitCode "install-windows-service.ps1"
    }
    $startScript = Resolve-HelperScript -ScriptName "start-service.ps1" -RepoBaseDir $appDir
    & $startScript -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
    Assert-NativeExitCode "start-service.ps1"
    Start-Sleep -Seconds 4

    # STEP 12 — VERIFY HEALTH AND RELEASE IDENTITY
    Write-DeployLog "=== [STEP 12/13] VERIFY HEALTH AND RELEASE IDENTITY ==="
    Write-DeployStatusStage -Stage "VERIFYING_HEALTH" -StageLabel "กำลังตรวจสอบระบบ"
    $healthScript = Resolve-HelperScript -ScriptName "check-health.ps1" -RepoBaseDir $appDir
    & $healthScript -HostIp $HostIp -Port $Port -ServiceName $ServiceName -InstallRoot $InstallRoot -ExpectedCommit $shortActivated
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
