// ============================================================================
// 💰 CASH MANAGEMENT BC - BACKGROUND SERVICE WORKER
// Zero-Touch Auto-Update (self-reload) + Communication Controller
// ----------------------------------------------------------------------------
// USER KO HAMESHA "Load unpacked" / "Reload" MANUALLY KARNE KI ZAROORAT NAHI.
// Koi bhi extension file change hoti hai -> server ka buildId badalta hai ->
// ye worker detect karta hai -> apne aap chrome.runtime.reload() karta hai ->
// aur reload ke baad khud ke open portal tabs me content script dobara inject
// kar deta hai (page refresh ki bhi zarurat nahi).
// ============================================================================

const API_SERVERS = ['http://127.0.0.1:4000', 'http://localhost:4000', 'http://127.0.0.1:3000', 'http://localhost:3000'];

async function getConfiguredHosts() {
    const hosts = [];
    try {
        const cfg = await chrome.storage.local.get(['cm_server_url']);
        if (cfg && cfg.cm_server_url) hosts.push(cfg.cm_server_url);
    } catch (_) { }
    for (const h of API_SERVERS) {
        if (!hosts.includes(h)) hosts.push(h);
    }
    return hosts;
}
const UPDATE_ALARM = 'cm-extension-update-check';
const BUILD_KEY = 'cm_ext_build_id';
const TOASTED_KEY = 'cm_ext_last_toasted_id';
const PENDING_REINJECT_KEY = 'cm_pending_reinject';

let isCheckingUpdate = false;

// Pages jahan content script dobara inject karna hai (reload ke baad)
const REINJECT_URL_PATTERNS = [
    '<all_urls>'
];

// Fire-and-forget helper: never leaves an unhandled promise rejection behind
function fireAndForget(promise) {
    try {
        if (promise && typeof promise.catch === 'function') {
            promise.catch(() => { });
        }
    } catch (e) { }
}

// Auto Error Telemetry for Background Service Worker (supporting Port 4000 and 3000)
self.addEventListener('error', (event) => {
    try {
        const payload = JSON.stringify({
            source: 'Chrome Extension (background.js)',
            type: 'worker_error',
            message: event.message || (event.error && event.error.message) || 'Service Worker Error',
            filename: event.filename || 'background.js',
            lineno: event.lineno || 0,
            colno: event.colno || 0,
            stack: event.error ? event.error.stack : ''
        });
        const headers = { 'Content-Type': 'application/json' };
        fireAndForget(
            getConfiguredHosts().then(async (hosts) => {
                for (const host of hosts) {
                    try {
                        const r = await fetch(`${host}/api/logs/client-error`, { method: 'POST', headers, body: payload });
                        if (r.ok) break;
                    } catch (_) { }
                }
            })
        );
    } catch (e) { }
});

// 1. Intelligent Extension Hot-Reload & Auto-Update Engine
async function checkForExtensionUpdates() {
    if (isCheckingUpdate) return;
    isCheckingUpdate = true;

    try {
        const hosts = await getConfiguredHosts();
        for (const host of hosts) {
            try {
                const ctrl = new AbortController();
                const t = setTimeout(() => ctrl.abort(), 1500);
                const res = await fetch(`${host}/api/extension/version`, {
                    cache: 'no-store',
                    headers: { 'Cache-Control': 'no-cache' },
                    signal: ctrl.signal
                });
                clearTimeout(t);
                if (!res.ok) continue;

                const data = await res.json();
                const remoteFingerprint = data && (data.codeHash || data.buildId);
                if (!data || !remoteFingerprint) continue;

                const stored = await chrome.storage.local.get([BUILD_KEY, TOASTED_KEY]);
                const localBuild = stored[BUILD_KEY];

                if (!localBuild) {
                    // Pehli baar: sirf yaad rakho (reload ki zarurat nahi)
                    await chrome.storage.local.set({ [BUILD_KEY]: remoteFingerprint, [TOASTED_KEY]: remoteFingerprint });
                } else if (String(remoteFingerprint) !== String(localBuild)) {
                    console.log('🔄 [Cash Management] Extension update detected (' + localBuild + ' -> ' + remoteFingerprint + '). Auto-reloading...');
                    // Pehle flag set karo taaki same update par toast dobara na aaye
                    await chrome.storage.local.set({
                        [BUILD_KEY]: remoteFingerprint,
                        [PENDING_REINJECT_KEY]: true
                    });
                    if (String(stored[TOASTED_KEY] || '') !== String(remoteFingerprint)) {
                        await chrome.storage.local.set({ [TOASTED_KEY]: remoteFingerprint });
                        await notifyTabsOfUpdate();
                    }
                    // Silently reload the extension in Chrome without user intervention!
                    chrome.runtime.reload();
                    return;
                }
                break;
            } catch (errHost) {
                // Try next host
            }
        }
    } catch (e) {
        // Local server temporarily offline, ignore
    } finally {
        isCheckingUpdate = false;
    }
}

// 2. Browser me loaded extension ki identity check.
//    NOTE: MV3 service worker apni hi extension files fetch nahi kar sakta
//    (chrome.runtime.getURL(...) ka fetch "Failed to fetch" deta hai), isliye
//    build identity manifest.json ke "version" se nikalti hai. Server code
//    badalne par manifest version auto-bump karta hai, isliye dono ka compare
//    karke pata chalta hai ki browser me stale copy hai ya nahi.
function getLocalVersion() {
    try {
        return (chrome.runtime.getManifest() || {}).version || null;
    } catch (e) {
        return null;
    }
}

// 3. Open portal tabs me "extension updated" toast dikhao.
//    NOTE: world:'MAIN' me inject karte hain - extension reload ke baad
//    content script ka isolated world invalid ho jata hai, uska button dead
//    ho jayega. Main world ka toast reload ke baad bhi chalta rehta hai.
async function notifyTabsOfUpdate() {
    let tabs = [];
    try {
        tabs = await chrome.tabs.query({ url: REINJECT_URL_PATTERNS });
    } catch (e) { return 0; }

    let done = 0;
    for (const tab of tabs) {
        if (!tab || !tab.id) continue;
        // Cash Management dashboard tab par extension toast mat dikhao
        if (tab.url && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(tab.url)) continue;
        try {
            await chrome.scripting.executeScript({
                target: { tabId: tab.id },
                world: 'MAIN',
                func: () => {
                    try {
                        const old = document.getElementById('cm-update-toast');
                        if (old) old.remove();
                        const wrap = document.createElement('div');
                        wrap.id = 'cm-update-toast';
                        wrap.innerHTML =
                            '<div style="position:fixed;bottom:78px;right:24px;z-index:2147483641;display:flex;align-items:center;gap:10px;' +
                            'background:linear-gradient(135deg,#065f46,#047857);color:#fff;padding:11px 16px;border-radius:12px;' +
                            'box-shadow:0 10px 28px rgba(4,120,87,.45);font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif;' +
                            'font-size:13px;font-weight:700;max-width:340px;border:2px solid rgba(255,255,255,.25)">' +
                            '<span style="font-size:16px;">&#128260;</span>' +
                            '<span>Extension update ho gaya! Naye features ke liye page refresh karein.</span>' +
                            '<button id="cm-toast-refresh" style="background:rgba(0,0,0,.28);border:none;color:#fff;padding:5px 11px;' +
                            'border-radius:7px;font-size:12px;font-weight:800;cursor:pointer">Refresh</button>' +
                            '<button id="cm-toast-close" style="background:transparent;border:none;color:#fff;opacity:.75;font-size:15px;' +
                            'cursor:pointer;padding:0 2px">&#10005;</button></div>';
                        document.body.appendChild(wrap);
                        const btn = document.getElementById('cm-toast-refresh');
                        if (btn) btn.onclick = () => location.reload();
                        const x = document.getElementById('cm-toast-close');
                        if (x) x.onclick = () => wrap.remove();
                        setTimeout(() => { try { wrap.remove(); } catch (e) { } }, 60000);
                    } catch (e) { }
                }
            });
            done++;
        } catch (e) {
            // Tab band hai ya host allowed nahi
        }
    }
    return done;
}

// 4. Reload ke baad khud ke open portal tabs me content script dobara inject karo,
//    taaki user ko page refresh bhi na karna pade.
async function reinjectIntoOpenTabs() {
    let tabs = [];
    try {
        tabs = await chrome.tabs.query({ url: REINJECT_URL_PATTERNS });
    } catch (e) {
        try {
            const all = await chrome.tabs.query({});
            tabs = all.filter(t => t.url && REINJECT_URL_PATTERNS.some(p => {
                if (p === '<all_urls>') return /^(?:https?|file):\/\//i.test(t.url);
                const rx = new RegExp('^' + p.split('*').map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
                return rx.test(t.url);
            }));
        } catch (e2) { return 0; }
    }

    let done = 0;
    for (const tab of tabs) {
        if (!tab || !tab.id) continue;
        // Cash Management dashboard tab par extension toast mat dikhao
        if (tab.url && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(tab.url)) continue;
        try {
            await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
            // Portal-specific scripts bhi refresh karo - warna update ke baad bhi
            // purana csp-content / esathi-content page refresh tak chalta rehta hai.
            if (/digipayweb\.csccloud\.in|digipaylite\.in/i.test(tab.url || '')) {
                try {
                    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['global-dob.js', 'csp-content.js'] });
                } catch (e2) { }
            }
            if (/esathi\.up\.gov\.in|164\.100\.181\.16/i.test(tab.url || '')) {
                try {
                    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['esathi-content.js'] });
                } catch (e3) { }
            }
            done++;
        } catch (e) {
            // Tab band ho chuka hai ya host allowed nahi - skip
        }
    }
    if (done) console.log('♻️ [Cash Management] Content script re-injected into ' + done + ' tab(s).');
    return done;
}

// 3. Naye service worker ke start me pending re-inject complete karo.
async function handleStartupReinjection() {
    try {
        const stored = await chrome.storage.local.get([PENDING_REINJECT_KEY]);
        if (!stored[PENDING_REINJECT_KEY]) return;
        await reinjectIntoOpenTabs();
        await chrome.storage.local.set({ [PENDING_REINJECT_KEY]: false });
    } catch (e) { }
}

// 4. Scheduled background watcher.
//    NOTE: a Manifest V3 service worker is terminated when idle, so setInterval
//    does NOT keep it alive and the timer silently stops. chrome.alarms is the
//    supported way to schedule recurring work in an MV3 service worker.
function scheduleUpdateCheck() {
    try {
        fireAndForget(chrome.alarms.create(UPDATE_ALARM, { periodInMinutes: 1 }));
    } catch (e) { }
}

chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm && alarm.name === UPDATE_ALARM) {
        fireAndForget(checkForExtensionUpdates());
    }
});

scheduleUpdateCheck();
fireAndForget(checkForExtensionUpdates());
fireAndForget(handleStartupReinjection());

// 5. Tab switched / activated watcher
chrome.tabs.onActivated.addListener(() => {
    fireAndForget(checkForExtensionUpdates());
});

// ============================================================================
// LIVE AADHAAR MEMORY & SYNC CONTROLLER (Cross-Frame, Cross-Domain)
// ============================================================================
const recentAadhaarMemory = new Map();

async function getRecentFullAadhaar(last4) {
    if (!last4) return null;
    const l4 = (last4 === '__last__') ? '__last__' : String(last4).replace(/\D/g, '').slice(-4);

    // 1. Check in-memory map
    if (recentAadhaarMemory.has(l4)) {
        const rec = recentAadhaarMemory.get(l4);
        if (rec && rec.fullAadhaar && rec.fullAadhaar.length === 12 && (Date.now() - rec.time < 60 * 60 * 1000)) {
            return rec.fullAadhaar;
        }
    }

    // 2. Check chrome.storage.local
    try {
        const key = (l4 === '__last__') ? 'cm_last_typed_aadhaar' : ('cm_aadhaar_' + l4);
        const stored = await chrome.storage.local.get([key, 'cm_recent_aadhaars', 'cm_last_typed_aadhaar']);
        if (stored[key] && stored[key].fullAadhaar && stored[key].fullAadhaar.length === 12) {
            return stored[key].fullAadhaar;
        }
        if (Array.isArray(stored.cm_recent_aadhaars)) {
            if (l4 === '__last__' && stored.cm_recent_aadhaars.length > 0) {
                return stored.cm_recent_aadhaars[0].fullAadhaar;
            }
            const match = stored.cm_recent_aadhaars.find(item => item.last4 === l4);
            if (match && match.fullAadhaar && match.fullAadhaar.length === 12) {
                return match.fullAadhaar;
            }
        }
        if (stored.cm_last_typed_aadhaar && stored.cm_last_typed_aadhaar.fullAadhaar) {
            const lt = stored.cm_last_typed_aadhaar;
            if ((l4 === '__last__' || lt.last4 === l4) && (Date.now() - lt.time < 60 * 60 * 1000)) {
                return lt.fullAadhaar;
            }
        }
    } catch (_) {}

    return null;
}

// 6. Content script message handler
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (!request) return false;

    const typedAadhaar = request.fullAadhaar || request.aadhaar;
    if (request.action === 'RECORD_TYPED_AADHAAR' && typedAadhaar) {
        const digits = String(typedAadhaar).replace(/\D/g, '');
        if (digits.length === 12 && !/^0{12}$/.test(digits) && !/^(\d)\1{11}$/.test(digits)) {
            const last4 = digits.slice(-4);
            const record = {
                fullAadhaar: digits,
                last4: last4,
                time: Date.now(),
                origin: request.origin || request.url || ''
            };
            recentAadhaarMemory.set(last4, record);
            recentAadhaarMemory.set('__last__', record);

            chrome.storage.local.get(['cm_recent_aadhaars']).then(stored => {
                const list = Array.isArray(stored.cm_recent_aadhaars) ? stored.cm_recent_aadhaars : [];
                const oneHourAgo = Date.now() - 60 * 60 * 1000;
                const filtered = list.filter(item => item.last4 !== last4 && item.time > oneHourAgo);
                filtered.unshift(record);
                chrome.storage.local.set({
                    cm_recent_aadhaars: filtered.slice(0, 25),
                    ['cm_aadhaar_' + last4]: record,
                    cm_last_typed_aadhaar: record
                });
            }).catch(() => {});

            sendResponse({ success: true, recorded: true });
            return false;
        }
    }

    if (request.action === 'WHATSAPP_PING') {
        sendResponse({ ok: true, version: getLocalVersion() });
        return false;
    }

    if (request.action === 'WHATSAPP_SHARE') {
        (async () => {
            const payload = request.payload || {};
            const phone = String(payload.phone || '').replace(/\D/g, '');
            const imageDataUrl = String(payload.imageDataUrl || '');
            const text = imageDataUrl ? '' : String(payload.text || '');
            const fileName = String(payload.fileName || 'customer-slip.jpg');
            if (imageDataUrl && !/^[6-9]\d{9}$/.test(phone.slice(-10))) {
                return sendResponse({ ok: false, error: 'Valid customer phone required for slip share' });
            }

            const waTabs = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
            let targetTab = null;
            if (waTabs && waTabs.length > 0) {
                targetTab = waTabs.find(t => t.active)
                    || waTabs.slice().sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
            }

            const buildUrl = () => {
                if (!phone) {
                    return text && !imageDataUrl
                        ? `https://web.whatsapp.com/send?text=${encodeURIComponent(text)}`
                        : 'https://web.whatsapp.com/';
                }
                return imageDataUrl
                    ? `https://web.whatsapp.com/send?phone=${phone}`
                    : `https://web.whatsapp.com/send?phone=${phone}&text=${encodeURIComponent(text)}`;
            };

            if (targetTab) {
                try { await chrome.windows.update(targetTab.windowId, { focused: true }); } catch (_) { }
                try { await chrome.tabs.update(targetTab.id, { active: true }); } catch (_) { }

                if (imageDataUrl) {
                    await chrome.storage.local.set({
                        cm_pending_wa_share: { phone, imageDataUrl, fileName, ts: Date.now() }
                    });
                    await chrome.tabs.update(targetTab.id, { url: buildUrl() });
                    return sendResponse({ ok: true, mode: 'reload', attached: false, reusedTabId: targetTab.id });
                }

                // Text-only shares still use the fast zero-reload SPA chat switch.
                try {
                    const fastRes = await chrome.tabs.sendMessage(targetTab.id, {
                        action: 'WHATSAPP_OPEN_AND_ATTACH',
                        payload: { phone, text, imageDataUrl, fileName }
                    });
                    if (fastRes && fastRes.ok) {
                        return sendResponse({
                            ok: true,
                            mode: 'reused',
                            attached: fastRes.preview !== false,
                            reusedTabId: targetTab.id,
                            zeroReload: true
                        });
                    }
                } catch (_) { }

                // Fallback only if zero-reload switch didn't find the contact (e.g. saved contact / logged-out tab).
                // IMPORTANT: same tab me hi navigate karo - naya tab kabhi nahi.
                if (imageDataUrl) {
                    await chrome.storage.local.set({
                        cm_pending_wa_share: { phone, imageDataUrl, fileName, ts: Date.now() }
                    });
                }
                await chrome.tabs.update(targetTab.id, { url: buildUrl() });
                return sendResponse({ ok: true, mode: 'reload', attached: false, reusedTabId: targetTab.id });
            }

            if (imageDataUrl) {
                await chrome.storage.local.set({
                    cm_pending_wa_share: { phone, imageDataUrl, fileName, ts: Date.now() }
                });
            }
            const created = await chrome.tabs.create({ url: buildUrl(), active: true });
            return sendResponse({ ok: true, mode: 'created', attached: false, createdTabId: created && created.id });
        })().catch(err => sendResponse({ ok: false, error: String((err && err.message) || err) }));
        return true;
    }

    if (request.action === 'CHECK_UPDATE') {
        // Async response -> the channel must be kept open by returning true.
        checkForExtensionUpdates()
            .then(() => sendResponse({ success: true }))
            .catch(() => sendResponse({ success: false }));
        return true;
    }

    if (request.action === 'RELOAD_EXTENSION') {
        // Settings panel ka "Reload extension" button
        fireAndForget(
            (async () => {
                await notifyTabsOfUpdate();
                await chrome.storage.local.set({ [PENDING_REINJECT_KEY]: true });
                chrome.runtime.reload();
            })()
        );
        sendResponse({ success: true });
        return false;
    }

    if (request.action === 'SHOW_UPDATE_TOAST') {
        fireAndForget(notifyTabsOfUpdate());
        sendResponse({ success: true });
        return false;
    }

    if (request.action === 'GET_BUILD_INFO') {
        fireAndForget(
            (async () => {
                const stored = await chrome.storage.local.get([BUILD_KEY]);
                const hosts = await getConfiguredHosts();
                let serverBuild = null, serverVersion = null, serverPath = null, serverCodeHash = null;
                for (const host of hosts) {
                    try {
                        const r = await fetch(`${host}/api/extension/version`, { cache: 'no-store' });
                        if (r.ok) {
                            const d = await r.json();
                            serverBuild = d.buildId;
                            serverVersion = d.version;
                            serverCodeHash = d.codeHash;
                            serverPath = d.extPath;
                            break;
                        }
                    } catch (e) { }
                }
                const localVersion = getLocalVersion();
                const inSync = !!(serverVersion && localVersion && serverVersion === localVersion);
                if (!inSync && serverVersion) {
                    console.warn('⚠️ [Cash Management] Browser me loaded extension stale hai (local ' + localVersion +
                        ' vs server ' + serverVersion + '). Sahi folder load karein: ' + serverPath);
                }
                sendResponse({
                    success: true,
                    localBuild: stored[BUILD_KEY] || null,
                    serverBuild: serverBuild,
                    localVersion: localVersion,
                    serverVersion: serverVersion,
                    serverCodeHash: serverCodeHash,
                    serverPath: serverPath,
                    inSync: inSync,
                    manifestVersion: localVersion
                });
            })()
        );
        return true;
    }

    if (request.action === 'PROXY_API') {
        fireAndForget(
            (async () => {
                const path = request.path || '';
                const method = request.method || 'GET';
                const body = request.body ? JSON.stringify(request.body) : undefined;
                const headers = Object.assign({ 'Content-Type': 'application/json' }, request.headers || {});

                // Read custom remote server URL & shop API token if configured
                const cfg = await chrome.storage.local.get(['cm_server_url', 'cm_api_token']);
                if (cfg && cfg.cm_api_token) {
                    headers['X-Api-Token'] = cfg.cm_api_token;
                }

                const serversToTry = [];
                if (cfg && cfg.cm_server_url) {
                    serversToTry.push(cfg.cm_server_url);
                }
                for (const h of API_SERVERS) {
                    if (!serversToTry.includes(h)) serversToTry.push(h);
                }

                let lastError = 'Server offline';
                for (const host of serversToTry) {
                    try {
                        const res = await fetch(`${host}${path}`, {
                            method,
                            headers,
                            body,
                            credentials: 'include',
                            cache: 'no-store'
                        });
                        let data = null;
                        try {
                            data = await res.json();
                        } catch (e) {
                            data = null;
                        }
                        if (res.ok) {
                            sendResponse({ success: true, status: res.status, data: data });
                            return;
                        } else {
                            // Server responded with a real HTTP error — return it directly instead of masking with "Failed to fetch"
                            lastError = (data && data.error) ? data.error : `HTTP ${res.status}`;
                            sendResponse({ success: false, status: res.status, error: lastError, data: data });
                            return;
                        }
                    } catch (e) {
                        lastError = e.message || 'Fetch failed';
                    }
                }
                sendResponse({ success: false, error: lastError });
            })()
        );
        return true;
    }

    if (request.action === 'OPEN_IN_PROJECT') {
        fireAndForget(
            (async () => {
                await openProjectTabWithPayload(request.payload);
                sendResponse({ success: true });
            })()
        );
        return true;
    }

    if (request.action === 'SWITCH_BACK_TO_PORTAL' && request.tabId) {
        try {
            chrome.tabs.update(request.tabId, { active: true });
            sendResponse({ success: true });
        } catch (e) {
            sendResponse({ success: false, error: e.message });
        }
        return false;
    }

    if (request.action === 'CLOSE_SELF_TAB') {
        const tabId = sender && sender.tab ? sender.tab.id : null;
        const tabUrl = sender && sender.tab ? String(sender.tab.url || '') : '';
        if (tabId && /^https?:\/\/(localhost|127\.0\.0\.1):9009\/consent\/callback/i.test(tabUrl)) {
            chrome.tabs.remove(tabId).catch(() => {});
            sendResponse({ success: true });
        } else {
            sendResponse({ success: false });
        }
        return false;
    }

    if (request.action === 'GET_GRABBER_MODE') {
        chrome.storage.local.get(['cm_grabber_mode']).then(res => {
            sendResponse({ success: true, mode: res.cm_grabber_mode || 'project_tab' });
        }).catch(() => {
            sendResponse({ success: false, mode: 'project_tab' });
        });
        return true;
    }

    if (request.action === 'SET_GRABBER_MODE' && request.mode) {
        chrome.storage.local.set({ cm_grabber_mode: request.mode }).then(() => {
            sendResponse({ success: true, mode: request.mode });
        }).catch(() => {
            sendResponse({ success: false, mode: request.mode });
        });
        return true;
    }

    if (request.action === 'TRIGGER_EXT_ACTION') {
        const tabId = (sender && sender.tab) ? sender.tab.id : null;
        if (tabId) {
            fireAndForget(handleExtensionTrigger({ id: tabId }, !!request.forceInPage));
        }
        sendResponse({ success: true });
        return false;
    }

    return false;
});

// ============================================================================
// 7. TARIKA B: GRAB LIVE DATA & AUTO-SWITCH TO CASH MANAGEMENT PROJECT TAB
// ============================================================================
async function grabFromTab(portalTabId) {
    if (!portalTabId) return null;

    // 1. Try sending message to top frame first
    try {
        const res = await chrome.tabs.sendMessage(portalTabId, { action: "GRAB_FOR_PROJECT" });
        if (res && res.success && res.data && (res.data.RRN_UTR || res.data.AckNumber || res.data.Amount || res.data.TotalFee || res.data.BankName || res.data.CustomerName || res.data.ApplicantName)) {
            return res;
        }
    } catch (_) {}

    // 2. Multi-frame inspect (if receipt is inside an iframe/modal)
    try {
        const frameResults = await chrome.scripting.executeScript({
            target: { tabId: portalTabId, allFrames: true },
            func: () => {
                if (typeof window.__CM_DETECT_AND_GRAB__ === 'function') {
                    return window.__CM_DETECT_AND_GRAB__();
                }
                return null;
            }
        });

        if (Array.isArray(frameResults)) {
            // Find frame with full success
            for (const f of frameResults) {
                const r = f.result;
                if (r && r.success && r.data && (r.data.RRN_UTR || r.data.AckNumber || r.data.Amount || r.data.TotalFee || r.data.BankName || r.data.CustomerName || r.data.ApplicantName)) {
                    return r;
                }
            }
            // Fallback: any frame with minimal data
            for (const f of frameResults) {
                const r = f.result;
                if (r && r.data && (r.data.RRN_UTR || r.data.AckNumber || r.data.Amount || r.data.TotalFee)) {
                    return r;
                }
            }
        }
    } catch (_) {}

    // 3. Fallback: Re-inject content.js into all frames and retry
    try {
        await chrome.scripting.executeScript({
            target: { tabId: portalTabId, allFrames: true },
            files: ["content.js"]
        });
        await new Promise(r => setTimeout(r, 180));
        const res = await chrome.tabs.sendMessage(portalTabId, { action: "GRAB_FOR_PROJECT" });
        if (res && res.success) return res;
    } catch (_) {}

    return null;
}

async function grabAndOpenInProject(portalTabId) {
    if (!portalTabId) return;

    try {
        let res = await grabFromTab(portalTabId);

        if (!res || !res.success) {
            // Fallback to In-page modal if response failed
            await triggerGrabberOnTab(portalTabId);
            return;
        }

        // Auto-resolve full 12-digit Aadhaar from background memory / local storage if masked
        if (res.data) {
            const currentAadhDigits = String(res.data.Aadhaar || '').replace(/\D/g, '');
            if (currentAadhDigits.length !== 12) {
                const l4 = res.data.CustomerAadhaarLast4 || currentAadhDigits.slice(-4);
                let full = null;
                if (l4 && l4.length === 4) {
                    full = await getRecentFullAadhaar(l4);
                    if (!full) {
                        const lastCandidate = await getRecentFullAadhaar('__last__');
                        if (lastCandidate && String(lastCandidate).replace(/\D/g, '').slice(-4) === l4) {
                            full = lastCandidate;
                        }
                    }
                }
                if (full && full.length === 12) {
                    res.data.Aadhaar = full;
                    res.data.CustomerAadhaar = full;
                    res.data.CustomerAadhaarLast4 = full.slice(-4);
                }
            }
        }

        const payload = {
            type: res.type,
            data: res.data,
            returnTabId: portalTabId,
            pageUrl: res.pageUrl
        };

        await openProjectTabWithPayload(payload);
    } catch (err) {
        console.error('grabAndOpenInProject error:', err);
        await triggerGrabberOnTab(portalTabId);
    }
}

async function openProjectTabWithPayload(payload) {
    if (!payload) return;
    try {
        await chrome.storage.local.set({ cm_pending_grabber: payload });
    } catch (e) { }

    const cfg = await chrome.storage.local.get(['cm_server_url']);
    const targetBase = (cfg && cfg.cm_server_url) ? cfg.cm_server_url : 'http://localhost:4000';
    let targetHost = 'localhost:4000';
    try { targetHost = new URL(targetBase).host; } catch (e) { }

    // Find any existing project tab (supporting Port 4000, Port 3000, and custom host)
    const allTabs = await chrome.tabs.query({});
    const projectTab = allTabs.find(t => t.url && (
        t.url.includes(targetHost) ||
        t.url.includes('localhost:4000') ||
        t.url.includes('127.0.0.1:4000') ||
        t.url.includes('localhost:3000') ||
        t.url.includes('127.0.0.1:3000')
    ));

    if (projectTab && projectTab.id) {
        // Activate existing tab
        await chrome.tabs.update(projectTab.id, { active: true });
        if (projectTab.windowId) {
            try { await chrome.windows.update(projectTab.windowId, { focused: true }); } catch (e) { }
        }

        // Deliver payload via MAIN world script injection (100% reliable, direct in-page execution)
        setTimeout(async () => {
            try {
                await chrome.scripting.executeScript({
                    target: { tabId: projectTab.id },
                    world: 'MAIN',
                    func: (p) => {
                        try {
                            localStorage.setItem('cm_pending_grabber', JSON.stringify(p));
                        } catch (_) {}
                        if (typeof window.handleExtensionGrabbedEntry === 'function') {
                            window.handleExtensionGrabbedEntry(p);
                        } else {
                            window.postMessage({ type: 'cm-grabber-fill-project', payload: p }, '*');
                        }
                    },
                    args: [payload]
                });
            } catch (e) {
                // Fallback to tabs.sendMessage
                try {
                    await chrome.tabs.sendMessage(projectTab.id, { action: "FILL_GRABBER_ENTRY", payload });
                } catch (err2) { }
            }
        }, 120);
    } else {
        // Open a new tab with project with hash payload so it immediately loads & auto-fills
        await chrome.tabs.create({
            url: `${targetBase}/#grabbed=${encodeURIComponent(JSON.stringify(payload))}`,
            active: true
        });
    }
}

// 8. Trigger Grabber In-Page Modal helper (Tarika C: In-Page Overlay)
async function triggerGrabberOnTab(tabId) {
    if (!tabId) return;

    try {
        await chrome.tabs.sendMessage(tabId, { action: "TOGGLE_GRABBER" });
        return;
    } catch (err) {
        // Tab existed prior to extension reload: inject script dynamically
    }

    try {
        await chrome.scripting.executeScript({
            target: { tabId: tabId },
            files: ["content.js"]
        });
        setTimeout(() => {
            fireAndForget(chrome.tabs.sendMessage(tabId, { action: "TOGGLE_GRABBER" }));
        }, 120);
    } catch (e) {
        // Tab closed / host not permitted
    }
}

// 9. Router for extension triggers (Alt+C and Action Icon)
async function handleExtensionTrigger(tab, forceInPage = false) {
    if (!tab || !tab.id) return;
    if (forceInPage) {
        await triggerGrabberOnTab(tab.id);
        return;
    }

    // Default mode is 'project_tab' (Tarika B) as chosen by user
    let mode = 'project_tab';
    try {
        const stored = await chrome.storage.local.get(['cm_grabber_mode']);
        if (stored && stored.cm_grabber_mode) mode = stored.cm_grabber_mode;
    } catch (e) { }

    if (mode === 'in_page') {
        await triggerGrabberOnTab(tab.id);
    } else {
        await grabAndOpenInProject(tab.id);
    }
}

// 10. Action Icon Click listener
chrome.action.onClicked.addListener((tab) => {
    fireAndForget(handleExtensionTrigger(tab, false));
});

// Alt+Shift+G: Quick Add Customer window - page se alag context me chalti hai,
// isliye Digipay page block/freeze hone par bhi khul sakti hai.
async function openQuickAddCustomerWindow() {
    const url = chrome.runtime.getURL('quick-add.html');
    try {
        const tabs = await chrome.tabs.query({ url });
        if (tabs && tabs[0]) {
            await chrome.windows.update(tabs[0].windowId, { focused: true });
            await chrome.tabs.update(tabs[0].id, { active: true });
            return;
        }
    } catch (_) { }
    // Last position/size yaad rakho - window jahan band/drag hui thi wahi khule
    let bounds = null;
    try {
        const r = await chrome.storage.local.get('quickAddWindowBounds');
        bounds = r.quickAddWindowBounds || null;
    } catch (_) { }
    const opts = { url, type: 'popup', width: 820, height: 700 };
    if (bounds) {
        if (Number.isFinite(bounds.left)) opts.left = Math.round(bounds.left);
        if (Number.isFinite(bounds.top)) opts.top = Math.round(bounds.top);
        if (Number.isFinite(bounds.width) && bounds.width > 300) opts.width = Math.round(bounds.width);
        if (Number.isFinite(bounds.height) && bounds.height > 300) opts.height = Math.round(bounds.height);
    }
    try {
        await chrome.windows.create(opts);
    } catch (_) {
        await chrome.tabs.create({ url });
    }
}

// Panel ke server status badge ke liye: project server online hai ya nahi
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg?.type !== 'CRM_SERVER_STATUS') return false;
    (async () => {
        const cfg = await chrome.storage.local.get(['cm_server_url']);
        const bases = [];
        if (cfg?.cm_server_url) bases.push(String(cfg.cm_server_url).replace(/\/+$/, ''));
        for (const h of ['http://127.0.0.1:4000', 'http://localhost:4000', 'http://127.0.0.1:3000', 'http://localhost:3000']) {
            if (!bases.includes(h)) bases.push(h);
        }
        for (const base of bases) {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 2500);
            try {
                const resp = await fetch(`${base}/api/health`, { cache: 'no-store', signal: ctrl.signal });
                clearTimeout(timer);
                if (resp.ok) return sendResponse({ ok: true, online: true, base });
            } catch (_) {
                clearTimeout(timer);
            }
        }
        sendResponse({ ok: true, online: false });
    })();
    return true;
});

// 11. Keyboard Shortcut (Alt + C) listener
chrome.commands.onCommand.addListener((command) => {
    // Alt+Shift+G: Quick Add Customer window (page block hone par bhi chalta hai)
    if (command === 'open_add_customer') {
        fireAndForget(openQuickAddCustomerWindow());
        return;
    }
    fireAndForget(
        chrome.tabs.query({ active: true, currentWindow: true })
            .then((tabs) => {
                if (tabs && tabs[0] && tabs[0].id) {
                    const forceInPage = (command === 'open_inpage_overlay');
                    return handleExtensionTrigger(tabs[0], forceInPage);
                }
            })
    );
});

// ============================================================================
// 12. MERGED CSP AUTOMATION MODULE (DigiPay Web & DigiPay Lite + CRM Autofill)
// ============================================================================
async function cspFillAadhaarInMainWorld(tabId, digits) {
    const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        args: [String(digits || '')],
        func: async (value) => {
            const visible = (el) => {
                if (!el || !(el.offsetWidth || el.offsetHeight || el.getClientRects().length)) return false;
                const cs = getComputedStyle(el);
                return cs.visibility !== 'hidden' && cs.display !== 'none' && parseFloat(cs.opacity || '1') > 0.05;
            };
            const inputs = [...document.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])')].filter(visible);
            const el = inputs.find(i => /aadhaar|aadhar|\bvid\b/i.test((i.placeholder || '') + ' ' + (i.getAttribute('aria-label') || '') + ' ' + (i.name || '') + ' ' + (i.id || '')));
            if (!el) return { ok: false, reason: 'notFound' };

            const propsKey = Object.keys(el).find(k => k.startsWith('__reactProps$'));
            const getProps = () => (propsKey ? el[propsKey] : null);
            const rProps0 = getProps();
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
            const sleep = (ms) => new Promise(r => setTimeout(r, ms));
            const want = value.replace(/\D/g, '');
            const reactValueLen = () => {
                const p = getProps();
                if (p && typeof p.value === 'string') return p.value.length;
                return (el.value || '').length;
            };

            el.focus();
            if (rProps0 && (typeof rProps0.onChange === 'function' || typeof rProps0.onBeforeInput === 'function' || typeof rProps0.onKeyDown === 'function')) {
                for (let b = 0; b < 24; b++) {
                    const curP = getProps();
                    const curStr = (curP && typeof curP.value === 'string') ? curP.value : (el.value || '');
                    if (!curStr) break;
                    const nextStr = curStr.slice(0, -1);
                    let bPrev = false;
                    const mkB = (type, extra = {}) => ({
                        target: el, currentTarget: el, type, bubbles: true, cancelable: true, defaultPrevented: false,
                        preventDefault() { bPrev = true; this.defaultPrevented = true; },
                        stopPropagation() {}, persist() {}, ...extra
                    });
                    try {
                        curP?.onKeyDown?.(mkB('keydown', {
                            key: 'Backspace', code: 'Backspace', keyCode: 8, which: 8, charCode: 0,
                            ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
                            nativeEvent: { key: 'Backspace', code: 'Backspace', keyCode: 8, which: 8 }
                        }));
                    } catch (_) {}
                    try {
                        curP?.onBeforeInput?.(mkB('beforeinput', {
                            data: null, inputType: 'deleteContentBackward',
                            nativeEvent: { data: null, inputType: 'deleteContentBackward' }
                        }));
                    } catch (_) {}
                    if (!bPrev) {
                        if (setter) setter.call(el, nextStr); else el.value = nextStr;
                        try { el._valueTracker?.setValue(curStr); } catch (_) {}
                        try {
                            curP?.onChange?.(mkB('change', { nativeEvent: { inputType: 'deleteContentBackward', data: null } }));
                        } catch (_) {}
                    }
                    await sleep(10);
                }
                if (!want) {
                    return { ok: true, method: 'cleared', reactLen: reactValueLen(), afterLen: (el.value || '').length };
                }

                for (let idx = 0; idx < want.length; idx++) {
                    const ch = want[idx];
                    const curProps = getProps();
                    if (!curProps) break;
                    const curVal = typeof curProps.value === 'string' ? curProps.value : (el.value || '');
                    const keyCode = ch.charCodeAt(0);
                    const code = `Digit${ch}`;
                    let prevented = false;
                    const mkEvt = (type, extra = {}) => ({
                        target: el, currentTarget: el, type, bubbles: true, cancelable: true, defaultPrevented: false,
                        preventDefault() { prevented = true; this.defaultPrevented = true; },
                        stopPropagation() {}, persist() {}, ...extra
                    });
                    try {
                        curProps.onKeyDown?.(mkEvt('keydown', {
                            key: ch, code, keyCode, which: keyCode, charCode: keyCode,
                            ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
                            nativeEvent: { key: ch, code, keyCode, which: keyCode }
                        }));
                    } catch (_) {}
                    try {
                        curProps.onBeforeInput?.(mkEvt('beforeinput', {
                            data: ch, inputType: 'insertText',
                            nativeEvent: { data: ch, inputType: 'insertText' }
                        }));
                    } catch (_) {}
                    if (!prevented) {
                        const nextVal = curVal + ch;
                        if (setter) setter.call(el, nextVal); else el.value = nextVal;
                        try { el._valueTracker?.setValue(curVal); } catch (_) {}
                        try {
                            curProps.onChange?.(mkEvt('change', { nativeEvent: { inputType: 'insertText', data: ch } }));
                        } catch (_) {}
                    }
                    await sleep(20);
                }
                await sleep(50);
                if (reactValueLen() >= want.length) {
                    return { ok: true, method: 'reactFreshProps', reactLen: reactValueLen(), afterLen: (el.value || '').length };
                }
            }

            if (setter) setter.call(el, ''); else el.value = '';
            try { el._valueTracker?.setValue('x'); } catch (_) {}
            el.dispatchEvent(new Event('input', { bubbles: true }));
            await sleep(30);
            for (const ch of want) {
                const keyCode = ch.charCodeAt(0);
                const keyOpts = { bubbles: true, cancelable: true, key: ch, code: `Digit${ch}`, keyCode, which: keyCode };
                const kdOk = el.dispatchEvent(new KeyboardEvent('keydown', keyOpts));
                if (kdOk) {
                    const prev = el.value || '';
                    const nextVal = prev + ch;
                    const biOk = el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: ch, inputType: 'insertText' }));
                    if (biOk) {
                        if (setter) setter.call(el, nextVal); else el.value = nextVal;
                        try { el._valueTracker?.setValue(prev); } catch (_) {}
                        el.dispatchEvent(new InputEvent('input', { bubbles: true, data: ch, inputType: 'insertText' }));
                    }
                }
                el.dispatchEvent(new KeyboardEvent('keyup', keyOpts));
                await sleep(15);
            }
            return { ok: reactValueLen() >= want.length, method: 'mainDom', reactLen: reactValueLen(), afterLen: (el.value || '').length };
        }
    }).catch(err => [{ result: { ok: false, reason: String(err?.message || err) } }]);
    return results?.[0]?.result || { ok: false, reason: 'noResult' };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    const handled = [
        'CSP_SESSION_SAVE', 'CSP_SESSION_GET', 'CSP_SESSION_CLEAR',
        'CSP_LOG_PUSH', 'CSP_LOG_EXPORT_NOW', 'CSP_LOG_CLEAR',
        'CSP_LICENSE_GET', 'CSP_LICENSE_SET_KEY', 'CSP_LICENSE_CHECK_NOW', 'CSP_LICENSE_CLEAR_KEY', 'CSP_LICENSE_SET_CSCID',
        'CSP_FILL_AADHAAR_MAIN', 'CRM_SEARCH_CUSTOMER', 'CRM_ADD_CUSTOMER',
        'CRM_CHECK_PHONE', 'CRM_CHECK_AADHAAR'
    ];
    if (!handled.includes(msg?.type)) return false;

    (async () => {
        if (msg.type === 'CSP_SESSION_SAVE') {
            await chrome.storage.session.set({ cspCustomerSession: msg.data || {} });
            sendResponse({ ok: true });
        } else if (msg.type === 'CSP_SESSION_GET') {
            const r = await chrome.storage.session.get('cspCustomerSession');
            sendResponse({ ok: true, data: r.cspCustomerSession || null });
        } else if (msg.type === 'CSP_SESSION_CLEAR') {
            await chrome.storage.session.remove('cspCustomerSession');
            sendResponse({ ok: true });
        } else if (msg.type === 'CSP_LOG_PUSH') {
            const entries = Array.isArray(msg.data?.entries) ? msg.data.entries : [];
            if (entries.length) {
                const { cspDebugLogs } = await chrome.storage.local.get('cspDebugLogs');
                const list = Array.isArray(cspDebugLogs) ? cspDebugLogs : [];
                list.push(...entries);
                if (list.length > 500) list.splice(0, list.length - 500);
                await chrome.storage.local.set({ cspDebugLogs: list });
            }
            sendResponse({ ok: true });
        } else if (msg.type === 'CSP_LOG_EXPORT_NOW') {
            sendResponse({ ok: true });
        } else if (msg.type === 'CSP_LOG_CLEAR') {
            await chrome.storage.local.remove('cspDebugLogs');
            sendResponse({ ok: true });
        } else if (
            msg.type === 'CSP_LICENSE_GET' || msg.type === 'CSP_LICENSE_SET_KEY' ||
            msg.type === 'CSP_LICENSE_CHECK_NOW' || msg.type === 'CSP_LICENSE_CLEAR_KEY' ||
            msg.type === 'CSP_LICENSE_SET_CSCID'
        ) {
            const cfg = await chrome.storage.local.get(['cm_server_url', 'cm_api_token', 'cspLicenseStatus']);
            const bases = [];
            if (cfg?.cm_server_url) bases.push(String(cfg.cm_server_url).replace(/\/+$/, ''));
            for (const h of API_SERVERS) {
                if (!bases.includes(h)) bases.push(h);
            }
            const headers = { Accept: 'application/json' };
            if (cfg?.cm_api_token) headers['X-Api-Token'] = cfg.cm_api_token;

            let syncedStatus = null;
            for (const base of bases) {
                try {
                    const ctrl = new AbortController();
                    const t = setTimeout(() => ctrl.abort(), 1200);
                    const resp = await fetch(`${base}/api/license/status`, {
                        method: 'GET',
                        headers,
                        cache: 'no-store',
                        signal: ctrl.signal
                    });
                    clearTimeout(t);
                    if (!resp.ok) continue;
                    const json = await resp.json();
                    if (json && json.success && json.license) {
                        const lic = json.license;
                        const allowed = !lic.isExpired && lic.isLicensed !== false;
                        const daysTxt = typeof lic.daysRemaining === 'number' ? ` (${lic.daysRemaining} din bache)` : '';
                        syncedStatus = {
                            allowed,
                            configured: true,
                            reason: allowed ? 'project_license_active' : 'project_license_expired',
                            name: lic.ownerName || lic.shopName || 'Cash Management',
                            key: lic.licenseKey || 'PROJECT',
                            plan: lic.plan || 'Project License',
                            expires: lic.expiryDate ? `${lic.expiryDate}${daysTxt}` : (allowed ? 'Active' : 'Expired'),
                            daysRemaining: lic.daysRemaining,
                            message: allowed
                                ? `✅ Project License Active (${lic.expiryDate || ''}${daysTxt})`
                                : '⛔ Project License Expire ho gaya hai! Local CRM me renew karein.',
                            checkedAt: Date.now()
                        };
                        await chrome.storage.local.set({ cspLicenseStatus: syncedStatus });
                        break;
                    }
                } catch (_) { }
            }

            if (!syncedStatus) {
                const cached = cfg?.cspLicenseStatus;
                syncedStatus = (cached && typeof cached === 'object')
                    ? cached
                    : {
                        allowed: true,
                        configured: true,
                        reason: 'project_offline_grace',
                        name: 'Cash Management (Offline Grace)',
                        plan: 'Project Linked',
                        expires: 'Server Offline'
                    };
            }
            sendResponse({ ok: true, status: syncedStatus });
        } else if (msg.type === 'CSP_FILL_AADHAAR_MAIN') {
            const tabId = sender?.tab?.id;
            if (!tabId) return sendResponse({ ok: false, reason: 'noTab' });
            const res = await cspFillAadhaarInMainWorld(tabId, msg.data?.digits || '');
            sendResponse(res);
        } else if (msg.type === 'CRM_SEARCH_CUSTOMER') {
            const q = String(msg.data?.query || '').trim();
            const cfg = await chrome.storage.local.get(['cm_server_url', 'cm_api_token']);
            const bases = [];
            if (cfg?.cm_server_url) bases.push(String(cfg.cm_server_url).replace(/\/+$/, ''));
            for (const h of ['http://127.0.0.1:4000', 'http://localhost:4000', 'http://127.0.0.1:3000', 'http://localhost:3000']) {
                if (!bases.includes(h)) bases.push(h);
            }

            let lastErr = 'Local CRM server (http://localhost:4000) se connect nahi ho saka';
            for (const base of bases) {
                const headers = { Accept: 'application/json' };
                if (cfg?.cm_api_token) headers['X-Api-Token'] = cfg.cm_api_token;
                const ctrl = new AbortController();
                const timer = setTimeout(() => ctrl.abort(), 3500);
                try {
                    const url = `${base}/api/customers/autofill-search?q=${encodeURIComponent(q)}&limit=15`;
                    let resp = await fetch(url, { method: 'GET', headers, credentials: 'include', cache: 'no-store', signal: ctrl.signal });
                    if ((resp.status === 401 || resp.status === 403) && headers['X-Api-Token']) {
                        delete headers['X-Api-Token'];
                        resp = await fetch(url, { method: 'GET', headers, credentials: 'include', cache: 'no-store', signal: ctrl.signal });
                    }
                    if (resp.status === 401 || resp.status === 403) {
                        clearTimeout(timer);
                        return sendResponse({
                            ok: false,
                            needLogin: true,
                            error: 'Local CRM me login karein ya Options me API Token set karein.'
                        });
                    }
                    const json = await resp.json();
                    clearTimeout(timer);
                    if (json && json.success) {
                        return sendResponse({ ok: true, data: json.data || [] });
                    }
                    lastErr = json?.error || `HTTP ${resp.status}`;
                } catch (e) {
                    clearTimeout(timer);
                    lastErr = String(e?.message || e);
                }
            }
            sendResponse({ ok: false, error: lastErr });
        } else if (msg.type === 'CRM_CHECK_PHONE' || msg.type === 'CRM_CHECK_AADHAAR') {
            const isPhone = msg.type === 'CRM_CHECK_PHONE';
            const clean = String(msg.data?.value || '').replace(/\D/g, '');
            const name = String(msg.data?.name || '').trim();
            const excludeId = String(msg.data?.excludeId || '').trim();
            const cfg = await chrome.storage.local.get(['cm_server_url', 'cm_api_token']);
            const bases = [];
            if (cfg?.cm_server_url) bases.push(String(cfg.cm_server_url).replace(/\/+$/, ''));
            for (const h of ['http://127.0.0.1:4000', 'http://localhost:4000', 'http://127.0.0.1:3000', 'http://localhost:3000']) {
                if (!bases.includes(h)) bases.push(h);
            }

            const endpoint = isPhone ? 'check-phone' : 'check-aadhaar';
            const qs = isPhone
                ? `phone=${encodeURIComponent(clean)}&name=${encodeURIComponent(name)}&excludeId=${encodeURIComponent(excludeId)}`
                : `aadhaar=${encodeURIComponent(clean)}&excludeId=${encodeURIComponent(excludeId)}`;

            let lastErr = 'Local CRM server (http://localhost:4000) se connect nahi ho saka';
            let needLogin = false;
            for (const base of bases) {
                const headers = { Accept: 'application/json' };
                if (cfg?.cm_api_token) headers['X-Api-Token'] = cfg.cm_api_token;
                const ctrl = new AbortController();
                const timer = setTimeout(() => ctrl.abort(), 3500);
                try {
                    const url = `${base}/api/customers/${endpoint}?${qs}`;
                    let resp = await fetch(url, { method: 'GET', headers, credentials: 'include', cache: 'no-store', signal: ctrl.signal });
                    if ((resp.status === 401 || resp.status === 403) && headers['X-Api-Token']) {
                        const cookieHeaders = { ...headers };
                        delete cookieHeaders['X-Api-Token'];
                        resp = await fetch(url, { method: 'GET', headers: cookieHeaders, credentials: 'include', cache: 'no-store', signal: ctrl.signal });
                    }
                    if (resp.status === 401 || resp.status === 403) {
                        clearTimeout(timer);
                        needLogin = true;
                        lastErr = 'Local CRM login / API Token required';
                        continue;
                    }
                    const json = await resp.json().catch(() => null);
                    clearTimeout(timer);
                    if (resp.ok && json && json.success) {
                        return sendResponse({ ok: true, data: json, base });
                    }
                    lastErr = (json && json.error) || `HTTP ${resp.status}`;
                } catch (e) {
                    clearTimeout(timer);
                    lastErr = String(e?.message || e);
                }
            }
            sendResponse({ ok: false, error: lastErr, needLogin });
        } else if (msg.type === 'CRM_ADD_CUSTOMER') {
            const payload = (msg.data && msg.data.payload) || {};
            const cfg = await chrome.storage.local.get(['cm_server_url', 'cm_api_token']);
            const bases = [];
            if (cfg?.cm_server_url) bases.push(String(cfg.cm_server_url).replace(/\/+$/, ''));
            for (const h of ['http://127.0.0.1:4000', 'http://localhost:4000', 'http://127.0.0.1:3000', 'http://localhost:3000']) {
                if (!bases.includes(h)) bases.push(h);
            }

            let lastErr = 'Local CRM server (http://localhost:4000) se connect nahi ho saka';
            let needLogin = false;
            for (const base of bases) {
                const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
                if (cfg?.cm_api_token) headers['X-Api-Token'] = cfg.cm_api_token;

                const postCustomer = async (hdrs) => {
                    const ctrl = new AbortController();
                    const timer = setTimeout(() => ctrl.abort(), 4500);
                    try {
                        const resp = await fetch(`${base}/api/customers`, {
                            method: 'POST',
                            headers: hdrs,
                            credentials: 'include',
                            cache: 'no-store',
                            body: JSON.stringify(payload),
                            signal: ctrl.signal
                        });
                        const json = await resp.json().catch(() => null);
                        return { resp, json };
                    } finally {
                        clearTimeout(timer);
                    }
                };

                try {
                    let { resp, json } = await postCustomer(headers);
                    if ((resp.status === 401 || resp.status === 403) && headers['X-Api-Token']) {
                        // Stale token ho sakta hai — cookie/session se ek baar retry
                        const cookieHeaders = { ...headers };
                        delete cookieHeaders['X-Api-Token'];
                        ({ resp, json } = await postCustomer(cookieHeaders));
                    }
                    if (resp.ok && json && json.success) {
                        return sendResponse({
                            ok: true,
                            customer: json.customer || json.data || null,
                            message: json.message || '',
                            base
                        });
                    }
                    if (resp.status === 401 || resp.status === 403) {
                        needLogin = true;
                        lastErr = (json && json.error) || 'Local CRM login / API Token required';
                        continue;
                    }
                    if (resp.status === 400 || resp.status === 409 || resp.status === 422) {
                        // Validation / duplicate Aadhaar / duplicate mobile — project ka hi message dikhao
                        return sendResponse({
                            ok: false,
                            status: resp.status,
                            error: (json && json.error) || `HTTP ${resp.status}`
                        });
                    }
                    lastErr = (json && json.error) || `HTTP ${resp.status}`;
                } catch (e) {
                    lastErr = String(e?.message || e);
                }
            }
            sendResponse({ ok: false, error: lastErr, needLogin });
        }
    })().catch(err => sendResponse({ ok: false, error: String(err?.message || err) }));
    return true;
});


