@echo off
setlocal
cd /d "%~dp0"
if not exist node_modules (
  echo Dependency belum terpasang. Jalankan install.bat terlebih dahulu.
  pause
  exit /b 1
)
if not exist .env copy .env.example .env >nul
call npm start
pause
