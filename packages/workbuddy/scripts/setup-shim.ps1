#requires -Version 5.1
<#
.SYNOPSIS
  Build the local Windows Turing Shield shim for WorkBuddy CN's native turing_sdk.node.

.DESCRIPTION
  No proprietary binaries are bundled. This script locates your locally installed
  WorkBuddy CN, validates the domestic SDK variant, copies the shim wrapper into
  %LOCALAPPDATA%\magpie-workbuddy-turing-shim, junctions the SDK directory in, and
  optionally compiles the small Win32 message-queue pump (winpump.c) when MSVC or
  clang-cl is available.
#>
param(
  [switch]$SkipCompile
)

. (Join-Path $PSScriptRoot 'shim-dir.ps1')
Assert-ShimDirectory -Installing

function Get-ProgramFilesX86 {
  $v = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
  if ($v) { return $v }
  return 'C:\Program Files (x86)'
}

function Get-SdkCandidates {
  if ($env:WORKBUDDY_SDK_PATH) { return $env:WORKBUDDY_SDK_PATH.Trim() }
  $subpath = 'resources\app.asar.unpacked\native\turing-sdk'
  if ($env:WORKBUDDY_APP_PATH) { return Join-Path $env:WORKBUDDY_APP_PATH.Trim() $subpath }
  foreach ($app in @(
    (Join-Path $local 'Programs\WorkBuddy'),
    (Join-Path $local 'Programs\WorkBuddy CN'),
    (Join-Path $env:ProgramFiles 'WorkBuddy'),
    (Join-Path $local 'WorkBuddy'),
    (Join-Path (Get-ProgramFilesX86) 'WorkBuddy')
  )) {
    Join-Path $app $subpath
    Join-Path $app "versions\5.13.2\$subpath"
  }
}

$sdkDir = $null
foreach ($candidate in Get-SdkCandidates) {
  foreach ($dir in @((Join-Path $candidate 'build\Release'), $candidate)) {
    if (-not (Test-Path -LiteralPath $dir -PathType Container)) { continue }
    if (Get-ChildItem -LiteralPath $dir -Filter 'turing*.node' -File) {
      $sdkDir = (Get-Item -LiteralPath $candidate).FullName
      $releaseDir = (Get-Item -LiteralPath $dir).FullName
      break
    }
  }
  if ($sdkDir) { break }
}
if (-not $sdkDir) { throw 'WorkBuddy CN SDK not found. Check WORKBUDDY_APP_PATH.' }

# Use the runtime check so conflicting root and Release metadata also fail here.
$shared = Join-Path (Split-Path -Parent $PSScriptRoot) 'shim'
& node (Join-Path $shared 'sdk.cjs') $sdkDir
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

[IO.Directory]::CreateDirectory($shimDir) | Out-Null
[IO.File]::WriteAllText($marker, $owner)
Copy-Item -LiteralPath (Join-Path $shared 'windows.cjs') -Destination (Join-Path $shimDir 'index.cjs') -Force
foreach ($file in @('sdk.cjs', 'package.json', 'winpump.c')) {
  Copy-Item -LiteralPath (Join-Path $shared $file) -Destination (Join-Path $shimDir $file) -Force
}
[IO.Directory]::CreateDirectory($buildDir) | Out-Null
Remove-SdkJunction
New-Item -ItemType Junction -Path $linkPath -Target $releaseDir | Out-Null

# --- optional: compile winpump.node (message-queue pump) ---------------------
$pumpOut = Join-Path $shimDir "winpump.node"
if (Test-Path -LiteralPath $pumpOut) { Remove-Item -LiteralPath $pumpOut -Force }
if ($SkipCompile) {
  Write-Host "Skipping winpump compile (-SkipCompile)."
} else {
  $src = Join-Path $shimDir "winpump.c"
  $compiled = $false

  $vswhere = Join-Path (Get-ProgramFilesX86) "Microsoft Visual Studio\Installer\vswhere.exe"
  $vcvars = $null
  if (Test-Path -LiteralPath $vswhere) {
    try {
      $install = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2>$null | Select-Object -First 1
      if ($install) {
        $cand = Join-Path $install "VC\Auxiliary\Build\vcvars64.bat"
        if (Test-Path -LiteralPath $cand) { $vcvars = $cand }
      }
    } catch { Write-Warning "Visual Studio discovery failed: $_" }
  }

  $cl = Get-Command cl.exe -ErrorAction SilentlyContinue
  $clangCl = Get-Command clang-cl.exe -ErrorAction SilentlyContinue

  Push-Location -LiteralPath $shimDir
  try {
    if ($cl) {
      & $cl.Source /nologo /O2 /LD /DUNICODE /D_UNICODE "/Fe:$pumpOut" $src user32.lib
      $compiled = ($LASTEXITCODE -eq 0)
    } elseif ($vcvars) {
      $cmdLine = "call `"$vcvars`" >nul && cl /nologo /O2 /LD /DUNICODE /D_UNICODE /Fe:`"$pumpOut`" `"$src`" user32.lib"
      cmd /d /c $cmdLine
      $compiled = ($LASTEXITCODE -eq 0)
    } elseif ($clangCl) {
      & $clangCl.Source /nologo /O2 /LD /DUNICODE /D_UNICODE "/Fe:$pumpOut" $src user32.lib
      $compiled = ($LASTEXITCODE -eq 0)
    }
  } finally {
    Pop-Location
  }

  if (($cl -or $vcvars -or $clangCl) -and (-not $compiled -or -not (Test-Path -LiteralPath $pumpOut -PathType Leaf))) {
    throw 'winpump.node compilation failed. Check your toolchain or explicitly pass -SkipCompile.'
  }
  if ($compiled) {
    foreach ($junk in @("winpump.obj", "winpump.exp", "winpump.lib")) {
      $file = Join-Path $shimDir $junk
      if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
    }
    Write-Host "Compiled winpump.node -> $pumpOut"
  } else {
    Write-Host "note: no MSVC/clang-cl toolchain found; winpump.node not built." -ForegroundColor Yellow
    Write-Host "      The worker will use the SDK directly."
  }
}

Write-Host "OK: shim ready at $shimDir"
Write-Host "    SDK release dir: $releaseDir"
