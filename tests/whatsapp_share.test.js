const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const waDesktop = require('../utils/whatsappDesktop');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('whatsapp desktop helper: script valid hai, slip paste karta hai par auto-send nahi', () => {
    const script = waDesktop.buildDesktopScript({
        protoUrl: 'whatsapp://send?phone=919876543210',
        imgPath: 'C:\\Temp\\cmbc-slip.jpg'
    });

    assert.match(script, /CMBC_WA_RESULT:/);
    assert.match(script, /Add-Type -AssemblyName System\.Windows\.Forms/);
    assert.match(script, /AttachThreadInput/);
    assert.match(script, /SetForegroundWindow/);
    assert.match(script, /AppActivate/);
    assert.match(script, /SendWait\("\^v"\)/);
    assert.doesNotMatch(script, /SendWait\("\{ENTER\}"\)/);
    assert.doesNotMatch(script, /\$sendNow/);
    assert.match(script, /ConvertTo-Json/);
    // App pehle se khula ho to paste se pehle zyada intezaar (galat chat me paste na ho)
    assert.match(script, /\$already = @\(Get-Process/);
    assert.match(script, /if \(\$already\) \{ Start-Sleep -Milliseconds 2600 \} else \{ Start-Sleep -Milliseconds 1200 \}/);
    assert.match(script, /wasRunning = \$already/);
    // Chrome/Edge ka WhatsApp Web tab galat target na bane
    assert.doesNotMatch(script, /MainWindowTitle -like "\*WhatsApp\*"/);
    // Search box ke bajaye message box par click (warna paste/Enter kuch nahi karta)
    assert.match(script, /SetCursorPos/);
    assert.match(script, /mouse_event\(0x0002/);
    assert.match(script, /mouse_event\(0x0004/);
    assert.match(script, /composeFocus/);
    assert.match(script, /GetDpiForWindow/);
    // Foreground-lock bypass (warna SetForegroundWindow/AppActivate fail hote hain)
    assert.match(script, /keybd_event\(0x12/);
    // Purana attachment preview khula ho to file dialog detect karke abort
    assert.match(script, /stalePreview/);
    assert.match(script, /GetForegroundWindow\(\) -ne \$hwnd/);
    assert.match(script, /imageReady = \$hasImage/);

    const noImage = waDesktop.buildDesktopScript({ protoUrl: 'whatsapp://', imgPath: '' });
    assert.doesNotMatch(noImage, /SendWait\("\{ENTER\}"\)/);
});

test('whatsapp desktop helper: protocol URLs sahi banti hain aur status parse hota hai', () => {
    assert.equal(
        waDesktop.buildProtocolUrl({ phone: '9876543210', hasImage: true }),
        'whatsapp://send?phone=9876543210'
    );
    assert.equal(
        waDesktop.buildProtocolUrl({ phone: '9876543210', text: 'a&b c', hasImage: false }),
        'whatsapp://send?phone=9876543210&text=a%26b%20c'
    );
    assert.equal(
        waDesktop.buildProtocolUrl({ phone: '', text: 'hello', hasImage: false }),
        'whatsapp://send?text=hello'
    );

    assert.deepEqual(
        waDesktop.parseStatus('noise\nCMBC_WA_RESULT:{"found":true,"pasted":true,"sent":true,"waitedMs":2500}\n'),
        { found: true, pasted: true, sent: true, waitedMs: 2500 }
    );
    assert.equal(waDesktop.parseStatus('nothing here'), null);
});

test('whatsapp desktop helper: invalid slip recipient ko launch se pehle reject karta hai', { skip: process.platform !== 'win32' }, async () => {
    const result = await waDesktop.shareViaWhatsAppDesktop({
        phone: '1234567890',
        imageDataUrl: 'data:image/jpeg;base64,ZmFrZQ=='
    });
    assert.deepEqual(result, { success: false, error: 'Valid customer phone required for slip share' });
});

test('slip renderer: HD JPEG + dono channels + same-tab extension bridge', () => {
    const src = read('public/js/whatsapp-share.js');

    // HD JPEG render
    assert.match(src, /canvas\.toDataURL\('image\/jpeg'/);
    assert.match(src, /const SCALE = 2\.5/);
    assert.match(src, /Rupees ' \+ indianWords\(num\) \+ ' Only'/);
    assert.match(src, /amountValue/);
    assert.match(src, /const labelWidth = Math\.min\(210, INNER_W \* 0\.4\)/);
    assert.match(src, /const valueX = INNER_X \+ 14 \+ labelWidth \+ 14/);
    assert.match(src, /setFont\(ctx, '600', 15\)/);
    assert.match(src, /\/\^\[6-9\]\\d\{9\}\$\/\.test\(national\)/);

    // Dono options har baar - mode localStorage me yaad nahi rakha jata
    assert.match(src, /promptWhatsAppModeChooser/);
    assert.match(src, /'web'/);
    assert.match(src, /'desktop'/);
    assert.doesNotMatch(src, /localStorage\.setItem/);

    // Same-tab web bridge; both channels stop at the send preview.
    assert.match(src, /cm-whatsapp-share/);
    assert.match(src, /cm-whatsapp-ping/);
    assert.match(src, /\/api\/system\/whatsapp-desktop-paste/);
    assert.match(src, /whatsapp:\/\/send\?phone=/);
    assert.match(src, /window\.shareSlipImageOnWhatsApp = shareSlipImageOnWhatsApp/);
    assert.match(src, /send: false/);
    assert.match(src, /Customer ka number check kar liya/);
    assert.match(src, /Valid grahak mobile number nahi mila/);
    assert.match(src, /preview dikhne par hi Send manually dabayein/);
    assert.doesNotMatch(src, /Ctrl\+V \+ Enter/);
    const slipShare = src.slice(src.indexOf('async function shareSlipImageOnWhatsApp'), src.indexOf('window.promptWhatsAppModeChooser ='));
    assert.doesNotMatch(slipShare, /fallbackText/);
    assert.match(slipShare, /text: ''/);

    // User gesture par popup pehle khulta hai; async clipboard wait ke baad nahi.
    const webFallback = src.slice(src.indexOf('// Extension nahi hai:'), src.indexOf('// DESKTOP mode'));
    assert.ok(webFallback.indexOf('openSingleWhatsAppWindow(url)') < webFallback.indexOf('await copyDataUrlAsPngToClipboard(imageDataUrl)'));
    assert.match(src, /let helperError = ''/);
    assert.match(src, /Desktop helper fail hua/);
});

test('extension: already-open WhatsApp Web tab reuse + JPEG attach + ping', () => {
    const content = read('extension/content.js');
    assert.match(content, /data-cm-extension-installed/);
    assert.match(content, /data-cm-ext-version/);
    assert.match(content, /cm-whatsapp-ping/);
    assert.match(content, /WHATSAPP_OPEN_AND_ATTACH/);
    assert.match(content, /mediaPreviewOpen/);
    assert.match(content, /ClipboardEvent\('paste'/);
    assert.match(content, /window\.top === window/);
    assert.match(content, /recipient-number-required/);
    assert.match(content, /if \(!switched\.ok\) \{/);
    assert.match(content, /currentChatMatches\(expectedPhone\)/);
    assert.match(content, /recipient-mismatch/);
    assert.match(content, /showWaShareStatus/);
    assert.match(content, /waitFor\(\(\) => currentChatMatches\(expectedPhone\), 25000, 500\)/);
    assert.doesNotMatch(content, /rows\.length === 1/);
    assert.match(content, /find\(el => el\.offsetParent !== null && !el\.closest\('#main'\) && !el\.closest\('footer'\)\)/);
    const pendingShare = content.slice(content.indexOf("chrome.storage.local.get(['cm_pending_wa_share'])"));
    assert.doesNotMatch(pendingShare, /switchChatWithoutReload/);

    const bg = read('extension/background.js');
    assert.match(bg, /WHATSAPP_PING/);
    assert.match(bg, /Valid customer phone required for slip share/);
    assert.match(bg, /mode: 'reused'/);
    assert.match(bg, /mode: 'reload'/);
    assert.match(bg, /mode: 'created'/);
    assert.match(bg, /reusedTabId/);
    const shareHandler = bg.slice(bg.indexOf("if (request.action === 'WHATSAPP_SHARE')"), bg.indexOf("if (request.action === 'CHECK_UPDATE')"));
    assert.match(shareHandler, /if \(targetTab\) \{[\s\S]*if \(imageDataUrl\) \{[\s\S]*cm_pending_wa_share[\s\S]*mode: 'reload'/);
    // Existing tab ho to naya tab create nahi hona chahiye
    const reuseBranch = bg.slice(bg.indexOf('if (targetTab)'), bg.indexOf('if (imageDataUrl) {'));
    assert.doesNotMatch(reuseBranch, /chrome\.tabs\.create/);

    const waBridge = content.slice(content.indexOf('// WHATSAPP WEB BRIDGE'));
    assert.doesNotMatch(waBridge, /SendWait|SendKeys|\{ENTER\}/);
});

test('server: desktop paste route local-machine only hai aur real status deta hai', () => {
    const server = read('server.js');
    assert.match(server, /app\.post\('\/api\/system\/whatsapp-desktop-paste'/);
    assert.match(server, /utils\/whatsappDesktop/);
    assert.match(server, /sameMachine/);
    assert.match(server, /networkInterfaces/);
    assert.match(server, /status: result\.status/);
    assert.match(server, /Valid customer phone required for slip share/);
    assert.match(server, /text: imageDataUrl \? '' : body\.text/);
    assert.match(server, /\/\^\[6-9\]\\d\{9\}\$\/\.test\(recipientPhone\)/);
    assert.doesNotMatch(server, /isStrictLoopback\(req\) \|\| process\.platform/);
});
