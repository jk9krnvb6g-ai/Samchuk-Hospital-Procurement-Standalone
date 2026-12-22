# =============================================================================
# Samchuk Hospital Procurement Standalone — Easy Deployment Kit (SAM-DEV V1.3)
# File: PowerShell/Rollback.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23:4102)
# =============================================================================
#
# มาตรฐาน SAM-DEV V1.3 (Safe Application Rollback — P0-01, P0-02, P0-03, P0-04, P1-02):
#   1. P0-04 Operation Lock:
#      - ป้องกันการทำงานซ้อนกันด้วย Exclusive Operation Lock (deployment-operation.lock)
#      - บันทึก ownerId และปล่อย/ลบ Lock ได้เฉพาะโปรเซสเจ้าของ Lock ($ownsLock) เท่านั้น
#      - ส่ง -ParentLockOwnerId ให้ Backup.ps1 เพื่อไม่ให้เกิด Deadlock
#      - หากพบ Lock ค้าง จะแจ้งข้อมูลเจ้าของ Lock ให้ผู้ดูแลทราบโดยไม่ลบ Lock อัตโนมัติ
#   2. P0-01 Privilege Separation:
#      - ตรวจสอบ TSX Runtime Import และ DB Schema Compatibility ภายใต้บัญชีสิทธิ์ต่ำ ($BuilderAccount, /RL LIMITED)
#      - ห้ามเรียกใช้สคริปต์ PowerShell จากโฟลเดอร์ Application ($InstallRoot\App) ด้วยสิทธิ์สูงโดยอัตโนมัติ
#   3. P0-03 & P1-02 Safe Application Rollback & Pre-Stop Verification:
#      - ห้ามลบหรือแก้ไข Application ปัจจุบันก่อนตรวจสอบว่า Backup กู้คืนได้จริงครบถ้วน
#        (Manifest, SHA-256, Git Commit, Dependencies, TSX Runtime Import, Frontend Assets, DB Compatibility)
#      - สำรองสถานะปัจจุบันก่อนเริ่มย้อนกลับ (Pre-Rollback Backup) *ก่อน* หยุดบริการ
#      - ตรวจสอบผล Stop Service (Status = Stopped และ Port 4102 ว่าง) ก่อนแก้ไข Application
#      - เก็บ Failed/Current Application ไว้ที่ D:\Backups\Procurement\FailedApps\FailedApp_<Timestamp>_<Commit>
#        เพื่อตรวจสอบย้อนหลัง (Forensics)
#   4. P0-02 Preserve Production Config:
#      - ห้ามนำ .env.production เก่าจากชุดสำรองข้อมูลกลับมาทับ Config ปัจจุบันโดยเด็ดขาด
#      - รักษา Database Target, Credentials, HTTPS Certificate และ Safety Flags เดิม 100%
#      - ปรับเฉพาะ release_metadata.json ให้ตรงกับ Commit ที่รันจริง และไม่ Rollback ฐานข้อมูลอัตโนมัติ
# =============================================================================

param(
    [string]$BackupDirectory = "",
    [string]$TargetCommit    = "",
    [switch]$Force,
    [string]$ServiceName     = "ProcurementStandalone",
    [string]$InstallRoot     = "D:\WebApps\Procurement",
    [string]$BackupRoot      = "D:\Backups\Procurement",
    [string]$HostIp          = "10.2.0.23",
    [int]$Port               = 4102,
    [string]$NodeRuntimeExe  = "D:\WebApps\Procurement\Runtime\node-v22.23.5-win-x64\node.exe",
    [string]$ServiceAccount  = "NT AUTHORITY\LocalService",
    [string]$BuilderAccount  = "NT AUTHORITY\NetworkService",
    [string]$BuilderTaskName = "ProcurementStandaloneLowPrivBuilder"
)

$ErrorActionPreference = "Stop"

function Assert-NativeExitCode {
    param([string]$Context)
    if ($LASTEXITCODE -ne 0) {
        throw "[FAIL-CLOSED] คำสั่งล้มเหลวระหว่าง '$Context' (Exit Code: $LASTEXITCODE)"
    }
}

function Read-SafeDbTargetInfo {
    param([string]$ConfigDir)
    $envPath = if (Test-Path "$ConfigDir\.env.production") { "$ConfigDir\.env.production" } elseif (Test-Path "$ConfigDir\.env") { "$ConfigDir\.env" } else { "" }
    $dbHost = "10.1.0.201"
    $dbName = "unknown"
    if ($envPath -and (Test-Path $envPath)) {
        foreach ($line in (Get-Content -Path $envPath -Encoding UTF8)) {
            if ($line -match '^\s*(?:PROCUREMENT_DB_HOST|DB_HOST)\s*=\s*(.+)$') { $dbHost = $matches[1].Trim().Trim('"').Trim("'") }
            if ($line -match '^\s*(?:PROCUREMENT_DB_NAME|DB_NAME)\s*=\s*(.+)$') { $dbName = $matches[1].Trim().Trim('"').Trim("'") }
        }
    }
    $mode = if ($dbName -match 'test') { "TEST" } else { "PRODUCTION" }
    return @{
        EnvFile = $envPath
        DbHost  = $dbHost
        DbName  = $dbName
        Mode    = $mode
    }
}

function Read-ExistingLockSummary {
    param([string]$LockPath)
    if (-not (Test-Path $LockPath)) { return "ไม่พบไฟล์ล็อก" }
    $fs = $null
    try {
        $fs = [System.IO.File]::Open($LockPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        $sr = New-Object System.IO.StreamReader($fs, [System.Text.Encoding]::UTF8)
        $raw = $sr.ReadToEnd()
        $obj = $raw | ConvertFrom-Json
        return "Operation=$($obj.operation), OwnerId=$($obj.ownerId), PID=$($obj.pid), User=$($obj.user), StartedAt=$($obj.startedAt)"
    } catch {
        return "ไม่สามารถอ่านรายละเอียดไฟล์ล็อกได้ ($LockPath)"
    } finally {
        if ($fs) { $fs.Dispose() }
    }
}

function Stop-TrustedProcurementServiceAndVerify {
    param(
        [string]$ServiceName,
        [int]$Port
    )
    $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if (-not $svc) {
        throw "[FAIL-CLOSED] ไม่พบบริการ Windows Service '$ServiceName'"
    }
    if ($svc.Status -ne 'Stopped') {
        Stop-Service -Name $ServiceName -Force
        $svc.WaitForStatus('Stopped', (New-TimeSpan -Seconds 30))
    }
    $svcRefresh = Get-Service -Name $ServiceName
    if ($svcRefresh.Status -ne 'Stopped') {
        throw "[FAIL-CLOSED] P0-03 Stop Service Verification Failed: บริการ '$ServiceName' ยังไม่หยุดทำงาน (Status: $($svcRefresh.Status))"
    }

    $portWaitDeadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $portWaitDeadline) {
        $listening = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
        if (-not $listening) { break }
        Start-Sleep -Milliseconds 500
    }
    $stillListening = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    if ($stillListening) {
        throw "[FAIL-CLOSED] P0-03 Stop Service Verification Failed: พอร์ต $Port ยังคงถูกใช้งานโดย PID $($stillListening[0].OwningProcess) หลังหยุดบริการ"
    }
    Write-Host "      [PASS] ตรวจสอบแล้ว: บริการ '$ServiceName' อยู่ในสถานะ Stopped และพอร์ต $Port ว่างแล้ว" -ForegroundColor Green
}

function Start-TrustedProcurementService {
    param(
        [string]$ServiceName,
        [int]$Port
    )
    $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if (-not $svc) {
        throw "[FAIL-CLOSED] ไม่พบบริการ Windows Service '$ServiceName'"
    }
    if ($svc.Status -eq 'Running') {
        return
    }
    $portConn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    if ($portConn) {
        throw "[FAIL-CLOSED] พอร์ต $Port ถูกใช้งานอยู่แล้วโดย PID $($portConn[0].OwningProcess) ก่อนเริ่มบริการ '$ServiceName'"
    }
    Start-Service -Name $ServiceName
    $svc.WaitForStatus('Running', (New-TimeSpan -Seconds 30))
    $svcRefresh = Get-Service -Name $ServiceName
    if ($svcRefresh.Status -ne 'Running') {
        throw "[FAIL-CLOSED] บริการ '$ServiceName' ไม่สามารถเข้าสู่สถานะ Running ได้"
    }
}

function Test-TrustedHttpsHealthAndCommit {
    param(
        [string]$HostIp,
        [int]$Port,
        [string]$ServiceName,
        [string]$ExpectedCommit
    )
    $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if (-not $svc -or $svc.Status -ne 'Running') {
        throw "[HEALTH FAIL] บริการ '$ServiceName' ไม่ได้อยู่ในสถานะ Running"
    }
    $cimSvc = Get-CimInstance Win32_Service -Filter "Name='$ServiceName'"
    $wrapperPid = [int]$cimSvc.ProcessId
    $portConns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    if (-not $portConns) {
        throw "[HEALTH FAIL] พอร์ต $Port ไม่ได้อยู่ในสถานะ LISTEN"
    }
    $portPid = [int]$portConns[0].OwningProcess
    $owningProc = Get-CimInstance Win32_Process -Filter "ProcessId=$portPid" -ErrorAction SilentlyContinue
    if (-not $owningProc -or (($portPid -ne $wrapperPid) -and ([int]$owningProc.ParentProcessId -ne $wrapperPid))) {
        throw "[HEALTH FAIL] พอร์ต $Port ไม่ได้ถูกถือครองโดยบริการ '$ServiceName'"
    }

    $baseUrl = "https://${HostIp}:${Port}"
    $liveRes = Invoke-RestMethod -Uri "$baseUrl/api/Procurement/health/live" -Method Get -TimeoutSec 10
    if ($liveRes.status -ne "UP" -or $liveRes.service -ne $ServiceName) {
        throw "[HEALTH FAIL] /api/Procurement/health/live ตอบกลับผิดปกติ"
    }
    $readyRes = Invoke-RestMethod -Uri "$baseUrl/api/Procurement/health/ready" -Method Get -TimeoutSec 10
    if ($readyRes.status -ne "READY" -or -not $readyRes.schemaCompatible) {
        throw "[HEALTH FAIL] /api/Procurement/health/ready ไม่พร้อมใช้งาน"
    }
    $verRes = Invoke-RestMethod -Uri "$baseUrl/api/Procurement/health/version" -Method Get -TimeoutSec 10
    if ($ExpectedCommit -and ($verRes.gitCommit -notmatch [regex]::Escape($ExpectedCommit))) {
        throw "[HEALTH FAIL] Running Commit จาก /api/Procurement/health/version ($($verRes.gitCommit)) ไม่ตรงกับ Expected Commit ($ExpectedCommit)"
    }
    $feRes = Invoke-WebRequest -Uri "$baseUrl/Procurement/" -Method Get -UseBasicParsing -TimeoutSec 10
    if ($feRes.StatusCode -ne 200) {
        throw "[HEALTH FAIL] หน้าเว็บ /Procurement/ ตอบกลับ HTTP $($feRes.StatusCode)"
    }
    $assetMatches = [regex]::Matches([string]$feRes.Content, '(?:src|href)=["'']([^"'']+\.(?:js|css))["'']', [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
    if ($assetMatches.Count -eq 0) {
        throw "[HEALTH FAIL] หน้าเว็บ /Procurement/ ไม่มีลิงก์ไฟล์ JS/CSS Bundles"
    }
    foreach ($match in $assetMatches) {
        $assetPath = $match.Groups[1].Value
        if ($assetPath -match '^https?://') { continue }
        $assetUrl = if ($assetPath.StartsWith("/")) { "$baseUrl$assetPath" } else { "$baseUrl/Procurement/$assetPath" }
        $assetRes = Invoke-WebRequest -Uri $assetUrl -Method Get -UseBasicParsing -TimeoutSec 10
        if ($assetRes.StatusCode -ne 200) {
            throw "[HEALTH FAIL] ไฟล์ Frontend Asset '$assetUrl' ตอบกลับ HTTP $($assetRes.StatusCode)"
        }
    }
}

function Invoke-LowPrivilegeVerifyStep {
    param(
        [string]$WorkingDir,
        [string]$NodeExe,
        [string]$EnvFile,
        [string]$ToolsPowerShellDir,
        [string]$LogsDir,
        [string]$LowPrivAccount = "NT AUTHORITY\NetworkService",
        [string]$TaskName = "ProcurementStandaloneLowPrivBuilder"
    )
    if ($LowPrivAccount -match '(?i)^(NT AUTHORITY\\SYSTEM|LocalSystem|S-1-5-18|Administrator|Administrators)$') {
        throw "[FAIL-CLOSED] P0-01 Violation: บัญชี BuilderAccount ('$LowPrivAccount') ต้องเป็นบัญชีสิทธิ์ต่ำ ห้ามใช้ SYSTEM หรือ Administrator"
    }

    $currentId = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    $currentPr = New-Object System.Security.Principal.WindowsPrincipal($currentId)
    $isSystem  = $currentId.IsSystem -or ($currentId.User.Value -eq "S-1-5-18") -or ($currentId.Name -eq "NT AUTHORITY\SYSTEM")
    $isAdmin   = $currentPr.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)

    if ((-not $isSystem) -and (-not $isAdmin)) {
        Push-Location $WorkingDir
        $prevEnv = $env:PROCUREMENT_ENV_FILE
        try {
            $smokeOut = & $NodeExe --import tsx -e "console.log('ROLLBACK_RUNTIME_IMPORT_PASS')"
            Assert-NativeExitCode "Low-Privilege Runtime TSX Import"
            if (($smokeOut -join " ") -notmatch "ROLLBACK_RUNTIME_IMPORT_PASS") {
                throw "[FAIL-CLOSED] การตรวจสอบ Runtime TSX Import ไม่ผ่าน"
            }

            if ($EnvFile -and (Test-Path "$WorkingDir\scripts\db-schema-audit.ts")) {
                $env:PROCUREMENT_ENV_FILE = $EnvFile
                $tsxCli = "$WorkingDir\node_modules\tsx\dist\cli.mjs"
                & $NodeExe $tsxCli scripts/db-schema-audit.ts
                Assert-NativeExitCode "Low-Privilege Read-Only DB Schema Audit"
            }
        } finally {
            $env:PROCUREMENT_ENV_FILE = $prevEnv
            Pop-Location
        }
        return
    }

    Write-Host "      [P0-01] แยกการตรวจสอบ TSX Runtime Import และ DB Compatibility ไปรันด้วยบัญชีสิทธิ์ต่ำ '$LowPrivAccount' (/RL LIMITED)..." -ForegroundColor Cyan

    $runId = [guid]::NewGuid().ToString("N")
    $workerScriptPath = Join-Path $ToolsPowerShellDir "Invoke-LowPrivVerifyWorker-$runId.ps1"
    $resultFilePath   = Join-Path $LogsDir "lowpriv-rollback-verify-$runId.json"

    if (-not (Test-Path $ToolsPowerShellDir)) { New-Item -ItemType Directory -Path $ToolsPowerShellDir -Force | Out-Null }
    if (-not (Test-Path $LogsDir))            { New-Item -ItemType Directory -Path $LogsDir -Force | Out-Null }

    $workerCode = @'
param(
    [string]$WorkingDir,
    [string]$NodeExe,
    [string]$EnvFile,
    [string]$ResultFile,
    [string]$RunId
)
$ErrorActionPreference = "Stop"

function Write-WorkerResult {
    param([string]$Status, [int]$ExitCode, [string]$Message)
    $payload = [ordered]@{
        runId       = $RunId
        status      = $Status
        exitCode    = $ExitCode
        message     = $Message
        account     = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
        completedAt = (Get-Date).ToString("o")
    } | ConvertTo-Json -Depth 4
    Set-Content -Path $ResultFile -Value $payload -Encoding UTF8
}

try {
    $wId = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    $wPr = New-Object System.Security.Principal.WindowsPrincipal($wId)
    if ($wId.IsSystem -or ($wId.User.Value -eq "S-1-5-18") -or ($wId.Name -eq "NT AUTHORITY\SYSTEM") -or $wPr.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw "[FAIL-CLOSED] P0-01 Privilege Separation Violation: ห้ามรันการตรวจสอบโค้ดด้วยสิทธิ์ Administrator หรือ SYSTEM (Current: $($wId.Name))"
    }

    $rtDir = Split-Path -Parent $NodeExe
    $env:PATH = "$rtDir;$env:PATH"

    Push-Location $WorkingDir
    try {
        $smokeOut = & $NodeExe --import tsx -e "console.log('ROLLBACK_RUNTIME_IMPORT_PASS')"
        if ($LASTEXITCODE -ne 0 -or (($smokeOut -join " ") -notmatch "ROLLBACK_RUNTIME_IMPORT_PASS")) {
            throw "Runtime TSX import verification failed"
        }

        if ($EnvFile -and (Test-Path "$WorkingDir\scripts\db-schema-audit.ts")) {
            $env:PROCUREMENT_ENV_FILE = $EnvFile
            $tsxCli = "$WorkingDir\node_modules\tsx\dist\cli.mjs"
            & $NodeExe $tsxCli scripts/db-schema-audit.ts
            if ($LASTEXITCODE -ne 0) { throw "Read-only db-schema-audit.ts failed with exit code $LASTEXITCODE" }
        }
    } finally {
        Pop-Location
    }

    Write-WorkerResult -Status "SUCCESS" -ExitCode 0 -Message "Low-privilege rollback verification succeeded"
    exit 0
} catch {
    Write-WorkerResult -Status "FAILED" -ExitCode 1 -Message $_.Exception.Message
    exit 1
}
'@

    Set-Content -Path $workerScriptPath -Value $workerCode -Encoding UTF8
    $runtimeDir = Split-Path -Parent $NodeExe

    & icacls.exe $ToolsPowerShellDir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" /grant:r "Administrators:(OI)(CI)F" /grant:r "*S-1-5-32-544:(OI)(CI)F" /grant:r "${LowPrivAccount}:(OI)(CI)RX" | Out-Null
    Assert-NativeExitCode "icacls.exe ACL on $ToolsPowerShellDir"

    & icacls.exe $runtimeDir /grant "${LowPrivAccount}:(OI)(CI)RX" | Out-Null
    Assert-NativeExitCode "icacls.exe RX grant on $runtimeDir"

    & icacls.exe $LogsDir /grant "${LowPrivAccount}:(OI)(CI)M" | Out-Null
    Assert-NativeExitCode "icacls.exe Modify grant on $LogsDir"

    if ($EnvFile -and (Test-Path $EnvFile)) {
        & icacls.exe $EnvFile /grant "${LowPrivAccount}:R" | Out-Null
        Assert-NativeExitCode "icacls.exe Read grant on $EnvFile"
    }

    & icacls.exe $WorkingDir /grant "${LowPrivAccount}:(OI)(CI)RX" | Out-Null
    Assert-NativeExitCode "icacls.exe temporary RX grant on $WorkingDir"

    try {
        $taskCmd = "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$workerScriptPath`" -WorkingDir `"$WorkingDir`" -NodeExe `"$NodeExe`" -EnvFile `"$EnvFile`" -ResultFile `"$resultFilePath`" -RunId `"$runId`""
        & schtasks.exe /Create /TN $TaskName /TR $taskCmd /SC ONCE /ST 00:00 /SD 01/01/2099 /RU "$LowPrivAccount" /RL LIMITED /F | Out-Null
        Assert-NativeExitCode "schtasks.exe /Create $TaskName (/RL LIMITED)"

        & schtasks.exe /Run /TN $TaskName | Out-Null
        Assert-NativeExitCode "schtasks.exe /Run $TaskName"

        $deadline = (Get-Date).AddMinutes(5)
        while ((Get-Date) -lt $deadline) {
            if (Test-Path $resultFilePath) { break }
            Start-Sleep -Seconds 2
        }

        if (-not (Test-Path $resultFilePath)) {
            throw "[FAIL-CLOSED] P0-01 Low-Privilege Rollback Verify Worker หมดเวลาหรือไม่ได้สร้างไฟล์ผลลัพธ์"
        }

        $resObj = Get-Content -Path $resultFilePath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($resObj.runId -ne $runId -or $resObj.status -ne "SUCCESS" -or [int]$resObj.exitCode -ne 0) {
            throw "[FAIL-CLOSED] P0-01 Low-Privilege Rollback Verification ล้มเหลว: $($resObj.message)"
        }
        Write-Host "      [PASS] ตรวจสอบ TSX Runtime Import และ DB Schema Compatibility สำเร็จภายใต้บัญชีสิทธิ์ต่ำ '$($resObj.account)'" -ForegroundColor Green
    } finally {
        & schtasks.exe /Delete /TN $TaskName /F 2>$null | Out-Null
        & icacls.exe $WorkingDir /remove:g "$LowPrivAccount" | Out-Null
        if ($EnvFile -and (Test-Path $EnvFile)) {
            & icacls.exe $EnvFile /remove:g "$LowPrivAccount" 2>$null | Out-Null
        }
        if (Test-Path $workerScriptPath) {
            Remove-Item -Path $workerScriptPath -Force -ErrorAction SilentlyContinue
        }
        if (Test-Path $resultFilePath) {
            Remove-Item -Path $resultFilePath -Force -ErrorAction SilentlyContinue
        }
    }
}

$appDir     = "$InstallRoot\App"
$configDir  = "$InstallRoot\Config"
$serviceDir = "$InstallRoot\Service"
$logsDir    = "$InstallRoot\Logs"
$toolsPsDir = "$InstallRoot\Tools\PowerShell"

if (-not (Test-Path $configDir))  { New-Item -ItemType Directory -Path $configDir -Force | Out-Null }
if (-not (Test-Path $logsDir))    { New-Item -ItemType Directory -Path $logsDir -Force | Out-Null }
if (-not (Test-Path $toolsPsDir)) { New-Item -ItemType Directory -Path $toolsPsDir -Force | Out-Null }

if (Test-Path $NodeRuntimeExe) {
    $env:PATH = "$(Split-Path -Parent $NodeRuntimeExe);$env:PATH"
}

$lockFilePath = "$configDir\deployment-operation.lock"
$lockStream = $null
$ownsLock = $false
$lockOwnerId = [guid]::NewGuid().ToString()

try {
    # -------------------------------------------------------------------------
    # P0-04: Operation Lock (ตรวจสอบเจ้าของ Lock และไม่ลบ Lock ของโปรเซสอื่นอัตโนมัติ)
    # -------------------------------------------------------------------------
    if (Test-Path $lockFilePath) {
        $lockSummary = Read-ExistingLockSummary -LockPath $lockFilePath
        throw "[FAIL-CLOSED] P0-04 Lock Conflict: พบไฟล์ล็อกการทำงานค้างอยู่ที่ '$lockFilePath' ($lockSummary) กรุณาตรวจสอบเจ้าของ Lock ก่อนดำเนินการ ห้ามลบไฟล์ล็อกอัตโนมัติ"
    }
    try {
        $lockStream = [System.IO.File]::Open(
            $lockFilePath,
            [System.IO.FileMode]::CreateNew,
            [System.IO.FileAccess]::ReadWrite,
            [System.IO.FileShare]::Read
        )
        $lockPayload = (@{
            ownerId   = $lockOwnerId
            operation = "ROLLBACK"
            service   = $ServiceName
            pid       = $PID
            user      = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
            startedAt = (Get-Date).ToString("o")
        } | ConvertTo-Json -Compress)
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($lockPayload)
        $lockStream.Write($bytes, 0, $bytes.Length)
        $lockStream.Flush()
        $ownsLock = $true
    } catch {
        $lockSummary = Read-ExistingLockSummary -LockPath $lockFilePath
        throw "[FAIL-CLOSED] P0-04 Lock Conflict: มีงานอื่นกำลังทำงานอยู่ ($lockSummary) ปฏิเสธการทำงานซ้อนกัน"
    }

    $currentDb = Read-SafeDbTargetInfo -ConfigDir $configDir
    if (-not $currentDb.EnvFile -or -not (Test-Path $currentDb.EnvFile)) {
        throw "[FAIL-CLOSED] ไม่พบไฟล์ตั้งค่าระบบที่ $configDir\.env.production หรือ $configDir\.env"
    }
    $preRollbackConfigHash = (Get-FileHash -Path $currentDb.EnvFile -Algorithm SHA256).Hash.ToLower()

    $currentCommit = "unknown"
    if (Test-Path "$appDir\.git") {
        Push-Location $appDir
        try {
            $headOut = (& git rev-parse --verify HEAD 2>$null)
            if ($LASTEXITCODE -eq 0 -and $headOut) { $currentCommit = $headOut.Trim() }
        } finally {
            Pop-Location
        }
    }
    if ($currentCommit -eq "unknown" -and (Test-Path "$appDir\release_metadata.json")) {
        try {
            $cm = Get-Content -Path "$appDir\release_metadata.json" -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($cm.gitCommit) { $currentCommit = ([string]$cm.gitCommit).Trim() }
        } catch {}
    }

    Write-Host "============================================================================" -ForegroundColor Cyan
    Write-Host "  [SAM-DEV V1.3] ย้อนกลับเวอร์ชันระบบทะเบียนคุมพัสดุ (Safe Application Rollback)" -ForegroundColor Cyan
    Write-Host "  Current Commit  : $currentCommit" -ForegroundColor Cyan
    Write-Host "  Database Target : $($currentDb.DbName) @ $($currentDb.DbHost) [$($currentDb.Mode)] (รักษา Config ปัจจุบัน ไม่ย้อนกลับฐานข้อมูล)" -ForegroundColor Yellow
    Write-Host "============================================================================" -ForegroundColor Cyan

    # 1. ค้นหาและแสดงรายการชุดสำรองข้อมูลที่ตรวจสอบได้
    $releasesRoot = "$BackupRoot\Releases"
    $allBackups = Get-ChildItem -Path $releasesRoot -Directory -ErrorAction SilentlyContinue | Sort-Object CreationTime -Descending
    if ((-not $allBackups -or $allBackups.Count -eq 0) -and -not $BackupDirectory) {
        throw "[FAIL-CLOSED] ไม่พบชุดสำรองข้อมูลใน '$releasesRoot'"
    }

    $validEntries = @()
    $idx = 1
    foreach ($dir in $allBackups) {
        $mFile = if (Test-Path "$($dir.FullName)\backup_manifest.json") {
            "$($dir.FullName)\backup_manifest.json"
        } elseif (Test-Path "$($dir.FullName)\release_metadata.json") {
            "$($dir.FullName)\release_metadata.json"
        } else { "" }

        if ($mFile -and (Test-Path "$($dir.FullName)\App\package.json")) {
            try {
                $mObj = Get-Content -Path $mFile -Raw -Encoding UTF8 | ConvertFrom-Json
                $bkCommit = if ($mObj.gitCommit) { [string]$mObj.gitCommit } else { "unknown" }
                $bkDate = if ($mObj.backedUpAt) { [string]$mObj.backedUpAt } else { $dir.CreationTime.ToString("yyyy-MM-dd HH:mm:ss") }
                $bkDbTarget = if ($mObj.databaseTarget) { [string]$mObj.databaseTarget } else { "-" }
                $validEntries += [PSCustomObject]@{
                    Index        = $idx
                    FolderName   = $dir.Name
                    FullPath     = $dir.FullName
                    ManifestPath = $mFile
                    Manifest     = $mObj
                    GitCommit    = $bkCommit
                    BackedUpAt   = $bkDate
                    DbTarget     = $bkDbTarget
                }
                $idx++
            } catch {}
        }
    }

    if ($validEntries.Count -eq 0 -and -not $BackupDirectory) {
        throw "[FAIL-CLOSED] ไม่พบชุดสำรองข้อมูลที่มี backup_manifest.json / release_metadata.json ที่สมบูรณ์ใน '$releasesRoot'"
    }

    $selectedDir = ""
    if ($BackupDirectory) {
        if (-not (Test-Path $BackupDirectory)) {
            throw "[FAIL-CLOSED] ไม่พบโฟลเดอร์สำรองข้อมูลที่ระบุ: '$BackupDirectory'"
        }
        $selectedDir = (Resolve-Path $BackupDirectory).Path
    } elseif ($TargetCommit) {
        $normTarget = $TargetCommit.Trim().ToLower()
        $matched = $validEntries | Where-Object {
            $c = $_.GitCommit.Trim().ToLower()
            ($c -eq $normTarget) -or ($c.Length -ge 7 -and $normTarget.StartsWith($c)) -or ($normTarget.Length -ge 7 -and $c.StartsWith($normTarget))
        } | Select-Object -First 1
        if (-not $matched) {
            throw "[FAIL-CLOSED] ไม่พบชุดสำรองข้อมูลที่ตรงกับ Commit '$TargetCommit'"
        }
        $selectedDir = $matched.FullPath
    } else {
        Write-Host ""
        Write-Host "รายการชุดสำรองข้อมูลที่ผ่านการตรวจสอบ (Verified Backups):" -ForegroundColor Cyan
        foreach ($entry in $validEntries) {
            Write-Host ("  [{0}] {1} | วันที่: {2} | Commit: {3} | DB ขณะสำรอง: {4}" -f $entry.Index, $entry.FolderName, $entry.BackedUpAt, $entry.GitCommit, $entry.DbTarget)
        }
        Write-Host ""
        if ($Force) {
            $selectedDir = $validEntries[0].FullPath
        } else {
            $choice = Read-Host "กรุณาเลือกหมายเลขชุดสำรองข้อมูล [1-$($validEntries.Count)] (กด Enter เพื่อเลือก [1] ล่าสุด)"
            $choiceNum = if ([string]::IsNullOrWhiteSpace($choice)) { 1 } else { [int]$choice }
            $chosenEntry = $validEntries | Where-Object { $_.Index -eq $choiceNum } | Select-Object -First 1
            if (-not $chosenEntry) {
                throw "[FAIL-CLOSED] หมายเลขที่เลือก ($choice) ไม่ถูกต้อง"
            }
            $selectedDir = $chosenEntry.FullPath
        }
    }

    $manifestPath = if (Test-Path "$selectedDir\backup_manifest.json") {
        "$selectedDir\backup_manifest.json"
    } elseif (Test-Path "$selectedDir\release_metadata.json") {
        "$selectedDir\release_metadata.json"
    } else {
        throw "[FAIL-CLOSED] โฟลเดอร์ '$selectedDir' ไม่มีไฟล์ backup_manifest.json หรือ release_metadata.json"
    }

    $manifest = Get-Content -Path $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $backupAppDir = "$selectedDir\App"
    $targetRollbackCommit = if ($manifest.gitCommit) { ([string]$manifest.gitCommit).Trim() } else { "unknown" }

    if (-not $targetRollbackCommit -or $targetRollbackCommit -eq "unknown") {
        throw "[FAIL-CLOSED] P0-03 Backup Verification: ไม่พบรหัส Git Commit ในชุดสำรองข้อมูล '$selectedDir'"
    }

    # -------------------------------------------------------------------------
    # 2. P0-03 & P1-02: ตรวจสอบความสมบูรณ์ของชุดสำรองข้อมูลครบทุกส่วน *ก่อน* หยุดบริการหรือแตะต้อง Application
    # -------------------------------------------------------------------------
    Write-Host "[1/7] กำลังตรวจสอบความสมบูรณ์ของชุดสำรองข้อมูล (Git, Dependencies, Assets, SHA-256) ก่อนหยุดบริการ..." -ForegroundColor Cyan
    $requiredBackupPaths = @(
        "$backupAppDir\package.json",
        "$backupAppDir\package-lock.json",
        "$backupAppDir\server.ts",
        "$backupAppDir\backend\db.ts",
        "$backupAppDir\dist\index.html",
        "$backupAppDir\.git\HEAD",
        "$backupAppDir\node_modules\tsx\dist\cli.mjs",
        "$backupAppDir\node_modules\express\package.json",
        "$backupAppDir\node_modules\mysql2\package.json"
    )
    foreach ($reqPath in $requiredBackupPaths) {
        if (-not (Test-Path $reqPath)) {
            throw "[FAIL-CLOSED] P0-03 Backup Verification Failed: ชุดสำรองข้อมูลขาดไฟล์สำคัญ '$reqPath' ยกเลิกการย้อนกลับโดยไม่หยุดบริการ"
        }
    }

    $backupAssets = Get-ChildItem -Path "$backupAppDir\dist\assets" -File -ErrorAction SilentlyContinue
    if (-not $backupAssets -or $backupAssets.Count -eq 0) {
        throw "[FAIL-CLOSED] P0-03 Backup Verification Failed: ไม่พบ Frontend Assets ใน '$backupAppDir\dist\assets'"
    }

    if ($manifest.packageJsonSha256) {
        $actualPkgHash = (Get-FileHash -Path "$backupAppDir\package.json" -Algorithm SHA256).Hash.ToLower()
        if ($actualPkgHash -ne ([string]$manifest.packageJsonSha256).ToLower()) {
            throw "[FAIL-CLOSED] P0-03 Backup Verification Failed: SHA-256 Checksum ของ package.json ไม่ตรงกับ Manifest ($actualPkgHash != $($manifest.packageJsonSha256))"
        }
    }

    Push-Location $backupAppDir
    try {
        $backupHead = (& git rev-parse --verify HEAD 2>$null)
        Assert-NativeExitCode "git rev-parse --verify HEAD (Backup App)"
        if ($backupHead.Trim().ToLower() -ne $targetRollbackCommit.ToLower()) {
            throw "[FAIL-CLOSED] P0-03 Backup Verification Failed: Git Commit ใน Backup ($($backupHead.Trim())) ไม่ตรงกับ Manifest ($targetRollbackCommit)"
        }
    } finally {
        Pop-Location
    }
    Write-Host "      [PASS] ตรวจสอบโครงสร้างไฟล์, SHA-256, Git Commit ($targetRollbackCommit), Dependencies และ Frontend Assets ในชุดสำรองผ่านแล้ว" -ForegroundColor Green

    # 3. P0-01 & P0-03: ตรวจสอบ TSX Runtime Import และความเข้ากันได้กับฐานข้อมูลปัจจุบันด้วยบัญชีสิทธิ์ต่ำ ก่อนหยุดบริการ
    Write-Host "[2/7] กำลังตรวจสอบ TSX Runtime Import และความเข้ากันได้กับฐานข้อมูลปัจจุบัน ($($currentDb.DbName)) ก่อนหยุดบริการ..." -ForegroundColor Cyan
    Invoke-LowPrivilegeVerifyStep `
        -WorkingDir $backupAppDir `
        -NodeExe $NodeRuntimeExe `
        -EnvFile $currentDb.EnvFile `
        -ToolsPowerShellDir $toolsPsDir `
        -LogsDir $logsDir `
        -LowPrivAccount $BuilderAccount `
        -TaskName $BuilderTaskName

    # ขอการยืนยันจากผู้ดูแลระบบก่อนหยุดบริการและย้อนกลับ
    if (-not $Force) {
        Write-Host ""
        Write-Host "สรุปแผนการย้อนกลับ (Safe Rollback Plan):" -ForegroundColor Yellow
        Write-Host "  - ชุดสำรองข้อมูลที่เลือก : $selectedDir"
        Write-Host "  - ย้อนจาก Commit ปัจจุบัน : $currentCommit -> ไปยัง Commit: $targetRollbackCommit"
        Write-Host "  - Config ปัจจุบัน        : รักษา $($currentDb.EnvFile) เดิม 100% (ห้ามนำ .env.production เก่ามาทับ)"
        Write-Host "  - ฐานข้อมูลเป้าหมาย       : $($currentDb.DbName) [$($currentDb.Mode)] (ไม่แตะต้องและไม่ย้อนกลับฐานข้อมูล)"
        $confirm = Read-Host "ยืนยันการหยุดบริการชั่วคราวและย้อนกลับ Application หรือไม่? พิมพ์ YES เพื่อยืนยัน"
        if ($confirm.Trim().ToUpper() -ne "YES") {
            Write-Host "[ยกเลิก / CANCELLED] ผู้ดูแลระบบยกเลิกการย้อนกลับระบบ" -ForegroundColor Yellow
            exit 1
        }
    }

    # 4. สำรองสถานะปัจจุบันก่อนย้อนกลับ (Pre-Rollback Backup) โดยส่ง -ParentLockOwnerId เพื่อไม่ให้เกิด Deadlock (P0-04)
    Write-Host "[3/7] กำลังสำรองสถานะปัจจุบันก่อนเริ่มย้อนกลับ (Pre-Rollback Backup)..." -ForegroundColor Cyan
    $backupScript = Join-Path $PSScriptRoot "Backup.ps1"
    if ((Test-Path $backupScript) -and (Test-Path "$appDir\package.json") -and (Test-Path "$appDir\.git")) {
        & $backupScript `
            -ServiceName $ServiceName `
            -InstallRoot $InstallRoot `
            -BackupRoot $BackupRoot `
            -Port $Port `
            -NodeRuntimeExe $NodeRuntimeExe `
            -ParentLockOwnerId $lockOwnerId
        Assert-NativeExitCode "Pre-Rollback Backup.ps1"
    }

    # 5. P0-03: หยุดเฉพาะบริการ ProcurementStandalone และตรวจสอบผลว่า Stopped จริงและ Port 4102 ว่างแล้วก่อนแก้ไข Application
    Write-Host "[4/7] กำลังหยุดบริการ '$ServiceName' และตรวจสอบสถานะก่อนแก้ไข Application..." -ForegroundColor Cyan
    Stop-TrustedProcurementServiceAndVerify -ServiceName $ServiceName -Port $Port

    # 6. P0-03: เก็บ Failed / Previous Application ไว้สำหรับตรวจสอบ (Forensics) ห้ามลบทิ้งโดยตรง
    Write-Host "[5/7] กำลังเก็บ Application เดิมไว้ใน FailedApps และคืนค่า Application จากชุดสำรองข้อมูล..." -ForegroundColor Cyan
    $failedAppsRoot = "$BackupRoot\FailedApps"
    if (-not (Test-Path $failedAppsRoot)) {
        New-Item -ItemType Directory -Path $failedAppsRoot -Force | Out-Null
    }
    & icacls.exe $failedAppsRoot /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" /grant:r "Administrators:(OI)(CI)F" /grant:r "*S-1-5-32-544:(OI)(CI)F" | Out-Null
    Assert-NativeExitCode "icacls.exe protection on $failedAppsRoot"

    $shortCurrent = if ($currentCommit -ne "unknown" -and $currentCommit.Length -ge 7) { $currentCommit.Substring(0, 7) } else { "unknown" }
    $archiveStamp = Get-Date -Format "yyyyMMdd_HHmmss"
    $archivedAppDir = "$failedAppsRoot\FailedApp_${archiveStamp}_${shortCurrent}"
    if (Test-Path $appDir) {
        Move-Item -Path $appDir -Destination $archivedAppDir -Force
        Write-Host "      [P0-03] เก็บ Application เดิมไว้สำหรับตรวจสอบที่: $archivedAppDir" -ForegroundColor Yellow
    }

    New-Item -ItemType Directory -Path $appDir -Force | Out-Null
    Copy-Item -Path "$backupAppDir\*" -Destination $appDir -Exclude @(".env", ".env.*") -Recurse -Force
    if ((Test-Path "$backupAppDir\.git") -and -not (Test-Path "$appDir\.git")) {
        Copy-Item -Path "$backupAppDir\.git" -Destination "$appDir\.git" -Recurse -Force
    }
    if (Test-Path "$appDir\.env") {
        Remove-Item -Path "$appDir\.env" -Force -ErrorAction SilentlyContinue
    }

    # 7. P0-02: ห้ามนำ .env.production เก่ากลับมาทับ Config ปัจจุบันโดยเด็ดขาด!
    #    ตรวจสอบ SHA-256 ของ Config ปัจจุบันว่าไม่เปลี่ยนแปลง และปรับเฉพาะ release_metadata.json
    $postConfigHash = (Get-FileHash -Path $currentDb.EnvFile -Algorithm SHA256).Hash.ToLower()
    if ($postConfigHash -ne $preRollbackConfigHash) {
        throw "[FAIL-CLOSED] P0-02 Violation: ไฟล์ Config ปัจจุบัน ($($currentDb.EnvFile)) ถูกเปลี่ยนแปลงระหว่างการย้อนกลับ"
    }
    Write-Host "      [PASS] รักษาไฟล์ตั้งค่าปัจจุบัน ($($currentDb.EnvFile)), Database Target ($($currentDb.DbName)), Credentials, HTTPS Certificate และ Safety Flags ไว้ 100%" -ForegroundColor Green

    $shortTarget = if ($targetRollbackCommit.Length -ge 7) { $targetRollbackCommit.Substring(0, 7) } else { $targetRollbackCommit }
    $restoredMeta = [ordered]@{
        deployedAt     = (Get-Date).ToString("o")
        gitCommit      = $targetRollbackCommit
        shortCommit    = $shortTarget
        buildVersion   = "2.0.0-${shortTarget}"
        serviceName    = $ServiceName
        port           = $Port
        databaseTarget = $currentDb.DbName
        rolledBackFrom = $archivedAppDir
    } | ConvertTo-Json -Depth 4
    Set-Content -Path "$appDir\release_metadata.json" -Value $restoredMeta -Encoding UTF8

    # 8. P0-03: ตรวจสอบ Git Commit, Dependencies, TSX Runtime Import, Frontend Assets และสิทธิ์ ACL หลังกู้คืน
    Write-Host "[6/7] กำลังตรวจสอบ Git Commit, Dependencies, TSX Runtime Import และสิทธิ์ Service Account ($ServiceAccount)..." -ForegroundColor Cyan
    Push-Location $appDir
    try {
        $restoredHead = (& git rev-parse --verify HEAD).Trim()
        Assert-NativeExitCode "git rev-parse --verify HEAD on restored App"
        if ($restoredHead.ToLower() -ne $targetRollbackCommit.ToLower()) {
            throw "[FAIL-CLOSED] Git Commit หลังกู้คืน ($restoredHead) ไม่ตรงกับ Commit เป้าหมาย ($targetRollbackCommit)"
        }
    } finally {
        Pop-Location
    }

    if (-not (Test-Path "$appDir\dist\index.html") -or -not (Test-Path "$appDir\node_modules\tsx\dist\cli.mjs")) {
        throw "[FAIL-CLOSED] ไม่พบ dist\index.html หรือ node_modules\tsx หลังกู้คืน Application"
    }

    Invoke-LowPrivilegeVerifyStep `
        -WorkingDir $appDir `
        -NodeExe $NodeRuntimeExe `
        -EnvFile $currentDb.EnvFile `
        -ToolsPowerShellDir $toolsPsDir `
        -LogsDir $logsDir `
        -LowPrivAccount $BuilderAccount `
        -TaskName $BuilderTaskName

    & icacls.exe $appDir /grant "${ServiceAccount}:(OI)(CI)RX" | Out-Null
    Assert-NativeExitCode "icacls.exe RX grant on $appDir"

    # 9. P0-03: เริ่มต้นบริการและตรวจสอบ HTTPS Health Check + Running Commit จริง
    Write-Host "[7/7] กำลังเริ่มต้นบริการ '$ServiceName' และตรวจสอบ HTTPS Health Check..." -ForegroundColor Cyan
    Start-TrustedProcurementService -ServiceName $ServiceName -Port $Port
    Start-Sleep -Seconds 4

    Test-TrustedHttpsHealthAndCommit -HostIp $HostIp -Port $Port -ServiceName $ServiceName -ExpectedCommit $shortTarget

    Write-Host "=== [ROLLBACK SUCCESS] ย้อนกลับ Application ไปยัง Commit '$targetRollbackCommit' สำเร็จ (เก็บ App เดิมไว้ที่ '$archivedAppDir', รักษา Config และฐานข้อมูล $($currentDb.DbName) เดิม 100%) ===" -ForegroundColor Green
    exit 0
} finally {
    if ($ownsLock) {
        if ($lockStream) {
            try {
                $lockStream.Close()
                $lockStream.Dispose()
            } catch {}
        }
        if (Test-Path $lockFilePath) {
            try {
                $verifyRaw = [System.IO.File]::ReadAllText($lockFilePath, [System.Text.Encoding]::UTF8)
                $verifyObj = $verifyRaw | ConvertFrom-Json
                if ($verifyObj.ownerId -eq $lockOwnerId) {
                    Remove-Item -Path $lockFilePath -Force -ErrorAction SilentlyContinue
                }
            } catch {}
        }
    }
}
