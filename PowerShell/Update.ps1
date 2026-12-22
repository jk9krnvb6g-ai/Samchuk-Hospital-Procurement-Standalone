# =============================================================================
# Samchuk Hospital Procurement Standalone — Easy Deployment Kit (SAM-DEV V1.3)
# File: PowerShell/Update.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23:4102)
# Database: MariaDB 10.11 (10.1.0.201:3306)
# =============================================================================
#
# มาตรฐาน SAM-DEV V1.3 (In-Place Update + P0-01..P0-04 + P1-02):
#   1. P0-04 Operation Lock:
#      - ป้องกันการทำงานซ้อนกันด้วย Exclusive Operation Lock (deployment-operation.lock)
#      - บันทึก ownerId และปล่อย/ลบ Lock ได้เฉพาะโปรเซสเจ้าของ Lock ($ownsLock) เท่านั้น
#      - ส่ง -ParentLockOwnerId ให้ Backup.ps1 เพื่อไม่ให้เกิด Deadlock
#      - หากพบ Lock ค้าง จะแจ้งข้อมูลเจ้าของ Lock ให้ผู้ดูแลทราบโดยไม่ลบ Lock อัตโนมัติ
#   2. P0-01 Privilege Separation:
#      - แยกขั้นตอน npm ci --ignore-scripts, npm run lint, npm run build และการตรวจสอบ
#        Runtime TSX Import / DB Schema Audit ให้รันด้วยบัญชีสิทธิ์ต่ำ ($BuilderAccount, /RL LIMITED)
#      - ห้าม npm ci, lint, build และ dependency scripts ทำงานด้วยสิทธิ์ Administrator หรือ SYSTEM
#      - ห้ามเรียกใช้สคริปต์ PowerShell จากโฟลเดอร์ Application ($InstallRoot\App) ด้วยสิทธิ์สูงโดยอัตโนมัติ
#   3. P1-02 & P0-03 Pre-Stop Backup Verification & Safe In-Place Update:
#      - สำรองข้อมูลผ่าน Backup.ps1 และตรวจสอบความสมบูรณ์ของ Backup (Manifest, SHA-256, Git Commit,
#        Config, Dependencies, TSX Runtime Import, Frontend Assets) *ก่อน* หยุดบริการ
#      - ตรวจสอบผล Stop Service (Status = Stopped และ Port 4102 ว่าง) ก่อนแก้ไข Application
#      - ใช้แนวทาง In-Place Update (git checkout --detach <ApprovedCommit>) ที่ผ่านการทดสอบแล้ว
#   4. P0-02 & P0-03 Safe Automatic Application Rollback & Config Preservation:
#      - หากล้มเหลวหลังแก้ไข App จะตรวจสอบ Backup ก่อนกู้คืน เก็บ Failed Application ไว้ที่
#        D:\Backups\Procurement\FailedApps\FailedApp_<Timestamp>_<Commit> เพื่อตรวจสอบย้อนหลัง
#      - ห้ามนำ .env.production เก่ากลับมาทับ Config ปัจจุบัน รักษา Database Target, Credentials,
#        HTTPS Certificate และ Safety Flags เดิม ปรับเฉพาะ release_metadata.json และไม่ Rollback DB อัตโนมัติ
# =============================================================================

param(
    [string]$TargetCommit    = "",
    [switch]$CheckOnly,
    [switch]$DryRun,
    [switch]$Force,
    [string]$ServiceName     = "ProcurementStandalone",
    [string]$InstallRoot     = "D:\WebApps\Procurement",
    [string]$BackupRoot      = "D:\Backups\Procurement",
    [string]$StagingRoot     = "D:\Deployments\Procurement",
    [string]$HostIp          = "10.2.0.23",
    [int]$Port               = 4102,
    [string]$NodeRuntimeExe  = "D:\WebApps\Procurement\Runtime\node-v22.23.5-win-x64\node.exe",
    [string]$ServiceAccount  = "NT AUTHORITY\LocalService",
    [string]$BuilderAccount  = "NT AUTHORITY\NetworkService",
    [string]$BuilderTaskName = "ProcurementStandaloneLowPrivBuilder",
    [string]$AllowedRepoUrl  = "https://github.com/jk9krnvb6g-ai/Samchuk-Hospital-Procurement-Standalone"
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

    # รอให้พอร์ต 4102 ถูกปล่อยอย่างสมบูรณ์ก่อนแก้ไขโฟลเดอร์ Application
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
        throw "[HEALTH FAIL] พอร์ต $Port ไม่ได้ถูกถือครองโดยบริการ '$ServiceName' (Wrapper PID: $wrapperPid, Port PID: $portPid)"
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

function Invoke-LowPrivilegeStep {
    param(
        [ValidateSet("BUILD_AND_VERIFY", "VERIFY_ONLY")]
        [string]$Mode,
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

    $runtimeDir = Split-Path -Parent $NodeExe
    $npmCmd = Join-Path $runtimeDir "npm.cmd"
    if (-not (Test-Path $npmCmd)) { $npmCmd = "npm" }

    # กรณีรันภายใต้บัญชีสิทธิ์ต่ำอยู่แล้ว (ไม่ใช่ Administrator และไม่ใช่ SYSTEM)
    if ((-not $isSystem) -and (-not $isAdmin)) {
        Push-Location $WorkingDir
        $prevEnv = $env:PROCUREMENT_ENV_FILE
        $prevIgnore = $env:NPM_CONFIG_IGNORE_SCRIPTS
        try {
            $env:NPM_CONFIG_IGNORE_SCRIPTS = "true"
            if ($Mode -eq "BUILD_AND_VERIFY") {
                & $npmCmd ci --ignore-scripts --no-audit --no-fund
                Assert-NativeExitCode "Low-Privilege npm ci --ignore-scripts"

                & $npmCmd run lint
                Assert-NativeExitCode "Low-Privilege npm run lint"

                & $npmCmd run build
                Assert-NativeExitCode "Low-Privilege npm run build"
            }

            $smokeOut = & $NodeExe --import tsx -e "console.log('UPDATE_RUNTIME_IMPORT_PASS')"
            Assert-NativeExitCode "Low-Privilege Runtime TSX Import"
            if (($smokeOut -join " ") -notmatch "UPDATE_RUNTIME_IMPORT_PASS") {
                throw "[FAIL-CLOSED] การตรวจสอบ Runtime TSX Import ไม่ส่งค่า UPDATE_RUNTIME_IMPORT_PASS"
            }

            if ($EnvFile -and (Test-Path "$WorkingDir\scripts\db-schema-audit.ts")) {
                $env:PROCUREMENT_ENV_FILE = $EnvFile
                $tsxCli = "$WorkingDir\node_modules\tsx\dist\cli.mjs"
                & $NodeExe $tsxCli scripts/db-schema-audit.ts
                Assert-NativeExitCode "Low-Privilege Read-Only Database Schema Audit"
            }
        } finally {
            $env:PROCUREMENT_ENV_FILE = $prevEnv
            $env:NPM_CONFIG_IGNORE_SCRIPTS = $prevIgnore
            Pop-Location
        }
        return
    }

    # กรณีโปรเซสหลักถือสิทธิ์สูง (Administrator): ห้ามรัน npm ci / lint / build หรือโค้ดจาก App ในโปรเซสนี้!
    Write-Host "      [P0-01] แยกขั้นตอน $Mode ไปรันด้วยบัญชีสิทธิ์ต่ำ '$LowPrivAccount' (/RL LIMITED)..." -ForegroundColor Cyan

    $runId = [guid]::NewGuid().ToString("N")
    $workerScriptPath = Join-Path $ToolsPowerShellDir "Invoke-LowPrivBuildWorker-$runId.ps1"
    $resultFilePath   = Join-Path $LogsDir "lowpriv-update-result-$runId.json"
    $npmCacheDir      = Join-Path $LogsDir "npm-cache-lowpriv"

    if (-not (Test-Path $ToolsPowerShellDir)) { New-Item -ItemType Directory -Path $ToolsPowerShellDir -Force | Out-Null }
    if (-not (Test-Path $LogsDir))            { New-Item -ItemType Directory -Path $LogsDir -Force | Out-Null }
    if (-not (Test-Path $npmCacheDir))        { New-Item -ItemType Directory -Path $npmCacheDir -Force | Out-Null }

    $workerCode = @'
param(
    [string]$Mode,
    [string]$WorkingDir,
    [string]$NodeExe,
    [string]$EnvFile,
    [string]$ResultFile,
    [string]$NpmCacheDir,
    [string]$RunId
)
$ErrorActionPreference = "Stop"

function Write-WorkerResult {
    param([string]$Status, [int]$ExitCode, [string]$Message)
    $payload = [ordered]@{
        runId       = $RunId
        mode        = $Mode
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
        throw "[FAIL-CLOSED] P0-01 Privilege Separation Violation: ห้ามรัน npm ci, lint, build หรือ dependency scripts ด้วยสิทธิ์ Administrator หรือ SYSTEM (Current: $($wId.Name))"
    }

    $rtDir = Split-Path -Parent $NodeExe
    $env:PATH = "$rtDir;$env:PATH"
    $env:NPM_CONFIG_IGNORE_SCRIPTS = "true"
    $env:NPM_CONFIG_CACHE = $NpmCacheDir
    $env:TEMP = $NpmCacheDir
    $env:TMP = $NpmCacheDir
    $env:HOME = $NpmCacheDir
    $env:USERPROFILE = $NpmCacheDir
    $npmBin = Join-Path $rtDir "npm.cmd"
    if (-not (Test-Path $npmBin)) { $npmBin = "npm" }

    Push-Location $WorkingDir
    try {
        if ($Mode -eq "BUILD_AND_VERIFY") {
            & $npmBin ci --ignore-scripts --no-audit --no-fund
            if ($LASTEXITCODE -ne 0) { throw "npm ci --ignore-scripts failed with exit code $LASTEXITCODE" }

            & $npmBin run lint
            if ($LASTEXITCODE -ne 0) { throw "npm run lint failed with exit code $LASTEXITCODE" }

            & $npmBin run build
            if ($LASTEXITCODE -ne 0) { throw "npm run build failed with exit code $LASTEXITCODE" }
        }

        if (-not (Test-Path "$WorkingDir\dist\index.html")) {
            throw "dist\index.html missing in $WorkingDir"
        }

        $smokeOut = & $NodeExe --import tsx -e "console.log('UPDATE_RUNTIME_IMPORT_PASS')"
        if ($LASTEXITCODE -ne 0 -or (($smokeOut -join " ") -notmatch "UPDATE_RUNTIME_IMPORT_PASS")) {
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

    Write-WorkerResult -Status "SUCCESS" -ExitCode 0 -Message "Low-privilege worker ($Mode) succeeded"
    exit 0
} catch {
    Write-WorkerResult -Status "FAILED" -ExitCode 1 -Message $_.Exception.Message
    exit 1
}
'@

    Set-Content -Path $workerScriptPath -Value $workerCode -Encoding UTF8

    & icacls.exe $ToolsPowerShellDir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" /grant:r "Administrators:(OI)(CI)F" /grant:r "*S-1-5-32-544:(OI)(CI)F" /grant:r "${LowPrivAccount}:(OI)(CI)RX" | Out-Null
    Assert-NativeExitCode "icacls.exe ACL on $ToolsPowerShellDir"

    & icacls.exe $runtimeDir /grant "${LowPrivAccount}:(OI)(CI)RX" | Out-Null
    Assert-NativeExitCode "icacls.exe RX grant on $runtimeDir for $LowPrivAccount"

    & icacls.exe $LogsDir /grant "${LowPrivAccount}:(OI)(CI)M" | Out-Null
    Assert-NativeExitCode "icacls.exe Modify grant on $LogsDir for $LowPrivAccount"

    if ($EnvFile -and (Test-Path $EnvFile)) {
        & icacls.exe $EnvFile /grant "${LowPrivAccount}:R" | Out-Null
        Assert-NativeExitCode "icacls.exe Read grant on $EnvFile for $LowPrivAccount"
    }

    $accessMode = if ($Mode -eq "BUILD_AND_VERIFY") { "(OI)(CI)M" } else { "(OI)(CI)RX" }
    & icacls.exe $WorkingDir /grant "${LowPrivAccount}:${accessMode}" | Out-Null
    Assert-NativeExitCode "icacls.exe temporary grant on $WorkingDir for $LowPrivAccount"

    try {
        $taskCmd = "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$workerScriptPath`" -Mode `"$Mode`" -WorkingDir `"$WorkingDir`" -NodeExe `"$NodeExe`" -EnvFile `"$EnvFile`" -ResultFile `"$resultFilePath`" -NpmCacheDir `"$npmCacheDir`" -RunId `"$runId`""
        & schtasks.exe /Create /TN $TaskName /TR $taskCmd /SC ONCE /ST 00:00 /SD 01/01/2099 /RU "$LowPrivAccount" /RL LIMITED /F | Out-Null
        Assert-NativeExitCode "schtasks.exe /Create $TaskName (/RL LIMITED)"

        & schtasks.exe /Run /TN $TaskName | Out-Null
        Assert-NativeExitCode "schtasks.exe /Run $TaskName"

        $deadline = (Get-Date).AddMinutes(15)
        while ((Get-Date) -lt $deadline) {
            if (Test-Path $resultFilePath) { break }
            Start-Sleep -Seconds 2
        }

        if (-not (Test-Path $resultFilePath)) {
            throw "[FAIL-CLOSED] P0-01 Low-Privilege Worker ($Mode) หมดเวลาหรือไม่ได้สร้างไฟล์ผลลัพธ์ '$resultFilePath'"
        }

        $resObj = Get-Content -Path $resultFilePath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($resObj.runId -ne $runId -or $resObj.status -ne "SUCCESS" -or [int]$resObj.exitCode -ne 0) {
            throw "[FAIL-CLOSED] P0-01 Low-Privilege Worker ($Mode) ล้มเหลว (Account=$($resObj.account)): $($resObj.message)"
        }
        Write-Host "      [PASS] ดำเนินการ $Mode สำเร็จภายใต้บัญชีสิทธิ์ต่ำ '$($resObj.account)'" -ForegroundColor Green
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

function Test-RestorableBackupCompleteness {
    param(
        [string]$BackupDir,
        [string]$NodeExe,
        [string]$ToolsPowerShellDir,
        [string]$LogsDir,
        [string]$LowPrivAccount,
        [string]$TaskName
    )
    if (-not $BackupDir -or -not (Test-Path $BackupDir)) {
        throw "[FAIL-CLOSED] P0-03/P1-02 Backup Verification: ไม่พบโฟลเดอร์สำรองข้อมูล '$BackupDir'"
    }
    $manifestPath = if (Test-Path "$BackupDir\backup_manifest.json") {
        "$BackupDir\backup_manifest.json"
    } elseif (Test-Path "$BackupDir\release_metadata.json") {
        "$BackupDir\release_metadata.json"
    } else {
        throw "[FAIL-CLOSED] P0-03/P1-02 Backup Verification: ไม่พบไฟล์ backup_manifest.json ใน '$BackupDir'"
    }

    $manifest = Get-Content -Path $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $bAppDir = "$BackupDir\App"
    $expectedCommit = if ($manifest.gitCommit) { ([string]$manifest.gitCommit).Trim() } else { "" }
    if (-not $expectedCommit -or $expectedCommit -eq "unknown") {
        throw "[FAIL-CLOSED] P0-03/P1-02 Backup Verification: ไม่พบรหัส gitCommit ที่ถูกต้องใน Manifest"
    }

    $requiredPaths = @(
        "$bAppDir\package.json",
        "$bAppDir\package-lock.json",
        "$bAppDir\server.ts",
        "$bAppDir\backend\db.ts",
        "$bAppDir\dist\index.html",
        "$bAppDir\.git\HEAD",
        "$bAppDir\node_modules\tsx\dist\cli.mjs",
        "$bAppDir\node_modules\express\package.json",
        "$bAppDir\node_modules\mysql2\package.json"
    )
    foreach ($rp in $requiredPaths) {
        if (-not (Test-Path $rp)) {
            throw "[FAIL-CLOSED] P0-03/P1-02 Backup Verification: ชุดสำรองข้อมูลขาดไฟล์ที่จำเป็นต่อการกู้คืน '$rp'"
        }
    }

    $assets = Get-ChildItem -Path "$bAppDir\dist\assets" -File -ErrorAction SilentlyContinue
    if (-not $assets -or $assets.Count -eq 0) {
        throw "[FAIL-CLOSED] P0-03/P1-02 Backup Verification: ไม่พบ Frontend Assets ใน '$bAppDir\dist\assets'"
    }

    if ($manifest.packageJsonSha256) {
        $actualPkgHash = (Get-FileHash -Path "$bAppDir\package.json" -Algorithm SHA256).Hash.ToLower()
        if ($actualPkgHash -ne ([string]$manifest.packageJsonSha256).ToLower()) {
            throw "[FAIL-CLOSED] P0-03/P1-02 Backup Verification: SHA-256 ของ package.json ไม่ตรงกับ Manifest"
        }
    }

    Push-Location $bAppDir
    try {
        $bHead = (& git rev-parse --verify HEAD 2>$null)
        Assert-NativeExitCode "git rev-parse --verify HEAD on backup"
        if ($bHead.Trim().ToLower() -ne $expectedCommit.ToLower()) {
            throw "[FAIL-CLOSED] P0-03/P1-02 Backup Verification: Git Commit ใน Backup ($($bHead.Trim())) ไม่ตรงกับ Manifest ($expectedCommit)"
        }
    } finally {
        Pop-Location
    }

    # ตรวจสอบ Runtime TSX Import ของชุดสำรองข้อมูลด้วยบัญชีสิทธิ์ต่ำ
    Invoke-LowPrivilegeStep `
        -Mode "VERIFY_ONLY" `
        -WorkingDir $bAppDir `
        -NodeExe $NodeExe `
        -EnvFile "" `
        -ToolsPowerShellDir $ToolsPowerShellDir `
        -LogsDir $LogsDir `
        -LowPrivAccount $LowPrivAccount `
        -TaskName $TaskName

    return $expectedCommit
}

function Invoke-AutomaticAppRollback {
    param(
        [string]$VerifiedBackupDir,
        [string]$AppDir,
        [string]$ConfigDir,
        [string]$BackupRoot,
        [string]$ServiceName,
        [string]$InstallRoot,
        [string]$HostIp,
        [int]$Port,
        [string]$NodeRuntimeExe,
        [string]$ServiceAccount,
        [string]$BuilderAccount,
        [string]$BuilderTaskName,
        [string]$PreUpdateConfigHash
    )
    Write-Host ""
    Write-Host "============================================================================" -ForegroundColor Red
    Write-Host "  [AUTO-ROLLBACK] การอัปเดตล้มเหลว กำลังย้อนกลับ Application ไปยังชุดสำรองข้อมูลที่ตรวจสอบแล้ว..." -ForegroundColor Yellow
    Write-Host "  Backup Source : $VerifiedBackupDir" -ForegroundColor Yellow
    Write-Host "============================================================================" -ForegroundColor Red

    try {
        # 1. P0-03: ห้ามลบหรือแก้ไข Application ปัจจุบันก่อนตรวจสอบว่า Backup กู้คืนได้จริงครบถ้วน
        $toolsPsDir = "$InstallRoot\Tools\PowerShell"
        $logsDir    = "$InstallRoot\Logs"
        $expectedPrevCommit = Test-RestorableBackupCompleteness `
            -BackupDir $VerifiedBackupDir `
            -NodeExe $NodeRuntimeExe `
            -ToolsPowerShellDir $toolsPsDir `
            -LogsDir $logsDir `
            -LowPrivAccount $BuilderAccount `
            -TaskName $BuilderTaskName

        # 2. P0-03: ตรวจสอบผล Stop Service ก่อนแก้ไข Application
        Stop-TrustedProcurementServiceAndVerify -ServiceName $ServiceName -Port $Port

        # 3. P0-03: เก็บ Failed Application ไว้สำหรับตรวจสอบย้อนหลัง (Forensics) ห้ามลบทิ้งก่อนเก็บ
        $failedAppsRoot = "$BackupRoot\FailedApps"
        if (-not (Test-Path $failedAppsRoot)) {
            New-Item -ItemType Directory -Path $failedAppsRoot -Force | Out-Null
        }
        & icacls.exe $failedAppsRoot /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" /grant:r "Administrators:(OI)(CI)F" /grant:r "*S-1-5-32-544:(OI)(CI)F" | Out-Null
        Assert-NativeExitCode "icacls.exe protection on $failedAppsRoot"

        $failedStamp = Get-Date -Format "yyyyMMdd_HHmmss"
        $failedAppArchiveDir = "$failedAppsRoot\FailedApp_${failedStamp}"
        if (Test-Path $AppDir) {
            Move-Item -Path $AppDir -Destination $failedAppArchiveDir -Force
            Write-Host "      [P0-03] เก็บ Failed Application ไว้สำหรับตรวจสอบที่: $failedAppArchiveDir" -ForegroundColor Yellow
        }

        # 4. คืนค่าเฉพาะไฟล์ Application จาก Backup ที่ตรวจสอบแล้ว
        New-Item -ItemType Directory -Path $AppDir -Force | Out-Null
        Copy-Item -Path "$VerifiedBackupDir\App\*" -Destination $AppDir -Exclude @(".env", ".env.*") -Recurse -Force
        if ((Test-Path "$VerifiedBackupDir\App\.git") -and -not (Test-Path "$AppDir\.git")) {
            Copy-Item -Path "$VerifiedBackupDir\App\.git" -Destination "$AppDir\.git" -Recurse -Force
        }
        if (Test-Path "$AppDir\.env") {
            Remove-Item -Path "$AppDir\.env" -Force -ErrorAction SilentlyContinue
        }

        # 5. P0-02: ห้ามนำ .env.production เก่ากลับมาทับ Config ปัจจุบันโดยเด็ดขาด!
        # ตรวจสอบว่า Config ปัจจุบันยังคงเหมือนเดิม 100% และปรับเฉพาะ release_metadata.json
        $currentEnvInfo = Read-SafeDbTargetInfo -ConfigDir $ConfigDir
        if ($PreUpdateConfigHash -and $currentEnvInfo.EnvFile) {
            $postConfigHash = (Get-FileHash -Path $currentEnvInfo.EnvFile -Algorithm SHA256).Hash.ToLower()
            if ($postConfigHash -ne $PreUpdateConfigHash) {
                throw "[FAIL-CLOSED] P0-02 Violation: ตรวจพบการเปลี่ยนแปลงไฟล์ Config ปัจจุบัน ($($currentEnvInfo.EnvFile))"
            }
        }

        $shortPrev = if ($expectedPrevCommit.Length -ge 7) { $expectedPrevCommit.Substring(0, 7) } else { $expectedPrevCommit }
        $rollbackMeta = [ordered]@{
            deployedAt     = (Get-Date).ToString("o")
            gitCommit      = $expectedPrevCommit
            shortCommit    = $shortPrev
            buildVersion   = "2.0.0-${shortPrev}"
            serviceName    = $ServiceName
            port           = $Port
            databaseTarget = $currentEnvInfo.DbName
            rolledBackFrom = $failedAppArchiveDir
        } | ConvertTo-Json -Depth 4
        Set-Content -Path "$AppDir\release_metadata.json" -Value $rollbackMeta -Encoding UTF8

        # 6. P0-03: ตรวจสอบ Git Commit, Dependencies, Frontend Assets และ TSX Runtime Import หลังกู้คืน
        Push-Location $AppDir
        try {
            $restoredHead = (& git rev-parse --verify HEAD).Trim()
            Assert-NativeExitCode "git rev-parse --verify HEAD after auto-rollback"
            if ($restoredHead.ToLower() -ne $expectedPrevCommit.ToLower()) {
                throw "[FAIL-CLOSED] Restored Git HEAD ($restoredHead) ไม่ตรงกับ Commit ของ Backup ($expectedPrevCommit)"
            }
        } finally {
            Pop-Location
        }

        if (-not (Test-Path "$AppDir\dist\index.html") -or -not (Test-Path "$AppDir\node_modules\tsx\dist\cli.mjs")) {
            throw "[FAIL-CLOSED] ไฟล์ dist\index.html หรือ node_modules\tsx หายไปหลัง Auto-Rollback"
        }

        Invoke-LowPrivilegeStep `
            -Mode "VERIFY_ONLY" `
            -WorkingDir $AppDir `
            -NodeExe $NodeRuntimeExe `
            -EnvFile $currentEnvInfo.EnvFile `
            -ToolsPowerShellDir $toolsPsDir `
            -LogsDir $logsDir `
            -LowPrivAccount $BuilderAccount `
            -TaskName $BuilderTaskName

        # 7. P0-03: ตรวจสอบ ACL, Start Service และ HTTPS Health Check หลัง Rollback
        & icacls.exe $AppDir /grant "${ServiceAccount}:(OI)(CI)RX" | Out-Null
        Assert-NativeExitCode "icacls.exe RX grant on $AppDir after auto-rollback"

        Start-TrustedProcurementService -ServiceName $ServiceName -Port $Port
        Start-Sleep -Seconds 4

        Test-TrustedHttpsHealthAndCommit -HostIp $HostIp -Port $Port -ServiceName $ServiceName -ExpectedCommit $shortPrev

        Write-Host "=== [AUTO-ROLLBACK VERIFIED] ย้อนกลับ Application ไปยัง Commit '$expectedPrevCommit' สำเร็จ (เก็บ Failed App ไว้ที่ '$failedAppArchiveDir', รักษา Config และฐานข้อมูลเดิม 100%) ===" -ForegroundColor Green
        return $true
    } catch {
        Write-Host "[FATAL] Automatic Application Rollback ล้มเหลว: $($_.Exception.Message)" -ForegroundColor Red
        return $false
    }
}

$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
if ($identity.IsSystem -or ($identity.User.Value -eq "S-1-5-18") -or ($identity.Name -eq "NT AUTHORITY\SYSTEM")) {
    throw "[FAIL-CLOSED] P0-01 Violation: ห้ามรัน Update.ps1 ด้วยสิทธิ์ NT AUTHORITY\SYSTEM"
}

$appDir         = "$InstallRoot\App"
$configDir      = "$InstallRoot\Config"
$serviceDir     = "$InstallRoot\Service"
$logDir         = "$InstallRoot\Logs"
$toolsPsDir     = "$InstallRoot\Tools\PowerShell"

if (-not (Test-Path $configDir))  { New-Item -ItemType Directory -Path $configDir -Force | Out-Null }
if (-not (Test-Path $logDir))     { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
if (-not (Test-Path $toolsPsDir)) { New-Item -ItemType Directory -Path $toolsPsDir -Force | Out-Null }

if (-not (Test-Path $NodeRuntimeExe)) {
    throw "[FAIL-CLOSED] ไม่พบ Pinned Node.js Runtime ที่ '$NodeRuntimeExe'"
}
$env:PATH = "$(Split-Path -Parent $NodeRuntimeExe);$env:PATH"
$nodeVer = (& $NodeRuntimeExe -v).Trim()
Assert-NativeExitCode "Pinned Node.js version check"

# กรณีระบุ -CheckOnly ให้เรียก Check.ps1 แบบ Read-Only แล้วจบการทำงานทันที
if ($CheckOnly) {
    $checkScript = Join-Path $PSScriptRoot "Check.ps1"
    & $checkScript -ServiceName $ServiceName -InstallRoot $InstallRoot -BackupRoot $BackupRoot -HostIp $HostIp -Port $Port -NodeRuntimeExe $NodeRuntimeExe -RunOfflineDbAudit
    exit $LASTEXITCODE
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
            operation = "UPDATE"
            service   = $ServiceName
            pid       = $PID
            user      = $identity.Name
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

    # 1. ตรวจสอบข้อมูลฐานข้อมูลเป้าหมาย (TEST / PRODUCTION) และบันทึก SHA-256 ของ Config ปัจจุบัน (P0-02)
    $dbInfo = Read-SafeDbTargetInfo -ConfigDir $configDir
    if (-not $dbInfo.EnvFile -or -not (Test-Path $dbInfo.EnvFile)) {
        throw "[FAIL-CLOSED] ไม่พบไฟล์ตั้งค่าระบบที่ $configDir\.env.production หรือ $configDir\.env"
    }
    $preUpdateConfigHash = (Get-FileHash -Path $dbInfo.EnvFile -Algorithm SHA256).Hash.ToLower()

    $driveLetter = ($InstallRoot -split ":")[0]
    $disk = Get-PSDrive -Name $driveLetter -ErrorAction SilentlyContinue
    if ($disk) {
        $freeGb = [math]::Round($disk.Free / 1GB, 2)
        if ($freeGb -lt 2) {
            throw "[FAIL-CLOSED] พื้นที่ว่างในไดรฟ์ ${driveLetter}: เหลือเพียง ${freeGb} GB (ต้องการอย่างน้อย 2 GB)"
        }
    }

    if (-not (Test-Path "$appDir\.git")) {
        throw "[FAIL-CLOSED] ไม่พบ Git Repository ที่ '$appDir\.git' กรุณาตรวจสอบโครงสร้างโฟลเดอร์ App"
    }

    Write-Host "============================================================================" -ForegroundColor Cyan
    Write-Host "  [SAM-DEV V1.3] อัปเดตระบบทะเบียนคุมพัสดุ (In-Place Approved Commit Update)" -ForegroundColor Cyan
    Write-Host "  App Directory   : $appDir" -ForegroundColor Cyan
    Write-Host "  Pinned Runtime  : $NodeRuntimeExe ($nodeVer)" -ForegroundColor Cyan
    Write-Host "  Database Target : $($dbInfo.DbName) @ $($dbInfo.DbHost) [$($dbInfo.Mode)] (รักษาค่าเดิม ไม่เปลี่ยนอัตโนมัติ)" -ForegroundColor Yellow
    Write-Host "============================================================================" -ForegroundColor Cyan

    # 2. ตรวจสอบ Git Working Tree, Remote URL และ Fetch Commit ล่าสุด
    $currentCommit = ""
    $resolvedTargetCommit = ""
    Push-Location $appDir
    try {
        $dirty = & git status --porcelain
        Assert-NativeExitCode "git status --porcelain"
        if ($dirty) {
            throw "[FAIL-CLOSED] ตรวจพบไฟล์ที่ถูกแก้ไขค้างไว้ใน '$appDir':`n$dirty`nระบบหยุดทำงานทันทีเพื่อปกป้องไฟล์ในเครื่อง (ห้ามบังคับรีเซ็ต Working Tree)"
        }

        $remoteUrl = (& git remote get-url origin).Trim()
        Assert-NativeExitCode "git remote get-url origin"
        if ($AllowedRepoUrl -and ($remoteUrl -replace '\.git$','') -ne ($AllowedRepoUrl -replace '\.git$','')) {
            throw "[FAIL-CLOSED] Git Remote Origin ('$remoteUrl') ไม่ตรงกับ Repository ที่อนุญาต ('$AllowedRepoUrl')"
        }

        $currentCommit = (& git rev-parse HEAD).Trim()
        Assert-NativeExitCode "git rev-parse HEAD"

        Write-Host "[1/8] กำลังดึงข้อมูล Commit ล่าสุดจาก GitHub ($remoteUrl)..." -ForegroundColor Cyan
        & git fetch origin --prune
        Assert-NativeExitCode "git fetch origin"

        $remoteMainCommit = (& git rev-parse origin/main 2>$null)
        if ($LASTEXITCODE -ne 0 -or -not $remoteMainCommit) {
            $remoteMainCommit = (& git rev-parse FETCH_HEAD).Trim()
        } else {
            $remoteMainCommit = $remoteMainCommit.Trim()
        }

        Write-Host ""
        Write-Host "ข้อมูลเวอร์ชัน (Commit Summary):" -ForegroundColor Cyan
        Write-Host "  - Current Commit (ที่รันอยู่ปัจจุบัน) : $currentCommit" -ForegroundColor White
        Write-Host "  - Latest on origin/main             : $remoteMainCommit" -ForegroundColor Yellow
        Write-Host ""
        Write-Host "รายการเปลี่ยนแปลงล่าสุดบน origin/main (5 รายการล่าสุด):" -ForegroundColor Cyan
        $recentLogs = & git log --oneline -n 5 origin/main 2>$null
        if ($recentLogs) {
            foreach ($l in $recentLogs) { Write-Host "    $l" -ForegroundColor Gray }
        }
        Write-Host ""

        # 3. ให้ผู้ดูแลระบบระบุและยืนยัน Approved Commit (ห้ามอนุมัติ main / latest โดยอัตโนมัติ)
        $requestedCommitInput = $TargetCommit.Trim()
        if (-not $requestedCommitInput) {
            if ($Force) {
                throw "[FAIL-CLOSED] โหมด -Force ต้องระบุ -TargetCommit <ApprovedCommitSHA> อย่างชัดเจน (ห้ามใช้ main/latest อัตโนมัติ)"
            }
            $requestedCommitInput = (Read-Host "กรุณาระบุ Approved Commit SHA (7-40 ตัวอักษร Hex ที่ผ่านการตรวจแล้ว ห้ามพิมพ์ main หรือ latest)").Trim()
        }

        if ($requestedCommitInput -notmatch '^[0-9a-fA-F]{7,40}$') {
            throw "[FAIL-CLOSED] รหัส Commit '$requestedCommitInput' ไม่ถูกต้อง! ต้องระบุเป็นเลขฐานสิบหก (Hex Commit SHA 7-40 ตัวอักษร) ห้ามใช้ชื่อ Branch เช่น main หรือ latest โดยตรง"
        }

        $resolvedTargetCommit = (& git rev-parse "$requestedCommitInput^{commit}" 2>$null)
        if ($LASTEXITCODE -ne 0 -or -not $resolvedTargetCommit) {
            throw "[FAIL-CLOSED] ไม่พบ Commit '$requestedCommitInput' ใน Repository ที่กำหนด"
        }
        $resolvedTargetCommit = $resolvedTargetCommit.Trim()

        $commitSubject = (& git show -s --format="%h - %s (%ci by %an)" $resolvedTargetCommit).Trim()
        Write-Host "  - Target Approved Commit ที่เลือก  : $resolvedTargetCommit" -ForegroundColor Green
        Write-Host "  - รายละเอียด Commit                : $commitSubject" -ForegroundColor Green

        if ($DryRun) {
            Write-Host "=== [DRY-RUN COMPLETE] ตรวจสอบ Git Repository และ Target Commit ($resolvedTargetCommit) ผ่านแล้ว (ไม่มีการแก้ไขระบบ) ===" -ForegroundColor Green
            exit 0
        }

        if (-not $Force) {
            Write-Host ""
            Write-Host "คำเตือนก่อนเริ่มอัปเดต (Pre-Update Confirmation):" -ForegroundColor Yellow
            Write-Host "  1. ระบบจะสำรองข้อมูล Application, Git, Config และ Dependencies พร้อมตรวจสอบก่อนหยุดบริการ"
            Write-Host "  2. ขั้นตอน npm ci --ignore-scripts / lint / build จะรันด้วยบัญชีสิทธิ์ต่ำ ($BuilderAccount)"
            Write-Host "  3. บริการ '$ServiceName' จะหยุดชั่วคราวระหว่าง In-Place Update (ไม่กระทบ Sam_Att)"
            Write-Host "  4. ฐานข้อมูลเป้าหมาย '$($dbInfo.DbName)' [$($dbInfo.Mode)] และ Config ปัจจุบันจะถูกรักษาไว้ 100%"
            $confirm = Read-Host "ยืนยันการอัปเดตจาก '$($currentCommit.Substring(0,7))' ไปยัง Approved Commit '$($resolvedTargetCommit.Substring(0,7))' หรือไม่? พิมพ์ YES เพื่อยืนยัน"
            if ($confirm.Trim().ToUpper() -ne "YES") {
                Write-Host "[ยกเลิก / CANCELLED] ผู้ดูแลระบบยกเลิกการอัปเดตระบบ" -ForegroundColor Yellow
                exit 1
            }
        }
    } finally {
        Pop-Location
    }

    # 4. P1-02 & P0-04: สำรองข้อมูลผ่าน Backup.ps1 (ส่ง -ParentLockOwnerId เพื่อไม่ให้เกิด Deadlock)
    #    และตรวจสอบความสมบูรณ์ของ Backup ก่อนหยุดบริการ (P0-03)
    Write-Host "[2/8] กำลังสำรองข้อมูลและตรวจสอบความสมบูรณ์ของชุดสำรองข้อมูลก่อนหยุดบริการ..." -ForegroundColor Cyan
    $backupScript = Join-Path $PSScriptRoot "Backup.ps1"
    if (-not (Test-Path $backupScript)) {
        throw "[FAIL-CLOSED] ไม่พบสคริปต์ '$backupScript' สำหรับสำรองข้อมูลก่อนอัปเดต"
    }
    $backupOutput = & $backupScript `
        -ServiceName $ServiceName `
        -InstallRoot $InstallRoot `
        -BackupRoot $BackupRoot `
        -Port $Port `
        -NodeRuntimeExe $NodeRuntimeExe `
        -ParentLockOwnerId $lockOwnerId `
        -PassThruPath
    Assert-NativeExitCode "Pre-Update Backup.ps1"

    $verifiedBackupDir = ($backupOutput | Select-Object -Last 1).ToString().Trim()
    $verifiedBackupCommit = Test-RestorableBackupCompleteness `
        -BackupDir $verifiedBackupDir `
        -NodeExe $NodeRuntimeExe `
        -ToolsPowerShellDir $toolsPsDir `
        -LogsDir $logDir `
        -LowPrivAccount $BuilderAccount `
        -TaskName $BuilderTaskName
    Write-Host "      [PASS] สำรองข้อมูลและตรวจสอบว่ากู้คืนได้จริงเรียบร้อยแล้วก่อนหยุดบริการ (Commit: $verifiedBackupCommit, Path: $verifiedBackupDir)" -ForegroundColor Green

    # 5. เริ่มกระบวนการ In-Place Update พร้อมกลไก Safe Automatic Application Rollback (P0-01, P0-02, P0-03)
    try {
        # 5.1 P0-03: หยุดเฉพาะบริการ ProcurementStandalone และตรวจสอบผลว่า Stopped จริงและ Port 4102 ว่างแล้ว
        Write-Host "[3/8] กำลังหยุดบริการ '$ServiceName' ชั่วคราวและตรวจสอบสถานะ..." -ForegroundColor Cyan
        Stop-TrustedProcurementServiceAndVerify -ServiceName $ServiceName -Port $Port

        # 5.2 Checkout ไปยัง Approved Commit แบบ Detached HEAD (In-Place Update) และตรวจสอบ SHA จริง
        Write-Host "[4/8] กำลังสลับโค้ดไปยัง Approved Commit ($resolvedTargetCommit) แบบ In-Place..." -ForegroundColor Cyan
        Push-Location $appDir
        try {
            & git checkout --detach $resolvedTargetCommit
            Assert-NativeExitCode "git checkout --detach $resolvedTargetCommit"

            $actualHead = (& git rev-parse HEAD).Trim()
            Assert-NativeExitCode "git rev-parse HEAD after checkout"
            if ($actualHead.ToLower() -ne $resolvedTargetCommit.ToLower()) {
                throw "[FAIL-CLOSED] HEAD Commit หลัง Checkout ($actualHead) ไม่ตรงกับ Approved Commit ($resolvedTargetCommit)"
            }
            Write-Host "      [PASS] ตรวจสอบ Git HEAD ตรงกับ Approved Commit: $actualHead" -ForegroundColor Green
        } finally {
            Pop-Location
        }

        # 5.3 P0-01: ติดตั้ง Dependencies จาก Lockfile (npm ci --ignore-scripts), Lint, Build,
        #     ตรวจ Runtime TSX Import และ Read-Only DB Schema Audit ภายใต้บัญชีสิทธิ์ต่ำ ($BuilderAccount)
        Write-Host "[5/8] กำลังติดตั้ง Dependencies, Build และตรวจ TSX/DB Audit ด้วยบัญชีสิทธิ์ต่ำ ($BuilderAccount)..." -ForegroundColor Cyan
        Invoke-LowPrivilegeStep `
            -Mode "BUILD_AND_VERIFY" `
            -WorkingDir $appDir `
            -NodeExe $NodeRuntimeExe `
            -EnvFile $dbInfo.EnvFile `
            -ToolsPowerShellDir $toolsPsDir `
            -LogsDir $logDir `
            -LowPrivAccount $BuilderAccount `
            -TaskName $BuilderTaskName

        if (-not (Test-Path "$appDir\dist\index.html")) {
            throw "[FAIL-CLOSED] ไม่พบไฟล์ '$appDir\dist\index.html' หลังการ Build"
        }
        $assets = Get-ChildItem -Path "$appDir\dist\assets" -File -ErrorAction SilentlyContinue
        if (-not $assets -or $assets.Count -eq 0) {
            throw "[FAIL-CLOSED] ไม่พบไฟล์ JS/CSS Bundles ใน '$appDir\dist\assets'"
        }

        # 5.4 P0-02: รักษา Config\.env.production เดิม 100%, ห้ามมี .env ใน App\ และอัปเดตเฉพาะ release_metadata.json
        Write-Host "[6/8] กำลังตรวจสอบความสมบูรณ์ของ Config, อัปเดต release_metadata.json และตั้งค่า NTFS ACL..." -ForegroundColor Cyan
        if (Test-Path "$appDir\.env") {
            Remove-Item -Path "$appDir\.env" -Force -ErrorAction SilentlyContinue
        }
        $currentConfigHash = (Get-FileHash -Path $dbInfo.EnvFile -Algorithm SHA256).Hash.ToLower()
        if ($currentConfigHash -ne $preUpdateConfigHash) {
            throw "[FAIL-CLOSED] P0-02 Violation: ไฟล์ Config ปัจจุบัน ($($dbInfo.EnvFile)) ถูกเปลี่ยนแปลงระหว่างการอัปเดต"
        }

        $shortTarget = $resolvedTargetCommit.Substring(0, 7)
        $releaseMeta = [ordered]@{
            deployedAt     = (Get-Date).ToString("o")
            gitCommit      = $resolvedTargetCommit
            shortCommit    = $shortTarget
            previousCommit = $currentCommit
            buildVersion   = "2.0.0-${shortTarget}"
            nodeVersion    = $nodeVer
            serviceName    = $ServiceName
            port           = $Port
            databaseTarget = $dbInfo.DbName
        } | ConvertTo-Json -Depth 4
        Set-Content -Path "$appDir\release_metadata.json" -Value $releaseMeta -Encoding UTF8

        # ตรวจสอบและให้สิทธิ์ Read & Execute แก่ Service Account (LocalService) บนโฟลเดอร์ App
        & icacls.exe $appDir /grant "${ServiceAccount}:(OI)(CI)RX" | Out-Null
        Assert-NativeExitCode "icacls.exe RX grant on $appDir"

        # 5.5 เริ่มบริการ ProcurementStandalone
        Write-Host "[7/8] กำลังเริ่มต้นบริการ '$ServiceName'..." -ForegroundColor Cyan
        Start-TrustedProcurementService -ServiceName $ServiceName -Port $Port
        Start-Sleep -Seconds 4

        # 5.6 ตรวจสอบ HTTPS Health Check และ Running Commit จริง
        Write-Host "[8/8] กำลังตรวจสอบ HTTPS Health Check และ Running Commit จริง ($shortTarget)..." -ForegroundColor Cyan
        Test-TrustedHttpsHealthAndCommit -HostIp $HostIp -Port $Port -ServiceName $ServiceName -ExpectedCommit $shortTarget

        Write-Host ""
        Write-Host "=== [UPDATE SUCCESS] อัปเดตระบบไปยัง Commit '$resolvedTargetCommit' สำเร็จ และผ่านการตรวจสอบครบทุกขั้นตอน ===" -ForegroundColor Green
        exit 0
    } catch {
        Write-Host ""
        Write-Host "[ERROR] เกิดข้อผิดพลาดระหว่างการอัปเดต: $($_.Exception.Message)" -ForegroundColor Red
        $rbOk = Invoke-AutomaticAppRollback `
            -VerifiedBackupDir $verifiedBackupDir `
            -AppDir $appDir `
            -ConfigDir $configDir `
            -BackupRoot $BackupRoot `
            -ServiceName $ServiceName `
            -InstallRoot $InstallRoot `
            -HostIp $HostIp `
            -Port $Port `
            -NodeRuntimeExe $NodeRuntimeExe `
            -ServiceAccount $ServiceAccount `
            -BuilderAccount $BuilderAccount `
            -BuilderTaskName $BuilderTaskName `
            -PreUpdateConfigHash $preUpdateConfigHash
        if (-not $rbOk) {
            exit 2
        }
        exit 1
    }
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
