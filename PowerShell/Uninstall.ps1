# =============================================================================
# Samchuk Hospital Procurement Standalone — Easy Deployment Kit (SAM-DEV V1.3)
# File: PowerShell/Uninstall.ps1
# Target OS: Windows Server 2025 Standard (10.2.0.23:4102)
# =============================================================================
#
# มาตรฐาน SAM-DEV V1.3 (Uninstall Service — P0-01, P0-04):
#   - ป้องกันการทำงานชนกับงานอื่นด้วย Operation Lock (ปล่อย Lock เฉพาะเจ้าของ Lock)
#   - ห้ามเรียกใช้สคริปต์ PowerShell จากโฟลเดอร์ Application ($InstallRoot\App) ด้วยสิทธิ์สูงโดยอัตโนมัติ
#   - หยุดและถอนการลงทะเบียนเฉพาะ Windows Service 'ProcurementStandalone'
#   - ลบ Scheduled Task ที่เกี่ยวข้อง (หากมี)
#   - ห้ามลบฐานข้อมูล, Config (D:\WebApps\Procurement\Config),
#     ใบรับรอง HTTPS (D:\WebApps\Procurement\Certs) หรือชุดสำรองข้อมูล (D:\Backups\Procurement)
# =============================================================================

param(
    [string]$ServiceName     = "ProcurementStandalone",
    [string]$TaskName        = "ProcurementStandaloneUpdater",
    [string]$BuilderTaskName = "ProcurementStandaloneLowPrivBuilder",
    [string]$InstallRoot     = "D:\WebApps\Procurement",
    [string]$BackupRoot      = "D:\Backups\Procurement",
    [int]$Port               = 4102,
    [switch]$Force
)

$ErrorActionPreference = "Stop"

function Assert-NativeExitCode {
    param([string]$Context)
    if ($LASTEXITCODE -ne 0) {
        throw "[FAIL-CLOSED] คำสั่งล้มเหลวระหว่าง '$Context' (Exit Code: $LASTEXITCODE)"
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

$configDir = "$InstallRoot\Config"
if (-not (Test-Path $configDir)) {
    New-Item -ItemType Directory -Path $configDir -Force | Out-Null
}
$lockFilePath = "$configDir\deployment-operation.lock"
$lockStream = $null
$ownsLock = $false
$lockOwnerId = [guid]::NewGuid().ToString()

try {
    if (Test-Path $lockFilePath) {
        $lockSummary = Read-ExistingLockSummary -LockPath $lockFilePath
        throw "[FAIL-CLOSED] P0-04 Lock Conflict: พบไฟล์ล็อกการทำงานค้างอยู่ที่ '$lockFilePath' ($lockSummary) ห้ามลบไฟล์ล็อกอัตโนมัติ"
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
            operation = "UNINSTALL"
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
        throw "[FAIL-CLOSED] P0-04 Lock Conflict: มีงานอื่นกำลังทำงานอยู่ ($lockSummary)"
    }

    Write-Host "=== [SAM-DEV V1.3] ถอนการติดตั้งบริการ '$ServiceName' (รักษาฐานข้อมูล, Config, Certs และ Backups) ===" -ForegroundColor Cyan

    if (-not $Force) {
        $confirm = Read-Host "ยืนยันการถอนการติดตั้งบริการ '$ServiceName' หรือไม่? (ข้อมูลและ Config จะไม่ถูกลบ) พิมพ์ YES เพื่อยืนยัน"
        if ($confirm.Trim().ToUpper() -ne "YES") {
            Write-Host "[ยกเลิก / CANCELLED] ยกเลิกการถอนการติดตั้งบริการ" -ForegroundColor Yellow
            exit 1
        }
    }

    # 1. ลบ Scheduled Tasks หากเคยลงทะเบียนไว้
    foreach ($tName in @($TaskName, $BuilderTaskName, "ProcurementStandaloneBuilder")) {
        $taskCheck = & schtasks.exe /Query /TN $tName 2>$null
        if ($LASTEXITCODE -eq 0) {
            & schtasks.exe /Delete /TN $tName /F | Out-Null
            Assert-NativeExitCode "schtasks.exe /Delete $tName"
            Write-Host "ลบ Scheduled Task: $tName เรียบร้อยแล้ว" -ForegroundColor Green
        }
    }

    # 2. หยุดและถอนการลงทะเบียนเฉพาะบริการ ProcurementStandalone โดยไม่เรียกสคริปต์ใน $InstallRoot\App
    $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if ($svc) {
        if ($svc.Status -ne 'Stopped') {
            Stop-Service -Name $ServiceName -Force
            $svc.WaitForStatus('Stopped', (New-TimeSpan -Seconds 30))
        }
        $serviceExe = "$InstallRoot\Service\$ServiceName.exe"
        if (Test-Path $serviceExe) {
            & $serviceExe uninstall
            Assert-NativeExitCode "WinSW service uninstall ($serviceExe uninstall)"
        }
    }

    Write-Host "=== [UNINSTALL COMPLETE] ถอนการลงทะเบียนบริการ '$ServiceName' สำเร็จ (ฐานข้อมูล, '$InstallRoot\Config', '$InstallRoot\Certs' และ '$BackupRoot' ถูกรักษาไว้อย่างปลอดภัย) ===" -ForegroundColor Green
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
