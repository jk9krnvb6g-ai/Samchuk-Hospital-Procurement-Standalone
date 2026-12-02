@echo off
chcp 65001 >nul
REM =============================================================================
REM Samchuk Hospital Procurement Standalone — Easy Deployment Kit (SAM-DEV V1.3)
REM File: BAT/Backup_Procurement.bat
REM Purpose: สำรองข้อมูล Application, Config และ Version Metadata พร้อมตรวจสอบความสมบูรณ์
REM Target Server: Windows Server 2025 (10.2.0.23:4102) | Backup Root: D:\Backups\Procurement
REM =============================================================================
SETLOCAL EnableDelayedExpansion

ECHO ============================================================================
ECHO   [SAM-DEV V1.3] สำรองระบบทะเบียนคุมพัสดุ (Application ^& Config Backup)
ECHO   Service: ProcurementStandalone ^| Backup Root: D:\Backups\Procurement
ECHO ============================================================================

SET "SCRIPT_PATH=%~dp0..\PowerShell\Backup.ps1"
IF NOT EXIST "%SCRIPT_PATH%" (
    ECHO [ข้อผิดพลาด / ERROR] ไม่พบสคริปต์ PowerShell: "%SCRIPT_PATH%"
    IF "%PROCUREMENT_NON_INTERACTIVE%"=="" PAUSE
    EXIT /B 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_PATH%" %*
SET "EXIT_CODE=%ERRORLEVEL%"

IF %EXIT_CODE% NEQ 0 (
    ECHO.
    ECHO [BACKUP FAILED / สำรองข้อมูลไม่สำเร็จ] Exit Code: %EXIT_CODE%
    IF "%PROCUREMENT_NON_INTERACTIVE%"=="" PAUSE
    EXIT /B %EXIT_CODE%
)

ECHO.
ECHO [BACKUP SUCCESS / สำรองข้อมูลและตรวจสอบความสมบูรณ์สำเร็จ]
IF "%PROCUREMENT_NON_INTERACTIVE%"=="" PAUSE
EXIT /B 0
