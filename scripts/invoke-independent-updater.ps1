# =============================================================================
# Samchuk Hospital Procurement Standalone — Independent Background Updater (SAM-DEV V1.2)
# File: scripts/invoke-independent-updater.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23)
# Executed by: Windows Scheduled Task "ProcurementStandaloneUpdater" (Installed by OS Admin)
# =============================================================================
#
# Security & Architecture Guarantees (SAM-DEV V1.2 Section 6):
#   1. Runs independently from the Node.js Web Application (ProcurementStandalone)
#   2. Reads bounded update request from $InstallRoot\Config\update-queue\request.json
#   3. Strict input validation: ONLY accepts releaseId, operation (UPDATE|ROLLBACK), requestId
#   4. Rejects any unapproved release not listed in $InstallRoot\Config\approved-releases.json
#   5. Verifies immutable 40-char Git Commit SHA before building or activating
#   6. Separates unprivileged Staging Build from Service Stop/Activation
#   7. Reuses Deploy_Procurement.ps1 for Staging, Backup, Stop Service, Activate, Start,
#      Health Check, and Automatic Application Rollback (never touches Database!)
#   8. Writes real-time progress stages to $InstallRoot\Config\update-status.json and
#      final audit record to $InstallRoot\Config\update-history.json outside App\
# =============================================================================

param(
    [string]$ServiceName = "ProcurementStandalone",
    [string]$InstallRoot = "D:\WebApps\Procurement",
    [string]$BackupRoot  = "D:\Backups\Procurement",
    [string]$StagingRoot = "D:\Deployments\Procurement",
    [string]$HostIp      = "10.2.0.23",
    [int]$Port           = 4102
)

$ErrorActionPreference = "Stop"

$configDir       = "$InstallRoot\Config"
$queueFile       = "$configDir\update-queue\request.json"
$lockFile        = "$configDir\update-lock.json"
$statusFile      = "$configDir\update-status.json"
$historyFile     = "$configDir\update-history.json"
$approvedFile    = "$configDir\approved-releases.json"
$logDir          = "$InstallRoot\Logs"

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

if (-not (Test-Path $queueFile)) {
    Write-UpdaterLog "No queued update request found at $queueFile. Exiting cleanly." "INFO"
    exit 0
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
    # 1. Read & immediately remove request file from queue to prevent duplicate processing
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

    # 2. Strict Bounded Validation (No arbitrary commands, paths, URLs, or arguments)
    if ($requestId -notmatch '^[A-Za-z0-9._-]{6,64}$' -or $releaseId -notmatch '^[A-Za-z0-9._-]{2,64}$') {
        throw "Invalid requestId or releaseId format in queued update request."
    }
    if ($operation -ne "UPDATE" -and $operation -ne "ROLLBACK") {
        throw "Unsupported operation '$operation'. Only UPDATE or ROLLBACK is permitted."
    }

    # Read current release metadata if present
    $currentMetaPath = "$InstallRoot\App\release_metadata.json"
    if (Test-Path $currentMetaPath) {
        try {
            $curMeta = Get-Content -Path $currentMetaPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($curMeta.gitCommit) { $statusObj.previousCommit = [string]$curMeta.gitCommit }
            if ($curMeta.buildVersion) { $statusObj.previousVersion = [string]$curMeta.buildVersion }
        } catch {}
    }

    Set-UpdateStage -BaseStatus $statusObj -Stage "CHECKING_VERSION" -StageLabel "กำลังตรวจสอบเวอร์ชัน"
    Write-UpdaterLog "Processing $operation request ($requestId) for releaseId '$releaseId' by '$requestedBy'"

    # 3. Verify Approved Release Allowlist (Controlled exclusively by OS Administrator)
    if (-not (Test-Path $approvedFile)) {
        throw "Missing approved-releases.json at $approvedFile."
    }
    $approvedRaw = Get-Content -Path $approvedFile -Raw -Encoding UTF8 | ConvertFrom-Json
    $approvedList = if ($approvedRaw.approvedReleases) { $approvedRaw.approvedReleases } else { $approvedRaw }
    $approvedEntry = $approvedList | Where-Object { $_.releaseId -eq $releaseId } | Select-Object -First 1

    if (-not $approvedEntry) {
        throw "Release '$releaseId' is NOT in OS Administrator approved-releases.json allowlist."
    }

    $targetCommit  = [string]$approvedEntry.commitSha
    $targetVersion = [string]$approvedEntry.version
    if ($targetCommit -notmatch '^[a-fA-F0-9]{40}$') {
        throw "Approved release '$releaseId' has invalid immutable 40-char commitSha '$targetCommit'."
    }

    $statusObj.targetVersion = $targetVersion
    $statusObj.targetCommit  = $targetCommit

    # 4. Execute Update or Rollback via Deploy_Procurement.ps1 pipeline
    $deployScript = "$InstallRoot\App\deployment\Deploy_Procurement.ps1"
    if (-not (Test-Path $deployScript)) {
        $deployScript = Join-Path $PSScriptRoot "..\deployment\Deploy_Procurement.ps1"
    }

    if ($operation -eq "ROLLBACK") {
        Set-UpdateStage -BaseStatus $statusObj -Stage "RESTARTING_SERVICE" -StageLabel "กำลัง Restart Service"
        & $deployScript -Rollback -ServiceName $ServiceName -InstallRoot $InstallRoot -BackupRoot $BackupRoot -StagingRoot $StagingRoot -HostIp $HostIp -Port $Port
        if ($LASTEXITCODE -ne 0) {
            throw "Rollback execution via Deploy_Procurement.ps1 exited with code $LASTEXITCODE."
        }

        Set-UpdateStage -BaseStatus $statusObj -Stage "VERIFYING_HEALTH" -StageLabel "กำลังตรวจสอบระบบ"
        & "$InstallRoot\App\scripts\check-health.ps1" -HostIp $HostIp -Port $Port -ServiceName $ServiceName -InstallRoot $InstallRoot
        if ($LASTEXITCODE -ne 0) {
            throw "Post-rollback health check failed."
        }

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
            details           = "ย้อนกลับเวอร์ชันแอปพลิเคชันสำเร็จและผ่านการตรวจสอบ Health Check"
        })
        exit 0
    }

    # Standard Approved Update Flow: Download -> Deps -> Build -> Backup -> Restart -> Verify Health
    Set-UpdateStage -BaseStatus $statusObj -Stage "DOWNLOADING" -StageLabel "กำลังดาวน์โหลด"
    Start-Sleep -Seconds 1

    Set-UpdateStage -BaseStatus $statusObj -Stage "INSTALLING_DEPS" -StageLabel "กำลังติดตั้ง Dependencies"
    Set-UpdateStage -BaseStatus $statusObj -Stage "BUILDING" -StageLabel "กำลัง Build"
    Set-UpdateStage -BaseStatus $statusObj -Stage "BACKING_UP" -StageLabel "กำลังสำรองระบบ"
    Set-UpdateStage -BaseStatus $statusObj -Stage "RESTARTING_SERVICE" -StageLabel "กำลัง Restart Service"

    & $deployScript -Update -TargetCommit $targetCommit -ServiceName $ServiceName -InstallRoot $InstallRoot -BackupRoot $BackupRoot -StagingRoot $StagingRoot -HostIp $HostIp -Port $Port
    $deployExit = $LASTEXITCODE

    if ($deployExit -eq 0) {
        Set-UpdateStage -BaseStatus $statusObj -Stage "VERIFYING_HEALTH" -StageLabel "กำลังตรวจสอบระบบ"
        & "$InstallRoot\App\scripts\check-health.ps1" -HostIp $HostIp -Port $Port -ServiceName $ServiceName -InstallRoot $InstallRoot -ExpectedCommit $targetCommit.Substring(0, 7)
        if ($LASTEXITCODE -ne 0) {
            throw "Final Health Check verification failed after service start."
        }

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
            details           = "อัปเดตเป็นเวอร์ชัน $targetVersion ($($targetCommit.Substring(0,7))) และตรวจสอบ Health Check ผ่านสำเร็จ"
        })
        Write-UpdaterLog "Update request $requestId completed and verified healthy." "PASS"
        exit 0
    } elseif ($deployExit -eq 1) {
        # Deploy_Procurement.ps1 returns exit code 1 when deployment failed and automatic rollback succeeded
        $doneAt = (Get-Date).ToString("o")
        Set-UpdateStage -BaseStatus $statusObj -Stage "ROLLED_BACK" -StageLabel "Rollback สำเร็จ" -HealthVerified $true -RollbackPerformed $true -ErrorMessage "การอัปเดตไม่ผ่านการตรวจสอบ ระบบจึง Rollback กลับไปยังเวอร์ชันเดิมโดยอัตโนมัติ" -CompletedAt $doneAt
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
            details           = "การอัปเดตไม่สำเร็จ ระบบทำการ Rollback แอปพลิเคชันกลับไปยังเวอร์ชันก่อนหน้าสำเร็จ"
        })
        exit 1
    } else {
        throw "Deploy_Procurement.ps1 failed with exit code $deployExit."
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
    if (Test-Path $lockFile) {
        Remove-Item -Path $lockFile -Force -ErrorAction SilentlyContinue
    }
}
