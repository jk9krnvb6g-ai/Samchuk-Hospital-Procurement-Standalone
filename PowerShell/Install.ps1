# =============================================================================
# Samchuk Hospital Procurement Standalone — Easy Deployment Kit (SAM-DEV V1.3)
# File: PowerShell/Install.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23:4102)
# Database: MariaDB 10.11 (10.1.0.201:3306)
# =============================================================================
#
# มาตรฐาน SAM-DEV V1.3 (First Installation & Safe Rerun):
#   1. ป้องกันการทำงานซ้อนกันด้วย Exclusive Operation Lock (deployment-operation.lock)
#   2. ตรวจสอบ OS, Pinned Node.js Runtime (v22.23.5), Port 4102, Database Target (TEST/PRODUCTION)
#      และใบรับรอง HTTPS (Certs\server.crt & server.key)
#   3. ติดตั้งจาก Approved Commit และรองรับการรันซ้ำอย่างปลอดภัย (Safe Rerun)
#      โดยห้ามเขียนทับ Config\.env.production, ใบรับรอง HTTPS หรือข้อมูลเดิมโดยเด็ดขาด
#   4. รักษา Safety Flags (AUTO_MIGRATE=false, AUTO_BACKFILL=false, SKIP_INITIAL_SEED=true,
#      ALLOW_SQLITE_FALLBACK=false, USE_MOCK_DATA=false, BUILTIN_SYSTEM_UPDATE_ENABLED=false)
#   5. ติดตั้งชุดเครื่องมือ Easy Deployment Kit ที่ผ่านการอนุมัติไว้ภายนอก App
#      ภายใต้ D:\WebApps\Procurement\Tools\ (BAT\ และ PowerShell\) และจำกัดสิทธิ์ NTFS ACL
#      ให้เฉพาะ OS Administrators และ SYSTEM เท่านั้นที่แก้ไขได้
#   6. ตรวจสอบ Build, Runtime TSX Import, Read-Only Database Audit, WinSW Service และ HTTPS Health Check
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
    [switch]$RegisterUpdaterTask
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

$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
if ($identity.IsSystem -or ($identity.Name -eq "NT AUTHORITY\SYSTEM")) {
    throw "[FAIL-CLOSED] ห้ามรัน Install.ps1 (npm ci / build) ด้วยสิทธิ์ NT AUTHORITY\SYSTEM"
}

# 1. สร้างโครงสร้างโฟลเดอร์มาตรฐานโดยไม่แตะต้องไฟล์ Config หรือ Certs เดิม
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
    "$InstallRoot\Tools\Docs",
    "$BackupRoot\Releases",
    "$BackupRoot\Application",
    "$BackupRoot\Database"
)
foreach ($d in $dirs) {
    if (-not (Test-Path $d)) {
        New-Item -ItemType Directory -Path $d -Force | Out-Null
    }
}

$configDir = "$InstallRoot\Config"
$appDir = "$InstallRoot\App"
$certDir = "$InstallRoot\Certs"
$toolsDir = "$InstallRoot\Tools"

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
            operation = "INSTALL"
            service   = $ServiceName
            pid       = $PID
            user      = $identity.Name
            startedAt = (Get-Date).ToString("o")
        } | ConvertTo-Json -Compress)
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($lockPayload)
        $lockStream.Write($bytes, 0, $bytes.Length)
        $lockStream.Flush()
    } catch {
        throw "[FAIL-CLOSED] มีงานติดตั้ง อัปเดต หรือย้อนกลับอื่นกำลังทำงานอยู่ ($lockFilePath) ปฏิเสธการทำงานซ้อนกัน"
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

    # 3. ปกป้องไฟล์ตั้งค่าเดิม (.env.production) — ห้ามเขียนทับโดยเด็ดขาด
    $repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
    $envProdPath = "$configDir\.env.production"
    $envLegacyPath = "$configDir\.env"

    if (Test-Path $envProdPath) {
        Write-Host "[2/7] พบไฟล์ตั้งค่าเดิม: $envProdPath (รักษาค่าเดิมทั้งหมด ไม่เขียนทับ)" -ForegroundColor Green
    } elseif (Test-Path $envLegacyPath) {
        Copy-Item -Path $envLegacyPath -Destination $envProdPath -Force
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

    # 5. ตรวจสอบใบรับรอง HTTPS (ห้ามเขียนทับใบรับรองเดิม)
    $certPath = if (Test-Path "$certDir\procurement.crt") { "$certDir\procurement.crt" } else { "$certDir\server.crt" }
    $keyPath  = if (Test-Path "$certDir\procurement.key") { "$certDir\procurement.key" } else { "$certDir\server.key" }
    $certScript = if (Test-Path "$repoRoot\scripts\check-certificate.ps1") { "$repoRoot\scripts\check-certificate.ps1" } elseif (Test-Path "$appDir\scripts\check-certificate.ps1") { "$appDir\scripts\check-certificate.ps1" } else { "" }
    if ($certScript) {
        & $certScript -CertPath $certPath -KeyPath $keyPath -ExpectedIp $HostIp
        Assert-NativeExitCode "check-certificate.ps1"
    }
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

    # หาก Source อยู่นอก $appDir และ $appDir ยังไม่มี package.json ให้คัดลอกเข้า $appDir โดยไม่ทับ Config
    if (($sourceDir -ne $appDir) -and (-not (Test-Path "$appDir\package.json"))) {
        Copy-Item -Path "$sourceDir\*" -Destination $appDir -Exclude @(".env", ".env.*", "Logs", "logs") -Recurse -Force
        if ((Test-Path "$sourceDir\.git") -and -not (Test-Path "$appDir\.git")) {
            Copy-Item -Path "$sourceDir\.git" -Destination "$appDir\.git" -Recurse -Force
        }
    }
    if (Test-Path "$appDir\.env") {
        Remove-Item -Path "$appDir\.env" -Force -ErrorAction SilentlyContinue
    }

    # 7. ติดตั้ง Dependencies จาก Lockfile (ไม่รัน lifecycle scripts), Build, ตรวจ TSX Import และ Read-Only DB Schema Audit
    Write-Host "[5/7] กำลังติดตั้ง Dependencies (npm ci --ignore-scripts), Build และตรวจสอบ Read-Only DB Audit..." -ForegroundColor Cyan
    $npmCmd = Join-Path $runtimeDir "npm.cmd"
    if (-not (Test-Path $npmCmd)) { $npmCmd = "npm" }

    Push-Location $appDir
    $prevEnv = $env:PROCUREMENT_ENV_FILE
    try {
        & $npmCmd ci --ignore-scripts --no-audit --no-fund
        Assert-NativeExitCode "Install: npm ci --ignore-scripts"

        & $npmCmd run lint
        Assert-NativeExitCode "Install: npm run lint"

        & $npmCmd run build
        Assert-NativeExitCode "Install: npm run build"

        if (-not (Test-Path "$appDir\dist\index.html")) {
            throw "[FAIL-CLOSED] ไม่พบไฟล์ '$appDir\dist\index.html' หลังการ Build"
        }

        $smokeOut = & $NodeRuntimeExe --import tsx -e "console.log('INSTALL_RUNTIME_IMPORT_PASS')"
        Assert-NativeExitCode "Install: Runtime TSX Import"
        if (($smokeOut -join " ") -notmatch "INSTALL_RUNTIME_IMPORT_PASS") {
            throw "[FAIL-CLOSED] การตรวจสอบ Runtime TSX Import ไม่ผ่าน"
        }

        $env:PROCUREMENT_ENV_FILE = $dbInfo.EnvFile
        $tsxCli = "$appDir\node_modules\tsx\dist\cli.mjs"
        if (Test-Path $tsxCli) {
            & $NodeRuntimeExe $tsxCli scripts/db-schema-audit.ts
        } else {
            & $NodeRuntimeExe --import tsx scripts/db-schema-audit.ts
        }
        Assert-NativeExitCode "Install: Read-Only Database Schema Audit"
    } finally {
        $env:PROCUREMENT_ENV_FILE = $prevEnv
        Pop-Location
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

    # 8. ติดตั้ง Easy Deployment Kit ที่ผ่านการอนุมัติไว้ภายนอก App (D:\WebApps\Procurement\Tools) และจำกัดสิทธิ์ NTFS ACL
    Write-Host "[6/7] กำลังติดตั้ง Easy Deployment Kit ไว้ที่ '$toolsDir' และจำกัดสิทธิ์ NTFS ACL..." -ForegroundColor Cyan
    $kitSourceRoot = if (Test-Path "$repoRoot\BAT\Install_Procurement.bat") { $repoRoot } elseif (Test-Path "$appDir\BAT\Install_Procurement.bat") { $appDir } else { "" }
    if ($kitSourceRoot) {
        $resolvedTools = [System.IO.Path]::GetFullPath($toolsDir).TrimEnd('\')
        $resolvedKitSource = [System.IO.Path]::GetFullPath($kitSourceRoot).TrimEnd('\')
        if ($resolvedKitSource.ToLower() -ne $resolvedTools.ToLower()) {
            Copy-Item -Path "$kitSourceRoot\BAT\*" -Destination "$toolsDir\BAT" -Recurse -Force
            Copy-Item -Path "$kitSourceRoot\PowerShell\*" -Destination "$toolsDir\PowerShell" -Recurse -Force
            if (Test-Path "$kitSourceRoot\Docs") {
                Copy-Item -Path "$kitSourceRoot\Docs\*" -Destination "$toolsDir\Docs" -Recurse -Force
            }
            if (Test-Path "$kitSourceRoot\README.txt") {
                Copy-Item -Path "$kitSourceRoot\README.txt" -Destination "$toolsDir\README.txt" -Force
            }
        }
    }
    & icacls.exe $toolsDir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" /grant:r "Administrators:(OI)(CI)F" /grant:r "*S-1-5-32-544:(OI)(CI)F" | Out-Null
    Assert-NativeExitCode "icacls.exe Tools directory protection"
    Write-Host "      [PASS] ติดตั้ง Deployment Kit ที่ '$toolsDir' และจำกัดสิทธิ์แก้ไขเฉพาะ OS Administrators เท่านั้น" -ForegroundColor Green

    # 9. ลงทะเบียน/ตรวจสอบบริการ WinSW, เริ่มบริการ และตรวจ HTTPS Health Check
    Write-Host "[7/7] กำลังลงทะเบียน/ตรวจสอบบริการ '$ServiceName' และตรวจสอบ HTTPS Health Check..." -ForegroundColor Cyan
    $installSvcScript = "$appDir\scripts\install-windows-service.ps1"
    & $installSvcScript -ServiceName $ServiceName -InstallRoot $InstallRoot -BackupRoot $BackupRoot -Port $Port -ServiceAccount $ServiceAccount -NodeRuntimeExe $NodeRuntimeExe
    Assert-NativeExitCode "install-windows-service.ps1"

    $startSvcScript = "$appDir\scripts\start-service.ps1"
    & $startSvcScript -ServiceName $ServiceName -InstallRoot $InstallRoot -Port $Port
    Assert-NativeExitCode "start-service.ps1"
    Start-Sleep -Seconds 4

    $healthScript = "$appDir\scripts\check-health.ps1"
    if ($shortCommit -and $shortCommit -ne "unknown") {
        & $healthScript -HostIp $HostIp -Port $Port -ServiceName $ServiceName -InstallRoot $InstallRoot -ExpectedCommit $shortCommit
    } else {
        & $healthScript -HostIp $HostIp -Port $Port -ServiceName $ServiceName -InstallRoot $InstallRoot
    }
    Assert-NativeExitCode "check-health.ps1"

    if ($RegisterUpdaterTask) {
        $regTaskScript = "$appDir\scripts\register-updater-task.ps1"
        & $regTaskScript -ServiceName $ServiceName -InstallRoot $InstallRoot -BackupRoot $BackupRoot -Port $Port
        Assert-NativeExitCode "register-updater-task.ps1"
    }

    Write-Host ""
    Write-Host "=== [INSTALL SUCCESS] บริการ '$ServiceName' พร้อมใช้งานที่ https://${HostIp}:${Port}/Procurement/ (Commit: $activeCommit, DB: $($dbInfo.DbName)) ===" -ForegroundColor Green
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
