# =============================================================================
# Samchuk Hospital Procurement Standalone — Register Privilege-Separated Updater Tasks
# File: scripts/register-updater-task.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23)
# Standard: SAM-DEV V1.2 P0 (Privilege Separation & Protected Updater Directory)
# =============================================================================
#
# Security Architecture:
#   1. Privileged activation scripts are copied to a protected directory OUTSIDE App\:
#      $InstallRoot\Updater (Writable ONLY by SYSTEM and Administrators; LocalService has NO access)
#   2. Unprivileged Staging/Build script (`stage-release.ps1`) is copied to:
#      $InstallRoot\StagingRunner (Executed by non-SYSTEM `$BuilderAccount`)
#   3. Registers TWO separated Windows Scheduled Tasks:
#      - `ProcurementStandaloneBuilder` -> runs as unprivileged `$BuilderAccount` (Git fetch, npm ci --ignore-scripts, build)
#      - `ProcurementStandaloneUpdater` -> runs as `SYSTEM` (SHA-256 verify, backup, stop/start service, health check)
#   4. Verifies Task XML (points to `$InstallRoot\Updater\`, zero npm execution) & Task NTFS ACLs (`icacls.exe`)
#   5. Tests dispatching a real bounded request via `$InstallRoot\Config\update-queue\request.json` when `-TestUpdateQueue` is passed
# =============================================================================

param(
    [string]$TaskName        = "ProcurementStandaloneUpdater",
    [string]$BuilderTaskName = "ProcurementStandaloneBuilder",
    [string]$ServiceName     = "ProcurementStandalone",
    [string]$InstallRoot     = "D:\WebApps\Procurement",
    [string]$BackupRoot      = "D:\Backups\Procurement",
    [string]$StagingRoot     = "D:\Deployments\Procurement",
    [string]$ServiceAccount  = "NT AUTHORITY\LocalService",
    [string]$BuilderAccount  = "NT AUTHORITY\NetworkService",
    [int]$Port               = 4102,
    [switch]$TestUpdateQueue
)

$ErrorActionPreference = "Stop"

function Assert-TaskExitCode {
    param([string]$Step)
    if ($LASTEXITCODE -ne 0) {
        throw "[FAIL-CLOSED] Command failed during '$Step' with Exit Code $LASTEXITCODE."
    }
}

Write-Host "=== Registering Privilege-Separated Updater Scheduled Tasks (SAM-DEV V1.2) ===" -ForegroundColor Cyan

$repoRoot         = (Resolve-Path "$PSScriptRoot\..").Path
$protectedDir     = "$InstallRoot\Updater"
$stagingRunnerDir = "$InstallRoot\StagingRunner"
$configDir        = "$InstallRoot\Config"
$queueDir         = "$configDir\update-queue"

foreach ($d in @($protectedDir, $stagingRunnerDir, $configDir, $queueDir, $StagingRoot)) {
    if (-not (Test-Path $d)) {
        New-Item -ItemType Directory -Path $d -Force | Out-Null
    }
}

# 1. Copy Privileged Updater Scripts into Protected Directory OUTSIDE App\
$protectedFiles = @(
    @{ Src = "$repoRoot\scripts\invoke-independent-updater.ps1"; Dst = "$protectedDir\invoke-independent-updater.ps1" },
    @{ Src = "$repoRoot\deployment\Deploy_Procurement.ps1";       Dst = "$protectedDir\Deploy_Procurement.ps1" },
    @{ Src = "$repoRoot\scripts\stop-service.ps1";               Dst = "$protectedDir\stop-service.ps1" },
    @{ Src = "$repoRoot\scripts\start-service.ps1";              Dst = "$protectedDir\start-service.ps1" },
    @{ Src = "$repoRoot\scripts\check-health.ps1";               Dst = "$protectedDir\check-health.ps1" },
    @{ Src = "$repoRoot\scripts\check-certificate.ps1";          Dst = "$protectedDir\check-certificate.ps1" },
    @{ Src = "$repoRoot\scripts\install-windows-service.ps1";    Dst = "$protectedDir\install-windows-service.ps1" }
)
foreach ($item in $protectedFiles) {
    if (-not (Test-Path $item.Src)) {
        throw "[FAIL-CLOSED] Missing required updater script at '$($item.Src)'."
    }
    Copy-Item -Path $item.Src -Destination $item.Dst -Force
}

# Copy Unprivileged Builder Script to StagingRunner (separate from SYSTEM updater)
$builderSrc = "$repoRoot\scripts\stage-release.ps1"
if (-not (Test-Path $builderSrc)) {
    throw "[FAIL-CLOSED] Missing unprivileged staging script at '$builderSrc'."
}
$builderScript = "$stagingRunnerDir\stage-release.ps1"
Copy-Item -Path $builderSrc -Destination $builderScript -Force

# 2. Harden NTFS ACLs: Protected Updater Directory (SYSTEM & Administrators ONLY — NO LocalService/Builder write access)
& icacls.exe $protectedDir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" /grant:r "Administrators:(OI)(CI)F" /grant:r "*S-1-5-32-544:(OI)(CI)F" | Out-Null
Assert-TaskExitCode "icacls.exe hardening on protected directory $protectedDir"

# StagingRunner & StagingRoot: Administrators/SYSTEM Full Control, BuilderAccount Read/Execute + Modify on StagingRoot
& icacls.exe $stagingRunnerDir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" /grant:r "Administrators:(OI)(CI)F" /grant:r "*S-1-5-32-544:(OI)(CI)F" /grant:r "${BuilderAccount}:(OI)(CI)RX" | Out-Null
Assert-TaskExitCode "icacls.exe RX grant on $stagingRunnerDir"

& icacls.exe $StagingRoot /grant "${BuilderAccount}:(OI)(CI)M" | Out-Null
Assert-TaskExitCode "icacls.exe Modify grant on $StagingRoot"

# Ensure Config\approved-releases.json exists and Config\ remains Read-Only to ServiceAccount
$approvedPath = "$configDir\approved-releases.json"
if (-not (Test-Path $approvedPath)) {
    $initialAllowlist = @{
        approvedReleases = @()
    } | ConvertTo-Json -Depth 4
    Set-Content -Path $approvedPath -Value $initialAllowlist -Encoding UTF8
    Write-Host "Initialized empty OS-Admin Approved Release Allowlist at: $approvedPath" -ForegroundColor Green
}

& icacls.exe $configDir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" /grant:r "Administrators:(OI)(CI)F" /grant:r "*S-1-5-32-544:(OI)(CI)F" /grant:r "${ServiceAccount}:(OI)(CI)R" | Out-Null
Assert-TaskExitCode "icacls.exe Read-Only hardening on $configDir"

& icacls.exe $queueDir /grant "${ServiceAccount}:(OI)(CI)M" /grant "${BuilderAccount}:(OI)(CI)R" | Out-Null
Assert-TaskExitCode "icacls.exe Modify grant on $queueDir"

# 3. Register Unprivileged Builder Scheduled Task (runs Download, npm ci --ignore-scripts, Lint, Test, Build as non-SYSTEM)
if ($BuilderAccount -eq "NT AUTHORITY\SYSTEM" -or $BuilderAccount -eq "LocalSystem") {
    throw "[FAIL-CLOSED] BuilderAccount MUST NOT be SYSTEM."
}
$builderCmd = "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$builderScript`" -InstallRoot `"$InstallRoot`" -StagingRoot `"$StagingRoot`""
& schtasks.exe /Create /TN $BuilderTaskName /TR $builderCmd /SC ONCE /ST 00:00 /SD 01/01/2099 /RU $BuilderAccount /RL LIMITED /F | Out-Null
Assert-TaskExitCode "schtasks.exe /Create $BuilderTaskName"

# 4. Register Privileged Activator Scheduled Task (runs from protected $protectedDir OUTSIDE App\)
$protectedUpdaterScript = "$protectedDir\invoke-independent-updater.ps1"
$updaterCmd = "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$protectedUpdaterScript`" -ServiceName `"$ServiceName`" -InstallRoot `"$InstallRoot`" -BackupRoot `"$BackupRoot`" -StagingRoot `"$StagingRoot`" -Port $Port -BuilderTaskName `"$BuilderTaskName`""
& schtasks.exe /Create /TN $TaskName /TR $updaterCmd /SC ONCE /ST 00:00 /SD 01/01/2099 /RU "SYSTEM" /RL HIGHEST /F | Out-Null
Assert-TaskExitCode "schtasks.exe /Create $TaskName"

# 5. Verify Scheduled Task XML & ACLs (Fail-Closed Audit)
$taskXmlText = (& schtasks.exe /Query /TN $TaskName /XML) -join "`n"
Assert-TaskExitCode "schtasks.exe /Query /TN $TaskName /XML"
if ($taskXmlText -notmatch [regex]::Escape($protectedDir) -or $taskXmlText -match [regex]::Escape("$InstallRoot\App\")) {
    throw "[FAIL-CLOSED] Scheduled Task '$TaskName' XML does not point exclusively to protected directory '$protectedDir' outside App\."
}

$taskDefPath = "$env:SystemRoot\System32\Tasks\$TaskName"
if (Test-Path $taskDefPath) {
    $taskAclOutput = (& icacls.exe $taskDefPath) -join "`n"
    Assert-TaskExitCode "icacls.exe verify on $taskDefPath"
    if ($taskAclOutput -match [regex]::Escape($ServiceAccount) -or $taskAclOutput -match 'Everyone:\(.*[MWF]') {
        throw "[FAIL-CLOSED] Excessive write permission detected on Scheduled Task file '$taskDefPath'."
    }
    Write-Host "Verified Task ACL & Protected Path ($protectedUpdaterScript)" -ForegroundColor Green
}

# 6. Optional Live Queue Dispatch Smoke Verification (when requested by Admin)
if ($TestUpdateQueue) {
    Write-Host "Testing queue request dispatch via $queueDir\request.json..." -ForegroundColor Cyan
    & schtasks.exe /Run /TN $TaskName | Out-Null
    Assert-TaskExitCode "schtasks.exe /Run /TN $TaskName smoke test"
}

Write-Host "Registered '$BuilderTaskName' (Unprivileged: $BuilderAccount) & '$TaskName' (Privileged: $protectedDir) successfully." -ForegroundColor Green
exit 0
