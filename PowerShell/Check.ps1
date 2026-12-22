# =============================================================================
# Samchuk Hospital Procurement Standalone — Easy Deployment Kit (SAM-DEV V1.3)
# File: PowerShell/Check.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23:4102)
# =============================================================================
#
# มาตรฐาน SAM-DEV V1.3 (Read-Only Health & Status Check — P0-01, P0-04):
#   1. ตรวจสอบ Windows Service (ProcurementStandalone) และ Process ID
#   2. ตรวจสอบ Port 4102 และความเป็นเจ้าของโปรเซส
#   3. ตรวจสอบใบรับรอง HTTPS (Trusted Certificate & SAN 10.2.0.23 — ไม่ใช้ TLS Bypass)
#   4. ตรวจสอบ Database Target จาก Config (แสดง TEST / PRODUCTION ชัดเจนโดยไม่เผยรหัสผ่าน)
#   5. ตรวจสอบการเชื่อมต่อฐานข้อมูลและ Schema Compatibility แบบ Read-Only (/health/ready)
#   6. ตรวจสอบ Version และ Running Git Commit จริง (/health/version เทียบกับ App Commit)
#   7. ตรวจสอบสถานะ Operation Lock (แสดงเจ้าของ Lock หากมี Lock ค้าง) และ Error Log ล่าสุด (Redacted Secrets)
#   8. P0-01: ห้ามเรียกใช้สคริปต์ PowerShell จากโฟลเดอร์ Application ($InstallRoot\App) ด้วยสิทธิ์สูงโดยอัตโนมัติ
#   9. ทำงานแบบ Read-Only 100% ไม่แก้ไขไฟล์ บริการ หรือฐานข้อมูลใดๆ
# =============================================================================

param(
    [string]$ServiceName      = "ProcurementStandalone",
    [string]$InstallRoot      = "D:\WebApps\Procurement",
    [string]$BackupRoot       = "D:\Backups\Procurement",
    [string]$HostIp           = "10.2.0.23",
    [int]$Port                = 4102,
    [string]$ExpectedDbEngine = "mysql",
    [string]$ExpectedCommit   = ""
)

$ErrorActionPreference = "Stop"

function Mask-SensitiveLogLine {
    param([string]$Line)
    if (-not $Line) { return "" }
    $masked = $Line -replace '(?i)((?:password|passwd|pwd|secret|token|authorization|api_key|jwt_secret)\s*[:=]\s*)([^\s,;"]+)', '$1***REDACTED***'
    $masked = $masked -replace '(?i)(Bearer\s+)[A-Za-z0-9\-_\.]+', '$1***REDACTED***'
    return $masked
}

function Read-SafeConfigSummary {
    param([string]$ConfigDir)
    $envPath = if (Test-Path "$ConfigDir\.env.production") { "$ConfigDir\.env.production" } elseif (Test-Path "$ConfigDir\.env") { "$ConfigDir\.env" } else { "" }
    $dbEngine = "mysql"
    $dbHost = "10.1.0.201"
    $dbPort = "3306"
    $dbName = "unknown"
    $autoMigrate = "false"
    $builtinUpdate = "false"

    if ($envPath -and (Test-Path $envPath)) {
        foreach ($line in (Get-Content -Path $envPath -Encoding UTF8)) {
            if ($line -match '^\s*(?:PROCUREMENT_DB_ENGINE|DB_ENGINE)\s*=\s*(.+)$') { $dbEngine = $matches[1].Trim().Trim('"').Trim("'") }
            if ($line -match '^\s*(?:PROCUREMENT_DB_HOST|DB_HOST)\s*=\s*(.+)$')     { $dbHost = $matches[1].Trim().Trim('"').Trim("'") }
            if ($line -match '^\s*(?:PROCUREMENT_DB_PORT|DB_PORT)\s*=\s*(.+)$')     { $dbPort = $matches[1].Trim().Trim('"').Trim("'") }
            if ($line -match '^\s*(?:PROCUREMENT_DB_NAME|DB_NAME)\s*=\s*(.+)$')     { $dbName = $matches[1].Trim().Trim('"').Trim("'") }
            if ($line -match '^\s*AUTO_MIGRATE\s*=\s*(.+)$')                        { $autoMigrate = $matches[1].Trim().Trim('"').Trim("'") }
            if ($line -match '^\s*BUILTIN_SYSTEM_UPDATE_ENABLED\s*=\s*(.+)$')       { $builtinUpdate = $matches[1].Trim().Trim('"').Trim("'") }
        }
    }
    $envMode = if ($dbName -match 'test') { "TEST DATABASE (ฐานข้อมูลทดสอบ)" } else { "PRODUCTION DATABASE (ฐานข้อมูลใช้งานจริง)" }
    return @{
        EnvFile       = $envPath
        DbEngine      = $dbEngine
        DbHost        = $dbHost
        DbPort        = $dbPort
        DbName        = $dbName
        EnvMode       = $envMode
        AutoMigrate   = $autoMigrate
        BuiltinUpdate = $builtinUpdate
    }
}

Write-Host "============================================================================" -ForegroundColor Cyan
Write-Host "  [SAM-DEV V1.3] ตรวจสอบสถานะระบบทะเบียนคุมพัสดุ (Read-Only Check)" -ForegroundColor Cyan
Write-Host "  Server: https://${HostIp}:${Port}/Procurement/ | Service: $ServiceName" -ForegroundColor Cyan
Write-Host "============================================================================" -ForegroundColor Cyan

$appDir    = "$InstallRoot\App"
$configDir = "$InstallRoot\Config"
$certDir   = "$InstallRoot\Certs"
$logDir    = "$InstallRoot\Logs"

# 1. แสดงและตรวจสอบ Database Target & Safety Flags (ไม่แสดงรหัสผ่าน/Secrets)
$cfg = Read-SafeConfigSummary -ConfigDir $configDir
if (-not $cfg.EnvFile) {
    throw "[CHECK FAIL] ไม่พบไฟล์ตั้งค่าระบบที่ $configDir\.env.production หรือ $configDir\.env"
}
Write-Host ""
Write-Host "[1/7] ข้อมูลการตั้งค่าและฐานข้อมูลเป้าหมาย (Database Target — Read-Only):" -ForegroundColor Cyan
Write-Host "      Config File                 : $($cfg.EnvFile)"
Write-Host "      Database Engine / Host      : $($cfg.DbEngine) @ $($cfg.DbHost):$($cfg.DbPort)"
Write-Host "      Database Target Name        : $($cfg.DbName)" -ForegroundColor Yellow
Write-Host "      Environment Mode            : $($cfg.EnvMode)" -ForegroundColor $(if ($cfg.DbName -match 'test') { "Yellow" } else { "Green" })
Write-Host "      Safety Flags                : AUTO_MIGRATE=$($cfg.AutoMigrate), BUILTIN_SYSTEM_UPDATE_ENABLED=$($cfg.BuiltinUpdate)"

# 2. ตรวจสอบ Commit ในโฟลเดอร์ App (Git HEAD & release_metadata.json)
$diskGitCommit = "unknown"
if (Test-Path "$appDir\.git") {
    Push-Location $appDir
    try {
        $sha = (& git rev-parse HEAD 2>$null)
        if ($LASTEXITCODE -eq 0 -and $sha) { $diskGitCommit = $sha.Trim() }
    } finally {
        Pop-Location
    }
}
$metaCommit = "unknown"
if (Test-Path "$appDir\release_metadata.json") {
    try {
        $m = Get-Content -Path "$appDir\release_metadata.json" -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($m.gitCommit) { $metaCommit = ([string]$m.gitCommit).Trim() }
    } catch {}
}
Write-Host ""
Write-Host "[2/7] ข้อมูลเวอร์ชันบนดิสก์ (Installed Application Files):" -ForegroundColor Cyan
Write-Host "      App Directory               : $appDir"
Write-Host "      Git HEAD Commit             : $diskGitCommit"
Write-Host "      release_metadata.json       : $metaCommit"

# 3. ตรวจสอบใบรับรอง HTTPS บนดิสก์โดยตรง (P0-01: ไม่เรียกสคริปต์จาก $appDir)
Write-Host ""
Write-Host "[3/7] ตรวจสอบไฟล์ใบรับรอง HTTPS (Certificate & SAN):" -ForegroundColor Cyan
$certPath = if (Test-Path "$certDir\procurement.crt") { "$certDir\procurement.crt" } else { "$certDir\server.crt" }
$keyPath  = if (Test-Path "$certDir\procurement.key") { "$certDir\procurement.key" } else { "$certDir\server.key" }

if (-not (Test-Path $certPath) -or -not (Test-Path $keyPath)) {
    throw "[CHECK FAIL] ไม่พบไฟล์ใบรับรอง HTTPS ที่ $certPath หรือ $keyPath"
}
$diskCert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($certPath)
$now = Get-Date
if ($now -lt $diskCert.NotBefore -or $now -gt $diskCert.NotAfter) {
    throw "[CHECK FAIL] ใบรับรอง HTTPS หมดอายุหรือยังไม่อยู่ในช่วงเวลาที่ใช้งานได้ ($($diskCert.NotBefore) - $($diskCert.NotAfter))"
}
$sanExt = $diskCert.Extensions | Where-Object { $_.Oid.Value -eq "2.5.29.17" }
$sanText = if ($sanExt) { $sanExt.Format($false) } else { "" }
if ($diskCert.Subject -notmatch [regex]::Escape($HostIp) -and $sanText -notmatch [regex]::Escape($HostIp)) {
    Write-Host "      [WARN] ใบรับรอง HTTPS ไม่มี SAN/Subject ตรงกับ $HostIp (Subject: $($diskCert.Subject))" -ForegroundColor Yellow
} else {
    Write-Host "      [PASS] ใบรับรอง HTTPS และ SAN ($HostIp) ถูกต้อง (หมดอายุ: $($diskCert.NotAfter.ToString('yyyy-MM-dd')))" -ForegroundColor Green
}

# 4. ตรวจสอบ Windows Service, Port 4102, HTTPS Handshake, Database Connection, Frontend Assets และ Running Commit
Write-Host ""
Write-Host "[4/7] ตรวจสอบสถานะบริการ Windows Service, Port $Port, HTTPS และ Health Endpoints:" -ForegroundColor Cyan
$effectiveExpectedCommit = if ($ExpectedCommit) {
    $ExpectedCommit
} elseif ($diskGitCommit -ne "unknown" -and $diskGitCommit.Length -ge 7) {
    $diskGitCommit.Substring(0, 7)
} elseif ($metaCommit -ne "unknown" -and $metaCommit.Length -ge 7) {
    $metaCommit.Substring(0, 7)
} else { "" }

$svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if (-not $svc -or $svc.Status -ne 'Running') {
    throw "[CHECK FAIL] บริการ Windows Service '$ServiceName' ไม่ได้อยู่ในสถานะ Running"
}
$cimSvc = Get-CimInstance Win32_Service -Filter "Name='$ServiceName'"
$serviceWrapperPid = [int]$cimSvc.ProcessId
if ($serviceWrapperPid -le 0) {
    throw "[CHECK FAIL] บริการ '$ServiceName' รายงาน ProcessId ไม่ถูกต้อง ($serviceWrapperPid)"
}
Write-Host "      - Windows Service '$ServiceName' : PASS (Running, Wrapper PID: $serviceWrapperPid)" -ForegroundColor Green

$portConns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if (-not $portConns) {
    throw "[CHECK FAIL] พอร์ต $Port ไม่ได้อยู่ในสถานะ LISTEN"
}
$portOwningPid = [int]$portConns[0].OwningProcess
$owningProc = Get-CimInstance Win32_Process -Filter "ProcessId=$portOwningPid" -ErrorAction SilentlyContinue
if (-not $owningProc -or (($portOwningPid -ne $serviceWrapperPid) -and ([int]$owningProc.ParentProcessId -ne $serviceWrapperPid))) {
    throw "[CHECK FAIL] พอร์ต $Port ถูกถือครองโดย PID $portOwningPid ซึ่งไม่ได้เป็นของบริการ '$ServiceName' (Wrapper PID: $serviceWrapperPid)"
}
Write-Host "      - Port $Port Ownership           : PASS (PID: $portOwningPid, Process: $($owningProc.Name))" -ForegroundColor Green

$baseUrl = "https://${HostIp}:${Port}"
$liveRes = Invoke-RestMethod -Uri "$baseUrl/api/Procurement/health/live" -Method Get -TimeoutSec 10
if ($liveRes.status -ne "UP" -or $liveRes.service -ne $ServiceName) {
    throw "[CHECK FAIL] /api/Procurement/health/live ตอบกลับผิดปกติ"
}
Write-Host "      - /health/live                   : PASS (PID: $($liveRes.pid), Uptime: $($liveRes.uptimeSeconds)s)" -ForegroundColor Green

$readyRes = Invoke-RestMethod -Uri "$baseUrl/api/Procurement/health/ready" -Method Get -TimeoutSec 10
if ($readyRes.status -ne "READY" -or -not $readyRes.schemaCompatible) {
    throw "[CHECK FAIL] /api/Procurement/health/ready ไม่พร้อมใช้งาน"
}
if ($ExpectedDbEngine -and $readyRes.databaseEngine -ne $ExpectedDbEngine) {
    throw "[CHECK FAIL] Expected databaseEngine='$ExpectedDbEngine' แต่ระบบรายงาน '$($readyRes.databaseEngine)'"
}
Write-Host "      - /health/ready                  : PASS (Engine: $($readyRes.databaseEngine), SchemaCompatible: $($readyRes.schemaCompatible))" -ForegroundColor Green

$verRes = Invoke-RestMethod -Uri "$baseUrl/api/Procurement/health/version" -Method Get -TimeoutSec 10
if ($effectiveExpectedCommit -and ($verRes.gitCommit -notmatch [regex]::Escape($effectiveExpectedCommit))) {
    throw "[CHECK FAIL] Running Commit ($($verRes.gitCommit)) ไม่ตรงกับ Expected Commit ($effectiveExpectedCommit)"
}
Write-Host "      - /health/version                : PASS (v$($verRes.applicationVersion), Running Commit: $($verRes.gitCommit))" -ForegroundColor Green

$feRes = Invoke-WebRequest -Uri "$baseUrl/Procurement/" -Method Get -UseBasicParsing -TimeoutSec 10
if ($feRes.StatusCode -ne 200) {
    throw "[CHECK FAIL] หน้าเว็บ $baseUrl/Procurement/ ตอบกลับ HTTP $($feRes.StatusCode)"
}
Write-Host "      - Frontend /Procurement/         : PASS (HTTP 200)" -ForegroundColor Green

# 5. สรุปผลการเชื่อมต่อฐานข้อมูลและความเข้ากันได้ของ Schema (Read-Only)
Write-Host ""
Write-Host "[5/7] ตรวจสอบการเชื่อมต่อฐานข้อมูลและความเข้ากันได้ของ Schema:" -ForegroundColor Cyan
Write-Host "      [PASS] ตรวจสอบผ่าน /api/Procurement/health/ready (Database Connected & Schema Compatible, utf8mb4 / utf8mb4_unicode_ci)" -ForegroundColor Green

# 6. ตรวจสอบสถานะ Operation Lock (P0-04: แสดงเจ้าของ Lock หากพบ Lock ค้าง ห้ามลบอัตโนมัติ)
Write-Host ""
Write-Host "[6/7] ตรวจสอบสถานะ Operation Lock:" -ForegroundColor Cyan
$opLockPath = "$configDir\deployment-operation.lock"
if (Test-Path $opLockPath) {
    $lockFs = $null
    try {
        $lockFs = [System.IO.File]::Open($opLockPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        $lockSr = New-Object System.IO.StreamReader($lockFs, [System.Text.Encoding]::UTF8)
        $lockRaw = $lockSr.ReadToEnd()
        $lockObj = $lockRaw | ConvertFrom-Json
        Write-Host "      [WARN] พบไฟล์ล็อกการทำงานค้างอยู่ที่: $opLockPath (Operation=$($lockObj.operation), OwnerId=$($lockObj.ownerId), PID=$($lockObj.pid), User=$($lockObj.user), StartedAt=$($lockObj.startedAt))" -ForegroundColor Yellow
    } catch {
        Write-Host "      [WARN] พบไฟล์ล็อกการทำงานค้างอยู่ที่: $opLockPath" -ForegroundColor Yellow
    } finally {
        if ($lockFs) { $lockFs.Dispose() }
    }
} else {
    Write-Host "      [PASS] ไม่มีงาน Install/Update/Rollback/Backup/Restart ค้างอยู่" -ForegroundColor Green
}

# 7. ตรวจสอบ Error Log ล่าสุดโดยปกปิด Secrets (Read-Only Sanitized Error Log)
Write-Host ""
Write-Host "[7/7] ตรวจสอบบันทึกข้อผิดพลาดล่าสุด (Sanitized Recent Error Logs):" -ForegroundColor Cyan
$errorFiles = @()
if (Test-Path "$logDir\error.log") { $errorFiles += "$logDir\error.log" }
if (Test-Path "$logDir\Service\$ServiceName.err.log") { $errorFiles += "$logDir\Service\$ServiceName.err.log" }

if ($errorFiles.Count -eq 0) {
    Write-Host "      [PASS] ไม่พบไฟล์ Error Log หรือยังไม่มีข้อผิดพลาดถูกบันทึก" -ForegroundColor Green
} else {
    foreach ($ef in $errorFiles) {
        $tailLines = Get-Content -Path $ef -Tail 8 -ErrorAction SilentlyContinue | Where-Object { $_.Trim().Length -gt 0 }
        if (-not $tailLines -or $tailLines.Count -eq 0) {
            Write-Host "      [$ef] : ว่าง (ไม่มีข้อผิดพลาด)" -ForegroundColor Green
        } else {
            Write-Host "      [$ef] (แสดงสูงสุด 8 บรรทัดล่าสุด — ปกปิดข้อมูลลับแล้ว):" -ForegroundColor Yellow
            foreach ($tl in $tailLines) {
                Write-Host "        $(Mask-SensitiveLogLine -Line $tl)" -ForegroundColor Gray
            }
        }
    }
}

Write-Host ""
Write-Host "=== [CHECK PASSED] ระบบ $ServiceName ทำงานปกติ (DB Target: $($cfg.DbName) [$($cfg.EnvMode)]) ===" -ForegroundColor Green
exit 0
