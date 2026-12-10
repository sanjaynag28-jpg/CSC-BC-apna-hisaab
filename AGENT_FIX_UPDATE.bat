@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul 2>&1
title CMBC Agent LAN Update Stage
color 0A

set "PROJ_DIR=%~dp0"
if "%PROJ_DIR:~-1%"=="\" if not "%PROJ_DIR:~-2%"==":\" set "PROJ_DIR=%PROJ_DIR:~0,-1%"
cd /d "%PROJ_DIR%"
if not exist "logs" mkdir "logs"
if not exist ".auto-update-staging" mkdir ".auto-update-staging"

echo ============================================================
echo   CSC and BC APNA HISAAB - AGENT LAN UPDATE STAGE
echo   Project: %PROJ_DIR%
echo ============================================================
echo   This script downloads and STAGES the update.
echo   Server will NOT stop - your work continues.
echo   After staging, restart your PC to apply the update.
echo ============================================================
echo.

rem ---------- 1. Resolve Node ----------
echo [1/4] Finding Node.js...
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
    echo [ERROR] Node.js not found.
    echo Run AI_DOCTOR_SQLITE.bat first.
    pause
    exit /b 1
)
echo       Node found: %NODE_EXE%

rem ---------- 2. Detect Master PC address + Sync Key ----------
echo.
echo [2/4] Detecting Master PC...
del /f /q "logs\lan_fix_target.txt" >nul 2>&1
"%NODE_EXE%" -e "const fs=require('fs');const path=require('path');const out={master:'',key:'',role:'',mode:'',isMaster:'0'};const dataDir=path.join('database','data');let mode=null;try{mode=JSON.parse(fs.readFileSync(path.join(dataDir,'.sync_mode.json'),'utf8'));}catch(e){}if(mode&&mode.activeMode)out.mode=String(mode.activeMode);if(mode&&mode.masterUrl)out.master=String(mode.masterUrl);if(mode&&mode.syncKey)out.key=String(mode.syncKey);let dbp=path.join(dataDir,'cash_management.db');if(mode&&mode.activeMode==='SHARED_MASTER'&&fs.existsSync(path.join(dataDir,'master_replica.db')))dbp=path.join(dataDir,'master_replica.db');function cfg(p){try{const D=require('better-sqlite3');const d=new D(p,{readonly:true,fileMustExist:true});const r=d.prepare('SELECT SyncRole,MasterUrl,SyncKey FROM LanSyncConfig WHERE ConfigID=1').get();d.close();return r||null;}catch(e){return null;}}let r=cfg(dbp);if(!r&&dbp!==path.join(dataDir,'cash_management.db'))r=cfg(path.join(dataDir,'cash_management.db'));if(r){out.role=String(r.SyncRole||'');if(!out.master&&r.MasterUrl)out.master=String(r.MasterUrl);if(!out.key&&r.SyncKey)out.key=String(r.SyncKey);}if(!out.master&&mode&&mode.masterUrl)out.master=String(mode.masterUrl);if(out.role.toUpperCase()==='MASTER'&&out.mode!=='SHARED_MASTER'&&!out.master)out.isMaster='1';if(out.master){out.master=out.master.trim();if(!/^https?:/i.test(out.master))out.master='http://'+out.master;out.master=out.master.replace(/\\/+$/,'');}const lines=['MASTER='+out.master,'SKEY='+out.key,'ROLE='+out.role,'ACTIVEMODE='+out.mode,'ISMASTER='+out.isMaster];try{fs.mkdirSync('logs',{recursive:true});fs.writeFileSync(path.join('logs','lan_fix_target.txt'),lines.join('\r\n'));}catch(e){}" >nul 2>&1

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

if "%ISMASTER%"=="1" goto :this_is_master
if "%MASTER%"=="" set "MASTER=http://192.168.10.102:4000"
if "%SKEY%"=="" set "SKEY=928635"

echo Master PC : %MASTER%
echo Sync Key  : %SKEY%
echo.

rem ---------- 3. Download from Master PC ----------
echo [3/4] Downloading update from Master PC...
set "ZIP=%TEMP%\cmbc_lan_stage.zip"
set "STAGE_DIR=%PROJ_DIR%\.auto-update-staging"
set "PKG_DIR=%STAGE_DIR%\update-pkg"
set "PKG_OLD=%STAGE_DIR%\update-pkg.old"
set "NEW_PKG=%STAGE_DIR%\update-pkg.new"
set "DEP_DIR=%STAGE_DIR%\update-deps"
del /f /q "%ZIP%" >nul 2>&1
if exist "%NEW_PKG%" rd /s /q "%NEW_PKG%" >nul 2>&1
if exist "%TEMP%\cmbc_extract" rd /s /q "%TEMP%\cmbc_extract" >nul 2>&1

powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue';try{Invoke-WebRequest -Uri '%MASTER%/api/sync/update-bundle' -Headers @{'X-Sync-Key'='%SKEY%'} -OutFile '%ZIP%' -UseBasicParsing -TimeoutSec 120;exit 0}catch{exit 1}" >nul 2>&1

if not exist "%ZIP%" goto :download_fail
for %%F in ("%ZIP%") do set "ZIPSIZE=%%~zF"
if not defined ZIPSIZE goto :download_fail
if %ZIPSIZE% LSS 100000 goto :download_fail

rem ---------- 4. Extract + verify + stage ----------
:extract_zip
echo.
echo [4/4] Extracting and verifying update...
powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop';Expand-Archive -LiteralPath '%ZIP%' -DestinationPath '%TEMP%\cmbc_extract' -Force; $src='%TEMP%\cmbc_extract'; if (Test-Path (Join-Path $src 'version.json')) { $root=$src } else { $top=Get-ChildItem $src -Directory | Select-Object -First 1; if (-not $top) { throw 'Extracted archive is empty' }; $root=$top.FullName }; New-Item -ItemType Directory -Path '%NEW_PKG%' -Force | Out-Null; Copy-Item -Path (Join-Path $root '*') -Destination '%NEW_PKG%\' -Recurse -Force" >nul 2>&1

if not exist "%NEW_PKG%\version.json" goto :extract_fail

rem The applied files must match the release checksum manifest - same check the app does.
del /f /q "%STAGE_DIR%\verify.txt" >nul 2>&1
"%NODE_EXE%" -e "const fs=require('fs');const crypto=require('crypto');const path=require('path');const dir=process.argv[1];const read=(p)=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));const info=read(path.join(dir,'version.json'));const files=['server.js','package.json','package-lock.json','database/sqlite_schema.sql','database/db.js'];if(String(info.branch||'sqlite')!=='sqlite')throw new Error('Release branch mismatch: '+info.branch);if(!info.checksums||typeof info.checksums!=='object')throw new Error('Release has no checksum manifest');for(const f of files){const exp=String(info.checksums[f]||'').toLowerCase();if(!/^[a-f0-9]{64}$/.test(exp))throw new Error('Missing checksum for '+f);const got=crypto.createHash('sha256').update(fs.readFileSync(path.join(dir,f))).digest('hex');if(got!==exp)throw new Error('Checksum mismatch: '+f);}console.log('VERIFIED='+info.version);" "%NEW_PKG%" > "%STAGE_DIR%\verify.txt" 2>&1
set "VERIFY_LINE="
if exist "%STAGE_DIR%\verify.txt" for /f "usebackq delims=" %%L in ("%STAGE_DIR%\verify.txt") do set "VERIFY_LINE=%%L"
del /f /q "%STAGE_DIR%\verify.txt" >nul 2>&1
if not defined VERIFY_LINE goto :verify_fail
echo %VERIFY_LINE% | findstr /b /c:"VERIFIED=" >nul
if errorlevel 1 goto :verify_fail
set "NEWVER="
for /f "tokens=1,* delims==" %%A in ("%VERIFY_LINE%") do set "NEWVER=%%B"
if not defined NEWVER goto :verify_fail

rem Never stage the same or an older version (no downgrade, no pointless apply).
set "CMP="
"%NODE_EXE%" -e "const fs=require('fs');const path=require('path');const read=(p)=>{try{return JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,'')).version||'0.0.0';}catch(e){return '0.0.0';}};const cmp=(a,b)=>{const pa=String(a).split('.').map(Number),pb=String(b).split('.').map(Number);for(let i=0;i<Math.max(pa.length,pb.length);i++){const d=(pa[i]||0)-(pb[i]||0);if(d)return d;}return 0;};const cur=read('version.json');const nw=read(path.join(process.argv[1],'version.json'));console.log(cmp(nw,cur)>0?'NEWER':'NOTNEWER');" "%NEW_PKG%" > "%STAGE_DIR%\vercmp.txt" 2>&1
if exist "%STAGE_DIR%\vercmp.txt" for /f "usebackq delims=" %%L in ("%STAGE_DIR%\vercmp.txt") do set "CMP=%%L"
del /f /q "%STAGE_DIR%\vercmp.txt" >nul 2>&1
if not "%CMP%"=="NEWER" goto :not_newer

rem Swap the verified package in only now, so a failed run can never break an existing staged update.
if exist "%PKG_OLD%" rd /s /q "%PKG_OLD%" >nul 2>&1
if exist "%PKG_DIR%" move /y "%PKG_DIR%" "%PKG_OLD%" >nul 2>&1
move /y "%NEW_PKG%" "%PKG_DIR%" >nul 2>&1
if not exist "%PKG_DIR%\version.json" (
    if exist "%PKG_OLD%" move /y "%PKG_OLD%" "%PKG_DIR%" >nul 2>&1
    goto :swap_fail
)
if exist "%PKG_OLD%" rd /s /q "%PKG_OLD%" >nul 2>&1

if exist "%DEP_DIR%" rd /s /q "%DEP_DIR%" >nul 2>&1
if exist "%PROJ_DIR%\node_modules" (
    xcopy /E /I /Q "%PROJ_DIR%\node_modules" "%DEP_DIR%\node_modules" >nul 2>&1
)

rem pending-update.json Node se likho (safer than multi-line echo redirection)
"%NODE_EXE%" -e "const fs=require('fs');const path=require('path');const v=String(process.argv[1]||'').trim();if(!/^[0-9]+(\.[0-9]+){1,4}$/.test(v))throw new Error('Invalid staged version: '+v);const out={version:v,branch:'sqlite',source:'LAN',archiveRoot:'update-pkg',dependenciesRoot:'update-deps',stagedAt:new Date().toISOString(),notes:'Staged for restart',releasedAt:null};fs.writeFileSync(path.join('.auto-update-staging','pending-update.json'),JSON.stringify(out,null,2)+'\n');" "%NEWVER%"
if errorlevel 1 goto :stage_write_fail

del /f /q "%ZIP%" >nul 2>&1
if exist "%TEMP%\cmbc_extract" rd /s /q "%TEMP%\cmbc_extract" >nul 2>&1
if exist "%NEW_PKG%" rd /s /q "%NEW_PKG%" >nul 2>&1

echo.
echo ============================================================
echo   SUCCESS - Update staged successfully!
echo   Version: %NEWVER%
echo   Server is NOT stopped - your work continues.
echo   RESTART YOUR PC to apply the update.
echo   Or use Dashboard - Check for Update - Apply Now.
echo ============================================================
echo.
pause
exit /b 0

:this_is_master
echo This PC is the MASTER - use the app's Settings - Update option here.
echo (This helper is meant for Agent PCs only.)
echo.
pause
exit /b 1

:not_newer
del /f /q "%ZIP%" >nul 2>&1
if exist "%TEMP%\cmbc_extract" rd /s /q "%TEMP%\cmbc_extract" >nul 2>&1
if exist "%NEW_PKG%" rd /s /q "%NEW_PKG%" >nul 2>&1
echo.
echo ============================================================
echo   Master par koi naya version nahi hai (staged: %NEWVER%).
echo   Aapka app already up to date hai.
echo ============================================================
echo.
pause
exit /b 0

:download_fail
del /f /q "%ZIP%" >nul 2>&1
if exist "%NEW_PKG%" rd /s /q "%NEW_PKG%" >nul 2>&1
echo.
echo [ERROR] Download failed.
echo Make sure Master PC is on and on same Wi-Fi/LAN.
echo.
pause
exit /b 1

:extract_fail
del /f /q "%ZIP%" >nul 2>&1
if exist "%TEMP%\cmbc_extract" rd /s /q "%TEMP%\cmbc_extract" >nul 2>&1
if exist "%NEW_PKG%" rd /s /q "%NEW_PKG%" >nul 2>&1
echo.
echo [ERROR] Extraction failed.
echo Run this script again.
echo.
pause
exit /b 1

:verify_fail
del /f /q "%ZIP%" >nul 2>&1
if exist "%TEMP%\cmbc_extract" rd /s /q "%TEMP%\cmbc_extract" >nul 2>&1
if exist "%NEW_PKG%" rd /s /q "%NEW_PKG%" >nul 2>&1
echo.
echo [ERROR] Update verification failed (checksum/branch mismatch).
echo Pending update was NOT created. Nothing was changed.
echo.
pause
exit /b 1

:swap_fail
del /f /q "%ZIP%" >nul 2>&1
if exist "%TEMP%\cmbc_extract" rd /s /q "%TEMP%\cmbc_extract" >nul 2>&1
if exist "%NEW_PKG%" rd /s /q "%NEW_PKG%" >nul 2>&1
echo.
echo [ERROR] Could not move the verified update into the staging folder.
echo Pending update was NOT created. Nothing was changed.
echo.
pause
exit /b 1

:stage_write_fail
del /f /q "%ZIP%" >nul 2>&1
if exist "%TEMP%\cmbc_extract" rd /s /q "%TEMP%\cmbc_extract" >nul 2>&1
if exist "%NEW_PKG%" rd /s /q "%NEW_PKG%" >nul 2>&1
echo.
echo [ERROR] Could not write the staged update info file.
echo Pending update was NOT created. Nothing was changed.
echo.
pause
exit /b 1
