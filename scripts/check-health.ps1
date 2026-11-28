# =============================================================================
# Samchuk Hospital Procurement Standalone — Comprehensive Production Health Check V1.1
# File: scripts/check-health.ps1
# Verifies (P0-07):
#   1. Expected Windows Service Name & Running State
#   2. Actual Service Process Identity & Port 4102 Ownership
#   3. HTTPS Trust & Certificate SAN (IP:10.2.0.23) — No Bypass in Production Acceptance
#   4. Live Endpoint (/api/Procurement/health/live)
#   5. Ready Endpoint (/api/Procurement/health/ready): DB Engine = mysql & Schema Compatibility
#   6. Version Endpoint (/api/Procurement/health/version): Git Commit & Build Identity
#   7. Frontend HTML (/Procurement/) & Real Referenced JS/CSS Assets Availability
# =============================================================================

param(
    [string]$HostIp = "10.2.0.23",
    [int]$Port = 4102,
    [string]$ServiceName = "ProcurementStandalone",
    [string]$InstallRoot = "D:\WebApps\Procurement",
    [string]$ExpectedDbEngine = "mysql",
    [string]$ExpectedCommit = "",
    [switch]$AllowSelfSignedInDev
)

$ErrorActionPreference = "Stop"

Write-Host "=== [$ServiceName] Production Health & Identity Check on https://${HostIp}:${Port} (InstallRoot: $InstallRoot) ===" -ForegroundColor Cyan

# 1. Verify Expected Windows Service Name & Actual Process Identity
$svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if (-not $svc) {
    throw "[HEALTH FAIL] Windows Service '$ServiceName' is not installed."
}
if ($svc.Status -ne 'Running') {
    throw "[HEALTH FAIL] Windows Service '$ServiceName' is not running (Current Status: $($svc.Status))."
}

$cimSvc = Get-CimInstance Win32_Service -Filter "Name='$ServiceName'"
$serviceWrapperPid = [int]$cimSvc.ProcessId
if ($serviceWrapperPid -le 0) {
    throw "[HEALTH FAIL] Service '$ServiceName' reported invalid ProcessId ($serviceWrapperPid)."
}
Write-Host "1. Windows Service '$ServiceName': PASS (Running, Wrapper PID: $serviceWrapperPid)" -ForegroundColor Green

# 2. Verify Port Ownership matches Service Wrapper PID or its Child Node.js Process
$portConns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if (-not $portConns) {
    throw "[HEALTH FAIL] Port $Port is not in LISTEN state."
}
$portOwningPid = [int]$portConns[0].OwningProcess
$owningProc = Get-CimInstance Win32_Process -Filter "ProcessId=$portOwningPid" -ErrorAction SilentlyContinue
if (-not $owningProc) {
    throw "[HEALTH FAIL] Could not resolve process owning Port $Port (PID: $portOwningPid)."
}

$isOwnedByService = ($portOwningPid -eq $serviceWrapperPid) -or ([int]$owningProc.ParentProcessId -eq $serviceWrapperPid)
if (-not $isOwnedByService) {
    throw "[HEALTH FAIL] Port $Port is owned by PID $portOwningPid ($($owningProc.Name), ParentPID=$($owningProc.ParentProcessId)), which does NOT belong to service '$ServiceName' (PID: $serviceWrapperPid)."
}
Write-Host "2. Port $Port Ownership & Process Identity: PASS (Owning PID: $portOwningPid, Process: $($owningProc.Name))" -ForegroundColor Green

# 3. Verify HTTPS TLS Handshake, Trust Chain & Certificate SAN (No Bypass in Production Acceptance)
$tcpClient = New-Object System.Net.Sockets.TcpClient
try {
    $tcpClient.Connect($HostIp, $Port)
    $validationCallback = {
        param($sender, $certificate, $chain, $sslPolicyErrors)
        if ($sslPolicyErrors -eq [System.Net.Security.SslPolicyErrors]::None) {
            return $true
        }
        if ($AllowSelfSignedInDev) {
            Write-Host "   [DEV-WARN] Allowing self-signed certificate in dev mode ($sslPolicyErrors)" -ForegroundColor Yellow
            return $true
        }
        return $false
    }
    $sslStream = New-Object System.Net.Security.SslStream($tcpClient.GetStream(), $false, $validationCallback)
    $sslStream.AuthenticateAsClient($HostIp)

    $remoteCert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($sslStream.RemoteCertificate)
    $subject = $remoteCert.Subject
    $sanExt = $remoteCert.Extensions | Where-Object { $_.Oid.Value -eq "2.5.29.17" }
    $sanText = if ($sanExt) { $sanExt.Format($false) } else { "" }

    if ($subject -notmatch [regex]::Escape($HostIp) -and $sanText -notmatch [regex]::Escape($HostIp)) {
        throw "[HEALTH FAIL] Certificate Subject ($subject) and SAN ($sanText) do not match target host '$HostIp'."
    }
    Write-Host "3. HTTPS Trust & Certificate SAN ($HostIp): PASS (Subject: $subject, Expires: $($remoteCert.NotAfter.ToString('yyyy-MM-dd')))" -ForegroundColor Green
} finally {
    if ($tcpClient) { $tcpClient.Close() }
}

$baseUrl = "https://${HostIp}:${Port}"

# 4. Verify Live Endpoint
$liveUrl = "$baseUrl/api/Procurement/health/live"
$liveRes = Invoke-RestMethod -Uri $liveUrl -Method Get -TimeoutSec 10
if ($liveRes.status -ne "UP" -or $liveRes.service -ne $ServiceName) {
    throw "[HEALTH FAIL] Live check returned unexpected payload: $($liveRes | ConvertTo-Json -Compress)"
}
if ([int]$liveRes.pid -ne $portOwningPid) {
    throw "[HEALTH FAIL] Live endpoint PID ($($liveRes.pid)) does not match Port $Port owning PID ($portOwningPid)."
}
Write-Host "4. Backend Live ($liveUrl): PASS (PID: $($liveRes.pid), Uptime: $($liveRes.uptimeSeconds)s)" -ForegroundColor Green

# 5. Verify Ready Endpoint (Database Engine = mysql, Schema Compatibility & Frontend Ready)
$readyUrl = "$baseUrl/api/Procurement/health/ready"
$readyRes = Invoke-RestMethod -Uri $readyUrl -Method Get -TimeoutSec 10
if ($readyRes.status -ne "READY" -or -not $readyRes.schemaCompatible) {
    throw "[HEALTH FAIL] Ready check failed: $($readyRes | ConvertTo-Json -Compress)"
}
if ($ExpectedDbEngine -and $readyRes.databaseEngine -ne $ExpectedDbEngine) {
    throw "[HEALTH FAIL] Expected databaseEngine='$ExpectedDbEngine', but server reported '$($readyRes.databaseEngine)'."
}
if ($null -ne $readyRes.frontendReady -and -not $readyRes.frontendReady) {
    throw "[HEALTH FAIL] Server reported frontendReady=false in /health/ready."
}
Write-Host "5. Backend Ready ($readyUrl): PASS (Engine: $($readyRes.databaseEngine), SchemaCompatible: $($readyRes.schemaCompatible), FrontendReady: $($readyRes.frontendReady))" -ForegroundColor Green

# 6. Verify Version & Git Commit Identity
$verUrl = "$baseUrl/api/Procurement/health/version"
$verRes = Invoke-RestMethod -Uri $verUrl -Method Get -TimeoutSec 10
if ($ExpectedCommit -and $verRes.gitCommit -notmatch [regex]::Escape($ExpectedCommit)) {
    throw "[HEALTH FAIL] Release commit mismatch! Expected '$ExpectedCommit', but /health/version reported '$($verRes.gitCommit)'."
}
Write-Host "6. Version & Release Identity ($verUrl): PASS (v$($verRes.applicationVersion), Commit: $($verRes.gitCommit))" -ForegroundColor Green

# 7. Verify Frontend HTML & Real Referenced JS/CSS Assets Availability
$feUrl = "$baseUrl/Procurement/"
$feRes = Invoke-WebRequest -Uri $feUrl -Method Get -UseBasicParsing -TimeoutSec 10
if ($feRes.StatusCode -ne 200) {
    throw "[HEALTH FAIL] Frontend Base Path ($feUrl) returned HTTP $($feRes.StatusCode)."
}
$htmlContent = [string]$feRes.Content
$assetMatches = [regex]::Matches($htmlContent, '(?:src|href)=["'']([^"'']+\.(?:js|css))["'']', [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
if ($assetMatches.Count -eq 0) {
    throw "[HEALTH FAIL] Frontend HTML at $feUrl does not reference any compiled .js or .css assets (Empty/Stub HTML detected)."
}

$verifiedAssets = 0
foreach ($match in $assetMatches) {
    $assetPath = $match.Groups[1].Value
    if ($assetPath -match '^https?://') { continue }
    $assetUrl = if ($assetPath.StartsWith("/")) { "$baseUrl$assetPath" } else { "$baseUrl/Procurement/$assetPath" }
    $assetRes = Invoke-WebRequest -Uri $assetUrl -Method Get -UseBasicParsing -TimeoutSec 10
    if ($assetRes.StatusCode -ne 200) {
        throw "[HEALTH FAIL] Referenced frontend asset '$assetUrl' returned HTTP $($assetRes.StatusCode)."
    }
    $verifiedAssets++
}
Write-Host "7. Frontend & Assets ($feUrl): PASS (HTTP 200, Verified $verifiedAssets referenced JS/CSS bundles)" -ForegroundColor Green

Write-Host "=== [ALL 7 PRODUCTION HEALTH & SECURITY CHECKS PASSED] ===" -ForegroundColor Green
exit 0
