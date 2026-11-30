# =============================================================================
# Samchuk Hospital Procurement Standalone — Privileged Background Activator (SAM-DEV V1.2)
# File: scripts/invoke-independent-updater.ps1
# Protected Install Location: D:\WebApps\Procurement\Updater\invoke-independent-updater.ps1
# Executed by: Windows Scheduled Task "ProcurementStandaloneUpdater" (SYSTEM)
# =============================================================================
#
# Security & Architecture Guarantees (SAM-DEV V1.2 P0):
#   1. Privilege Separation: NEVER runs Download, `npm ci`, or `npm run build` as SYSTEM.
#      Unprivileged staging/build runs strictly under Scheduled Task "ProcurementStandaloneBuilder".
#   2. Atomic OS-Level Locking: Uses FileMode::CreateNew (`updater.lock`) to eliminate TOCTOU race conditions.
#   3. Replay Protection: Rejects duplicate requestId already recorded in update-history.json / update-status.json.
#   4. Real SHA-256 Verification: Verifies every file in `release_manifest.sha256` AND matches
#      approved `checksumSha256` via Get-FileHash before activating or rolling back.
#   5. Strict Rollback Policy: Enforces `isRollbackTarget -eq $true`, restores exact approved -TargetCommit,
#      and verifies live Health Check + `/health/version` Commit before reporting ROLLED_BACK.
#   6. Real Step-by-Step Progress: Never pre-writes fake sequential stages; delegates stage writes
#      to stage-release.ps1 and Deploy_Procurement.ps1 at actual execution time.
# =============================================================================

param(
    [string]$ServiceName     = "ProcurementStandalone",
    [string]$InstallRoot     = "D:\WebApps\Procurement",
    [string]$BackupRoot      = "D:\Backups\Procurement",
    [string]$StagingRoot     = "D:\Deployments\Procurement",
    [string]$HostIp          = "10.2.0.23",
    [int]$Port               = 4102,
    [string]$BuilderTaskName = "ProcurementStandaloneBuilder"
)

$ErrorActionPreference = "Stop"

$configDir        = "$InstallRoot\Config"
$queueDir         = "$configDir\update-queue"
$queueFile        = "$queueDir\request.json"
$pendingStatus    = "$queueDir\pending-status.json"
$queueLockFile    = "$queueDir\update-lock.json"
$legacyLockFile   = "$configDir\update-lock.json"
$processLockFile  = "$configDir\updater.lock"
$statusFile       = "$configDir\update-status.json"
$historyFile      = "$configDir\update-history.json"
$approvedFile     = "$configDir\approved-releases.json"
$logDir           = "$InstallRoot\Logs"

if (-not (Test-Path $logDir)) {
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
}
$ts = Get-Date -Format "yyyyMMdd_HHmmss"
$updaterLog = "$logDir\update_$ts.log"

function Write-UpdaterLog {
    param([string]$Message, [string]$Level = "INFO")
    $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] [$Level] $Message"
    Add-Content -Path $updaterLog -Value $line -Encoding UTF8
}

function Set-UpdateStage {
    param(
        [object]$BaseStatus,
        [string]$Stage,
        [string]$StageLabel,
        [bool]$HealthVerified = $false,
        [bool]$RollbackPerformed = $false,
        [string]$ErrorMessage = $null,
        [string]$CompletedAt = $null
    )
    $BaseStatus.stage = $Stage
    $BaseStatus.stageLabel = $StageLabel
    $BaseStatus.updatedAt = (Get-Date).ToString("o")
    $BaseStatus.healthVerified = $HealthVerified
    $BaseStatus.rollbackPerformed = $RollbackPerformed
    $BaseStatus.errorMessage = $ErrorMessage
    $BaseStatus.completedAt = $CompletedAt
    $json = $BaseStatus | ConvertTo-Json -Depth 5
    Set-Content -Path $statusFile -Value $json -Encoding UTF8
}

function Add-UpdateHistoryRecord {
    param([object]$Record)
    $list = @()
    if (Test-Path $historyFile) {
        try {
            $parsed = Get-Content -Path $historyFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($parsed -is [System.Array]) { $list = @($parsed) }
            elseif ($parsed) { $list = @($parsed) }
        } catch {
            $list = @()
        }
    }
    $newList = @($Record) + @($list | Where-Object { $_.requestId -ne $Record.requestId })
    if ($newList.Count -gt 100) {
        $newList = $newList[0..99]
    }
    $json = ConvertTo-Json -InputObject @($newList) -Depth 5
    Set-Content -Path $historyFile -Value $json -Encoding UTF8
}

function Resolve-ProtectedScript {
    param([string]$FileName, [string]$FallbackRelative)
    $protectedCandidate = Join-Path $PSScriptRoot $FileName
    if (Test-Path $protectedCandidate) { return $protectedCandidate }
    $fallbackCandidate = Join-Path (Resolve-Path "$PSScriptRoot\..").Path $FallbackRelative
    if (Test-Path $fallbackCandidate) { return $fallbackCandidate }
    throw "[FAIL-CLOSED] Protected script '$FileName' not found in '$PSScriptRoot' or '$FallbackRelative'."
}

function Verify-StagedManifestAndSha256 {
    param(
        [string]$StagedDir,
        [string]$ReleaseId,
        [string]$TargetCommit,
        [string]$ExpectedChecksum
    )
    if (-not (Test-Path $StagedDir)) {
        throw "[FAIL-CLOSED] Staged release directory '$StagedDir' does not exist."
    }

    $metaPath = Join-Path $StagedDir "release_metadata.json"
    $manifestPath = Join-Path $StagedDir "release_manifest.sha256"
    if (-not (Test-Path $metaPath) -or -not (Test-Path $manifestPath)) {
        throw "[FAIL-CLOSED] Missing release_metadata.json or release_manifest.sha256 in '$StagedDir'."
    }

    $meta = Get-Content -Path $metaPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not $meta.readyForActivation) {
        throw "[FAIL-CLOSED] Staged release at '$StagedDir' is not marked readyForActivation=true."
    }
    if (([string]$meta.gitCommit).Trim().ToLower() -ne $TargetCommit.ToLower()) {
        throw "[FAIL-CLOSED] Staged release commit mismatch: expected '$TargetCommit', got '$($meta.gitCommit)'."
    }

    # Verify EVERY file hash recorded in release_manifest.sha256 using Get-FileHash
    $lines = Get-Content -Path $manifestPath -Encoding UTF8 | Where-Object { $_.Trim().Length -gt 0 }
    if ($lines.Count -lt 4) {
        throw "[FAIL-CLOSED] Invalid or truncated release_manifest.sha256 at '$manifestPath'."
    }
    foreach ($line in $lines) {
        if ($line -notmatch '^([a-fA-F0-9]{64})\s+(.+)$') {
            throw "[FAIL-CLOSED] Malformed line in release_manifest.sha256: $line"
        }
        $expectedFileHash = $matches[1].ToLower()
        $relFile = ($matches[2].Trim() -replace '/', '\')
        $fullFilePath = Join-Path $StagedDir $relFile
        if (-not (Test-Path $fullFilePath)) {
            throw "[FAIL-CLOSED] Manifest file missing from staging directory: $relFile"
        }
        $actualFileHash = (Get-FileHash -Path $fullFilePath -Algorithm SHA256).Hash.ToLower()
        if ($actualFileHash -ne $expectedFileHash) {
            throw "[FAIL-CLOSED] SHA-256 tamper detected in staged file '$relFile': expected $expectedFileHash, got $actualFileHash."
        }
    }

    # Verify approved SHA-256 against manifest, archive artifact, or package-lock.json
    $manifestHash = (Get-FileHash -Path $manifestPath -Algorithm SHA256).Hash.ToLower()
    $pkgLockHash  = (Get-FileHash -Path (Join-Path $StagedDir "package-lock.json") -Algorithm SHA256).Hash.ToLower()
    $archivePath  = "$StagingRoot\Artifacts\${ReleaseId}.zip"
    $archiveHash  = if (Test-Path $archivePath) { (Get-FileHash -Path $archivePath -Algorithm SHA256).Hash.ToLower() } else { "" }

    $normExpected = $ExpectedChecksum.Trim().ToLower()
    if ($normExpected -ne $manifestHash -and $normExpected -ne $pkgLockHash -and ($archiveHash -eq "" -or $normExpected -ne $archiveHash)) {
        throw "[FAIL-CLOSED] Approved checksumSha256 ($normExpected) does not match verified staged release hashes (manifest=$manifestHash, package-lock=$pkgLockHash, archive=$archiveHash)."
    }

    Write-UpdaterLog "Verified SHA-256 integrity across $($lines.Count) staged files (Manifest: $manifestHash)." "PASS"
}

function Verify-LiveHealthAndCommit {
    param([string]$ExpectedCommit)
    $checkHealthScript = Resolve-ProtectedScript -FileName "check-health.ps1" -FallbackRelative "scripts\check-health.ps1"
    $shortOrFull = if ($ExpectedCommit.Length -ge 7) { $ExpectedCommit.Substring(0, 7) } else { $ExpectedCommit }

    & $checkHealthScript -HostIp $HostIp -Port $Port -ServiceName $ServiceName -InstallRoot $InstallRoot -ExpectedCommit $shortOrFull
    if ($LASTEXITCODE -ne 0) {
        throw "[HEALTH VERIFY FAIL] check-health.ps1 exited with code $LASTEXITCODE (ExpectedCommit=$shortOrFull)."
    }

    $readyRes = Invoke-RestMethod -Uri "https://${HostIp}:${Port}/api/Procurement/health/ready" -Method Get -TimeoutSec 10
    if ($readyRes.status -ne "READY" -or -not $readyRes.schemaCompatible) {
        throw "[HEALTH VERIFY FAIL] /health/ready did not report READY + schemaCompatible=true."
    }

    $verRes = Invoke-RestMethod -Uri "https://${HostIp}:${Port}/api/Procurement/health/version" -Method Get -TimeoutSec 10
    $runningCommit = ([string]$verRes.gitCommit).Trim().ToLower()
    if ($ExpectedCommit -and $runningCommit -notmatch [regex]::Escape($shortOrFull.ToLower())) {
        throw "[HEALTH VERIFY FAIL] /health/version commit mismatch: expected '$ExpectedCommit', running '$runningCommit'."
    }
    Write-UpdaterLog "Verified live HTTPS health & commit identity (/health/ready=READY, /health/version=$runningCommit)." "PASS"
}

if (-not (Test-Path $queueFile)) {
    Write-UpdaterLog "No queued update request found at $queueFile. Exiting cleanly." "INFO"
    exit 0
}

# 1. OS-Level Atomic Process Locking (`FileMode::CreateNew` prevents concurrent execution races)
if (Test-Path $processLockFile) {
    $lockItem = Get-Item -Path $processLockFile -ErrorAction SilentlyContinue
    if ($lockItem -and ((Get-Date) - $lockItem.LastWriteTime).TotalMinutes -ge 30) {
        Remove-Item -Path $processLockFile -Force -ErrorAction SilentlyContinue
    }
}

$lockAcquired = $false
try {
    $lockStream = [System.IO.File]::Open(
        $processLockFile,
        [System.IO.FileMode]::CreateNew,
        [System.IO.FileAccess]::Write,
        [System.IO.FileShare]::None
    )
    try {
        $lockPayload = [System.Text.Encoding]::UTF8.GetBytes((@{ pid = $PID; acquiredAt = (Get-Date).ToString("o") } | ConvertTo-Json -Compress))
        $lockStream.Write($lockPayload, 0, $lockPayload.Length)
    } finally {
        $lockStream.Dispose()
    }
    $lockAcquired = $true
} catch [System.IO.IOException] {
    Write-UpdaterLog "Concurrent updater execution blocked by OS-level atomic lock at $processLockFile." "WARN"
    exit 1
}

$statusObj = [ordered]@{
    requestId         = $null
    operation         = $null
    releaseId         = $null
    targetVersion     = $null
    targetCommit      = $null
    previousVersion   = "2.0.0"
    previousCommit    = "unknown"
    stage             = "CHECKING_VERSION"
    stageLabel        = "กำลังตรวจสอบเวอร์ชัน"
    startedAt         = (Get-Date).ToString("o")
    updatedAt         = (Get-Date).ToString("o")
    completedAt       = $null
    healthVerified    = $false
    rollbackPerformed = $false
    errorMessage      = $null
    requestedBy       = "admin"
}

try {
    # 2. Read & immediately consume queue request
    $reqRaw = Get-Content -Path $queueFile -Raw -Encoding UTF8
    Remove-Item -Path $queueFile -Force -ErrorAction SilentlyContinue
    $req = $reqRaw | ConvertFrom-Json

    $requestId   = [string]$req.requestId
    $operation   = [string]$req.operation
    $releaseId   = [string]$req.releaseId
    $requestedBy = if ($req.requestedBy) { [string]$req.requestedBy } else { "admin" }

    $statusObj.requestId   = $requestId
    $statusObj.operation   = $operation
    $statusObj.releaseId   = $releaseId
    $statusObj.requestedBy = $requestedBy

    # 3. Strict Bounded Input Validation
    if ($requestId -notmatch '^[A-Za-z0-9._-]{6,64}$' -or $releaseId -notmatch '^[A-Za-z0-9._-]{2,64}$') {
        throw "Invalid requestId or releaseId format in queued update request."
    }
    if ($operation -ne "UPDATE" -and $operation -ne "ROLLBACK") {
        throw "Unsupported operation '$operation'. Only UPDATE or ROLLBACK is permitted."
    }

    # 4. Replay Protection: reject duplicate requestId already in history or current status
    if (Test-Path $historyFile) {
        $histParsed = Get-Content -Path $historyFile -Raw -Encoding UTF8 | ConvertFrom-Json
        $histItems = if ($histParsed -is [System.Array]) { $histParsed } elseif ($histParsed) { @($histParsed) } else { @() }
        if ($histItems | Where-Object { $_.requestId -eq $requestId }) {
            throw "[FAIL-CLOSED] Replay detected: requestId '$requestId' has already been processed in update-history.json."
        }
    }
    if (Test-Path $statusFile) {
        try {
            $prevStatus = Get-Content -Path $statusFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($prevStatus.requestId -eq $requestId -and $prevStatus.completedAt) {
                throw "[FAIL-CLOSED] Replay detected: requestId '$requestId' already completed in update-status.json."
            }
        } catch {
            if ($_.Exception.Message -match 'Replay detected') { throw }
        }
    }

    # Read current release metadata
    $currentMetaPath = "$InstallRoot\App\release_metadata.json"
    if (Test-Path $currentMetaPath) {
        try {
            $curMeta = Get-Content -Path $currentMetaPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($curMeta.gitCommit) { $statusObj.previousCommit = [string]$curMeta.gitCommit }
            if ($curMeta.buildVersion) { $statusObj.previousVersion = [string]$curMeta.buildVersion }
        } catch {}
    }

    Set-UpdateStage -BaseStatus $statusObj -Stage "CHECKING_VERSION" -StageLabel "กำลังตรวจสอบเวอร์ชัน"
    if (Test-Path $pendingStatus) {
        Remove-Item -Path $pendingStatus -Force -ErrorAction SilentlyContinue
    }
    Write-UpdaterLog "Processing $operation request ($requestId) for releaseId '$releaseId' by '$requestedBy'"

    # 5. Verify OS-Admin Approved Release Allowlist + 40-char Commit SHA + 64-char SHA-256
    if (-not (Test-Path $approvedFile)) {
        throw "Missing approved-releases.json at $approvedFile."
    }
    $approvedRaw = Get-Content -Path $approvedFile -Raw -Encoding UTF8 | ConvertFrom-Json
    $approvedList = if ($approvedRaw.approvedReleases) { $approvedRaw.approvedReleases } else { $approvedRaw }
    $approvedEntry = $approvedList | Where-Object { $_.releaseId -eq $releaseId } | Select-Object -First 1

    if (-not $approvedEntry) {
        throw "Release '$releaseId' is NOT in OS Administrator approved-releases.json allowlist."
    }

    $targetCommit     = [string]$approvedEntry.commitSha
    $targetVersion    = [string]$approvedEntry.version
    $expectedChecksum = [string]$approvedEntry.checksumSha256

    if ($targetCommit -notmatch '^[a-fA-F0-9]{40}$') {
        throw "Approved release '$releaseId' has invalid immutable 40-char commitSha '$targetCommit'."
    }
    if ($expectedChecksum -notmatch '^[a-fA-F0-9]{64}$') {
        throw "Approved release '$releaseId' has invalid 64-char checksumSha256 '$expectedChecksum'."
    }

    $statusObj.targetVersion = $targetVersion
    $statusObj.targetCommit  = $targetCommit

    $deployScript = Resolve-ProtectedScript -FileName "Deploy_Procurement.ps1" -FallbackRelative "deployment\Deploy_Procurement.ps1"

    # 6. ROLLBACK FLOW: Strict isRollbackTarget + Exact TargetCommit + Real Health & Commit Verification
    if ($operation -eq "ROLLBACK") {
        if (-not [bool]$approvedEntry.isRollbackTarget) {
            throw "[FAIL-CLOSED] Release '$releaseId' is NOT marked isRollbackTarget=true in approved-releases.json."
        }

        Set-UpdateStage -BaseStatus $statusObj -Stage "RESTARTING_SERVICE" -StageLabel "กำลัง Restart Service"
        & $deployScript -Rollback -TargetCommit $targetCommit -ServiceName $ServiceName -InstallRoot $InstallRoot -BackupRoot $BackupRoot -StagingRoot $StagingRoot -HostIp $HostIp -Port $Port -StatusFile $statusFile
        if ($LASTEXITCODE -ne 0) {
            throw "Rollback execution via Deploy_Procurement.ps1 exited with code $LASTEXITCODE."
        }

        Set-UpdateStage -BaseStatus $statusObj -Stage "VERIFYING_HEALTH" -StageLabel "กำลังตรวจสอบระบบ"
        Verify-LiveHealthAndCommit -ExpectedCommit $targetCommit

        $doneAt = (Get-Date).ToString("o")
        Set-UpdateStage -BaseStatus $statusObj -Stage "ROLLED_BACK" -StageLabel "Rollback สำเร็จ" -HealthVerified $true -RollbackPerformed $true -CompletedAt $doneAt
        Add-UpdateHistoryRecord -Record ([ordered]@{
            requestId         = $requestId
            operation         = "ROLLBACK"
            releaseId         = $releaseId
            fromVersion       = $statusObj.previousVersion
            fromCommit        = $statusObj.previousCommit
            toVersion         = $targetVersion
            toCommit          = $targetCommit
            status            = "ROLLED_BACK"
            stageLabel        = "Rollback สำเร็จ"
            healthVerified    = $true
            rollbackPerformed = $true
            requestedBy       = $requestedBy
            startedAt         = $statusObj.startedAt
            completedAt       = $doneAt
            details           = "ย้อนกลับเวอร์ชัน $targetVersion ($($targetCommit.Substring(0,7))) สำเร็จและผ่านการตรวจสอบ Health Check และ Commit จริง"
        })
        exit 0
    }

    # 7. PRIVILEGED UPDATE ACTIVATION FLOW (NEVER runs npm / Download / Build as SYSTEM)
    $findStagedRelease = {
        param([string]$CommitSha)
        $dirs = Get-ChildItem -Path $StagingRoot -Directory -Filter "Release_*" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending
        foreach ($d in $dirs) {
            $mPath = Join-Path $d.FullName "release_metadata.json"
            if (Test-Path $mPath) {
                try {
                    $m = Get-Content -Path $mPath -Raw -Encoding UTF8 | ConvertFrom-Json
                    if ($m.readyForActivation -and ([string]$m.gitCommit).Trim().ToLower() -eq $CommitSha.ToLower()) {
                        return $d.FullName
                    }
                } catch {}
            }
        }
        return $null
    }

    $stagedDir = & $findStagedRelease $targetCommit
    if (-not $stagedDir) {
        # Delegate Download / npm ci --ignore-scripts / Lint / Test / Build to unprivileged Builder Scheduled Task
        if (-not (Test-Path $queueDir)) { New-Item -ItemType Directory -Path $queueDir -Force | Out-Null }
        $builderJob = [ordered]@{
            requestId      = $requestId
            releaseId      = $releaseId
            targetCommit   = $targetCommit.ToLower()
            checksumSha256 = $expectedChecksum.ToLower()
            statusFile     = $statusFile
            requestedAt    = (Get-Date).ToString("o")
        } | ConvertTo-Json -Depth 4
        Set-Content -Path "$queueDir\builder-job.json" -Value $builderJob -Encoding UTF8

        $builderStatusFile = "$StagingRoot\builder-status.json"
        if (Test-Path $builderStatusFile) { Remove-Item -Path $builderStatusFile -Force -ErrorAction SilentlyContinue }

        Write-UpdaterLog "Triggering unprivileged builder task '$BuilderTaskName' for commit $targetCommit..." "INFO"
        & schtasks.exe /Run /TN $BuilderTaskName | Out-Null
        if ($LASTEXITCODE -ne 0) {
            throw "[FAIL-CLOSED] Failed to run unprivileged builder task '$BuilderTaskName' (exit $LASTEXITCODE). Pre-stage release via stage-release.ps1 first."
        }

        $deadline = (Get-Date).AddMinutes(10)
        $lastFwdStage = ""
        while ((Get-Date) -lt $deadline) {
            Start-Sleep -Seconds 2
            if (Test-Path $builderStatusFile) {
                try {
                    $bStat = Get-Content -Path $builderStatusFile -Raw -Encoding UTF8 | ConvertFrom-Json
                    if ($bStat.targetCommit -eq $targetCommit.ToLower()) {
                        if ($bStat.stage -eq "FAILED") {
                            throw "Unprivileged staging build failed: $($bStat.errorMessage)"
                        }
                        if ($bStat.stage -in @("DOWNLOADING", "INSTALLING_DEPS", "BUILDING") -and $bStat.stage -ne $lastFwdStage) {
                            $lastFwdStage = $bStat.stage
                            Set-UpdateStage -BaseStatus $statusObj -Stage $bStat.stage -StageLabel $bStat.stageLabel
                        }
                    }
                } catch {
                    if ($_.Exception.Message -match 'Unprivileged staging build failed') { throw }
                }
            }
            $stagedDir = & $findStagedRelease $targetCommit
            if ($stagedDir) { break }
        }
        if (-not $stagedDir) {
            throw "[FAIL-CLOSED] Timed out waiting for unprivileged staged release for commit $targetCommit."
        }
    }

    # Verify SHA-256 of EVERY file in release_manifest.sha256 AND against approved checksumSha256 before activation
    Verify-StagedManifestAndSha256 -StagedDir $stagedDir -ReleaseId $releaseId -TargetCommit $targetCommit -ExpectedChecksum $expectedChecksum

    # Activate validated staged release via protected Deploy_Procurement.ps1 (-ActivateStagedOnly)
    & $deployScript -Update -ActivateStagedOnly -StagedReleaseDir $stagedDir -TargetCommit $targetCommit -ServiceName $ServiceName -InstallRoot $InstallRoot -BackupRoot $BackupRoot -StagingRoot $StagingRoot -HostIp $HostIp -Port $Port -StatusFile $statusFile
    $deployExit = $LASTEXITCODE

    if ($deployExit -eq 0) {
        Set-UpdateStage -BaseStatus $statusObj -Stage "VERIFYING_HEALTH" -StageLabel "กำลังตรวจสอบระบบ"
        Verify-LiveHealthAndCommit -ExpectedCommit $targetCommit

        $doneAt = (Get-Date).ToString("o")
        Set-UpdateStage -BaseStatus $statusObj -Stage "COMPLETED" -StageLabel "อัปเดตสำเร็จ" -HealthVerified $true -RollbackPerformed $false -CompletedAt $doneAt
        Add-UpdateHistoryRecord -Record ([ordered]@{
            requestId         = $requestId
            operation         = "UPDATE"
            releaseId         = $releaseId
            fromVersion       = $statusObj.previousVersion
            fromCommit        = $statusObj.previousCommit
            toVersion         = $targetVersion
            toCommit          = $targetCommit
            status            = "COMPLETED"
            stageLabel        = "อัปเดตสำเร็จ"
            healthVerified    = $true
            rollbackPerformed = $false
            requestedBy       = $requestedBy
            startedAt         = $statusObj.startedAt
            completedAt       = $doneAt
            details           = "อัปเดตเป็นเวอร์ชัน $targetVersion ($($targetCommit.Substring(0,7))) และตรวจสอบ SHA-256 + Health Check + Commit ผ่านสำเร็จ"
        })
        Write-UpdaterLog "Update request $requestId completed and verified healthy." "PASS"
        exit 0
    } elseif ($deployExit -eq 1) {
        # NEVER report Rollback Success by Exit Code alone! Verify real live health AND previous commit.
        Set-UpdateStage -BaseStatus $statusObj -Stage "VERIFYING_HEALTH" -StageLabel "กำลังตรวจสอบระบบ"
        $prevCommitVerify = if ($statusObj.previousCommit -and $statusObj.previousCommit -ne "unknown") { $statusObj.previousCommit } else { "" }
        Verify-LiveHealthAndCommit -ExpectedCommit $prevCommitVerify

        $doneAt = (Get-Date).ToString("o")
        Set-UpdateStage -BaseStatus $statusObj -Stage "ROLLED_BACK" -StageLabel "Rollback สำเร็จ" -HealthVerified $true -RollbackPerformed $true -ErrorMessage "การอัปเดตไม่ผ่านการตรวจสอบ ระบบจึง Rollback กลับไปยังเวอร์ชันเดิมและผ่านการยืนยัน Health Check + Commit แล้ว" -CompletedAt $doneAt
        Add-UpdateHistoryRecord -Record ([ordered]@{
            requestId         = $requestId
            operation         = "UPDATE"
            releaseId         = $releaseId
            fromVersion       = $statusObj.previousVersion
            fromCommit        = $statusObj.previousCommit
            toVersion         = $targetVersion
            toCommit          = $targetCommit
            status            = "ROLLED_BACK"
            stageLabel        = "Rollback สำเร็จ"
            healthVerified    = $true
            rollbackPerformed = $true
            requestedBy       = $requestedBy
            startedAt         = $statusObj.startedAt
            completedAt       = $doneAt
            details           = "การอัปเดตไม่สำเร็จ ระบบทำการ Rollback แอปพลิเคชันกลับไปยังเวอร์ชันก่อนหน้าและยืนยัน Health + Commit จริงสำเร็จ"
        })
        exit 1
    } else {
        throw "Deploy_Procurement.ps1 failed with exit code $deployExit (automatic rollback could not recover)."
    }
} catch {
    $errMsg = $_.Exception.Message
    Write-UpdaterLog "Update request failed: $errMsg" "ERROR"
    $doneAt = (Get-Date).ToString("o")
    Set-UpdateStage -BaseStatus $statusObj -Stage "FAILED" -StageLabel "อัปเดตไม่สำเร็จ" -HealthVerified $false -RollbackPerformed $false -ErrorMessage $errMsg -CompletedAt $doneAt
    if ($statusObj.requestId) {
        Add-UpdateHistoryRecord -Record ([ordered]@{
            requestId         = $statusObj.requestId
            operation         = if ($statusObj.operation) { $statusObj.operation } else { "UPDATE" }
            releaseId         = if ($statusObj.releaseId) { $statusObj.releaseId } else { "unknown" }
            fromVersion       = $statusObj.previousVersion
            fromCommit        = $statusObj.previousCommit
            toVersion         = if ($statusObj.targetVersion) { $statusObj.targetVersion } else { "unknown" }
            toCommit          = if ($statusObj.targetCommit) { $statusObj.targetCommit } else { "unknown" }
            status            = "FAILED"
            stageLabel        = "อัปเดตไม่สำเร็จ"
            healthVerified    = $false
            rollbackPerformed = $false
            requestedBy       = $statusObj.requestedBy
            startedAt         = $statusObj.startedAt
            completedAt       = $doneAt
            details           = $errMsg
        })
    }
    exit 1
} finally {
    if ($lockAcquired) {
        foreach ($lf in @($processLockFile, $queueLockFile, $legacyLockFile)) {
            if (Test-Path $lf) {
                Remove-Item -Path $lf -Force -ErrorAction SilentlyContinue
            }
        }
    }
}
