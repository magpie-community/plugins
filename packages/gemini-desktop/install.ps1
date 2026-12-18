#Requires -Version 5.1
$ErrorActionPreference = "Stop"

$RepoUrl = if ($env:MAGPIE_GEMINI_REPO_URL) { $env:MAGPIE_GEMINI_REPO_URL } else { "https://github.com/keepliu28/magpie-gemini-desktop.git" }
$LocalBase = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME "AppData\Local" }
$InstallSrc = Join-Path $LocalBase "magpie-gemini-desktop\src"
$ScriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }

if ((Test-Path (Join-Path $ScriptDir "bin\magpie-gemini-desktop.mjs")) -and (Test-Path (Join-Path $ScriptDir "package.json"))) {
  $TargetDir = $ScriptDir
} else {
  Write-Host "Downloading keepliu28/magpie-gemini-desktop into $InstallSrc ..." -ForegroundColor Cyan
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $InstallSrc) | Out-Null
  if (Test-Path (Join-Path $InstallSrc ".git")) {
    git -C $InstallSrc pull --ff-only origin main
  } else {
    if (Test-Path $InstallSrc) { Remove-Item -Recurse -Force $InstallSrc }
    git clone --depth 1 $RepoUrl $InstallSrc
  }
  $TargetDir = $InstallSrc
}

$NodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $NodeCmd) {
  Write-Error "Node.js >= 18 is required (https://nodejs.org or winget install OpenJS.NodeJS.LTS)."
  exit 1
}

$NodeMajor = [int](& node -p "Number(process.versions.node.split('.')[0])")
if ($NodeMajor -lt 18) {
  Write-Error "Node.js >= 18 required; found $(& node -v)."
  exit 1
}

$InstallMode = "github"
$AppDataDir = if ($env:APPDATA) { $env:APPDATA } else { Join-Path $HOME "AppData\Roaming" }
$MagpieAppData = Join-Path $AppDataDir "magpie"
if ((Get-Command magpie -ErrorAction SilentlyContinue) -or (Test-Path $MagpieAppData)) {
  $InstallMode = "magpie"
  if (Get-Command magpie -ErrorAction SilentlyContinue) {
    try { & magpie plugin add $TargetDir | Out-Null } catch {}
  }
}

Write-Host "Running zero-Python Windows UIAutomation build (.NET csc.exe), client wiring & smoke test ($InstallMode) ..." -ForegroundColor Cyan
& node (Join-Path $TargetDir "bin\magpie-gemini-desktop.mjs") install --mode $InstallMode
exit $LASTEXITCODE
