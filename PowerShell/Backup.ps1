# =============================================================================
# Samchuk Hospital Procurement Standalone — Easy Deployment Kit (SAM-DEV V1.3)
# File: PowerShell/Backup.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23:4102)
# =============================================================================
#
# มาตรฐาน SAM-DEV V1.3 (P0-04 Operation Lock & P1-02 Backup Verification):
#   1. ป้องกันการทำงานชนกับ Install / Update / Rollback / Restart ด้วย Operation Lock
#      - รองรับการถูกเรียกจาก Update.ps1 / Rollback.ps1 ผ่าน -ParentLockOwnerId โดยไม่เกิด Deadlock
#      - ปล่อยหรือลบ Lock ได้เฉพาะโปรเซสที่เป็นเจ้าของ Lock ($ownsLock -and ownerId ตรงกัน) เท่านั้น
#      - หากพบ Lock ค้าง จะแจ้งรายละเอียดเจ้าของ Lock ให้ผู้ดูแลทราบโดยไม่ลบ Lock อัตโนมัติ
#   2. จำกัดสิทธิ์ NTFS ACL (เฉพาะ SYSTEM และ Administrators) บนโฟลเดอร์สำรองข้อมูล
#      และโฟลเดอร์ Config *ก่อน* คัดลอกไฟล์ความลับ (.env.production)
#   3. ตรวจสอบความสมบูรณ์ของชุดสำรองข้อมูลครบทุกส่วนที่จำเป็นต่อการกู้คืน:
#      - Application Core & Frontend Assets (package.json, package-lock.json, server.ts, dist/index.html, dist/assets/*)
#      - Git Repository (.git/HEAD และ git rev-parse --verify HEAD ตรงกับ Commit ต้นทาง)
#      - Config (.env.production SHA-256 ตรงกับไฟล์ต้นทาง)
#      - Runtime Dependencies (node_modules/tsx, express, mysql2)
#   4. ตรวจสอบ $LASTEXITCODE ของทุกคำสั่ง Native แบบ Fail-Closed
# =============================================================================

param(
    [string]$ServiceName       = "ProcurementStandalone",
    [string]$InstallRoot       = "D:\WebApps\Procurement",
    [string]$BackupRoot        = "D:\Backups\Procurement",
    [int]$Port                 = 4102,
    [string]$NodeRuntimeExe    = "D:\WebApps\Procurement\Runtime\node-v22.23.5-win-x64\node.exe",
    [string]$ParentLockOwnerId = "",
    [switch]$PassThruPath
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
        $lines = Get-Content -Path $envPath -Encoding UTF8
        foreach ($line in $lines) {
            if ($line -match '^\s*(?:PROCUREMENT_DB_HOST|DB_HOST)\s*=\s*(.+)$') {
                $dbHost = $matches[1].Trim().Trim('"').Trim("'")
            }
            if ($line -match '^\s*(?:PROCUREMENT_DB_NAME|DB_NAME)\s*=\s*(.+)$') {
                $dbName = $matches[1].Trim().Trim('"').Trim("'")
            }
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

$timestamp = Get-Date -Format "yyyyMMdd_HHmmss"
$appDir = "$InstallRoot\App"
$configDir = "$InstallRoot\Config"
$serviceDir = "$InstallRoot\Service"

if (-not (Test-Path $configDir)) {
    New-Item -ItemType Directory -Path $configDir -Force | Out-Null
}

$lockFilePath = "$configDir\deployment-operation.lock"
$lockStream = $null
$ownsLock = $false
$lockOwnerId = [guid]::NewGuid().ToString()

try {
    # -------------------------------------------------------------------------
    # P0-04: Operation Lock (รองรับทั้งรันเดี่ยว และถูกเรียกจาก Update/Rollback ผ่าน -ParentLockOwnerId)
    # -------------------------------------------------------------------------
    if ($ParentLockOwnerId) {
        if (-not (Test-Path $lockFilePath)) {
            throw "[FAIL-CLOSED] P0-04 Lock Error: ระบุ -ParentLockOwnerId แต่ไม่พบไฟล์ล็อก '$lockFilePath'"
        }
        $rawLock = [System.IO.File]::ReadAllText($lockFilePath, [System.Text.Encoding]::UTF8)
        $lockObj = $rawLock | ConvertFrom-Json
        if (-not $lockObj.ownerId -or ($lockObj.ownerId -ne $ParentLockOwnerId)) {
            throw "[FAIL-CLOSED] P0-04 Lock Error: รหัสเจ้าของ Lock ปัจจุบัน ($($lockObj.ownerId)) ไม่ตรงกับ ParentLockOwnerId ($ParentLockOwnerId)"
        }
        $ownsLock = $false
    } else {
        if (Test-Path $lockFilePath) {
            $lockSummary = Read-ExistingLockSummary -LockPath $lockFilePath
            throw "[FAIL-CLOSED] P0-04 Lock Conflict: พบไฟล์ล็อกการทำงานค้างอยู่ที่ '$lockFilePath' ($lockSummary) กรุณาตรวจสอบว่างานดังกล่าวยังทำงานอยู่หรือไม่ ห้ามลบไฟล์ล็อกอัตโนมัติโดยไม่ตรวจสอบเจ้าของ"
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
                operation = "BACKUP"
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
            throw "[FAIL-CLOSED] P0-04 Lock Conflict: ไม่สามารถจอง Operation Lock ได้ เนื่องจากมีงานอื่นกำลังทำงานอยู่ ($lockSummary)"
        }
    }

    if (-not (Test-Path $appDir)) {
        throw "[FAIL-CLOSED] ไม่พบโฟลเดอร์ระบบ '$appDir'"
    }
    if (-not (Test-Path "$appDir\package.json")) {
        throw "[FAIL-CLOSED] ไม่พบไฟล์ '$appDir\package.json'"
    }
    if (-not (Test-Path "$appDir\.git")) {
        throw "[FAIL-CLOSED] ไม่พบโฟลเดอร์ Git Repository '$appDir\.git' ซึ่งจำเป็นต่อการตรวจสอบและกู้คืน"
    }

    if (Test-Path $NodeRuntimeExe) {
        $env:PATH = "$(Split-Path -Parent $NodeRuntimeExe);$env:PATH"
    }

    $gitCommit = "unknown"
    Push-Location $appDir
    try {
        $headSha = (& git rev-parse --verify HEAD 2>$null)
        Assert-NativeExitCode "git rev-parse --verify HEAD (Source App)"
        if ($headSha) {
            $gitCommit = $headSha.Trim()
        }
    } finally {
        Pop-Location
    }

    if ($gitCommit -eq "unknown" -or -not $gitCommit) {
        throw "[FAIL-CLOSED] ไม่สามารถอ่านค่า Git Commit HEAD จาก '$appDir' ได้"
    }

    $shortCommit = if ($gitCommit.Length -ge 7) { $gitCommit.Substring(0, 7) } else { $gitCommit }
    $dbInfo = Read-SafeDbTargetInfo -ConfigDir $configDir
    if (-not $dbInfo.EnvFile -or -not (Test-Path $dbInfo.EnvFile)) {
        throw "[FAIL-CLOSED] ไม่พบไฟล์ Config ต้นทางที่ '$configDir\.env.production' หรือ '$configDir\.env'"
    }

    Write-Host "=== [SAM-DEV V1.3] กำลังสำรองข้อมูล Application, Git, Config และ Runtime Dependencies ===" -ForegroundColor Cyan
    Write-Host "  Application Root : $appDir"
    Write-Host "  Git Commit       : $gitCommit"
    Write-Host "  Database Target  : $($dbInfo.DbName) @ $($dbInfo.DbHost) [$($dbInfo.Mode)]"

    # -------------------------------------------------------------------------
    # P1-02: สร้างโฟลเดอร์สำรองข้อมูล และจำกัดสิทธิ์ NTFS ACL *ก่อน* คัดลอกไฟล์ความลับ (Secrets)
    # -------------------------------------------------------------------------
    $releasesRoot = "$BackupRoot\Releases"
    if (-not (Test-Path $releasesRoot)) {
        New-Item -ItemType Directory -Path $releasesRoot -Force | Out-Null
    }
    & icacls.exe $releasesRoot /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" /grant:r "Administrators:(OI)(CI)F" /grant:r "*S-1-5-32-544:(OI)(CI)F" | Out-Null
    Assert-NativeExitCode "icacls.exe ACL protection on $releasesRoot"

    $targetBackupDir = "$releasesRoot\Release_${timestamp}_${shortCommit}"
    New-Item -ItemType Directory -Path $targetBackupDir -Force | Out-Null
    New-Item -ItemType Directory -Path "$targetBackupDir\App" -Force | Out-Null
    New-Item -ItemType Directory -Path "$targetBackupDir\Config" -Force | Out-Null
    New-Item -ItemType Directory -Path "$targetBackupDir\Service" -Force | Out-Null

    # จำกัด ACL บน $targetBackupDir และ $targetBackupDir\Config ก่อนคัดลอกไฟล์ .env.production
    & icacls.exe $targetBackupDir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" /grant:r "Administrators:(OI)(CI)F" /grant:r "*S-1-5-32-544:(OI)(CI)F" | Out-Null
    Assert-NativeExitCode "icacls.exe pre-copy ACL hardening on $targetBackupDir"

    & icacls.exe "$targetBackupDir\Config" /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" /grant:r "Administrators:(OI)(CI)F" /grant:r "*S-1-5-32-544:(OI)(CI)F" | Out-Null
    Assert-NativeExitCode "icacls.exe pre-copy ACL hardening on $targetBackupDir\Config"
    Write-Host "  [PASS] จำกัดสิทธิ์ NTFS ACL (SYSTEM & Administrators Only) บนโฟลเดอร์สำรองข้อมูลก่อนคัดลอก Secrets เรียบร้อยแล้ว" -ForegroundColor Green

    # -------------------------------------------------------------------------
    # 1. สำรองไฟล์ Application, Git Repository และ Runtime Dependencies
    # -------------------------------------------------------------------------
    Copy-Item -Path "$appDir\*" -Destination "$targetBackupDir\App" -Exclude @(".env", ".env.*", "Logs", "logs") -Recurse -Force
    if ((Test-Path "$appDir\.git") -and -not (Test-Path "$targetBackupDir\App\.git")) {
        Copy-Item -Path "$appDir\.git" -Destination "$targetBackupDir\App\.git" -Recurse -Force
    }

    # -------------------------------------------------------------------------
    # 2. สำรอง Config และ Service XML (หลังจากโฟลเดอร์ Config ถูกล็อก ACL แล้วเท่านั้น)
    # -------------------------------------------------------------------------
    $sourceConfigHash = (Get-FileHash -Path $dbInfo.EnvFile -Algorithm SHA256).Hash.ToLower()
    if (Test-Path "$configDir\.env.production") {
        Copy-Item -Path "$configDir\.env.production" -Destination "$targetBackupDir\Config\.env.production" -Force
    }
    if (Test-Path "$configDir\.env") {
        Copy-Item -Path "$configDir\.env" -Destination "$targetBackupDir\Config\.env" -Force
    }
    if (Test-Path "$configDir\approved-releases.json") {
        Copy-Item -Path "$configDir\approved-releases.json" -Destination "$targetBackupDir\Config\approved-releases.json" -Force
    }
    if (Test-Path "$serviceDir\$ServiceName.xml") {
        Copy-Item -Path "$serviceDir\$ServiceName.xml" -Destination "$targetBackupDir\Service\$ServiceName.xml" -Force
    }

    # -------------------------------------------------------------------------
    # 3. ตรวจสอบความสมบูรณ์ของ Application, Git, Config และ Runtime Dependencies (P1-02)
    # -------------------------------------------------------------------------
    $pkgFile       = "$targetBackupDir\App\package.json"
    $lockFile      = "$targetBackupDir\App\package-lock.json"
    $serverFile    = "$targetBackupDir\App\server.ts"
    $dbBackendFile = "$targetBackupDir\App\backend\db.ts"
    $distIndexFile = "$targetBackupDir\App\dist\index.html"
    $gitHeadFile   = "$targetBackupDir\App\.git\HEAD"
    $tsxCliFile    = "$targetBackupDir\App\node_modules\tsx\dist\cli.mjs"
    $expressPkg    = "$targetBackupDir\App\node_modules\express\package.json"
    $mysql2Pkg     = "$targetBackupDir\App\node_modules\mysql2\package.json"

    foreach ($reqFile in @($pkgFile, $lockFile, $serverFile, $dbBackendFile, $distIndexFile, $gitHeadFile, $tsxCliFile, $expressPkg, $mysql2Pkg)) {
        if (-not (Test-Path $reqFile)) {
            throw "[FAIL-CLOSED] P1-02 Backup Verification Failed: ไม่พบไฟล์สำคัญในชุดสำรองข้อมูล '$reqFile'"
        }
        $itemInfo = Get-Item -Path $reqFile -Force
        if (-not $itemInfo.PSIsContainer -and $itemInfo.Length -le 0) {
            throw "[FAIL-CLOSED] P1-02 Backup Verification Failed: ไฟล์สำรองมีขนาด 0 ไบต์ '$reqFile'"
        }
    }

    $backedUpAssets = Get-ChildItem -Path "$targetBackupDir\App\dist\assets" -File -ErrorAction SilentlyContinue
    if (-not $backedUpAssets -or $backedUpAssets.Count -eq 0) {
        throw "[FAIL-CLOSED] P1-02 Backup Verification Failed: ไม่พบไฟล์ Frontend Bundles ใน '$targetBackupDir\App\dist\assets'"
    }

    # ตรวจสอบความสมบูรณ์ของ Git Repository ในชุดสำรองข้อมูล
    Push-Location "$targetBackupDir\App"
    try {
        $backupGitHead = (& git rev-parse --verify HEAD 2>$null)
        Assert-NativeExitCode "git rev-parse --verify HEAD (Backed-up App)"
        if ($backupGitHead.Trim().ToLower() -ne $gitCommit.ToLower()) {
            throw "[FAIL-CLOSED] P1-02 Backup Verification Failed: Git HEAD ในชุดสำรอง ($($backupGitHead.Trim())) ไม่ตรงกับต้นทาง ($gitCommit)"
        }
    } finally {
        Pop-Location
    }
    Write-Host "  [PASS] ตรวจสอบ Git Repository (.git) และ Commit ($gitCommit) ในชุดสำรองข้อมูลผ่านแล้ว" -ForegroundColor Green

    # ตรวจสอบความสมบูรณ์ของไฟล์ Config ในชุดสำรองข้อมูล
    $backedUpConfigFile = if (Test-Path "$targetBackupDir\Config\.env.production") { "$targetBackupDir\Config\.env.production" } else { "$targetBackupDir\Config\.env" }
    if (-not (Test-Path $backedUpConfigFile)) {
        throw "[FAIL-CLOSED] P1-02 Backup Verification Failed: ไม่พบไฟล์ Config ใน '$targetBackupDir\Config'"
    }
    $backedUpConfigHash = (Get-FileHash -Path $backedUpConfigFile -Algorithm SHA256).Hash.ToLower()
    if ($backedUpConfigHash -ne $sourceConfigHash) {
        throw "[FAIL-CLOSED] P1-02 Backup Verification Failed: SHA-256 ของไฟล์ Config ในชุดสำรองไม่ตรงกับต้นทาง"
    }
    Write-Host "  [PASS] ตรวจสอบ Config Backup และ Runtime Dependencies (node_modules) ผ่านแล้ว" -ForegroundColor Green

    # -------------------------------------------------------------------------
    # 4. คำนวณ SHA-256 Checksum และบันทึก Manifest
    # -------------------------------------------------------------------------
    $pkgHash       = (Get-FileHash -Path $pkgFile -Algorithm SHA256).Hash.ToLower()
    $lockHash      = (Get-FileHash -Path $lockFile -Algorithm SHA256).Hash.ToLower()
    $serverHash    = (Get-FileHash -Path $serverFile -Algorithm SHA256).Hash.ToLower()
    $distIndexHash = (Get-FileHash -Path $distIndexFile -Algorithm SHA256).Hash.ToLower()

    $manifest = [ordered]@{
        backedUpAt          = (Get-Date).ToString("o")
        gitCommit           = $gitCommit
        shortCommit         = $shortCommit
        buildVersion        = "2.0.0-${shortCommit}"
        serviceName         = $ServiceName
        port                = $Port
        databaseHost        = $dbInfo.DbHost
        databaseTarget      = $dbInfo.DbName
        databaseMode        = $dbInfo.Mode
        packageJsonSha256   = $pkgHash
        packageLockSha256   = $lockHash
        serverTsSha256      = $serverHash
        distIndexSha256     = $distIndexHash
        configEnvSha256     = $backedUpConfigHash
        hasGitRepo          = $true
        hasNodeModules      = $true
        frontendAssetCount  = $backedUpAssets.Count
    } | ConvertTo-Json -Depth 4

    Set-Content -Path "$targetBackupDir\release_metadata.json" -Value $manifest -Encoding UTF8
    Set-Content -Path "$targetBackupDir\backup_manifest.json" -Value $manifest -Encoding UTF8
    Set-Content -Path "$targetBackupDir\App\release_metadata.json" -Value $manifest -Encoding UTF8

    $manifestHash = (Get-FileHash -Path "$targetBackupDir\backup_manifest.json" -Algorithm SHA256).Hash.ToLower()
    Set-Content -Path "$targetBackupDir\backup_manifest.sha256" -Value "$manifestHash  backup_manifest.json" -Encoding UTF8

    # ตรวจสอบ SHA-256 ซ้ำจากดิสก์
    $verifyPkgHash = (Get-FileHash -Path $pkgFile -Algorithm SHA256).Hash.ToLower()
    $verifyManifestHash = (Get-FileHash -Path "$targetBackupDir\backup_manifest.json" -Algorithm SHA256).Hash.ToLower()
    if (($verifyPkgHash -ne $pkgHash) -or ($verifyManifestHash -ne $manifestHash)) {
        throw "[FAIL-CLOSED] P1-02 Backup Verification Failed: ตรวจสอบ SHA-256 ของชุดสำรองข้อมูลไม่ตรงกัน"
    }

    Write-Host "=== [BACKUP SUCCESS] สำรองข้อมูลและตรวจสอบความสมบูรณ์สำเร็จ: $targetBackupDir (SHA-256: $manifestHash) ===" -ForegroundColor Green
    if ($PassThruPath) {
        Write-Output $targetBackupDir
    }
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
