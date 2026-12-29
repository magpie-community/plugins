#requires -Version 5.1
# Shared by setup and uninstall. Only the SDK junction may be a reparse point.
$ErrorActionPreference = 'Stop'
$local = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME 'AppData\Local' }
$shimDir = if ($env:WORKBUDDY_TURING_SHIM_DIR) {
  $env:WORKBUDDY_TURING_SHIM_DIR.Trim()
} else {
  Join-Path $local 'magpie-workbuddy-turing-shim'
}
if ($shimDir -notmatch '^[a-zA-Z]:[\\/]') { throw 'The Windows shim requires an absolute local path.' }
$shimDir = [IO.Path]::GetFullPath($shimDir).TrimEnd('\', '/')
if ($shimDir.Length -le 2) { throw 'Refusing to use a drive root as a shim.' }
$buildDir = Join-Path $shimDir 'build'
$linkPath = Join-Path $buildDir 'Release'
$marker = Join-Path $shimDir '.magpie-workbuddy-turing-shim'
$owner = 'magpie-workbuddy-turing/windows'
$shimFiles = @('index.cjs', 'sdk.cjs', 'package.json', 'winpump.c', 'winpump.node', 'winpump.obj', 'winpump.exp', 'winpump.lib')

function Assert-ShimDirectory([switch]$Installing) {
  if (-not (Test-Path -LiteralPath $shimDir)) { return }
  $root = Get-Item -LiteralPath $shimDir -Force
  if (-not $root.PSIsContainer -or ($root.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw "Refusing to use a file or linked shim directory: $shimDir"
  }
  $items = @(Get-ChildItem -LiteralPath $shimDir -Force)
  if ($Installing -and $items.Count -eq 0) { return }
  foreach ($item in $items) {
    if ($item.Name -eq 'build' -or $item.Name -in $shimFiles -or $item.FullName -eq $marker) {
      if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
          ($item.PSIsContainer -ne ($item.Name -eq 'build')) -or $item.LinkType -eq 'HardLink') {
        throw "Unexpected file or link: $($item.FullName)"
      }
    }
  }
  if (-not (Test-Path -LiteralPath $marker -PathType Leaf) -or [IO.File]::ReadAllText($marker) -cne $owner) {
    throw "Unrecognized shim directory. Choose a dedicated empty directory: $shimDir"
  }
  if (Test-Path -LiteralPath $buildDir) {
    foreach ($entry in Get-ChildItem -LiteralPath $buildDir -Force) {
      if ($entry.Name -eq 'Release' -and $entry.LinkType -ne 'Junction') {
        throw "Refusing to replace an ordinary directory or unexpected link: $linkPath"
      }
    }
  }
}

function Remove-SdkJunction {
  # A junction can remain after WorkBuddy has been uninstalled.
  $link = Get-ChildItem -LiteralPath $buildDir -Force | Where-Object Name -eq 'Release'
  if ($link) {
    if ($link.LinkType -ne 'Junction') { throw "Expected an SDK junction: $linkPath" }
    [IO.Directory]::Delete($linkPath, $false)
  }
}
