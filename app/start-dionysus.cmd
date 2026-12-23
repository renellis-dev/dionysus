@echo off
setlocal
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-dionysus.ps1" %*
if errorlevel 1 (
  echo Dionysus could not start. See the message above.
  pause
  exit /b 1
)
