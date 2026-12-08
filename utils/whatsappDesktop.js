'use strict';

/**
 * WhatsApp Desktop helper (Windows only)
 * --------------------------------------
 * Slip JPEG ko Windows clipboard me daalta hai, `whatsapp://send?phone=...` se
 * chat kholta hai, WhatsApp window ko foreground laata hai, Ctrl+V karta hai aur
 * (opt-in) Enter se send bhi kar deta hai.
 *
 * Poora kaam PowerShell -STA me hota hai kyunki Clipboard image ke liye STA
 * thread zaroori hai. Status asli hota hai (found/pasted/sent) - UI ko jhooth
 * nahi batata.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

function psQuote(value) {
    return String(value == null ? '' : value).replace(/'/g, "''");
}

function buildProtocolUrl({ phone, text, hasImage }) {
    const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-12);
    if (hasImage) {
        return cleanPhone ? `whatsapp://send?phone=${cleanPhone}` : 'whatsapp://';
    }
    const encoded = encodeURIComponent(String(text || ''));
    if (cleanPhone) return `whatsapp://send?phone=${cleanPhone}&text=${encoded}`;
    return `whatsapp://send?text=${encoded}`;
}

function buildDesktopScript({ protoUrl, imgPath, send }) {
    const lines = [
        "$ErrorActionPreference = 'Stop'",
        '$started = Get-Date',
        'Add-Type -AssemblyName System.Windows.Forms',
        'Add-Type -AssemblyName System.Drawing',
        'Add-Type -TypeDefinition @"',
        'using System;',
        'using System.Runtime.InteropServices;',
        'public class CmbcWin {',
        '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);',
        '  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);',
        '  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);',
        '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
        '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);',
        '  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);',
        '  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();',
        '  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();',
        '  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hWnd);',
        '  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);',
        '  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);',
        '  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT pt);',
        '  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);',
        '  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);',
        '  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }',
        '  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }',
        '}',
        '"@',
        '[void][CmbcWin]::SetProcessDPIAware()',
        '$oldCursor = New-Object CmbcWin+POINT',
        '[void][CmbcWin]::GetCursorPos([ref]$oldCursor)',
        '$scale = 1.0',
        `$imgPath = '${psQuote(imgPath)}'`,
        '$hasImage = $false',
        'if ($imgPath -and (Test-Path -LiteralPath $imgPath)) {',
        '  try {',
        '    $img = [System.Drawing.Image]::FromFile($imgPath)',
        '    try { [System.Windows.Forms.Clipboard]::SetImage($img); $hasImage = $true } finally { $img.Dispose() }',
        '  } catch { }',
        '  Remove-Item -LiteralPath $imgPath -Force -ErrorAction SilentlyContinue',
        '}',
        `$protoUrl = '${psQuote(protoUrl)}'`,
        // App pehle se khula hai ya nahi - agar khula hai to chat switch hone ka
        // extra intezaar zaroori hai, warna paste GALAT chat me chala jayega.
        '$already = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -like "WhatsApp*" }).Count -gt 0',
        'try { Start-Process $protoUrl } catch { }',
        '$target = $null',
        `$sendNow = ${send ? '$true' : '$false'}`,
        'for ($i = 0; $i -lt 40; $i++) {',
        // Sirf asli WhatsApp Desktop process - Chrome/Edge ka WhatsApp Web tab
        // window title me "WhatsApp" hone se galat target ban jata tha.
        '  $candidates = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -like "WhatsApp*" })',
        '  if ($candidates.Count -gt 0) { $target = $candidates[0]; break }',
        '  Start-Sleep -Milliseconds 500',
        '}',
        '$result = @{ found = $false; pasted = $false; sent = $false; focusFailed = $false; composeFocus = $false; stalePreview = $false; wasRunning = $already; waitedMs = 0; title = ""; fgProcess = "" }',
        'if ($target) {',
        '  $result.found = $true',
        '  $result.title = [string]$target.MainWindowTitle',
        '  $hwnd = $target.MainWindowHandle',
        '  try { $dpi = [CmbcWin]::GetDpiForWindow($hwnd); if ($dpi -gt 0) { $scale = [double]$dpi / 96.0 } } catch { }',
        '  try { if ([CmbcWin]::IsIconic($hwnd)) { [CmbcWin]::ShowWindow($hwnd, 9) | Out-Null } } catch { }',
        '  try {',
        '    $fg = [CmbcWin]::GetForegroundWindow()',
        '    $fgPid = 0',
        '    $fgTid = [CmbcWin]::GetWindowThreadProcessId($fg, [ref]$fgPid)',
        '    $curTid = [CmbcWin]::GetCurrentThreadId()',
        '    [CmbcWin]::AttachThreadInput($curTid, $fgTid, $true) | Out-Null',
        '    [CmbcWin]::SetForegroundWindow($hwnd) | Out-Null',
        '    [CmbcWin]::AttachThreadInput($curTid, $fgTid, $false) | Out-Null',
        '  } catch { }',
        '  try { $sh = New-Object -ComObject WScript.Shell } catch { }',
        '  try { $null = $sh.AppActivate($target.Id) } catch { }',
        '  if ($already) { Start-Sleep -Milliseconds 2600 } else { Start-Sleep -Milliseconds 1200 }',
        // Focus verification: Windows foreground-lock ke kaaran SetForegroundWindow
        // chup-chaap fail ho sakta hai. Us haalat me Ctrl+V GALAT app me chala jata
        // hai (yahi "desktop me send nahi hota" ka asli karan tha) - isliye paste
        // se pehle confirm karte hain ki foreground process WhatsApp hi hai.
        // Retry loop: kuch tools/browser apna window dobara aage le aate hain,
        // isliye ek baar nahi - kai baar force karte hain.
        '  $fgProc = ""',
        '  for ($t = 0; $t -lt 12; $t++) {',
        '    try { $f = [CmbcWin]::GetForegroundWindow(); $fp = 0; [void][CmbcWin]::GetWindowThreadProcessId($f, [ref]$fp); $fgProc = [string](Get-Process -Id $fp -ErrorAction SilentlyContinue).ProcessName } catch { }',
        '    if ($fgProc -like "WhatsApp*") { break }',
        '    try { $null = $sh.AppActivate($target.Id) } catch { }',
        // ALT key trick: Windows foreground-lock ko bypass karta hai (warna
        // AppActivate/SetForegroundWindow chup-chaap fail ho jate hain).
        '    try { [CmbcWin]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 50; [CmbcWin]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero) } catch { }',
        '    try { [void][CmbcWin]::SetForegroundWindow($hwnd) } catch { }',
        '    Start-Sleep -Milliseconds 350',
        '  }',
        '  try { $f = [CmbcWin]::GetForegroundWindow(); $fp = 0; [void][CmbcWin]::GetWindowThreadProcessId($f, [ref]$fp); $fgProc = [string](Get-Process -Id $fp -ErrorAction SilentlyContinue).ProcessName } catch { }',
        '  $result.fgProcess = $fgProc',
        '  if ($fgProc -notlike "WhatsApp*") { $result.focusFailed = $true }',
        // Agar pehle se koi purana attachment preview khula hai to ESC se band
        // karo - warna naya Ctrl+V purani preview ko replace nahi karta aur
        // Enter par kuch bhi send nahi hota.
        '  if (-not $result.focusFailed) { try { [System.Windows.Forms.SendKeys]::SendWait("{ESC}"); Start-Sleep -Milliseconds 350 } catch { } }',
        // WhatsApp window activate hone par focus aksar SEARCH box me hota hai.
        // Message box par click karke focus wahan le jaate hain, tabhi Ctrl+V
        // image attach karti hai (warna kuch bhi paste nahi hota tha).
        '  $clicked = $false',
        '  if (-not $result.focusFailed) {',
        '    try {',
        '      $wr = New-Object CmbcWin+RECT',
        '      [void][CmbcWin]::GetWindowRect($hwnd, [ref]$wr)',
        '      $wx = $wr.Left + [int](($wr.Right - $wr.Left) * 0.66)',
        '      $wy = $wr.Bottom - [int](52 * $scale)',
        '      if ($wx -gt $wr.Left -and $wy -gt $wr.Top -and $wx -lt $wr.Right -and $wy -lt $wr.Bottom) {',
        '        [void][CmbcWin]::SetCursorPos($wx, $wy)',
        '        Start-Sleep -Milliseconds 120',
        '        [CmbcWin]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)',
        '        Start-Sleep -Milliseconds 70',
        '        [CmbcWin]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)',
        '        Start-Sleep -Milliseconds 450',
        // Agar WhatsApp me pehle se attachment preview khula hai to ye click
        // "+" (add media) par lagta hai aur Windows file dialog khul jata hai.
        // Us haalat me dialog band karke user ko saaf batate hain - andha paste
        // karke galat jagah Enter nahi dabate.
        '        if ([CmbcWin]::GetForegroundWindow() -ne $hwnd) {',
        '          try { [System.Windows.Forms.SendKeys]::SendWait("{ESC}") } catch { }',
        '          $result.stalePreview = $true',
        '          Start-Sleep -Milliseconds 300',
        '        } else {',
        '          $clicked = $true',
        '        }',
        '      }',
        '    } catch { }',
        '    [void][CmbcWin]::SetCursorPos($oldCursor.X, $oldCursor.Y)',
        '  }',
        '  $result.composeFocus = $clicked',
        '  if ($hasImage -and -not $result.focusFailed -and $clicked) {',
        '    [System.Windows.Forms.SendKeys]::SendWait("^v")',
        '    $result.pasted = $true',
        '    Start-Sleep -Milliseconds 1500',
        '  }',
        '  if ($sendNow -and ($result.pasted -or ($clicked -and -not $hasImage))) {',
        '    [System.Windows.Forms.SendKeys]::SendWait("{ENTER}")',
        '    $result.sent = $true',
        '  }',
        '}',
        '$result.waitedMs = [int]((Get-Date) - $started).TotalMilliseconds',
        'Write-Output ("CMBC_WA_RESULT:" + ($result | ConvertTo-Json -Compress))'
    ];
    return lines.join('\r\n');
}

function parseStatus(stdout) {
    const marker = 'CMBC_WA_RESULT:';
    for (const line of String(stdout || '').split(/\r?\n/)) {
        const idx = line.indexOf(marker);
        if (idx < 0) continue;
        try { return JSON.parse(line.slice(idx + marker.length).trim()); } catch (_) { }
    }
    return null;
}

async function shareViaWhatsAppDesktop({ phone = '', text = '', imageDataUrl = '', send = true } = {}) {
    let tmpImg = '';
    try {
        if (process.platform !== 'win32') {
            return { success: false, error: 'Local Windows host only' };
        }

        if (String(imageDataUrl).startsWith('data:image/')) {
            const b64 = String(imageDataUrl).split(',')[1] || '';
            if (b64) {
                tmpImg = path.join(os.tmpdir(), `cmbc_wa_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.jpg`);
                fs.writeFileSync(tmpImg, Buffer.from(b64, 'base64'));
            }
        }

        const hasImage = Boolean(tmpImg);
        const protoUrl = buildProtocolUrl({ phone, text, hasImage });
        const script = buildDesktopScript({ protoUrl, imgPath: tmpImg, send });
        const encoded = Buffer.from(script, 'utf16le').toString('base64');

        const run = await new Promise((resolve) => {
            execFile('powershell.exe', [
                '-STA', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden',
                '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded
            ], { windowsHide: true, timeout: 45000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
                resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') });
            });
        });

        const status = parseStatus(run.stdout);
        if (!status) {
            return {
                success: false,
                error: run.err ? String(run.err.message || run.err) : 'WhatsApp Desktop helper failed',
                details: run.stderr.slice(-500)
            };
        }

        if (status.found === false) status.appMissing = true;
        if (!send) status.sent = false;
        return { success: true, status };
    } catch (err) {
        return { success: false, error: err && err.message ? err.message : String(err) };
    } finally {
        if (tmpImg) { try { fs.unlinkSync(tmpImg); } catch (_) { } }
    }
}

module.exports = {
    buildProtocolUrl,
    buildDesktopScript,
    parseStatus,
    shareViaWhatsAppDesktop
};
