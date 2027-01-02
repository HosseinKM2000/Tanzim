@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required to run Tanzim Voice Inventory Studio.
  pause
  exit /b 1
)
node "%~dp0server.mjs"
endlocal
