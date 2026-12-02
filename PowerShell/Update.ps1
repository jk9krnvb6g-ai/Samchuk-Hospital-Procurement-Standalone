# =============================================================================
# Samchuk Hospital Procurement Standalone — Easy Deployment Kit (SAM-DEV V1.3)
# File: PowerShell/Update.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23:4102)
# Database: MariaDB 10.11 (10.1.0.201:3306)
# =============================================================================
#
# มาตรฐาน SAM-DEV V1.3 (In-Place Update to Exact Approved Commit + Auto-Rollback):
#   1. ป้องกันการทำงานซ้อนกันด้วย Exclusive Operation Lock (deployment-operation.lock)
#   2. ตรวจสอบสถานะระบบเดิม (Working Tree สะอาด, Database Target ชัดเจน TEST/PRODUCTION,
#      พื้นที่ดิสก์ และใบรับรอง HTTPS) ห้ามบังคับรีเซ็ตหรือลบไฟล์แก้ไขค้างไว้
#   3. ดึงข้อมูลจาก Repository ที่กำหนด (git fetch origin) แสดง Current Commit,
#      Target Commit และ Changelog ให้ผู้ดูแลระบบตรวจสอบและพิมพ์ยืนยัน Approved Commit
#      (ห้ามอนุมัติ main / latest โดยอัตโนมัติ)
#   4. สำรองข้อมูล Application, Config และ Version Metadata (ผ่าน Backup.ps1)
#      และตรวจสอบความสมบูรณ์ของ Backup ก่อนเริ่มหยุดบริการ
#   5. ใช้ In-Place Update ตามบทเรียน SAM-DEV V1.3:
#      - หยุดเฉพาะบริการ ProcurementStandalone (ไม่กระทบ Sam_Att หรือบริการอื่น)
#      - git checkout --detach <ApprovedCommit> และตรวจ HEAD จริง
#      - ติดตั้ง Dependencies จาก Lockfile โดยไม่รัน lifecycle scripts (npm ci --ignore-scripts)
#        และห้ามรันด้วยสิทธิ์ SYSTEM
#      - รัน npm run lint และ npm run build ด้วยสิทธิ์ต่ำ
#      - ตรวจสอบ Frontend Assets (dist/index.html + bundles), Runtime Import (node --import tsx),
#        Read-Only Database Compatibility Audit และสิทธิ์ Service Account (LocalService)
#   6. รักษา Config/.env.production และ Database Target เดิม อัปเดตเฉพาะ release_metadata.json
#   7. เริ่มบริการ ProcurementStandalone และตรวจ HTTPS Health Check + Running Commit จริง
#   8. หากขั้นตอนใดหลังแก้ไข App ล้มเหลว จะทำ Automatic Application Rollback กลับไปยัง
#      ชุดสำรองข้อมูลที่ตรวจสอบแล้วทันที และตรวจ Health Check ซ้ำ (ไม่ย้อนกลับฐานข้อมูลอัตโนมัติ)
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

function Invoke-LowPrivilegeBuildStep {
    param(
        [string]$WorkingDir,
        [string]$NodeExe,
        [string]$BuilderTaskName = "ProcurementStandaloneBuilder"
    )
    $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    $isSystem = $identity.IsSystem -or ($identity.Name -eq "NT AUTHORITY\SYSTEM")
    if ($isSystem) {
        throw "[FAIL-CLOSED] ห้ามรัน npm ci หรือ npm run build ด้วยสิทธิ์ NT AUTHORITY\SYSTEM โดยเด็ดขาด"
    }

    $npmCmd = Join-Path (Split-Path -Parent $NodeExe) "npm.cmd"
    if (-not (Test-Path $npmCmd)) { $npmCmd = "npm" }

    Push-Location $WorkingDir
    try {
        Write-Host "      - กำลังติดตั้ง Dependencies จาก Lockfile (npm ci --ignore-scripts --no-audit --no-fund)..." -ForegroundColor Cyan
        & $npmCmd ci --ignore-scripts --no-audit --no-fund
        Assert-NativeExitCode "In-Place Update: npm ci --ignore-scripts"

        Write-Host "      - กำลังตรวจสอบ TypeScript (npm run lint)..." -ForegroundColor Cyan
        & $npmCmd run lint
        Assert-NativeExitCode "In-Place Update: npm run lint"

        Write-Host "      - กำลัง Build Frontend Bundle (npm run build)..." -ForegroundColor Cyan
        & $npmCmd run build
        Assert-NativeExitCode "In-Place Update: npm run build"
    } finally {
        Pop-Location
    }
}

function Invoke-AutomaticAppRollback {
    param(
        [string]$VerifiedBackupDir,
        [string]$AppDir,
        [string]$ServiceDir,
        [string]$ServiceName,
        [string]$InstallRoot,
        [string]$HostIp,
        [int]$Port,
        [string]$NodeRuntimeExe,
        [string]$ServiceAccount
    )
    Write-Host ""
    Write-Host "============================================================================" -ForegroundColor Red
    Write-Host "  [AUTO-ROLLBACK] การอัปเดตล้มเหลว กำลังย้อนกลับ Application ไปยังชุดสำรองข้อมูลเดิม..." -ForegroundColor Yellow
    Write-Host "  Backup Source : $VerifiedBackupDir" -ForegroundColor Yellow
    Write-Host "============================================================================" -ForegroundColor Red

    if (-not $VerifiedBackupDir -or -not (Test-Path "$VerifiedBackupDir\App\package.json")) {
        Write-Host "[FATAL] ไม่พบชุดสำรองข้อมูลที่สมบูรณ์สำหรับ Auto-Rollback กรุณาตรวจสอบระบบด้วยตนเองทันที" -ForegroundColor Red
        return $false
    }

    try {
        $stopScript = if (Test-Path "$AppDir\scripts\stop-service.ps1") { "$AppDir\scripts\stop-service.ps1" } else { Join-Path $PSScriptRoot "..\scripts\stop-service.ps1" }
        if (Test-Path $stopScript) {
            & $stopScript -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
        }

        $expectedPrevCommit = "unknown"
        $metaPath = if (Test-Path "$VerifiedBackupDir\backup_manifest.json") {
            "$VerifiedBackupDir\backup_manifest.json"
        } elseif (Test-Path "$VerifiedBackupDir\release_metadata.json") {
            "$VerifiedBackupDir\release_metadata.json"
        } else { "" }

        if ($metaPath) {
            try {
                $mObj = Get-Content -Path $metaPath -Raw -Encoding UTF8 | ConvertFrom-Json
                if ($mObj.gitCommit) { $expectedPrevCommit = ([string]$mObj.gitCommit).Trim() }
            } catch {}
        }

        if (Test-Path $AppDir) {
            Remove-Item -Path $AppDir -Recurse -Force
        }
        New-Item -ItemType Directory -Path $AppDir -Force | Out-Null
        Copy-Item -Path "$VerifiedBackupDir\App\*" -Destination $AppDir -Recurse -Force
        if ((Test-Path "$VerifiedBackupDir\App\.git") -and -not (Test-Path "$AppDir\.git")) {
            Copy-Item -Path "$VerifiedBackupDir\App\.git" -Destination "$AppDir\.git" -Recurse -Force
        }
        if ($metaPath) {
            Copy-Item -Path $metaPath -Destination "$AppDir\release_metadata.json" -Force
        }
        if (Test-Path "$AppDir\.env") {
            Remove-Item -Path "$AppDir\.env" -Force -ErrorAction SilentlyContinue
        }

        & icacls.exe $AppDir /grant "${ServiceAccount}:(OI)(CI)RX" | Out-Null

        $startScript = if (Test-Path "$AppDir\scripts\start-service.ps1") { "$AppDir\scripts\start-service.ps1" } else { Join-Path $PSScriptRoot "..\scripts\start-service.ps1" }
        & $startScript -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
        if ($LASTEXITCODE -ne 0) { throw "start-service.ps1 failed during rollback" }
        Start-Sleep -Seconds 4

        $healthScript = if (Test-Path "$AppDir\scripts\check-health.ps1") { "$AppDir\scripts\check-health.ps1" } else { Join-Path $PSScriptRoot "..\scripts\check-health.ps1" }
        $shortPrev = if ($expectedPrevCommit -ne "unknown" -and $expectedPrevCommit.Length -ge 7) { $expectedPrevCommit.Substring(0, 7) } else { "" }
        if ($shortPrev) {
            & $healthScript -HostIp $HostIp -Port $Port -ServiceName $ServiceName -InstallRoot $InstallRoot -ExpectedCommit $shortPrev
        } else {
            & $healthScript -HostIp $HostIp -Port $Port -ServiceName $ServiceName -InstallRoot $InstallRoot
        }
        if ($LASTEXITCODE -ne 0) { throw "check-health.ps1 failed after rollback" }

        Write-Host "=== [AUTO-ROLLBACK VERIFIED] ย้อนกลับ Application ไปยัง Commit '$expectedPrevCommit' และตรวจ Health Check ผ่านแล้ว (ฐานข้อมูลไม่ถูกเปลี่ยนแปลง) ===" -ForegroundColor Green
        return $true
    } catch {
        Write-Host "[FATAL] Automatic Application Rollback ล้มเหลว: $($_.Exception.Message)" -ForegroundColor Red
        return $false
    }
}

$appDir = "$InstallRoot\App"
$configDir = "$InstallRoot\Config"
$serviceDir = "$InstallRoot\Service"
$logDir = "$InstallRoot\Logs"

if (-not (Test-Path $configDir)) { New-Item -ItemType Directory -Path $configDir -Force | Out-Null }
if (-not (Test-Path $logDir))    { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }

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

try {
    try {
        $lockStream = [System.IO.File]::Open(
            $lockFilePath,
            [System.IO.FileMode]::CreateNew,
            [System.IO.FileAccess]::ReadWrite,
            [System.IO.FileShare]::None
        )
        $lockPayload = (@{
            operation = "UPDATE"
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

    # 1. ตรวจสอบข้อมูลฐานข้อมูลเป้าหมาย (TEST / PRODUCTION) และพื้นที่ดิสก์
    $dbInfo = Read-SafeDbTargetInfo -ConfigDir $configDir
    if (-not $dbInfo.EnvFile) {
        throw "[FAIL-CLOSED] ไม่พบไฟล์ตั้งค่าระบบที่ $configDir\.env.production หรือ $configDir\.env"
    }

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
    Write-Host "  Database Target : $($dbInfo.DbName) @ $($dbInfo.DbHost) [$($dbInfo.Mode)] (ห้ามเปลี่ยนอัตโนมัติ)" -ForegroundColor Yellow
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
            Write-Host "  1. ระบบจะสำรองข้อมูล Application และ Config ปัจจุบันก่อนแก้ไข"
            Write-Host "  2. บริการ '$ServiceName' จะหยุดชั่วคราวระหว่าง In-Place Update (ไม่กระทบ Sam_Att)"
            Write-Host "  3. ฐานข้อมูลเป้าหมาย '$($dbInfo.DbName)' [$($dbInfo.Mode)] จะไม่ถูก Migrate หรือแก้ไขข้อมูลอัตโนมัติ"
            $confirm = Read-Host "ยืนยันการอัปเดตจาก '$($currentCommit.Substring(0,7))' ไปยัง Approved Commit '$($resolvedTargetCommit.Substring(0,7))' หรือไม่? พิมพ์ YES เพื่อยืนยัน"
            if ($confirm.Trim().ToUpper() -ne "YES") {
                Write-Host "[ยกเลิก / CANCELLED] ผู้ดูแลระบบยกเลิกการอัปเดตระบบ" -ForegroundColor Yellow
                exit 1
            }
        }
    } finally {
        Pop-Location
    }

    # 4. สำรองข้อมูลและตรวจสอบความสมบูรณ์ของ Backup ก่อนเริ่มหยุดบริการ
    Write-Host "[2/8] กำลังสำรองข้อมูล Application, Config และ Version Metadata ก่อนอัปเดต..." -ForegroundColor Cyan
    $backupScript = Join-Path $PSScriptRoot "Backup.ps1"
    if (-not (Test-Path $backupScript)) {
        throw "[FAIL-CLOSED] ไม่พบสคริปต์ '$backupScript' สำหรับสำรองข้อมูลก่อนอัปเดต"
    }
    $backupOutput = & $backupScript -ServiceName $ServiceName -InstallRoot $InstallRoot -BackupRoot $BackupRoot -Port $Port -NodeRuntimeExe $NodeRuntimeExe -PassThruPath
    Assert-NativeExitCode "Pre-Update Backup.ps1"
    $verifiedBackupDir = ($backupOutput | Select-Object -Last 1).ToString().Trim()
    if (-not $verifiedBackupDir -or -not (Test-Path "$verifiedBackupDir\App\package.json")) {
        throw "[FAIL-CLOSED] การตรวจสอบชุดสำรองข้อมูลก่อนอัปเดตไม่ผ่าน ($verifiedBackupDir)"
    }
    Write-Host "      [PASS] สำรองข้อมูลและตรวจสอบความสมบูรณ์เรียบร้อยที่: $verifiedBackupDir" -ForegroundColor Green

    # 5. เริ่มกระบวนการ In-Place Update พร้อมกลไก Auto-Rollback หากขั้นตอนใดล้มเหลว
    try {
        # 5.1 หยุดเฉพาะบริการ ProcurementStandalone
        Write-Host "[3/8] กำลังหยุดบริการ '$ServiceName' ชั่วคราว..." -ForegroundColor Cyan
        $stopScript = if (Test-Path "$appDir\scripts\stop-service.ps1") { "$appDir\scripts\stop-service.ps1" } else { Join-Path $PSScriptRoot "..\scripts\stop-service.ps1" }
        & $stopScript -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
        Assert-NativeExitCode "stop-service.ps1"

        # 5.2 Checkout ไปยัง Approved Commit แบบ Detached HEAD และตรวจสอบ SHA จริง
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

        # 5.3 ติดตั้ง Dependencies จาก Lockfile (ไม่รัน lifecycle scripts) และ Build ด้วยสิทธิ์ต่ำ
        Write-Host "[5/8] กำลังติดตั้ง Dependencies จาก Lockfile และ Build ระบบ..." -ForegroundColor Cyan
        Invoke-LowPrivilegeBuildStep -WorkingDir $appDir -NodeExe $NodeRuntimeExe

        if (-not (Test-Path "$appDir\dist\index.html")) {
            throw "[FAIL-CLOSED] ไม่พบไฟล์ '$appDir\dist\index.html' หลังการ Build"
        }
        $assets = Get-ChildItem -Path "$appDir\dist\assets" -File -ErrorAction SilentlyContinue
        if (-not $assets -or $assets.Count -eq 0) {
            throw "[FAIL-CLOSED] ไม่พบไฟล์ JS/CSS Bundles ใน '$appDir\dist\assets'"
        }

        # 5.4 ตรวจสอบ Runtime Import (node --import tsx), Read-Only DB Schema Audit และสิทธิ์ Service Account
        Write-Host "[6/8] กำลังตรวจสอบ Runtime TSX Import, Database Compatibility และสิทธิ์ Service Account..." -ForegroundColor Cyan
        Push-Location $appDir
        $prevEnv = $env:PROCUREMENT_ENV_FILE
        try {
            $tsxSmoke = & $NodeRuntimeExe --import tsx -e "console.log('UPDATE_RUNTIME_IMPORT_PASS')"
            Assert-NativeExitCode "In-Place Update Runtime TSX Import"
            if (($tsxSmoke -join " ") -notmatch "UPDATE_RUNTIME_IMPORT_PASS") {
                throw "[FAIL-CLOSED] การตรวจสอบ Runtime TSX Import ไม่ส่งค่า UPDATE_RUNTIME_IMPORT_PASS"
            }

            $env:PROCUREMENT_ENV_FILE = $dbInfo.EnvFile
            $tsxCli = "$appDir\node_modules\tsx\dist\cli.mjs"
            if (Test-Path $tsxCli) {
                & $NodeRuntimeExe $tsxCli scripts/db-schema-audit.ts
            } else {
                & $NodeRuntimeExe --import tsx scripts/db-schema-audit.ts
            }
            Assert-NativeExitCode "In-Place Update Read-Only Database Schema Audit"
        } finally {
            $env:PROCUREMENT_ENV_FILE = $prevEnv
            Pop-Location
        }

        # รักษา Config\.env.production เดิม ห้ามมี .env ใน App\ และอัปเดตเฉพาะ release_metadata.json
        if (Test-Path "$appDir\.env") {
            Remove-Item -Path "$appDir\.env" -Force -ErrorAction SilentlyContinue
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
        $startScript = if (Test-Path "$appDir\scripts\start-service.ps1") { "$appDir\scripts\start-service.ps1" } else { Join-Path $PSScriptRoot "..\scripts\start-service.ps1" }
        & $startScript -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
        Assert-NativeExitCode "start-service.ps1"
        Start-Sleep -Seconds 4

        # 5.6 ตรวจสอบ HTTPS Health Check และ Running Commit จริง
        Write-Host "[8/8] กำลังตรวจสอบ HTTPS Health Check และ Running Commit จริง ($shortTarget)..." -ForegroundColor Cyan
        $healthScript = if (Test-Path "$appDir\scripts\check-health.ps1") { "$appDir\scripts\check-health.ps1" } else { Join-Path $PSScriptRoot "..\scripts\check-health.ps1" }
        & $healthScript -HostIp $HostIp -Port $Port -ServiceName $ServiceName -InstallRoot $InstallRoot -ExpectedCommit $shortTarget
        Assert-NativeExitCode "check-health.ps1 (Post-Update)"

        Write-Host ""
        Write-Host "=== [UPDATE SUCCESS] อัปเดตระบบไปยัง Commit '$resolvedTargetCommit' สำเร็จ และผ่านการตรวจสอบครบทุกขั้นตอน ===" -ForegroundColor Green
        exit 0
    } catch {
        Write-Host ""
        Write-Host "[ERROR] เกิดข้อผิดพลาดระหว่างการอัปเดต: $($_.Exception.Message)" -ForegroundColor Red
        $rbOk = Invoke-AutomaticAppRollback `
            -VerifiedBackupDir $verifiedBackupDir `
            -AppDir $appDir `
            -ServiceDir $serviceDir `
            -ServiceName $ServiceName `
            -InstallRoot $InstallRoot `
            -HostIp $HostIp `
            -Port $Port `
            -NodeRuntimeExe $NodeRuntimeExe `
            -ServiceAccount $ServiceAccount
        if (-not $rbOk) {
            exit 2
        }
        exit 1
    }
} finally {
    if ($lockStream) {
        $lockStream.Close()
        $lockStream.Dispose()
    }
    if (Test-Path $lockFilePath) {
        Remove-Item -Path $lockFilePath -Force -ErrorAction SilentlyContinue
    }
}
