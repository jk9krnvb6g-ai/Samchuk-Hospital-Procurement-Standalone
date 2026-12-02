@echo off
chcp 65001 >nul
REM =============================================================================
REM Samchuk Hospital Procurement Standalone — Easy Deployment Kit (SAM-DEV V1.3)
REM File: BAT/Rollback_Procurement.bat
REM Purpose: ย้อนกลับเฉพาะ Application ไปยังชุดสำรองข้อมูลที่ตรวจสอบแล้ว (ไม่กระทบฐานข้อมูล)
REM Target Server: Windows Server 2025 (10.2.0.23:4102) | Service: ProcurementStandalone
REM =============================================================================
SETLOCAL EnableDelayedExpansion

ECHO ============================================================================
ECHO   [SAM-DEV V1.3] ย้อนกลับเวอร์ชันระบบทะเบียนคุมพัสดุ (Application Rollback)
ECHO   Service: ProcurementStandalone ^| URL: https://10.2.0.23:4102/Procurement/
ECHO ============================================================================

SET "SCRIPT_PATH=%~dp0..\PowerShell\Rollback.ps1"
IF NOT EXIST "%SCRIPT_PATH%" (
    ECHO [ข้อผิดพลาด / ERROR] ไม่พบสคริปต์ PowerShell: "%SCRIPT_PATH%"
    IF "%PROCUREMENT_NON_INTERACTIVE%"=="" PAUSE
    EXIT /B 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT_PATH%" %*
SET "EXIT_CODE=%ERRORLEVEL%"

IF %EXIT_CODE% NEQ 0 (
    ECHO.
    ECHO [ROLLBACK FAILED / ย้อนกลับไม่สำเร็จ] Exit Code: %EXIT_CODE%
    ECHO กรุณาตรวจสอบบันทึกการทำงานใน D:\WebApps\Procurement\Logs
    IF "%PROCUREMENT_NON_INTERACTIVE%"=="" PAUSE
    EXIT /B %EXIT_CODE%
)

ECHO.
ECHO [ROLLBACK SUCCESS / ย้อนกลับระบบสำเร็จ] ตรวจสอบ Service, HTTPS และ Health Check ผ่านแล้ว
IF "%PROCUREMENT_NON_INTERACTIVE%"=="" PAUSE
EXIT /B 0
