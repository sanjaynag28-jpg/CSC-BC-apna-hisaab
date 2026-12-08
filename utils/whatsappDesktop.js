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
        '}',
        '"@',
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
        'try { Start-Process $protoUrl } catch { }',
        '$target = $null',
        `$sendNow = ${send ? '$true' : '$false'}`,
        'for ($i = 0; $i -lt 40; $i++) {',
        '  $candidates = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and ($_.ProcessName -like "WhatsApp*" -or $_.ProcessName -like "WhatsApp.Root" -or $_.MainWindowTitle -like "*WhatsApp*") })',
        '  if ($candidates.Count -gt 0) { $target = $candidates[0]; break }',
        '  Start-Sleep -Milliseconds 500',
        '}',
        '$result = @{ found = $false; pasted = $false; sent = $false; waitedMs = 0; title = "" }',
        'if ($target) {',
        '  $result.found = $true',
        '  $result.title = [string]$target.MainWindowTitle',
        '  $hwnd = $target.MainWindowHandle',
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
        '  try { $sh = New-Object -ComObject WScript.Shell; $null = $sh.AppActivate($target.Id) } catch { }',
        '  Start-Sleep -Milliseconds 1600',
        '  if ($hasImage) {',
        '    [System.Windows.Forms.SendKeys]::SendWait("^v")',
        '    $result.pasted = $true',
        '    Start-Sleep -Milliseconds 1500',
        '  }',
        '  if ($sendNow) {',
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
