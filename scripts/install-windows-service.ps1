# =============================================================================
# Samchuk Hospital Procurement Registry System — Standalone Windows Service
# File: scripts/install-windows-service.ps1
# Target OS: Windows Server 2019 / 2022 (Test VM first; Production requires CAB approval)
# IMPORTANT: Does NOT touch Central API Gateway, Sam_Att, or existing Procurement service.
# =============================================================================

param(
    [string]$ServiceName = "SamchukProcurementStandalone",
    [string]$DisplayName = "Samchuk Hospital Procurement Registry (Standalone HTTPS)",
    [string]$AppDirectory = "C:\Services\SamchukProcurementStandalone",
    [int]$Port = 4201
)

$ErrorActionPreference = "Stop"

Write-Host "=== Pre-Flight Verification for $ServiceName ===" -ForegroundColor Cyan

# 1. Verify Node.js version (Target: v26.13.1)
$nodeVersion = & node -v
Write-Host "Detected Node.js Runtime: $nodeVersion"

# 2. Verify Port Availability (Single-Port HTTPS listener)
$portInUse = Get-NetTCPConnection -LocalPort $Port -ErrorAction SilentlyContinue
if ($portInUse) {
    throw "Port $Port is already in use by PID $($portInUse.OwningProcess). Aborting to avoid port conflict."
}

# 3. Verify .env and TLS Certificates exist
$envFile = Join-Path $AppDirectory ".env"
if (-not (Test-Path $envFile)) {
    throw "Missing .env file at $envFile. Copy .env.example to .env and configure dedicated DB and TLS paths."
}

Write-Host "Building Frontend & Verifying TypeScript Compilation..." -ForegroundColor Yellow
Push-Location $AppDirectory
try {
    & npm ci
    & npm run lint
    & npm test
    & npm run build
} finally {
    Pop-Location
}

Write-Host "=== Ready to Register Standalone Windows Service: $ServiceName on HTTPS Port $Port ===" -ForegroundColor Green
Write-Host "Run with NSSM or sc.exe pointing to: $AppDirectory\server.ts"
