# dev-install.ps1 — 本地开发全局安装（从本地源码安装，用于测试）
# Usage: .\dev-install.ps1
param(
    [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

Write-Host "=== Pwiki Dev Install ===" -ForegroundColor Cyan

# 1. Build
if (-not $SkipBuild) {
    Write-Host "`n[1/4] Building..." -ForegroundColor Yellow
    npx tsc --build --force
    if ($LASTEXITCODE -ne 0) { throw "Build failed" }
    Write-Host "  Build OK" -ForegroundColor Green
} else {
    Write-Host "`n[1/4] Build skipped (--SkipBuild)" -ForegroundColor DarkGray
}

# 2. Clean old global install
Write-Host "`n[2/4] Removing old global install..." -ForegroundColor Yellow
npm uninstall -g @llangtop/pwiki-cli 2>$null
npm uninstall -g @llangtop/pwiki-core 2>$null
npm uninstall -g @llangtop/pwiki-mcp 2>$null
Write-Host "  Cleaned" -ForegroundColor Green

# 3. Install from local
Write-Host "`n[3/4] Installing from local..." -ForegroundColor Yellow

Write-Host "  @llangtop/pwiki-core..." -ForegroundColor Cyan
Set-Location (Join-Path $root "core")
npm install -g 2>&1 | Select-Object -Last 2
if ($LASTEXITCODE -ne 0) { throw "Core install failed" }

Write-Host "  @llangtop/pwiki-cli..." -ForegroundColor Cyan
Set-Location (Join-Path $root "cli")
npm install -g 2>&1 | Select-Object -Last 2
if ($LASTEXITCODE -ne 0) { throw "CLI install failed" }

Write-Host "  @llangtop/pwiki-mcp..." -ForegroundColor Cyan
Set-Location (Join-Path $root "mcp")
npm install -g 2>&1 | Select-Object -Last 2
if ($LASTEXITCODE -ne 0) { throw "MCP install failed" }

# 4. Verify
Set-Location $root
Write-Host "`n[4/4] Verify..." -ForegroundColor Yellow
$ver = pwiki --version 2>&1
if ($LASTEXITCODE -ne 0) {
    Write-Host "  WARN: pwiki CLI not on PATH, but packages installed" -ForegroundColor Yellow
} else {
    Write-Host "  pwiki CLI v$ver" -ForegroundColor Green
}

Write-Host "`nDone. Test it:" -ForegroundColor Green
Write-Host "  pwiki --help" -ForegroundColor White
Write-Host "  pwiki status" -ForegroundColor White

# Check MCP
$mcpPath = (npm root -g) + "\@llangtop\pwiki-mcp"
if (Test-Path $mcpPath) {
    Write-Host "`nMCP server available at:" -ForegroundColor DarkGray
    Write-Host "  node $mcpPath\dist\index.js" -ForegroundColor DarkGray
}
