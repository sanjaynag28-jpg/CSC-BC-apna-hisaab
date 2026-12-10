@echo off
setlocal
cd /d "%~dp0\.."
set "TARGET_ROOT=D:\Cash-Management-SQLite"
set /p TARGET_ROOT=Active Master folder [%TARGET_ROOT%]:
if not defined TARGET_ROOT set "TARGET_ROOT=D:\Cash-Management-SQLite"
set "UPDATE_VERSION=1.0.154"
set /p UPDATE_VERSION=Local update version [%UPDATE_VERSION%]:
if not defined UPDATE_VERSION set "UPDATE_VERSION=1.0.154"
node tools\stage_local_update.js "%TARGET_ROOT%" "%UPDATE_VERSION%"
if errorlevel 1 (
    echo.
    echo [ERR] Local update package was not staged. Review the error above.
    pause
    exit /b 1
)
echo.
echo [OK] Master app is ready to offer Update Now / Later.
pause
