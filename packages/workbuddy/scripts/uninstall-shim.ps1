#requires -Version 5.1
. (Join-Path $PSScriptRoot 'shim-dir.ps1')

if (-not (Test-Path -LiteralPath $shimDir)) {
  Write-Host "Nothing to remove: $shimDir does not exist."
  exit 0
}
Assert-ShimDirectory
if (Test-Path -LiteralPath $buildDir) {
  Remove-SdkJunction
  if (-not (Get-ChildItem -LiteralPath $buildDir -Force)) { [IO.Directory]::Delete($buildDir, $false) }
}
foreach ($name in $shimFiles) {
  $file = Join-Path $shimDir $name
  if (Test-Path -LiteralPath $file -PathType Leaf) { Remove-Item -LiteralPath $file -Force }
}
Remove-Item -LiteralPath $marker -Force
if (Get-ChildItem -LiteralPath $shimDir -Force) {
  Write-Host "Removed the shim and preserved unrelated files in $shimDir"
} else {
  [IO.Directory]::Delete($shimDir, $false)
  Write-Host "Removed shim directory: $shimDir"
}
