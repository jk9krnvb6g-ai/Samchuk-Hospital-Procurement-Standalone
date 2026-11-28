# =============================================================================
# Samchuk Hospital Procurement Standalone — Start Service Script
# File: scripts/start-service.ps1
# Controls ONLY ProcurementStandalone. Never touches Sam_Att or other services.
# =============================================================================

param(
    [string]$ServiceName = "ProcurementStandalone",
    [string]$InstallRoot = "D:\WebApps\Procurement",
    [int]$Port           = 4102
)

$ErrorActionPreference = "Stop"

$svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if (-not $svc) {
    throw "Service '$ServiceName' is not installed. Run scripts/install-windows-service.ps1 first."
}

if ($svc.Status -eq 'Running') {
    Write-Host "Service '$ServiceName' is already running." -ForegroundColor Green
    exit 0
}

# Verify port 4102 is not occupied by an unrelated process
$portConn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($portConn) {
    $ownerPid = $portConn[0].OwningProcess
    $ownerProc = Get-Process -Id $ownerPid -ErrorAction SilentlyContinue
    throw "[FAIL-CLOSED] Port $Port is already in use by PID $ownerPid ($($ownerProc.ProcessName)). Aborting start."
}

Write-Host "Starting Windows Service '$ServiceName'..." -ForegroundColor Cyan
Start-Service -Name $ServiceName
$svc.WaitForStatus('Running', (New-TimeSpan -Seconds 30))

$cimSvc = Get-CimInstance Win32_Service -Filter "Name='$ServiceName'"
Write-Host "=== [SUCCESS] '$ServiceName' is Running (Service PID: $($cimSvc.ProcessId)) ===" -ForegroundColor Green
