@echo off
cd /d "%~dp0web"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required. Install Node.js LTS, then run this launcher again.
  pause
  exit /b 1
)
echo Open http://127.0.0.1:8765 in Microsoft Edge or Google Chrome.
node server.mjs
pause
