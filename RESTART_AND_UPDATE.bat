@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul 2>&1
title CSC ^& BC Apna Hisaab - Update ^& Restart Server
color 0B

set "PROJ_DIR=%~dp0"
if "%PROJ_DIR:~-1%"=="\" if not "%PROJ_DIR:~-2%"==":\" set "PROJ_DIR=%PROJ_DIR:~0,-1%"
cd /d "%PROJ_DIR%"
if not exist "logs" mkdir "logs"

echo ============================================================================
echo   CSC ^& BC APNA HISAAB - OFFLINE-SAFE PROJECT UPDATE ^& SERVER RESTART
echo   Folder: %PROJ_DIR%
echo ============================================================================
echo.

:: ----------------------------------------------------------------------------
:: STEP 1: Stop running server & supervisor cleanly (so no file is locked)
:: ----------------------------------------------------------------------------
echo [1/4] Stopping running server ^& supervisor...
echo stop> "logs\.stop_supervisor"

set "APP_PORT=4000"
if exist ".env" (
    for /f "usebackq tokens=1,* delims==" %%A in (".env") do (
        set "K=%%~A"
        set "V=%%~B"
        call :check_port
    )
)

"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -Command ^
  "$dir = (Get-Location).Path;" ^
  "Get-CimInstance Win32_Process -Filter \"Name='cmd.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine -like '*server-supervisor.bat*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue };" ^
  "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine -like \"*$dir*server.js*\" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue };" ^
  "Get-NetTCPConnection -LocalPort %APP_PORT% -State Listen -ErrorAction SilentlyContinue | ForEach-Object { if ($_.OwningProcess -gt 4) { $p = Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue; if ($p -and $p.ProcessName -ieq 'node') { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue } } }" >nul 2>&1

ping -n 3 127.0.0.1 >nul

:: Clear stale update locks & locked staging folder if any
del /f /q "logs\.auto_update.lock" >nul 2>&1
del /f /q "logs\.updating" >nul 2>&1
if exist ".auto-update-staging" (
    "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -Command ^
      "try { Remove-Item -LiteralPath '.auto-update-staging' -Recurse -Force -ErrorAction Stop } catch { try { Rename-Item -LiteralPath '.auto-update-staging' -NewName ('.auto-update-staging-old-' + [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()) -Force -ErrorAction SilentlyContinue } catch {} }" >nul 2>&1
)
echo       [OK] Server stopped cleanly.
echo.

:: ----------------------------------------------------------------------------
:: STEP 2: Resolve Node.js v22+ x64
:: ----------------------------------------------------------------------------
echo [2/4] Finding Node.js v22+...
set "NODE_EXE="
if exist "%PROJ_DIR%\.runtime\nodejs\node.exe" (
    "%PROJ_DIR%\.runtime\nodejs\node.exe" -e "process.exit(parseInt(process.versions.node.split('.')[0],10)>=22?0:1)" >nul 2>&1 && set "NODE_EXE=%PROJ_DIR%\.runtime\nodejs\node.exe"
)
if not defined NODE_EXE if exist "%PROJ_DIR%\config\node-path.txt" (
    for /f "usebackq delims=" %%N in ("%PROJ_DIR%\config\node-path.txt") do (
        if not defined NODE_EXE if exist "%%~N" (
            "%%~N" -e "process.exit(parseInt(process.versions.node.split('.')[0],10)>=22?0:1)" >nul 2>&1 && set "NODE_EXE=%%~N"
        )
    )
)
if not defined NODE_EXE (
    for /f "delims=" %%W in ('where node 2^>nul') do (
        if not defined NODE_EXE (
            "%%~W" -e "process.exit(parseInt(process.versions.node.split('.')[0],10)>=22?0:1)" >nul 2>&1 && set "NODE_EXE=%%~W"
        )
    )
)
if not defined NODE_EXE (
    for %%P in (
        "%ProgramFiles%\nodejs\node.exe"
        "%LOCALAPPDATA%\Programs\nodejs\node.exe"
        "%ProgramFiles(x86)%\nodejs\node.exe"
        "%NVM_SYMLINK%\node.exe"
        "%LOCALAPPDATA%\Microsoft\WinGet\Links\node.exe"
        "%USERPROFILE%\scoop\shims\node.exe"
        "%USERPROFILE%\.volta\bin\node.exe"
    ) do (
        if not defined NODE_EXE if exist "%%~P" (
            "%%~P" -e "process.exit(parseInt(process.versions.node.split('.')[0],10)>=22?0:1)" >nul 2>&1 && set "NODE_EXE=%%~P"
        )
    )
)
if defined NODE_EXE for %%I in ("%NODE_EXE%") do set "PATH=%%~dpI;%PATH%"

if not defined NODE_EXE (
    echo [WARN] Node.js v22+ nahi mila. START.bat se setup chalaya jayega...
    goto :start_server
)
echo       [OK] Node: %NODE_EXE%
echo.

:: ----------------------------------------------------------------------------
:: STEP 3: Download, Verify & Apply Latest Update BEFORE Starting Server
:: ----------------------------------------------------------------------------
echo [3/4] Latest update check aur apply ho raha hai (bina server chalaye)...
"%NODE_EXE%" -e "const u=require('./utils/autoUpdater');u.runSilentAutoUpdate({force:true,allowImmediateApply:true,restartOnUpdate:false,isCli:true}).then(r=>{if(r.updated){console.log('[OK] Updated v'+r.fromVersion+' -> v'+r.toVersion);}else if(r.skipped){console.log('[INFO] '+r.reason);}else if(r.success){console.log('[OK] App pehle se latest version par hai (v'+(r.currentVersion||'')+').');}else{console.error('[ERR] '+(r.error||'Update failed'));process.exit(1);}}).catch(e=>{console.error('[ERR] '+e.message);process.exit(1);});"
if not errorlevel 1 goto :update_done

echo.
echo [WARN] Primary updater fail hua; PowerShell ZIP fallback try kiya ja raha hai...
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference='Stop';" ^
  "$root=(Get-Location).Path;" ^
  "$branch='sqlite';" ^
  "if(Test-Path (Join-Path $root 'version.json')){ try { $vj=Get-Content (Join-Path $root 'version.json') -Raw | ConvertFrom-Json; if($vj.branch){ $branch=$vj.branch } } catch {} };" ^
  "$tmp=Join-Path $root ('.auto-update-ps-' + [DateTimeOffset]::UtcNow.ToUnixTimeSeconds());" ^
  "New-Item -ItemType Directory -Path $tmp -Force | Out-Null;" ^
  "$zip=Join-Path $tmp 'repo.zip';" ^
  "$urls=@(\"https://github.com/sanjaynag28-jpg/CSC-BC-apna-hisaab/archive/refs/heads/$branch.zip\",\"https://codeload.github.com/sanjaynag28-jpg/CSC-BC-apna-hisaab/zip/refs/heads/$branch\");" ^
  "$ok=$false; foreach($u in $urls){ try { Invoke-WebRequest -Uri $u -OutFile $zip -TimeoutSec 60 -UseBasicParsing; if((Get-Item $zip).Length -gt 100000){ $ok=$true; break } } catch {} };" ^
  "if(-not $ok){ throw 'GitHub ZIP download failed (internet check karein)' };" ^
  "$ext=Join-Path $tmp 'ext'; Expand-Archive -Path $zip -DestinationPath $ext -Force;" ^
  "$src=(Get-ChildItem -Path $ext -Directory | Select-Object -First 1).FullName;" ^
  "if(-not (Test-Path (Join-Path $src 'version.json'))){ throw 'Invalid ZIP archive' };" ^
  "$skipTop=@('.env','.git','node_modules','.runtime','backups','logs','bin','.auto-update-tmp','.auto-update-staging','.previous-release','.antigravity','.admin-login.txt','.sql-server-credentials.txt','version.json.bak');" ^
  "Get-ChildItem -Path $src -Force | ForEach-Object { if($skipTop -contains $_.Name){ return }; $dst=Join-Path $root $_.Name; if($_.PSIsContainer){ robocopy $_.FullName $dst /E /XD data backups uploads .git node_modules /XF licenses.json telemetry-admin.local.json *.db *.db-wal *.db-shm *.sqlite /NFL /NDL /NJH /NJS /NC /NS /NP | Out-Null } else { Copy-Item -LiteralPath $_.FullName -Destination $dst -Force } };" ^
  "Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue;" ^
  "Write-Host '[OK] Fallback ZIP update applied cleanly.'"
if errorlevel 1 (
    echo [WARN] Update nahi ho saka (internet/server check karein). Existing version ke saath server start ho raha hai...
)

:update_done
echo.

:: ----------------------------------------------------------------------------
:: STEP 4: Start Server
:: ----------------------------------------------------------------------------
:start_server
echo [4/4] Server start kiya ja raha hai...
if exist "logs\.stop_supervisor" del /f /q "logs\.stop_supervisor" >nul 2>&1
if exist "%PROJ_DIR%\START.bat" (
    call "%PROJ_DIR%\START.bat"
    exit /b %errorlevel%
)
if exist "%PROJ_DIR%\server-supervisor.bat" (
    call "%PROJ_DIR%\server-supervisor.bat"
    exit /b %errorlevel%
)
echo [ERROR] START.bat ya server-supervisor.bat nahi mila!
pause
exit /b 1

:check_port
set "K=%K: =%"
if /i "%K%"=="PORT" (
    for /f "tokens=1 delims=# " %%P in ("%V%") do set "V=%%~P"
    set "V=%V:"=%"
    if not "%V%"=="" set "APP_PORT=%V%"
)
exit /b 0
