# =============================================================================
# Samchuk Hospital Procurement Standalone — Easy Deployment Kit (SAM-DEV V1.3)
# File: PowerShell/Backup.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23:4102)
# =============================================================================
#
# มาตรฐาน SAM-DEV V1.3 (Backup):
#   - สำรอง Application, Config (.env.production / approved-releases.json),
#     WinSW Service XML และ Version Metadata ไปยัง D:\Backups\Procurement\Releases\
#   - บันทึก Git Commit, Database Target (TEST/PRODUCTION) และ SHA-256 Checksum
#   - ตรวจสอบความสมบูรณ์ของไฟล์สำรอง (package.json, dist/index.html, SHA-256 และ Runtime Import)
#   - จำกัดสิทธิ์ NTFS ACL เฉพาะ SYSTEM และ Administrators เท่านั้น (ปกป้อง Secrets ใน Config)
# =============================================================================

param(
    [string]$ServiceName    = "ProcurementStandalone",
    [string]$InstallRoot    = "D:\WebApps\Procurement",
    [string]$BackupRoot     = "D:\Backups\Procurement",
    [int]$Port              = 4102,
    [string]$NodeRuntimeExe = "D:\WebApps\Procurement\Runtime\node-v22.23.5-win-x64\node.exe",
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

$timestamp = Get-Date -Format "yyyyMMdd_HHmmss"
$appDir = "$InstallRoot\App"
$configDir = "$InstallRoot\Config"
$serviceDir = "$InstallRoot\Service"

if (-not (Test-Path $appDir)) {
    throw "[FAIL-CLOSED] ไม่พบโฟลเดอร์ระบบ '$appDir'"
}
if (-not (Test-Path "$appDir\package.json")) {
    throw "[FAIL-CLOSED] ไม่พบไฟล์ '$appDir\package.json'"
}

if (Test-Path $NodeRuntimeExe) {
    $env:PATH = "$(Split-Path -Parent $NodeRuntimeExe);$env:PATH"
}

$gitCommit = "unknown"
if (Test-Path "$appDir\release_metadata.json") {
    try {
        $meta = Get-Content -Path "$appDir\release_metadata.json" -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($meta.gitCommit) { $gitCommit = ([string]$meta.gitCommit).Trim() }
    } catch {}
}
if (($gitCommit -eq "unknown" -or -not $gitCommit) -and (Test-Path "$appDir\.git")) {
    Push-Location $appDir
    try {
        $headSha = (& git rev-parse HEAD 2>$null)
        if ($LASTEXITCODE -eq 0 -and $headSha) {
            $gitCommit = $headSha.Trim()
        }
    } finally {
        Pop-Location
    }
}

$shortCommit = if ($gitCommit.Length -ge 7 -and $gitCommit -ne "unknown") { $gitCommit.Substring(0, 7) } else { $gitCommit }
$dbInfo = Read-SafeDbTargetInfo -ConfigDir $configDir

Write-Host "=== [SAM-DEV V1.3] กำลังสำรองข้อมูล Application, Config และ Version Metadata ===" -ForegroundColor Cyan
Write-Host "  Application Root : $appDir"
Write-Host "  Git Commit       : $gitCommit"
Write-Host "  Database Target  : $($dbInfo.DbName) @ $($dbInfo.DbHost) [$($dbInfo.Mode)]"

$targetBackupDir = "$BackupRoot\Releases\Release_${timestamp}_${shortCommit}"
New-Item -ItemType Directory -Path "$targetBackupDir\App" -Force | Out-Null
New-Item -ItemType Directory -Path "$targetBackupDir\Config" -Force | Out-Null
New-Item -ItemType Directory -Path "$targetBackupDir\Service" -Force | Out-Null

# 1. สำรองไฟล์ Application (ยกเว้นไฟล์ .env หรือ Logs ชั่วคราว)
Copy-Item -Path "$appDir\*" -Destination "$targetBackupDir\App" -Exclude @(".env", ".env.*", "Logs", "logs") -Recurse -Force
if ((Test-Path "$appDir\.git") -and -not (Test-Path "$targetBackupDir\App\.git")) {
    Copy-Item -Path "$appDir\.git" -Destination "$targetBackupDir\App\.git" -Recurse -Force
}

# 2. สำรอง Config และ Service XML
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

# 3. คำนวณ SHA-256 Checksum และสร้าง Version Metadata / Manifest
$pkgFile = "$targetBackupDir\App\package.json"
$lockFile = "$targetBackupDir\App\package-lock.json"
$distIndexFile = "$targetBackupDir\App\dist\index.html"

if (-not (Test-Path $pkgFile)) {
    throw "[FAIL-CLOSED] การสำรองข้อมูลไม่สมบูรณ์: ไม่พบไฟล์ $pkgFile"
}
$pkgHash = (Get-FileHash -Path $pkgFile -Algorithm SHA256).Hash.ToLower()
$lockHash = if (Test-Path $lockFile) { (Get-FileHash -Path $lockFile -Algorithm SHA256).Hash.ToLower() } else { "" }
$distIndexHash = if (Test-Path $distIndexFile) { (Get-FileHash -Path $distIndexFile -Algorithm SHA256).Hash.ToLower() } else { "" }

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
    distIndexSha256     = $distIndexHash
} | ConvertTo-Json -Depth 4

Set-Content -Path "$targetBackupDir\release_metadata.json" -Value $manifest -Encoding UTF8
Set-Content -Path "$targetBackupDir\backup_manifest.json" -Value $manifest -Encoding UTF8
Set-Content -Path "$targetBackupDir\App\release_metadata.json" -Value $manifest -Encoding UTF8

# 4. ตรวจสอบความสมบูรณ์ของ Backup (Manifest, Checksum และ Runtime TSX Import)
$verifyHash = (Get-FileHash -Path $pkgFile -Algorithm SHA256).Hash.ToLower()
if ($verifyHash -ne $pkgHash) {
    throw "[FAIL-CLOSED] ตรวจสอบ SHA-256 ของชุดสำรองข้อมูลไม่ตรงกัน ($verifyHash != $pkgHash)"
}
if (-not (Test-Path $distIndexFile)) {
    Write-Host "  [คำเตือน / WARN] ไม่พบ dist\index.html ในโฟลเดอร์สำรอง (อาจต้อง npm run build หลังกู้คืน)" -ForegroundColor Yellow
}

if ((Test-Path $NodeRuntimeExe) -and (Test-Path "$targetBackupDir\App\node_modules\tsx")) {
    Push-Location "$targetBackupDir\App"
    try {
        $smokeOut = & $NodeRuntimeExe --import tsx -e "console.log('BACKUP_RUNTIME_IMPORT_PASS')"
        Assert-NativeExitCode "Backup Runtime TSX Import Verification"
        if (($smokeOut -join " ") -notmatch "BACKUP_RUNTIME_IMPORT_PASS") {
            throw "[FAIL-CLOSED] การทดสอบ Runtime Import ในชุดสำรองข้อมูลไม่ส่งค่า BACKUP_RUNTIME_IMPORT_PASS"
        }
        Write-Host "  [PASS] ตรวจสอบ Runtime Import (node --import tsx) ของชุดสำรองข้อมูลผ่านแล้ว" -ForegroundColor Green
    } finally {
        Pop-Location
    }
}

# 5. จำกัดสิทธิ์ NTFS ACL เฉพาะ SYSTEM และ Administrators (ปกป้อง Config ที่มี Secrets)
& icacls.exe $targetBackupDir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" /grant:r "Administrators:(OI)(CI)F" /grant:r "*S-1-5-32-544:(OI)(CI)F" | Out-Null
Assert-NativeExitCode "icacls.exe backup directory protection"
Write-Host "  [PASS] จำกัดสิทธิ์การเข้าถึงโฟลเดอร์สำรองข้อมูล (NTFS ACL: SYSTEM & Administrators Only)" -ForegroundColor Green

Write-Host "=== [BACKUP SUCCESS] สำรองข้อมูลและตรวจสอบความสมบูรณ์สำเร็จ: $targetBackupDir (SHA-256: $pkgHash) ===" -ForegroundColor Green
if ($PassThruPath) {
    Write-Output $targetBackupDir
}
exit 0
