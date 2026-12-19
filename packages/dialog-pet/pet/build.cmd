@echo off
setlocal
cd /d "%~dp0"
set FXDIR=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319
if not exist "%FXDIR%\csc.exe" set FXDIR=%WINDIR%\Microsoft.NET\Framework\v4.0.30319
set WPFDIR=%FXDIR%\WPF
"%FXDIR%\csc.exe" -nologo -target:winexe -out:face-overlay.exe -r:System.Windows.Forms.dll -r:System.Drawing.dll -r:System.Core.dll -r:"%WPFDIR%\WindowsBase.dll" -r:"%WPFDIR%\UIAutomationClient.dll" -r:"%WPFDIR%\UIAutomationTypes.dll" FaceOverlay.cs
if errorlevel 1 exit /b 1
echo built face-overlay.exe
