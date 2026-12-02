@echo off
chcp 65001 >nul
REM =============================================================================
REM Samchuk Hospital Procurement Standalone — Easy Deployment Kit (SAM-DEV V1.3)
REM File: BAT/Restart_Procurement.bat
REM Purpose: รีสตาร์ทเฉพาะบริการ ProcurementStandalone หลังได้รับการยืนยัน และตรวจ Health Check
REM Target Server: Windows Server 2025 (10.2.0.23:4102) | Service: ProcurementStandalone
REM =============================================================================
SETLOCAL EnableDelayedExpansion

ECHO ============================================================================
ECHO   [SAM-DEV V1.3] รีสตาร์ทบริการระบบทะเบียนคุมพัสดุ (Restart Service)
ECHO   Service: ProcurementStandalone ^| Port: 4102
ECHO ============================================================================

SET "SCRIPT_PATH=%~dp0..\PowerShell\Restart.ps1"
IF NOT EXIST "%SCRIPT_PATH%" (
    ECHO [ข้อผิดพลาด / ERROR] ไม่พบสคริปต์ PowerShell: "%SCRIPT_PATH%"
    IF "%PROCUREMENT_NON_INTERACTIVE%"=="" PAUSE
    EXIT /B 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_PATH%" %*
SET "EXIT_CODE=%ERRORLEVEL%"

IF %EXIT_CODE% NEQ 0 (
    ECHO.
    ECHO [RESTART FAILED / รีสตาร์ทไม่สำเร็จ] Exit Code: %EXIT_CODE%
    IF "%PROCUREMENT_NON_INTERACTIVE%"=="" PAUSE
    EXIT /B %EXIT_CODE%
)

ECHO.
ECHO [RESTART SUCCESS / รีสตาร์ทบริการและตรวจสอบ Health Check สำเร็จ]
IF "%PROCUREMENT_NON_INTERACTIVE%"=="" PAUSE
EXIT /B 0
