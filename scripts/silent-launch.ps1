param(
    [string]$ProjectDir = '',
    [ValidateSet('boot', 'logon', 'open', 'supervisor', 'repair')][string]$Mode = 'logon'
)

$ErrorActionPreference = 'SilentlyContinue'

if ([string]::IsNullOrWhiteSpace($ProjectDir)) {
    if ($PSScriptRoot) {
        $ProjectDir = Split-Path -Parent $PSScriptRoot
    }
}
$resolved = Resolve-Path -LiteralPath $ProjectDir -ErrorAction SilentlyContinue
if ($resolved) { $ProjectDir = $resolved.Path }
$ProjectDir = $ProjectDir.Trim('"', "'", ' ').TrimEnd('\', '/')
if (-not $ProjectDir -or -not (Test-Path -LiteralPath $ProjectDir)) { exit 1 }
try { Set-Location -LiteralPath $ProjectDir } catch { }

$logsDir = Join-Path $ProjectDir 'logs'
$cfgDir = Join-Path $ProjectDir 'config'
if (-not (Test-Path -LiteralPath $logsDir)) { New-Item -ItemType Directory -Force -Path $logsDir | Out-Null }
if (-not (Test-Path -LiteralPath $cfgDir)) { New-Item -ItemType Directory -Force -Path $cfgDir | Out-Null }

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

# ---------------------------------------------------------------------------
# Zero-flash process launcher.
# `Start-Process -WindowStyle Hidden` par Windows kabhi-kabhi console window
# ek pal ke liye dikha deta hai. Ye .NET route (UseShellExecute=false +
# CreateNoWindow=true + Hidden) 100% invisible child deta hai — koi CMD /
# PowerShell flash nahi.
# ---------------------------------------------------------------------------
function Start-HiddenProcess {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [string]$ArgumentLine = '',
        [string]$WorkDir = ''
    )
    try {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $FilePath
        if ($ArgumentLine) { $psi.Arguments = $ArgumentLine }
        if ($WorkDir) { $psi.WorkingDirectory = $WorkDir }
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
        return [System.Diagnostics.Process]::Start($psi)
    } catch { return $null }
}

function Format-ArgumentLine {
    param([string[]]$Items)
    $parts = @()
    foreach ($it in $Items) {
        if ($null -eq $it) { continue }
        $s = [string]$it
        if ($s -match '[\s"]') { $parts += ('"' + ($s -replace '"', '\"') + '"') } else { $parts += $s }
    }
    return ($parts -join ' ')
}

# ---------------------------------------------------------------------------
# Stuck (atki hui) CMD / PowerShell window self-heal.
# Sirf is project se related processes ko touch karta hai:
#   - duplicate server-supervisor.bat CMD -> live node child wala rakhta hai
#   - healthy server ke saath orphan supervisor (koi node child nahi) -> hatao
#   - 10 min se purane silent-launch helpers -> hatao
# ---------------------------------------------------------------------------
function Clear-StuckProjectConsoles {
    try {
        $projLower = $ProjectDir.ToLowerInvariant()
        $allProcs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue
        $nodeChildOf = @{}
        foreach ($np in $allProcs) {
            if ($np.Name -ieq 'node.exe' -and $np.ParentProcessId) {
                $nodeChildOf[[int]$np.ParentProcessId] = $true
            }
        }
        $sups = @()
        foreach ($p in $allProcs) {
            $cl = [string]$p.CommandLine
            if (-not $cl) { continue }
            $clLower = $cl.ToLowerInvariant()
            if ($p.Name -ieq 'cmd.exe' -and $clLower -like '*server-supervisor.bat*' -and $clLower -like "*$projLower*") {
                $sups += $p
            } elseif ($p.Name -ieq 'powershell.exe' -and $clLower -like '*silent-launch.ps1*' -and $clLower -like "*$projLower*" -and [int]$p.ProcessId -ne $PID) {
                $ageMin = 0
                try { $ageMin = ((Get-Date) - $p.CreationDate).TotalMinutes } catch { }
                if ($ageMin -gt 10) {
                    Stop-Process -Id ([int]$p.ProcessId) -Force -ErrorAction SilentlyContinue
                }
            }
        }
        if ($sups.Count -eq 0) { return }

        $health = Test-ServerHealth -CheckPort $port
        $keep = $null
        foreach ($s in $sups) {
            if ($nodeChildOf.ContainsKey([int]$s.ProcessId)) { $keep = $s; break }
        }
        if (-not $keep -and $health.Ready) {
            # Server healthy hai par kisi supervisor ke paas node child nahi:
            # ye atka/orphan supervisor hai — port ke liye ladta hai, isliye hatao.
            foreach ($s in $sups) {
                if ($nodeChildOf.ContainsKey([int]$s.ProcessId)) { continue }
                Stop-Process -Id ([int]$s.ProcessId) -Force -ErrorAction SilentlyContinue
            }
            return
        }
        if (-not $keep) {
            $keep = ($sups | Sort-Object CreationDate -Descending | Select-Object -First 1)
        }
        foreach ($s in $sups) {
            if ([int]$s.ProcessId -eq [int]$keep.ProcessId) { continue }
            if ($nodeChildOf.ContainsKey([int]$s.ProcessId)) { continue }
            try {
                Stop-Process -Id ([int]$s.ProcessId) -Force -ErrorAction SilentlyContinue
                $logLine = "[" + (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ') + "] [self-heal] Stuck duplicate supervisor CMD cleaned (PID " + $s.ProcessId + ")"
                Add-Content -LiteralPath (Join-Path $logsDir 'auto-update.log') -Value $logLine -ErrorAction SilentlyContinue
            } catch { }
        }
    } catch { }
}

function Read-ConfiguredPort {
    $envPath = Join-Path $ProjectDir '.env'
    if (Test-Path -LiteralPath $envPath) {
        try {
            $raw = (Get-Content -LiteralPath $envPath -Raw -ErrorAction SilentlyContinue).TrimStart([char]0xFEFF)
            if ($raw -match '(?m)^\s*PORT\s*=\s*(\d+)') {
                $p = [int]$Matches[1]
                if ($p -gt 0 -and $p -le 65535) { return $p }
            }
        } catch { }
    }
    return 4000
}

function Write-BootStatusJs {
    param([int]$Pct, [int]$Step, [string]$Stage, [string]$Title, [string]$Detail, [int]$Port, [string]$ErrorMsg = '')
    try {
        $ver = ''
        $verFile = Join-Path $ProjectDir 'version.json'
        if (Test-Path -LiteralPath $verFile) {
            try { $ver = (Get-Content -LiteralPath $verFile -Raw | ConvertFrom-Json).version } catch { }
        }
        $obj = @{
            pct       = $Pct
            step      = $Step
            stage     = $Stage
            title     = $Title
            detail    = $Detail
            port      = $Port
            version   = "$ver"
            ok        = ($Pct -ge 100 -and $Stage -eq 'ready')
            error     = $ErrorMsg
            pid       = $PID
            updatedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        }
        $js = "window.__CMBC_BOOT_STATUS = " + ($obj | ConvertTo-Json -Compress) + ";`n"
        $statusFile = Join-Path $logsDir 'startup-status.js'
        [System.IO.File]::WriteAllText($statusFile, $js, $utf8NoBom)
    } catch { }
}

function Test-ServerHealth {
    param([int]$CheckPort)
    try {
        $req = [System.Net.HttpWebRequest]::Create("http://127.0.0.1:$CheckPort/api/health?_t=$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())")
        $req.Proxy = $null
        $req.Timeout = 1500
        $req.ReadWriteTimeout = 1500
        $req.Method = 'GET'
        $resp = $req.GetResponse()
        $code = [int]$resp.StatusCode
        $sr = New-Object System.IO.StreamReader($resp.GetResponseStream())
        $body = $sr.ReadToEnd()
        $sr.Close()
        $resp.Close()
        $uptimeSec = 0
        if ($body -match '"uptimeSeconds"\s*:\s*(\d+)') { $uptimeSec = [int]$Matches[1] }
        return @{ Listening = $true; Ready = ($code -eq 200 -and $body -match '"dbReady"\s*:\s*true'); IsOurApp = ($body -match '"bootId"|"startupStage"|"dbReady"'); UptimeSeconds = $uptimeSec }
    } catch [System.Net.WebException] {
        if ($_.Exception.Response) {
            $body = ''
            try {
                $sr = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
                $body = $sr.ReadToEnd()
                $sr.Close()
            } catch { }
            try { $_.Exception.Response.Close() } catch { }
            $uptimeSec = 0
            if ($body -match '"uptimeSeconds"\s*:\s*(\d+)') { $uptimeSec = [int]$Matches[1] }
            return @{ Listening = $true; Ready = $false; IsOurApp = ($body -match '"bootId"|"startupStage"|"dbReady"'); UptimeSeconds = $uptimeSec }
        }
        return @{ Listening = $false; Ready = $false; IsOurApp = $false; UptimeSeconds = 0 }
    } catch {
        return @{ Listening = $false; Ready = $false; IsOurApp = $false; UptimeSeconds = 0 }
    }
}

$port = Read-ConfiguredPort

# If an earlier timing hiccup put .env on an alternate fallback port (e.g. 4001)
# while Port 4000 is actually free & healthy-free, check 4000 too before opening splash!
$autoFallbackPorts = @(4001, 4545, 4040, 4800, 5050, 8090)
if ($autoFallbackPorts -contains $port) {
    $h4000 = Test-ServerHealth -CheckPort 4000
    if ($h4000.Listening -and $h4000.IsOurApp) {
        $port = 4000
    }
}

# Step 1: On logon/open, IMMEDIATELY launch Chrome (or Edge fallback) with live splash
# before anything else so the user never sees "This site can't be reached"!
if ($Mode -eq 'logon' -or $Mode -eq 'open') {
    $healthNow = Test-ServerHealth -CheckPort $port
    if (-not $healthNow.Ready) {
        Write-BootStatusJs -Pct 8 -Step 1 -Stage 'preflight' `
            -Title 'Server start ho raha hai...' `
            -Detail "Port $port aur runtime environment verify kiya ja raha hai..." `
            -Port $port
    }
    $openPs = Join-Path $ProjectDir 'utils\open_browser.ps1'
    if (Test-Path -LiteralPath $openPs) {
        $bArgs = @('-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', $openPs, '-ProjectDir', $ProjectDir, '-Port', "$port")
        if ($Mode -eq 'logon') { $bArgs += '-LogonOnce' }
        $null = Start-HiddenProcess -FilePath "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" -ArgumentLine (Format-ArgumentLine $bArgs) -WorkDir $ProjectDir
    }
}

# Step 2: Single-instance launcher mutex so parallel autostart triggers do not race
$mutex = $null
$gotLock = $false
try {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $hex = ([BitConverter]::ToString($sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($ProjectDir.ToLowerInvariant())))).Replace('-', '').Substring(0, 12)
    $sha.Dispose()
    $mutex = New-Object System.Threading.Mutex($false, "Local\CMBC_Launch_$hex")
    $gotLock = $mutex.WaitOne(12000)
} catch { }

try {
    # Clean stale .updating lock (>3 min or dead updater PID) so boot is never blocked
    $updFlag = Join-Path $logsDir '.updating'
    $updLock = Join-Path $logsDir '.auto_update.lock'
    if (Test-Path -LiteralPath $updFlag) {
        $staleUpd = $false
        try {
            $rawPid = (Get-Content -LiteralPath $updFlag -Raw -ErrorAction SilentlyContinue).Trim()
            $ageSec = ([DateTime]::UtcNow - (Get-Item -LiteralPath $updFlag).LastWriteTimeUtc).TotalSeconds
            if ($ageSec -gt 180) { $staleUpd = $true }
            elseif ($rawPid -match '^\d+$') {
                if (-not (Get-Process -Id ([int]$rawPid) -ErrorAction SilentlyContinue)) { $staleUpd = $true }
            }
        } catch { $staleUpd = $true }
        if ($staleUpd) {
            Remove-Item -LiteralPath $updFlag -Force -ErrorAction SilentlyContinue
            Remove-Item -LiteralPath $updLock -Force -ErrorAction SilentlyContinue
        }
    }

    # Clean stale .supervisor_relaunch (>45s) so supervisor never gets stuck exited on boot/wake
    $relaunchFlag = Join-Path $logsDir '.supervisor_relaunch'
    $relaunchHandoffActive = $false
    if (Test-Path -LiteralPath $relaunchFlag) {
        try {
            $relAge = ([DateTime]::UtcNow - (Get-Item -LiteralPath $relaunchFlag).LastWriteTimeUtc).TotalSeconds
            if ($relAge -gt 45) { Remove-Item -LiteralPath $relaunchFlag -Force -ErrorAction SilentlyContinue }
            else { $relaunchHandoffActive = $true }
        } catch { }
    }

    # Handle .stop_supervisor intelligently:
    # - In 'open' or 'logon', always clear stop sentinel so PC startup/shortcut always works.
    # - In 'boot', clear if created before this Windows boot or stale (>10m).
    # - In 'supervisor' or 'repair', respect STOP.bat only if created AFTER current Windows boot (reboot auto-clears it).
    $stopFile = Join-Path $logsDir '.stop_supervisor'
    if (Test-Path -LiteralPath $stopFile) {
        $clearStop = $false
        if ($Mode -eq 'open' -or $Mode -eq 'logon') {
            $clearStop = $true
        } else {
            try {
                $stopItem = Get-Item -LiteralPath $stopFile
                $osBoot = (Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue).LastBootUpTime
                if ($osBoot -and $stopItem.LastWriteTime -lt $osBoot) {
                    $clearStop = $true
                } elseif ($Mode -eq 'boot' -and (([DateTime]::Now - $stopItem.LastWriteTime).TotalMinutes -gt 10)) {
                    $clearStop = $true
                }
            } catch { $clearStop = $true }
        }
        if ($clearStop) {
            Remove-Item -LiteralPath $stopFile -Force -ErrorAction SilentlyContinue
        } else {
            exit 0
        }
    }

    # Stuck / duplicate CMD windows ko safely clean karo (sirf is project ke)
    if ($Mode -eq 'supervisor' -or $Mode -eq 'repair') {
        Clear-StuckProjectConsoles
    }

    # Re-check health after acquiring mutex; if OUR server is already listening and healthy
    # (or still within 75s startup window), exit fast without spawning a duplicate supervisor.
    # If stuck !Ready for >75s, fall through to kill hung PID and restart cleanly.
    $health = Test-ServerHealth -CheckPort $port
    if ($Mode -ne 'repair' -and $health.Listening -and $health.IsOurApp -and ($health.Ready -or $health.UptimeSeconds -le 75)) {
        if ($health.Ready -and $Mode -ne 'supervisor') {
            Write-BootStatusJs -Pct 100 -Step 5 -Stage 'ready' `
                -Title 'Server 100% Live!' `
                -Detail "Port $port par server ready hai. App khul raha hai..." `
                -Port $port
        }
        exit 0
    }
    if ($health.Listening -and $health.IsOurApp -and (-not $health.Ready) -and $health.UptimeSeconds -gt 75) {
        try {
            $hungConns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
            foreach ($hc in $hungConns) {
                if ($hc.OwningProcess -gt 4) {
                    Stop-Process -Id $hc.OwningProcess -Force -ErrorAction SilentlyContinue
                }
            }
            Start-Sleep -Milliseconds 500
        } catch { }
    }

    # Verify Node.js v22+ exists and persist path for SYSTEM BootService visibility
    $nodeCandidates = @(
        (Join-Path $ProjectDir '.runtime\nodejs\node.exe'),
        "$env:ProgramFiles\nodejs\node.exe",
        "$env:LOCALAPPDATA\Programs\nodejs\node.exe",
        "${env:ProgramFiles(x86)}\nodejs\node.exe"
    )
    $nodeCfg = Join-Path $cfgDir 'node-path.txt'
    if (Test-Path -LiteralPath $nodeCfg) {
        $savedNode = (Get-Content -LiteralPath $nodeCfg -Raw -ErrorAction SilentlyContinue).Trim()
        if ($savedNode) { $nodeCandidates += $savedNode }
    }
    $resolvedNode = $null
    foreach ($cand in $nodeCandidates) {
        if ($cand -and (Test-Path -LiteralPath $cand)) {
            try {
                $verStr = & $cand -e "console.log(parseInt(process.versions.node.split('.')[0],10))" 2>$null
                if ([int]$verStr -ge 22) { $resolvedNode = $cand; break }
            } catch { }
        }
    }
    if (-not $resolvedNode) {
        try {
            $cmdNode = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
            if ($cmdNode -and (Test-Path -LiteralPath $cmdNode)) {
                $verStr = & $cmdNode -e "console.log(parseInt(process.versions.node.split('.')[0],10))" 2>$null
                if ([int]$verStr -ge 22) { $resolvedNode = $cmdNode }
            }
        } catch { }
    }
    if ($resolvedNode) {
        try { [System.IO.File]::WriteAllText($nodeCfg, $resolvedNode, $utf8NoBom) } catch { }
    } else {
        Write-BootStatusJs -Pct 12 -Step 1 -Stage 'error' `
            -Title 'Node.js v22+ nahi mila' `
            -Detail 'AI_DOCTOR_SQLITE.bat ya SETUP.bat chalakar Node.js runtime repair karein.' `
            -Port $port -ErrorMsg 'Node.js v22+ missing'
        exit 1
    }

    # Self-Heal 1: Ensure .env exists with valid PORT, DB_TYPE=sqlite, and non-empty JWT_SECRET
    try {
        $envPath = Join-Path $ProjectDir '.env'
        $envEx = Join-Path $ProjectDir '.env.example'
        if (-not (Test-Path -LiteralPath $envPath)) {
            if (Test-Path -LiteralPath $envEx) {
                Copy-Item -LiteralPath $envEx -Destination $envPath -Force -ErrorAction SilentlyContinue
            } else {
                [System.IO.File]::WriteAllText($envPath, "PORT=4000`r`nHOST=0.0.0.0`r`nDB_TYPE=sqlite`r`nDB_FILE=database/data/cash_management.db`r`nJWT_SECRET=`r`nALLOW_LOCAL_AUTO_LOGIN=true`r`nAUTO_UPDATE_DISABLED=false`r`n", $utf8NoBom)
            }
        }
        if (Test-Path -LiteralPath $envPath) {
            $envTxt = (Get-Content -LiteralPath $envPath -Raw -ErrorAction SilentlyContinue).TrimStart([char]0xFEFF)
            $envDirty = $false
            if ($envTxt -notmatch '(?m)^\s*DB_TYPE\s*=') { $envTxt = $envTxt.TrimEnd() + "`r`nDB_TYPE=sqlite`r`n"; $envDirty = $true }
            if ($envTxt -notmatch '(?m)^\s*JWT_SECRET\s*=\s*\S+') {
                $rng = New-Object System.Security.Cryptography.RNGCryptoServiceProvider
                $rawB = New-Object byte[] 48
                $rng.GetBytes($rawB)
                $rng.Dispose()
                $sec = [Convert]::ToBase64String($rawB).Replace('+', '-').Replace('/', '_').TrimEnd('=')
                if ($envTxt -match '(?m)^\s*JWT_SECRET\s*=') {
                    $envTxt = [regex]::Replace($envTxt, '(?m)^\s*JWT_SECRET\s*=.*$', "JWT_SECRET=$sec")
                } else {
                    $envTxt = $envTxt.TrimEnd() + "`r`nJWT_SECRET=$sec`r`n"
                }
                $envDirty = $true
            }
            if ($envDirty) { [System.IO.File]::WriteAllText($envPath, $envTxt, $utf8NoBom) }
        }
    } catch { }

    # Self-Heal 2: Verify core native SQLite & Express modules load cleanly; repair silently if damaged
    $pkgFile = Join-Path $ProjectDir 'package.json'
    if ((Test-Path -LiteralPath $pkgFile) -and (-not (Test-Path -LiteralPath $updFlag))) {
        $depsHealthy = $false
        try {
            $env:CMBC_PROJ_DIR = $ProjectDir
            & $resolvedNode -e "const path=require('path'),root=process.env.CMBC_PROJ_DIR||process.cwd();const D=require(path.join(root,'node_modules','better-sqlite3'));require(path.join(root,'node_modules','express'));const d=new D(':memory:');d.close();" 2>$null
            if ($LASTEXITCODE -eq 0) { $depsHealthy = $true }
        } catch { }
        if (-not $depsHealthy) {
            Write-BootStatusJs -Pct 15 -Step 1 -Stage 'repairing_deps' `
                -Title 'Modules Auto-Repair Ho Rahe Hain...' `
                -Detail 'better-sqlite3 / Express dependencies silent repair ho rahi hain...' `
                -Port $port
            try {
                $nodeDir = Split-Path -Parent $resolvedNode
                $npmCmd = Join-Path $nodeDir 'npm.cmd'
                if (-not (Test-Path -LiteralPath $npmCmd)) {
                    $foundNpm = (Get-Command npm.cmd -ErrorAction SilentlyContinue).Source
                    if ($foundNpm) { $npmCmd = $foundNpm } else { $npmCmd = 'npm.cmd' }
                }
                $npmArgLine = '/d /s /c ""' + $npmCmd + '" install --omit=dev --no-audit --no-fund"'
                $pRepair = Start-HiddenProcess -FilePath "$env:ComSpec" -ArgumentLine $npmArgLine -WorkDir $ProjectDir
                if ($pRepair) { $pRepair.WaitForExit(120000) | Out-Null }
            } catch { }
        }
    }

    # Self-Heal 3: Flush stale SQLite WAL locks after crash/power-cut when running in repair mode
    if ($Mode -eq 'repair') {
        try {
            $walFixJs = "const fs=require('fs'),path=require('path'),D=require('better-sqlite3');const dirs=[path.join(process.cwd(),'database','data'),path.join(process.cwd(),'database','data','users')];for(const d of dirs){if(!fs.existsSync(d))continue;for(const f of fs.readdirSync(d)){if(!f.endsWith('.db'))continue;try{const c=new D(path.join(d,f),{timeout:4000});c.pragma('busy_timeout=4000');c.pragma('wal_checkpoint(TRUNCATE)');c.close();}catch(_){}}}"
            & $resolvedNode -e $walFixJs 2>$null | Out-Null
        } catch { }
    }

    # Auto-heal Windows Hyper-V / WinNAT excluded port or foreign conflict before starting server
    function Test-PortBindableLocal {
        param([int]$TestP)
        try {
            $excl = & netsh int ipv4 show excludedportrange protocol=tcp 2>$null
            foreach ($line in $excl) {
                if ($line -match '^\s*(\d+)\s+(\d+)') {
                    if ($TestP -ge [int]$Matches[1] -and $TestP -le [int]$Matches[2]) { return $false }
                }
            }
        } catch { }
        try {
            $l = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Any, $TestP)
            $l.Start(); $l.Stop(); return $true
        } catch { return $false }
    }

    # Check if an orphan project node.exe holds the port without answering health
    $killedOrphan = $false
    try {
        $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
        foreach ($c in $conns) {
            if ($c.OwningProcess -le 4) { continue }
            $pObj = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
            $w = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)" -ErrorAction SilentlyContinue
            $isProj = ($w -and $w.CommandLine -and ($w.CommandLine -like '*server.js*' -or $w.CommandLine -like "*$ProjectDir*"))
            if ($isProj -or ($pObj -and $pObj.ProcessName -ieq 'node' -and -not ($w -and $w.CommandLine))) {
                Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue
                $killedOrphan = $true
            }
        }
        if ($killedOrphan) {
            for ($wTry = 0; $wTry -lt 12; $wTry++) {
                Start-Sleep -Milliseconds 250
                if (Test-PortBindableLocal -TestP $port) { break }
            }
        }
    } catch { }

    # Prefer restoring canonical Port 4000 automatically if an earlier hiccup wrote 4001/4545 while 4000 is actually free
    if (($autoFallbackPorts -contains $port) -and (Test-PortBindableLocal -TestP 4000)) {
        $port = 4000
        $envPath = Join-Path $ProjectDir '.env'
        if (Test-Path -LiteralPath $envPath) {
            $txt = (Get-Content -LiteralPath $envPath -Raw -ErrorAction SilentlyContinue).TrimStart([char]0xFEFF)
            if ($txt -match '(?m)^\s*PORT\s*=') { $txt = [regex]::Replace($txt, '(?m)^\s*PORT\s*=.*$', "PORT=4000") }
            else { $txt = "PORT=4000`r`n" + $txt }
            [System.IO.File]::WriteAllText($envPath, $txt, $utf8NoBom)
        }
    }

    if (-not (Test-PortBindableLocal -TestP $port)) {
        # Re-check if our own server started listening while we waited!
        $recheck = Test-ServerHealth -CheckPort $port
        if ($recheck.Listening -and $recheck.IsOurApp) { exit 0 }

        foreach ($candPort in @(4000, 4001, 4545, 4040, 4800, 5050, 8090)) {
            if (Test-PortBindableLocal -TestP $candPort) {
                $port = $candPort
                $envPath = Join-Path $ProjectDir '.env'
                if (Test-Path -LiteralPath $envPath) {
                    $txt = (Get-Content -LiteralPath $envPath -Raw -ErrorAction SilentlyContinue).TrimStart([char]0xFEFF)
                    if ($txt -match '(?m)^\s*PORT\s*=') {
                        $txt = [regex]::Replace($txt, '(?m)^\s*PORT\s*=.*$', "PORT=$port")
                    } else {
                        $txt = "PORT=$port`r`n" + $txt
                    }
                    [System.IO.File]::WriteAllText($envPath, $txt, $utf8NoBom)
                }
                break
            }
        }
    }

    # In repair mode, preflight/repair fixes are done — return cleanly to the calling supervisor
    if ($Mode -eq 'repair') {
        exit 0
    }

    # Ensure only one server-supervisor.bat is running for this ProjectDir.
    # During a .supervisor_relaunch handoff, wait briefly for the exiting old supervisor
    # instead of treating the dying process as active and leaving the PC without any supervisor!
    $supRunning = $false
    try {
        $waitLoops = if ($relaunchHandoffActive -or (Test-Path -LiteralPath $relaunchFlag)) { 14 } else { 1 }
        for ($sTry = 0; $sTry -lt $waitLoops; $sTry++) {
            $existingSups = Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" -ErrorAction SilentlyContinue |
                Where-Object { $_.CommandLine -and $_.CommandLine -like '*server-supervisor.bat*' -and $_.CommandLine -like "*$ProjectDir*" }
            if (-not $existingSups) {
                $supRunning = $false
                break
            }
            $supRunning = $true
            if ($sTry -lt ($waitLoops - 1)) { Start-Sleep -Milliseconds 400 }
        }
        if ($supRunning -and (Test-Path -LiteralPath $relaunchFlag)) {
            Remove-Item -LiteralPath $relaunchFlag -Force -ErrorAction SilentlyContinue
            $supRunning = $false
        }
    } catch { }

    if (-not $supRunning) {
        # Cold-start (boot/logon/open): server chalane se pehle latest update check + apply karein
        if (($Mode -in @('open', 'logon', 'boot')) -and $resolvedNode -and (Test-Path -LiteralPath (Join-Path $ProjectDir 'utils\autoUpdater.js'))) {
            $autoUpdDisabled = $false
            try {
                $envRaw = Get-Content -LiteralPath (Join-Path $ProjectDir '.env') -Raw -ErrorAction SilentlyContinue
                if ($envRaw -match '(?m)^\s*AUTO_UPDATE_DISABLED\s*=\s*true\s*$') { $autoUpdDisabled = $true }
            } catch { }
            if (-not $autoUpdDisabled) {
                Write-BootStatusJs -Pct 14 -Step 1 -Stage 'updating' `
                    -Title 'Latest Update Check Ho Raha Hai...' `
                    -Detail 'Server start hone se pehle latest update check & apply ho raha hai...' `
                    -Port $port
                $updCmd = "const u=require('./utils/autoUpdater');u.runSilentAutoUpdate({force:true,allowImmediateApply:true,restartOnUpdate:false,isCli:true}).then(()=>process.exit(0)).catch(()=>process.exit(0));"
                $updArg = Format-ArgumentLine -Items @('-e', $updCmd)
                $updProc = Start-HiddenProcess -FilePath $resolvedNode -ArgumentLine $updArg -WorkDir $ProjectDir
                if ($updProc) {
                    try { $null = $updProc.WaitForExit(45000) } catch { }
                    if (-not $updProc.HasExited) {
                        try { $updProc.Kill() } catch { }
                    }
                }
            }
        }

        Write-BootStatusJs -Pct 18 -Step 2 -Stage 'launching_node' `
            -Title 'Node.js Server Start Ho Raha Hai...' `
            -Detail "Port $port par background supervisor launch ho raha hai..." `
            -Port $port

        $supBat = Join-Path $ProjectDir 'server-supervisor.bat'
        if (Test-Path -LiteralPath $supBat) {
            # Safe argument list handles spaces & '&' in ProjectDir cleanly
            $argLine = '/d /s /c "' + "`"$supBat`"" + '"'
            $null = Start-HiddenProcess -FilePath "$env:ComSpec" -ArgumentLine $argLine -WorkDir $ProjectDir
        } else {
            $null = Start-HiddenProcess -FilePath $resolvedNode -ArgumentLine 'server.js' -WorkDir $ProjectDir
        }
    }
} finally {
    if ($gotLock -and $mutex) {
        try { $mutex.ReleaseMutex() } catch { }
        try { $mutex.Dispose() } catch { }
    }
}
exit 0
