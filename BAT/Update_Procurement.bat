@echo off
chcp 65001 >nul
REM =============================================================================
REM Samchuk Hospital Procurement Standalone — Easy Deployment Kit (SAM-DEV V1.3)
REM File: BAT/Update_Procurement.bat
REM Purpose: อัปเดตระบบแบบ In-place ไปยัง Approved Commit ที่ผ่านการตรวจแล้ว พร้อม Auto-Rollback
REM Target Server: Windows Server 2025 (10.2.0.23:4102) | Service: ProcurementStandalone
REM =============================================================================
SETLOCAL EnableDelayedExpansion

ECHO ============================================================================
ECHO   [SAM-DEV V1.3] อัปเดตระบบทะเบียนคุมพัสดุ โรงพยาบาลสามชุก (In-Place Update)
ECHO   Service: ProcurementStandalone ^| URL: https://10.2.0.23:4102/Procurement/
ECHO ============================================================================

SET "SCRIPT_PATH=%~dp0..\PowerShell\Update.ps1"
IF NOT EXIST "%SCRIPT_PATH%" (
    ECHO [ข้อผิดพลาด / ERROR] ไม่พบสคริปต์ PowerShell: "%SCRIPT_PATH%"
    IF "%PROCUREMENT_NON_INTERACTIVE%"=="" PAUSE
    EXIT /B 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_PATH%" %*
SET "EXIT_CODE=%ERRORLEVEL%"

IF %EXIT_CODE% NEQ 0 (
    ECHO.
    ECHO [UPDATE FAILED / อัปเดตไม่สำเร็จ] Exit Code: %EXIT_CODE%
    ECHO กรุณาตรวจสอบสถานะการ Rollback และ Log ใน D:\WebApps\Procurement\Logs
    IF "%PROCUREMENT_NON_INTERACTIVE%"=="" PAUSE
    EXIT /B %EXIT_CODE%
)

ECHO.
ECHO [UPDATE SUCCESS / อัปเดตระบบสำเร็จ] ตรวจสอบ HTTPS, Health Check และ Running Commit ผ่านแล้ว
IF "%PROCUREMENT_NON_INTERACTIVE%"=="" PAUSE
EXIT /B 0
