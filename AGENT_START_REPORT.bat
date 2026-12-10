@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul 2>&1
title CMBC Agent Startup Report (Read Only)
color 0B
set "PROJ_DIR=%~dp0"
if "%PROJ_DIR:~-1%"=="\" if not "%PROJ_DIR:~-2%"==":\" set "PROJ_DIR=%PROJ_DIR:~0,-1%"
cd /d "%PROJ_DIR%"
if not exist "logs" mkdir "logs"
set "OUT=%PROJ_DIR%\logs\agent-start-report.txt"

>"%OUT%" echo ==================================================
>>"%OUT%" echo   CSC and BC APNA HISAAB - AGENT STARTUP REPORT
>>"%OUT%" echo ==================================================
>>"%OUT%" echo Date       : %date% %time%
>>"%OUT%" echo Computer   : %COMPUTERNAME%
>>"%OUT%" echo User       : %USERNAME%
>>"%OUT%" echo ProjectDir : %PROJ_DIR%
>>"%OUT%" echo.

>>"%OUT%" echo [1] VERSION FILES
if exist "version.json" (
    >>"%OUT%" type "version.json"
    >>"%OUT%" echo.
) else (
    >>"%OUT%" echo version.json MISSING
)
>>"%OUT%" echo.

>>"%OUT%" echo [2] NODE.JS
where node >>"%OUT%" 2>&1
node -v >>"%OUT%" 2>&1
if exist "config\node-path.txt" (
    >>"%OUT%" echo config\node-path.txt:
    >>"%OUT%" type "config\node-path.txt"
    >>"%OUT%" echo.
) else (
    >>"%OUT%" echo config\node-path.txt MISSING
)
if exist ".runtime\nodejs\node.exe" (
    >>"%OUT%" echo .runtime node present
) else (
    >>"%OUT%" echo .runtime node absent
)
>>"%OUT%" echo.

>>"%OUT%" echo [3] PORT AND LISTENING
set "APP_PORT=4000"
if exist ".env" (
    for /f "tokens=2 delims==" %%P in ('findstr /b /i "PORT=" ".env" 2^>nul') do set "APP_PORT=%%P"
)
>>"%OUT%" echo .env PORT = %APP_PORT%
netstat -ano | findstr ":%APP_PORT% " >>"%OUT%" 2>&1
>>"%OUT%" echo.

>>"%OUT%" echo [4] RUNNING PROCESSES
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*server.js*' -or $_.CommandLine -like '*server-supervisor*' -or $_.CommandLine -like '*silent-launch*' } | Select-Object ProcessId,Name,CommandLine | Format-List" >>"%OUT%" 2>&1
>>"%OUT%" echo.

>>"%OUT%" echo [5] KEY FILE CHECK
for %%F in ("server.js" "utils\pagePermissions.js" "middleware\staffPermissions.js" "routes\auth.js" "routes\admin.js" "public\auth.js" "public\app.js" "database\sqlite_schema.sql" "database\setup_sqlite.js" "node_modules\better-sqlite3\package.json" "node_modules\express\package.json" "server-supervisor.bat" "scripts\watchdog-silent.vbs" "scripts\silent-launch.ps1") do (
    if exist "%%~F" (
        >>"%OUT%" echo OK   %%~F
    ) else (
        >>"%OUT%" echo MISS %%~F
    )
)
>>"%OUT%" echo.

>>"%OUT%" echo [6] LEFTOVER UPDATE FLAGS
for %%F in ("logs\.stop_supervisor" "logs\.supervisor_relaunch" "logs\.update.lock" "logs\.updating" ".previous-release" "temp_update_extract") do (
    if exist "%%~F" (
        >>"%OUT%" echo PRESENT %%~F
    ) else (
        >>"%OUT%" echo absent  %%~F
    )
)
>>"%OUT%" echo.

>>"%OUT%" echo [7] DEPENDENCY LOAD TEST
node -e "require('express');require('better-sqlite3');console.log('DEPS_OK')" >>"%OUT%" 2>&1
>>"%OUT%" echo.

>>"%OUT%" echo [8] DATABASE READ TEST
node -e "const D=require('better-sqlite3');const d=new D('database/data/cash_management.db',{readonly:true});console.log('DB_OK users='+d.prepare('SELECT COUNT(*) c FROM Users').get().c);const cols=d.prepare('PRAGMA table_info(Users)').all().map(x=>x.name);console.log('PERMISSIONS_COLUMN='+(cols.indexOf('PermissionsJson')>=0));d.close()" >>"%OUT%" 2>&1
>>"%OUT%" echo.

>>"%OUT%" echo [9] LAST 45 LINES - logs\server-run.log
powershell -NoProfile -Command "if (Test-Path 'logs\server-run.log') { Get-Content 'logs\server-run.log' -Tail 45 } else { 'server-run.log MISSING' }" >>"%OUT%" 2>&1
>>"%OUT%" echo.

>>"%OUT%" echo [10] LAST 45 LINES - logs\auto-update.log
powershell -NoProfile -Command "if (Test-Path 'logs\auto-update.log') { Get-Content 'logs\auto-update.log' -Tail 45 } else { 'auto-update.log MISSING' }" >>"%OUT%" 2>&1
>>"%OUT%" echo.

>>"%OUT%" echo [11] logs\server_errors.log (last 30)
powershell -NoProfile -Command "if (Test-Path 'logs\server_errors.log') { Get-Content 'logs\server_errors.log' -Tail 30 } else { 'server_errors.log MISSING' }" >>"%OUT%" 2>&1
>>"%OUT%" echo.

>>"%OUT%" echo [12] logs\startup-status.js
if exist "logs\startup-status.js" (
    >>"%OUT%" type "logs\startup-status.js"
) else (
    >>"%OUT%" echo startup-status.js MISSING
)
>>"%OUT%" echo.

>>"%OUT%" echo ==================================================
>>"%OUT%" echo   END OF REPORT
>>"%OUT%" echo ==================================================

copy /y "%OUT%" "%USERPROFILE%\Desktop\" >nul 2>&1
echo.
echo Report saved to:
echo   %OUT%
echo   %USERPROFILE%\Desktop\agent-start-report.txt
echo.
echo ---- Report start ----
type "%OUT%"
echo ---- Report end ----
echo.
echo Is report ko Sanjay ji ko bhejein (WhatsApp / copy-paste).
pause
