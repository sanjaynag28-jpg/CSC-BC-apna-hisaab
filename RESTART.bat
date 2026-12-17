@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul 2>&1
title CSC ^& BC Apna Hisaab - Restart Server
color 0E

set "PROJ_DIR=%~dp0"
if "%PROJ_DIR:~-1%"=="\" if not "%PROJ_DIR:~-2%"==":\" set "PROJ_DIR=%PROJ_DIR:~0,-1%"
cd /d "%PROJ_DIR%"

echo ========================================================
echo   CSC ^& BC APNA HISAAB - RESTARTING SERVER...
echo ========================================================
echo.

if exist "%PROJ_DIR%\STOP.bat" (
    call "%PROJ_DIR%\STOP.bat"
) else (
    echo [WARN] STOP.bat nahi mila, seedha START.bat chalaya ja raha hai...
)

echo.
if exist "%PROJ_DIR%\START.bat" (
    call "%PROJ_DIR%\START.bat"
    exit /b %errorlevel%
)

echo [ERROR] START.bat nahi mila!
pause
exit /b 1
