@echo off
setlocal EnableExtensions DisableDelayedExpansion
title magpie-zeus
for %%I in (magpie.com) do set "cli=%%~$PATH:I"
if not defined cli goto missing
if not exist "%~dp0package.json" goto incomplete
if not exist "%~dp0opencode.mjs" goto incomplete
if not exist "%~dp0Accounts.cmd" goto incomplete
echo Installing magpie-zeus. Keep the extracted folder in this location.
"%cli%" plugin add "%~dp0." <nul
if errorlevel 1 goto failed
echo Installed. Choose an account below or press 0 to exit.
"%~dp0Accounts.cmd"
exit /b 1
:missing
echo Cannot find magpie.com on PATH. Install the Magpie CLI and try again.
goto error
:incomplete
echo Please extract the entire ZIP file before starting the installer.
goto error
:failed
echo Installation failed. Check the Magpie message above and try again.
:error
pause
exit /b 1
