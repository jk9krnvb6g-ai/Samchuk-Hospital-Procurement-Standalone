# =============================================================================
# Samchuk Hospital Procurement Standalone — WinSW Service Installer
# File: scripts/install-windows-service.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23)
# Service Name: ProcurementStandalone
# IMPORTANT: Never uses sc.exe direct node.exe binding or global node taskkill.
# =============================================================================

param(
    [string]$ServiceName = "ProcurementStandalone",
    [string]$InstallRoot = "D:\WebApps\Procurement",
    [string]$BackupRoot  = "D:\Backups\Procurement",
    [int]$Port           = 4102,
    [string]$WinSwSource = "D:\Installers\WinSW-x64.exe"
)

$ErrorActionPreference = "Stop"

Write-Host "=== [ProcurementStandalone] Installing Windows Service via WinSW ===" -ForegroundColor Cyan

# 1. Ensure Standard Directory Structure exists (Phase 9)
$dirs = @(
    "$InstallRoot\App",
    "$InstallRoot\Config",
    "$InstallRoot\Logs",
    "$InstallRoot\Logs\Service",
    "$InstallRoot\Service",
    "$InstallRoot\Certs",
    "$BackupRoot\Application",
    "$BackupRoot\Database",
    "$BackupRoot\Releases"
)

foreach ($dir in $dirs) {
    if (-not (Test-Path $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
        Write-Host "Created directory: $dir" -ForegroundColor Gray
    }
}

# 2. Verify Node.js Executable Path
$nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    throw "[FAIL-CLOSED] node.exe not found in PATH. Please install Node.js before registering the service."
}
$nodePath = $nodeCmd.Source
$nodeVersion = & $nodePath -v
Write-Host "Verified Node.js Executable: $nodePath ($nodeVersion)" -ForegroundColor Green

# 3. Verify WinSW Wrapper Executable
$serviceExe = "$InstallRoot\Service\$ServiceName.exe"
$serviceXml = "$InstallRoot\Service\$ServiceName.xml"

if (-not (Test-Path $serviceExe)) {
    if (Test-Path $WinSwSource) {
        Copy-Item -Path $WinSwSource -Destination $serviceExe -Force
        Write-Host "Copied WinSW binary to: $serviceExe" -ForegroundColor Green
    } else {
        throw "[FAIL-CLOSED] WinSW executable not found at $serviceExe or $WinSwSource. Place WinSW-x64.exe in D:\Installers\WinSW-x64.exe."
    }
}

# 4. Copy & Configure WinSW XML
$repoXml = Join-Path $PSScriptRoot "..\service\ProcurementStandalone.xml"
if (-not (Test-Path $repoXml)) {
    throw "Missing WinSW XML template at $repoXml"
}

$xmlContent = Get-Content -Path $repoXml -Raw -Encoding UTF8
$xmlContent = $xmlContent -replace '<executable>.*?</executable>', "<executable>$nodePath</executable>"
Set-Content -Path $serviceXml -Value $xmlContent -Encoding UTF8
Write-Host "Configured WinSW XML at: $serviceXml" -ForegroundColor Green

# 5. Verify .env and HTTPS Certificates
$envPath = "$InstallRoot\App\.env"
if (-not (Test-Path $envPath)) {
    $configEnv = "$InstallRoot\Config\.env"
    if (Test-Path $configEnv) {
        Copy-Item -Path $configEnv -Destination $envPath -Force
    } else {
        throw "[FAIL-CLOSED] Missing production .env file at $envPath (or $configEnv)."
    }
}

$certPath = "$InstallRoot\Certs\server.crt"
$keyPath  = "$InstallRoot\Certs\server.key"
if (-not (Test-Path $certPath) -or -not (Test-Path $keyPath)) {
    throw "[FAIL-CLOSED] Missing HTTPS Certificate ($certPath) or Private Key ($keyPath)."
}

# 6. Check if service already exists
$existingSvc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($existingSvc) {
    Write-Host "Service $ServiceName is already installed (Status: $($existingSvc.Status))." -ForegroundColor Yellow
} else {
    & $serviceExe install
    if ($LASTEXITCODE -ne 0) {
        throw "WinSW service installation failed with exit code $LASTEXITCODE"
    }
    Write-Host "Registered Windows Service: $ServiceName" -ForegroundColor Green
}

# 7. Configure Windows SCM Failure Recovery Policy (5s / 30s / 60s, reset after 86400s)
& sc.exe failure $ServiceName reset= 86400 actions= restart/5000/restart/30000/restart/60000 | Out-Null
& sc.exe failureflag $ServiceName 1 | Out-Null

Write-Host "=== [SUCCESS] Service '$ServiceName' installed and recovery policy configured ===" -ForegroundColor Green
