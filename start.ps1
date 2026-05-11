# The Gate — start server (Windows)
# Usage: .\start.ps1

$ErrorActionPreference = "Stop"
$root = $PSScriptRoot

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "Error: Node.js is not installed. Install from https://nodejs.org" -ForegroundColor Red
  exit 1
}

if (-not (Test-Path "$root\node_modules")) {
  Write-Host "Installing dependencies..." -ForegroundColor Cyan
  Push-Location $root
  npm install
  Pop-Location
}

Write-Host ""
Write-Host "  Starting The Gate..." -ForegroundColor Cyan
Write-Host "  http://localhost:3001" -ForegroundColor Green
Write-Host ""

Push-Location $root
node server.js
