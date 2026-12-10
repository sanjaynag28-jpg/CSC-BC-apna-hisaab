@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul 2>&1
title CMBC Agent LAN Auto-Repair
color 0E

set "PROJ_DIR=%~dp0"
if "%PROJ_DIR:~-1%"=="\" if not "%PROJ_DIR:~-2%"==":\" set "PROJ_DIR=%PROJ_DIR:~0,-1%"
cd /d "%PROJ_DIR%"
if not exist "logs" mkdir "logs"

echo ============================================================
echo   CSC and BC APNA HISAAB - AGENT LAN AUTO REPAIR
echo   Project: %PROJ_DIR%
echo ============================================================
echo.

rem ---------- 1. Resolve Node ----------
set "NODE_EXE="
if exist "%PROJ_DIR%\.runtime\nodejs\node.exe" set "NODE_EXE=%PROJ_DIR%\.runtime\nodejs\node.exe"
if not defined NODE_EXE if exist "%PROJ_DIR%\config\node-path.txt" (
    for /f "usebackq delims=" %%N in ("%PROJ_DIR%\config\node-path.txt") do (
        if not defined NODE_EXE if exist "%%~N" set "NODE_EXE=%%~N"
    )
)
if not defined NODE_EXE (
    for /f "delims=" %%W in ('where node 2^>nul') do (
        if not defined NODE_EXE set "NODE_EXE=%%~W"
    )
)
if not defined NODE_EXE (
    echo [ERROR] Node.js nahi mila.
    echo         Pehle AI_DOCTOR_SQLITE.bat chalayein, phir ye script dobara chalayein.
    pause
    exit /b 1
)

rem ---------- 2. Detect Master PC address + Sync Key ----------
del /f /q "logs\lan_fix_target.txt" >nul 2>&1
"%NODE_EXE%" -e "const fs=require('fs');const path=require('path');const out={master:'',key:'',role:'',mode:'',isMaster:'0'};const dataDir=path.join('database','data');let mode=null;try{mode=JSON.parse(fs.readFileSync(path.join(dataDir,'.sync_mode.json'),'utf8'));}catch(e){}if(mode&&mode.activeMode)out.mode=String(mode.activeMode);if(mode&&mode.masterUrl)out.master=String(mode.masterUrl);if(mode&&mode.syncKey)out.key=String(mode.syncKey);let dbp=path.join(dataDir,'cash_management.db');if(mode&&mode.activeMode==='SHARED_MASTER'&&fs.existsSync(path.join(dataDir,'master_replica.db')))dbp=path.join(dataDir,'master_replica.db');function cfg(p){try{const D=require('better-sqlite3');const d=new D(p,{readonly:true,fileMustExist:true});const r=d.prepare('SELECT SyncRole,MasterUrl,SyncKey FROM LanSyncConfig WHERE ConfigID=1').get();d.close();return r||null;}catch(e){return null;}}let r=cfg(dbp);if(!r&&dbp!==path.join(dataDir,'cash_management.db'))r=cfg(path.join(dataDir,'cash_management.db'));if(r){out.role=String(r.SyncRole||'');if(!out.master&&r.MasterUrl)out.master=String(r.MasterUrl);if(!out.key&&r.SyncKey)out.key=String(r.SyncKey);}if(!out.master&&mode&&mode.masterUrl)out.master=String(mode.masterUrl);if(out.role.toUpperCase()==='MASTER'&&out.mode!=='SHARED_MASTER'&&!out.master)out.isMaster='1';if(out.master){out.master=out.master.trim();if(!/^https?:/i.test(out.master))out.master='http://'+out.master;out.master=out.master.replace(/\/+$/,'');}const lines=['MASTER='+out.master,'SKEY='+out.key,'ROLE='+out.role,'ACTIVEMODE='+out.mode,'ISMASTER='+out.isMaster];try{fs.mkdirSync('logs',{recursive:true});fs.writeFileSync(path.join('logs','lan_fix_target.txt'),lines.join('\r\n'));}catch(e){}" >nul 2>&1

set "MASTER="
set "SKEY="
set "ROLE="
set "ACTIVEMODE="
set "ISMASTER=0"
if exist "logs\lan_fix_target.txt" (
    for /f "usebackq tokens=1,* delims==" %%A in ("logs\lan_fix_target.txt") do (
        if /i "%%A"=="MASTER" set "MASTER=%%B"
        if /i "%%A"=="SKEY" set "SKEY=%%B"
        if /i "%%A"=="ROLE" set "ROLE=%%B"
        if /i "%%A"=="ACTIVEMODE" set "ACTIVEMODE=%%B"
        if /i "%%A"=="ISMASTER" set "ISMASTER=%%B"
    )
)
del /f /q "logs\lan_fix_target.txt" >nul 2>&1

echo Detected: Mode=%ACTIVEMODE%  Role=%ROLE%
if not "%MASTER%"=="" echo Detected: Master PC = %MASTER%
echo.

if "%ISMASTER%"=="1" goto :this_is_master
if "%MASTER%"=="" goto :ask_target
goto :target_ready

:this_is_master
echo [STOP] Ye PC MASTER (Main PC) mode me hai.
echo        Ye repair script sirf AGENT PC ke liye hai.
echo        Is PC par kuch change nahi kiya gaya.
echo.
pause
exit /b 0

:ask_target
echo [!] Is PC ke config me Master PC ka address save nahi hai.
echo     Master PC par "ipconfig" chalakar uska IPv4 address dekhein.
echo     Neeche address type karein - sirf Enter dabane par default chalega.
echo.
set "MASTER="
set /p MASTER=Master PC address [http://192.168.10.102:4000]: 
if "%MASTER%"=="" set "MASTER=http://192.168.10.102:4000"
echo %MASTER% | findstr /b /i "http" >nul 2>&1
if errorlevel 1 set "MASTER=http://%MASTER%"
if "%MASTER:~-1%"=="/" set "MASTER=%MASTER:~0,-1%"
echo.
echo Sync Key Master PC ke Settings - LAN Sync me dikhta hai.
set /p SKEY=Sync Key [928635]: 
if "%SKEY%"=="" set "SKEY=928635"

:target_ready
echo.
echo Master PC : %MASTER%
echo Sync Key  : %SKEY%
if not defined TEMP set "TEMP=%PROJ_DIR%\logs"
echo.
echo 5 second me repair shuru hoga. Rokna ho to abhi window band karein.
ping -n 6 127.0.0.1 >nul

rem ---------- 3. Download fresh latest bundle ----------
echo.
echo [1/4] Master PC se latest code download...
set "ZIP=%TEMP%\cmbc_lan_fix.zip"
del /f /q "%ZIP%" >nul 2>&1
powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue';try{Invoke-WebRequest -Uri '%MASTER%/api/sync/update-bundle' -Headers @{'X-Sync-Key'='%SKEY%'} -OutFile '%ZIP%' -UseBasicParsing -TimeoutSec 120;exit 0}catch{exit 1}" >nul 2>&1
if not exist "%ZIP%" goto :download_fail
for %%F in ("%ZIP%") do set "ZIPSIZE=%%~zF"
if not defined ZIPSIZE goto :download_fail
echo       Download OK: %ZIPSIZE% bytes
if %ZIPSIZE% LSS 100000 goto :download_fail

rem ---------- 4. Stop the crash-looping server ----------
echo.
echo [2/4] Purana server band kar raha hoon...
> "logs\.updating" echo repair
if exist "STOP.bat" (
    call "STOP.bat" >nul 2>&1
) else (
    > "logs\.stop_supervisor" echo stop
)
powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$d=(Get-Location).Path; Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -and $_.CommandLine -like ('*'+$d+'*server.js*') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }" >nul 2>&1
ping -n 4 127.0.0.1 >nul
echo       Done.

rem ---------- 5. Apply files (DB, logs, node_modules safe) ----------
echo.
echo [3/4] Files apply kar raha hoon...
powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath '%ZIP%' -DestinationPath '%PROJ_DIR%' -Force" >nul 2>&1
if not exist "utils\pagePermissions.js" (
    echo       Retry...
    ping -n 3 127.0.0.1 >nul
    powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath '%ZIP%' -DestinationPath '%PROJ_DIR%' -Force" >nul 2>&1
)
if not exist "utils\pagePermissions.js" goto :extract_fail
if not exist "middleware\staffPermissions.js" goto :extract_fail
"%NODE_EXE%" -p "require('./version.json').version" > "logs\lan_fix_ver.txt" 2>nul
set "NEWVER="
if exist "logs\lan_fix_ver.txt" set /p NEWVER=<"logs\lan_fix_ver.txt"
del /f /q "logs\lan_fix_ver.txt" >nul 2>&1
if not defined NEWVER set "NEWVER=unknown"
echo       Files OK. Version: %NEWVER%

rem ---------- 6. Cleanup stale update flags ----------
del /f /q "%ZIP%" >nul 2>&1
if exist ".previous-release" rd /s /q ".previous-release" >nul 2>&1
del /f /q "logs\.updating" >nul 2>&1
del /f /q "logs\.auto_update.lock" >nul 2>&1
del /f /q "logs\.stop_supervisor" >nul 2>&1
del /f /q "logs\.supervisor_relaunch" >nul 2>&1

rem ---------- 7. Start server ----------
set "APP_PORT=4000"
if exist ".env" (
    for /f "tokens=2 delims==" %%P in ('findstr /b /i "PORT=" ".env" 2^>nul') do (
        for /f "tokens=1 delims=# " %%Q in ("%%P") do set "APP_PORT=%%Q"
    )
)
if "%APP_PORT%"=="" set "APP_PORT=4000"
echo.
echo [4/4] Server start kar raha hoon (Port %APP_PORT%)...
start "" /min cmd.exe /d /c ""%PROJ_DIR%\server-supervisor.bat""

echo       Health check (max 135 sec)...
set "OK=0"
set /a TRIES=0

:wait_loop
set /a TRIES+=1
powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "try { $r=Invoke-WebRequest -Uri ('http://127.0.0.1:'+'%APP_PORT%'+'/api/health') -UseBasicParsing -TimeoutSec 3; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
if not errorlevel 1 set "OK=1"
if "%OK%"=="1" goto :health_done
if %TRIES% GEQ 45 goto :health_done
ping -n 4 127.0.0.1 >nul
goto :wait_loop

:health_done
echo.
if "%OK%"=="1" (
    echo ============================================================
    echo   SUCCESS - Server start ho gaya!
    echo   Version: %NEWVER%
    echo   Ab START.bat ya desktop shortcut se app khol sakte hain.
    echo   Browser: http://127.0.0.1:%APP_PORT%
    echo ============================================================
) else (
    echo ============================================================
    echo   Files apply ho gayi par server 135 sec me start nahi hua.
    echo   Ab AGENT_START_REPORT.bat chalakar report bhejein.
    echo ============================================================
)
pause
exit /b 0

:download_fail
echo.
echo [!] Is address se download nahi hua: %MASTER%
if "%RETRIED%"=="1" goto :download_fail_final
set "RETRIED=1"
echo     Master PC on hai? Dono PC same Wi-Fi/LAN par hain?
echo     Master PC par "ipconfig" se sahi IPv4 dekhein.
echo.
set "MASTER="
set /p MASTER=Master PC address [http://192.168.10.102:4000]: 
if "%MASTER%"=="" set "MASTER=http://192.168.10.102:4000"
echo %MASTER% | findstr /b /i "http" >nul 2>&1
if errorlevel 1 set "MASTER=http://%MASTER%"
if "%MASTER:~-1%"=="/" set "MASTER=%MASTER:~0,-1%"
set /p SKEY=Sync Key [%SKEY%]: 
if "%SKEY%"=="" set "SKEY=928635"
goto :target_ready

:download_fail_final
echo.
echo [ERROR] Master PC se download nahi ho paya.
echo         Server abhi band hai, use wapas start kar raha hoon...
call :restart_server
pause
exit /b 1

:extract_fail
echo.
echo [ERROR] Update files poore apply nahi hue.
echo         Dubara AGENT_FIX_UPDATE.bat chalayein.
call :restart_server
pause
exit /b 1

:restart_server
del /f /q "logs\.updating" >nul 2>&1
del /f /q "logs\.stop_supervisor" >nul 2>&1
start "" /min cmd.exe /d /c ""%PROJ_DIR%\server-supervisor.bat""
exit /b 0
