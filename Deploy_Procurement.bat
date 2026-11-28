@echo off
REM =============================================================================
REM Samchuk Hospital Procurement Standalone — One-Click Deployment Launcher
REM Target Server: Windows Server 2025 Standard (10.2.0.23:4102)
REM =============================================================================
SETLOCAL EnableDelayedExpansion

ECHO ============================================================================
ECHO   SAMCHUK HOSPITAL PROCUREMENT STANDALONE — ONE-CLICK DEPLOYMENT V1.0
ECHO   Target URL: https://10.2.0.23:4102/Procurement/
ECHO ============================================================================

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0deployment\Deploy_Procurement.ps1" %*
SET EXIT_CODE=%ERRORLEVEL%

IF %EXIT_CODE% NEQ 0 (
    ECHO.
    ECHO [DEPLOYMENT FAILED] Exit Code: %EXIT_CODE%. Please inspect logs in D:\WebApps\Procurement\Logs
    EXIT /B %EXIT_CODE%
)

ECHO.
ECHO [DEPLOYMENT SUCCEEDED] Samchuk Hospital Procurement Standalone is Ready.
EXIT /B 0
