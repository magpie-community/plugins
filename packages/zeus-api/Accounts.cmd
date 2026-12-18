@echo off
setlocal EnableExtensions DisableDelayedExpansion
rem Use ASCII messages to support all Windows console code pages.
title magpie-zeus
rem Resolve only on PATH. Do not accept command text from the menu or arguments.
for %%I in (magpie.com) do set "cli=%%~$PATH:I"
if not defined cli goto missing

:menu
echo.
echo   magpie-zeus   Accounts
echo.
echo   1   Zeus API Key
echo   2   ChatGPT
echo   3   Claude - keep Claude Code installed
echo   4   Gemini Code Assist - requires an eligible Google Cloud project
echo   5   GitHub Copilot
echo   0   Exit
echo.
echo   Official accounts do not need a Zeus key. Sign in on the provider website.
"%SystemRoot%\System32\choice.exe" /c 012345 /n /m "  Select [0-5] "
if errorlevel 7 exit /b 1
if errorlevel 6 goto copilot
if errorlevel 5 goto gemini
if errorlevel 4 goto claude
if errorlevel 3 goto codex
if errorlevel 2 goto zeus
exit /b 0

:zeus
echo Enter your Zeus API key only at the Magpie prompt.
"%cli%" plugin login zeus-api
if errorlevel 1 goto failed
"%cli%" provider refresh zeus-api
if errorlevel 1 goto refreshFailed
echo Models refreshed. In Magpie Agent, select a model starting with zeus-api/
goto menu

:codex
"%cli%" accounts add codex
if errorlevel 1 goto failed
echo In Magpie Agent, select a model starting with codex/
goto menu

:claude
"%cli%" accounts add claude
if errorlevel 1 goto failed
echo In Magpie Agent, select a model starting with claude/
goto menu

:gemini
"%cli%" accounts add gemini
if errorlevel 1 goto failed
echo In Magpie Agent, select a model starting with gemini/
goto menu

:copilot
"%cli%" accounts add copilot
if errorlevel 1 goto failed
echo In Magpie Agent, select a model starting with copilot/
goto menu

:refreshFailed
echo Signed in. Refresh failed. Try refreshing the Zeus models again.
goto menu

:failed
echo Sign-in did not finish. Check the Magpie message above and try again.
goto menu

:missing
echo Cannot find magpie.com on PATH. Install the Magpie CLI and try again.
pause
exit /b 1
