// ============================================================================
// 🏛️ eSATHI (UP Citizen Portal) -> CSC TRACKER CAPTURE HELPER
// ----------------------------------------------------------------------------
// esathi.up.gov.in / 164.100.181.16 ke aavedan (Aay / Jati / Niwas praman
// patra) page se data auto-detect karta hai aur ek floating panel dikhata hai.
// Sirf 4 cheezein capture hoti hain: Sewa Prakaar, Applicant Name, Mobile
// Number, Aavedan Sankhya. "Naya CSC Aavedan popup kholein" dabane par project
// tab me CSC Application Entry popup khulta hai jisme yahi details pre-filled
// hoti hain - baaki details user manual bhar kar Save karta hai.
//
// NOTE: Page bilingual hota hai (Hindi/English). Value me dono ho to ENGLISH
// hissa uthaya jata hai (e.g. Hindi/English pair -> English). Sirf Hindi ho
// tabhi Hindi fallback rakhi jati hai (data kho na jaye).
// ============================================================================

(() => {
    // Hot-reload: purana instance saaf karo taaki bina page refresh naya code lag jaye
    if (typeof window.__esathiCaptureCleanup === 'function') {
        try { window.__esathiCaptureCleanup(); } catch (_) { }
    }
    document.getElementById('esathi-helper')?.remove();
    window.__esathiCaptureLoaded = true;

    const HOST = (location.hostname || '').toLowerCase();
    const IS_ESATHI = HOST.includes('esathi.up.gov.in') || HOST === '164.100.181.16';
    if (!IS_ESATHI) return;

    const IS_TOP = (() => { try { return window.top === window; } catch (_) { return false; } })();

    // ---------------------------------------------------------------- helpers
    const DEV = /[\u0900-\u097F]/;
    const ZW = /[\u200B-\u200F\uFEFF\u00AD]/g;

    function norm(s) {
        return String(s || '')
            .replace(ZW, '')
            .replace(/\u00A0/g, ' ')
            .replace(/आव[ेॆ]दन/g, 'आवेदन')
            .replace(/[ \t]+/g, ' ')
            .trim();
    }

    // Bilingual value "हिंदी/English" -> "English" | Hindi-only -> fallback Hindi
    function pickEnglish(raw) {
        const s = norm(raw);
        if (!s) return '';
        const parts = s.split(/[\/|]/).map(p => p.trim()).filter(Boolean);
        if (parts.length > 1) {
            const latin = parts.filter(p => /[A-Za-z]/.test(p) && !DEV.test(p));
            if (latin.length) return latin[latin.length - 1];
        }
        if (DEV.test(s) && /[A-Za-z]/.test(s)) {
            const latinOnly = s.replace(/[\u0900-\u097F]+/g, ' ').replace(/\s+/g, ' ').trim();
            if (/[A-Za-z]{2,}/.test(latinOnly)) return latinOnly;
        }
        return s;
    }

    function parseDateToIso(raw) {
        const s = String(raw || '');
        let m = s.match(/(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/);
        if (m) {
            let a = parseInt(m[1], 10), b = parseInt(m[2], 10);
            let y = m[3];
            if (y.length === 2) y = '20' + y;
            let d = a, mo = b;
            if (mo > 12 && d <= 12) { const t = d; d = mo; mo = t; }
            if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
                return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
            }
        }
        m = s.match(/(\d{4})-(\d{2})-(\d{2})/);
        if (m) return m[0];
        return '';
    }

    function normalizeValue(raw, kind) {
        const s = norm(raw);
        if (!s) return '';
        if (kind === 'ack') {
            const runs = s.match(/\d{6,}/g) || [];
            if (runs.length) return runs.sort((a, b) => b.length - a.length)[0];
            return s.replace(/[^A-Za-z0-9\/\-]/g, '').trim();
        }
        if (kind === 'date') {
            return parseDateToIso(s) || s;
        }
        if (kind === 'phone') {
            const digits = s.replace(/\D/g, '');
            if (digits.length >= 10) return digits.slice(-10);
            return s;
        }
        // name / text
        return pickEnglish(s);
    }

    // Bilingual page: English value ko Hindi par priority (user ki requirement)
    function scoreValue(val, kind) {
        const s = String(val || '').trim();
        if (!s) return -1;
        const hasLatin = /[A-Za-z]/.test(s);
        const hasDev = DEV.test(s);
        let score = 0;
        if (kind === 'name' || kind === 'text') {
            if (hasLatin && !hasDev) score += 4;
            else if (hasLatin && hasDev) score += 3;
            else if (hasDev) score += 1;
            score += Math.min(s.length, 60) / 1000;
        } else if (kind === 'phone') {
            const d = s.replace(/\D/g, '');
            if (d.length === 10) score += 4;
            else if (d.length > 10) score += 2;
        } else if (kind === 'ack') {
            const d = s.replace(/\D/g, '');
            if (d.length >= 10) score += 4;
            else if (d.length >= 6) score += 2;
        } else if (kind === 'date') {
            if (/\d{1,4}[\/\-.]\d{1,2}[\/\-.]\d{1,4}/.test(s)) score += 4;
        }
        return score;
    }

    // ------------------------------------------------------- field definitions
    // kind: ack | date | name | phone | text
    const FIELDS = {
        ackNumber: {
            kind: 'ack',
            labels: [
                /आवेदन\s*(?:संख्या|क्रमांक|नम्बर|नंबर)/,
                /application\s*(?:no\.?|number|id|reference)/i
            ]
        },
        applyDate: {
            kind: 'date',
            labels: [/आवेदन\s*तिथि/, /application\s*date/i]
        },
        customerName: {
            kind: 'name',
            labels: [/प्रार्थी\s*का\s*नाम/, /आवेदक\s*का\s*नाम/, /applicant(?:'s)?\s*name/i]
        },
        fatherName: {
            kind: 'name',
            labels: [/पिता\s*का\s*नाम/, /father(?:'s)?\s*name/i]
        },
        motherName: {
            kind: 'name',
            labels: [/माता\s*का\s*नाम/, /mother(?:'s)?\s*name/i]
        },
        mobile: {
            kind: 'phone',
            labels: [/(?:मोबाईल|मोबाइल)\s*(?:नम्बर|नंबर)?/, /mobile\s*(?:no\.?|number)?/i]
        },
        address: {
            kind: 'text',
            labels: [/वर्तमान\s*पता/, /स्थायी\s*पता/, /current\s*address/i, /permanent\s*address/i]
        }
    };

    const ALL_LABELS = Object.values(FIELDS).flatMap(f => f.labels);

    const SERVICE_OPTIONS = [
        'Aay Praman Patra (Income Certificate)',
        'Jati Praman Patra (Caste Certificate)',
        'Niwas Praman Patra (Domicile / Residence)'
    ];
    const SERVICE_PATTERNS = [
        [SERVICE_OPTIONS[0], /आय\s*प्रमाण|income\s*certificate/i],
        [SERVICE_OPTIONS[1], /जाति\s*प्रमाण|caste\s*certificate/i],
        [SERVICE_OPTIONS[2], /निवास\s*प्रमाण|domicile|residence\s*certificate/i]
    ];
    const SERVICE_SHORT = {
        [SERVICE_OPTIONS[0]]: 'आय',
        [SERVICE_OPTIONS[1]]: 'जाति',
        [SERVICE_OPTIONS[2]]: 'निवास'
    };

    function detectServiceFromText(text) {
        const t = norm(text);
        for (const [name, re] of SERVICE_PATTERNS) {
            if (re.test(t)) return name;
        }
        return '';
    }

    function detectService() {
        const head = [
            document.title || '',
            ...Array.from(document.querySelectorAll('h1,h2,h3')).slice(0, 20).map(el => el.innerText || '')
        ].join(' ');
        const fromHead = detectServiceFromText(head);
        if (fromHead) return fromHead;
        const body = document.body ? document.body.innerText : '';
        const matched = SERVICE_PATTERNS.filter(([, re]) => re.test(body)).map(([n]) => n);
        return matched.length === 1 ? matched[0] : '';
    }

    // ------------------------------------------------------------ text parsing
    function matchLabel(line, regexes) {
        let best = null;
        for (const re of regexes) {
            const m = line.match(re);
            if (m && m.index !== undefined) {
                if (!best || m.index < best.index || (m.index === best.index && m[0].length > best.length)) {
                    best = { index: m.index, length: m[0].length };
                }
            }
        }
        return best;
    }

    function cutAtNextLabel(s) {
        const hit = matchLabel(s, ALL_LABELS);
        return hit ? s.slice(0, hit.index) : s;
    }

    function extractField(lines, def) {
        let best = '';
        let bestScore = -1;
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (!line) continue;
            const hit = matchLabel(line, def.labels);
            if (!hit) continue;

            let rest = line.slice(hit.index + hit.length)
                .replace(/^[\s:.\-–—#=|]+/, '')
                .replace(/^\d+[.)]\s*/, '');
            rest = cutAtNextLabel(rest).replace(/[\s:.\-–—#=|]+$/, '').trim();

            let value = '';
            if (def.kind === 'text') {
                const parts = rest ? [rest] : [];
                for (let j = i + 1; j < Math.min(i + 6, lines.length) && parts.length < 4; j++) {
                    const next = lines[j];
                    if (!next) continue;
                    if (matchLabel(next, ALL_LABELS)) break;
                    if (next.length > 160) break;
                    parts.push(next.trim());
                }
                value = parts.length ? normalizeValue(parts.join(', '), 'text') : '';
            } else {
                if (!rest) {
                    for (let j = i + 1; j < Math.min(i + 5, lines.length); j++) {
                        const next = lines[j];
                        if (!next) continue;
                        if (matchLabel(next, ALL_LABELS)) break;
                        rest = next.trim();
                        break;
                    }
                }
                value = rest ? normalizeValue(rest, def.kind) : '';
            }

            if (!value) continue;
            const score = scoreValue(value, def.kind);
            if (score > bestScore) { best = value; bestScore = score; }
            if (bestScore >= 4) break; // English/verified match mil gaya
        }
        return best;
    }

    function parseText(text) {
        const lines = String(text || '').replace(/\r/g, '\n').split('\n').map(norm);
        const out = {};
        for (const [field, def] of Object.entries(FIELDS)) {
            out[field] = extractField(lines, def);
        }
        // Fallbacks jab labels na mile
        const full = lines.join('\n');
        if (!out.ackNumber) {
            const m = full.match(/\b\d{15}\b/) || full.match(/\b\d{10,}\b/);
            if (m) out.ackNumber = m[0];
        }
        if (!out.mobile) {
            const m = full.match(/\b[6-9]\d{9}\b/);
            if (m && m[0] !== out.ackNumber) out.mobile = m[0];
        }
        return out;
    }

    // ----------------------------------------------------------- DOM scanning
    function isVisible(el) {
        if (!el) return false;
        if (!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)) return false;
        const cs = getComputedStyle(el);
        return cs.visibility !== 'hidden' && cs.display !== 'none';
    }

    function labelForInput(inp) {
        const parts = [];
        try {
            if (inp.id) {
                const l = document.querySelector(`label[for="${inp.id.replace(/"/g, '\\"')}"]`);
                if (l) parts.push(l.innerText || l.textContent || '');
            }
        } catch (_) { }
        const prev = inp.previousElementSibling;
        if (prev) parts.push(prev.innerText || prev.textContent || '');
        const td = inp.closest ? inp.closest('td') : null;
        if (td && td.previousElementSibling) {
            parts.push(td.previousElementSibling.innerText || td.previousElementSibling.textContent || '');
        }
        const parent = inp.parentElement;
        if (parent) {
            parts.push((parent.innerText || '').replace(String(inp.value || ''), ''));
        }
        return parts.join(' ');
    }

    function fieldForLabelText(labelText) {
        const t = norm(labelText);
        if (!t) return '';
        for (const [field, def] of Object.entries(FIELDS)) {
            if (matchLabel(t, def.labels)) return field;
        }
        return '';
    }

    function scanInputs() {
        const best = {};
        document.querySelectorAll('input, textarea').forEach(inp => {
            const type = String(inp.getAttribute('type') || 'text').toLowerCase();
            if (!['text', 'tel', 'number', ''].includes(type)) return;
            if (inp.closest && inp.closest('#esathi-helper')) return;
            if (!isVisible(inp)) return;
            const v = String(inp.value || '').trim();
            if (!v) return;
            const field = fieldForLabelText(labelForInput(inp));
            if (!field) return;
            const kind = FIELDS[field].kind;
            const val = normalizeValue(v, kind);
            if (!val) return;
            const score = scoreValue(val, kind);
            if (!best[field] || score > best[field].score) best[field] = { val, score };
        });
        const out = {};
        for (const [field, item] of Object.entries(best)) out[field] = item.val;
        return out;
    }

    function capture() {
        const bodyText = document.body ? document.body.innerText : '';
        const data = parseText(bodyText);
        const fromInputs = scanInputs();
        for (const [field, val] of Object.entries(fromInputs)) {
            if (!val) continue;
            if (!data[field]) {
                data[field] = val;
                continue;
            }
            const kind = FIELDS[field].kind;
            if (scoreValue(val, kind) > scoreValue(data[field], kind)) data[field] = val;
        }
        data.serviceType = detectService();
        return data;
    }

    // ------------------------------------------------------------- messaging
    function sendMessage(msg) {
        return new Promise(resolve => {
            try {
                if (!chrome || !chrome.runtime || !chrome.runtime.sendMessage) {
                    resolve({ success: false, error: 'Extension runtime available nahi hai' });
                    return;
                }
                chrome.runtime.sendMessage(msg, res => {
                    const err = chrome.runtime.lastError;
                    if (err) resolve({ success: false, error: err.message });
                    else resolve(res || { success: false, error: 'Koi response nahi mila' });
                });
            } catch (e) {
                resolve({ success: false, error: e.message || 'Message failed' });
            }
        });
    }

    // -------------------------------------------------------------------- UI
    // Sirf yahi 4 cheezein capture hoti hain - baaki details CSC popup me manual
    const FIELD_IDS = {
        ackNumber: 'esh-f-ackNumber',
        customerName: 'esh-f-customerName',
        mobile: 'esh-f-mobile'
    };

    let ui = null;
    let dirty = {};
    let userClosed = false;
    let autoOpened = false;
    let observerTimer = null;
    let observerRef = null;

    function panelHtml() {
        const options = ['<option value="">-- Sewa Chunein --</option>']
            .concat(SERVICE_OPTIONS.map(s => `<option>${s}</option>`))
            .join('');
        return `
            <div class="esh-head" id="esh-head">
                <span class="esh-title">🏛️ eSathi Capture</span>
                <span class="esh-svc" id="esh-svc-badge">Detect…</span>
                <button class="esh-x" id="esh-close" type="button" title="Band karein">×</button>
            </div>
            <div class="esh-body">
                <div class="esh-hint">Sewa, name, mobile aur aavedan sankhya auto-detect. Baaki details CSC popup me manual bharein.</div>
                <div class="esh-row">
                    <label for="esh-f-serviceType">Sewa / Service Type</label>
                    <select id="esh-f-serviceType" class="esh-input">${options}</select>
                </div>
                <div class="esh-row">
                    <label for="esh-f-customerName">Applicant Name</label>
                    <input id="esh-f-customerName" class="esh-input" type="text">
                </div>
                <div class="esh-row">
                    <label for="esh-f-mobile">Mobile No</label>
                    <input id="esh-f-mobile" class="esh-input" type="tel" maxlength="10">
                </div>
                <div class="esh-row">
                    <label for="esh-f-ackNumber">Aavedan Sankhya (Application No)</label>
                    <input id="esh-f-ackNumber" class="esh-input" type="text">
                </div>
                <div class="esh-tools">
                    <button id="esh-recapture" class="esh-btn ghost" type="button">🔄 Re-capture</button>
                    <button id="esh-paste-toggle" class="esh-btn ghost" type="button">📋 Paste Text</button>
                </div>
                <div id="esh-paste-wrap" hidden>
                    <textarea id="esh-paste" class="esh-input" rows="4" placeholder="eSathi page ka text yahan paste karein..."></textarea>
                    <button id="esh-parse" class="esh-btn ghost" type="button">⚡ Parse Text</button>
                </div>
                <div class="esh-actions">
                    <button id="esh-send" class="esh-btn primary" type="button">📤 Naya CSC Aavedan popup kholein</button>
                </div>
                <div id="esh-status" class="esh-status"></div>
            </div>
        `;
    }

    function ensureUI() {
        if (ui) return ui;
        const root = document.createElement('div');
        root.id = 'esathi-helper';
        root.innerHTML = `
            <button id="esathi-pill" type="button" title="eSathi data capture (CSC Tracker)">🏛️ eSathi → CSC</button>
            <div id="esathi-panel" hidden>${panelHtml()}</div>
        `;
        (document.body || document.documentElement).appendChild(root);

        const $ = id => root.querySelector('#' + id);
        ui = {
            root,
            pill: $('esathi-pill'),
            panel: $('esathi-panel'),
            badge: $('esh-svc-badge'),
            service: $('esh-f-serviceType')
        };

        ui.pill.addEventListener('click', () => {
            if (ui.panel.hidden) {
                userClosed = false;
                openPanel();
            } else {
                closePanel();
            }
        });
        $('esh-close').addEventListener('click', closePanel);

        // User edit -> us field ko auto-capture overwrite na kare
        Object.entries(FIELD_IDS).forEach(([field, id]) => {
            const el = $(id);
            if (el) el.addEventListener('input', () => { dirty[field] = true; });
        });
        ui.service.addEventListener('change', () => {
            dirty.serviceType = true;
            updateBadge();
        });

        $('esh-recapture').addEventListener('click', () => {
            dirty = {};
            runCapture(true);
        });

        $('esh-paste-toggle').addEventListener('click', () => {
            const wrap = $('esh-paste-wrap');
            wrap.hidden = !wrap.hidden;
        });

        $('esh-parse').addEventListener('click', () => {
            const raw = $('esh-paste').value;
            if (!raw.trim()) return setStatus('❌ Pehle text paste karein.', 'err');
            const data = parseText(raw);
            data.serviceType = detectServiceFromText(raw) || data.serviceType;
            fillForm(data, true);
            setStatus('✅ Text parse ho gaya - fields check karein.', 'ok');
        });

        $('esh-send').addEventListener('click', sendToTracker);

        makeDraggable($('esh-head'), ui.panel);
        updateBadge();
        return ui;
    }

    function makeDraggable(handle, panel) {
        let dragging = false, sx = 0, sy = 0, ox = 0, oy = 0;
        handle.addEventListener('pointerdown', e => {
            if (e.target.closest('button')) return;
            dragging = true;
            sx = e.clientX; sy = e.clientY;
            const r = panel.getBoundingClientRect();
            ox = r.left; oy = r.top;
            try { handle.setPointerCapture(e.pointerId); } catch (_) { }
        });
        handle.addEventListener('pointermove', e => {
            if (!dragging) return;
            const nx = Math.max(0, Math.min(window.innerWidth - 90, ox + e.clientX - sx));
            const ny = Math.max(0, Math.min(window.innerHeight - 45, oy + e.clientY - sy));
            panel.style.left = nx + 'px';
            panel.style.top = ny + 'px';
            panel.style.right = 'auto';
            panel.style.bottom = 'auto';
        });
        handle.addEventListener('pointerup', () => { dragging = false; });
        handle.addEventListener('pointercancel', () => { dragging = false; });
    }

    function openPanel() {
        ensureUI();
        ui.panel.hidden = false;
    }

    function closePanel() {
        if (!ui) return;
        ui.panel.hidden = true;
        userClosed = true;
    }

    function setStatus(msg, type) {
        const el = document.getElementById('esh-status');
        if (!el) return;
        el.textContent = msg;
        el.className = 'esh-status ' + (type || '');
    }

    function updateBadge() {
        if (!ui) return;
        const svc = ui.service.value;
        const label = svc ? (SERVICE_SHORT[svc] || svc) : 'Detect…';
        if (ui.badge.textContent !== label) ui.badge.textContent = label;
    }

    function fillForm(data, force) {
        ensureUI();
        for (const [field, id] of Object.entries(FIELD_IDS)) {
            if (!force && dirty[field]) continue;
            const el = document.getElementById(id);
            if (el && data[field]) el.value = data[field];
        }
        if (data.serviceType && (force || !dirty.serviceType)) {
            ui.service.value = data.serviceType;
        }
        updateBadge();
    }

    function runCapture(force) {
        const data = capture();
        const hasData = !!(data.ackNumber || data.customerName || data.mobile);
        if (!hasData && !force) return;

        ensureUI();
        fillForm(data, force);

        if (hasData && !autoOpened && !userClosed) {
            autoOpened = true;
            openPanel();
        }
        if (force && !hasData) {
            setStatus('⚠️ Page par data nahi mila - "Paste Text" se try karein.', 'err');
        }
    }

    // ---------------------------------------------------------------- actions
    // Sirf 4 fields bhejte hain - baaki details user CSC popup me manual bharega
    function buildCscData() {
        const val = id => (document.getElementById(id)?.value || '').trim();
        return {
            ServiceType: val('esh-f-serviceType'),
            CustomerName: val('esh-f-customerName'),
            CustomerPhone: val('esh-f-mobile').replace(/\D/g, '').slice(-10),
            AckNumber: val('esh-f-ackNumber'),
            PortalName: 'UP eSathi'
        };
    }

    function validate(data) {
        if (!data.ServiceType) return '❌ Sewa / Service type chunein.';
        if (!data.CustomerName) return '❌ Applicant name nahi mila - field bharein.';
        return '';
    }

    async function sendToTracker() {
        const data = buildCscData();
        const err = validate(data);
        if (err) return setStatus(err, 'err');

        const btn = document.getElementById('esh-send');
        btn.disabled = true;
        setStatus('⏳ CSC Tracker me Naya CSC Aavedan popup khol rahe hain…');
        const res = await sendMessage({ action: 'OPEN_IN_PROJECT', payload: { type: 'CSC', data } });
        btn.disabled = false;
        if (res && res.success) {
            setStatus('✅ Popup khul gaya - baaki details bharein aur Save karein.', 'ok');
        } else {
            setStatus('❌ ' + ((res && res.error) || 'Send failed'), 'err');
        }
    }

    // ------------------------------------------------------------ boot & watch
    const startObserver = () => {
        try {
            const obs = new MutationObserver(mutations => {
                // Apne hi panel ki mutations ignore karo (warna loop chalega)
                const relevant = mutations.some(m => !(ui && ui.root.contains(m.target)));
                if (!relevant) return;
                clearTimeout(observerTimer);
                observerTimer = setTimeout(() => runCapture(false), 700);
            });
            observerRef = obs;
            obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
        } catch (_) { }
    };

    window.__esathiCaptureCleanup = () => {
        clearTimeout(observerTimer);
        if (observerRef) {
            try { observerRef.disconnect(); } catch (_) { }
            observerRef = null;
        }
        document.getElementById('esathi-helper')?.remove();
        ui = null;
    };

    const boot = () => {
        if (IS_TOP) {
            ensureUI();
            runCapture(false);
            startObserver();
        } else {
            // Frames me sirf tab dikhein jab data mile (chhote frame me UI na bhar jaye)
            runCapture(false);
            if (ui) startObserver();
            else {
                const obs = new MutationObserver(() => {
                    const data = capture();
                    if (data.ackNumber || data.customerName || data.mobile) {
                        obs.disconnect();
                        ensureUI();
                        fillForm(data, false);
                        openPanel();
                        startObserver();
                    }
                });
                try { obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true }); } catch (_) { }
            }
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
        boot();
    }
})();
