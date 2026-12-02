@echo off
chcp 65001 >nul
REM =============================================================================
REM Samchuk Hospital Procurement Standalone — Easy Deployment Kit (SAM-DEV V1.3)
REM File: BAT/Check_Procurement.bat
REM Purpose: ตรวจสอบสถานะระบบแบบ Read-only (Service, Port 4102, HTTPS, DB Target, Commit, Error Log)
REM Target Server: Windows Server 2025 (10.2.0.23:4102) | Service: ProcurementStandalone
REM =============================================================================
SETLOCAL EnableDelayedExpansion

ECHO ============================================================================
ECHO   [SAM-DEV V1.3] ตรวจสอบสถานะระบบทะเบียนคุมพัสดุ (Read-Only Health Check)
ECHO   Service: ProcurementStandalone ^| Port: 4102
ECHO ============================================================================

SET "SCRIPT_PATH=%~dp0..\PowerShell\Check.ps1"
IF NOT EXIST "%SCRIPT_PATH%" (
    ECHO [ข้อผิดพลาด / ERROR] ไม่พบสคริปต์ PowerShell: "%SCRIPT_PATH%"
    IF "%PROCUREMENT_NON_INTERACTIVE%"=="" PAUSE
    EXIT /B 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_PATH%" %*
SET "EXIT_CODE=%ERRORLEVEL%"

IF %EXIT_CODE% NEQ 0 (
    ECHO.
    ECHO [CHECK FAILED / ตรวจพบข้อผิดพลาดของระบบ] Exit Code: %EXIT_CODE%
    IF "%PROCUREMENT_NON_INTERACTIVE%"=="" PAUSE
    EXIT /B %EXIT_CODE%
)

ECHO.
ECHO [CHECK PASSED / ระบบทำงานปกติและผ่านการตรวจสอบครบทุกหัวข้อ]
IF "%PROCUREMENT_NON_INTERACTIVE%"=="" PAUSE
EXIT /B 0
