@echo off
setlocal
cd /d "%~dp0"
echo ==========================================================
echo      LD Chat - Otomatik OTA Dagitim Baslatiliyor
echo ==========================================================
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0publish.ps1" %*
pause
