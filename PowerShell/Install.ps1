# =============================================================================
# Samchuk Hospital Procurement Standalone — Easy Deployment Kit (SAM-DEV V1.3)
# File: PowerShell/Install.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23:4102)
# Database: MariaDB 10.11 (10.1.0.201:3306)
# =============================================================================
#
# มาตรฐาน SAM-DEV V1.3 (First Installation & Safe Rerun — P0-01, P0-02, P0-04, P1-01):
#   1. P0-04 Operation Lock: ป้องกันการทำงานซ้อนกันด้วย Exclusive Operation Lock
#      (deployment-operation.lock) ที่ระบุ ownerId และปล่อย Lock ได้เฉพาะเจ้าของ Lock เท่านั้น
#      หากพบ Lock ค้าง จะแจ้งข้อมูลเจ้าของ Lock ให้ผู้ดูแลทราบโดยไม่ลบ Lock อัตโนมัติ
#   2. P0-01 Privilege Separation:
#      - แยกขั้นตอน npm ci --ignore-scripts, npm run lint, npm run build และการตรวจสอบ
#        Runtime TSX Import / DB Schema Audit ให้ทำงานภายใต้บัญชีสิทธิ์ต่ำ ($BuilderAccount, /RL LIMITED)
#      - ห้าม npm ci, lint, build และ dependency scripts ทำงานด้วยสิทธิ์ Administrator หรือ SYSTEM
#      - ใช้สิทธิ์สูงเฉพาะขั้นตอนจัดการ Windows Service, NTFS ACL และ Activation เท่านั้น
#      - ห้ามเรียกใช้สคริปต์ PowerShell จากโฟลเดอร์ Application ($InstallRoot\App) ด้วยสิทธิ์สูงโดยอัตโนมัติ
#   3. P0-02 Preserve Production Config:
#      - รองรับการรันซ้ำอย่างปลอดภัย (Safe Rerun) โดยห้ามเขียนทับ Config\.env.production,
#        ใบรับรอง HTTPS หรือเปลี่ยน Database Target / Safety Flags เดิมโดยเด็ดขาด
#   4. P1-01 Folder Organization:
#      - ใช้โฟลเดอร์เอกสารกลาง docs/ เพียงโฟลเดอร์เดียว และติดตั้งชุดเครื่องมือที่ผ่านการอนุมัติไว้ที่
#        D:\WebApps\Procurement\Tools\ (BAT\, PowerShell\, docs\) พร้อมจำกัดสิทธิ์ NTFS ACL
# =============================================================================

param(
    [string]$TargetCommit        = "",
    [switch]$Force,
    [string]$ServiceName         = "ProcurementStandalone",
    [string]$InstallRoot         = "D:\WebApps\Procurement",
    [string]$BackupRoot          = "D:\Backups\Procurement",
    [string]$StagingRoot         = "D:\Deployments\Procurement",
    [string]$HostIp              = "10.2.0.23",
    [int]$Port                   = 4102,
    [string]$NodeRuntimeExe      = "D:\WebApps\Procurement\Runtime\node-v22.23.5-win-x64\node.exe",
    [string]$ServiceAccount      = "NT AUTHORITY\LocalService",
    [string]$BuilderAccount      = "NT AUTHORITY\NetworkService",
    [string]$BuilderTaskName     = "ProcurementStandaloneLowPrivBuilder",
    [string]$WinSwSource         = "D:\Installers\WinSW-x64.exe"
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

function Test-TrustedHttpsCertificate {
    param(
        [string]$CertPath,
        [string]$KeyPath,
        [string]$ExpectedIp = "10.2.0.23"
    )
    if (-not (Test-Path $CertPath)) {
        throw "[FAIL-CLOSED] ไม่พบไฟล์ใบรับรอง HTTPS ที่ '$CertPath'"
    }
    if (-not (Test-Path $KeyPath)) {
        throw "[FAIL-CLOSED] ไม่พบไฟล์ Private Key ที่ '$KeyPath'"
    }
    $cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($CertPath)
    $now = Get-Date
    if ($now -lt $cert.NotBefore -or $now -gt $cert.NotAfter) {
        throw "[FAIL-CLOSED] ใบรับรอง HTTPS ไม่อยู่ในช่วงเวลาที่ใช้งานได้ ($($cert.NotBefore) - $($cert.NotAfter))"
    }
    $sanExt = $cert.Extensions | Where-Object { $_.Oid.Value -eq "2.5.29.17" }
    $sanText = if ($sanExt) { $sanExt.Format($false) } else { "" }
    if ($cert.Subject -notmatch [regex]::Escape($ExpectedIp) -and $sanText -notmatch [regex]::Escape($ExpectedIp)) {
        Write-Host "      [WARN] ใบรับรอง HTTPS ไม่มี IP $ExpectedIp ใน Subject/SAN" -ForegroundColor Yellow
    }
}

function Invoke-LowPrivilegeBuildAndVerify {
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
            & $npmCmd ci --ignore-scripts --no-audit --no-fund
            Assert-NativeExitCode "Low-Privilege npm ci --ignore-scripts"

            & $npmCmd run lint
            Assert-NativeExitCode "Low-Privilege npm run lint"

            & $npmCmd run build
            Assert-NativeExitCode "Low-Privilege npm run build"

            $smokeOut = & $NodeExe --import tsx -e "console.log('INSTALL_RUNTIME_IMPORT_PASS')"
            Assert-NativeExitCode "Low-Privilege Runtime TSX Import"
            if (($smokeOut -join " ") -notmatch "INSTALL_RUNTIME_IMPORT_PASS") {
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
            $env:NPM_CONFIG_IGNORE_SCRIPTS = $prevIgnore
            Pop-Location
        }
        return
    }

    # กรณีโปรเซสหลักถือสิทธิ์สูง (Administrator): ห้ามรัน npm ci / lint / build ในโปรเซสนี้โดยเด็ดขาด!
    # ต้องแยกไปรันใน Scheduled Task ระดับสิทธิ์ต่ำ (/RL LIMITED) ภายใต้บัญชี $LowPrivAccount
    Write-Host "      [P0-01] แยกขั้นตอน Build (npm ci --ignore-scripts / lint / build / tsx check) ไปรันภายใต้บัญชีสิทธิ์ต่ำ '$LowPrivAccount' (/RL LIMITED)..." -ForegroundColor Cyan

    $runId = [guid]::NewGuid().ToString("N")
    $workerScriptPath = Join-Path $ToolsPowerShellDir "Invoke-LowPrivBuildWorker-$runId.ps1"
    $resultFilePath   = Join-Path $LogsDir "lowpriv-build-result-$runId.json"
    $npmCacheDir      = Join-Path $LogsDir "npm-cache-lowpriv"

    if (-not (Test-Path $ToolsPowerShellDir)) { New-Item -ItemType Directory -Path $ToolsPowerShellDir -Force | Out-Null }
    if (-not (Test-Path $LogsDir))            { New-Item -ItemType Directory -Path $LogsDir -Force | Out-Null }
    if (-not (Test-Path $npmCacheDir))        { New-Item -ItemType Directory -Path $npmCacheDir -Force | Out-Null }

    $workerCode = @'
param(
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
        & $npmBin ci --ignore-scripts --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw "npm ci --ignore-scripts failed with exit code $LASTEXITCODE" }

        & $npmBin run lint
        if ($LASTEXITCODE -ne 0) { throw "npm run lint failed with exit code $LASTEXITCODE" }

        & $npmBin run build
        if ($LASTEXITCODE -ne 0) { throw "npm run build failed with exit code $LASTEXITCODE" }

        if (-not (Test-Path "$WorkingDir\dist\index.html")) {
            throw "dist\index.html missing after build"
        }

        $smokeOut = & $NodeExe --import tsx -e "console.log('INSTALL_RUNTIME_IMPORT_PASS')"
        if ($LASTEXITCODE -ne 0 -or (($smokeOut -join " ") -notmatch "INSTALL_RUNTIME_IMPORT_PASS")) {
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

    Write-WorkerResult -Status "SUCCESS" -ExitCode 0 -Message "Low-privilege build and verification passed"
    exit 0
} catch {
    Write-WorkerResult -Status "FAILED" -ExitCode 1 -Message $_.Exception.Message
    exit 1
}
'@

    Set-Content -Path $workerScriptPath -Value $workerCode -Encoding UTF8

    # จำกัดสิทธิ์ Worker Script ให้แก้ไขได้เฉพาะ SYSTEM และ Administrators ส่วน $LowPrivAccount อ่าน/รันได้เท่านั้น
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

    # ให้สิทธิ์ Modify ชั่วคราวบน $WorkingDir เฉพาะช่วง Build แล้วถอนออกใน finally
    & icacls.exe $WorkingDir /grant "${LowPrivAccount}:(OI)(CI)M" | Out-Null
    Assert-NativeExitCode "icacls.exe temporary Modify grant on $WorkingDir for $LowPrivAccount"

    try {
        $taskCmd = "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$workerScriptPath`" -WorkingDir `"$WorkingDir`" -NodeExe `"$NodeExe`" -EnvFile `"$EnvFile`" -ResultFile `"$resultFilePath`" -NpmCacheDir `"$npmCacheDir`" -RunId `"$runId`""
        & schtasks.exe /Create /TN $TaskName /TR $taskCmd /SC ONCE /ST 00:00 /SD 01/01/2099 /RU "$LowPrivAccount" /RL LIMITED /F | Out-Null
        Assert-NativeExitCode "schtasks.exe /Create $TaskName (/RL LIMITED)"

        & schtasks.exe /Run /TN $TaskName | Out-Null
        Assert-NativeExitCode "schtasks.exe /Run $TaskName"

        $deadline = (Get-Date).AddMinutes(15)
        while ((Get-Date) -lt $deadline) {
            if (Test-Path $resultFilePath) {
                break
            }
            Start-Sleep -Seconds 2
        }

        if (-not (Test-Path $resultFilePath)) {
            throw "[FAIL-CLOSED] P0-01 Low-Privilege Build Worker หมดเวลาหรือไม่ได้สร้างไฟล์ผลลัพธ์ '$resultFilePath'"
        }

        $resObj = Get-Content -Path $resultFilePath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($resObj.runId -ne $runId -or $resObj.status -ne "SUCCESS" -or [int]$resObj.exitCode -ne 0) {
            throw "[FAIL-CLOSED] P0-01 Low-Privilege Build Worker ล้มเหลว (Account=$($resObj.account)): $($resObj.message)"
        }
        Write-Host "      [PASS] Build & Audit เสร็จสมบูรณ์ภายใต้บัญชีสิทธิ์ต่ำ '$($resObj.account)'" -ForegroundColor Green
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

function Register-And-HardenWindowsService {
    param(
        [string]$ServiceName,
        [string]$InstallRoot,
        [string]$BackupRoot,
        [int]$Port,
        [string]$ServiceAccount,
        [string]$NodeRuntimeExe,
        [string]$WinSwSource,
        [string]$KitRootDir
    )
    $serviceDir = "$InstallRoot\Service"
    $serviceExe = "$serviceDir\$ServiceName.exe"
    $serviceXml = "$serviceDir\$ServiceName.xml"

    if (-not (Test-Path $serviceExe)) {
        if (Test-Path $WinSwSource) {
            Copy-Item -Path $WinSwSource -Destination $serviceExe -Force
        } else {
            throw "[FAIL-CLOSED] ไม่พบไฟล์ WinSW ที่ '$serviceExe' หรือ '$WinSwSource'"
        }
    }

    $xmlTemplatePath = if (Test-Path "$KitRootDir\service\ProcurementStandalone.xml") {
        "$KitRootDir\service\ProcurementStandalone.xml"
    } elseif (Test-Path "$InstallRoot\App\service\ProcurementStandalone.xml") {
        "$InstallRoot\App\service\ProcurementStandalone.xml"
    } else { "" }

    if (-not $xmlTemplatePath) {
        throw "[FAIL-CLOSED] ไม่พบไฟล์แม่แบบ WinSW XML (ProcurementStandalone.xml)"
    }

    $xmlContent = Get-Content -Path $xmlTemplatePath -Raw -Encoding UTF8
    $xmlContent = $xmlContent -replace '<id>.*?</id>', "<id>$ServiceName</id>"
    $xmlContent = $xmlContent -replace '<executable>.*?</executable>', "<executable>$NodeRuntimeExe</executable>"
    $xmlContent = $xmlContent -replace '<workingdirectory>.*?</workingdirectory>', "<workingdirectory>$InstallRoot\App</workingdirectory>"
    $xmlContent = $xmlContent -replace '<logpath>.*?</logpath>', "<logpath>$InstallRoot\Logs\Service</logpath>"
    $xmlContent = $xmlContent -replace '<env name="PORT" value=".*?"\s*/>', "<env name=`"PORT`" value=`"$Port`" />"
    $xmlContent = $xmlContent -replace '<env name="PROCUREMENT_ENV_FILE" value=".*?"\s*/>', "<env name=`"PROCUREMENT_ENV_FILE`" value=`"$InstallRoot\Config\.env.production`" />"
    Set-Content -Path $serviceXml -Value $xmlContent -Encoding UTF8

    foreach ($sensitiveDir in @("$InstallRoot\Config", "$InstallRoot\Certs")) {
        & icacls.exe $sensitiveDir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" /grant:r "Administrators:(OI)(CI)F" /grant:r "*S-1-5-32-544:(OI)(CI)F" /grant:r "${ServiceAccount}:(OI)(CI)R" | Out-Null
        Assert-NativeExitCode "icacls.exe Read-Only hardening on $sensitiveDir"
    }

    foreach ($rxDir in @("$InstallRoot\App", "$InstallRoot\Service", "$InstallRoot\Runtime")) {
        & icacls.exe $rxDir /grant "${ServiceAccount}:(OI)(CI)RX" | Out-Null
        Assert-NativeExitCode "icacls.exe RX grant on $rxDir"
    }

    foreach ($rwDir in @("$InstallRoot\Logs", $BackupRoot, "$InstallRoot\Config\update-queue")) {
        & icacls.exe $rwDir /grant "${ServiceAccount}:(OI)(CI)M" | Out-Null
        Assert-NativeExitCode "icacls.exe Modify grant on $rwDir"
    }

    $existingSvc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if (-not $existingSvc) {
        & $serviceExe install
        Assert-NativeExitCode "WinSW service install ($serviceExe install)"
    }

    if ($ServiceAccount -and $ServiceAccount -ne "LocalSystem") {
        & sc.exe config $ServiceName obj= $ServiceAccount | Out-Null
        Assert-NativeExitCode "sc.exe config $ServiceName obj= $ServiceAccount"
    }

    & sc.exe failure $ServiceName reset= 86400 actions= restart/5000/restart/30000/restart/60000 | Out-Null
    Assert-NativeExitCode "sc.exe failure recovery configuration"

    & sc.exe failureflag $ServiceName 1 | Out-Null
    Assert-NativeExitCode "sc.exe failureflag configuration"
}

function Start-TrustedProcurementService {
    param(
        [string]$ServiceName,
        [int]$Port
    )
    $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if (-not $svc) {
        throw "[FAIL-CLOSED] บริการ '$ServiceName' ยังไม่ได้ติดตั้ง"
    }
    if ($svc.Status -eq 'Running') {
        return
    }
    $portConn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    if ($portConn) {
        $ownerPid = $portConn[0].OwningProcess
        throw "[FAIL-CLOSED] พอร์ต $Port ถูกใช้งานอยู่แล้วโดย PID $ownerPid ก่อนเริ่มบริการ '$ServiceName'"
    }
    Start-Service -Name $ServiceName
    $svc.WaitForStatus('Running', (New-TimeSpan -Seconds 30))
}

function Test-TrustedHttpsHealth {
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
        throw "[HEALTH FAIL] /health/live ตอบกลับผิดปกติ"
    }
    $readyRes = Invoke-RestMethod -Uri "$baseUrl/api/Procurement/health/ready" -Method Get -TimeoutSec 10
    if ($readyRes.status -ne "READY" -or -not $readyRes.schemaCompatible) {
        throw "[HEALTH FAIL] /health/ready ไม่พร้อมใช้งาน"
    }
    $verRes = Invoke-RestMethod -Uri "$baseUrl/api/Procurement/health/version" -Method Get -TimeoutSec 10
    if ($ExpectedCommit -and ($verRes.gitCommit -notmatch [regex]::Escape($ExpectedCommit))) {
        throw "[HEALTH FAIL] Running Commit ($($verRes.gitCommit)) ไม่ตรงกับ Expected Commit ($ExpectedCommit)"
    }
    $feRes = Invoke-WebRequest -Uri "$baseUrl/Procurement/" -Method Get -UseBasicParsing -TimeoutSec 10
    if ($feRes.StatusCode -ne 200) {
        throw "[HEALTH FAIL] หน้าเว็บ /Procurement/ ตอบกลับ HTTP $($feRes.StatusCode)"
    }
}

$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
if ($identity.IsSystem -or ($identity.User.Value -eq "S-1-5-18") -or ($identity.Name -eq "NT AUTHORITY\SYSTEM")) {
    throw "[FAIL-CLOSED] P0-01 Violation: ห้ามรัน Install.ps1 ด้วยสิทธิ์ NT AUTHORITY\SYSTEM"
}

# 1. สร้างโครงสร้างโฟลเดอร์มาตรฐานโดยไม่แตะต้องไฟล์ Config หรือ Certs เดิม (P1-01: ใช้ docs/ โฟลเดอร์เดียว)
$dirs = @(
    "$InstallRoot\App",
    "$InstallRoot\Config",
    "$InstallRoot\Config\update-queue",
    "$InstallRoot\Runtime",
    "$InstallRoot\Service",
    "$InstallRoot\Certs",
    "$InstallRoot\Logs",
    "$InstallRoot\Logs\Service",
    "$InstallRoot\Tools",
    "$InstallRoot\Tools\BAT",
    "$InstallRoot\Tools\PowerShell",
    "$InstallRoot\Tools\docs",
    "$BackupRoot\Releases",
    "$BackupRoot\Application",
    "$BackupRoot\Database",
    "$BackupRoot\FailedApps"
)
foreach ($d in $dirs) {
    if (-not (Test-Path $d)) {
        New-Item -ItemType Directory -Path $d -Force | Out-Null
    }
}

$configDir = "$InstallRoot\Config"
$appDir    = "$InstallRoot\App"
$certDir   = "$InstallRoot\Certs"
$toolsDir  = "$InstallRoot\Tools"
$logsDir   = "$InstallRoot\Logs"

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
            operation = "INSTALL"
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

    Write-Host "============================================================================" -ForegroundColor Cyan
    Write-Host "  [SAM-DEV V1.3] ติดตั้งระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก (Install / Safe Rerun)" -ForegroundColor Cyan
    Write-Host "  Target URL : https://${HostIp}:${Port}/Procurement/ | Service: $ServiceName" -ForegroundColor Cyan
    Write-Host "============================================================================" -ForegroundColor Cyan

    # 2. ตรวจสอบ Pinned Node.js Runtime
    if (-not (Test-Path $NodeRuntimeExe)) {
        throw "[FAIL-CLOSED] ไม่พบ Pinned Node.js Runtime ที่ '$NodeRuntimeExe' กรุณาแตกไฟล์ node-v22.23.5-win-x64 ไว้ที่ '$InstallRoot\Runtime\node-v22.23.5-win-x64'"
    }
    $runtimeDir = Split-Path -Parent $NodeRuntimeExe
    $env:PATH = "$runtimeDir;$env:PATH"
    $nodeVer = (& $NodeRuntimeExe -v).Trim()
    Assert-NativeExitCode "Pinned Node.js runtime verification"
    Write-Host "[1/7] ตรวจสอบ Pinned Node.js Runtime ผ่านแล้ว: $NodeRuntimeExe ($nodeVer)" -ForegroundColor Green

    # 3. P0-02: ปกป้องไฟล์ตั้งค่าเดิม (.env.production) — ห้ามเขียนทับโดยเด็ดขาด
    $repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
    $envProdPath = "$configDir\.env.production"
    $envLegacyPath = "$configDir\.env"

    if (Test-Path $envProdPath) {
        Write-Host "[2/7] พบไฟล์ตั้งค่าเดิม: $envProdPath (รักษาค่าเดิมทั้งหมด ไม่เขียนทับ)" -ForegroundColor Green
    } elseif (Test-Path $envLegacyPath) {
        Copy-Item -Path $envLegacyPath -Destination $envProdPath
        Write-Host "[2/7] คัดลอกไฟล์ตั้งค่าเดิมจาก $envLegacyPath ไปยัง $envProdPath โดยไม่แก้ค่าเดิม" -ForegroundColor Green
    } else {
        $examplePath = if (Test-Path "$repoRoot\.env.example") { "$repoRoot\.env.example" } elseif (Test-Path "$appDir\.env.example") { "$appDir\.env.example" } else { "" }
        if ($examplePath) {
            Copy-Item -Path $examplePath -Destination $envProdPath
            Write-Host "[2/7] สร้างไฟล์ตั้งค่าเริ่มต้นที่ $envProdPath จาก .env.example กรุณาตรวจสอบค่า DB_NAME ก่อนใช้งานจริง" -ForegroundColor Yellow
        } else {
            throw "[FAIL-CLOSED] ไม่พบไฟล์ตั้งค่าระบบที่ $envProdPath"
        }
    }

    $dbInfo = Read-SafeDbTargetInfo -ConfigDir $configDir
    Write-Host "      Database Target ปัจจุบัน: $($dbInfo.DbName) @ $($dbInfo.DbHost) [$($dbInfo.Mode)]" -ForegroundColor Yellow

    # 4. สร้างไฟล์ approved-releases.json เริ่มต้นหากยังไม่มี (ห้ามเขียนทับไฟล์เดิม)
    $approvedFile = "$configDir\approved-releases.json"
    if (-not (Test-Path $approvedFile)) {
        $initJson = @{ approvedReleases = @() } | ConvertTo-Json -Depth 4
        Set-Content -Path $approvedFile -Value $initJson -Encoding UTF8
        Write-Host "      สร้างไฟล์ Approved Release Allowlist เริ่มต้น: $approvedFile" -ForegroundColor Green
    }

    # 5. ตรวจสอบใบรับรอง HTTPS โดยไม่เรียกสคริปต์จาก $appDir (P0-01)
    $certPath = if (Test-Path "$certDir\procurement.crt") { "$certDir\procurement.crt" } else { "$certDir\server.crt" }
    $keyPath  = if (Test-Path "$certDir\procurement.key") { "$certDir\procurement.key" } else { "$certDir\server.key" }
    Test-TrustedHttpsCertificate -CertPath $certPath -KeyPath $keyPath -ExpectedIp $HostIp
    Write-Host "[3/7] ตรวจสอบใบรับรอง HTTPS ผ่านแล้ว ($certPath)" -ForegroundColor Green

    # 6. ตรวจสอบ Source Repository และ Approved Commit
    $sourceDir = if (Test-Path "$appDir\package.json") { $appDir } elseif (Test-Path "$repoRoot\package.json") { $repoRoot } else { "" }
    if (-not $sourceDir) {
        throw "[FAIL-CLOSED] ไม่พบ Source Code ของระบบใน '$appDir' หรือ '$repoRoot'"
    }

    $activeCommit = "unknown"
    if (Test-Path "$sourceDir\.git") {
        Push-Location $sourceDir
        try {
            if ($TargetCommit) {
                if ($TargetCommit.Trim() -notmatch '^[0-9a-fA-F]{7,40}$') {
                    throw "[FAIL-CLOSED] TargetCommit '$TargetCommit' ต้องเป็นรหัส Commit SHA 7-40 ตัวอักษร (ห้ามใช้ main/latest)"
                }
                & git fetch origin
                Assert-NativeExitCode "git fetch origin"
                $resolved = (& git rev-parse "$($TargetCommit.Trim())^{commit}").Trim()
                Assert-NativeExitCode "git rev-parse $TargetCommit"
                & git checkout --detach $resolved
                Assert-NativeExitCode "git checkout --detach $resolved"
            }
            $activeCommit = (& git rev-parse HEAD).Trim()
            Assert-NativeExitCode "git rev-parse HEAD"
        } finally {
            Pop-Location
        }
    }
    Write-Host "[4/7] ตรวจสอบ Source Code Commit: $activeCommit" -ForegroundColor Green

    if (-not $Force) {
        $confirm = Read-Host "ยืนยันการติดตั้ง/ตรวจสอบระบบ (Commit: $activeCommit, DB: $($dbInfo.DbName) [$($dbInfo.Mode)]) หรือไม่? พิมพ์ YES เพื่อยืนยัน"
        if ($confirm.Trim().ToUpper() -ne "YES") {
            Write-Host "[ยกเลิก / CANCELLED] ผู้ดูแลระบบยกเลิกการติดตั้ง" -ForegroundColor Yellow
            exit 1
        }
    }

    if (($sourceDir -ne $appDir) -and (-not (Test-Path "$appDir\package.json"))) {
        Copy-Item -Path "$sourceDir\*" -Destination $appDir -Exclude @(".env", ".env.*", "Logs", "logs") -Recurse -Force
        if ((Test-Path "$sourceDir\.git") -and -not (Test-Path "$appDir\.git")) {
            Copy-Item -Path "$sourceDir\.git" -Destination "$appDir\.git" -Recurse -Force
        }
    }
    if (Test-Path "$appDir\.env") {
        Remove-Item -Path "$appDir\.env" -Force -ErrorAction SilentlyContinue
    }

    # 7. ติดตั้ง Easy Deployment Kit ไว้ภายนอก App (D:\WebApps\Procurement\Tools) และจำกัดสิทธิ์ NTFS ACL
    Write-Host "[5/7] กำลังติดตั้ง Easy Deployment Kit ไว้ที่ '$toolsDir' และจำกัดสิทธิ์ NTFS ACL..." -ForegroundColor Cyan
    $kitSourceRoot = if (Test-Path "$repoRoot\BAT\Install_Procurement.bat") { $repoRoot } elseif (Test-Path "$appDir\BAT\Install_Procurement.bat") { $appDir } else { "" }
    if ($kitSourceRoot) {
        $resolvedTools = [System.IO.Path]::GetFullPath($toolsDir).TrimEnd('\')
        $resolvedKitSource = [System.IO.Path]::GetFullPath($kitSourceRoot).TrimEnd('\')
        if ($resolvedKitSource.ToLower() -ne $resolvedTools.ToLower()) {
            Copy-Item -Path "$kitSourceRoot\BAT\*" -Destination "$toolsDir\BAT" -Recurse -Force
            Copy-Item -Path "$kitSourceRoot\PowerShell\*" -Destination "$toolsDir\PowerShell" -Recurse -Force
            if (Test-Path "$kitSourceRoot\docs") {
                Copy-Item -Path "$kitSourceRoot\docs\*" -Destination "$toolsDir\docs" -Recurse -Force
            }
            if (Test-Path "$kitSourceRoot\README.txt") {
                Copy-Item -Path "$kitSourceRoot\README.txt" -Destination "$toolsDir\README.txt" -Force
            }
        }
    }
    & icacls.exe $toolsDir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" /grant:r "Administrators:(OI)(CI)F" /grant:r "*S-1-5-32-544:(OI)(CI)F" | Out-Null
    Assert-NativeExitCode "icacls.exe Tools directory protection"

    # 8. P0-01: แยกขั้นตอน npm ci --ignore-scripts, lint, build และ tsx check ให้ทำงานด้วยบัญชีสิทธิ์ต่ำ ($BuilderAccount)
    Write-Host "[6/7] กำลังติดตั้ง Dependencies และ Build ด้วยบัญชีสิทธิ์ต่ำ (P0-01 Privilege Separation)..." -ForegroundColor Cyan
    Invoke-LowPrivilegeBuildAndVerify `
        -WorkingDir $appDir `
        -NodeExe $NodeRuntimeExe `
        -EnvFile $dbInfo.EnvFile `
        -ToolsPowerShellDir "$toolsDir\PowerShell" `
        -LogsDir $logsDir `
        -LowPrivAccount $BuilderAccount `
        -TaskName $BuilderTaskName

    if (-not (Test-Path "$appDir\dist\index.html")) {
        throw "[FAIL-CLOSED] ไม่พบไฟล์ '$appDir\dist\index.html' หลังการ Build"
    }

    $shortCommit = if ($activeCommit -ne "unknown" -and $activeCommit.Length -ge 7) { $activeCommit.Substring(0, 7) } else { $activeCommit }
    $releaseMeta = [ordered]@{
        deployedAt     = (Get-Date).ToString("o")
        gitCommit      = $activeCommit
        shortCommit    = $shortCommit
        buildVersion   = "2.0.0-${shortCommit}"
        nodeVersion    = $nodeVer
        serviceName    = $ServiceName
        port           = $Port
        databaseTarget = $dbInfo.DbName
    } | ConvertTo-Json -Depth 4
    Set-Content -Path "$appDir\release_metadata.json" -Value $releaseMeta -Encoding UTF8

    # 9. ลงทะเบียน/ตรวจสอบบริการ WinSW, เริ่มบริการ และตรวจ HTTPS Health Check โดยไม่เรียกสคริปต์ใน $appDir
    Write-Host "[7/7] กำลังลงทะเบียน/ตรวจสอบบริการ '$ServiceName' และตรวจสอบ HTTPS Health Check..." -ForegroundColor Cyan
    Register-And-HardenWindowsService `
        -ServiceName $ServiceName `
        -InstallRoot $InstallRoot `
        -BackupRoot $BackupRoot `
        -Port $Port `
        -ServiceAccount $ServiceAccount `
        -NodeRuntimeExe $NodeRuntimeExe `
        -WinSwSource $WinSwSource `
        -KitRootDir $repoRoot

    Start-TrustedProcurementService -ServiceName $ServiceName -Port $Port
    Start-Sleep -Seconds 4

    $expectedCheckCommit = if ($shortCommit -and $shortCommit -ne "unknown") { $shortCommit } else { "" }
    Test-TrustedHttpsHealth -HostIp $HostIp -Port $Port -ServiceName $ServiceName -ExpectedCommit $expectedCheckCommit

    Write-Host ""
    Write-Host "=== [INSTALL SUCCESS] บริการ '$ServiceName' พร้อมใช้งานที่ https://${HostIp}:${Port}/Procurement/ (Commit: $activeCommit, DB: $($dbInfo.DbName)) ===" -ForegroundColor Green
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
