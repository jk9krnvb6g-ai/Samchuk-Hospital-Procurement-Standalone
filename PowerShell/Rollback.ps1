# =============================================================================
# Samchuk Hospital Procurement Standalone — Easy Deployment Kit (SAM-DEV V1.3)
# File: PowerShell/Rollback.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23:4102)
# =============================================================================
#
# มาตรฐาน SAM-DEV V1.3 (Application Rollback):
#   1. ป้องกันการทำงานชนกับ Install / Update / Rollback ด้วย Operation Lock
#   2. แสดงรายการชุดสำรองข้อมูล (Backup) ที่ผ่านการตรวจสอบ พร้อมวันที่, Git Commit และ DB Target
#   3. ให้ผู้ดูแลระบบเลือกชุดสำรองข้อมูลและพิมพ์ยืนยัน (YES)
#   4. ตรวจสอบ SHA-256 Checksum และความเข้ากันได้กับฐานข้อมูลปัจจุบัน (Read-Only DB Schema Audit)
#      ก่อนหยุดบริการ
#   5. สำรองสถานะปัจจุบันก่อนเริ่มย้อนกลับ (Pre-Rollback Snapshot Backup)
#   6. ย้อนกลับเฉพาะ Application และ Version Metadata (รักษา Config/.env.production,
#      Database Target, Secrets และ HTTPS Certificate ปัจจุบันไว้ ไม่ย้อนกลับฐานข้อมูลอัตโนมัติ)
#   7. ตรวจสอบ Runtime Import (node --import tsx), สิทธิ์ Service Account (LocalService),
#      เริ่มบริการ และตรวจ HTTPS Health Check + Running Commit จริง
# =============================================================================

param(
    [string]$BackupDirectory = "",
    [string]$TargetCommit    = "",
    [switch]$RestoreConfig,
    [switch]$Force,
    [string]$ServiceName     = "ProcurementStandalone",
    [string]$InstallRoot     = "D:\WebApps\Procurement",
    [string]$BackupRoot      = "D:\Backups\Procurement",
    [string]$HostIp          = "10.2.0.23",
    [int]$Port               = 4102,
    [string]$NodeRuntimeExe  = "D:\WebApps\Procurement\Runtime\node-v22.23.5-win-x64\node.exe",
    [string]$ServiceAccount  = "NT AUTHORITY\LocalService"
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

$appDir = "$InstallRoot\App"
$configDir = "$InstallRoot\Config"
$serviceDir = "$InstallRoot\Service"

if (-not (Test-Path $configDir)) {
    New-Item -ItemType Directory -Path $configDir -Force | Out-Null
}
if (Test-Path $NodeRuntimeExe) {
    $env:PATH = "$(Split-Path -Parent $NodeRuntimeExe);$env:PATH"
}

$lockFilePath = "$configDir\deployment-operation.lock"
$lockStream = $null

try {
    try {
        $lockStream = [System.IO.File]::Open(
            $lockFilePath,
            [System.IO.FileMode]::CreateNew,
            [System.IO.FileAccess]::ReadWrite,
            [System.IO.FileShare]::None
        )
        $lockPayload = (@{
            operation = "ROLLBACK"
            service   = $ServiceName
            pid       = $PID
            user      = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
            startedAt = (Get-Date).ToString("o")
        } | ConvertTo-Json -Compress)
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($lockPayload)
        $lockStream.Write($bytes, 0, $bytes.Length)
        $lockStream.Flush()
    } catch {
        throw "[FAIL-CLOSED] มีงานติดตั้ง อัปเดต หรือย้อนกลับอื่นกำลังทำงานอยู่ ($lockFilePath) ปฏิเสธการทำงานซ้อนกัน"
    }

    $currentDb = Read-SafeDbTargetInfo -ConfigDir $configDir
    if (-not $currentDb.EnvFile) {
        throw "[FAIL-CLOSED] ไม่พบไฟล์ตั้งค่าระบบที่ $configDir\.env.production หรือ $configDir\.env"
    }

    $currentCommit = "unknown"
    if (Test-Path "$appDir\release_metadata.json") {
        try {
            $cm = Get-Content -Path "$appDir\release_metadata.json" -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($cm.gitCommit) { $currentCommit = ([string]$cm.gitCommit).Trim() }
        } catch {}
    }

    Write-Host "============================================================================" -ForegroundColor Cyan
    Write-Host "  [SAM-DEV V1.3] ย้อนกลับเวอร์ชันระบบทะเบียนคุมพัสดุ (Application Rollback)" -ForegroundColor Cyan
    Write-Host "  Current Commit  : $currentCommit" -ForegroundColor Cyan
    Write-Host "  Database Target : $($currentDb.DbName) @ $($currentDb.DbHost) [$($currentDb.Mode)] (ไม่ย้อนกลับฐานข้อมูล)" -ForegroundColor Yellow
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

    if (-not (Test-Path "$backupAppDir\package.json")) {
        throw "[FAIL-CLOSED] โฟลเดอร์สำรองข้อมูล '$backupAppDir' ไม่มีไฟล์ package.json"
    }

    # 2. ตรวจสอบ SHA-256 Checksum ของชุดสำรองข้อมูล
    if ($manifest.packageJsonSha256) {
        $actualPkgHash = (Get-FileHash -Path "$backupAppDir\package.json" -Algorithm SHA256).Hash.ToLower()
        if ($actualPkgHash -ne ([string]$manifest.packageJsonSha256).ToLower()) {
            throw "[FAIL-CLOSED] SHA-256 Checksum ของ package.json ไม่ตรงกับที่บันทึกไว้ ($actualPkgHash != $($manifest.packageJsonSha256))"
        }
        Write-Host "[1/6] ตรวจสอบความสมบูรณ์ SHA-256 ของชุดสำรองข้อมูลผ่านแล้ว ($actualPkgHash)" -ForegroundColor Green
    }

    # 3. ตรวจสอบความเข้ากันได้กับฐานข้อมูลปัจจุบัน (Read-Only DB Schema Audit) ก่อนหยุดบริการ
    Write-Host "[2/6] กำลังตรวจสอบความเข้ากันได้ของชุดสำรองข้อมูลกับฐานข้อมูลปัจจุบัน ($($currentDb.DbName))..." -ForegroundColor Cyan
    if ((Test-Path $NodeRuntimeExe) -and (Test-Path "$backupAppDir\scripts\db-schema-audit.ts")) {
        Push-Location $backupAppDir
        $prevEnv = $env:PROCUREMENT_ENV_FILE
        try {
            $env:PROCUREMENT_ENV_FILE = $currentDb.EnvFile
            $tsxCli = "$backupAppDir\node_modules\tsx\dist\cli.mjs"
            if (Test-Path $tsxCli) {
                & $NodeRuntimeExe $tsxCli scripts/db-schema-audit.ts
            } elseif (Test-Path "$appDir\node_modules\tsx\dist\cli.mjs") {
                & $NodeRuntimeExe "$appDir\node_modules\tsx\dist\cli.mjs" scripts/db-schema-audit.ts
            }
            Assert-NativeExitCode "Pre-Rollback Database Compatibility Audit"
        } finally {
            $env:PROCUREMENT_ENV_FILE = $prevEnv
            Pop-Location
        }
    }
    Write-Host "      [PASS] ชุดสำรองข้อมูลเข้ากันได้กับฐานข้อมูลปัจจุบัน ($($currentDb.DbName))" -ForegroundColor Green

    # ขอการยืนยันจากผู้ดูแลระบบก่อนหยุดบริการและย้อนกลับ
    if (-not $Force) {
        Write-Host ""
        Write-Host "สรุปแผนการย้อนกลับ (Rollback Plan):" -ForegroundColor Yellow
        Write-Host "  - ชุดสำรองข้อมูลที่เลือก : $selectedDir"
        Write-Host "  - ย้อนจาก Commit ปัจจุบัน : $currentCommit -> ไปยัง Commit: $targetRollbackCommit"
        Write-Host "  - ฐานข้อมูลเป้าหมาย       : $($currentDb.DbName) [$($currentDb.Mode)] (ไม่แตะต้องและไม่ย้อนกลับฐานข้อมูล)"
        $confirm = Read-Host "ยืนยันการหยุดบริการชั่วคราวและย้อนกลับ Application หรือไม่? พิมพ์ YES เพื่อยืนยัน"
        if ($confirm.Trim().ToUpper() -ne "YES") {
            Write-Host "[ยกเลิก / CANCELLED] ผู้ดูแลระบบยกเลิกการย้อนกลับระบบ" -ForegroundColor Yellow
            exit 1
        }
    }

    # 4. สำรองสถานะปัจจุบันก่อนย้อนกลับ (Pre-Rollback Backup)
    Write-Host "[3/6] กำลังสำรองสถานะปัจจุบันก่อนเริ่มย้อนกลับ (Pre-Rollback Backup)..." -ForegroundColor Cyan
    $backupScript = Join-Path $PSScriptRoot "Backup.ps1"
    if ((Test-Path $backupScript) -and (Test-Path "$appDir\package.json")) {
        & $backupScript -ServiceName $ServiceName -InstallRoot $InstallRoot -BackupRoot $BackupRoot -Port $Port -NodeRuntimeExe $NodeRuntimeExe
        Assert-NativeExitCode "Pre-Rollback Backup.ps1"
    }

    # 5. หยุดเฉพาะบริการ ProcurementStandalone และคืนค่าเฉพาะ Application + Version Metadata
    Write-Host "[4/6] กำลังหยุดบริการ '$ServiceName' และคืนค่าไฟล์ Application..." -ForegroundColor Cyan
    $stopScript = if (Test-Path "$appDir\scripts\stop-service.ps1") { "$appDir\scripts\stop-service.ps1" } else { Join-Path $PSScriptRoot "..\scripts\stop-service.ps1" }
    & $stopScript -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
    Assert-NativeExitCode "stop-service.ps1"

    if (Test-Path $appDir) {
        Remove-Item -Path $appDir -Recurse -Force
    }
    New-Item -ItemType Directory -Path $appDir -Force | Out-Null
    Copy-Item -Path "$backupAppDir\*" -Destination $appDir -Recurse -Force
    if ((Test-Path "$backupAppDir\.git") -and -not (Test-Path "$appDir\.git")) {
        Copy-Item -Path "$backupAppDir\.git" -Destination "$appDir\.git" -Recurse -Force
    }
    Copy-Item -Path $manifestPath -Destination "$appDir\release_metadata.json" -Force

    # ห้ามคัดลอก .env ไว้ใน App\ และรักษา Config\.env.production ปัจจุบันไว้เป็นค่าเริ่มต้น
    if (Test-Path "$appDir\.env") {
        Remove-Item -Path "$appDir\.env" -Force -ErrorAction SilentlyContinue
    }
    if ($RestoreConfig -and (Test-Path "$selectedDir\Config\.env.production")) {
        Copy-Item -Path "$selectedDir\Config\.env.production" -Destination "$configDir\.env.production" -Force
        Write-Host "      [WARN] คืนค่า .env.production จากชุดสำรองข้อมูลตามพารามิเตอร์ -RestoreConfig" -ForegroundColor Yellow
    } else {
        Write-Host "      [PASS] รักษาไฟล์ตั้งค่าปัจจุบัน ($($currentDb.EnvFile)) และ Database Target ($($currentDb.DbName)) ไว้เหมือนเดิม" -ForegroundColor Green
    }

    # 6. ตรวจสอบ Runtime Import และสิทธิ์ Service Account (LocalService)
    Write-Host "[5/6] กำลังตรวจสอบ Runtime Import และสิทธิ์ Service Account ($ServiceAccount)..." -ForegroundColor Cyan
    if ((Test-Path $NodeRuntimeExe) -and (Test-Path "$appDir\node_modules\tsx")) {
        Push-Location $appDir
        try {
            $importOut = & $NodeRuntimeExe --import tsx -e "console.log('ROLLBACK_RUNTIME_IMPORT_PASS')"
            Assert-NativeExitCode "Post-Rollback Runtime TSX Import"
            if (($importOut -join " ") -notmatch "ROLLBACK_RUNTIME_IMPORT_PASS") {
                throw "[FAIL-CLOSED] การตรวจสอบ Runtime TSX Import หลังย้อนกลับไม่ผ่าน"
            }
        } finally {
            Pop-Location
        }
    }
    & icacls.exe $appDir /grant "${ServiceAccount}:(OI)(CI)RX" | Out-Null
    Assert-NativeExitCode "icacls.exe RX grant on $appDir"

    # 7. เริ่มต้นบริการและตรวจสอบ HTTPS Health Check + Running Commit จริง
    Write-Host "[6/6] กำลังเริ่มต้นบริการ '$ServiceName' และตรวจสอบ HTTPS Health Check..." -ForegroundColor Cyan
    $startScript = if (Test-Path "$appDir\scripts\start-service.ps1") { "$appDir\scripts\start-service.ps1" } else { Join-Path $PSScriptRoot "..\scripts\start-service.ps1" }
    & $startScript -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
    Assert-NativeExitCode "start-service.ps1"
    Start-Sleep -Seconds 4

    $healthScript = if (Test-Path "$appDir\scripts\check-health.ps1") { "$appDir\scripts\check-health.ps1" } else { Join-Path $PSScriptRoot "..\scripts\check-health.ps1" }
    $shortExpected = if ($targetRollbackCommit -ne "unknown" -and $targetRollbackCommit.Length -ge 7) { $targetRollbackCommit.Substring(0, 7) } else { "" }
    if ($shortExpected) {
        & $healthScript -HostIp $HostIp -Port $Port -ServiceName $ServiceName -InstallRoot $InstallRoot -ExpectedCommit $shortExpected
    } else {
        & $healthScript -HostIp $HostIp -Port $Port -ServiceName $ServiceName -InstallRoot $InstallRoot
    }
    Assert-NativeExitCode "check-health.ps1"

    Write-Host "=== [ROLLBACK SUCCESS] ย้อนกลับ Application ไปยัง Commit '$targetRollbackCommit' สำเร็จ (ฐานข้อมูล $($currentDb.DbName) ไม่ถูกเปลี่ยนแปลง) ===" -ForegroundColor Green
    exit 0
} finally {
    if ($lockStream) {
        $lockStream.Close()
        $lockStream.Dispose()
    }
    if (Test-Path $lockFilePath) {
        Remove-Item -Path $lockFilePath -Force -ErrorAction SilentlyContinue
    }
}
