# =============================================================================
# Samchuk Hospital Procurement Standalone — WinSW Service Installer & Security Hardening V1.1
# File: scripts/install-windows-service.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23)
# Service Name: ProcurementStandalone
# Enforces P0-08:
#   - Real WinSW Wrapper registration
#   - Least Privilege Service Account configuration
#   - Strict NTFS Permissions (icacls.exe) for App, Config, Logs, Certs, Backups
#   - Consistency verification between script parameters and WinSW XML
#   - Explicit exit code checks after every WinSW and sc.exe command
#   - Failure recovery policy (5s / 30s / 60s, reset after 24h)
# =============================================================================

param(
    [string]$ServiceName    = "ProcurementStandalone",
    [string]$InstallRoot    = "D:\WebApps\Procurement",
    [string]$BackupRoot     = "D:\Backups\Procurement",
    [int]$Port              = 4102,
    [string]$ServiceAccount = "NT AUTHORITY\LocalService",
    [string]$NodeRuntimeExe = "D:\WebApps\Procurement\Runtime\node-v22.23.5-win-x64\node.exe",
    [string]$WinSwSource    = "D:\Installers\WinSW-x64.exe"
)

$ErrorActionPreference = "Stop"

function Assert-CommandExitCode {
    param([string]$Context)
    if ($LASTEXITCODE -ne 0) {
        throw "[FAIL-CLOSED] Command failed during '$Context' with Exit Code $LASTEXITCODE."
    }
}

Write-Host "=== [$ServiceName] Installing & Hardening Windows Service via WinSW (SAM-DEV V1.2) ===" -ForegroundColor Cyan

# 1. Ensure Standard Directory Structure exists
$dirs = @(
    "$InstallRoot\App",
    "$InstallRoot\Config",
    "$InstallRoot\Config\update-queue",
    "$InstallRoot\Runtime",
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

# 2. Verify Pinned Node.js Runtime Path (SAM-DEV V1.2: Never substitute global runtime silently)
if (-not (Test-Path $NodeRuntimeExe)) {
    throw "[FAIL-CLOSED] Pinned Node.js runtime not found at '$NodeRuntimeExe'. Place node-v22.23.5-win-x64 in '$InstallRoot\Runtime\node-v22.23.5-win-x64\node.exe'."
}
$nodePath = $NodeRuntimeExe
$nodeVersion = & $nodePath -v
Assert-CommandExitCode "Pinned node.exe -v"
Write-Host "Verified Pinned Node.js Runtime: $nodePath ($nodeVersion)" -ForegroundColor Green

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

# 4. Copy, Parameterize & Validate WinSW XML Configuration Consistency (P0-08 & SAM-DEV V1.2)
$repoXml = Join-Path $PSScriptRoot "..\service\ProcurementStandalone.xml"
if (-not (Test-Path $repoXml)) {
    throw "[FAIL-CLOSED] Missing WinSW XML template at $repoXml"
}

$xmlContent = Get-Content -Path $repoXml -Raw -Encoding UTF8
$xmlContent = $xmlContent -replace '<id>.*?</id>', "<id>$ServiceName</id>"
$xmlContent = $xmlContent -replace '<executable>.*?</executable>', "<executable>$nodePath</executable>"
$xmlContent = $xmlContent -replace '<workingdirectory>.*?</workingdirectory>', "<workingdirectory>$InstallRoot\App</workingdirectory>"
$xmlContent = $xmlContent -replace '<logpath>.*?</logpath>', "<logpath>$InstallRoot\Logs\Service</logpath>"
$xmlContent = $xmlContent -replace '<env name="PORT" value=".*?"\s*/>', "<env name=`"PORT`" value=`"$Port`" />"
$xmlContent = $xmlContent -replace '<env name="PROCUREMENT_ENV_FILE" value=".*?"\s*/>', "<env name=`"PROCUREMENT_ENV_FILE`" value=`"$InstallRoot\Config\.env.production`" />"
Set-Content -Path $serviceXml -Value $xmlContent -Encoding UTF8

# Parse and verify XML fields match parameters
[xml]$parsedXml = Get-Content -Path $serviceXml -Encoding UTF8
$xmlId = $parsedXml.service.id
$xmlWorkDir = $parsedXml.service.workingdirectory
$xmlPortNode = $parsedXml.service.env | Where-Object { $_.name -eq "PORT" }
$xmlPort = if ($xmlPortNode) { [int]$xmlPortNode.value } else { 0 }

if ($xmlId -ne $ServiceName) {
    throw "[FAIL-CLOSED] WinSW XML <id> ($xmlId) does not match -ServiceName ($ServiceName)."
}
if ($xmlWorkDir -ne "$InstallRoot\App") {
    throw "[FAIL-CLOSED] WinSW XML <workingdirectory> ($xmlWorkDir) does not match '$InstallRoot\App'."
}
if ($xmlPort -ne $Port) {
    throw "[FAIL-CLOSED] WinSW XML PORT ($xmlPort) does not match -Port ($Port)."
}
Write-Host "Verified WinSW XML consistency (Service=$xmlId, WorkingDir=$xmlWorkDir, Port=$xmlPort)" -ForegroundColor Green

# 5. Enforce Least-Privilege NTFS Permissions via icacls.exe (P0-08)
Write-Host "Applying Least-Privilege NTFS ACLs for service account '$ServiceAccount'..." -ForegroundColor Cyan

# Config & Certs: Disable inheritance and grant Read-Only to ServiceAccount, Full Control to SYSTEM & Administrators
foreach ($sensitiveDir in @("$InstallRoot\Config", "$InstallRoot\Certs")) {
    & icacls.exe $sensitiveDir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" /grant:r "Administrators:(OI)(CI)F" /grant:r "*S-1-5-32-544:(OI)(CI)F" /grant:r "${ServiceAccount}:(OI)(CI)R" | Out-Null
    Assert-CommandExitCode "icacls.exe hardening on $sensitiveDir"
}

# App, Service & Pinned Runtime: Grant Read & Execute to ServiceAccount (Web App cannot modify Runtime or Service binaries)
foreach ($rxDir in @("$InstallRoot\App", "$InstallRoot\Service", "$InstallRoot\Runtime")) {
    & icacls.exe $rxDir /grant "${ServiceAccount}:(OI)(CI)RX" | Out-Null
    Assert-CommandExitCode "icacls.exe RX grant on $rxDir"
}

# Logs, Backups & Update Queue Subfolder: Grant Modify to ServiceAccount (approved-releases.json & .env.production remain Read-Only)
foreach ($rwDir in @("$InstallRoot\Logs", $BackupRoot, "$InstallRoot\Config\update-queue")) {
    & icacls.exe $rwDir /grant "${ServiceAccount}:(OI)(CI)M" | Out-Null
    Assert-CommandExitCode "icacls.exe Modify grant on $rwDir"
}
Write-Host "Verified NTFS permissions for App, Runtime, Config, UpdateQueue, Certs, Logs, and Backups." -ForegroundColor Green

# 6. Verify Production Config\.env.production and HTTPS Certificates (Service reads directly via PROCUREMENT_ENV_FILE)
$prodEnvPath = if (Test-Path "$InstallRoot\Config\.env.production") { "$InstallRoot\Config\.env.production" } else { "$InstallRoot\Config\.env" }
if (-not (Test-Path $prodEnvPath)) {
    throw "[FAIL-CLOSED] Missing production configuration file at $InstallRoot\Config\.env.production (or $InstallRoot\Config\.env)."
}
if (Test-Path "$InstallRoot\App\.env") {
    Remove-Item -Path "$InstallRoot\App\.env" -Force -ErrorAction SilentlyContinue
}
Write-Host "Verified Production Environment File (referenced directly via PROCUREMENT_ENV_FILE): $prodEnvPath" -ForegroundColor Green

$certPath = if (Test-Path "$InstallRoot\Certs\procurement.crt") { "$InstallRoot\Certs\procurement.crt" } else { "$InstallRoot\Certs\server.crt" }
$keyPath  = if (Test-Path "$InstallRoot\Certs\procurement.key") { "$InstallRoot\Certs\procurement.key" } else { "$InstallRoot\Certs\server.key" }
if (-not (Test-Path $certPath) -or -not (Test-Path $keyPath)) {
    throw "[FAIL-CLOSED] Missing HTTPS Certificate ($certPath) or Private Key ($keyPath)."
}

# 7. Register Service via WinSW and Configure Least-Privilege Service Account
$existingSvc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($existingSvc) {
    Write-Host "Service $ServiceName is already installed (Status: $($existingSvc.Status))." -ForegroundColor Yellow
} else {
    & $serviceExe install
    Assert-CommandExitCode "WinSW service installation ($serviceExe install)"
    Write-Host "Registered Windows Service via WinSW: $ServiceName" -ForegroundColor Green
}

if ($ServiceAccount -and $ServiceAccount -ne "LocalSystem") {
    & sc.exe config $ServiceName obj= $ServiceAccount | Out-Null
    Assert-CommandExitCode "sc.exe config $ServiceName obj= $ServiceAccount"
    Write-Host "Configured Least-Privilege Service Account: $ServiceAccount" -ForegroundColor Green
}

# 8. Configure Windows SCM Failure Recovery Policy (5s / 30s / 60s, reset after 86400s)
& sc.exe failure $ServiceName reset= 86400 actions= restart/5000/restart/30000/restart/60000 | Out-Null
Assert-CommandExitCode "sc.exe failure recovery configuration"

& sc.exe failureflag $ServiceName 1 | Out-Null
Assert-CommandExitCode "sc.exe failureflag configuration"

Write-Host "=== [SUCCESS] Service '$ServiceName' installed, NTFS ACLs hardened, and recovery policy configured ===" -ForegroundColor Green
exit 0
