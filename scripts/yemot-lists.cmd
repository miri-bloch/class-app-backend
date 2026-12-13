@echo off
chcp 65001 >nul
cd /d "%~dp0.."

rem Read the free tzintuk lists from Yemot, with no token on the command line.
rem Pure ASCII on purpose: cmd.exe reads .cmd files in the OEM code page, so
rem any Hebrew text in the file breaks parsing.
rem
rem Typing the password here would echo it on screen, so this launcher does not
rem ask for it. Put the two values in the user environment once (see the
rem PowerShell command in the chat), then just double-click this file.

if not defined YEMOT_NUMBER (
  echo YEMOT_NUMBER is not set. See the setup command in the chat.
  pause
  exit /b 1
)
if not defined YEMOT_PASSWORD (
  echo YEMOT_PASSWORD is not set. See the setup command in the chat.
  pause
  exit /b 1
)

set "YEMOT_API_TOKEN=%YEMOT_NUMBER%:%YEMOT_PASSWORD%"

node scripts\yemot-list-lists.js

set "YEMOT_API_TOKEN="

echo.
pause
