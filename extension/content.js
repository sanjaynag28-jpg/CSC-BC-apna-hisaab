// ============================================================================
// 💰 CASH MANAGEMENT BC - EXTENSION CONTENT SCRIPT
// Universal AEPS & CSC Receipt Auto-Grabber, DOM Extractor & In-Page Overlay
// ============================================================================

(function () {
    'use strict';

    // Prevent double execution in the same context
    if (window.__CM_CONTENT_SCRIPT_LOADED__) return;
    window.__CM_CONTENT_SCRIPT_LOADED__ = true;

    // Detect if this tab is the Cash Management Project dashboard
    const isProjectTab = Boolean(
        window.top === window && (
            (document.body && document.body.hasAttribute('data-cm-app')) ||
            document.title.includes('Cash Management') ||
            ((location.hostname === 'localhost' || location.hostname === '127.0.0.1' || location.hostname.includes('laptop-sanjay')) &&
             (location.port === '4000' || location.port === '3000'))
        )
    );

    // ========================================================================
    // 1. CASH MANAGEMENT PROJECT TAB BRIDGE
    // ========================================================================
    if (isProjectTab) {
        window.__CM_EXTENSION_INSTALLED__ = true;
        document.documentElement.setAttribute('data-cm-extension-installed', 'true');
        try {
            document.documentElement.setAttribute('data-cm-ext-version', (chrome.runtime.getManifest() || {}).version || '');
        } catch (_) { }

        // Ping (page wakes the service worker & checks live bridge before sharing)
        window.addEventListener('message', (e) => {
            if (e.source !== window || !e.data || e.data.type !== 'cm-whatsapp-ping') return;
            window.postMessage({
                type: 'cm-whatsapp-ping-ack',
                reqId: e.data.reqId,
                ok: true,
                version: (() => { try { return (chrome.runtime.getManifest() || {}).version || ''; } catch (_) { return ''; } })()
            }, '*');
        });

        // Relay WhatsApp share requests from web app to background script (same-tab reuse + JPEG attach)
        window.addEventListener('message', (e) => {
            if (e.source !== window || !e.data || e.data.type !== 'cm-whatsapp-share') return;
            const reqId = e.data.reqId;
            try {
                chrome.runtime.sendMessage({ action: 'WHATSAPP_SHARE', payload: e.data.payload }, (resp) => {
                    const err = chrome.runtime.lastError;
                    window.postMessage({
                        type: 'cm-whatsapp-share-ack',
                        reqId,
                        ok: !err && Boolean(resp && resp.ok),
                        attached: !err && Boolean(resp && resp.attached),
                        detail: err ? { error: String(err.message || err) } : (resp || null)
                    }, '*');
                });
            } catch (_) {
                window.postMessage({ type: 'cm-whatsapp-share-ack', reqId, ok: false, detail: { error: 'sendMessage failed' } }, '*');
            }
        });

        // Relay custom event from web app back to extension background
        window.addEventListener('cm-switch-back-to-portal', (e) => {
            if (e && e.detail && e.detail.tabId) {
                chrome.runtime.sendMessage({
                    action: 'SWITCH_BACK_TO_PORTAL',
                    tabId: e.detail.tabId
                });
            }
        });

        // Listen for messages from background script
        chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
            if (!request) return;

            if (request.action === 'FILL_GRABBER_ENTRY') {
                const payload = request.payload;
                if (!payload) return;

                // Deliver to app handler across worlds via postMessage
                try {
                    window.postMessage({ type: 'cm-grabber-fill-project', payload }, '*');
                } catch (_) {}

                // Also save to localStorage
                try {
                    localStorage.setItem('cm_pending_grabber', JSON.stringify(payload));
                } catch (_) {}

                // Custom event fallback
                try {
                    window.dispatchEvent(new CustomEvent('cm-grabber-fill-project', { detail: payload }));
                } catch (_) {}

                sendResponse({ success: true, delivered: true });
                return true;
            }

            if (request.action === 'PING') {
                sendResponse({ success: true, isProject: true });
                return true;
            }
        });

        return; // No need for portal floating widget or DOM scraping on dashboard
    }

    // ========================================================================
    // 2. PARSING UTILITIES & SANITIZERS
    // ========================================================================
    function cleanAmount(val) {
        if (val === undefined || val === null || val === '') return null;
        const s = String(val).replace(/,/g, '');
        const m = s.match(/\d+(?:\.\d+)?/);
        if (!m) return null;
        const n = parseFloat(m[0]);
        return isNaN(n) ? null : n;
    }

    function cleanPhone(val) {
        if (!val) return '';
        const digits = String(val).replace(/\D/g, '');
        if (digits.length >= 10) return digits.slice(-10);
        return digits;
    }

    function cleanAadhaar(val) {
        if (!val) return '';
        const s = String(val).replace(/^[\s:\-–—#=]+/, '').trim();
        // Masked patterns: XXXX XXXX 1234, XXXXXXXX1234, **** **** 1234, XXXX-XXXX-1234
        if (/^[xX*]{4}[\s\-]?[xX*]{4}[\s\-]?\d{4}$/.test(s) || /^[xX*]{4,8}[\s\-]?\d{4}$/.test(s)) {
            return s;
        }
        const digits = s.replace(/\D/g, '');
        if (digits.length === 12) {
            return digits.replace(/(\d{4})(\d{4})(\d{4})/, '$1 $2 $3');
        }
        return s;
    }

    function extractAadhaarLast4(val) {
        if (!val) return '';
        const s = String(val).replace(/^[\s:\-–—#=]+/, '').trim();
        const m = s.match(/\d{4}$/);
        return m ? m[0] : '';
    }

    // ========================================================================
    // LIVE AADHAAR INPUT WATCHER (Captures full 12 digits while typing on portal)
    // Supports plaintext inputs (Digipay Lite) AND live-masked inputs (Digipay Web XXXX-XXXX-1234)
    // ========================================================================
    function notifyBackgroundTypedAadhaar(digits) {
        try {
            if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) {
                chrome.runtime.sendMessage({
                    action: 'RECORD_TYPED_AADHAAR',
                    fullAadhaar: digits,
                    origin: location.origin || location.href
                }, () => { void chrome.runtime.lastError; });
            }
        } catch (_) {}
    }

    function watchAadhaarInputs() {
        const isValidAadhaar = (digits) => {
            if (typeof digits !== 'string' || !/^[0-9]{12}$/.test(digits) ||
                /^0{12}$/.test(digits) || /^(\d)\1{11}$/.test(digits)) return false;

            const d = [
                [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
                [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
                [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
                [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
                [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
                [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
                [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
                [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
                [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
                [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]
            ];
            const p = [
                [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
                [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
                [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
                [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
                [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
                [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
                [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
                [7, 0, 4, 6, 9, 1, 3, 2, 5, 8]
            ];
            let checksum = 0;
            for (let i = 0; i < digits.length; i++) {
                checksum = d[checksum][p[i % 8][Number(digits[digits.length - 1 - i])]];
            }
            return checksum === 0;
        };

        const recordPotentialAadhaar = (val, sourceEl = null) => {
            if (!val) return false;
            const rawValue = String(val).trim();
            if (!/^[0-9\s-]+$/.test(rawValue)) return false;
            const digits = rawValue.replace(/[\s-]/g, '');
            if (isValidAadhaar(digits)) {
                try {
                    const now = Date.now();
                    if (window.__cm_last_aadhaar === digits &&
                        now - (window.__cm_last_aadhaar_at || 0) < 2000) return true;
                    if (sourceEl && sourceEl._cm_last_recorded_aadhaar === digits &&
                        now - sourceEl._cm_last_recorded_aadhaar_at < 2000) return true;
                    window.__cm_last_aadhaar = digits;
                    window.__cm_last_aadhaar_at = now;
                    if (sourceEl) {
                        sourceEl._cm_last_recorded_aadhaar = digits;
                        sourceEl._cm_last_recorded_aadhaar_at = now;
                    }
                    const last4 = digits.slice(-4);
                    const record = JSON.stringify({
                        fullAadhaar: digits,
                        last4: last4,
                        time: now
                    });
                    // Store in both sessionStorage and localStorage for cross-tab/popup safety
                    sessionStorage.setItem('cm_aadhaar_' + last4, record);
                    sessionStorage.setItem('cm_last_typed_aadhaar', record);
                    try {
                        localStorage.setItem('cm_aadhaar_' + last4, record);
                        localStorage.setItem('cm_last_typed_aadhaar', record);
                    } catch (_) {}

                    if (sourceEl) {
                        try {
                            sourceEl.dataset.cmFullAadhaar = digits;
                            sourceEl._cm_full_aadhaar = digits;
                        } catch (_) {}
                    }
                    notifyBackgroundTypedAadhaar(digits);
                    return true;
                } catch (_) {}
            }
            return false;
        };

        // Identifies whether an input is likely an Aadhaar or VID field
        function isAadhaarLikeInput(el) {
            if (!el || el.tagName !== 'INPUT') return false;
            const type = (el.type || 'text').toLowerCase();
            if (type === 'password' || type === 'hidden' || type === 'button' || type === 'submit' || type === 'checkbox' || type === 'radio' || type === 'file') return false;

            const name = (el.name || '').toLowerCase();
            const id = (el.id || '').toLowerCase();
            const ph = (el.placeholder || '').toLowerCase();
            const aria = (el.getAttribute('aria-label') || '').toLowerCase();
            const allAttr = `${name} ${id} ${ph} ${aria}`;
            if (/aadhaar|aadhar|uid|vid\b/i.test(allAttr)) return true;

            // Check if current value already looks masked like XXXX-XXXX- or has X / *
            const val = el.value || '';
            if (/[xX*]{4}/.test(val)) return true;

            // Check surrounding label or parent text (e.g. DigiPay: "Aadhaar / VID* (Aadhaar)")
            try {
                let p = el.parentElement;
                for (let i = 0; i < 3 && p; i++) {
                    const txt = (p.innerText || p.textContent || '').slice(0, 150).toLowerCase();
                    if (/aadhaar|aadhar|uid|vid\b/i.test(txt)) return true;
                    p = p.parentElement;
                }
            } catch (_) {}

            return false;
        }

        function appendActualDigit(el, digit) {
            if (!el || !/^[0-9]$/.test(digit)) return;
            const valueLength = String(el.value || '').length;
            if (el.selectionStart !== el.selectionEnd ||
                (valueLength > 0 && el.selectionStart < valueLength)) {
                el._cm_aadhaar_buf = '';
            }

            const cur = ((el._cm_aadhaar_buf || '') + digit).slice(0, 12);
            el._cm_aadhaar_buf = cur;
        }

        // Use beforeinput as the sole digit source in modern browsers. It fires
        // before portal masking changes the field value.
        const supportsBeforeInput = 'onbeforeinput' in document;
        document.addEventListener('beforeinput', (e) => {
            const el = e.target;
            if (!el || el.tagName !== 'INPUT') return;
            if (!isAadhaarLikeInput(el)) return;

            if (!e.isTrusted) return;
            if (e.inputType && e.inputType.startsWith('delete')) {
                el._cm_aadhaar_buf = '';
            } else if (e.inputType === 'insertText' && /^[0-9]$/.test(e.data || '')) {
                appendActualDigit(el, e.data);
            } else if (e.inputType === 'insertText') {
                el._cm_aadhaar_buf = '';
            }
        }, true);

        // Fallback only for browsers without beforeinput; never count a digit
        // from both keydown and beforeinput.
        document.addEventListener('keydown', (e) => {
            if (supportsBeforeInput || !e.isTrusted) return;
            const el = e.target;
            if (!el || el.tagName !== 'INPUT') return;
            if (!isAadhaarLikeInput(el)) return;

            if (/^[0-9]$/.test(e.key || '')) {
                appendActualDigit(el, e.key);
            } else if (e.key === 'Backspace') {
                el._cm_aadhaar_buf = '';
            } else if (e.key === 'Escape' || (e.ctrlKey && e.key === 'a')) {
                // If user selected all or pressed escape, allow buffer reset on next digit
                el._cm_aadhaar_buf = '';
            } else if (e.key && e.key.length === 1) {
                el._cm_aadhaar_buf = '';
            }
        }, true);

        // 3. Paste event
        document.addEventListener('paste', (e) => {
            const el = e.target;
            if (!e.isTrusted || !el || el.tagName !== 'INPUT' || !isAadhaarLikeInput(el)) return;
            el._cm_aadhaar_buf = '';
            try {
                const text = e.clipboardData ? e.clipboardData.getData('text') : '';
                if (!/^[0-9\s-]+$/.test(text || '')) return;
                const digits = text.replace(/[\s-]/g, '');
                if (isValidAadhaar(digits)) {
                    el._cm_aadhaar_buf = digits;
                }
            } catch (_) {}
        }, true);

        // 4. Input & Change event (Direct value + Angular/React internal attribute check)
        const inspectInputVal = (el) => {
            if (!el || el.tagName !== 'INPUT') return;

            // Check standard value (Digipay Lite)
            if (el.value) {
                if (recordPotentialAadhaar(el.value, el)) return;
            }

            // Check if buffer is complete (12 digits) AND matches visible last 4 digits
            if (el._cm_aadhaar_buf && el._cm_aadhaar_buf.length === 12) {
                const visible = (el.value || '').replace(/\D/g, '');
                if (visible.length >= 4 && el._cm_aadhaar_buf.endsWith(visible.slice(-4))) {
                    recordPotentialAadhaar(el._cm_aadhaar_buf, el);
                }
            }
        };

        document.addEventListener('input', (e) => {
            if (e.isTrusted) inspectInputVal(e.target);
        }, true);
        document.addEventListener('change', (e) => {
            if (e.isTrusted) inspectInputVal(e.target);
        }, true);
        document.addEventListener('blur', (e) => {
            if (e.isTrusted) inspectInputVal(e.target);
        }, true);

        // 5. Eye Icon (Show/Unmask) click observer
        // In Digipay Web, clicking the eye icon toggles mask/unmask in the input
        document.addEventListener('click', (e) => {
            if (!e.isTrusted) return;
            const target = e.target;
            if (!target) return;

            // Check if user clicked an eye icon, button or SVG next to an input
            const isEyeOrToggle = target.closest(
                'button, .fa-eye, .fa-eye-slash, [class*="eye"], [class*="visibility"], [aria-label*="eye"], [title*="eye"], svg'
            );
            if (isEyeOrToggle) {
                setTimeout(() => {
                    document.querySelectorAll('input').forEach(inp => {
                        if (isAadhaarLikeInput(inp)) inspectInputVal(inp);
                    });
                }, 100);
            }
        }, true);
    }
    watchAadhaarInputs();

    // ========================================================================
    // LIVE CUSTOMER FORM WATCHER (Captures Name, Mobile, Aadhaar, DOB, Father Name while typing on ANY portal)
    // ========================================================================
    function watchLiveCustomerFormInputs() {
        function inspectAndRememberInput(el) {
            if (!el || !el.value) return;
            const inputType = (el.type || 'text').toLowerCase();
            if (inputType === 'password' || inputType === 'hidden') return;
            const val = String(el.value).trim();
            if (!val || val.length < 2) return;

            let labelText = '';
            if (el.id) {
                try {
                    const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
                    if (lbl) labelText = lbl.innerText || lbl.textContent || '';
                } catch (_) {}
            }
            if (!labelText && el.closest('label')) {
                labelText = el.closest('label').innerText || '';
            }
            if (!labelText && el.placeholder) labelText = el.placeholder;
            if (!labelText && el.name) labelText = el.name;
            if (!labelText && el.getAttribute('aria-label')) labelText = el.getAttribute('aria-label');
            if (!labelText) {
                const prev = el.previousElementSibling;
                if (prev && /label|span|div|b|strong/i.test(prev.tagName)) {
                    labelText = prev.innerText || '';
                }
            }

            const cleanLabel = (labelText || '').toLowerCase().replace(/[:\-#*]/g, ' ').trim();
            const cleanVal = val.replace(/^[\s:\-–—#=]+/, '').trim();
            const digits = cleanVal.replace(/\D/g, '');

            // 1. Aadhaar (12 digits)
            if (digits.length === 12 && !/^0{12}$/.test(digits) && !/^(\d)\1{11}$/.test(digits)) {
                pushFormMemory('aadhaar', digits);
                notifyBackgroundTypedAadhaar(digits);
                return;
            }

            // 2. Mobile (10 digits starting with 6-9, skipping dummy/placeholder numbers)
            if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) {
                const isDummyFormMob = /^(\d)\1{9}$/.test(digits) || /^\d{1,4}0{6,}$/.test(digits) || /^(\d)\1{4}(\d)\2{4}$/.test(digits) || /^(\d{2})\1{4}$/.test(digits) || /^(?:94000000|99999999|90000000|80000000|70000000|60000000|98765432)\d{2}$/.test(digits) || ['1234567890','9876543210','9988776655','9876598765'].includes(digits);
                if (!isDummyFormMob && (/mobile|phone|contact|cel|मोबाइल|फोन|दूरभाष/i.test(cleanLabel) || !/aadhaar|uid|pincode|pin|code|amount|fee/i.test(cleanLabel))) {
                    pushFormMemory('mobile', digits);
                    return;
                }
            }

            // 3. Date of Birth
            if (el.type === 'date' || /dob|birth|janm|जन्म|तिथि|date\s*of\s*birth/i.test(cleanLabel)) {
                const normD = normalizeDate(cleanVal);
                if (normD && /^\d{4}-\d{2}-\d{2}$/.test(normD)) {
                    const yr = parseInt(normD.slice(0, 4), 10);
                    if (yr >= 1900 && yr <= 2026) {
                        pushFormMemory('dob', normD);
                        return;
                    }
                }
            }

            // 4. Father / Husband / Relative Name
            if (/father|husband|parent|relative|pita|pati|पिता|पति|गार्जियन|guardian/i.test(cleanLabel)) {
                if (cleanVal.length >= 3 && cleanVal.length <= 40 && !/\d{2,}/.test(cleanVal)) {
                    pushFormMemory('fatherName', cleanVal);
                    return;
                }
            }

            // 5. Customer / Applicant Name
            if (/applicant|customer|citizen|beneficiary|candidate|naam|name|नाम|आवेदक|अभ्यर्थी/i.test(cleanLabel)) {
                if (!/father|husband|mother|parent|pita|pati|पिता|पति|agent|officer|user|login|pass|bank|shop|dist|state|city|center|operator/i.test(cleanLabel)) {
                    if (cleanVal.length >= 3 && cleanVal.length <= 40 && !/\d{2,}/.test(cleanVal)) {
                        pushFormMemory('fullName', cleanVal);
                        return;
                    }
                }
            }

            // 6. Ack / Token / Application Number
            if (/ack|token|application|aavedan|reference|आवेदन\s*क्रमांक|टोकन/i.test(cleanLabel)) {
                const cleanAck = cleanVal.replace(/[^A-Za-z0-9]/g, '');
                if (cleanAck.length >= 6 && cleanAck.length <= 30) {
                    pushFormMemory('ack', cleanAck);
                    return;
                }
            }
        }

        const handleInputEvent = (e) => {
            if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) {
                inspectAndRememberInput(e.target);
            }
        };

        document.addEventListener('input', handleInputEvent, true);
        document.addEventListener('change', handleInputEvent, true);
        document.addEventListener('blur', handleInputEvent, true);

        // Also scan all inputs already on the page when script runs
        setTimeout(() => {
            try {
                document.querySelectorAll('input, select, textarea').forEach(inp => {
                    if (inp.value && inp.value.trim().length >= 2) inspectAndRememberInput(inp);
                });
            } catch (_) {}
        }, 600);
    }
    watchLiveCustomerFormInputs();

    function resolveFullAadhaarFromSession(maskedOrLast4) {
        if (!maskedOrLast4) return '';
        const rawDigits = String(maskedOrLast4).replace(/\D/g, '');
        if (rawDigits.length === 12) return rawDigits;

        const last4 = rawDigits.slice(-4);
        if (!last4 || last4.length < 4) return '';

        const isValid = (d) => typeof d === 'string' && d.length === 12 && d.endsWith(last4) && !/^0{12}$/.test(d);

        // 0. Window in-memory check (25 min TTL)
        if (window.__cm_last_aadhaar && (Date.now() - (window.__cm_last_aadhaar_at || 0) < 25 * 60 * 1000) && isValid(window.__cm_last_aadhaar)) {
            return window.__cm_last_aadhaar;
        }

        try {
            // 1. Direct last4 key match from sessionStorage or localStorage (25 min TTL)
            const stored = sessionStorage.getItem('cm_aadhaar_' + last4) || localStorage.getItem('cm_aadhaar_' + last4);
            if (stored) {
                const parsed = JSON.parse(stored);
                if (parsed.fullAadhaar && (!parsed.time || Date.now() - parsed.time < 25 * 60 * 1000) && isValid(parsed.fullAadhaar)) {
                    return parsed.fullAadhaar;
                }
            }
            // 2. Last typed in session / localStorage within last 25 minutes
            const lastTyped = sessionStorage.getItem('cm_last_typed_aadhaar') || localStorage.getItem('cm_last_typed_aadhaar');
            if (lastTyped) {
                const parsed = JSON.parse(lastTyped);
                if (parsed.last4 === last4 && (Date.now() - parsed.time < 25 * 60 * 1000) && isValid(parsed.fullAadhaar)) {
                    return parsed.fullAadhaar;
                }
            }
        } catch (_) {}

        // 3. Check active inputs currently in DOM (Digipay Single Page App & masked controls)
        try {
            const inputs = document.querySelectorAll('input');
            for (const inp of inputs) {
                // Check dataset / in-memory buffer
                const buf = inp._cm_aadhaar_buf || inp.dataset?.cmFullAadhaar || inp._cm_full_aadhaar;
                if (buf && isValid(buf)) return buf;

                // Check Angular reflection or custom data attributes
                const ng = inp.getAttribute('ng-reflect-model') || inp['ng-reflect-model'] || inp.getAttribute('data-value') || inp.getAttribute('data-raw');
                if (ng) {
                    const ngDigits = String(ng).replace(/\D/g, '');
                    if (isValid(ngDigits)) return ngDigits;
                }

                // Check value directly
                const d = (inp.value || '').replace(/\D/g, '');
                if (isValid(d)) return d;
            }
        } catch (_) {}

        return '';
    }

    function extractTime(raw) {
        if (!raw) return '';
        const m = String(raw).match(/(\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM|am|pm)?)/i);
        return m ? m[1].trim() : '';
    }

    function normalizeDate(raw) {
        if (!raw) return new Date().toISOString().split('T')[0];
        const s = String(raw).trim();
        const monthMap = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };

        // Format 1: Month DD, YYYY (e.g. November 04, 2026 or Nov 4, 2026)
        const mdy = s.match(/([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})/i);
        if (mdy) {
            const mKey = mdy[1].substring(0, 3).toLowerCase();
            const month = monthMap[mKey] || '01';
            const day = mdy[2].padStart(2, '0');
            const year = mdy[3];
            return `${year}-${month}-${day}`;
        }

        // Format 2: DD/MM/YYYY or DD-MM-YYYY
        const dmy = s.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{4})/);
        if (dmy) {
            return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
        }

        // Format 3: DD Month YYYY (e.g. 04 Nov 2026)
        const namedMatch = s.match(/(\d{1,2})[\s\-\/]([A-Za-z]{3,9})[\s\-\/](\d{4})/i);
        if (namedMatch) {
            const day = namedMatch[1].padStart(2, '0');
            const mKey = namedMatch[2].substring(0, 3).toLowerCase();
            const month = monthMap[mKey] || '01';
            const year = namedMatch[3];
            return `${year}-${month}-${day}`;
        }

        // Format 4: YYYY-MM-DD
        const ymd = s.match(/^(\d{4})[\/\-\.](\d{1,2})[\/\-\.](\d{1,2})/);
        if (ymd) {
            return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
        }

        return new Date().toISOString().split('T')[0];
    }

    // ========================================================================
    // 2B. CUSTOMER NAME CLEANER & ELECTRICITY COMMISSION CALCULATION
    // ========================================================================
    function cleanCustomerName(name) {
        if (!name) return '';
        let s = String(name).trim();
        // Remove prefixes like M/s., Shri, Smt, Sri, Mr., Mrs., Ms., Late, Doctor, Dr.
        s = s.replace(/^(?:M\/s\.?|M\/S\.?|Shri\.?|Smt\.?|Sri\.?|Mr\.?|Mrs\.?|Ms\.?|Late\.?|Doctor\.?|Dr\.?)\s*/i, '');
        s = s.replace(/^[:\-–—#=\s]+/, '').trim();
        s = s.replace(/\s+/g, ' ');
        // Auto-correct ALL CAPS / Uppercase to Title Case (e.g. "RAMESH KUMAR" -> "Ramesh Kumar")
        s = s.toLowerCase().replace(/(?:^|[\s\(\[\{\.\-\/])\p{L}/gu, m => m.toUpperCase());
        return s;
    }

    function calculateElectricityCommission(amount, isManual = false) {
        const amt = parseFloat(amount) || 0;
        if (amt <= 0) return 0;
        if (isManual) return parseFloat((amt * 0.005).toFixed(2));
        if (amt >= 200 && amt <= 2000) return 15.00;
        if (amt > 2000) return parseFloat((amt * 0.005).toFixed(2));
        return 0;
    }

    function parseUPPCLElectricity(rawText, doc) {
        let text = (rawText || (doc && doc.body ? doc.body.innerText : '') || '').replace(/\u00a0/g, ' ').replace(/\r/g, '\n');
        const result = {
            ReceiptNo: '',
            Discom: 'MVVNL',
            Division: '',
            SubDivision: '',
            ConsumerNumber: '',
            CustomerName: '',
            CustomerPhone: '',
            Address: '',
            BillNumber: '',
            BillDate: '',
            DueDate: '',
            TotalBillAmount: 0,
            PaidAmount: 0,
            RemainingBill: 0,
            Status: 'Delivered',
            PaymentType: 'Postpaid',
            PaymentDate: '',
            AgencyName: 'CSC',
            OperatorName: '',
            CustomerCharge: 10,
            CommissionEarned: 0,
            NetProfit: 0,
            ServiceType: 'Bijli Bill / Electricity Service'
        };

        // 1. Receipt No
        const mReceipt = text.match(/(?:रसीद\s*संख्या|Receipt\s*(?:No|Number))[:\s\t]+([A-Za-z0-9]{8,35})/i) || text.match(/(EW\d{10,30})/i);
        if (mReceipt) result.ReceiptNo = (mReceipt[1] || mReceipt[0]).trim();

        // 2. Discom
        const mDiscom = text.match(/(?:डिस्कॉम|Discom)[:\s\t]+([A-Za-z0-9\s]{2,20})/i);
        if (mDiscom) result.Discom = mDiscom[1].trim();
        else if (/Madhyanchal/i.test(text)) result.Discom = 'MVVNL';
        else if (/Purvanchal/i.test(text)) result.Discom = 'PuVVNL';
        else if (/Paschimanchal/i.test(text)) result.Discom = 'PVVNL';
        else if (/Dakshinanchal/i.test(text)) result.Discom = 'DVVNL';

        // 3. Division
        const mDiv = text.match(/(?:डिवीजन|Division)[:\s\t]+([^\n\t\r]+?)(?=\t|सब-डिवीजन|Sub-Division|\n|$)/i);
        if (mDiv) result.Division = mDiv[1].replace(/[:\t]/g, '').trim();

        // 4. Sub-Division
        const mSubDiv = text.match(/(?:सब-डिवीजन|Sub-Division)[:\s\t]+([^\n\t\r]+?)(?=\t|\n|$)/i);
        if (mSubDiv) result.SubDivision = mSubDiv[1].replace(/[:\t]/g, '').trim();

        // 5. Consumer Number (खाता संख्या)
        const mCons = text.match(/(?:खाता\s*संख्या|Consumer\s*(?:No|Number|ID)|Account\s*No)[:\s\t]+(\d{8,16})/i);
        if (mCons) result.ConsumerNumber = mCons[1].trim();

        // 6. Consumer Name (उपभोक्ता का नाम)
        const mName = text.match(/(?:उपभोक्ता\s*का\s*नाम|Consumer\s*Name|Customer\s*Name)[:\s\t]+([^\n\t\r]+?)(?=\t|उपभोक्ता\s*का\s*पता|Address|\n|$)/i);
        if (mName) result.CustomerName = cleanCustomerName(mName[1]);

        // 7. Consumer Mobile (उपभोक्ता मोबाइल नंबर)
        const mMob = text.match(/(?:उपभोक्ता\s*मोबाइल\s*नंबर|मोबाइल\s*नंबर|Mobile\s*(?:No|Number)|Phone)[:\s\t]+(\d{10})/i);
        if (mMob) result.CustomerPhone = mMob[1].trim();

        // 8. Address (उपभोक्ता का पता)
        const mAddr = text.match(/(?:उपभोक्ता\s*का\s*पता|Consumer\s*Address|Address)[:\s\t]+([^\n\t\r]+?)(?=\t|उपभोक्ता\s*मोबाइल|\n|$)/i);
        if (mAddr) result.Address = mAddr[1].replace(/[:\t]/g, '').trim();

        // 9. Bill Number (बिल संख्या)
        const mBill = text.match(/(?:बिल\s*संख्या|Bill\s*(?:No|Number))[:\s\t]+(\d{8,20})/i);
        if (mBill) result.BillNumber = mBill[1].trim();

        // 10. Bill Date
        const mBDate = text.match(/(?:बिल\s*बनने\s*की\s*तिथि|Bill\s*Date)[:\s\t]+([\d\-\/\.]+)/i);
        if (mBDate) result.BillDate = mBDate[1].trim();

        // 11. Due Date
        const mDDate = text.match(/(?:भुगतान\s*की\s*अंतिम\s*तिथि|Due\s*Date)[:\s\t]+([\d\-\/\.]+)/i);
        if (mDDate) result.DueDate = mDDate[1].trim();

        // 12. Total Due Amount (कुल देय राशि)
        const mTotal = text.match(/(?:कुल\s*देय\s*राशि|Total\s*Due(?:\s*Amount)?)[:\s\t]+(?:₹|Rs\.?)?\s*([\d,]+(?:\.\d+)?)/i);
        if (mTotal) result.TotalBillAmount = cleanAmount(mTotal[1]) || 0;

        // 13. Paid Amount (प्राप्त धनराशि)
        const mPaid = text.match(/(?:प्राप्त\s*धनराशि(?:\s*\(अंकों\s*में\))?|Paid\s*Amount|Amount\s*Paid)[:\s\t]+(?:₹|Rs\.?)?\s*([\d,]+(?:\.\d+)?)/i);
        if (mPaid) result.PaidAmount = cleanAmount(mPaid[1]) || 0;

        // Remaining Bill Calculation
        if (result.TotalBillAmount > 0 && result.PaidAmount > 0) {
            result.RemainingBill = Math.max(0, parseFloat((result.TotalBillAmount - result.PaidAmount).toFixed(2)));
        }

        // Status
        const stMatch = text.match(/(?:लेन-देन\s*की\s*स्थिति|Transaction\s*Status|Status)[:\s\t]+([A-Za-z]+)/i);
        if (stMatch) result.Status = /^(?:SUCCESS|SUCCESSFUL|PAID|COMPLETED)$/i.test(stMatch[1].trim()) ? 'Delivered' : stMatch[1].trim();

        // Payment Date
        const pDateMatch = text.match(/(?:भुगतान\s*प्राप्त\s*तिथि|Payment\s*Date)[:\s\t]+([\d\-\/\.\s:]+)/i);
        if (pDateMatch) result.PaymentDate = normalizeDate(pDateMatch[1].trim());

        // Financial Commission & Profit
        result.CommissionEarned = calculateElectricityCommission(result.PaidAmount, false);
        result.NetProfit = parseFloat((result.CustomerCharge + result.CommissionEarned).toFixed(2));

        return result;
    }

    // ========================================================================
    // 3. UNIVERSAL DOM KEY-VALUE EXTRACTOR
    // ========================================================================
    function extractKeyValuePairsFromDOM() {
        const pairs = {};

        // Helper to record
        function record(k, v) {
            if (!k || !v) return;
            const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
            const cleanV = String(v).replace(/^[\s:\-–—#=]+/, '').trim();
            if (cleanK && cleanV && !pairs[cleanK]) {
                pairs[cleanK] = cleanV;
            }
        }

        function processCellColon(text) {
            if (!text) return false;
            const idx = text.indexOf(':');
            if (idx > 0) {
                const k = text.substring(0, idx).trim();
                const v = text.substring(idx + 1).trim();
                if (k && v) {
                    record(k, v);
                    return true;
                }
            }
            return false;
        }

        // 1. Scan HTML tables (td/th pairs)
        const tables = document.querySelectorAll('table');
        tables.forEach(table => {
            const rows = table.querySelectorAll('tr');
            rows.forEach(row => {
                const cells = row.querySelectorAll('th, td');
                let selfContained = false;
                cells.forEach(c => {
                    if (processCellColon(c.innerText)) selfContained = true;
                });
                if (selfContained) return;

                if (cells.length === 2) {
                    record(cells[0].innerText, cells[1].innerText);
                } else if (cells.length >= 4 && cells.length % 2 === 0) {
                    for (let i = 0; i < cells.length; i += 2) {
                        record(cells[i].innerText, cells[i + 1].innerText);
                    }
                }
            });
        });

        // 2. Scan Definition Lists (dt/dd pairs)
        const dts = document.querySelectorAll('dt');
        dts.forEach(dt => {
            const dd = dt.nextElementSibling;
            if (dd && dd.tagName === 'DD') {
                record(dt.innerText, dd.innerText);
            }
        });

        // 3. Scan Flex / Grid label-value rows
        const candidateRows = document.querySelectorAll('.row, .flex, .grid, .form-group, .receipt-row, .item, .data-row, .d-flex');
        candidateRows.forEach(row => {
            const labelEl = row.querySelector('.label, label, .field-label, .col-form-label, dt, th');
            const valEl = row.querySelector('.value, .val, .field-value, dd, td');
            if (labelEl && valEl) {
                record(labelEl.innerText, valEl.innerText);
            }
        });

        // 4. Scan Form Inputs with labels
        const inputs = document.querySelectorAll('input[type="text"], input[type="number"], input[readonly], select');
        inputs.forEach(inp => {
            let label = '';
            if (inp.id) {
                try {
                    const escapedId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
                        ? CSS.escape(inp.id)
                        : inp.id.replace(/([!"#$%&'()*+,.\/:;<=>?@[\\\]^`{|}~])/g, '\\$1');
                    const l = document.querySelector(`label[for="${escapedId}"]`);
                    if (l) label = l.innerText;
                } catch (_) { }
            }
            if (!label && inp.placeholder) label = inp.placeholder;
            if (!label && inp.name) label = inp.name;
            const val = inp.value;
            if (label && val) record(label, val);
        });

        return pairs;
    }

    // ========================================================================
    // 4. TEXT & DOM PARSERS (AEPS & CSC)
    // ========================================================================
    // ===== MULTI-CUSTOMER FORM MEMORY (In-Memory & Persistent Form Fill Memory) =====
    let FORM_MEM = { v: 2, activeId: null, records: [] };
    let formMemoryReady = true;
    const pendingFormPushes = [];
    const FORM_MEM_USED_SKIP = 30 * 60 * 1000; // 30 minutes
    const FORM_MEM_MAX_RECORDS = 15;

    function pruneFormStore(st) {
        const now = Date.now();
        const out = [];
        const records = (st && Array.isArray(st.records)) ? st.records : [];
        for (const r of records) {
            if (!r || !r.fields || Object.keys(r.fields).length === 0) continue;
            const ts = r.updatedAt || r.startedAt || 0;
            if (now - ts > 24 * 60 * 60 * 1000) continue;
            if (r.consumedAt && (now - r.consumedAt) > FORM_MEM_USED_SKIP) continue;
            out.push(r);
        }
        out.sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
        while (out.length > FORM_MEM_MAX_RECORDS) out.shift();
        return { v: 2, activeId: (st && st.activeId) || null, records: out };
    }

    function saveFormStore() {
        try {
            FORM_MEM = pruneFormStore(FORM_MEM);
            const serialized = JSON.stringify(FORM_MEM);
            try { sessionStorage.setItem('cm_csc_form_memory', serialized); } catch (_) {}
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                chrome.storage.local.set({ cash_bc_form_memory: serialized }, () => { });
            }
        } catch (e) { }
    }

    function initFormMemory() {
        try {
            // 1. Synchronously load from sessionStorage (fastest, same tab)
            const sess = sessionStorage.getItem('cm_csc_form_memory');
            if (sess) {
                const parsed = JSON.parse(sess);
                if (parsed && Array.isArray(parsed.records) && parsed.records.length) {
                    FORM_MEM = pruneFormStore(parsed);
                }
            }
        } catch (_) {}

        // 2. Load from chrome.storage.local (cross-tab / across page redirects)
        try {
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                chrome.storage.local.get(['cash_bc_form_memory'], (res) => {
                    if (res && res.cash_bc_form_memory) {
                        try {
                            const parsed = JSON.parse(res.cash_bc_form_memory);
                            if (parsed && Array.isArray(parsed.records) && parsed.records.length) {
                                const allRecs = [...FORM_MEM.records];
                                for (const pr of parsed.records) {
                                    if (!allRecs.some(r => r.id === pr.id)) {
                                        allRecs.push(pr);
                                    }
                                }
                                FORM_MEM = pruneFormStore({
                                    v: 2,
                                    activeId: parsed.activeId || FORM_MEM.activeId,
                                    records: allRecs
                                });
                            }
                        } catch (_) {}
                    }
                    formMemoryReady = true;
                    while (pendingFormPushes.length) {
                        const item = pendingFormPushes.shift();
                        pushFormMemory(item[0], item[1], item[2]);
                    }
                });
            }
        } catch (_) {}
    }
    initFormMemory();

    function pushFormMemory(key, value, extra) {
        if (!key || !value) return;
        if (!formMemoryReady) { pendingFormPushes.push([key, value, extra]); return; }
        const now = Date.now();
        try {
            FORM_MEM = pruneFormStore(FORM_MEM);
            const valStr = String(value).trim().slice(0, 120);
            if (!valStr) return;

            // Find existing unconsumed record matching mobile, aadhaar, ack, or fullName
            const findBy = (k, v) => {
                for (const r of FORM_MEM.records) {
                    if (r.consumedAt) continue;
                    const fv = r.fields && r.fields[k] && r.fields[k].value;
                    if (!fv) continue;
                    if (k === 'mobile') {
                        if (String(fv).replace(/\D/g, '').slice(-10) === String(v).replace(/\D/g, '').slice(-10)) return r;
                    } else if (k === 'aadhaar') {
                        if (String(fv).replace(/\D/g, '') === String(v).replace(/\D/g, '')) return r;
                    } else if (k === 'ack') {
                        if (String(fv).replace(/[^A-Za-z0-9]/g, '').toUpperCase() === String(v).replace(/[^A-Za-z0-9]/g, '').toUpperCase()) return r;
                    } else if (k === 'fullName') {
                        if (String(fv).toLowerCase().replace(/\s+/g, ' ').trim() === String(v).toLowerCase().replace(/\s+/g, ' ').trim()) return r;
                    }
                }
                return null;
            };

            if (key === 'mobile' || key === 'aadhaar' || key === 'ack' || key === 'fullName') {
                const match = findBy(key, valStr);
                if (match) {
                    FORM_MEM.activeId = match.id;
                    match.fields[key] = Object.assign({ value: valStr }, extra || {});
                    match.updatedAt = now;
                    saveFormStore();
                    return;
                }
            }

            let active = FORM_MEM.records.find(r => r.id === FORM_MEM.activeId);
            if (active && active.consumedAt) active = null;

            // Separate customers cleanly so data never mixes ("data mix na ho")
            let needNew = false;
            if (!active) {
                needNew = true;
            } else if (key === 'mobile') {
                const prev = active.fields && active.fields.mobile && active.fields.mobile.value;
                if (prev && String(prev).replace(/\D/g, '').slice(-10) !== valStr.replace(/\D/g, '').slice(-10)) {
                    needNew = true; // Different mobile -> new customer
                }
            } else if (key === 'aadhaar') {
                const prev = active.fields && active.fields.aadhaar && active.fields.aadhaar.value;
                if (prev && String(prev).replace(/\D/g, '') !== valStr.replace(/\D/g, '')) {
                    needNew = true; // Different aadhaar -> new customer
                }
            } else if (key === 'fullName') {
                const prev = active.fields && active.fields.fullName && active.fields.fullName.value;
                if (prev) {
                    const P = String(prev).toLowerCase().replace(/\s+/g, ' ').trim();
                    const V = valStr.toLowerCase().replace(/\s+/g, ' ').trim();
                    if (V !== P) {
                        const pFirst = P.split(' ')[0];
                        const vFirst = V.split(' ')[0];
                        // If first names are completely different and active customer already has phone or aadhaar
                        if (pFirst !== vFirst && (active.fields.mobile || active.fields.aadhaar)) {
                            needNew = true;
                        }
                    }
                }
            }

            if (needNew) {
                active = { id: 'r' + now + '_' + Math.floor(Math.random() * 900 + 100), startedAt: now, updatedAt: now, fields: {} };
                FORM_MEM.records.push(active);
                FORM_MEM.activeId = active.id;
            }

            active.fields[key] = Object.assign({ value: valStr }, extra || {});
            active.updatedAt = now;
            saveFormStore();
        } catch (e) { }
    }

    function selectFormRecord(data, isCSC = false) {
        const recs = pruneFormStore(FORM_MEM).records.filter(r => r.fields && Object.keys(r.fields).length && !r.consumedAt);
        if (!recs.length) return null;

        const normMob = String(data.Mobile || data.CustomerPhone || '').replace(/\D/g, '');
        const normAadh = String(data.Aadhaar || data.CustomerAadhaar || '').replace(/\D/g, '');
        const normAck = String(data.AckNumber || data.RRN_UTR || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
        const normName = String(data.ApplicantName || data.CustomerName || '').toLowerCase().trim();

        // 1. Direct identity matches
        for (const r of recs) {
            const m = r.fields.mobile && (r.fields.mobile.value || r.fields.mobile);
            if (normMob && m && String(m).replace(/\D/g, '').slice(-10) === normMob.slice(-10)) return r;
            const a = r.fields.aadhaar && (r.fields.aadhaar.value || r.fields.aadhaar);
            if (normAadh && a && String(a).replace(/\D/g, '') === normAadh) return r;
            const ack = r.fields.ack && (r.fields.ack.value || r.fields.ack);
            if (normAck && ack && String(ack).replace(/[^A-Za-z0-9]/g, '').toUpperCase() === normAck) return r;
            const n = r.fields.fullName && (r.fields.fullName.value || r.fields.fullName);
            if (normName && n && (String(n).toLowerCase().trim() === normName || normName.includes(String(n).toLowerCase().trim()))) return r;
        }

        // 2. For CSC form fill only: within a 5-minute active window fallback to active record
        if (isCSC) {
            const sorted = recs.slice().sort((x, y) => (y.updatedAt || 0) - (x.updatedAt || 0));
            if (sorted.length && (Date.now() - (sorted[0].updatedAt || 0) < 5 * 60 * 1000)) {
                return sorted[0];
            }
        }

        // In AEPS: Strict identity match only! Never inject another customer's data!
        return null;
    }

    function consumeFormRecord(rec) {
        if (rec) {
            rec.consumedAt = Date.now();
            saveFormStore();
        }
    }

    function resetFormMemory() {
        FORM_MEM.activeId = null;
        FORM_MEM.records = [];
        saveFormStore();
    }

    function parseAEPS(rawText, domPairs = {}) {
        const text = (rawText || document.body.innerText || '').replace(/\r/g, '\n');

        const result = {
            ServiceType: 'Cash Withdrawal',
            CustomerName: '',
            Mobile: '',
            Aadhaar: '',
            CustomerAadhaarLast4: '',
            BankName: '',
            AccountNumber: '',
            AccountBalance: null,
            RRN_UTR: '',
            TransactionID: '',
            BankRefNo: '',
            Amount: null,
            CustomerCharge: 0,
            CommissionEarned: 0,
            TransDate: new Date().toISOString().split('T')[0],
            TransTime: '',
            Status: 'Success',
            AgentID: '',
            AgentName: '',
            TerminalID: '',
            AuthorizeCode: '',
            PortalName: 'Digipay'
        };

        // 1. Service Type Detection
        let detectedServiceType = '';

        // 1.1 Check DOM pairs first for explicit transaction mode / type
        if (domPairs) {
            for (const [k, v] of Object.entries(domPairs)) {
                const cleanK = k.toLowerCase().trim();
                const cleanV = String(v).replace(/^[\s:\-–—#=]+/, '').trim().toLowerCase();
                if (/^(transaction mode|txn mode|mode|transaction type|txn type|service type|service)$/.test(cleanK)) {
                    if (/balance\s*enquir|bal\s*enq|be\b/.test(cleanV)) {
                        detectedServiceType = 'Balance Enquiry';
                        break;
                    } else if (/mini\s*statement|ms\b/.test(cleanV)) {
                        detectedServiceType = 'Mini Statement';
                        break;
                    } else if (/deposit|jama/.test(cleanV) && !/withdrawal|nikasi/.test(cleanV)) {
                        detectedServiceType = 'Cash Deposit';
                        break;
                    } else if (/withdrawal|nikasi|aadhaar\s*pay|cw/.test(cleanV)) {
                        detectedServiceType = 'Cash Withdrawal';
                        break;
                    } else if (/transfer|dmt|remittance|payout/.test(cleanV)) {
                        detectedServiceType = 'Money Transfer';
                        break;
                    }
                }
            }
        }

        // 1.2 Check specific field regex or prominent heading in text (NEVER check full page text for 'balance enquiry' as it exists in sidebar navigation)
        if (!detectedServiceType && text) {
            const typeMatch = text.match(/(?:Transaction\s*Mode|Txn\s*Mode|Transaction\s*Type|Service\s*Type|Txn\s*Type)\s*[:\-]\s*([^\n\r]+)/i);
            const specificHeading = text.match(/\b(AEPS_CASH_WITHDRAWAL|AEPS_CASH_DEPOSIT|AEPS_DEPOSIT|AEPS_WITHDRAWAL|BALANCE_ENQUIRY|MINI_STATEMENT)\b/i);
            const candidate = (typeMatch ? typeMatch[1] : (specificHeading ? specificHeading[1] : '')).toLowerCase();

            if (/balance[\s_]*enquir|bal[\s_]*enq/.test(candidate)) {
                detectedServiceType = 'Balance Enquiry';
            } else if (/mini[\s_]*statement/.test(candidate)) {
                detectedServiceType = 'Mini Statement';
            } else if (/deposit|jama/.test(candidate) && !/withdrawal|nikasi/.test(candidate)) {
                detectedServiceType = 'Cash Deposit';
            } else if (/withdrawal|nikasi|aadhaar\s*pay/.test(candidate)) {
                detectedServiceType = 'Cash Withdrawal';
            } else if (/transfer|dmt|remittance|payout/.test(candidate)) {
                detectedServiceType = 'Money Transfer';
            }
        }

        // 1.3 Fallback: check if text has deposit vs withdrawal
        if (!detectedServiceType) {
            if (/deposit|jama/i.test(text) && !/withdrawal|nikasi/i.test(text)) {
                detectedServiceType = 'Cash Deposit';
            } else {
                detectedServiceType = 'Cash Withdrawal';
            }
        }

        result.ServiceType = detectedServiceType;

        // 2. Check DOM pairs first for specific fields
        for (const [k, v] of Object.entries(domPairs)) {
            const cleanVal = String(v).replace(/^[\s:\-–—#=]+/, '').trim();
            // RRN & Bank Ref No & API Tid (Prioritize 11-14 digit numeric RRN / Tid)
            if (/^(rrn|bank ref no|bank ref|bank reference|utr|api tid|apitid|api txn id|api txnid|api ref)/.test(k) && !result.RRN_UTR) {
                const digits = cleanVal.replace(/\D/g, '');
                if (digits.length >= 11 && digits.length <= 14) {
                    result.RRN_UTR = digits;
                    result.BankRefNo = digits;
                } else {
                    result.RRN_UTR = cleanVal;
                }
            }
            if (/^(transaction id|txnid|gateway txn id|journal)/.test(k) && !result.TransactionID) {
                result.TransactionID = cleanVal;
            }
            if (/^(amount|txnamount|totalamount|principalamount|withdrawalamount)/.test(k) && result.Amount === null) {
                result.Amount = cleanAmount(cleanVal);
            }
            if (/balance|availbal|ledgerbal/.test(k) && result.AccountBalance === null) {
                result.AccountBalance = cleanAmount(cleanVal);
            }
            if (/^(aadhaar|uid|uidai|aadhar|customer id|cust id)/.test(k) && !result.Aadhaar) {
                result.Aadhaar = cleanAadhaar(cleanVal);
                result.CustomerAadhaarLast4 = extractAadhaarLast4(cleanVal);
            }
            if (/mobile|phone|contact/.test(k) && !result.Mobile) {
                result.Mobile = cleanPhone(cleanVal);
            }
            if (/^(customer name|cust name|account holder|card holder|beneficiary name)/.test(k) && !result.CustomerName) {
                const n = cleanVal;
                if (!/agent|operator|kiosk|retailer/i.test(k)) result.CustomerName = n;
            }
            if (/^(agent name|operator name|retailer name)/.test(k) && !result.AgentName) {
                result.AgentName = cleanVal;
            }
            if (/^(agent id|bc id|operator id)/.test(k) && !result.AgentID) {
                result.AgentID = cleanVal;
            }
            if (/^(terminal id|tid)/.test(k) && !result.TerminalID && !/api\s*tid/i.test(k)) {
                result.TerminalID = cleanVal;
            }
            if (/^(authorize code|auth code|approval code)/.test(k) && !result.AuthorizeCode) {
                result.AuthorizeCode = cleanVal;
            }
            if (/^(payment status|transaction status|status)/.test(k)) {
                const s = cleanVal.toUpperCase();
                if (/SUCCESS/.test(s)) result.Status = 'Success';
                else if (/FAIL/.test(s)) result.Status = 'Failed';
                else if (/PENDING/.test(s)) result.Status = 'Pending';
            }
            if (/bank|bankname|issuerbank/.test(k) && !result.BankName) {
                result.BankName = cleanVal;
            }
            if (/account|accno|accountnumber/.test(k) && !result.AccountNumber) {
                result.AccountNumber = cleanVal;
            }
            if (/date|datetime|txndate/.test(k)) {
                result.TransDate = normalizeDate(cleanVal);
                result.TransTime = extractTime(cleanVal);
            }
        }

        // 3. Fallback to Regex on Text for Status
        const statusMatch = text.match(/(?:Payment\s*Status|Transaction\s*Status|Txn\s*Status|Status)\s*[:\-]\s*([A-Za-z]+)/i);
        if (statusMatch) {
            const s = statusMatch[1].toUpperCase();
            if (/SUCCESS/.test(s)) result.Status = 'Success';
            else if (/FAIL/.test(s)) result.Status = 'Failed';
            else if (/PENDING/.test(s)) result.Status = 'Pending';
        }

        // 4. RRN, Bank Ref No, API Tid, Transaction ID
        if (!result.RRN_UTR) {
            const rrnMatch = text.match(/(?:\bRRN\b|\bBank\s*Ref(?:\.|erence)?\s*(?:No|Num|Number)?|\bAPI\s*Tid|\bAPI\s*Txn\s*ID|\bAPI\s*Ref)\s*[:\-#]*\s*(\d{11,14})/i);
            if (rrnMatch) {
                result.RRN_UTR = rrnMatch[1].trim();
                result.BankRefNo = rrnMatch[1].trim();
            }
        }
        if (!result.BankRefNo) {
            const bankRefMatch = text.match(/(?:Bank\s*Ref(?:\.|erence)?(?:\s*(?:No|Num|Number|\.))*|API\s*Tid|API\s*Txn\s*ID)\s*[:\-#]*\s*([A-Za-z0-9]+)/i);
            if (bankRefMatch) {
                result.BankRefNo = bankRefMatch[1].trim();
                if (!result.RRN_UTR) result.RRN_UTR = result.BankRefNo;
            }
        }
        if (!result.TransactionID) {
            const txnIdMatch = text.match(/(?:Transaction\s*ID|Txn\s*ID)\s*[:\-#]*\s*([A-Za-z0-9]{10,45})/i);
            if (txnIdMatch) {
                result.TransactionID = txnIdMatch[1].trim();
            }
        }
        if (!result.RRN_UTR) {
            const genRrn = text.match(/(?:RRN|UTR|STAN|API\s*Tid)[:\s\-\#]*([A-Za-z0-9]{8,22})/i);
            if (genRrn) {
                result.RRN_UTR = genRrn[1].trim();
            } else if (result.TransactionID) {
                result.RRN_UTR = result.TransactionID;
            }
        }

        // 5. Amount Extraction
        if (result.Amount === null) {
            const amtMatch = text.match(/(?:Amount|Txn\s*Amount|Withdrawal\s*Amount|Total\s*Amount)\s*[:\-]\s*[₹Rs\.\s]*([\d,]+(?:\.\d{1,2})?)/i);
            if (amtMatch) {
                result.Amount = cleanAmount(amtMatch[1]);
            } else {
                const amtPatterns = [
                    /(?:Txn|Transaction|Withdrawal|Transfer|Deposit)\s*Amount[:\s\-₹Rs\.]*([\d,]+\.?\d{0,2})/i,
                    /(?:Amount|Total\s*Amount)[:\s\-₹Rs\.]*([\d,]+\.?\d{0,2})/i,
                    /(?:₹|Rs\.?)\s*([\d,]+\.?\d{0,2})\s*(?:debited|credited|withdrawn|successful)/i
                ];
                for (const pat of amtPatterns) {
                    const m = text.match(pat);
                    if (m) {
                        const amt = cleanAmount(m[1]);
                        if (amt !== null && amt > 0) {
                            result.Amount = amt;
                            break;
                        }
                    }
                }
            }
        }

        // 6. Account Balance
        if (result.AccountBalance === null) {
            const balMatch = text.match(/(?:Balance|Available\s*Balance|Ledger\s*Balance|Acc(?:\.|ount)?\s*Bal(?:ance)?)\s*[:\-]\s*[₹Rs\.\s]*([\d,]+(?:\.\d{1,2})?)/i) ||
                             text.match(/(?:Available\s*Balance|Ledger\s*Balance|Acc(?:\.|ount)?\s*Bal(?:ance)?|Bal(?:ance)?)[:\s\-₹Rs\.]*([\d,]+\.?\d{0,2})/i);
            if (balMatch) result.AccountBalance = cleanAmount(balMatch[1]);
        }

        // 7. Aadhaar / Customer ID
        if (!result.Aadhaar) {
            const custIdMatch = text.match(/(?:Customer\s*ID|Aadhaar(?:\s*(?:No|Num|Number))?|UID|UIDAI|Aadhar(?:\s*(?:No|Num|Number))?)\s*[:\-]\s*([xX\*\d\s\-]{8,20})/i);
            if (custIdMatch) {
                result.Aadhaar = cleanAadhaar(custIdMatch[1]);
                result.CustomerAadhaarLast4 = extractAadhaarLast4(custIdMatch[1]);
            } else {
                const aadhMatch = text.match(/(?:Aadhaar|UID|UIDAI|Aadhar)(?:\s*(?:No|Num|Number))?[:\s\-\#]*([xX\*\d\s\-]{12,19})/i) ||
                                  text.match(/([xX\*]{4}[\s\-]?[xX\*]{4}[\s\-]?\d{4})/i) ||
                                  text.match(/([xX\*]{4,8}[\s\-]?\d{4})/i);
                if (aadhMatch) {
                    result.Aadhaar = cleanAadhaar(aadhMatch[1]);
                    result.CustomerAadhaarLast4 = extractAadhaarLast4(aadhMatch[1]);
                }
            }
        }

        // 7.1. Resolve full 12-digit Aadhaar from live session memory / inputs
        const fullAadhaarCandidate = resolveFullAadhaarFromSession(result.CustomerAadhaarLast4 || result.Aadhaar);
        if (fullAadhaarCandidate && fullAadhaarCandidate.length === 12) {
            result.Aadhaar = fullAadhaarCandidate;
            result.CustomerAadhaar = fullAadhaarCandidate;
            result.CustomerAadhaarLast4 = fullAadhaarCandidate.slice(-4);
        }

        // 8. Mobile Number
        if (!result.Mobile) {
            const mobMatch = text.match(/(?:Mobile|Phone|Contact|Cust(?:omer)?\s*Mobile)(?:\s*(?:No|Num|Number))?[:\s\-#]*(\+?91[\-\s]?)?([6-9]\d{9})/i) ||
                             text.match(/(?:^|[^\d])([6-9]\d{9})(?:[^\d]|$)/);
            if (mobMatch) result.Mobile = cleanPhone(mobMatch[2] || mobMatch[1]);
        }

        // 9. Date & Time
        const dateMatch = text.match(/(?:Date(?:\s*(?:&|and)?\s*Time)?|Txn\s*Date)\s*[:\-]\s*([^\n\r]+)/i);
        if (dateMatch) {
            result.TransDate = normalizeDate(dateMatch[1]);
            result.TransTime = extractTime(dateMatch[1]);
        }

        // 10. Agent Details & Authorize Code
        if (!result.AgentID) {
            const agentIdMatch = text.match(/Agent\s*ID\s*[:\-]\s*([A-Za-z0-9]+)/i);
            if (agentIdMatch) result.AgentID = agentIdMatch[1].trim();
        }
        if (!result.AgentName) {
            const agentNameMatch = text.match(/Agent\s*Name\s*[:\-]\s*([^\n\r]+)/i);
            if (agentNameMatch) result.AgentName = agentNameMatch[1].trim();
        }
        if (!result.TerminalID) {
            const terminalMatch = text.match(/Terminal\s*ID\s*[:\-]\s*([A-Za-z0-9]+)/i);
            if (terminalMatch) result.TerminalID = terminalMatch[1].trim();
        }
        if (!result.AuthorizeCode) {
            const authCodeMatch = text.match(/Authorize\s*Code\s*[:\-]\s*([A-Za-z0-9]+)/i);
            if (authCodeMatch) result.AuthorizeCode = authCodeMatch[1].trim();
        }

        // 11. Customer Name (Ensure Agent Name is NOT used as Customer Name)
        if (!result.CustomerName) {
            const nameMatch = text.match(/(?:Customer|Cust|Card\s*Holder|Acc(?:ount)?\s*Holder|Applicant|Beneficiary)\s*Name[:\s\-]+([A-Za-z\s\.]{3,35})(?:\n|$)/i);
            if (nameMatch) {
                const n = nameMatch[1].trim();
                if (!/^(null|undefined|na|n\/a)$/i.test(n) && n !== result.AgentName) {
                    result.CustomerName = n;
                }
            }
        }

        // 12. Bank Name
        if (!result.BankName) {
            const bankMatch = text.match(/(?:^|\n)\s*(?:Bank(?:\s*Name)?|Issuer\s*Bank)\s*[:\-]\s*([A-Za-z0-9\s\.\(\)\&]{3,40})(?:\n|$)/i);
            if (bankMatch) {
                const b = bankMatch[1].replace(/^[\s:\-–—#=]+/, '').trim();
                if (!/^(null|undefined|na|n\/a)$/i.test(b)) result.BankName = b;
            } else {
                const prominentBanks = [
                    'State Bank of India', 'Punjab National Bank', 'Bank of Baroda',
                    'Central Bank of India', 'Union Bank of India', 'Canara Bank',
                    'HDFC Bank', 'ICICI Bank', 'Axis Bank', 'Kotak Mahindra Bank',
                    'Indian Bank', 'Bank of India', 'Aryavart Bank', 'Baroda UP Bank',
                    'Prathama UP Gramin Bank', 'Airtel Payments Bank', 'Paytm Payments Bank',
                    'Fino Payments Bank', 'India Post Payments Bank', 'IndusInd Bank'
                ];
                for (const pb of prominentBanks) {
                    const rx = new RegExp('\\b' + pb.replace(/\s+/g, '\\s+') + '\\b', 'i');
                    if (rx.test(text)) {
                        result.BankName = pb;
                        break;
                    }
                }
            }
        }

        // 13. Account Number
        if (!result.AccountNumber) {
            const accMatch = text.match(/(?:Account|Acc|A\/c|Acct)(?:\s*(?:No|Num|Number))?[:\s\-]+([xX\*\d]{6,22})/i);
            if (accMatch) result.AccountNumber = accMatch[1].trim();
        }

        // 14. Portal Identification
        if (/Digipay\s*Lite/i.test(text)) {
            result.PortalName = 'Digipay Lite';
        } else if (/CSC\s*Technology|Unified\s*AEPS|API\s*Tid|AEPS_CASH_WITHDRAWAL|Startek\s*L1/i.test(text)) {
            result.PortalName = 'Digipay Lite';
        } else if (/CSC\s*E-Governance|CSC\s*Logo|Digipay|Indus\s*Bank|IndusInd/i.test(text)) {
            result.PortalName = 'Digipay';
        } else if (/State\s*Bank\s*of\s*India|Kiosk\s*Banking/i.test(text)) {
            result.PortalName = 'SBI Kiosk Banking';
        } else if (/Spice\s*Money/i.test(text)) {
            result.PortalName = 'Spice Money AEPS';
        } else if (/PayNearby/i.test(text)) {
            result.PortalName = 'PayNearby AEPS';
        }

        // 15. Financial Commission & Fee Defaults (AEPS Shulk Slab; Digipay Comm ONLY for Withdrawal/Deposit/AadhaarPay capped at Rs 11.92 for >= 3000)
        if (/^(Balance Enquiry|Mini Statement)$/i.test(result.ServiceType)) {
            result.CustomerCharge = 0;
            result.CommissionEarned = 0;
        } else if (result.Amount && result.Amount > 0) {
            result.CustomerCharge = Math.ceil(result.Amount / 1000) * 10;
            if (/^(Cash Withdrawal|Cash Deposit|Aadhaar Pay)$/i.test(result.ServiceType)) {
                if (result.Amount < 100) {
                    result.CommissionEarned = 0;
                } else if (result.Amount >= 3000) {
                    result.CommissionEarned = 11.92;
                } else {
                    const hundreds = Math.floor(result.Amount / 100);
                    result.CommissionEarned = Number((0.32 + (hundreds - 1) * 0.40).toFixed(2));
                }
            } else {
                result.CommissionEarned = 0;
            }
        }

        return result;
    }

    function parseCSC(rawText, domPairs = {}) {
        const text = (rawText || document.body.innerText || '').replace(/\r/g, '\n');

        const result = {
            ApplicantName: '',
            CustomerName: '',
            Mobile: '',
            CustomerPhone: '',
            Aadhaar: '',
            CustomerAadhaar: '',
            DateOfBirth: '',
            DOB: '',
            FatherName: '',
            AckNumber: '',
            RRN_UTR: '',
            PortalName: 'CSC Digital Seva',
            ServiceType: 'PAN Card (NSDL / UTI)',
            ApplyDate: new Date().toISOString().split('T')[0],
            ExpectedDate: '',
            GovtFee: 0,
            OperatorFee: 0,
            TotalFee: 0,
            PaidAmount: 0,
            Status: 'Pending'
        };

        // Service Type
        // Check UPPCL Electricity Bill Payment first
        const isUPPCL = Boolean(
            (typeof location !== 'undefined' && location.href && location.href.includes('ewallet.uppcl.org')) ||
            /uppcl|madhyanchal|purvanchal|paschimanchal|dakshinanchal|विद्युत\s*वितरण|भुगतान\s*पावती/i.test(text) ||
            (/रसीद\s*संख्या/i.test(text) && /डिस्कॉम|खाता\s*संख्या/i.test(text))
        );

        if (isUPPCL) {
            const uppcl = parseUPPCLElectricity(text, typeof document !== 'undefined' ? document : null);
            if (uppcl.ReceiptNo || uppcl.ConsumerNumber || uppcl.PaidAmount > 0) {
                result.ServiceType = 'Bijli Bill / Electricity Service';
                result.CustomerName = cleanCustomerName(uppcl.CustomerName);
                result.ApplicantName = cleanCustomerName(uppcl.CustomerName);
                result.Mobile = uppcl.CustomerPhone;
                result.CustomerPhone = uppcl.CustomerPhone;
                result.Address = uppcl.Address;
                result.AckNumber = uppcl.ReceiptNo;
                result.RRN_UTR = uppcl.ReceiptNo;
                result.PortalName = 'UPPCL eWallet (CSC)';
                result.GovtFee = uppcl.PaidAmount;
                result.OperatorFee = uppcl.CustomerCharge || 10;
                result.TotalFee = uppcl.PaidAmount + (uppcl.CustomerCharge || 10);
                result.PaidAmount = uppcl.PaidAmount + (uppcl.CustomerCharge || 10);
                result.Amount = result.TotalFee;
                result.Status = uppcl.Status || 'Delivered';
                result.ExpectedDate = new Date().toISOString().split('T')[0];
                result.ApplyDate = new Date().toISOString().split('T')[0];
                result.Aadhaar = '';
                result.CustomerAadhaar = '';
                result.ConsumerNumber = uppcl.ConsumerNumber;
                result.BillNumber = uppcl.BillNumber;
                result.Discom = uppcl.Discom;
                result.Division = uppcl.Division;
                result.SubDivision = uppcl.SubDivision;
                result.TotalBillAmount = uppcl.TotalBillAmount;
                result.RemainingBill = uppcl.RemainingBill;
                result.CustomerCharge = uppcl.CustomerCharge || 10;
                result.CommissionEarned = uppcl.CommissionEarned || 0;
                result.NetProfit = uppcl.NetProfit || 0;
                result.ElectricityData = uppcl;
                result.StatusRemarks = JSON.stringify(uppcl);
                return result;
            }
        }

        if (/pan\s*card|nsdl|utiitsl/i.test(text)) {
            result.ServiceType = 'PAN Card (NSDL / UTI)';
            result.GovtFee = 107;
            result.OperatorFee = 50;
        } else if (/income\s*cert|aay\s*praman/i.test(text)) {
            result.ServiceType = 'Income Certificate (आय प्रमाण पत्र)';
            result.GovtFee = 15;
            result.OperatorFee = 35;
        } else if (/caste\s*cert|jati\s*praman/i.test(text)) {
            result.ServiceType = 'Caste Certificate (जाति प्रमाण पत्र)';
            result.GovtFee = 15;
            result.OperatorFee = 35;
        } else if (/domicile|nivas\s*praman/i.test(text)) {
            result.ServiceType = 'Domicile Certificate (निवास प्रमाण पत्र)';
            result.GovtFee = 15;
            result.OperatorFee = 35;
        } else if (/ration\s*card/i.test(text)) {
            result.ServiceType = 'Ration Card Online Apply';
            result.GovtFee = 50;
            result.OperatorFee = 50;
        } else if (/electricity|bijli\s*bill/i.test(text)) {
            result.ServiceType = 'Bijli Bill / Electricity Service';
        } else if (/pm\s*kisan/i.test(text)) {
            result.ServiceType = 'PM Kisan eKYC / Registration';
        }
        result.TotalFee = (result.GovtFee || 0) + (result.OperatorFee || 0);
        result.PaidAmount = result.TotalFee;
        result.Amount = result.TotalFee;

        // DOM pairs check
        for (const [k, v] of Object.entries(domPairs)) {
            const cleanVal = String(v).replace(/^[\s:\-–—#=]+/, '').trim();
            if (/ack|token|application|reference/.test(k) && !result.AckNumber) {
                result.AckNumber = cleanVal.replace(/[^A-Za-z0-9]/g, '');
                result.RRN_UTR = result.AckNumber;
            }
            if (/applicant|citizen|customername/.test(k) && !result.ApplicantName) {
                result.ApplicantName = cleanVal;
                result.CustomerName = result.ApplicantName;
            }
            if (/mobile|phone|contact/.test(k) && !result.Mobile) {
                result.Mobile = cleanPhone(cleanVal);
                result.CustomerPhone = result.Mobile;
            }
            if (/aadhaar|uid/.test(k) && !result.Aadhaar) {
                result.Aadhaar = cleanAadhaar(cleanVal);
                result.CustomerAadhaar = result.Aadhaar;
            }
            if (/totalfee|amountpaid|fee/.test(k)) {
                const amt = cleanAmount(cleanVal);
                if (amt) {
                    result.TotalFee = amt;
                    result.PaidAmount = amt;
                }
            }
            if (/dob|birth|janm|जन्म|तिथि/.test(k) && !result.DateOfBirth) {
                const d = normalizeDate(cleanVal);
                if (d) {
                    result.DateOfBirth = d;
                    result.DOB = d;
                }
            }
            if (/father|husband|pita|pati|पिता|पति/.test(k) && !result.FatherName) {
                result.FatherName = cleanVal;
            }
        }

        // Regex Fallback
        if (!result.AckNumber) {
            const ackMatch = text.match(/(?:^|\n)\s*(?:Ack(?:nowledg[e]?ment)?|Token|Application|Reference|Ref)\s*(?:No|Num|Number|ID)?\s*[:\-#]\s*([A-Za-z0-9]{6,30})/i);
            if (ackMatch) {
                result.AckNumber = ackMatch[1].trim();
                result.RRN_UTR = result.AckNumber;
            }
        }

        if (!result.ApplicantName) {
            const nameMatch = text.match(/(?:Applicant|Customer|Citizen|Beneficiary|Candidate)\s*Name[:\s\-]+([A-Za-z\s\.]{3,35})(?:\n|$)/i) ||
                              text.match(/(?:Name\s*of\s*Applicant)[:\s\-]+([A-Za-z\s\.]{3,35})(?:\n|$)/i);
            if (nameMatch) {
                result.ApplicantName = nameMatch[1].trim();
                result.CustomerName = result.ApplicantName;
            }
        }

        if (!result.Mobile) {
            const mobMatch = text.match(/(?:Mobile|Phone|Contact)(?:\s*(?:No|Num|Number))?[:\s\-#]*(\+?91[\-\s]?)?([6-9]\d{9})/i) ||
                             text.match(/(?:^|[^\d])([6-9]\d{9})(?:[^\d]|$)/);
            if (mobMatch) {
                result.Mobile = cleanPhone(mobMatch[2] || mobMatch[1]);
                result.CustomerPhone = result.Mobile;
            }
        }

        if (!result.Aadhaar) {
            const aadhMatch = text.match(/(?:Aadhaar|UID|UIDAI)[:\s\-\#]*([xX\*\d\s]{12,19})/i) ||
                              text.match(/([xX\*]{4,8}[\s\-]?\d{4})/i);
            if (aadhMatch) {
                result.Aadhaar = cleanAadhaar(aadhMatch[1]);
                result.CustomerAadhaar = result.Aadhaar;
            }
        }

        if (!result.DateOfBirth) {
            const dobMatch = text.match(/(?:Date\s*of\s*Birth|DOB|Birth\s*Date|Janm\s*Tithi|जन्म\s*तिथि)\s*[:\-#]\s*([^\n\r]+)/i);
            if (dobMatch) {
                const d = normalizeDate(dobMatch[1]);
                if (d) {
                    result.DateOfBirth = d;
                    result.DOB = d;
                }
            }
        }

        if (!result.FatherName) {
            const fMatch = text.match(/(?:Father(?:\'s)?|Husband(?:\'s)?)\s*Name[:\s\-]+([A-Za-z\s\.]{3,35})(?:\n|$)/i);
            if (fMatch) {
                result.FatherName = fMatch[1].trim();
            }
        }

        // Resolve full 12-digit Aadhaar from live session memory / inputs
        const cscFullAadhaar = resolveFullAadhaarFromSession(result.Aadhaar);
        if (cscFullAadhaar && cscFullAadhaar.length === 12) {
            result.Aadhaar = cscFullAadhaar;
            result.CustomerAadhaar = cscFullAadhaar;
        }

        return result;
    }

    // ========================================================================
    // 5. AUTO-DETECT CURRENT PAGE TYPE & GRAB DATA
    // ========================================================================
    function detectPageType() {
        const url = location.href.toLowerCase();
        const text = (document.body.innerText || '').toLowerCase();

        // 1. AEPS Detection (ALWAYS takes precedence)
        // Receipts from Digipay, Digipay Lite, SBI Kiosk, Spice Money, PayNearby, IndusInd, etc.
        const isAEPS = (
            text.includes('aeps') ||
            text.includes('cash withdrawal') ||
            text.includes('cash nikasi') ||
            text.includes('balance enquiry') ||
            text.includes('mini statement') ||
            text.includes('aadhaar pay') ||
            text.includes('api tid') ||
            text.includes('bank ref no') ||
            text.includes('bank reference') ||
            text.includes('rrn') ||
            text.includes('digipay') ||
            url.includes('digipay') ||
            url.includes('technology.csccloud.in') ||
            text.includes('terminal id') ||
            text.includes('sbi kiosk') ||
            text.includes('spice money') ||
            text.includes('paynearby') ||
            text.includes('available balance')
        );

        if (isAEPS) return 'AEPS';

        // 2. Bill & EMI Payments (Electricity, Loan EMIs, Phone Kist, Fastag)
        const isBillPay = (
            url.includes('ewallet.uppcl.org') ||
            url.includes('uppcl.org') ||
            text.includes('madhyanchal vidyut') ||
            text.includes('purvanchal vidyut') ||
            text.includes('paschimanchal vidyut') ||
            text.includes('dakshinanchal vidyut') ||
            (text.includes('रसीद संख्या') && (text.includes('डिस्कॉम') || text.includes('खाता संख्या'))) ||
            text.includes('उपभोक्ता का नाम') ||
            text.includes('bajaj finance') ||
            text.includes('loan emi') ||
            text.includes('mobile kist') ||
            text.includes('phone kist')
        );

        if (isBillPay) return 'BILL_PAYMENT';

        // 3. CSC Citizen Service Portals (PAN, Aay, Niwas, Jati, Ration)
        const isCSC = (
            url.includes('edistrict') ||
            url.includes('utiitsl') ||
            url.includes('nsdl') ||
            url.includes('digitalseva') ||
            url.includes('csc.gov.in') ||
            text.includes('acknowledgement slip') ||
            text.includes('praman patra') ||
            text.includes('applicant name') ||
            text.includes('application form') ||
            text.includes('pan card') ||
            text.includes('income certificate') ||
            text.includes('caste certificate') ||
            text.includes('domicile certificate') ||
            text.includes('ration card')
        );

        return isCSC ? 'CSC' : 'AEPS';
    }

    function buildBillDataFromUppcl(uppcl) {
        return {
            BillCategory: 'Electricity',
            ProviderName: uppcl.Discom ? `UPPCL (${uppcl.Discom})` : 'UPPCL (MVVNL)',
            ConsumerNumber: uppcl.ConsumerNumber,
            BillNumber: uppcl.BillNumber,
            BillDate: uppcl.BillDate,
            DueDate: uppcl.DueDate,
            CustomerName: cleanCustomerName(uppcl.CustomerName),
            CustomerPhone: (uppcl.CustomerPhone || '').replace(/\D/g, '').slice(-10),
            CustomerAadhaar: '',
            TotalBillAmount: uppcl.TotalBillAmount || uppcl.PaidAmount || 0,
            BillAmount: uppcl.PaidAmount || uppcl.TotalBillAmount || 0,
            CustomerCharge: uppcl.CustomerCharge || 10,
            TotalCollected: (uppcl.PaidAmount || uppcl.TotalBillAmount || 0) + (uppcl.CustomerCharge || 10),
            CommissionEarned: uppcl.CommissionEarned || 0,
            NetProfit: uppcl.NetProfit || 10,
            RemainingArrear: uppcl.RemainingBill || 0,
            PaymentMode: 'Cash',
            Status: 'Success',
            TxnReference: uppcl.ReceiptNo,
            ReceiptNo: uppcl.ReceiptNo,
            Discom: uppcl.Discom,
            Division: uppcl.Division,
            Notes: `Discom: ${uppcl.Discom || 'MVVNL'} | Div: ${uppcl.Division || ''}`
        };
    }

    function detectAndGrabData() {
        const pageType = detectPageType();
        const domPairs = extractKeyValuePairsFromDOM();
        const rawText = document.body.innerText || '';

        if (pageType === 'BILL_PAYMENT') {
            const uppcl = parseUPPCLElectricity(rawText, typeof document !== 'undefined' ? document : null);
            const billData = buildBillDataFromUppcl(uppcl);
            return {
                success: !!(uppcl.ReceiptNo || uppcl.ConsumerNumber || uppcl.PaidAmount),
                type: 'BILL_PAYMENT',
                data: billData,
                pageUrl: location.href
            };
        } else if (pageType === 'CSC') {
            const data = parseCSC(rawText, domPairs);
            const isElectricity = Boolean(data.ConsumerNumber || data.ElectricityData || (data.ServiceType && /Electricity|Bijli/i.test(data.ServiceType)));

            if (isElectricity) {
                const uppcl = data.ElectricityData || parseUPPCLElectricity(rawText, typeof document !== 'undefined' ? document : null);
                return {
                    success: !!(uppcl.ReceiptNo || uppcl.ConsumerNumber || uppcl.PaidAmount),
                    type: 'BILL_PAYMENT',
                    data: buildBillDataFromUppcl(uppcl),
                    pageUrl: location.href
                };
            }

            // Merge with in-memory & session customer data (ONLY for non-electricity services like PAN/Certificates)
            if (!isElectricity) {
                const memRec = selectFormRecord(data, true);
                if (memRec) {
                    const f = memRec.fields || {};
                    const name = f.fullName && (f.fullName.value || f.fullName);
                    const mobile = f.mobile && (f.mobile.value || f.mobile);
                    const aadh = f.aadhaar && (f.aadhaar.value || f.aadhaar);
                    const dob = f.dob && (f.dob.value || f.dob);
                    const father = f.fatherName && (f.fatherName.value || f.fatherName);
                    const ack = f.ack && (f.ack.value || f.ack);

                    if (name && (!data.ApplicantName || data.ApplicantName.length < 3)) {
                        data.ApplicantName = name;
                        data.CustomerName = name;
                    }
                    if (mobile && !data.Mobile) {
                        data.Mobile = mobile;
                        data.CustomerPhone = mobile;
                    }
                    if (aadh && !data.Aadhaar) {
                        data.Aadhaar = aadh;
                        data.CustomerAadhaar = aadh;
                    }
                    if (dob && (!data.DateOfBirth || !data.DOB)) {
                        data.DateOfBirth = dob;
                        data.DOB = dob;
                    }
                    if (father && !data.FatherName) {
                        data.FatherName = father;
                    }
                    if (ack && !data.AckNumber) {
                        data.AckNumber = ack;
                        data.RRN_UTR = ack;
                    }
                    consumeFormRecord(memRec);
                }

                // Also check full 12-digit Aadhaar from live session memory
                const cscFullAadhaar = resolveFullAadhaarFromSession(data.Aadhaar);
                if (cscFullAadhaar && cscFullAadhaar.length === 12) {
                    data.Aadhaar = cscFullAadhaar;
                    data.CustomerAadhaar = cscFullAadhaar;
                }
            } else {
                // Electricity receipt has NO Aadhaar - keep it empty
                data.Aadhaar = '';
                data.CustomerAadhaar = '';
            }

            return {
                success: !!(data.AckNumber || data.ApplicantName || data.Mobile || data.TotalFee),
                type: 'CSC',
                data: data,
                pageUrl: location.href
            };
        } else {
            const data = parseAEPS(rawText, domPairs);

            // AEPS: Strict identity match only! Never inject another customer's data!
            const memRec = selectFormRecord(data, false);
            if (memRec) {
                const f = memRec.fields || {};
                const memName = f.fullName && (f.fullName.value || f.fullName);
                const memMob = f.mobile && (f.mobile.value || f.mobile);
                if (memName && !data.CustomerName) data.CustomerName = memName;
                if (memMob && !data.Mobile) data.Mobile = memMob;
                consumeFormRecord(memRec);
            }

            return {
                success: !!(data.RRN_UTR || data.Amount || data.CustomerName || data.Mobile || data.BankName || data.ServiceType),
                type: 'AEPS',
                data: data,
                pageUrl: location.href
            };
        }
    }

    try { window.__CM_DETECT_AND_GRAB__ = detectAndGrabData; } catch (_) {}

    // ========================================================================
    // 6. IN-PAGE OVERLAY UI (Alt+Shift+C / Manual Mode)
    // ========================================================================
    let overlayEl = null;

    function createOrGetOverlay() {
        if (overlayEl) return overlayEl;

        overlayEl = document.createElement('div');
        overlayEl.id = 'cm-grabber-overlay';
        overlayEl.style.cssText = `
            position: fixed;
            top: 24px;
            right: 24px;
            width: 480px;
            max-width: calc(100vw - 48px);
            max-height: calc(100vh - 48px);
            background: #ffffff;
            color: #0f172a;
            border-radius: 18px;
            box-shadow: 0 25px 60px -15px rgba(0, 0, 0, 0.35), 0 0 0 1px rgba(0, 0, 0, 0.08);
            z-index: 2147483645;
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
            font-size: 13.5px;
            overflow-y: auto;
            display: none;
            flex-direction: column;
            animation: cmSlideIn 0.22s cubic-bezier(0.16, 1, 0.3, 1);
        `;

        // Inject Stylesheet animation
        if (!document.getElementById('cm-grabber-style')) {
            const style = document.createElement('style');
            style.id = 'cm-grabber-style';
            style.textContent = `
                @keyframes cmSlideIn {
                    from { opacity: 0; transform: translateY(-16px) scale(0.97); }
                    to { opacity: 1; transform: translateY(0) scale(1); }
                }
                #cm-grabber-overlay input, #cm-grabber-overlay select, #cm-grabber-overlay textarea {
                    box-sizing: border-box;
                    width: 100%;
                    padding: 8px 12px;
                    background: #f8fafc;
                    border: 1.5px solid #cbd5e1;
                    border-radius: 8px;
                    font-size: 13px;
                    color: #0f172a;
                    font-weight: 600;
                    outline: none;
                    transition: border-color 0.15s;
                }
                #cm-grabber-overlay input:focus, #cm-grabber-overlay select:focus, #cm-grabber-overlay textarea:focus {
                    border-color: #059669;
                    background: #fff;
                    box-shadow: 0 0 0 3px rgba(5, 150, 105, 0.15);
                }
                #cm-grabber-overlay label {
                    display: block;
                    font-size: 11px;
                    font-weight: 700;
                    text-transform: uppercase;
                    letter-spacing: 0.04em;
                    color: #475569;
                    margin-bottom: 4px;
                }
                .cm-pill-btn {
                    padding: 9px 16px;
                    border-radius: 9px;
                    font-size: 13px;
                    font-weight: 700;
                    border: none;
                    cursor: pointer;
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    gap: 6px;
                    transition: transform 0.1s, box-shadow 0.15s, opacity 0.15s;
                }
                .cm-pill-btn:hover {
                    transform: translateY(-1px);
                    box-shadow: 0 4px 12px rgba(0,0,0,0.12);
                }
                .cm-pill-btn:active {
                    transform: translateY(0);
                }
            `;
            document.head.appendChild(style);
        }

        document.body.appendChild(overlayEl);
        return overlayEl;
    }

    function escapeOverlayHtml(val) {
        if (val === null || val === undefined) return '';
        return String(val)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function renderOverlayContent(grabResult) {
        const overlay = createOrGetOverlay();
        const type = grabResult.type || 'AEPS';
        const d = grabResult.data || {};
        const e = escapeOverlayHtml;

        overlay.innerHTML = `
            <div style="background: linear-gradient(135deg, #065f46, #047857); color: #fff; padding: 14px 18px; border-radius: 18px 18px 0 0; display: flex; justify-content: space-between; align-items: center;">
                <div style="display: flex; align-items: center; gap: 9px;">
                    <span style="font-size: 20px;">⚡</span>
                    <div>
                        <div style="font-size: 14.5px; font-weight: 800; letter-spacing: -0.01em;">Cash Management BC Grabber</div>
                        <div style="font-size: 11.5px; opacity: 0.85; font-weight: 500;">Mode: ${type === 'BILL_PAYMENT' ? '⚡ Bill & EMI Pay Counter' : (type === 'CSC' ? 'CSC Seva Tracker' : 'AEPS Grahak Seva Counter')}</div>
                    </div>
                </div>
                <div style="display: flex; align-items: center; gap: 8px;">
                    <span style="background: rgba(255,255,255,0.22); color: #fff; font-size: 11px; font-weight: 800; padding: 3px 9px; border-radius: 20px;">
                        ${type === 'BILL_PAYMENT' ? '⚡ BILL PAY' : e(type)}
                    </span>
                    <button id="cm-overlay-close-btn" style="background: transparent; border: none; color: #fff; font-size: 18px; cursor: pointer; padding: 2px 6px; border-radius: 6px; line-height: 1;">✕</button>
                </div>
            </div>

            <div style="padding: 16px; display: flex; flex-direction: column; gap: 12px;">
                <div style="background: ${grabResult.success ? '#ecfdf5' : '#fef3c7'}; border: 1px solid ${grabResult.success ? '#a7f3d0' : '#fde68a'}; color: ${grabResult.success ? '#065f46' : '#92400e'}; padding: 9px 12px; border-radius: 10px; font-size: 12px; font-weight: 600; display: flex; align-items: center; gap: 8px;">
                    <span style="font-size: 15px;">${grabResult.success ? '✅' : '⚠️'}</span>
                    <span>${grabResult.success ? 'Page se receipt data safalta-purvak capture ho gaya!' : 'Page me receipt clear nahi mila. Aap text paste karke Re-Parse kar sakte hain.'}</span>
                </div>

                <!-- Form Fields -->
                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px;">
                    <div>
                        <label>${type === 'BILL_PAYMENT' ? 'Bill Category' : 'Service Type'}</label>
                        <select id="cm_f_service">
                            ${type === 'BILL_PAYMENT' ? `
                                <option value="Electricity" ${(d.BillCategory || 'Electricity') === 'Electricity' ? 'selected' : ''}>⚡ Electricity (Bijli Bill)</option>
                                <option value="Mobile Recharge" ${d.BillCategory === 'Mobile Recharge' ? 'selected' : ''}>Mobile Recharge</option>
                                <option value="DTH Recharge" ${d.BillCategory === 'DTH Recharge' ? 'selected' : ''}>DTH Recharge</option>
                                <option value="Gas" ${d.BillCategory === 'Gas' ? 'selected' : ''}>Gas Bill / Cylinder</option>
                                <option value="Water" ${d.BillCategory === 'Water' ? 'selected' : ''}>Water Bill</option>
                                <option value="EMI / Loan" ${d.BillCategory === 'EMI / Loan' ? 'selected' : ''}>EMI / Loan</option>
                                <option value="Fastag" ${d.BillCategory === 'Fastag' ? 'selected' : ''}>Fastag</option>
                                <option value="Broadband" ${d.BillCategory === 'Broadband' ? 'selected' : ''}>Broadband / Fiber</option>
                                <option value="Insurance" ${d.BillCategory === 'Insurance' ? 'selected' : ''}>Insurance</option>
                                <option value="Other" ${d.BillCategory === 'Other' ? 'selected' : ''}>Other</option>
                            ` : (type === 'CSC' ? `
                                <option value="PAN Card (NSDL / UTI)" ${d.ServiceType?.includes('PAN') ? 'selected' : ''}>PAN Card</option>
                                <option value="Income Certificate (आय प्रमाण पत्र)" ${d.ServiceType?.includes('Income') ? 'selected' : ''}>आय प्रमाण पत्र</option>
                                <option value="Caste Certificate (जाति प्रमाण पत्र)" ${d.ServiceType?.includes('Caste') ? 'selected' : ''}>जाति प्रमाण पत्र</option>
                                <option value="Domicile Certificate (निवास प्रमाण पत्र)" ${d.ServiceType?.includes('Domicile') ? 'selected' : ''}>निवास प्रमाण पत्र</option>
                                <option value="Ration Card Online Apply" ${d.ServiceType?.includes('Ration') ? 'selected' : ''}>राशन कार्ड</option>
                                <option value="Bijli Bill / Electricity Service" ${d.ServiceType?.includes('Electricity') || d.ServiceType?.includes('Bijli') ? 'selected' : ''}>⚡ बिजली बिल (Electricity)</option>
                            ` : `
                                <option value="Cash Withdrawal" ${d.ServiceType === 'Cash Withdrawal' ? 'selected' : ''}>Cash Withdrawal</option>
                                <option value="Cash Deposit" ${d.ServiceType === 'Cash Deposit' ? 'selected' : ''}>Cash Deposit</option>
                                <option value="Balance Enquiry" ${d.ServiceType === 'Balance Enquiry' ? 'selected' : ''}>Balance Enquiry</option>
                                <option value="Mini Statement" ${d.ServiceType === 'Mini Statement' ? 'selected' : ''}>Mini Statement</option>
                                <option value="Money Transfer" ${d.ServiceType === 'Money Transfer' ? 'selected' : ''}>Money Transfer</option>
                            `)}
                        </select>
                    </div>
                    <div>
                        <label>${type === 'BILL_PAYMENT' ? 'Bill Amount (₹)' : (type === 'CSC' ? 'Total Fee (₹)' : 'Amount (₹)')}</label>
                        <input type="number" id="cm_f_amount" value="${e(d.Amount || d.BillAmount || d.PaidAmount || d.TotalFee || d.TotalBillAmount || '')}" placeholder="₹ 0.00" />
                    </div>
                </div>

                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px;">
                    <div>
                        <label>Customer / Applicant Name</label>
                        <input type="text" id="cm_f_name" value="${e(d.CustomerName || d.ApplicantName || '')}" placeholder="Grahak ka naam" />
                    </div>
                    <div>
                        <label>Mobile Number (10 Digits)</label>
                        <input type="text" id="cm_f_mobile" value="${e(d.Mobile || d.CustomerPhone || '')}" placeholder="9876543210" maxlength="10" />
                    </div>
                </div>

                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px;">
                    <div>
                        <label>Aadhaar Number</label>
                        <input type="text" id="cm_f_aadhaar" value="${e(d.Aadhaar || d.CustomerAadhaar || '')}" placeholder="XXXX XXXX 1234" />
                    </div>
                    <div>
                        <label>${type === 'BILL_PAYMENT' ? 'Txn Ref / Receipt No' : (type === 'CSC' ? 'Ack / Token Number' : 'RRN / UTR Number')}</label>
                        <input type="text" id="cm_f_rrn" value="${e(d.RRN_UTR || d.AckNumber || d.TxnReference || d.ReceiptNo || '')}" placeholder="${type === 'BILL_PAYMENT' ? 'Receipt / Ref No' : '12 Digit RRN'}" />
                    </div>
                </div>

                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px;">
                    <div>
                        <label>${type === 'BILL_PAYMENT' ? 'Provider / Vibhag' : (type === 'CSC' ? 'Portal Name' : 'Bank Name')}</label>
                        <input type="text" id="cm_f_bank" value="${e(d.BankName || d.PortalName || d.ProviderName || '')}" placeholder="${type === 'BILL_PAYMENT' ? 'UPPCL (MVVNL)' : 'Bank ka naam'}" />
                    </div>
                    <div>
                        <label>${type === 'BILL_PAYMENT' ? 'Consumer / Khata No' : (type === 'CSC' ? 'Apply Date' : 'Account Balance (₹)')}</label>
                        <input type="${type === 'CSC' ? 'date' : (type === 'BILL_PAYMENT' ? 'text' : 'number')}" id="cm_f_extra" value="${type === 'BILL_PAYMENT' ? e(d.ConsumerNumber || '') : (type === 'CSC' ? e(d.ApplyDate || '') : e(d.AccountBalance || ''))}" placeholder="${type === 'BILL_PAYMENT' ? 'Consumer / Account No' : (type === 'CSC' ? '' : '₹ Balance')}" />
                    </div>
                </div>

                ${(d.ConsumerNumber || d.BillNumber || d.ServiceType?.includes('Electricity') || d.ServiceType?.includes('Bijli')) ? `
                    <div style="background: rgba(16, 185, 129, 0.08); border: 1.5px solid #10b981; border-radius: 10px; padding: 10px 12px; font-size: 12px; display: flex; flex-direction: column; gap: 6px;">
                        <div style="display: flex; justify-content: space-between; align-items: center; font-weight: 700; color: #047857;">
                            <span>⚡ UPPCL Bijli Bill Details (${e(d.Discom || 'MVVNL')})</span>
                            <span style="background: #10b981; color: #fff; font-size: 10px; padding: 2px 7px; border-radius: 12px;">Verified</span>
                        </div>
                        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 6px; font-size: 11.5px; color: #334155;">
                            <div><b>Khata No:</b> ${e(d.ConsumerNumber || '-')}</div>
                            <div><b>Bill No:</b> ${e(d.BillNumber || '-')}</div>
                            <div><b>Kul Bill:</b> ₹${e(d.TotalBillAmount || d.TotalFee || 0)}</div>
                            <div><b>Jama Kiya:</b> ₹${e(d.PaidAmount || d.BillAmount || d.Amount || 0)}</div>
                        </div>
                        <div style="display: flex; justify-content: space-between; align-items: center; background: #fff; border: 1px dashed #f59e0b; border-radius: 6px; padding: 6px 8px; margin-top: 4px;">
                            <span style="color: #b45309; font-weight: 700;">बकाया शेष (Remaining Bill):</span>
                            <span style="color: #b45309; font-weight: 800; font-size: 13px;">₹${e(d.RemainingArrear !== undefined ? d.RemainingArrear : (d.RemainingBill !== undefined ? d.RemainingBill : Math.max(0, (d.TotalBillAmount || 0) - (d.PaidAmount || d.BillAmount || 0))))}</span>
                        </div>
                        <div style="display: flex; justify-content: space-between; align-items: center; background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 6px; padding: 6px 8px;">
                            <span style="color: #065f46; font-size: 11px;">Shulk: <b>₹${e(d.CustomerCharge || 10)}</b> | Comm: <b>₹${e(d.CommissionEarned || 0)}</b></span>
                            <span style="color: #047857; font-weight: 800; font-size: 12px;">Munafa: ₹${e(d.NetProfit || 0)}</span>
                        </div>
                        <div style="display: flex; justify-content: space-between; align-items: center; background: #059669; color: #fff; border-radius: 6px; padding: 6px 8px; font-weight: 700;">
                            <span>Grahak Se Prapt Cash:</span>
                            <span style="font-size: 14px;">₹${(parseFloat(d.TotalCollected) || (parseFloat(d.PaidAmount || d.BillAmount || d.Amount || 0) + (parseFloat(d.CustomerCharge) || 10))).toLocaleString('en-IN')}</span>
                        </div>
                    </div>
                ` : ''}

                <!-- Raw Text Area for manual paste & re-parsing -->
                <div>
                    <label style="display: flex; justify-content: space-between;">
                        <span>Manual Paste Receipt Slip</span>
                        <a id="cm-reparse-link" href="#" style="color: #059669; font-size: 11px; text-decoration: none;">⚡ Re-Parse Text</a>
                    </label>
                    <textarea id="cm_raw_paste" rows="2" placeholder="Agar koi field miss ho gayi ho to yahan receipt copy-paste karein..." style="resize: vertical; font-size: 12px;"></textarea>
                </div>

                <!-- Actions -->
                <div style="display: flex; gap: 8px; margin-top: 6px;">
                    <button id="cm-btn-send-project" class="cm-pill-btn" style="flex: 2; background: linear-gradient(135deg, #059669, #047857); color: #fff; box-shadow: 0 4px 14px rgba(5,150,105,0.35);">
                        <span>🚀 Open in Project (Alt+C)</span>
                    </button>
                    <button id="cm-btn-direct-save" class="cm-pill-btn" style="flex: 1.3; background: #0284c7; color: #fff;">
                        <span>💾 Direct Save</span>
                    </button>
                    <button id="cm-btn-cancel" class="cm-pill-btn" style="background: #f1f5f9; color: #475569; border: 1px solid #cbd5e1;">
                        <span>Band</span>
                    </button>
                </div>
            </div>
        `;

        // Wire Event Listeners
        const closeBtn = overlay.querySelector('#cm-overlay-close-btn');
        const cancelBtn = overlay.querySelector('#cm-btn-cancel');
        if (closeBtn) closeBtn.onclick = hideOverlay;
        if (cancelBtn) cancelBtn.onclick = hideOverlay;

        // Re-Parse Link
        const reparseLink = overlay.querySelector('#cm-reparse-link');
        const pasteBox = overlay.querySelector('#cm_raw_paste');
        if (reparseLink && pasteBox) {
            reparseLink.onclick = (e) => {
                e.preventDefault();
                const raw = pasteBox.value;
                if (!raw) return;
                const newD = (type === 'BILL_PAYMENT')
                    ? buildBillDataFromUppcl(parseUPPCLElectricity(raw, null))
                    : ((type === 'CSC') ? parseCSC(raw, {}) : parseAEPS(raw, {}));
                renderOverlayContent({ success: true, type, data: newD });
            };
        }

        // Send to Project Tab
        const sendBtn = overlay.querySelector('#cm-btn-send-project');
        if (sendBtn) {
            sendBtn.onclick = () => {
                const currentData = collectDataFromOverlay(type, d);
                chrome.runtime.sendMessage({
                    action: 'OPEN_IN_PROJECT',
                    payload: {
                        type: type,
                        data: currentData,
                        pageUrl: location.href
                    }
                }, () => {
                    hideOverlay();
                });
            };
        }

        // Direct Save via PROXY_API
        const saveBtn = overlay.querySelector('#cm-btn-direct-save');
        if (saveBtn) {
            saveBtn.onclick = async () => {
                if (saveBtn.dataset.sealed === 'true') return;
                const currentData = collectDataFromOverlay(type, d);
                saveBtn.disabled = true;
                saveBtn.innerText = 'Saving...';

                try {
                    let endpoint = '/api/bc/transactions';
                    let body = {};

                    if (type === 'AEPS') {
                        endpoint = '/api/bc/transactions';
                        body = {
                            ServiceType: currentData.ServiceType,
                            CustomerName: currentData.CustomerName || 'Walk-in Customer',
                            CustomerPhone: currentData.Mobile,
                            CustomerAadhaarLast4: currentData.CustomerAadhaarLast4 || (currentData.Aadhaar ? currentData.Aadhaar.slice(-4) : ''),
                            AadhaarNumber: currentData.Aadhaar,
                            BankName: currentData.BankName || 'Indian Bank',
                            AccountNumber: currentData.AccountNumber,
                            AccountBalance: currentData.AccountBalance,
                            RRN_UTR: currentData.RRN_UTR,
                            Amount: currentData.Amount || 0,
                            CustomerCharge: currentData.CustomerCharge || 0,
                            CommissionEarned: currentData.CommissionEarned || 0,
                            Status: currentData.Status || 'Success',
                            Notes: `Portal: ${currentData.PortalName || 'Digipay'}${currentData.TransactionID ? ' | TxnID: ' + currentData.TransactionID : ''}${currentData.TerminalID ? ' | TID: ' + currentData.TerminalID : ''}${currentData.AuthorizeCode ? ' | Auth: ' + currentData.AuthorizeCode : ''}`.trim()
                        };
                    } else if (type === 'BILL_PAYMENT') {
                        endpoint = '/api/bill-payments';
                        body = {
                            BillCategory: currentData.BillCategory || 'Electricity',
                            ProviderName: currentData.ProviderName || 'UPPCL (MVVNL)',
                            ConsumerNumber: currentData.ConsumerNumber || currentData.AckNumber,
                            BillNumber: currentData.BillNumber || '',
                            CustomerName: cleanCustomerName(currentData.CustomerName || currentData.ApplicantName || 'Walk-in Customer'),
                            CustomerPhone: (currentData.CustomerPhone || currentData.Mobile || '').replace(/\D/g, '').slice(-10),
                            BillAmount: parseFloat(currentData.BillAmount || currentData.PaidAmount || currentData.TotalBillAmount || currentData.Amount || 0),
                            CustomerCharge: parseFloat(currentData.CustomerCharge || 10),
                            TotalCollected: parseFloat(currentData.TotalCollected || ((parseFloat(currentData.BillAmount || currentData.PaidAmount || currentData.Amount || 0)) + parseFloat(currentData.CustomerCharge || 10))),
                            CommissionEarned: parseFloat(currentData.CommissionEarned || 0),
                            RemainingArrear: parseFloat(currentData.RemainingArrear || currentData.RemainingBill || 0),
                            PaymentMode: 'Cash',
                            Status: 'Success',
                            TxnReference: currentData.TxnReference || currentData.ReceiptNo || currentData.AckNumber || currentData.RRN_UTR || '',
                            Notes: currentData.Notes || `Discom: ${currentData.Discom || 'MVVNL'}`
                        };
                    } else {
                        endpoint = '/api/csc/applications';
                        body = {
                            ApplicantName: cleanCustomerName(currentData.ApplicantName || currentData.CustomerName),
                            CustomerName: cleanCustomerName(currentData.CustomerName || currentData.ApplicantName),
                            CustomerPhone: currentData.Mobile,
                            CustomerAadhaar: currentData.Aadhaar,
                            AckNumber: currentData.AckNumber || currentData.RRN_UTR,
                            PortalName: currentData.PortalName || 'CSC Digital Seva',
                            ServiceType: currentData.ServiceType,
                            GovtFee: currentData.GovtFee || 0,
                            OperatorFee: currentData.OperatorFee || 0,
                            TotalFee: currentData.TotalFee || currentData.Amount || 0,
                            PaidAmount: currentData.PaidAmount || currentData.Amount || 0,
                            Status: currentData.Status || 'Pending',
                            ConsumerNumber: currentData.ConsumerNumber,
                            BillNumber: currentData.BillNumber,
                            Discom: currentData.Discom,
                            Division: currentData.Division,
                            SubDivision: currentData.SubDivision,
                            TotalBillAmount: currentData.TotalBillAmount,
                            RemainingBill: currentData.RemainingBill,
                            CustomerCharge: currentData.CustomerCharge,
                            CommissionEarned: currentData.CommissionEarned,
                            NetProfit: currentData.NetProfit,
                            StatusRemarks: currentData.StatusRemarks || (currentData.ElectricityData ? JSON.stringify(currentData.ElectricityData) : null)
                        };
                    }

                    chrome.runtime.sendMessage({
                        action: 'PROXY_API',
                        path: endpoint,
                        method: 'POST',
                        body: body
                    }, (res) => {
                        if (res && res.success) {
                            saveBtn.dataset.sealed = 'true';
                            saveBtn.disabled = true;
                            showOverlayToast('✅ Database me entry safalta-purvak save ho gayi!');
                            setTimeout(hideOverlay, 1400);
                        } else {
                            saveBtn.disabled = false;
                            showOverlayToast('❌ Error: ' + ((res && res.error) || 'Save failed'));
                            saveBtn.innerText = '💾 Direct Save';
                        }
                    });
                } catch (e) {
                    saveBtn.disabled = false;
                    saveBtn.innerText = '💾 Direct Save';
                    showOverlayToast('❌ Error: ' + e.message);
                }
            };
        }
    }

    function collectDataFromOverlay(type, originalData) {
        const service = document.getElementById('cm_f_service')?.value || originalData.ServiceType;
        const amount = cleanAmount(document.getElementById('cm_f_amount')?.value) || originalData.Amount || originalData.TotalFee;
        const name = document.getElementById('cm_f_name')?.value || originalData.CustomerName || originalData.ApplicantName;
        const mobile = cleanPhone(document.getElementById('cm_f_mobile')?.value) || originalData.Mobile;
        const aadhaar = cleanAadhaar(document.getElementById('cm_f_aadhaar')?.value) || originalData.Aadhaar;
        const rrn = String(document.getElementById('cm_f_rrn')?.value || originalData.RRN_UTR || originalData.AckNumber || '').replace(/^[\s:\-–—#=]+/, '').trim();
        const bank = String(document.getElementById('cm_f_bank')?.value || originalData.BankName || originalData.PortalName || '').replace(/^[\s:\-–—#=]+/, '').trim();
        const extraVal = document.getElementById('cm_f_extra')?.value;

        // Multi-Customer Form Memory: overlay me user ne fill kiya data memory me store karo (dummy mobile skip!)
        try {
            const cleanMobMem = String(mobile || '').replace(/\D/g, '').slice(-10);
            const isDummyMobMem = !cleanMobMem || cleanMobMem.length !== 10 || /^[0-5]/.test(cleanMobMem) || /^(\d)\1{9}$/.test(cleanMobMem) || /^\d{1,4}0{6,}$/.test(cleanMobMem) || /^94000000\d{2}$/.test(cleanMobMem) || /^99999999\d{2}$/.test(cleanMobMem) || ['1234567890','9876543210'].includes(cleanMobMem);
            if (name && name !== 'Walk-in Customer') pushFormMemory('fullName', String(name));
            if (!isDummyMobMem) pushFormMemory('mobile', cleanMobMem);
            if (type === 'CSC' && rrn) pushFormMemory('ack', String(rrn));
        } catch (e) { }

        if (type === 'BILL_PAYMENT') {
            const billAmt = cleanAmount(amount) || originalData.BillAmount || 0;
            const chargeAmt = parseFloat(originalData.CustomerCharge || 10) || 0;
            return {
                ...originalData,
                BillCategory: service || originalData.BillCategory || 'Electricity',
                ProviderName: bank || originalData.ProviderName || 'UPPCL (MVVNL)',
                ConsumerNumber: String(extraVal || originalData.ConsumerNumber || rrn || '').trim(),
                BillNumber: originalData.BillNumber || '',
                CustomerName: cleanCustomerName(name),
                CustomerPhone: cleanPhone(mobile) || cleanPhone(originalData.CustomerPhone),
                BillAmount: billAmt,
                CustomerCharge: chargeAmt,
                TotalCollected: billAmt + chargeAmt,
                CommissionEarned: originalData.CommissionEarned || 0,
                NetProfit: originalData.NetProfit || chargeAmt,
                RemainingArrear: originalData.RemainingArrear || 0,
                PaymentMode: 'Cash',
                Status: 'Success',
                TxnReference: rrn || originalData.TxnReference || originalData.ReceiptNo || '',
                Notes: originalData.Notes || `Discom: ${originalData.Discom || 'MVVNL'}`
            };
        } else if (type === 'CSC') {
            return {
                ...originalData,
                ServiceType: service,
                TotalFee: amount,
                PaidAmount: amount,
                ApplicantName: name,
                CustomerName: name,
                Mobile: mobile,
                CustomerPhone: mobile,
                Aadhaar: aadhaar,
                CustomerAadhaar: aadhaar,
                AckNumber: rrn,
                RRN_UTR: rrn,
                PortalName: bank,
                ApplyDate: extraVal || originalData.ApplyDate
            };
        } else {
            return {
                ...originalData,
                ServiceType: service,
                Amount: amount,
                CustomerName: name,
                Mobile: mobile,
                Aadhaar: aadhaar,
                CustomerAadhaarLast4: extractAadhaarLast4(aadhaar) || originalData.CustomerAadhaarLast4,
                RRN_UTR: rrn,
                BankName: bank,
                AccountBalance: cleanAmount(extraVal) || originalData.AccountBalance
            };
        }
    }

    function showOverlayToast(msg) {
        const overlay = createOrGetOverlay();
        const toast = document.createElement('div');
        toast.style.cssText = `
            position: absolute;
            bottom: 16px;
            left: 16px;
            right: 16px;
            background: #0f172a;
            color: #fff;
            padding: 10px 14px;
            border-radius: 10px;
            font-size: 13px;
            font-weight: 700;
            text-align: center;
            box-shadow: 0 10px 25px rgba(0,0,0,0.3);
            z-index: 99;
            animation: cmSlideIn 0.2s ease;
        `;
        toast.textContent = msg;
        overlay.appendChild(toast);
        setTimeout(() => toast.remove(), 2500);
    }

    function showOverlay() {
        const grabResult = detectAndGrabData();
        renderOverlayContent(grabResult);
        const el = createOrGetOverlay();
        el.style.display = 'flex';
    }

    function hideOverlay() {
        if (overlayEl) {
            overlayEl.style.display = 'none';
        }
    }

    function toggleOverlay() {
        if (overlayEl && overlayEl.style.display === 'flex') {
            hideOverlay();
        } else {
            showOverlay();
        }
    }

    // Keyboard ESC listener to close overlay
    window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && overlayEl && overlayEl.style.display === 'flex') {
            hideOverlay();
        }
    });

    // ========================================================================
    // 7. FLOATING QUICK-TRIGGER BADGE PERMANENTLY DISABLED (Extension Only Mode)
    // ========================================================================
    // Per user requirement, the floating badge is completely disabled on all pages.
    // The grabber works strictly via the Chrome extension trigger (Alt+C shortcut or toolbar icon).
    try {
        const existingBadge = document.getElementById('cm-grabber-float-badge');
        if (existingBadge) existingBadge.remove();
    } catch (_) {}

    // ========================================================================
    // 8. EXTENSION MESSAGE HANDLER
    // ========================================================================
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
        if (!request) return;

        if (request.action === 'GRAB_FOR_PROJECT') {
            const result = detectAndGrabData();
            sendResponse(result);
            return true;
        }

        if (request.action === 'TOGGLE_GRABBER') {
            toggleOverlay();
            sendResponse({ success: true, open: overlayEl && overlayEl.style.display === 'flex' });
            return true;
        }

        if (request.action === 'PING') {
            sendResponse({ success: true, loaded: true, url: location.href });
            return true;
        }

        return false;
    });

    // ========================================================================
    // 9. CSC AADHAAR PAC AUTO-SAVE + BEEP NOTIFICATION
    // ========================================================================
    (function initCscPacAutoCapture() {
        const SESSION_KEY = 'cm_saved_csc_pacs_v1';
        const inFlightPacs = new Set();

        function getSavedPacSet() {
            try {
                const raw = sessionStorage.getItem(SESSION_KEY);
                return new Set(raw ? JSON.parse(raw) : []);
            } catch (_) {
                return new Set();
            }
        }

        function markPacSaved(pacCode) {
            try {
                const s = getSavedPacSet();
                s.add(pacCode);
                sessionStorage.setItem(SESSION_KEY, JSON.stringify(Array.from(s)));
            } catch (_) { }
        }

        function playPacSuccessBeep() {
            try {
                const AudioCtx = window.AudioContext || window.webkitAudioContext;
                if (!AudioCtx) return;
                const ctx = new AudioCtx();
                if (ctx.state === 'suspended') {
                    ctx.resume().catch(() => { });
                }
                const playTone = (freq, startOffset, duration) => {
                    const osc = ctx.createOscillator();
                    const gain = ctx.createGain();
                    osc.type = 'triangle';
                    osc.frequency.setValueAtTime(freq, ctx.currentTime + startOffset);
                    gain.gain.setValueAtTime(0.001, ctx.currentTime + startOffset);
                    gain.gain.exponentialRampToValueAtTime(0.55, ctx.currentTime + startOffset + 0.02);
                    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + startOffset + duration);
                    osc.connect(gain);
                    gain.connect(ctx.destination);
                    osc.start(ctx.currentTime + startOffset);
                    osc.stop(ctx.currentTime + startOffset + duration + 0.03);
                };
                playTone(880, 0, 0.22);
                playTone(1174.66, 0.23, 0.38);
                setTimeout(() => { try { ctx.close(); } catch (_) { } }, 950);
            } catch (_) { }
        }

        function showPagePacToast(msg, isError = false) {
            try {
                const old = document.getElementById('cm-pac-auto-toast');
                if (old) old.remove();
                const toast = document.createElement('div');
                toast.id = 'cm-pac-auto-toast';
                toast.style.cssText = `
                    position: fixed;
                    top: 18px;
                    right: 18px;
                    z-index: 2147483647;
                    background: ${isError ? 'linear-gradient(135deg,#dc2626,#b91c1c)' : 'linear-gradient(135deg,#16a34a,#15803d)'};
                    color: #ffffff;
                    padding: 12px 18px;
                    border-radius: 10px;
                    font-family: system-ui, -apple-system, Segoe UI, sans-serif;
                    font-size: 13.5px;
                    font-weight: 700;
                    box-shadow: 0 12px 30px rgba(0, 0, 0, 0.28);
                    display: flex;
                    align-items: center;
                    gap: 10px;
                    max-width: 420px;
                `;
                const txt = document.createElement('span');
                txt.textContent = msg;
                const closeBtn = document.createElement('button');
                closeBtn.type = 'button';
                closeBtn.textContent = '✕';
                closeBtn.style.cssText = 'background:rgba(255,255,255,0.2);border:none;color:#fff;border-radius:5px;padding:2px 7px;cursor:pointer;font-weight:800;';
                closeBtn.onclick = () => toast.remove();
                toast.appendChild(txt);
                toast.appendChild(closeBtn);
                document.body.appendChild(toast);
                setTimeout(() => { try { toast.remove(); } catch (_) { } }, 5500);
            } catch (_) { }
        }

        function extractCscPacDetails() {
            const text = document.body ? (document.body.innerText || '') : '';
            if (!text) return null;
            const pacMatch = text.match(/Your\s+PAC\s+Number\s+([A-Z0-9]{5,20})\s+has\s+been\s+generated/i);
            if (!pacMatch) return null;
            const pacCode = pacMatch[1].trim();
            const statusMatch = text.match(/TRANSACTION\s+STATUS\s*[:\n\r\s]+([A-Za-z]+)/i);
            if (statusMatch && !/^(SUCCESS|COMPLETED|GENERATED)$/i.test(statusMatch[1].trim())) {
                return null;
            }
            const cscTxnMatch = text.match(/CSC\s+TXN\s*[:\n\r\s]+([A-Z0-9]+)/i);
            const merchTxnMatch = text.match(/MERCHANT\s+TXN\s*[:\n\r\s]+([A-Z0-9]+)/i);
            const mobileMatch = text.match(/MOBILE\s*[:\n\r\s]+(\d{10})/i);
            const dateMatch = text.match(/TRANSACTION\s+DATE\s*[:\n\r\s]+([\d\-\/]+)/i);
            const feeMatch = text.match(/Rs\.?\s*(\d+(?:\.\d+)?)\s+will\s+be\s+deducted/i);
            const walletDeduction = feeMatch ? parseFloat(feeMatch[1]) : 75;
            const notesParts = [];
            if (cscTxnMatch) notesParts.push(`CSC TXN: ${cscTxnMatch[1].trim()}`);
            if (merchTxnMatch) notesParts.push(`Merchant TXN: ${merchTxnMatch[1].trim()}`);
            if (mobileMatch) notesParts.push(`Mobile: ${mobileMatch[1].trim()}`);
            if (dateMatch) notesParts.push(`Date: ${dateMatch[1].trim()}`);
            return {
                pacCode,
                walletDeduction: Number.isFinite(walletDeduction) ? walletDeduction : 75,
                notes: notesParts.join(' | ') || 'CSC Portal Auto-Capture'
            };
        }

        function scanAndSavePac() {
            const url = (location.href || '').toLowerCase();
            if (!url.includes('/services/pac') && !(document.body && /Your\s+PAC\s+Number/i.test(document.body.innerText || ''))) {
                return;
            }
            const details = extractCscPacDetails();
            if (!details) return;
            const savedSet = getSavedPacSet();
            if (savedSet.has(details.pacCode) || inFlightPacs.has(details.pacCode)) return;

            inFlightPacs.add(details.pacCode);
            chrome.runtime.sendMessage({
                action: 'PROXY_API',
                path: '/api/pac',
                method: 'POST',
                body: {
                    pacCode: details.pacCode,
                    walletDeduction: details.walletDeduction,
                    notes: details.notes
                }
            }, (res) => {
                inFlightPacs.delete(details.pacCode);
                if (chrome.runtime.lastError) {
                    showPagePacToast(`❌ PAC ${details.pacCode} auto-save failed: ${chrome.runtime.lastError.message}`, true);
                    return;
                }
                if (res && res.success) {
                    markPacSaved(details.pacCode);
                    playPacSuccessBeep();
                    showPagePacToast(`✅ PAC ${details.pacCode} Local Project mein Auto-Save ho gaya!`);
                } else {
                    const errMsg = (res && res.error) ? String(res.error) : 'Save failed';
                    if (/pehle se darz hai|already/i.test(errMsg)) {
                        markPacSaved(details.pacCode);
                    } else {
                        showPagePacToast(`❌ PAC ${details.pacCode} save error: ${errMsg}`, true);
                    }
                }
            });
        }

        let scanTimer = null;
        const scheduleScan = () => {
            if (scanTimer) clearTimeout(scanTimer);
            scanTimer = setTimeout(scanAndSavePac, 350);
        };

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', scheduleScan);
        } else {
            scheduleScan();
        }

        if ((location.href || '').toLowerCase().includes('/services/pac') && document.body) {
            const obs = new MutationObserver(scheduleScan);
            obs.observe(document.body, { childList: true, subtree: true });
        }
    })();

    // ========================================================================
    // 9B. CSC AADHAAR PAC BATCH AUTO-GENERATOR (digitalseva.csc.gov.in/services/pac/generate)
    // ========================================================================
    (function initCscPacBatchGenerator() {
        const isPacGeneratePage = () => {
            const h = (location.hostname || '').toLowerCase();
            const p = (location.pathname || '').toLowerCase();
            return h.includes('digitalseva.csc.gov.in') && p.includes('/services/pac');
        };
        if (!isPacGeneratePage() || window.top !== window) return;

        const STORAGE_KEY = 'cm_csc_pac_batch_prefs_v1';
        let running = false;
        let stopRequested = false;
        let barCollapsed = false;

        const sleep = (ms) => new Promise(r => setTimeout(r, ms));
        const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
        const inOwnBar = (el) => !!(el && el.closest && el.closest('#cm-pac-batch-bar'));
        const isVisible = (el) => {
            if (!el || inOwnBar(el)) return false;
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') === 0) return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
        };

        function loadPrefs() {
            try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {}; }
            catch (_) { return {}; }
        }
        function savePrefs(patch) {
            try {
                const cur = loadPrefs();
                localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...cur, ...patch }));
            } catch (_) { }
        }

        function setInputValueNative(el, value) {
            if (!el) return false;
            const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            const prev = el.value || '';
            el.focus();
            if (setter) setter.call(el, value); else el.value = value;
            try { el._valueTracker?.setValue(prev); } catch (_) { }
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            el.dispatchEvent(new Event('blur', { bubbles: true }));
            return true;
        }

        function findFormTab() {
            return [...document.querySelectorAll('a,button,li,div,span,[role="tab"]')]
                .filter(el => isVisible(el) && el.children.length <= 2)
                .find(el => /^pac\s+generation\s+form$/i.test(norm(el.innerText || el.textContent)));
        }

        function findOperatorInput() {
            const inputs = [...document.querySelectorAll('input')].filter(el => isVisible(el) && el.type !== 'checkbox' && el.type !== 'password' && el.type !== 'hidden');
            return inputs.find(el => /operator/i.test(el.placeholder || el.name || el.id || el.getAttribute('aria-label') || ''))
                || inputs.find(el => /client\s*operator\s*id/i.test(norm(el.parentElement?.innerText || el.closest('div,mat-form-field,.form-group')?.innerText || '')))
                || inputs[0] || null;
        }

        function findMobileInput(opInput) {
            const inputs = [...document.querySelectorAll('input')].filter(el => isVisible(el) && el !== opInput && el.type !== 'checkbox' && el.type !== 'password' && el.type !== 'hidden');
            return inputs.find(el => /mobile/i.test(el.placeholder || el.name || el.id || el.getAttribute('aria-label') || ''))
                || inputs.find(el => /mobile\s*number/i.test(norm(el.parentElement?.innerText || el.closest('div,mat-form-field,.form-group')?.innerText || '')))
                || inputs[0] || null;
        }

        function findConsentCheckbox() {
            const boxes = [...document.querySelectorAll('input[type="checkbox"]')].filter(isVisible);
            return boxes.find(el => /ucl|agreement|hereby\s+agree/i.test(norm(el.closest('label,div,p,form')?.innerText || '')))
                || boxes[0] || null;
        }

        function findWalletPinInput() {
            const pwds = [...document.querySelectorAll('input[type="password"]')].filter(isVisible);
            if (pwds.length) return pwds[0];
            return [...document.querySelectorAll('input')].filter(isVisible)
                .find(el => /wallet\s*pin|pin/i.test(norm((el.placeholder || '') + ' ' + (el.closest('div,form')?.innerText || '')))) || null;
        }

        function findPayButton() {
            return [...document.querySelectorAll('button,input[type="button"],input[type="submit"]')]
                .filter(isVisible)
                .find(el => /pay\s*₹?\s*75/i.test(norm(el.innerText || el.value || '')));
        }

        function readCurrentPacResult() {
            const text = document.body ? (document.body.innerText || '') : '';
            const pacMatch = text.match(/Your\s+PAC\s+Number\s+([A-Z0-9]{5,20})\s+has\s+been\s+generated/i);
            if (pacMatch) {
                return { ok: true, pacCode: pacMatch[1].trim() };
            }
            const statusFail = text.match(/TRANSACTION\s+STATUS\s*[:\n\r\s]+(FAILED|FAIL|ERROR|REJECTED|CANCELLED)/i);
            if (statusFail) {
                return { ok: false, error: `Transaction ${statusFail[1]}` };
            }
            const toastFail = [...document.querySelectorAll('.toast-error,.alert-danger,.swal2-popup,[role="alert"]')]
                .filter(isVisible)
                .map(el => norm(el.innerText))
                .find(t => /invalid|insufficient|fail|error|wrong|incorrect|limit/i.test(t));
            if (toastFail) {
                return { ok: false, error: toastFail.slice(0, 120) };
            }
            return null;
        }

        function isPacInSessionSaved(pacCode) {
            try {
                const raw = sessionStorage.getItem('cm_saved_csc_pacs_v1');
                const arr = raw ? JSON.parse(raw) : [];
                return Array.isArray(arr) && arr.includes(pacCode);
            } catch (_) { return false; }
        }

        function checkPacExistsOnServer(pacCode) {
            return new Promise((resolve) => {
                const timer = setTimeout(() => resolve({ ok: false, reason: 'Save verify timeout' }), 4500);
                try {
                    chrome.runtime.sendMessage({
                        action: 'PROXY_API',
                        path: `/api/pac?search=${encodeURIComponent(pacCode)}`,
                        method: 'GET'
                    }, (res) => {
                        clearTimeout(timer);
                        if (chrome.runtime.lastError || !res || !res.success) {
                            return resolve({ ok: false, reason: chrome.runtime.lastError?.message || res?.error || 'Server verify failed' });
                        }
                        const rows = Array.isArray(res.data?.data)
                            ? res.data.data
                            : (Array.isArray(res.data) ? res.data : []);
                        const found = rows.some(r => String(r.PACCode || '').trim() === pacCode);
                        resolve({ ok: found, reason: found ? '' : 'PAC database me nahi mila' });
                    });
                } catch (e) {
                    clearTimeout(timer);
                    resolve({ ok: false, reason: e?.message || 'Runtime error' });
                }
            });
        }

        async function verifyPacSavedOnServer(pacCode) {
            // Wait up to 3.5s for initCscPacAutoCapture() to save & mark in sessionStorage
            const deadline = Date.now() + 3500;
            while (Date.now() < deadline) {
                if (isPacInSessionSaved(pacCode)) {
                    const srv = await checkPacExistsOnServer(pacCode);
                    if (srv.ok) return { ok: true };
                }
                await sleep(300);
            }
            // Check server directly; if missing, try one direct fallback POST /api/pac
            let srv = await checkPacExistsOnServer(pacCode);
            if (srv.ok) return { ok: true };
            await new Promise((resolve) => {
                const t = setTimeout(resolve, 4000);
                try {
                    chrome.runtime.sendMessage({
                        action: 'PROXY_API',
                        path: '/api/pac',
                        method: 'POST',
                        body: { pacCode, walletDeduction: 75, notes: 'Auto PAC Batch Verified Save' }
                    }, () => { clearTimeout(t); resolve(); });
                } catch (_) { clearTimeout(t); resolve(); }
            });
            return await checkPacExistsOnServer(pacCode);
        }

        function setBarStatus(msg, tone = 'info') {
            const el = document.getElementById('cm-pac-batch-status');
            if (!el) return;
            el.textContent = msg;
            el.style.color = tone === 'error' ? '#fca5a5' : (tone === 'success' ? '#86efac' : '#cbd5e1');
        }

        function setServerBadge(online, detail = '') {
            const badge = document.getElementById('cm-pac-server-badge');
            if (!badge) return;
            if (online) {
                badge.textContent = '🟢 Server Online';
                badge.style.background = 'rgba(16,185,129,0.18)';
                badge.style.color = '#6ee7b7';
                badge.style.borderColor = '#10b981';
                badge.title = detail || 'Cash Management PAC save server chalu hai';
            } else {
                badge.textContent = '🔴 Server Offline';
                badge.style.background = 'rgba(239,68,68,0.18)';
                badge.style.color = '#fca5a5';
                badge.style.borderColor = '#ef4444';
                badge.title = detail || 'Cash Management server band hai — PAC generate nahi hoga';
            }
        }

        function checkPacSaveServer() {
            return new Promise((resolve) => {
                let settled = false;
                const done = (res) => {
                    if (settled) return;
                    settled = true;
                    setServerBadge(Boolean(res && res.ok), res && res.reason ? res.reason : '');
                    resolve(res);
                };
                const timer = setTimeout(() => done({ ok: false, reason: 'Server check timeout' }), 4000);
                try {
                    chrome.runtime.sendMessage({ type: 'CRM_SERVER_STATUS' }, (statusRes) => {
                        if (chrome.runtime.lastError || !statusRes || !statusRes.online) {
                            clearTimeout(timer);
                            return done({ ok: false, reason: 'Cash Management server band hai (offline)' });
                        }
                        chrome.runtime.sendMessage({
                            action: 'PROXY_API',
                            path: '/api/pac?limit=1',
                            method: 'GET'
                        }, (apiRes) => {
                            clearTimeout(timer);
                            if (chrome.runtime.lastError) {
                                return done({ ok: false, reason: chrome.runtime.lastError.message || 'Server API unreachable' });
                            }
                            if (apiRes && apiRes.success) {
                                return done({ ok: true, base: statusRes.base || '' });
                            }
                            const errMsg = (apiRes && apiRes.error) ? String(apiRes.error) : 'PAC save API ready nahi hai';
                            return done({ ok: false, reason: errMsg });
                        });
                    });
                } catch (e) {
                    clearTimeout(timer);
                    done({ ok: false, reason: e?.message || 'Extension runtime error' });
                }
            });
        }

        function updateRunButtons() {
            const startBtn = document.getElementById('cm-pac-batch-start');
            const countInput = document.getElementById('cm-pac-batch-count');
            if (startBtn) {
                startBtn.textContent = running ? '⏹ Stop' : '▶ Start';
                startBtn.style.background = running
                    ? 'linear-gradient(135deg,#dc2626,#b91c1c)'
                    : 'linear-gradient(135deg,#059669,#047857)';
            }
            if (countInput) countInput.disabled = running;
        }

        async function runBatch() {
            const opBar = document.getElementById('cm-pac-batch-op');
            const mobBar = document.getElementById('cm-pac-batch-mob');
            const pinBar = document.getElementById('cm-pac-batch-pin');
            const countBar = document.getElementById('cm-pac-batch-count');

            const opPage = findOperatorInput();
            const mobPage = findMobileInput(opPage);
            const pinPage = findWalletPinInput();

            let operatorId = (opBar?.value || opPage?.value || '').replace(/\s+/g, '').trim();
            let mobile = (mobBar?.value || mobPage?.value || '9400000000').replace(/\D/g, '').slice(-10) || '9400000000';
            let walletPin = (pinBar?.value || pinPage?.value || '').trim();
            const totalCount = Math.max(1, Math.min(50, parseInt(countBar?.value || '10', 10) || 10));

            if (opBar && operatorId && !opBar.value) opBar.value = operatorId;
            if (mobBar && mobile && !mobBar.value) mobBar.value = mobile;
            if (pinBar && walletPin && !pinBar.value) pinBar.value = walletPin;

            if (operatorId.length < 3 || operatorId.length > 25) {
                setBarStatus('Client Operator ID (3-25 chars, bina space) daalein.', 'error');
                return;
            }
            if (mobile.length !== 10) {
                setBarStatus('10-digit Customer Mobile Number daalein.', 'error');
                return;
            }
            if (walletPin.length < 4) {
                setBarStatus('CSC Wallet PIN daalein.', 'error');
                return;
            }

            setBarStatus('Server check ho raha hai...');
            const preCheck = await checkPacSaveServer();
            if (!preCheck.ok) {
                setBarStatus(`❌ Roka gaya: ${preCheck.reason}. Pehle Cash Management server chalu karein.`, 'error');
                return;
            }

            savePrefs({ operatorId, mobile, count: totalCount });

            running = true;
            stopRequested = false;
            updateRunButtons();
            let generatedCount = 0;
            let lastPac = '';

            try {
                for (let i = 1; i <= totalCount; i++) {
                    if (stopRequested) {
                        setBarStatus(`⏹ Roka gaya (${generatedCount}/${totalCount} PAC bane).`, 'info');
                        break;
                    }

                    setBarStatus(`PAC ${i}/${totalCount}: Form khul raha hai...`);
                    const formTab = findFormTab();
                    if (formTab) {
                        formTab.click();
                        await sleep(450);
                    }

                    const curOp = findOperatorInput();
                    const curMob = findMobileInput(curOp);
                    const curConsent = findConsentCheckbox();
                    const curPin = findWalletPinInput();

                    if (!curOp || !curMob || !curPin) {
                        setBarStatus(`❌ Form fields nahi mile (${generatedCount}/${totalCount}).`, 'error');
                        break;
                    }

                    if ((curOp.value || '').replace(/\s+/g, '') !== operatorId) {
                        setInputValueNative(curOp, operatorId);
                        await sleep(120);
                    }
                    if ((curMob.value || '').replace(/\D/g, '') !== mobile) {
                        setInputValueNative(curMob, mobile);
                        await sleep(120);
                    }
                    if (curConsent && !curConsent.checked) {
                        curConsent.click();
                        await sleep(120);
                    }
                    setInputValueNative(curPin, walletPin);
                    await sleep(250);

                    let payBtn = null;
                    for (let w = 0; w < 12; w++) {
                        payBtn = findPayButton();
                        if (payBtn && !payBtn.disabled) break;
                        await sleep(200);
                    }
                    if (!payBtn || payBtn.disabled) {
                        setBarStatus(`❌ PAY ₹ 75 button enable nahi hua (${generatedCount}/${totalCount}).`, 'error');
                        break;
                    }

                    // Har PAC se pehle dubara pakka karein ki save server abhi bhi chal raha hai
                    const liveServer = await checkPacSaveServer();
                    if (!liveServer.ok) {
                        setBarStatus(`❌ Roka gaya: ${liveServer.reason} (${generatedCount}/${totalCount} bane).`, 'error');
                        break;
                    }

                    const prevPac = lastPac;
                    setBarStatus(`PAC ${i}/${totalCount}: PAY ₹ 75 click hua, response ka intezar...`);
                    payBtn.click();

                    let outcome = null;
                    const started = Date.now();
                    while (Date.now() - started < 45000) {
                        if (stopRequested) break;
                        await sleep(450);
                        const res = readCurrentPacResult();
                        if (res && res.ok && res.pacCode && res.pacCode !== prevPac) {
                            outcome = res;
                            break;
                        }
                        if (res && !res.ok) {
                            outcome = res;
                            break;
                        }
                    }

                    if (stopRequested) {
                        setBarStatus(`⏹ Roka gaya (${generatedCount}/${totalCount} PAC bane).`, 'info');
                        break;
                    }
                    if (!outcome) {
                        setBarStatus(`❌ Timeout: PAC ${i}/${totalCount} ka response nahi aaya.`, 'error');
                        break;
                    }
                    if (!outcome.ok) {
                        setBarStatus(`❌ Roka gaya: ${outcome.error} (${generatedCount}/${totalCount} bane).`, 'error');
                        break;
                    }

                    generatedCount++;
                    lastPac = outcome.pacCode;
                    setBarStatus(`⏳ ${generatedCount}/${totalCount} PAC bana (${lastPac}); server save verify ho raha hai...`, 'info');
                    const savedCheck = await verifyPacSavedOnServer(lastPac);
                    if (!savedCheck.ok) {
                        setBarStatus(`❌ Roka gaya: PAC ${lastPac} server me save nahi hua (${savedCheck.reason || 'server error'})!`, 'error');
                        break;
                    }
                    setBarStatus(`✅ ${generatedCount}/${totalCount} PAC bana & Server me Save verified: ${lastPac}`, 'success');
                    await sleep(400);
                }

                if (!stopRequested && generatedCount === totalCount) {
                    setBarStatus(`🎉 Poora hua! ${generatedCount}/${totalCount} PACs generate & auto-save ho gaye.`, 'success');
                }
            } finally {
                running = false;
                stopRequested = false;
                updateRunButtons();
            }
        }

        function renderBar() {
            if (!document.body || document.getElementById('cm-pac-batch-bar')) return;
            const prefs = loadPrefs();
            const opPage = findOperatorInput();
            const mobPage = findMobileInput(opPage);
            const initOp = (opPage?.value || prefs.operatorId || '').replace(/\s+/g, '');
            const initMob = (mobPage?.value || prefs.mobile || '9400000000').replace(/\D/g, '').slice(-10) || '9400000000';
            const initCount = prefs.count || 20;
            if (mobPage && !(mobPage.value || '').trim()) {
                setInputValueNative(mobPage, initMob);
            }

            const bar = document.createElement('div');
            bar.id = 'cm-pac-batch-bar';
            bar.style.cssText = [
                'position:fixed', 'bottom:10px', 'right:16px', 'z-index:2147483640',
                'background:linear-gradient(135deg,#0f172a,#1e293b)', 'color:#f8fafc',
                'border:1.5px solid #38bdf8', 'border-radius:12px',
                'box-shadow:0 10px 28px rgba(0,0,0,0.45)',
                'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif',
                'font-size:12px', 'padding:8px 12px', 'max-width:760px'
            ].join(';');

            bar.innerHTML = `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
                    <div style="display:flex;align-items:center;gap:7px;">
                        <span style="font-weight:800;color:#38bdf8;white-space:nowrap;">⚡ Auto PAC Generator</span>
                        <span id="cm-pac-server-badge" style="font-size:10.5px;font-weight:700;padding:1px 7px;border-radius:999px;border:1px solid #475569;background:rgba(100,116,139,0.2);color:#cbd5e1;white-space:nowrap;">⏳ Checking...</span>
                    </div>
                    <span id="cm-pac-batch-status" style="font-size:11px;color:#cbd5e1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:380px;">Count aur Wallet PIN daalkar Start dabayein</span>
                    <button id="cm-pac-batch-toggle" type="button" title="Chhota/Bada karein" style="background:transparent;border:1px solid #475569;color:#e2e8f0;border-radius:6px;padding:1px 7px;cursor:pointer;font-size:11px;">—</button>
                </div>
                <div id="cm-pac-batch-body" style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:7px;">
                    <input id="cm-pac-batch-op" type="text" placeholder="Operator ID (bina space)" value="${initOp.replace(/"/g, '&quot;')}" style="width:155px;padding:5px 7px;border-radius:6px;border:1px solid #475569;background:#0f172a;color:#fff;font-size:11.5px;" />
                    <input id="cm-pac-batch-mob" type="text" maxlength="10" placeholder="Mobile (10 digit)" value="${initMob.replace(/"/g, '&quot;')}" style="width:105px;padding:5px 7px;border-radius:6px;border:1px solid #475569;background:#0f172a;color:#fff;font-size:11.5px;" />
                    <input id="cm-pac-batch-pin" type="password" maxlength="10" placeholder="Wallet PIN" style="width:92px;padding:5px 7px;border-radius:6px;border:1px solid #475569;background:#0f172a;color:#fff;font-size:11.5px;" />
                    <div style="display:flex;align-items:center;gap:3px;">
                        <button type="button" class="cm-pac-preset" data-cnt="5" style="padding:4px 7px;border-radius:5px;border:1px solid #475569;background:#1e293b;color:#e2e8f0;cursor:pointer;font-size:11px;">5</button>
                        <button type="button" class="cm-pac-preset" data-cnt="10" style="padding:4px 7px;border-radius:5px;border:1px solid #475569;background:#1e293b;color:#e2e8f0;cursor:pointer;font-size:11px;">10</button>
                        <button type="button" class="cm-pac-preset" data-cnt="20" style="padding:4px 7px;border-radius:5px;border:1px solid #475569;background:#1e293b;color:#e2e8f0;cursor:pointer;font-size:11px;">20</button>
                        <input id="cm-pac-batch-count" type="number" min="1" max="50" value="${initCount}" title="Kitne PAC banane hain" style="width:52px;padding:4px 5px;border-radius:6px;border:1px solid #38bdf8;background:#0f172a;color:#fff;font-size:11.5px;font-weight:700;text-align:center;" />
                    </div>
                    <button id="cm-pac-batch-start" type="button" style="padding:5px 12px;border-radius:7px;border:none;background:linear-gradient(135deg,#059669,#047857);color:#fff;font-weight:800;font-size:12px;cursor:pointer;">▶ Start</button>
                </div>
            `;
            document.body.appendChild(bar);

            bar.querySelectorAll('.cm-pac-preset').forEach(btn => {
                btn.addEventListener('click', () => {
                    if (running) return;
                    const cntInput = document.getElementById('cm-pac-batch-count');
                    if (cntInput) cntInput.value = btn.dataset.cnt || '20';
                });
            });

            document.getElementById('cm-pac-batch-toggle')?.addEventListener('click', () => {
                barCollapsed = !barCollapsed;
                const body = document.getElementById('cm-pac-batch-body');
                if (body) body.style.display = barCollapsed ? 'none' : 'flex';
            });

            document.getElementById('cm-pac-batch-start')?.addEventListener('click', () => {
                if (running) {
                    stopRequested = true;
                    setBarStatus('⏳ Current PAC ke baad ruk raha hai...');
                    return;
                }
                runBatch();
            });

            checkPacSaveServer();
            setInterval(() => {
                if (!running && document.getElementById('cm-pac-batch-bar')) {
                    checkPacSaveServer();
                }
            }, 8000);
        }

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', () => setTimeout(renderBar, 500));
        } else {
            setTimeout(renderBar, 500);
        }
    })();

    // ========================================================================
    // WHATSAPP WEB BRIDGE: Auto-attach JPEG Slip inside existing WhatsApp tab
    // ========================================================================
    if (location.hostname === 'web.whatsapp.com' && window.top === window) {
        let waAttaching = false;
        let waTrustedNavPhone = '';

        function dataUrlToJpegFile(dataUrl, fileName) {
            const parts = String(dataUrl || '').split(',');
            const mimeMatch = parts[0].match(/:(.*?);/);
            const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
            const bin = atob(parts[1] || '');
            const arr = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
            return new File([arr], fileName || 'customer-slip.jpg', { type: mime });
        }

        const waSleep = (ms) => new Promise(r => setTimeout(r, ms));

        const COMPOSE_SELECTORS = [
            '#main footer div[contenteditable="true"][data-tab]',
            '#main footer div[contenteditable="true"][role="textbox"]',
            '#main footer div[contenteditable="true"]',
            '[data-testid="conversation-compose-box-input"]',
            '#main [contenteditable="true"][data-lexical-editor="true"]'
        ];

        const PREVIEW_SELECTORS = [
            '[data-testid="media-editor-send-button"]',
            '[data-testid="media-caption-input-container"]',
            '[data-testid="media-editor"]',
            '[data-testid="media-viewer"]',
            '[aria-label="Add a caption"]',
            '[aria-placeholder="Add a caption"]'
        ];

        async function waitFor(fn, timeoutMs = 5000, stepMs = 200) {
            const start = Date.now();
            while (Date.now() - start < timeoutMs) {
                try {
                    const value = fn();
                    if (value) return value;
                } catch (_) { }
                await waSleep(stepMs);
            }
            return null;
        }

        function findCompose() {
            for (const sel of COMPOSE_SELECTORS) {
                const el = document.querySelector(sel);
                if (el && el.offsetParent !== null) return el;
            }
            return null;
        }

        function mediaPreviewOpen() {
            if (PREVIEW_SELECTORS.some(sel => document.querySelector(sel))) return true;
            const sendOutsideFooter = Array.from(document.querySelectorAll('div[aria-label="Send"][role="button"], button[aria-label="Send"]'))
                .some(el => el.offsetParent !== null && !el.closest('#main footer'));
            if (sendOutsideFooter) return true;
            return Boolean(document.querySelector('#main footer img[src^="blob:"], [data-animate-media-viewer="true"] img[src^="blob:"]'));
        }

        function getImageInput() {
            const allInputs = Array.from(document.querySelectorAll('input[type="file"]'));
            const mainInputs = Array.from(document.querySelectorAll('#main input[type="file"]'));
            return allInputs.find(i => /image/i.test(i.accept || '') && /video/i.test(i.accept || ''))
                || mainInputs.find(i => /image/i.test(i.accept || ''))
                || mainInputs[0]
                || allInputs.find(i => /image/i.test(i.accept || ''))
                || null;
        }

        function setInputFiles(input, dt) {
            try {
                input.files = dt.files;
                input.dispatchEvent(new Event('input', { bubbles: true }));
                input.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
            } catch (_) {
                return false;
            }
        }

        async function tryPasteAttach(box, dt, phone) {
            if (!currentChatMatches(phone)) return null;
            try {
                box.focus();
                box.dispatchEvent(new ClipboardEvent('paste', {
                    bubbles: true,
                    cancelable: true,
                    clipboardData: dt
                }));
            } catch (_) { }
            return waitFor(mediaPreviewOpen, 2800, 200);
        }

        async function tryInputAttach(box, dt, phone) {
            try {
                const plusBtn = document.querySelector('[data-testid="attach-menu-plus"], [aria-label="Attach"], button[title="Attach"], span[data-icon="plus"], span[data-icon="plus-rounded"]');
                const clickable = plusBtn && plusBtn.closest('button, [role="button"]');
                if (clickable) {
                    clickable.click();
                    await waSleep(450);
                }
            } catch (_) { }
            if (!currentChatMatches(phone)) return null;
            const input = getImageInput();
            if (input && setInputFiles(input, dt)) {
                const opened = await waitFor(mediaPreviewOpen, 3000, 200);
                if (opened) return opened;
            }
            return null;
        }

        async function tryDropAttach(box, dt, phone) {
            if (!currentChatMatches(phone)) return null;
            try {
                const mainEl = document.querySelector('#main') || box;
                for (const type of ['dragenter', 'dragover', 'drop']) {
                    mainEl.dispatchEvent(new DragEvent(type, {
                        bubbles: true,
                        cancelable: true,
                        dataTransfer: dt
                    }));
                }
            } catch (_) { }
            return waitFor(mediaPreviewOpen, 2800, 200);
        }

        async function attachJpegToWhatsApp(payload, options) {
            if (waAttaching || !payload) return { ok: false, error: 'busy' };
            const composeTimeout = (options && options.composeTimeout) || 12000;
            waAttaching = true;
            try {
                const expectedPhone = String(payload.phone || '').replace(/\D/g, '').slice(-10);
                if (payload.imageDataUrl && !/^[6-9]\d{9}$/.test(expectedPhone)) {
                    return { ok: false, error: 'recipient-number-required' };
                }
                const box = await waitFor(findCompose, composeTimeout, 400);
                if (!box) return { ok: false, error: 'compose-not-found' };
                if (payload.imageDataUrl && !currentChatMatches(expectedPhone)) {
                    return { ok: false, error: 'recipient-mismatch' };
                }
                await waSleep(350);

                if (payload.imageDataUrl) {
                    if (!currentChatMatches(expectedPhone)) return { ok: false, error: 'recipient-mismatch' };
                    const file = dataUrlToJpegFile(payload.imageDataUrl, payload.fileName || 'customer-slip.jpg');
                    const dt = new DataTransfer();
                    dt.items.add(file);

                    const attempts = [tryPasteAttach, tryInputAttach, tryDropAttach];
                    for (const attempt of attempts) {
                        const opened = await attempt(box, dt, expectedPhone);
                        if (opened) {
                            if (!currentChatMatches(expectedPhone)) return { ok: false, error: 'recipient-mismatch' };
                            return { ok: true, preview: true };
                        }
                    }
                    return { ok: false, error: 'preview-not-open' };
                }

                if (payload.text) {
                    await setReactEditableText(box, payload.text);
                    await waSleep(250);
                    return { ok: true, text: true };
                }
                return { ok: true, noop: true };
            } catch (err) {
                return { ok: false, error: String((err && err.message) || err) };
            } finally {
                waAttaching = false;
            }
        }

        async function setReactEditableText(el, val) {
            el.focus();
            try {
                document.execCommand('selectAll', false, null);
                document.execCommand('delete', false, null);
                if (val) document.execCommand('insertText', false, val);
            } catch (_) {
                el.textContent = val || '';
                el.dispatchEvent(new InputEvent('input', { bubbles: true, data: val || '' }));
            }
        }

        function digitsOf(el) {
            return (el && el.textContent ? el.textContent : '').replace(/\D/g, '');
        }

        function showWaShareStatus(message, isError = false) {
            const id = 'cm-wa-share-status';
            const previous = document.getElementById(id);
            if (previous) previous.remove();

            const status = document.createElement('div');
            status.id = id;
            status.setAttribute('role', 'status');
            status.textContent = message;
            status.style.cssText = `position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:2147483647;max-width:min(560px,calc(100vw - 32px));padding:12px 16px;border-radius:10px;background:${isError ? '#991b1b' : '#166534'};color:#fff;font:600 14px/1.45 Arial,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.24);`;
            (document.body || document.documentElement).appendChild(status);
            setTimeout(() => status.remove(), 8000);
        }

        function hasInvalidWhatsAppNumberPopup() {
            const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [data-testid="popup-contents"]'));
            return dialogs.some(d => /phone number shared via url is invalid|url is invalid/i.test(d.textContent || ''));
        }

        function currentChatMatches(phone) {
            const clean10 = String(phone || '').replace(/\D/g, '').slice(-10);
            const header = document.querySelector('#main header');
            if (!/^[6-9]\d{9}$/.test(clean10) || !header) return false;
            const details = [header.textContent, header.getAttribute('aria-label'), header.getAttribute('title')];
            header.querySelectorAll('[aria-label], [title], [data-id]').forEach((el) => {
                details.push(el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('data-id'));
            });
            const headerDigits = details.filter(Boolean).join(' ').replace(/\D/g, '');
            if (headerDigits.includes(clean10)) return true;

            // Saved contacts hide phone numbers from #main header, but message JIDs in #main still carry the phone
            const jidMatch = Array.from(document.querySelectorAll('#main [data-id*="@c.us"], #main [data-id*="@s.whatsapp.net"]'))
                .some(el => String(el.getAttribute('data-id') || '').replace(/\D/g, '').includes(clean10));
            if (jidMatch) return true;

            // If header explicitly shows a DIFFERENT 10-digit Indian mobile number, never match
            if (/[6-9]\d{9}/.test(headerDigits)) return false;

            // After direct send?phone=... navigation, once compose box is ready and no invalid-number popup appeared,
            // WhatsApp opened that exact recipient's chat even when saved contact name hides the number in header.
            if (waTrustedNavPhone === clean10 && findCompose() && !hasInvalidWhatsAppNumberPopup()) {
                return true;
            }
            return false;
        }

        async function switchChatWithoutReload(phone) {
            const clean10 = String(phone || '').replace(/\D/g, '').slice(-10);
            if (!/^[6-9]\d{9}$/.test(clean10)) return { ok: false, reason: 'invalid-phone' };

            // Already open? (0 reload)
            if (currentChatMatches(clean10)) {
                return { ok: true, alreadyOpen: true };
            }

            // Sidebar search - fast SPA switch for existing / recent chats
            const searchBox = Array.from(document.querySelectorAll('#side div[contenteditable="true"][data-tab="3"], [data-testid="chat-list-search"] [contenteditable="true"], #side div[role="textbox"][contenteditable="true"]'))
                .find(el => el.offsetParent !== null && !el.closest('#main') && !el.closest('footer'));
            if (searchBox) {
                await setReactEditableText(searchBox, clean10);
                await waSleep(700);

                const rows = Array.from(document.querySelectorAll('#pane-side [data-testid="cell-frame-container"], #pane-side [role="listitem"]'))
                    .filter(r => {
                        const t = (r.textContent || '').toLowerCase();
                        if (!t.trim()) return false;
                        if (t.includes('no chats') || t.includes('no results') || t.includes('no chat')) return false;
                        return true;
                    });

                const exactRow = rows.find(r => digitsOf(r).includes(clean10));

                if (exactRow) {
                    exactRow.click();
                    await waSleep(550);

                    // Safety: sirf tabhi attach karo jab header me wahi number ho
                    const correct = currentChatMatches(clean10);
                    await setReactEditableText(searchBox, '');
                    await waSleep(150);
                    if (correct) return { ok: true, alreadyOpen: false };
                    return { ok: false, wrongChat: true };
                }

                await setReactEditableText(searchBox, '');
                await waSleep(150);
            }

            // New chat drawer (unsaved numbers)
            const newChatBtn = document.querySelector('[data-testid="new-chat-outline"], [aria-label="New chat"], span[data-icon="new-chat-outline"]')?.closest('button, [role="button"]');
            if (newChatBtn) {
                newChatBtn.click();
                await waSleep(450);
                const drawer = Array.from(document.querySelectorAll('[data-testid="drawer-left"], [data-testid="new-chat-modal"], [role="dialog"]'))
                    .find(el => el.offsetParent !== null) || document.querySelector('#side');
                const drawerBox = drawer && Array.from(drawer.querySelectorAll('div[contenteditable="true"][data-tab="3"], [role="textbox"][contenteditable="true"]'))
                    .find(el => el.offsetParent !== null && !el.closest('#main') && !el.closest('footer'));
                if (drawerBox) {
                    await setReactEditableText(drawerBox, clean10);
                    await waSleep(900);
                    const contactItem = Array.from(drawer.querySelectorAll('[data-testid="contact-list-key"], [data-testid="cell-frame-container"]'))
                        .find(el => digitsOf(el).includes(clean10));
                    if (contactItem) {
                        contactItem.click();
                        await waSleep(450);
                        if (currentChatMatches(clean10)) return { ok: true, alreadyOpen: false };
                        return { ok: false, wrongChat: true };
                    }
                }
                const backBtn = document.querySelector('[data-testid="back"], [aria-label="Back"], span[data-icon="back"]')?.closest('button, [role="button"]');
                if (backBtn) backBtn.click();
            }

            return { ok: false, reason: 'contact-not-found' };
        }

        chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
            if (!request) return;

            if (request.action === 'WHATSAPP_PING') {
                sendResponse({
                    ok: true,
                    version: (() => { try { return (chrome.runtime.getManifest() || {}).version || ''; } catch (_) { return ''; } })()
                });
                return false;
            }

            if (request.action === 'WHATSAPP_ATTACH_MEDIA') {
                attachJpegToWhatsApp(request.payload).then(result => sendResponse(result));
                return true;
            }

            if (request.action === 'WHATSAPP_OPEN_AND_ATTACH') {
                (async () => {
                    const p = request.payload || {};
                    if (p.imageDataUrl && !/^[6-9]\d{9}$/.test(String(p.phone || '').replace(/\D/g, '').slice(-10))) {
                        return sendResponse({ ok: false, error: 'recipient-number-required' });
                    }
                    if (p.phone) {
                        const switched = await switchChatWithoutReload(p.phone);
                        if (!switched.ok) {
                            return sendResponse({ ok: false, needNavigate: true, reason: switched.reason || 'switch-failed' });
                        }
                    }
                    const result = await attachJpegToWhatsApp(p);
                    sendResponse(result);
                })();
                return true;
            }
        });

        try {
            chrome.storage.local.get(['cm_pending_wa_share'], (res) => {
                const pending = res && res.cm_pending_wa_share;
                if (!pending || !pending.imageDataUrl) return;
                if (Date.now() - Number(pending.ts || 0) > 90000) {
                    chrome.storage.local.remove(['cm_pending_wa_share']);
                    return;
                }
                chrome.storage.local.remove(['cm_pending_wa_share']);
                (async () => {
                    const expectedPhone = String(pending.phone || '').replace(/\D/g, '').slice(-10);
                    if (!/^[6-9]\d{9}$/.test(expectedPhone)) return;
                    waTrustedNavPhone = expectedPhone;
                    const chatReady = await waitFor(() => currentChatMatches(expectedPhone), 25000, 500);
                    if (hasInvalidWhatsAppNumberPopup()) {
                        waTrustedNavPhone = '';
                        showWaShareStatus(`Ye number (+91 ${expectedPhone}) WhatsApp par registered nahi hai.`, true);
                        return;
                    }
                    if (!chatReady) {
                        waTrustedNavPhone = '';
                        showWaShareStatus(`WhatsApp me +91 ${expectedPhone} chat confirm nahi hui. Sahi chat manually kholkar dobara try karein; kuch send nahi hua.`, true);
                        return;
                    }
                    const result = await attachJpegToWhatsApp(pending, { composeTimeout: 25000 });
                    waTrustedNavPhone = '';
                    if (result.ok && result.preview) {
                        showWaShareStatus('Slip preview taiyaar hai. Chat header me number verify karke Send manually dabayein.');
                    } else {
                        showWaShareStatus('Slip preview attach nahi hui. Number verify karein; Send na dabayein aur share dobara try karein.', true);
                    }
                })();
            });
        } catch (_) { }
    }

    // ========================================================================
    // AUTO-CLOSE CONSENT CALLBACK TAB (http://localhost:9009/consent/callback)
    // ========================================================================
    (function initConsentCallbackAutoClose() {
        if (window.top !== window) return;
        const host = (location.hostname || '').toLowerCase();
        const path = (location.pathname || '').toLowerCase();
        if ((host !== 'localhost' && host !== '127.0.0.1') || location.port !== '9009' || !path.startsWith('/consent/callback')) {
            return;
        }
        let closed = false;
        let obs = null;
        function checkAndClose() {
            if (closed) return;
            const txt = (document.body?.innerText || '').replace(/\s+/g, ' ').trim();
            if (/authentication\s+successful/i.test(txt) && /you\s+can\s+close\s+this\s+window\s+now/i.test(txt)) {
                closed = true;
                try { if (obs) obs.disconnect(); } catch (_) { }
                setTimeout(() => {
                    try {
                        chrome.runtime.sendMessage({ action: 'CLOSE_SELF_TAB' }, () => {
                            void chrome.runtime.lastError;
                            try { window.close(); } catch (_) { }
                        });
                    } catch (_) {
                        try { window.close(); } catch (__) { }
                    }
                }, 600);
            }
        }
        const attachObserver = () => {
            if (closed || !document.body || obs) return;
            obs = new MutationObserver(checkAndClose);
            obs.observe(document.body, { childList: true, subtree: true, characterData: true });
        };
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', () => {
                checkAndClose();
                attachObserver();
            });
        } else {
            checkAndClose();
            attachObserver();
        }
    })();

})();
