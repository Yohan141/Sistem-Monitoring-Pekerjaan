@echo off
setlocal
cd /d "%~dp0"
echo ============================================
echo  Unit Monitoring System - Install Dependencies
echo ============================================
node --version
if errorlevel 1 (
  echo Node.js belum terpasang. Install Node.js 22 LTS terlebih dahulu.
  pause
  exit /b 1
)
call npm install
if errorlevel 1 (
  echo Instalasi dependency gagal. Periksa koneksi internet dan versi Node.js.
  pause
  exit /b 1
)
if not exist .env copy .env.example .env >nul
echo.
echo Instalasi selesai. Edit .env lalu jalankan start.bat.
pause
