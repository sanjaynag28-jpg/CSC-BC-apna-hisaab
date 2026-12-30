(() => {
  const prevPanel = document.getElementById("csp-helper-panel");
  const prevPos = prevPanel ? {
    left: prevPanel.style.left,
    top: prevPanel.style.top,
    right: prevPanel.style.right
  } : null;
  const wasHotReloaded = !!(window.__cspHelperCleanup || window.__cspHelperLoadedV025 || prevPanel);

  if (typeof window.__cspHelperCleanup === "function") {
    try { window.__cspHelperCleanup(); } catch (_) { }
  } else if (prevPanel) {
    prevPanel.remove();
  }
  window.__cspHelperLoadedV025 = true;

  const HOST = location.hostname.toLowerCase();
  const PORTAL = HOST.includes("csccloud.in") ? "web"
    : HOST.includes("digipaylite.in") ? "lite"
      : "other";
  const IS_DIGIPAY_WEB = PORTAL === "web";
  const IS_DIGIPAY_LITE = PORTAL === "lite";

  const norm = s => (s || "").replace(/\s+/g, " ").trim().toLowerCase();
  const visible = el => {
    if (!el || !(el.offsetWidth || el.offsetHeight || el.getClientRects().length)) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none" && parseFloat(cs.opacity || "1") > 0.05;
  };
  const inPanel = el => !!el?.closest?.("#csp-helper-panel,#csp-helper-settings,#csp-notif-overlay,#csp-notif-toast");
  const AUTO_SAVE_BLUR_DELAY_MS = 800;    // Wait 0.8s after leaving a field
  const MAX_LOGS = 300;
  let pendingLogs = [];
  let logFlushTimer = null;
  let saveTimer = null;
  let tabFillTimer = null;
  let popupSweepTimer = null;
  let selectedBank = "";
  let bankCategory = "";
  let suppressAutoSave = false;
  let lastFillAt = 0;
  let lastSavedSignature = "";
  let lastActiveTab = "";
  let autoSkipPopups = true;
  let extensionEnabled = false; // Stay completely stopped until loadPrefs() confirms enabled!
  let licenseAllowed = true;
  let licenseState = {allowed: true, configured: false, reason: "local", message: "", key: "", name: "", expires: "", notice: "", latestVersion: "", updateAvailable: false};
  let hooksAttached = false;
  let preferredDevice = "";
  let panelMode = "bar"; // "bar" (bottom single-line strip, default) or "panel" (box)
  let fontSizePx = 14;     // 12..19 px (bigger, crisp default)
  let autoSaveDelayMs = 2000; // 0 (manual only) or 1000..4000 ms
  let autoLogMode = "off"; // "off" (default, manual only) | "errors" | "always"
  let savedBoxPos = null;
  let autoClosedChangePwd = false;
  let autoNavigatedToAeps = false;
  let autoNavigatingNow = false;
  let closedLoginPopupThisLoad = false;
  let lastDeviceAutoSelectAt = 0;
  let lastConnectClickAt = 0;
  let lastVerifyClickAt = 0;
  let deviceConnectInProgress = false;
  let connectClickedOnThisScreen = false;
  let chooseDeviceEnteredAt = 0;
  let userOpenedProfileAt = 0;
  let lastTxAt = 0;
  let lastTxTab = "";
  let lastFilledTab = "";
  let pauseAutoUntilTabSwitch = false;
  let fallbackMobile = "9400000000";
  let fallbackMobileEnabled = true;
  let qShortcutEnabled = true;

  async function loadPrefs() {
    try {
      // 100% Live DB mode: purane browser caches (Aadhaar registry / CRM customer rows) hata dein
      try { await chrome.storage.local.remove(["cmKnownAadhaarMap", "cspCrmCustomersCache"]); } catch (_) { }
      const r = await chrome.storage.local.get([
        "cspAutoSkipPopups", "cspPreferredDevice", "cspPanelMode",
        "cspFontSizePx", "cspAutoSaveDelayMs", "cspExtensionEnabled", "cspAutoLogMode",
        "cspLicenseStatus", "cspFallbackMobile", "cspFallbackMobileEnabled", "cspQShortcutEnabled"
      ]);
      if (typeof r.cspAutoSkipPopups === "boolean") autoSkipPopups = r.cspAutoSkipPopups;
      extensionEnabled = typeof r.cspExtensionEnabled === "boolean" ? r.cspExtensionEnabled : false;
      if (typeof r.cspPreferredDevice === "string") preferredDevice = r.cspPreferredDevice;
      if (r.cspPanelMode === "bar" || r.cspPanelMode === "panel") panelMode = r.cspPanelMode;
      if (typeof r.cspFontSizePx === "number" && r.cspFontSizePx >= 12 && r.cspFontSizePx <= 19) fontSizePx = r.cspFontSizePx;
      if (typeof r.cspAutoSaveDelayMs === "number" && r.cspAutoSaveDelayMs >= 0 && r.cspAutoSaveDelayMs <= 10000) autoSaveDelayMs = r.cspAutoSaveDelayMs;
      if (r.cspAutoLogMode === "off" || r.cspAutoLogMode === "errors" || r.cspAutoLogMode === "always") autoLogMode = r.cspAutoLogMode;
      if (typeof r.cspFallbackMobile === "string" && /^\d{10}$/.test(r.cspFallbackMobile.trim())) fallbackMobile = r.cspFallbackMobile.trim();
      if (typeof r.cspFallbackMobileEnabled === "boolean") fallbackMobileEnabled = r.cspFallbackMobileEnabled;
      if (typeof r.cspQShortcutEnabled === "boolean") qShortcutEnabled = r.cspQShortcutEnabled;
      if (r.cspLicenseStatus && typeof r.cspLicenseStatus === "object") {
        licenseState = {...licenseState, ...r.cspLicenseStatus};
        licenseAllowed = licenseState.allowed !== false;
      }
    } catch (_) { }
  }
  try {
    chrome.storage.onChanged?.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes.cspFallbackMobile && /^\d{10}$/.test(String(changes.cspFallbackMobile.newValue || "").trim())) {
        fallbackMobile = String(changes.cspFallbackMobile.newValue).trim();
      }
      if (changes.cspFallbackMobileEnabled) fallbackMobileEnabled = changes.cspFallbackMobileEnabled.newValue !== false;
      if (changes.cspQShortcutEnabled) qShortcutEnabled = changes.cspQShortcutEnabled.newValue !== false;
    });
  } catch (_) { }
  async function savePrefs(patch) {
    try { await chrome.storage.local.set(patch); } catch (_) { }
  }

  function formatLogTime(ts = Date.now()) {
    const d = new Date(ts);
    const pad = (n, w = 2) => String(n).padStart(w, "0");
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
  }

  function maskPII(val) {
    const s = String(val || "").trim();
    if (!s) return "";
    const digits = s.replace(/\D/g, "");
    if (digits.length >= 6) return `len=${digits.length}(${digits.slice(0, 2)}**${digits.slice(-2)})`;
    return `len=${s.length}`;
  }

  let pendingLogsUrgent = false;

  async function flushLogs() {
    clearTimeout(logFlushTimer);
    logFlushTimer = null;
    if (!pendingLogs.length) return;
    const batch = pendingLogs.splice(0, pendingLogs.length);
    const urgent = pendingLogsUrgent;
    pendingLogsUrgent = false;
    const r = await send("CSP_LOG_PUSH", { entries: batch, urgent });
    if (!r.ok) {
      // Fallback directly to chrome.storage.local if background didn't answer
      try {
        const { cspDebugLogs } = await chrome.storage.local.get("cspDebugLogs");
        const list = Array.isArray(cspDebugLogs) ? cspDebugLogs : [];
        list.push(...batch);
        if (list.length > MAX_LOGS) list.splice(0, list.length - MAX_LOGS);
        await chrome.storage.local.set({ cspDebugLogs: list });
      } catch (_) { }
    }
  }

  function logEvent(level, event, details = null) {
    const line = `[${formatLogTime()}] [${level}] [${PORTAL}] ${event}` +
      (details ? ` | ${typeof details === "string" ? details : JSON.stringify(details)}` : "");
    pendingLogs.push(line);
    if (level === "ERROR" || level === "WARN") pendingLogsUrgent = true;
    if (pendingLogs.length >= 15 || pendingLogsUrgent) {
      flushLogs();
    } else if (!logFlushTimer) {
      logFlushTimer = setTimeout(flushLogs, 800);
    }
  }

  async function getAllLogsText() {
    await flushLogs();
    let list = [];
    try {
      const { cspDebugLogs } = await chrome.storage.local.get("cspDebugLogs");
      if (Array.isArray(cspDebugLogs)) list = cspDebugLogs;
    } catch (_) { }
    const ver = (() => { try { return chrome.runtime.getManifest().version; } catch (_) { return "0.2.5"; } })();
    const header = [
      `=== CSP Automation Helper Log (v${ver}) ===`,
      `Exported: ${new Date().toLocaleString()}`,
      `Page: ${location.origin}${location.pathname}`,
      `AutoSkip: ${autoSkipPopups} | PreferredDevice: ${preferredDevice || "none"}`,
      `Total Entries: ${list.length}`,
      `================================================`
    ];
    return [...header, ...list].join("\n");
  }

  async function copyLogs() {
    const text = await getAllLogsText();
    try {
      await navigator.clipboard.writeText(text);
      showStatus("✓ लॉग कॉपी हो गया! अब चैट में Paste कर दें।");
    } catch (_) {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.cssText = "position:fixed;opacity:0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      showStatus("✓ लॉग कॉपी हो गया! अब चैट में Paste कर दें।");
    }
  }

  async function downloadLogs() {
    await flushLogs();
    const r = await send("CSP_LOG_EXPORT_NOW");
    if (r.ok) {
      showStatus("✓ लॉग Downloads/CSP-Automation/csp-auto-log.txt में सेव हो गया।");
      return;
    }
    const text = await getAllLogsText();
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "csp-auto-log.txt";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showStatus("✓ लॉग Downloads/csp-auto-log.txt में सेव हो गया।");
  }

  async function clearLogs() {
    pendingLogs = [];
    pendingLogsUrgent = false;
    clearTimeout(logFlushTimer);
    logFlushTimer = null;
    await send("CSP_LOG_CLEAR");
    try { await chrome.storage.local.remove("cspDebugLogs"); } catch (_) { }
    showStatus("✓ पुराने लॉग साफ कर दिए गए।");
  }

  const onWinError = e => {
    if (String(e?.filename || "").includes("content.js") || String(e?.message || "").includes("csp")) {
      logEvent("ERROR", "window:error", { msg: e.message, line: e.lineno, col: e.colno });
    }
  };
  const onUnhandledRejection = e => {
    const reason = String(e?.reason?.stack || e?.reason?.message || e?.reason || "");
    if (reason.includes("content.js") || reason.includes("chrome-extension")) {
      logEvent("ERROR", "window:rejection", reason.slice(0, 240));
    }
  };
  window.addEventListener("error", onWinError);
  window.addEventListener("unhandledrejection", onUnhandledRejection);

  const send = (type, data, timeoutMs) => new Promise(resolve => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, error: "timeout", timeout: true });
    }, Number(timeoutMs) > 0 ? Number(timeoutMs) : 4500);
    const done = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    try {
      chrome.runtime.sendMessage({ type, data }, r => {
        if (chrome.runtime.lastError) {
          const msg = String(chrome.runtime.lastError.message || "");
          return done({ ok: false, error: msg, extInvalid: /invalidated/i.test(msg) });
        }
        done(r || { ok: false });
      });
    } catch (err) {
      const msg = String(err?.message || err || "");
      done({ ok: false, error: msg, extInvalid: /invalidated/i.test(msg) });
    }
  });
  const SESSION_FALLBACK_KEY = "cspCustomerSessionFallback";
  const SESSION_FALLBACK_TTL_MS = 30 * 60 * 1000;
  async function readSessionFallback() {
    const isFresh = (obj) => obj && typeof obj === "object" && (!obj.savedAt || Date.now() - Number(obj.savedAt) < SESSION_FALLBACK_TTL_MS);
    try {
      const r = await chrome.storage.local.get(SESSION_FALLBACK_KEY);
      if (r && isFresh(r[SESSION_FALLBACK_KEY])) {
        return r[SESSION_FALLBACK_KEY];
      }
      if (r && r[SESSION_FALLBACK_KEY]) {
        try { await chrome.storage.local.remove(SESSION_FALLBACK_KEY); } catch (_) { }
      }
    } catch (_) { }
    try {
      const raw = sessionStorage.getItem("__csp_session_fallback");
      if (raw) {
        const parsed = JSON.parse(raw) || {};
        if (isFresh(parsed)) return parsed;
        sessionStorage.removeItem("__csp_session_fallback");
      }
    } catch (_) { }
    return {};
  }
  async function writeSessionFallback(obj) {
    let saved = false;
    try { await chrome.storage.local.set({ [SESSION_FALLBACK_KEY]: obj || {} }); saved = true; } catch (_) { }
    try { sessionStorage.setItem("__csp_session_fallback", JSON.stringify(obj || {})); saved = true; } catch (_) { }
    return saved;
  }
  async function clearSessionFallback() {
    try { await chrome.storage.local.remove(SESSION_FALLBACK_KEY); } catch (_) { }
    try { sessionStorage.removeItem("__csp_session_fallback"); } catch (_) { }
  }
  async function getData() {
    const r = await send("CSP_SESSION_GET");
    if (r?.ok && r.data) return r.data;
    return await readSessionFallback();
  }
  async function saveData(patch) {
    const old = await getData();
    const next = { ...old, ...patch, savedAt: Date.now() };
    const localSaved = await writeSessionFallback(next);
    const r = await send("CSP_SESSION_SAVE", next);
    if (r.ok || localSaved) {
      selectedBank = next.bank ?? "";
      bankCategory = next.bankCategory ?? "";
      lastSavedSignature = JSON.stringify([next.mobile || "", next.aadhaar || "", next.bank || "", next.bankCategory || ""]);
      renderMemory(next, true);
      checkAadhaarForToolbar(next.aadhaar);
      showStatus("✓ डेटा अपने आप सेव हो गया।");
      logEvent("INFO", r.ok ? "save:ok" : "save:local_fallback", {
        mobile: maskPII(next.mobile),
        aadhaar: maskPII(next.aadhaar),
        bankCategory: next.bankCategory || "",
        bank: next.bank || ""
      });
      return true;
    } else {
      showStatus("डेटा सेव नहीं हो पाया। दोबारा प्रयास करें।");
      logEvent("ERROR", "save:fail", { keys: Object.keys(patch || {}) });
    }
    return false;
  }

  function ownFieldText(el) {
    const parts = [];
    if (el.id) {
      const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (l) parts.push(l.innerText);
    }
    if (el.labels) [...el.labels].forEach(l => parts.push(l.innerText));
    parts.push(el.getAttribute("aria-label"), el.getAttribute("placeholder"), el.getAttribute("name"), el.id);
    return norm(parts.join(" "));
  }

  function nearbyText(el) {
    const parts = [ownFieldText(el)];
    let node = el.parentElement;
    for (let i = 0; node && i < 4; i++, node = node.parentElement) {
      if (node.tagName === "FORM") break;
      const inputsInside = node.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), textarea');
      if (inputsInside.length > 1) break;
      if (node.innerText) parts.push(node.innerText.slice(0, 200));
    }
    return norm(parts.join(" "));
  }

  function isAmountField(el) {
    return /amount|रकम|राशि|rs\.?\s*100/i.test(nearbyText(el));
  }

  function isAadhaarLikeField(el) {
    const t = ownFieldText(el) + " " + nearbyText(el);
    return !/password|पासवर्ड/i.test(t) && /aadhaar|aadhar|\bvid\b|आधार|uid/i.test(t);
  }

  function isPasswordField(el) {
    const t = ownFieldText(el) + " " + nearbyText(el);
    if (/password|पासवर्ड/i.test(t)) return true;
    // Allow masked Aadhaar / VID input (type="password") on DigiPay Web
    return (el?.type || "").toLowerCase() === "password" && !isAadhaarLikeField(el);
  }

  function isDigiPayWeb() {
    return IS_DIGIPAY_WEB;
  }

  function isOtpOrAuthModalVisible() {
    const modals = document.querySelectorAll('.modal.show,[role="dialog"],.swal2-popup,.swal-modal,.mat-dialog-container,.mat-mdc-dialog-container,.cdk-overlay-pane');
    for (const m of modals) {
      if (!visible(m) || inPanel(m)) continue;
      const t = norm(m.innerText || m.textContent);
      if (/\b(otp|one\s*time\s*password|verify\s*otp|resend\s*otp|enter\s*otp|verification\s*code)\b/i.test(t)) {
        return true;
      }
    }
    return false;
  }

  function isLoginPage() {
    if (/login|signin|auth/i.test(location.pathname)) return true;
    // DigiPay Lite login lives at root "/" — detect login form or OTP modal
    if (isOtpOrAuthModalVisible()) return true;
    const hasPwd = [...document.querySelectorAll('input[type="password"]')].some(el => visible(el) && !inPanel(el));
    if (hasPwd) {
      const bodyTxt = norm((document.body?.innerText || "").slice(0, 3000));
      if (/welcome back|sign in|forgot password|remember me|enter username/i.test(bodyTxt)) return true;
    }
    return false;
  }

  function isAepsFormPage() {
    if (isLoginPage()) return false;
    if (IS_DIGIPAY_WEB) {
      // Strict URL check for DigiPay Web (digipayweb.csccloud.in)
      const path = location.pathname.toLowerCase();
      if (!/\/aeps\/(balance-enquiry|cash-withdrawal|mini-statement|cash-deposit)/i.test(path)) return false;
      if (/receipt|status|result|summary/i.test(path)) return false;
      return true;
    }
    if (IS_DIGIPAY_LITE) {
      // Strict URL + form check for DigiPay Lite (digipaylite.in)
      if (isChooseDevicePage()) return false;
      const bodyTxt = norm((document.body?.innerText || "").slice(0, 6000));
      const hasFormCue = /enter aadhaar|mobile no\.|select bank/i.test(bodyTxt);
      if (!hasFormCue) return false;
      const tabs = [...document.querySelectorAll('[role="tab"],.mat-tab-label,.mdc-tab,.nav-link,button,a')]
        .filter(el => visible(el) && !inPanel(el))
        .map(el => norm(el.innerText || el.textContent))
        .filter(t => t && t.length <= 35);
      return tabs.some(t => /balance enquiry|cash withdrawal|mini statement/i.test(t));
    }
    return false;
  }

  function visibleTextInputs() {
    return [...document.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"]), textarea')]
      .filter(el => visible(el) && !inPanel(el) && !el.disabled && !isPasswordField(el))
      .filter(el => !el.closest('header,.navbar,nav'))
      .filter(el => !["search"].includes((el.type || "").toLowerCase()) &&
        !el.matches('[role="combobox"]') &&
        !/search|bank search|select bank|search service|type here to search/i.test(norm((el.placeholder || "") + " " + (el.getAttribute("aria-label") || ""))));
  }

  function findField(kind, excludeEl = null) {
    const fields = visibleTextInputs().filter(el => el !== excludeEl && !isAmountField(el));
    const patterns = kind === "mobile"
      ? [/mobile/, /phone/, /मोबाइल/, /contact number/]
      : [/aadhaar/, /aadhar/, /\bvid\b/, /आधार/, /uid/];

    // 1. Direct accessible label, placeholder, name, or id.
    let found = fields.find(el => patterns.some(re => re.test(ownFieldText(el))));
    if (found) return found;

    // 2. Nearest single-field wrapper label text.
    found = fields.find(el => patterns.some(re => re.test(nearbyText(el))));
    if (found) return found;

    // 3. Fallback layout: Mobile is first and Aadhaar is second.
    const likely = fields.filter(el => {
      const t = nearbyText(el);
      return !/amount|bank|search|otp|pin|password|account|ifsc/i.test(t);
    });
    if (kind === "mobile" && likely.length >= 1) return likely[0];
    if (kind === "aadhaar") {
      if (excludeEl && likely.length >= 1) return likely[0];
      if (!excludeEl && likely.length >= 2) return likely[1];
    }
    return null;
  }

  function setNativeValue(el, value, dispatchBlur = true) {
    const prev = el.value;
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value); else el.value = value;
    try { el._valueTracker?.setValue(prev); } catch (_) { }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    if (dispatchBlur) el.dispatchEvent(new Event("blur", { bubbles: true }));
  }

  async function fillInputReliably(el, value, manual = false, opts = {}) {
    if ((!manual && !extensionEnabled) || !el || !value) return false;
    const wantDigits = value.replace(/\D/g, "");
    const typeOnly = !!opts.typeOnly;
    el.focus();
    if (!typeOnly) {
      setNativeValue(el, value, false);
      await sleep(60);
      if (!manual && !extensionEnabled) return false;
      if (el.value.replace(/\D/g, "") === wantDigits) {
        el.dispatchEvent(new Event("blur", { bubbles: true }));
        return true;
      }
    }

    // Fallback 1: Genuine browser insertText (1 digit at a time) — passes React onBeforeInput / inputType==="insertText" anti-paste checks
    el.focus();
    try { el.select?.(); } catch (_) { }
    try { document.execCommand("delete", false); } catch (_) { }
    setNativeValue(el, "", false);
    await sleep(30);
    if (!manual && !extensionEnabled) return false;

    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;

    for (const ch of value) {
      if (!manual && !extensionEnabled) return false;
      const code = /^[0-9]$/.test(ch) ? `Digit${ch}` : "";
      const keyCode = ch.charCodeAt(0);
      const keyOpts = { bubbles: true, cancelable: true, key: ch, code, keyCode, which: keyCode };
      el.dispatchEvent(new KeyboardEvent("keydown", keyOpts));
      el.dispatchEvent(new KeyboardEvent("keypress", keyOpts));

      const beforeLen = (el.value || "").length;
      let inserted = false;
      try { inserted = document.execCommand("insertText", false, ch); } catch (_) { }
      if (!inserted || (el.value || "").length === beforeLen) {
        const prev = el.value || "";
        const nextVal = prev + ch;
        try {
          el.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, data: ch, inputType: "insertText" }));
        } catch (_) { }
        if (setter) setter.call(el, nextVal); else el.value = nextVal;
        try { el._valueTracker?.setValue(prev); } catch (_) { }
        try {
          el.dispatchEvent(new InputEvent("input", { bubbles: true, data: ch, inputType: "insertText" }));
        } catch (_) {
          el.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }
      el.dispatchEvent(new KeyboardEvent("keyup", keyOpts));
      await sleep(18);
    }
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new Event("blur", { bubbles: true }));
    return el.value.replace(/\D/g, "") === wantDigits;
  }

  function realClick(el) {
    if (!el) return;
    try { el.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch (_) { }
    const opts = { bubbles: true, cancelable: true, view: window };
    try { el.dispatchEvent(new PointerEvent("pointerdown", opts)); } catch (_) { }
    try { el.dispatchEvent(new MouseEvent("mousedown", opts)); } catch (_) { }
    try { el.focus?.(); } catch (_) { }
    try { el.dispatchEvent(new PointerEvent("pointerup", opts)); } catch (_) { }
    try { el.dispatchEvent(new MouseEvent("mouseup", opts)); } catch (_) { }
    try { el.click(); } catch (_) { }
  }

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function showStatus(message) {
    const el = document.getElementById("csp-helper-status");
    if (el) {
      el.textContent = message;
      el.title = message;
    }
  }

  function renderMemory(data, saved = false) {
    const box = document.getElementById("csp-helper-memory-details");
    const state = document.getElementById("csp-helper-memory-state");
    if (box) {
      box.replaceChildren();
      const rows = [
        ["Mobile", data.mobile || "नहीं मिला"],
        ["Aadhaar", data.aadhaar || "नहीं मिला"],
        ["Bank Mode", data.bankCategory || (data.bank ? "Other" : "नहीं चुना")],
        ["Bank Name", data.bank || "नहीं चुना"]
      ];
      rows.forEach(([k, v]) => {
        const row = document.createElement("div");
        row.className = "csp-helper-memory-row";
        const a = document.createElement("span"); a.textContent = k;
        const b = document.createElement("strong"); b.textContent = v; b.title = v;
        row.append(a, b); box.append(row);
      });
    }
    if (state) {
      const has = !!(data.mobile || data.aadhaar || data.bank);
      state.textContent = has
        ? (saved ? "✓ डेटा सेव है" : "डेटा उपलब्ध")
        : "अभी कोई डेटा सेव नहीं है";
      state.classList.toggle("saved", has);
    }
  }

  async function refreshMemory() {
    const d = await getData();
    renderMemory(d, !!(d.mobile || d.aadhaar || d.bank));
    // Har baar force re-fetch karein taaki lock kabhi cache ki wajah se nauchte
    const domDigits = readLiveAadhaarDigits();
    checkAadhaarForToolbar(domDigits || d.aadhaar, { force: true });
  }

  // Aadhaar capture hote hi toolbar button ke liye turant DB check
  let lastToolbarAadhaarChecked = "";
  let toolbarAadhaarCheckSeq = 0;

  // Session-only "registered Aadhaar" registry (in-memory, NO browser cache).
  // API fail/timeout ho jaye to bhi isi page session me lock bana rahe.
  // Har baar asli data sirf live DB check se aata hai.
  let knownAadhaarMap = {};

  async function loadKnownAadhaarMap() {
    return knownAadhaarMap;
  }

  function getRegisteredAadhaar(digits) {
    const key = String(digits || "").replace(/\D/g, "").slice(-12);
    if (key.length !== 12) return null;
    return knownAadhaarMap[key] || null;
  }

  async function rememberRegisteredAadhaar(digits, customer) {
    const key = String(digits || "").replace(/\D/g, "").slice(-12);
    if (key.length !== 12) return;
    const c = customer || {};
    knownAadhaarMap[key] = {
      CustomerID: c.CustomerID ?? c.CustomerId ?? null,
      CustomerName: c.CustomerName || "",
      Phone: c.Phone || "",
      at: Date.now()
    };
    const keys = Object.keys(knownAadhaarMap);
    if (keys.length > 500) {
      keys.sort((a, b) => (knownAadhaarMap[a]?.at || 0) - (knownAadhaarMap[b]?.at || 0));
      keys.slice(0, keys.length - 500).forEach((k) => delete knownAadhaarMap[k]);
    }
  }

  async function forgetRegisteredAadhaar(digits) {
    const key = String(digits || "").replace(/\D/g, "").slice(-12);
    if (key.length !== 12) return;
    delete knownAadhaarMap[key];
  }

  // Ek hi Aadhaar ke liye baar-baar toast na aaye (input + periodic scan dono se aata hai).
  // Aadhaar field clear hone par reset hota hai, taaki dobara type karne par toast aaye.
  let lastNotifiedAadhaar = "";

  function notifyRegisteredCustomer(customer) {
    const c = customer || {};
    const aad = String(c.AadhaarNumber || lastToolbarAadhaarChecked || "").replace(/\D/g, "").slice(-12);
    if (aad && aad === lastNotifiedAadhaar) return;
    lastNotifiedAadhaar = aad;
    logEvent("INFO", "notify:registeredCustomer", { customerId: c.CustomerID || null });
    showAddCustomerToast(
      "info",
      "🔒 Customer Pehle Se Maujood Hai",
      `${c.CustomerName || "Yeh grahak"}${c.CustomerID ? ` (ID #${c.CustomerID})` : ""}${c.Phone ? ` · Mobile ${c.Phone}` : ""} — naya customer add karne ki zaroorat nahi.`
    );
  }

  // Background message fail ho jaye (purana extension load / port closed) to seedha API se check
  async function directCrmGet(path, timeoutMs = 4000) {
    let bases = [];
    try {
      const cfg = await chrome.storage.local.get("cm_server_url");
      const configured = String(cfg?.cm_server_url || "").trim().replace(/\/+$/, "");
      if (configured) bases.push(configured);
    } catch (_) { }
    ["http://127.0.0.1:4000", "http://localhost:4000", "http://127.0.0.1:3000", "http://localhost:3000"]
      .forEach((b) => { if (!bases.includes(b)) bases.push(b); });

    for (const base of bases) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const resp = await fetch(`${base}${path}`, {
          method: "GET",
          credentials: "omit",
          cache: "no-store",
          headers: { Accept: "application/json" },
          signal: ctrl.signal
        });
        clearTimeout(timer);
        if (!resp.ok) continue;
        const json = await resp.json().catch(() => null);
        if (json && json.success) return json;
      } catch (_) {
        clearTimeout(timer);
      }
    }
    return null;
  }

  // CSP form me jo Aadhaar hai (masked ho to liveAadhaarDigits buffer se) 12 digit nikalo
  function readLiveAadhaarDigits() {
    const mobileEl = findField("mobile");
    const aadhaarEl = findField("aadhaar", mobileEl);
    const fieldDigits = String(aadhaarEl?.value || "").replace(/\D/g, "");
    const buf = String(liveAadhaarDigits || "").replace(/\D/g, "");
    // Field me poora 12 digit saaf dikh raha ho to wahi sach hai
    if (fieldDigits.length >= 12) return fieldDigits.slice(-12);
    // Masked field: buffer sirf tab use karo jab uska tail field ke visible digits se match kare
    const visibleTail = fieldDigits.slice(-4);
    if (buf.length >= 12 && (!visibleTail || buf.endsWith(visibleTail))) return buf.slice(-12);
    return "";
  }

  function checkAadhaarFromDom() {
    if (isLoginPage()) return;
    const digits = readLiveAadhaarDigits();
    // Har 3.5s scan par bhi DB se force re-fetch karein — taaki save ke baad lock
    // cache ki wajah se na chute, aur popup band hone ke baad bhi laga rahe.
    // notify: true - Web par fill MAIN world se hota hai isliye toast yahan se bhi
    // aana chahiye (throttle same Aadhaar par duplicate nahi hone deta).
    if (digits) checkAadhaarForToolbar(digits, { force: true, notify: true });
    else if (lastToolbarAadhaarChecked) checkAadhaarForToolbar("");
  }

  async function checkAadhaarForToolbar(rawAadhaar, opts) {
    const notify = !!opts?.notify;
    const force = !!opts?.force;
    const digits = String(rawAadhaar || "").replace(/\D/g, "").slice(-12);
    if (digits.length !== 12) {
      ++toolbarAadhaarCheckSeq; // chalu request ka purana response ignore ho
      const prevDigits = lastToolbarAadhaarChecked;
      lastToolbarAadhaarChecked = "";
      lastNotifiedAadhaar = ""; // field clear - agli baar phir toast ho sakta hai
      // DigiPay field ko mask/clear kar de to DOM se digits gayab ho jaate hain.
      // Agar pehle check hua Aadhaar registered hai to lock banaye rakhein.
      const prevKnown = prevDigits ? getRegisteredAadhaar(prevDigits) : null;
      if (prevKnown) setAddCustomerBtnState(true, prevKnown);
      else setAddCustomerBtnState(false);
      return;
    }
    if (digits === lastToolbarAadhaarChecked && !force) {
      // Panel dobara bana ho to bhi red/lock state wapas lagao
      setAddCustomerBtnState(addCustomerExists, toolbarCustomerInfo);
      return;
    }

    await loadKnownAadhaarMap();

    // Pehle local registry dekho — network fail ho to bhi lock turant lage
    const known = getRegisteredAadhaar(digits);
    if (known) {
      setAddCustomerBtnState(true, known);
      if (notify) notifyRegisteredCustomer(known);
    }

    const seq = ++toolbarAadhaarCheckSeq;
    lastToolbarAadhaarChecked = digits;

    const directPromise = directCrmGet(`/api/customers/check-aadhaar?aadhaar=${encodeURIComponent(digits)}`, 4000).catch(() => null);
    let res = null;
    try {
      res = await send("CRM_CHECK_AADHAAR", { value: digits }, 6000);
    } catch (_) { }
    if (!res?.ok || !res.data) {
      const direct = await directPromise;
      if (direct) res = { ok: true, data: direct };
    }
    if (seq !== toolbarAadhaarCheckSeq) return; // purana response ignore

    if (!res?.ok || !res.data) {
      // Server offline / timeout — registry ka lock mat todo, sirf retry schedule karo
      logEvent("WARN", "toolbarAadhaar:fail", { error: String(res?.error || "no response").slice(0, 120) });
      if (notify) showStatus("⚠ Aadhaar check nahi hua — internet/server connection dekhein.");
      if (!getRegisteredAadhaar(digits)) setAddCustomerBtnState(false);
      lastToolbarAadhaarChecked = "";
      return;
    }

    if (res.data.exists) {
      const c = res.data.customer || {};
      setAddCustomerBtnState(true, c || null);
      rememberRegisteredAadhaar(digits, c);
      logEvent("INFO", "toolbarAadhaar:registered", { customerId: c.CustomerID });
      if (notify) notifyRegisteredCustomer(c);
    } else {
      // Abhi abhi add/save hua Aadhaar server replica lag ki wajah se na mile to
      // bhi lock na chute. 2 minute baad normal unlock ho jayega.
      const knownRec = getRegisteredAadhaar(digits);
      const recentlySaved = knownRec && (Date.now() - (knownRec.at || 0) < 2 * 60 * 1000);
      if (recentlySaved) {
        setAddCustomerBtnState(true, knownRec);
        logEvent("INFO", "toolbarAadhaar:notYetSynced", { customerId: knownRec.CustomerID });
      } else {
        forgetRegisteredAadhaar(digits);
        setAddCustomerBtnState(false);
      }
    }
  }

  function isCustomerField(el) {
    if (!el || inPanel(el) || !isAepsFormPage()) return false;
    const mobileEl = findField("mobile");
    const aadhaarEl = findField("aadhaar", mobileEl);
    return el === mobileEl || el === aadhaarEl;
  }

  let liveAadhaarDigits = "";

  // Toolbar ka "+ नया ग्राहक" button — Aadhaar pehle se registered mile to RED + LOCK ho jata hai
  let addCustomerBtn = null;
  let addCustomerExists = false;
  let toolbarCustomerInfo = null;

  function isMaskedValue(val) {
    return /[xX*•]/.test(String(val || ""));
  }

  function formatAadhaarDigits(digits) {
    // Project ke formatAadhaarDisplay jaisa: 1234 5678 9012 (space, dash nahi)
    if (digits.length === 12) return `${digits.slice(0, 4)} ${digits.slice(4, 8)} ${digits.slice(8, 12)}`;
    return digits;
  }

  // Aadhaar (12 digit) ka Verhoeff checksum check.
  // Portal "invalid Aadhaar" deta hai to pehle hi pata chal jaye ki number me typo hai.
  function isAadhaarChecksumValid(digits) {
    const s = String(digits || "").replace(/\D/g, "");
    if (s.length !== 12) return true; // VID / adhura number - yahan validate nahi karte
    const d = [
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
      [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
      [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
      [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]
    ];
    const p = [
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
      [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
      [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8]
    ];
    let c = 0;
    const rev = s.split("").reverse().map(Number);
    for (let i = 0; i < rev.length; i++) c = d[c][p[i % 8][rev[i]]];
    return c === 0;
  }

  // Project ke app.js toTitleCaseWords() jaisa: pehla akshar + space/bracket ke baad pehla akshar capital
  function toTitleCaseWords(str) {
    if (!str) return "";
    return str.replace(/(^|[\s\(\[\{])\p{L}/gu, (m) => m.toUpperCase());
  }

  function applyTitleCaseToInput(el) {
    if (!el) return;
    const val = String(el.value || "");
    const titleCased = toTitleCaseWords(val);
    if (titleCased === val) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    el.value = titleCased;
    try {
      if (start !== null && end !== null) el.setSelectionRange(start, end);
    } catch (_) { }
  }

  function pickValidMobile(raw, fallback) {
    const s = (raw || "").trim();
    if (!s || isMaskedValue(s)) return fallback || "";
    const digits = s.replace(/\D/g, "");
    if (digits.length < 10 && (fallback || "").replace(/\D/g, "").length >= 10) return fallback;
    return s;
  }

  function pickValidAadhaar(raw, fallback) {
    const s = (raw || "").trim();
    // If DigiPay Lite masked the input live as user typed (e.g., XXXX-XXXX-5855), use live keystroke buffer
    if (s && isMaskedValue(s)) {
      const trailingDigits = s.replace(/\D/g, "");
      if (liveAadhaarDigits.length >= 12 && (!trailingDigits || liveAadhaarDigits.endsWith(trailingDigits))) {
        logEvent("INFO", "save:capturedMaskedAadhaar", { digitsLen: liveAadhaarDigits.length });
        return formatAadhaarDigits(liveAadhaarDigits);
      }
      logEvent("INFO", "save:skipMaskedAadhaar", { rawLen: s.length, bufLen: liveAadhaarDigits.length });
      return fallback || "";
    }
    if (!s) return fallback || "";
    const digits = s.replace(/\D/g, "");
    if (digits.length >= 12) liveAadhaarDigits = digits;
    if (digits.length < 12 && (fallback || "").replace(/\D/g, "").length >= 12) return fallback;
    return s;
  }

  async function autoSaveFields() {
    if (suppressAutoSave || !isAepsFormPage()) return;
    const mobileEl = findField("mobile");
    const aadhaarEl = findField("aadhaar", mobileEl);
    const old = await getData();
    const rawMobile = mobileEl?.value?.trim() || "";
    const rawAadhaar = aadhaarEl?.value?.trim() || "";
    const mobile = pickValidMobile(rawMobile, old.mobile);
    const aadhaar = pickValidAadhaar(rawAadhaar, old.aadhaar);
    const domBank = readCurrentlySelectedBankFromDOM(mobileEl, aadhaarEl);
    const bank = (bankCategory !== "Major" && domBank) ? domBank : (selectedBank || domBank || old.bank || "");
    const category = (bankCategory !== "Major" && domBank) ? "Other" : (bankCategory || old.bankCategory || "");
    const signature = JSON.stringify([mobile, aadhaar, bank, category]);
    if (signature === lastSavedSignature) {
      if (mobile || aadhaar || bank) showStatus("✓ डेटा पहले से सेव है।");
      return;
    }
    if (!mobile && !aadhaar && !bank) return;
    await saveData({ mobile, aadhaar, bank, bankCategory: category });
  }

  function scheduleAutoSave(delay = autoSaveDelayMs, typing = false) {
    if (suppressAutoSave || autoSaveDelayMs === 0) return;
    clearTimeout(saveTimer);
    if (typing) {
      const sec = Math.round(delay / 1000);
      showStatus(`टाइपिंग पूरी होने का इंतज़ार… (${sec} सेकंड बाद सेव होगा)`);
    }
    saveTimer = setTimeout(autoSaveFields, delay);
  }

  const onKeyDown = e => {
    if (suppressAutoSave || !isAepsFormPage() || inPanel(e.target)) return;
    if (!e.target?.matches?.("input,textarea")) return;
    const mobileEl = findField("mobile");
    const aadhaarEl = findField("aadhaar", mobileEl);
    if (e.target !== aadhaarEl) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (/^[0-9]$/.test(e.key)) {
      const val = aadhaarEl.value || "";
      const allSelected = aadhaarEl.selectionStart === 0 && aadhaarEl.selectionEnd === val.length && val.length > 0;
      if (!val || allSelected) liveAadhaarDigits = "";
      if (liveAadhaarDigits.length < 16) liveAadhaarDigits += e.key;
    } else if (e.key === "Backspace" || e.key === "Delete") {
      const val = aadhaarEl.value || "";
      const allSelected = aadhaarEl.selectionStart === 0 && aadhaarEl.selectionEnd === val.length;
      if (val.length <= 1 || allSelected) liveAadhaarDigits = "";
      else liveAadhaarDigits = liveAadhaarDigits.slice(0, -1);
    }
  };
  const onPaste = e => {
    if (suppressAutoSave || !isAepsFormPage() || inPanel(e.target)) return;
    const mobileEl = findField("mobile");
    const aadhaarEl = findField("aadhaar", mobileEl);
    if (e.target !== aadhaarEl) return;
    const pasted = (e.clipboardData?.getData("text") || "").replace(/\D/g, "");
    if (pasted.length >= 12) liveAadhaarDigits = pasted.slice(0, 16);
  };
  const onInput = e => {
    if (e.target.matches?.("input,textarea") && isCustomerField(e.target)) {
      pauseAutoUntilTabSwitch = false;
      const mobileEl = findField("mobile");
      const aadhaarEl = findField("aadhaar", mobileEl);
      if ((e.target.value || "").trim() === "") {
        if (e.target === aadhaarEl) liveAadhaarDigits = "";
      }
      // Aadhaar 12 digit complete hote hi TURANT toolbar button ke liye DB check
      if (e.target === aadhaarEl) {
        const raw = readLiveAadhaarDigits();
        // Har naye capture par force re-fetch (same Aadhaar dobara type kiya ho to bhi)
        if (raw.length >= 12) checkAadhaarForToolbar(raw.slice(-12), { notify: true, force: true });
        else checkAadhaarForToolbar("");
      }
      scheduleAutoSave(autoSaveDelayMs, true);
    }
  };
  const onFieldChange = e => {
    if (!e.target?.matches?.("input,textarea") || !isAepsFormPage()) return;
    if (isCustomerField(e.target)) {
      scheduleAutoSave(AUTO_SAVE_BLUR_DELAY_MS, false);
      return;
    }
    const mobileEl = findField("mobile");
    const aadhaarEl = findField("aadhaar", mobileEl);
    const bankInput = findBankInput(findBankToggle("Other"), mobileEl, aadhaarEl);
    if (bankInput && e.target === bankInput) {
      const val = bankInput.value?.trim();
      if (val && val.length >= 3) rememberBankOption(val);
    }
  };
  const onFocusOut = e => {
    if (!e.target?.matches?.("input,textarea") || !isAepsFormPage()) return;
    if (isCustomerField(e.target)) {
      scheduleAutoSave(AUTO_SAVE_BLUR_DELAY_MS, false);
      return;
    }
    const mobileEl = findField("mobile");
    const aadhaarEl = findField("aadhaar", mobileEl);
    const bankInput = findBankInput(findBankToggle("Other"), mobileEl, aadhaarEl);
    if (bankInput && e.target === bankInput) {
      const val = bankInput.value?.trim();
      if (val && val.length >= 3) setTimeout(() => rememberBankOption(bankInput.value?.trim()), 150);
    }
  };

  function clickTab(label, manual = true) {
    if (!licenseAllowed) return false;
    if (!manual && !extensionEnabled) return false;
    const wanted = norm(label);
    const selectors = ['[role="tab"]', '.mat-tab-label', '.mdc-tab', '[data-bs-toggle="tab"]', '[data-toggle="tab"]', '.nav-link', '.nav-tabs a', '.nav-item a', 'button', 'a'];
    let candidates = [...new Set(selectors.flatMap(s => [...document.querySelectorAll(s)]))]
      .filter(el => visible(el) && !inPanel(el))
      .map(el => ({ el, text: norm(el.innerText || el.textContent) }))
      .filter(x => x.text === wanted || x.text.includes(wanted));
    // Fallback for DigiPay Web pill tabs / dashboard cards rendered as div/span/li
    if (!candidates.length) {
      candidates = [...document.querySelectorAll('div,span,li,p')]
        .filter(el => visible(el) && !inPanel(el))
        .map(el => ({ el, text: norm(el.innerText || el.textContent), depth: el.querySelectorAll("*").length }))
        .filter(x => x.text === wanted && x.depth <= 3)
        .sort((a, b) => a.depth - b.depth);
    }
    if (!candidates.length) {
      // On DigiPay Web (e.g. /receipt or collapsed sidebar), expand AePS Services or navigate to exact route
      if (IS_DIGIPAY_WEB) {
        const routeMap = {
          "balance enquiry": "/aeps/balance-enquiry",
          "cash withdrawal": "/aeps/cash-withdrawal",
          "mini statement": "/aeps/mini-statement",
          "cash deposit": "/aeps/cash-deposit"
        };
        const aepsMenu = findSidebarItem("AePS Services");
        if (aepsMenu) {
          realClick(aepsMenu);
          setTimeout(() => {
            const sub = findSidebarItem(label);
            if (sub) {
              pauseAutoUntilTabSwitch = false;
              lastFilledTab = "";
              realClick(sub);
              logEvent("INFO", "tab:sidebarClick", { label, manual });
              if (manual || extensionEnabled) setTimeout(() => autoFillCurrentForm(manual, true), 700);
            } else if (routeMap[wanted]) {
              logEvent("INFO", "tab:routeNav", { label, route: routeMap[wanted], manual });
              location.href = routeMap[wanted];
            }
          }, 300);
          return true;
        }
        if (routeMap[wanted]) {
          logEvent("INFO", "tab:routeNav", { label, route: routeMap[wanted], manual });
          location.href = routeMap[wanted];
          return true;
        }
      }
      logEvent("WARN", "tab:notFound", { label, path: location.pathname });
      return false;
    }
    candidates.sort((a, b) => Number(b.text === wanted) - Number(a.text === wanted) || a.text.length - b.text.length);
    pauseAutoUntilTabSwitch = false;
    lastFilledTab = "";
    realClick(candidates[0].el);
    logEvent("INFO", "tab:click", { label, matched: candidates[0].text, manual });
    if (manual || extensionEnabled) setTimeout(() => autoFillCurrentForm(manual, true), 700);
    return true;
  }

  const MAJOR_BANKS = ["SBI", "ICICI", "Kotak", "PNB", "BOB", "Paytm"];
  const OPTION_SELECTOR = 'mat-option,[role="option"],ngb-typeahead-window button,typeahead-container button,.dropdown-item,.mat-option,.mat-mdc-option,.ng-option,.ant-select-item-option,.select2-results__option,.MuiAutocomplete-option,.MuiMenuItem-root,[class*="option"],[class*="Option"],[class*="menu-item"],[class*="list-item"],[role="listbox"] > *,.cdk-overlay-pane li,.cdk-overlay-pane button,li';

  function isOtherText(t) {
    return /^(bank\s+)?others?(\s+banks?)?$/i.test(norm(t));
  }

  function findBankToggle(text) {
    const wanted = norm(text);
    const matchText = wanted === "other"
      ? t => isOtherText(t)
      : t => norm(t) === wanted;

    // 1. Standard clickable elements
    const primary = [...document.querySelectorAll('button,a,[role="button"],[role="radio"],label')]
      .filter(el => visible(el) && !inPanel(el) && !el.closest('nav,[role="tablist"],.navbar,.sidebar,aside,header'))
      .filter(el => matchText(el.innerText || el.textContent));
    if (primary.length) return primary[0];

    // 2. Card / chip / custom div, span, p, li (prefer innermost/smallest match)
    const fallback = [...document.querySelectorAll('div,span,p,li')]
      .filter(el => visible(el) && !inPanel(el) && !el.closest('nav,[role="tablist"],.navbar,.sidebar,aside,header'))
      .filter(el => {
        const t = norm(el.innerText || el.textContent);
        return t && t.length <= 30 && matchText(t);
      });
    if (!fallback.length) return null;
    fallback.sort((a, b) => a.querySelectorAll("*").length - b.querySelectorAll("*").length);
    return fallback[0];
  }

  function findBankInput(otherEl, mobileEl, aadhaarEl) {
    const inputs = [...document.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"]):not([type="password"])')]
      .filter(el => visible(el) && !inPanel(el) && !el.disabled && !isPasswordField(el) && el !== mobileEl && el !== aadhaarEl && !isAmountField(el))
      .filter(el => !el.closest('nav,.navbar,.sidebar,aside,header'))
      .filter(el => !/search service|type here to search/i.test(ownFieldText(el)));

    if (!inputs.length) return null;

    // 1. Direct bank/search attributes or nearby "Select Bank" label
    const explicit = inputs.find(el => /select\s*bank|bank|search|choose/i.test(
      norm(ownFieldText(el) + " " + nearbyText(el) + " " + (el.getAttribute("role") || ""))
    ));
    if (explicit) return explicit;

    // 2. Geometrically directly below the "Other" bank chip
    if (otherEl && visible(otherEl)) {
      const or = otherEl.getBoundingClientRect();
      const below = inputs
        .map(el => ({ el, r: el.getBoundingClientRect() }))
        .filter(x => x.r.top >= or.top - 5 && x.r.top <= or.bottom + 160)
        .sort((a, b) => a.r.top - b.r.top);
      if (below.length) return below[0].el;
    }

    // 3. Visible input below Aadhaar field (before Amount)
    if (aadhaarEl && visible(aadhaarEl)) {
      const ar = aadhaarEl.getBoundingClientRect();
      const afterAadhaar = inputs
        .map(el => ({ el, r: el.getBoundingClientRect() }))
        .filter(x => x.r.top > ar.bottom - 5)
        .sort((a, b) => a.r.top - b.r.top);
      if (afterAadhaar.length) return afterAadhaar[0].el;
    }
    return null;
  }

  function optionElementFrom(target) {
    const opt = target.closest?.(OPTION_SELECTOR);
    if (!opt || inPanel(opt)) return null;
    if (opt.closest('nav,[role="tablist"],.nav,.nav-tabs,.navbar,.sidebar,aside,header')) return null;
    if (opt.matches('[role="tab"],.nav-item,.nav-link,.mat-tab-label,.mdc-tab') || opt.querySelector?.('[role="tab"],.nav-link')) return null;
    const txt = (opt.innerText || opt.textContent || "").trim();
    if (!txt || txt.length > 140 || txt.split("\n").length > 3) return null;
    return opt;
  }

  function readCurrentlySelectedBankFromDOM(mobileEl = null, aadhaarEl = null) {
    // Native <select>
    const selects = [...document.querySelectorAll("select")].filter(el => visible(el) && !inPanel(el));
    for (const sel of selects) {
      const opt = sel.selectedOptions?.[0];
      const val = (opt?.textContent || "").trim();
      if (val && opt?.value && !/^(select|choose|--)/i.test(val)) return val;
    }
    // Bank autocomplete / text input right below "Other"
    const mEl = mobileEl || findField("mobile");
    const aEl = aadhaarEl || findField("aadhaar", mEl);
    const bankInput = findBankInput(findBankToggle("Other"), mEl, aEl);
    if (bankInput) {
      const val = (bankInput.value || "").trim();
      if (val && val.length >= 3 && !/^(select|choose|other|--)/i.test(val)) return val;
    }
    // Custom dropdown selected value (ng-select, react-select, select2, ant-select, mat-select)
    const valueEls = [...document.querySelectorAll('.ng-value-label,[class*="singleValue"],.select2-selection__rendered,.ant-select-selection-item,.mat-select-value-text,.mat-mdc-select-value-text')]
      .filter(el => visible(el) && !inPanel(el));
    for (const el of valueEls) {
      const val = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
      if (val && val.length >= 2 && val.length <= 120 && !/^(select|choose|other|--)/i.test(val)) return val;
    }
    return "";
  }

  function isValidBankName(name) {
    const clean = (name || "").replace(/\s+/g, " ").trim();
    if (!clean || clean.length < 2 || clean.length > 120) return false;
    if (/^(others?(\s+banks?)?|select.*bank|choose.*bank|bank|balance enquiry|cash withdrawal|mini statement|aadhaar pay|dashboard|home|logout|profile|reports?|--.*|rs\.?\s*\d[\d,]*|\d[\d,]*)$/i.test(clean)) return false;
    if (/aapko\s+(lena|dena)\s+hai|udhaar|debit|jama|credit|khata|aadhaar|mobile|amount|customer|grahak|password|login|otp|wallet|commission|receipt|status|success|failed|connect\s+device|please\s+wait/i.test(clean)) return false;
    if (MAJOR_BANKS.some(x => norm(x) === norm(clean))) return true;
    return /\b(bank|gramin|grameen|sahakari|co-?op|cooperative|kshetriya|payments?|finance|financial|rural|ippb|fino|airtel|jio|paytm|baroda|punjab|maharashtra|canara|hdfc|icici|axis|kotak|idbi|idfc|indusind|federal|bandhan|uco|saraswat|utkarsh|ujjivan|equitas|esaf|suryoday|fincare|shivalik|aryavart|prathama|sarva|kisan|urban|central|union|indian|state)\b/i.test(clean);
  }

  async function rememberBankOption(name) {
    if (suppressAutoSave || !isAepsFormPage()) return;
    const clean = (name || "").replace(/\s+/g, " ").trim();
    if (!isValidBankName(clean)) return;
    if (clean === selectedBank && bankCategory === "Other") return;
    selectedBank = clean;
    bankCategory = "Other";
    // "Other" is the required category toggle; the chosen bank is a separate value.
    await saveData({ bank: clean, bankCategory: "Other" });
  }

  // Capture bank dropdown selection on mousedown BEFORE React/Angular/Select2 closes & unmounts the menu
  const onMouseDown = e => {
    if (suppressAutoSave || inPanel(e.target) || !isAepsFormPage()) return;
    const opt = optionElementFrom(e.target);
    if (opt && visible(opt)) {
      const optTxt = (opt.innerText || opt.textContent || "").trim().split("\n")[0];
      if (!isOtherText(optTxt) && !MAJOR_BANKS.some(x => norm(x) === norm(optTxt))) {
        setTimeout(() => rememberBankOption(optTxt), 60);
      }
    }
  };

  const onClick = e => {
    if (suppressAutoSave || inPanel(e.target)) return;

    // Track if user clicked top-right profile menu (so manual Change Password isn't auto-closed)
    if (e.target.closest?.('header,.navbar,[class*="header" i],[class*="profile" i]')) {
      userOpenedProfileAt = Date.now();
    }

    // Track if user clicked CAPTURE / Customer scan and proceed -> pause auto-actions until user switches tab!
    const actionBtn = e.target.closest?.('button,a,[role="button"],input[type="button"],input[type="submit"]');
    const actionTxt = norm(actionBtn?.innerText || actionBtn?.value || "");
    if (e.isTrusted && /^connect device$/i.test(actionTxt) && isChooseDevicePage()) {
      connectClickedOnThisScreen = true;
      lastConnectClickAt = Date.now();
      logEvent("INFO", "device:userConnectClick");
      showStatus("⏳ 'Connect Device' दबाया गया — डिवाइस कनेक्ट होने का इंतज़ार…");
      return;
    }
    if (e.isTrusted && /please verify identity/i.test(actionTxt) && isChooseDevicePage()) {
      lastVerifyClickAt = Date.now();
      logEvent("INFO", "device:userVerifyClick");
      return;
    }
    if (/^(capture|customer scan and proceed|scan and proceed|proceed|submit|withdraw|check balance)$/i.test(actionTxt) && isAepsFormPage()) {
      lastTxAt = Date.now();
      lastTxTab = getActiveTabSignature();
      lastFilledTab = lastTxTab;
      pauseAutoUntilTabSwitch = true;
      clearTimeout(tabFillTimer);
      logEvent("INFO", "tx:triggered", { btn: actionTxt, tab: lastTxTab });
      return;
    }

    const clickable = e.target.closest?.('button,a,[role="button"],[role="tab"],[role="radio"],label,.mat-tab-label,.mdc-tab,li,div');
    const txt = norm(clickable?.innerText || "");
    const insideModal = !!e.target.closest?.('.modal,[role="dialog"],.swal2-popup,.swal-modal,.mat-dialog-container,.mat-mdc-dialog-container');
    if (!insideModal && txt && txt.length <= 30 && /^(balance enquiry|cash withdrawal|mini statement|cash deposit)$/i.test(txt)) {
      const currentTab = getActiveTabSignature();
      if (txt !== currentTab) {
        pauseAutoUntilTabSwitch = false;
        lastFilledTab = "";
        if (extensionEnabled) setTimeout(() => autoFillCurrentForm(false), 700);
      }
      return;
    }

    if (!isAepsFormPage()) return;

    // Check bank toggle ("Other" or Major banks) by walking up from e.target (handles img/span/button/div chips)
    let chipCursor = e.target;
    for (let depth = 0; depth < 4 && chipCursor && chipCursor !== document.body && !inPanel(chipCursor); depth++, chipCursor = chipCursor.parentElement) {
      if (chipCursor.closest?.('nav,.navbar,.sidebar,aside,header')) break;
      const chipTxt = norm(cleanTextWithoutIcons(chipCursor) || chipCursor.getAttribute?.('alt') || "");
      if (!chipTxt || chipTxt.length > 30) continue;
      if (isOtherText(chipTxt)) {
        bankCategory = "Other";
        const wasMajor = MAJOR_BANKS.some(x => norm(x) === norm(selectedBank));
        if (wasMajor) selectedBank = "";
        saveData(wasMajor ? { bankCategory: "Other", bank: "" } : { bankCategory: "Other" });
        return;
      }
      const major = MAJOR_BANKS.find(x => norm(x) === chipTxt);
      if (major) {
        selectedBank = major;
        bankCategory = "Major";
        saveData({ bank: major, bankCategory: "Major" });
        return;
      }
    }

    const opt = optionElementFrom(e.target);
    if (opt && visible(opt)) {
      const optTxt = (opt.innerText || opt.textContent || "").trim().split("\n")[0];
      setTimeout(() => rememberBankOption(optTxt), 80);
    }
  };

  const onSelectChange = e => {
    if (suppressAutoSave || inPanel(e.target) || !isAepsFormPage()) return;
    if (e.target instanceof HTMLSelectElement) {
      const val = e.target.selectedOptions?.[0]?.textContent?.trim();
      if (val && !/^(select|choose|--)/i.test(val)) rememberBankOption(val);
    }
  };

  function findBankOptionElement(bankName) {
    const wanted = norm(bankName);
    if (!wanted) return null;
    const candidates = [...document.querySelectorAll(OPTION_SELECTOR)]
      .filter(el => visible(el) && !inPanel(el) && !el.closest('nav,[role="tablist"],.nav,.nav-tabs,.navbar,.sidebar,aside,header'))
      .map(el => {
        const raw = (el.innerText || el.textContent || "").trim();
        const full = norm(raw);
        const firstLine = norm(raw.split("\n")[0]);
        return { el, full, firstLine, len: full.length };
      })
      .filter(x => x.full && x.len <= 140);

    // 1. Exact match on full text or first line
    const exact = candidates.find(x => x.full === wanted || x.firstLine === wanted);
    if (exact) return exact.el;

    // 2. Partial match fallback (shortest match first)
    if (wanted.length >= 4) {
      const partial = candidates
        .filter(x => x.full.includes(wanted) || wanted.includes(x.firstLine))
        .sort((a, b) => a.len - b.len);
      if (partial.length) return partial[0].el;
    }
    return null;
  }

  function findBankDropdownTrigger(mobileEl, aadhaarEl) {
    // 1. Custom select / combobox widgets
    const customSelectors = [
      'ng-select', 'mat-select', '[role="combobox"]', '[aria-haspopup="listbox"]',
      '.select2-selection', '[class*="select__control"]', '[class*="Select-control"]',
      '.ant-select-selector', '.MuiAutocomplete-root', '.MuiSelect-select',
      'input[type="search"]', 'input[placeholder*="bank" i]', 'input[aria-label*="bank" i]'
    ].join(',');
    const widgets = [...document.querySelectorAll(customSelectors)]
      .filter(el => visible(el) && !inPanel(el) && el !== mobileEl && el !== aadhaarEl)
      .filter(el => !el.closest('nav,.navbar,.sidebar,aside,header'))
      .filter(el => !/search service|type here to search/i.test(ownFieldText(el)));
    if (widgets.length) {
      const bankNamed = widgets.find(el => /bank|select|search/i.test(norm(
        (el.innerText || "") + " " + (el.getAttribute("placeholder") || "") + " " +
        (el.getAttribute("aria-label") || "") + " " + (el.id || "") + " " + (el.className || "")
      )));
      return bankNamed || widgets[0];
    }

    // 2. Generic button/div/input with bank/select placeholder or label
    const generic = [...document.querySelectorAll('button,div[class*="select" i],div[class*="dropdown" i],input')]
      .filter(el => visible(el) && !inPanel(el) && el !== mobileEl && el !== aadhaarEl)
      .filter(el => !el.closest('nav,.navbar,.sidebar,aside,header'))
      .find(el => /select\s*(a\s*)?bank|choose\s*bank|search\s*bank|enter\s*bank|--\s*select/i.test(norm(
        (el.innerText || "") + " " + (el.getAttribute("placeholder") || "") + " " + (el.getAttribute("aria-label") || "")
      )));
    return generic || null;
  }

  function tryNativeSelect(bankName) {
    const wanted = norm(bankName);
    const selects = [...document.querySelectorAll("select")].filter(el => visible(el) && !inPanel(el));
    for (const sel of selects) {
      const opts = [...sel.options];
      const match = opts.find(o => norm(o.textContent) === wanted) ||
        (wanted.length >= 4 && opts.find(o => norm(o.textContent).includes(wanted)));
      if (match) {
        sel.value = match.value;
        sel.dispatchEvent(new Event("input", { bubbles: true }));
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      }
    }
    return false;
  }

  function typeIntoAutocomplete(inputEl, text) {
    inputEl.focus();
    setNativeValue(inputEl, text, false);
    try {
      inputEl.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
    } catch (_) { }
    inputEl.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: text.slice(-1) || "a" }));
    inputEl.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: text.slice(-1) || "a" }));
  }

  async function selectBankFromOpenDropdown(bankName, otherEl, mobileEl, aadhaarEl) {
    if (tryNativeSelect(bankName)) return true;

    let optionEl = findBankOptionElement(bankName);
    if (optionEl) {
      realClick(optionEl);
      return true;
    }

    // 1. DigiPay Lite autocomplete/typeahead input directly below the "Other" bank chip
    const bankInput = findBankInput(otherEl, mobileEl, aadhaarEl);
    if (bankInput) {
      realClick(bankInput);
      await sleep(150);
      optionEl = findBankOptionElement(bankName);
      if (optionEl) {
        realClick(optionEl);
        return true;
      }

      // Type full bank name (without blur!) and wait for autocomplete options
      typeIntoAutocomplete(bankInput, bankName);
      for (let attempt = 0; attempt < 5; attempt++) {
        await sleep(220);
        optionEl = findBankOptionElement(bankName);
        if (optionEl) {
          realClick(optionEl);
          return true;
        }
      }

      // Retry with shorter prefix (first 2 words) in case autocomplete filters better on partial text
      const shortQuery = bankName.split(/\s+/).slice(0, 2).join(" ");
      if (shortQuery && shortQuery.length >= 3 && shortQuery !== bankName) {
        typeIntoAutocomplete(bankInput, "");
        await sleep(100);
        typeIntoAutocomplete(bankInput, shortQuery);
        for (let attempt = 0; attempt < 4; attempt++) {
          await sleep(220);
          optionEl = findBankOptionElement(bankName);
          if (optionEl) {
            realClick(optionEl);
            return true;
          }
        }
        // If no dropdown options exist at all (plain input / datalist), restore full bank name
        setNativeValue(bankInput, bankName, true);
      }
      return norm(bankInput.value) === norm(bankName);
    }

    // 2. Fallback: custom select/combobox widget (ng-select, react-select, mat-select, select2)
    const trigger = findBankDropdownTrigger(mobileEl, aadhaarEl);
    if (!trigger) return false;

    const innerInput = trigger.matches("input") ? trigger : trigger.querySelector?.('input:not([type="hidden"])');
    realClick(trigger);
    if (innerInput && innerInput !== trigger) realClick(innerInput);
    await sleep(300);

    optionEl = findBankOptionElement(bankName);
    if (optionEl) {
      realClick(optionEl);
      return true;
    }

    const searchInput = (innerInput && visible(innerInput) ? innerInput : null) ||
      (document.activeElement?.matches?.("input") && !inPanel(document.activeElement) && document.activeElement !== mobileEl && document.activeElement !== aadhaarEl ? document.activeElement : null) ||
      [...document.querySelectorAll('input:not([type="hidden"]):not([type="radio"]):not([type="checkbox"])')]
        .filter(el => visible(el) && !inPanel(el) && el !== mobileEl && el !== aadhaarEl && !isAmountField(el))
        .find(el => /search|bank|filter/i.test(norm((el.getAttribute("placeholder") || "") + " " + (el.getAttribute("aria-label") || "") + " " + (el.className || ""))));

    if (searchInput) {
      typeIntoAutocomplete(searchInput, bankName);
      for (let attempt = 0; attempt < 5; attempt++) {
        await sleep(250);
        optionEl = findBankOptionElement(bankName);
        if (optionEl) {
          realClick(optionEl);
          return true;
        }
      }
    }
    return false;
  }

  async function applyBank(data, mobileEl, aadhaarEl, manual = false) {
    if (!manual && !extensionEnabled) return false;
    if (!data.bank && !data.bankCategory) return false;
    if (data.bank && !isValidBankName(data.bank)) return false;

    const majorFullNames = {
      sbi: "State Bank of India",
      pnb: "Punjab National Bank",
      bob: "Bank of Baroda",
      icici: "ICICI Bank",
      kotak: "Kotak Mahindra Bank",
      paytm: "Paytm Payments Bank"
    };

    // Portal 1: DigiPay Web (digipayweb.csccloud.in) -> direct React-Select "Bank Option*" dropdown (no Major/Other chips)
    if (IS_DIGIPAY_WEB) {
      if (!data.bank) return false;
      const queryName = majorFullNames[norm(data.bank)] || data.bank;
      for (let round = 0; round < 2; round++) {
        if (round > 0) await sleep(350);
        if (await selectBankFromOpenDropdown(queryName, null, mobileEl, aadhaarEl)) {
          logEvent("INFO", "bank:applied", { portal: "web", bank: queryName, round });
          return true;
        }
      }
      logEvent("WARN", "bank:applyFailed", { portal: "web", bank: queryName });
      return false;
    }

    // Portal 2: DigiPay Lite (digipaylite.in) -> Major bank chips OR "Other" chip + autocomplete input below it
    const isOther = data.bankCategory === "Other" || (data.bank && !MAJOR_BANKS.some(x => norm(x) === norm(data.bank)));
    if (isOther) {
      const other = findBankToggle("Other");
      const alreadyHasBankField = !!(
        findBankInput(other, mobileEl, aadhaarEl) ||
        [...document.querySelectorAll("select")].some(el => visible(el) && !inPanel(el))
      );
      if (other && !alreadyHasBankField) {
        realClick(other);
        const radio = other.querySelector?.('input[type="radio"]') ||
          (other.htmlFor ? document.getElementById(other.htmlFor) : null);
        if (radio && radio.type === "radio" && !radio.checked) {
          radio.checked = true;
          radio.dispatchEvent(new Event("change", { bubbles: true }));
        }
      }
      if (!data.bank) return !!(other || alreadyHasBankField);

      for (let round = 0; round < 2; round++) {
        await sleep(alreadyHasBankField && round === 0 ? 150 : 400);
        if (await selectBankFromOpenDropdown(data.bank, other, mobileEl, aadhaarEl)) {
          logEvent("INFO", "bank:applied", { portal: "lite", mode: "Other", bank: data.bank, round });
          return true;
        }
        if (round === 0 && other) realClick(other);
      }
      logEvent("WARN", "bank:applyFailed", {
        portal: "lite",
        mode: "Other",
        bank: data.bank,
        otherFound: !!other,
        alreadyHasBankField,
        bankInputFound: !!findBankInput(other, mobileEl, aadhaarEl)
      });
      return false;
    }

    const major = findBankToggle(data.bank);
    if (major) {
      realClick(major);
      logEvent("INFO", "bank:applied", { portal: "lite", mode: "Major", bank: data.bank });
      return true;
    }
    logEvent("WARN", "bank:majorNotFound", { portal: "lite", bank: data.bank });
    return false;
  }

  function isTransactionModalText(txt) {
    return /transaction\s*(success|successful|failed|failure|status|declined|pending|id|receipt)|available balance|ledger balance|print receipt|download receipt|\brrn\b|\butr\b|\bstan\b|insufficient\s*(balance|fund)|biometric.*(mismatch|failed)|authentication failed|response code|bank remark|new transaction/i.test(txt || "");
  }

  function isTransactionResultVisible() {
    const modals = findVisibleModals();
    for (const m of modals) {
      const t = norm(m.innerText || m.textContent);
      if (isTransactionModalText(t)) return true;
    }
    const path = norm(location.pathname + " " + location.hash);
    if (/receipt|result|status|summary|invoice/i.test(path)) return true;
    return false;
  }

  async function autoFillCurrentForm(isManual = false, silent = false) {
    if (!licenseAllowed) return;
    if (!isManual && !extensionEnabled) return;
    if (!isAepsFormPage()) {
      if (isManual && !silent) showStatus("पहले AEPS फॉर्म (Balance Enquiry / Cash Withdrawal) खोलें।");
      return;
    }
    if (!isManual) {
      if (isTransactionResultVisible()) {
        pauseAutoUntilTabSwitch = true;
        lastTxAt = Date.now();
        return;
      }
      const currentTab = getActiveTabSignature();
      if (pauseAutoUntilTabSwitch && (!currentTab || currentTab === lastTxTab)) return;
      if (currentTab && currentTab === lastFilledTab) return;
      if (Date.now() - lastTxAt < 4000 && (!currentTab || currentTab === lastTxTab)) return;
    }
    const now = Date.now();
    if (!isManual && now - lastFillAt < 400) return;
    lastFillAt = now;
    const data = await getData();
    if (!data || (!data.mobile && !data.aadhaar && !data.bank && !data.bankCategory)) {
      if (isManual && !silent) showStatus("मेमोरी में कोई ग्राहक डेटा सेव नहीं है। पहले 'याद रखें' दबाएँ।");
      return;
    }
    const mobileEl = findField("mobile");
    const aadhaarEl = findField("aadhaar", mobileEl);
    let count = 0;
    let bankOK = false;
    let mobileStatus = !mobileEl ? "notFound" : (!data.mobile ? "noData" : "alreadyMatched");
    let aadhaarStatus = !aadhaarEl ? "notFound" : (!data.aadhaar ? "noData" : (isMaskedValue(data.aadhaar) ? "maskedData" : "alreadyMatched"));
    suppressAutoSave = true;
    clearTimeout(saveTimer);
    try {
      if (mobileEl && data.mobile && mobileEl.value.replace(/\D/g, "") !== data.mobile.replace(/\D/g, "")) {
        const mobVal = mobileEl.maxLength === 10 ? data.mobile.replace(/\D/g, "") : data.mobile;
        const ok = await fillInputReliably(mobileEl, mobVal, isManual);
        mobileStatus = ok ? "filled" : `failed(afterLen=${(mobileEl.value || "").length})`;
        if (ok) count++;
      }
      if (aadhaarEl && data.aadhaar && !isMaskedValue(data.aadhaar)) {
        const curRaw = aadhaarEl.value || "";
        const wantDigits = data.aadhaar.replace(/\D/g, "");
        const curDigits = curRaw.replace(/\D/g, "");
        if (wantDigits.length === 12 && !isAadhaarChecksumValid(wantDigits)) {
          showStatus("⚠ Aadhaar number ka checksum galat hai - number dobara jaanch lein (portal 'invalid Aadhaar' de sakta hai).");
          logEvent("WARN", "aadhaar:checksumFail", { len: wantDigits.length });
        }
        const alreadyMatches = curDigits === wantDigits ||
          (isMaskedValue(curRaw) && curRaw.replace(/[-\s]/g, "").length === wantDigits.length && curDigits.length >= 4 && wantDigits.endsWith(curDigits));
        if (!alreadyMatches) {
          // Hamesha plain 12 digits bhejo - spaces/dashes portal ki Aadhaar validation
          // "'invalid Aadhaar'" bata deti hai. Masked input (password / maxlength) bhi plain digits hi leta hai.
          const aadhaarVal = wantDigits;
          let ok = false;
          if (IS_DIGIPAY_WEB) {
            const mainRes = await send("CSP_FILL_AADHAAR_MAIN", {digits: aadhaarVal, manual: isManual});
            ok = !!mainRes?.ok;
            logEvent(ok ? "INFO" : "WARN", "aadhaar:mainWorld", mainRes);
            aadhaarStatus = ok ? `filled(${mainRes.method})` : `failed(${mainRes.method || mainRes.reason},afterLen=${mainRes.afterLen ?? 0})`;
          }
          if (!ok) {
            // Aadhaar hamesha ek-ek digit type karke bharo - portal ka mask/validation
            // apna state sahi rakhe (warna "invalid Aadhaar" aa jata hai).
            ok = await fillInputReliably(aadhaarEl, aadhaarVal, isManual, { typeOnly: true });
            aadhaarStatus = ok ? "filled" : `failed(type=${aadhaarEl.type},max=${aadhaarEl.maxLength},ph=${aadhaarEl.placeholder || ""},afterLen=${(aadhaarEl.value || "").length})`;
          }
          if (ok) count++;
        }
        // DigiPay Web par Aadhaar fill MAIN world me hota hai - isolated world ko
        // input events nahi milte, isliye "Customer pehle se maujood hai" toast ka
        // check yahan se trigger karo (Lite par onInput se ho chuka ho to duplicate nahi).
        liveAadhaarDigits = wantDigits;
        checkAadhaarForToolbar(wantDigits, { notify: true, force: !alreadyMatches });
      }
      if (data.bank || data.bankCategory) bankOK = await applyBank(data, mobileEl, aadhaarEl, isManual);
    } finally {
      setTimeout(() => { suppressAutoSave = false; }, 500);
    }
    const filledTab = getActiveTabSignature();
    if (count || bankOK) {
      if (filledTab) lastFilledTab = filledTab;
      pauseAutoUntilTabSwitch = false;
    }
    logEvent(count || bankOK ? "INFO" : "WARN", "autofill:done", {
      tab: filledTab,
      manual: isManual,
      mobileStatus,
      aadhaarStatus,
      filledFields: count,
      bankOK,
      bankMode: data.bankCategory || "",
      bank: data.bank || ""
    });
    if (count || bankOK) showStatus(`✓ दूसरे फॉर्म में ${count} फील्ड${bankOK ? " और बैंक" : ""} भरे गए। कृपया जाँचें।`);
    else if (isManual && !silent) showStatus("✓ डेटा पहले से भरा है (या फील्ड नहीं मिले)। कृपया जाँचें।");
    renderMemory(data, true);
  }

  async function rememberManually() {
    clearTimeout(saveTimer);
    if (!licenseAllowed) return;
    if (!isAepsFormPage()) {
      showStatus("पहले AEPS फॉर्म (Balance Enquiry / Cash Withdrawal) खोलें।");
      return;
    }
    const old = await getData();
    const mobileEl = findField("mobile");
    const aadhaarEl = findField("aadhaar", mobileEl);
    const mobile = pickValidMobile(mobileEl?.value?.trim(), old.mobile);
    const aadhaar = pickValidAadhaar(aadhaarEl?.value?.trim(), old.aadhaar);
    const domBank = readCurrentlySelectedBankFromDOM(mobileEl, aadhaarEl);
    const bank = (bankCategory !== "Major" && domBank) ? domBank : (selectedBank || domBank || old.bank || "");
    const category = (bankCategory !== "Major" && domBank) ? "Other" : (bankCategory || old.bankCategory || "");
    await saveData({mobile, aadhaar, bank, bankCategory: category});
  }

  async function fillManually() {
    await autoFillCurrentForm(true);
  }

  function closeCrmSearchPopup() {
    const old = document.getElementById("csp-crm-search-overlay");
    if (old) old.remove();
    document.removeEventListener("keydown", onCrmSearchKey);
  }

  function onCrmSearchKey(e) {
    if (e.key === "Escape") closeCrmSearchPopup();
  }

  async function applyCrmCustomerToBarAndPortal(c) {
    if (!c) return;
    suppressAutoSave = true;
    clearTimeout(saveTimer);
    lastFilledTab = "";
    pauseAutoUntilTabSwitch = false;
    lastFillAt = 0;

    const rawMob = String(c.mobile || "").replace(/\D/g, "").slice(-10);
    const cleanMob = rawMob.length === 10 ? rawMob : (fallbackMobileEnabled ? fallbackMobile : "");
    const cleanAad = String(c.aadhaar || "").replace(/\D/g, "");
    const formattedAad = cleanAad.length === 12 ? formatAadhaarDigits(cleanAad) : cleanAad;
    const rawBank = String(c.lastBankName || "").trim();
    const majorMatch = rawBank ? MAJOR_BANKS.find(x => norm(x) === norm(rawBank)) : null;
    const bCat = majorMatch ? "Major" : (rawBank ? "Other" : "");
    const bName = majorMatch || rawBank || "";

    liveAadhaarDigits = cleanAad;
    selectedBank = bName;
    bankCategory = bCat;

    const patch = {
      mobile: cleanMob,
      aadhaar: formattedAad,
      bank: bName,
      bankCategory: bCat
    };
    await saveData(patch);
    renderMemory(patch, true);
    closeCrmSearchPopup();

    if (isAepsFormPage()) {
      const mobileEl = findField("mobile");
      const aadhaarEl = findField("aadhaar", mobileEl);
      if (aadhaarEl && !cleanAad) {
        if (IS_DIGIPAY_WEB) {
          await send("CSP_FILL_AADHAAR_MAIN", { digits: "", manual: true });
        }
        setNativeValue(aadhaarEl, "", true);
      }
      await autoFillCurrentForm(true, false);
      clearTimeout(saveTimer);
      suppressAutoSave = true;
      setTimeout(() => { suppressAutoSave = false; }, 900);
    } else {
      suppressAutoSave = false;
      showStatus(`✓ ${c.customerName || "Customer"} CSP bar me load ho gaya (AEPS form kholne par fill hoga).`);
    }
  }

  function openCrmSearchPopup() {
    closeCrmSearchPopup();
    const overlay = document.createElement("div");
    overlay.id = "csp-crm-search-overlay";
    overlay.innerHTML = `
      <div id="csp-crm-search-modal" role="dialog" aria-modal="true" aria-label="CRM Customer Search">
        <div class="csp-crm-head">
          <div class="csp-crm-head-left">
            <strong>🔍 CRM Customer Search</strong>
            <span class="csp-crm-status" id="csp-crm-server-status">🟡 Checking Server 4000...</span>
          </div>
          <button type="button" class="csp-crm-close" id="csp-crm-close-btn" title="Close">✕</button>
        </div>
        <div class="csp-crm-input-wrap">
          <input type="text" id="csp-crm-search-input" placeholder="Name, Mobile ya Aadhaar number likhein..." autocomplete="off" />
        </div>
        <div class="csp-crm-list" id="csp-crm-results">
          <div class="csp-crm-empty">⏳ Customers load ho rahe hain...</div>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    document.addEventListener("keydown", onCrmSearchKey);

    const input = document.getElementById("csp-crm-search-input");
    const listEl = document.getElementById("csp-crm-results");
    const statusBadge = document.getElementById("csp-crm-server-status");
    const closeBtn = document.getElementById("csp-crm-close-btn");

    const setServerStatus = (isOnline, errText = "", meta = {}) => {
      if (!statusBadge) return;
      statusBadge.classList.remove("online", "offline");
      if (isOnline) {
        statusBadge.classList.add("online");
        statusBadge.textContent = "🟢 Server 4000 Connected";
      } else {
        statusBadge.classList.add("offline");
        if (meta.needLogin) statusBadge.textContent = "🔐 CRM Login Required";
        else if (meta.extInvalid) statusBadge.textContent = "🟡 Page Refresh Karein (Ext Updated)";
        else statusBadge.textContent = "🔴 Server 4000 Offline";
      }
    };

    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) closeCrmSearchPopup();
    });
    closeBtn?.addEventListener("click", closeCrmSearchPopup);

    let reqSeq = 0;
    let debounceTimer = null;

    const runSearch = async (q) => {
      const seq = ++reqSeq;
      if (listEl) listEl.innerHTML = `<div class="csp-crm-empty">⏳ Search ho raha hai...</div>`;
      let res = await send("CRM_SEARCH_CUSTOMER", { query: q || "" });
      if ((!res || !res.ok) && !res?.needLogin) {
        // Direct localhost fallback if extension service worker was sleeping/invalidated
        for (const base of ["http://127.0.0.1:4000", "http://localhost:4000"]) {
          try {
            const ctrl = new AbortController();
            const t = setTimeout(() => ctrl.abort(), 1800);
            const resp = await fetch(`${base}/api/customers/autofill-search?q=${encodeURIComponent(q || "")}&limit=15`, {
              method: "GET",
              credentials: "include",
              cache: "no-store",
              signal: ctrl.signal
            });
            clearTimeout(t);
            const j = await resp.json().catch(() => null);
            if (resp.ok && j && j.success) {
              res = { ok: true, data: j.data || [] };
              break;
            }
          } catch (_) { }
        }
      }
      if (seq !== reqSeq || !listEl) return;

      if (!res || !res.ok) {
        setServerStatus(false, res?.error || "", { needLogin: res?.needLogin, extInvalid: res?.extInvalid });
        const msg = res?.extInvalid
          ? "Extension abhi update/reload hua hai — is Digipay page ko ek baar Refresh (F5) karein."
          : (res?.error || "Local CRM server se connect nahi ho saka");
        listEl.innerHTML = `<div class="csp-crm-empty">⚠️ ${msg.replace(/</g, "&lt;")}<br><small>Server offline hone par bhi CSP Auto-fill, Remember aur Slip tools offline kaam karte rahenge.</small></div>`;
        return;
      }

      setServerStatus(true);
      const rows = Array.isArray(res.data) ? res.data : [];
      if (!rows.length) {
        listEl.innerHTML = `<div class="csp-crm-empty">Koi customer nahi mila. Name, Mobile ya Aadhaar ke digits check karein.</div>`;
        return;
      }

      listEl.replaceChildren();
      rows.forEach((c) => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "csp-crm-item";

        const top = document.createElement("div");
        top.className = "csp-crm-item-top";
        const nameSpan = document.createElement("span");
        nameSpan.className = "csp-crm-name";
        nameSpan.textContent = c.customerName || "Unnamed Customer";
        top.appendChild(nameSpan);

        if (c.lastBankName) {
          const bankSpan = document.createElement("span");
          bankSpan.className = "csp-crm-bank";
          bankSpan.textContent = `🏦 ${c.lastBankName}`;
          top.appendChild(bankSpan);
        }

        const meta = document.createElement("div");
        meta.className = "csp-crm-meta";
        const mobSpan = document.createElement("span");
        mobSpan.className = "csp-crm-pill-mob";
        mobSpan.textContent = `📱 ${c.mobile || "-"}`;
        const aadSpan = document.createElement("span");
        aadSpan.className = "csp-crm-pill-aad";
        aadSpan.textContent = `🪪 ${c.aadhaar ? formatAadhaarDigits(c.aadhaar) : "-"}`;
        meta.append(mobSpan, aadSpan);

        item.append(top, meta);
        item.addEventListener("click", () => applyCrmCustomerToBarAndPortal(c));
        listEl.appendChild(item);
      });
    };

    input?.addEventListener("input", () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => runSearch(input.value), 200);
    });
    input?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        const first = listEl?.querySelector(".csp-crm-item");
        if (first) {
          e.preventDefault();
          first.click();
        }
      }
    });

    setTimeout(() => input?.focus(), 30);
    runSearch("");
  }

  // -------------------------------------------------------------------------
  // ADD CUSTOMER SHORTCUT (DEMO)
  // Aadhaar/Mobile auto-save ke bilkul paas se khulta hai. Captured details
  // prefilled aate hain; user verify karke project ke hi POST /api/customers
  // endpoint se customer add karta hai (same validation + family logic).
  // -------------------------------------------------------------------------
  function closeAddCustomerPopup() {
    document.getElementById("csp-addcust-overlay")?.remove();
    document.removeEventListener("keydown", onAddCustomerKey);
  }

  function onAddCustomerKey(e) {
    if (e.key === "Escape") closeAddCustomerPopup();
  }

  // Add Customer ke success/error ke liye chhota toast (auto-hide)
  function showAddCustomerToast(kind, title, message) {
    document.getElementById("csp-addcust-toast")?.remove();
    const wrap = document.createElement("div");
    wrap.id = "csp-addcust-toast";
    wrap.className = `csp-addcust-toast csp-addcust-${kind || "info"}`;
    const t = document.createElement("div");
    t.className = "csp-addcust-toast-title";
    t.textContent = title || "";
    const m = document.createElement("div");
    m.className = "csp-addcust-toast-msg";
    m.textContent = message || "";
    wrap.append(t, m);
    document.body.appendChild(wrap);
    setTimeout(() => {
      wrap.classList.add("csp-addcust-toast-out");
      setTimeout(() => wrap.remove(), 240);
    }, 3400);
  }

  function findAddCustomerNameValue() {
    try {
      const fields = visibleTextInputs().filter(el => !inPanel(el) && !isAmountField(el) && !isPasswordField(el));
      const el = fields.find(f => {
        const t = ownFieldText(f) + " " + nearbyText(f);
        if (/aadhaar|aadhar|\buid\b|mobile|phone|bank|account|ifsc|search|otp|pin|amount|आधार|मोबाइल|बैंक/i.test(t)) return false;
        return /customer\s*name|grahak\s*ka\s*naam|ग्राहक|नाम|\bname\b/i.test(t);
      });
      return el ? String(el.value || "").trim() : "";
    } catch (_) {
      return "";
    }
  }

  function formatAadhaarForInput(el) {
    if (!el) return;
    const digits = String(el.value || "").replace(/\D/g, "").slice(0, 12);
    let next = digits;
    // Project jaisa space format: 1234 5678 9012
    if (digits.length > 8) next = `${digits.slice(0, 4)} ${digits.slice(4, 8)} ${digits.slice(8)}`;
    else if (digits.length > 4) next = `${digits.slice(0, 4)} ${digits.slice(4)}`;
    if (el.value !== next) {
      el.value = next;
      try { el.setSelectionRange(next.length, next.length); } catch (_) { }
    }
  }

  function openAddCustomerPopup() {
    closeAddCustomerPopup();
    setAddCustomerBtnState(false);
    // Popup append se PEHLE page ke fields pakad lein, warna apne hi inputs
    // match ho sakte hain (name/mobile/aadhaar).
    const pageMobileEl = findField("mobile");
    const pageAadhaarEl = findField("aadhaar", pageMobileEl);
    const pageNameValue = findAddCustomerNameValue();
    const overlay = document.createElement("dialog");
    overlay.id = "csp-addcust-overlay";
    overlay.innerHTML = `
      <div id="csp-addcust-modal" role="dialog" aria-modal="true" aria-label="Naya Grahak Add Karein">
        <div class="csp-addcust-head">
          <div class="csp-addcust-head-left">
            <strong>➕ नया ग्राहक जोड़ें</strong>
            <span class="csp-addcust-sub">CSP Auto-Fill · DEMO</span>
          </div>
          <button type="button" class="csp-addcust-close" id="csp-addcust-close-btn" title="Band Karein (Esc)">✕</button>
        </div>
        <div class="csp-addcust-autofill" id="csp-addcust-autofill">
          <span>⏳ CSP form se mobile / Aadhaar le rahe hain…</span>
        </div>
        <div class="csp-addcust-body">
          <div class="csp-addcust-grid">
            <div class="csp-addcust-field full">
              <label>Customer Name (ग्राहक का पूरा नाम) <span class="req">*</span></label>
              <input type="text" id="csp-addcust-name" placeholder="Grahak ka poora naam" autocomplete="off">
            </div>
            <div class="csp-addcust-field">
              <label>Mobile / Phone Number <span class="opt">(optional)</span></label>
              <input type="tel" id="csp-addcust-mobile" placeholder="e.g. 9876543210" maxlength="15" inputmode="numeric" autocomplete="off">
              <span class="hint">10 digit mobile — same mobile par project ka family logic chalega.</span>
              <div class="csp-addcust-check" id="csp-addcust-phone-feedback"></div>
            </div>
            <div class="csp-addcust-field">
              <label>Aadhaar Number (12 Digit) <span class="opt">(optional)</span></label>
              <input type="text" id="csp-addcust-aadhaar" placeholder="1234 5678 9012" maxlength="14" inputmode="numeric" autocomplete="off">
              <span class="hint">12 digit Aadhaar — project duplicate Aadhaar block karega.</span>
              <div class="csp-addcust-check" id="csp-addcust-aadhaar-feedback"></div>
            </div>
            <div class="csp-addcust-field">
              <label>🎂 Date of Birth (Janm Tithi) <span class="opt">(optional)</span></label>
              <input type="date" id="csp-addcust-dob" autocomplete="off" data-dob-input="1">
            </div>
            <div class="csp-addcust-family" id="csp-addcust-family" style="display:none;">
              <input type="hidden" id="csp-addcust-parent-id">
              <div class="csp-addcust-family-head">
                <div>
                  <b>👨‍👩‍👧‍👦 Parivar / Family Plan Account</b>
                  <div class="csp-addcust-family-notice" id="csp-addcust-family-notice">Yeh mobile number pehle se parivar ke Mukhiya se linked hai.</div>
                </div>
                <span class="csp-addcust-family-badge" id="csp-addcust-family-badge">1 Sadasya</span>
              </div>
              <div class="csp-addcust-family-grid">
                <div class="csp-addcust-field">
                  <label>Parivar Mukhiya (Family Head)</label>
                  <input type="text" id="csp-addcust-family-head" readonly>
                </div>
                <div class="csp-addcust-field">
                  <label>Mukhiya se Rishta (Relation) <span class="req">*</span></label>
                  <select id="csp-addcust-relationship">
                    <option value="Beta (Son)">Beta (Son / बेटा)</option>
                    <option value="Beti (Daughter)">Beti (Daughter / बेटी)</option>
                    <option value="Patni (Wife)">Patni (Wife / पत्नी)</option>
                    <option value="Pati (Husband)">Pati (Husband / पति)</option>
                    <option value="Pita (Father)">Pita (Father / पिता)</option>
                    <option value="Mata (Mother)">Mata (Mother / माता)</option>
                    <option value="Bhai (Brother)">Bhai (Brother / भाई)</option>
                    <option value="Behan (Sister)">Behan (Sister / बहन)</option>
                    <option value="Bahu (Daughter-in-law)">Bahu (Daughter-in-law / बहू)</option>
                    <option value="Pota / Poti">Pota / Poti (पोता-पोती)</option>
                    <option value="Anya (Other)" selected>Anya Sadasya (Other / अन्य)</option>
                  </select>
                </div>
                <div class="csp-addcust-field full">
                  <label>Khata Mode (खाता प्रकार)</label>
                  <div class="csp-addcust-khata">
                    <label><input type="radio" name="cspAddcustKhataMode" value="Separate" checked> <span>👤 <b>Separate Khata</b> (apna alag hisaab)</span></label>
                    <label><input type="radio" name="cspAddcustKhataMode" value="Joint"> <span>🤝 <b>Joint Family Khata</b> (Mukhiya ke sath judega)</span></label>
                  </div>
                  <div class="csp-addcust-khata-help" id="csp-addcust-khata-help">Separate: Inka udhaar aur jama inke naam par darz hoga, par ye ek hi parivar aur mobile se jude rahenge.</div>
                </div>
              </div>
            </div>
            <div class="csp-addcust-field">
              <label>Email Address <span class="opt">(optional)</span></label>
              <input type="email" id="csp-addcust-email" placeholder="customer@email.com" autocomplete="off">
            </div>
            <div class="csp-addcust-field full">
              <label>Pata (Address / City) <span class="opt">(optional)</span></label>
              <input type="text" id="csp-addcust-address" placeholder="Ghar / Dukaan ka pata" autocomplete="off">
            </div>
            <div class="csp-addcust-field">
              <label>GSTIN <span class="opt">(optional)</span></label>
              <input type="text" id="csp-addcust-gstin" placeholder="22AAAAA0000A1Z5" autocomplete="off">
            </div>
            <div class="csp-addcust-field">
              <label>Credit Limit (₹) <span class="opt">(optional)</span></label>
              <input type="number" id="csp-addcust-credit" placeholder="0.00" step="0.01" min="0">
            </div>
            <div class="csp-addcust-field">
              <label>Opening Balance (₹) <span class="opt">(optional)</span></label>
              <input type="number" id="csp-addcust-opening" placeholder="0.00" step="0.01">
            </div>
            <div class="csp-addcust-field">
              <label>Opening Balance Type</label>
              <select id="csp-addcust-baltype">
                <option value="ToReceive">Aapko Lena Hai (Udhaar / Debit)</option>
                <option value="ToPay">Aapko Dena Hai (Advance / Credit)</option>
              </select>
            </div>
            <div class="csp-addcust-field full">
              <label>Notes / Remarks <span class="opt">(optional)</span></label>
              <input type="text" id="csp-addcust-notes" placeholder="Koi vishesh note..." autocomplete="off">
            </div>
          </div>
        </div>
        <div class="csp-addcust-feedback" id="csp-addcust-feedback"></div>
        <div class="csp-addcust-foot">
          <small>DEMO: Yeh form project ke <b>Add Customer</b> fields par bana hai. Save project API se hoga — duplicate Aadhaar/mobile aur family linking sab project rules ke hisaab se.</small>
          <div class="csp-addcust-actions">
            <button type="button" class="csp-addcust-btn cancel" id="csp-addcust-cancel">Cancel</button>
            <button type="button" class="csp-addcust-btn save" id="csp-addcust-save">✓ Customer Save Karein</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    // Top-layer me kholo taaki portal ka modal/overlay ise dhak na sake
    try { overlay.showModal(); } catch (_) { }
    document.addEventListener("keydown", onAddCustomerKey);

    const $ = (id) => overlay.querySelector(`#${id}`);
    const nameInput = $("csp-addcust-name");
    const mobileInput = $("csp-addcust-mobile");
    const aadhaarInput = $("csp-addcust-aadhaar");
    const dobInput = $("csp-addcust-dob");
    const emailInput = $("csp-addcust-email");
    const addressInput = $("csp-addcust-address");
    const gstinInput = $("csp-addcust-gstin");
    const creditInput = $("csp-addcust-credit");
    const openingInput = $("csp-addcust-opening");
    const balTypeInput = $("csp-addcust-baltype");
    const notesInput = $("csp-addcust-notes");
    const feedbackEl = $("csp-addcust-feedback");
    const saveBtn = $("csp-addcust-save");
    const autofillEl = $("csp-addcust-autofill");
    const phoneFeedbackEl = $("csp-addcust-phone-feedback");
    const aadhaarFeedbackEl = $("csp-addcust-aadhaar-feedback");
    const familyEl = $("csp-addcust-family");
    const familyNoticeEl = $("csp-addcust-family-notice");
    const familyBadgeEl = $("csp-addcust-family-badge");
    const familyHeadEl = $("csp-addcust-family-head");
    const parentIdEl = $("csp-addcust-parent-id");
    const relationshipEl = $("csp-addcust-relationship");
    const khataHelpEl = $("csp-addcust-khata-help");

    // Project jaisa segmented DOB control (DD / MM / YYYY + calendar)
    try { window.setupGlobalDob && window.setupGlobalDob(dobInput); } catch (_) { }

    let phoneBlocked = false;          // exact duplicate phone (same name+mobile)
    let aadhaarBlocked = false;        // duplicate Aadhaar
    let aadhaarCheckSeq = 0;
    let phoneCheckSeq = 0;
    let phoneCheckTimer = null;
    let aadhaarCheckTimer = null;

    const showFeedback = (kind, html) => {
      if (!feedbackEl) return;
      feedbackEl.className = `csp-addcust-feedback csp-addcust-${kind}`;
      feedbackEl.innerHTML = html;
    };

    const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));

    const setCheck = (el, kind, html) => {
      if (!el) return;
      el.className = `csp-addcust-check csp-addcust-${kind}`;
      el.innerHTML = html;
      el.style.display = html ? "block" : "none";
      el.querySelectorAll("[data-csp-addcust-close]").forEach((btn) => {
        btn.addEventListener("click", () => closeAddCustomerPopup());
      });
    };

    const refreshSaveState = () => {
      if (!saveBtn) return;
      if (phoneBlocked || aadhaarBlocked) {
        saveBtn.disabled = true;
        saveBtn.style.opacity = "0.55";
        saveBtn.style.cursor = "not-allowed";
      } else {
        saveBtn.disabled = false;
        saveBtn.style.opacity = "1";
        saveBtn.style.cursor = "pointer";
      }
    };

    const updateKhataHelp = () => {
      if (!khataHelpEl) return;
      const joint = overlay.querySelector('input[name="cspAddcustKhataMode"]:checked')?.value === "Joint";
      khataHelpEl.innerHTML = joint
        ? "🤝 <b>Joint Family Khata:</b> Is sadasya ka sara udhaar-jama hisaab sidhe Parivar Mukhiya ke ledger khate me judega."
        : "👤 <b>Separate Khata:</b> Inka udhaar aur jama inke naam par darz hoga, par ye ek hi parivar aur mobile se jude rahenge.";
    };
    overlay.querySelectorAll('input[name="cspAddcustKhataMode"]').forEach(r =>
      r.addEventListener("change", updateKhataHelp)
    );

    function closeFamilySection() {
      if (familyEl) familyEl.style.display = "none";
      if (parentIdEl) parentIdEl.value = "";
    }

    function isDummyMobileNumber(phone) {
      const digits = String(phone || "").replace(/\D/g, "");
      if (digits.length < 10) return false;
      const last10 = digits.slice(-10);
      if (/^[0-5]\d{9}$/.test(last10)) return true;
      if (/^(\d)\1{9}$/.test(last10)) return true;
      if (/^\d{1,3}0{7,}$/.test(last10) || /^\d{1,3}(\d)\1{6,}$/.test(last10)) return true;
      if (/^(\d)\1{4}(\d)\2{4}$/.test(last10)) return true;
      if (["1234567890", "0123456789", "9876543210", "0987654321", "6789012345", "7890123456", "8901234567"].includes(last10)) return true;
      if (/^94000000\d{2}$/.test(last10) || /^99999999\d{2}$/.test(last10)) return true;
      return false;
    }

    // Project ka handleCustomerPhoneOrNameChange() — same /api/customers/check-phone
    async function runPhoneCheck() {
      const phone = String(mobileInput?.value || "").replace(/\D/g, "").slice(-10);
      const name = String(nameInput?.value || "").trim();
      const seq = ++phoneCheckSeq;

      if (!phone || phone.length < 10 || isDummyMobileNumber(phone)) {
        setCheck(phoneFeedbackEl, "", "");
        closeFamilySection();
        phoneBlocked = false;
        refreshSaveState();
        return;
      }

      setCheck(phoneFeedbackEl, "info", `<span class="csp-addcust-spin"></span> Mobile number check ho raha hai…`);
      let res = null;
      try {
        res = await send("CRM_CHECK_PHONE", { value: phone, name });
      } catch (err) {
        res = { ok: false, error: String(err?.message || err) };
      }
      if (seq !== phoneCheckSeq) return; // purana response ignore

      if (!res?.ok || !res.data) {
        setCheck(phoneFeedbackEl, "info", `ℹ️ Family check abhi nahi hua (${esc(res?.error || "server offline")}). Save phir bhi try kar sakte hain.`);
        closeFamilySection();
        phoneBlocked = false;
        refreshSaveState();
        return;
      }

      const data = res.data;

      if (data.isExactDuplicate) {
        const dup = data.duplicateMember || {};
        setCheck(phoneFeedbackEl, "error", `
          <div><b>🚫 Duplicate Entry Roki Gayi:</b> <b>"${esc(dup.CustomerName || name)}"</b> is mobile number (${esc(data.cleanPhone || phone)}) par pehle se registered hain! Duplicate customer add nahi ho sakta.</div>
          <div class="csp-addcust-check-actions"><button type="button" class="csp-addcust-btn cancel" data-csp-addcust-close>✕ Close</button></div>
        `);
        closeFamilySection();
        phoneBlocked = true;
        refreshSaveState();
        return;
      }

      if (data.exists && Array.isArray(data.members) && data.members.length > 0) {
        const head = data.familyHead || data.members[0];
        setCheck(phoneFeedbackEl, "success", `
          <div><b>👨‍👩‍👧‍👦 Parivar / Kutumb Detected:</b> <span class="csp-addcust-pill">${esc(data.count)} Members Linked</span></div>
          <div>Yeh mobile number <b>${esc(head.CustomerName)}</b> (${esc(head.Relationship || "Mukhiya")}) ke parivar se linked hai. Naya sadasya is parivar me add hoga.</div>
        `);
        if (familyEl) familyEl.style.display = "block";
        if (familyNoticeEl) familyNoticeEl.textContent = `Yeh mobile number '${head.CustomerName}' ke parivar se linked hai.`;
        if (familyBadgeEl) familyBadgeEl.textContent = `${data.count} Sadasya Mojood`;
        if (familyHeadEl) familyHeadEl.value = `${head.CustomerName} (Mukhiya)`;
        if (parentIdEl) parentIdEl.value = head.CustomerID;
        if (relationshipEl) relationshipEl.value = "Anya (Other)";
        phoneBlocked = false;
        refreshSaveState();
        return;
      }

      setCheck(phoneFeedbackEl, "success", `<div><b>Naya Mobile Number:</b> Naya individual customer / Parivar Mukhiya banega.</div>`);
      closeFamilySection();
      phoneBlocked = false;
      refreshSaveState();
    }

    // Project ka handleCustomerAadhaarChange() — same /api/customers/check-aadhaar
    async function runAadhaarCheck() {
      const digits = String(aadhaarInput?.value || "").replace(/\D/g, "").slice(0, 12);
      const seq = ++aadhaarCheckSeq;

      if (!digits) {
        setCheck(aadhaarFeedbackEl, "", "");
        // Sirf Aadhaar-based block hatao; phone duplicate apni jagah rahega.
        if (aadhaarBlocked) { aadhaarBlocked = false; refreshSaveState(); }
        setAddCustomerBtnState(false);
        return;
      }
      if (digits.length < 12) {
        setCheck(aadhaarFeedbackEl, "", "");
        return;
      }

      setCheck(aadhaarFeedbackEl, "info", `<span class="csp-addcust-spin"></span> Database me 12-digit Aadhaar verify ho raha hai…`);
      const directPromise = directCrmGet(`/api/customers/check-aadhaar?aadhaar=${encodeURIComponent(digits)}`, 4000).catch(() => null);
      let res = null;
      try {
        res = await send("CRM_CHECK_AADHAAR", { value: digits }, 6000);
      } catch (err) {
        res = { ok: false, error: String(err?.message || err) };
      }
      if (!res?.ok || !res.data) {
        const direct = await directPromise;
        if (direct) res = { ok: true, data: direct };
      }
      if (seq !== aadhaarCheckSeq) return;

      if (!res?.ok || !res.data) {
        // API fail ho to local registry se pehle se registered customer dikhao
        await loadKnownAadhaarMap();
        const known = getRegisteredAadhaar(digits);
        if (known) {
          setCheck(aadhaarFeedbackEl, "error", `
            <div><b>🚫 Yeh Aadhaar pehle se registered hai:</b></div>
            <div class="csp-addcust-dup-card">
              <div><span>Naam</span><b>${esc(known.CustomerName || "—")}</b></div>
              <div><span>Customer ID</span><b>#${esc(known.CustomerID ?? "—")}</b></div>
              <div><span>Mobile</span><b>${esc(known.Phone || "—")}</b></div>
            </div>
            <div>Yeh jaankari local registry se hai (server abhi reply nahi de raha). Naya customer add nahi hoga.</div>
            <div class="csp-addcust-check-actions"><button type="button" class="csp-addcust-btn cancel" data-csp-addcust-close>✕ Close</button></div>
          `);
          aadhaarBlocked = true;
          setAddCustomerBtnState(true, known);
          refreshSaveState();
          return;
        }
        setCheck(aadhaarFeedbackEl, "info", `ℹ️ Aadhaar check abhi nahi hua (${esc(res?.error || "server offline")}).`);
        return;
      }

      const data = res.data;
      if (data.exists) {
        const dup = data.customer || {};
        const bal = parseFloat(dup.CurrentBalance);
        const balTxt = Number.isFinite(bal)
          ? `₹${Math.abs(bal).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${bal >= 0 ? "(Lena Hai)" : "(Dena Hai)"}`
          : "—";
        setCheck(aadhaarFeedbackEl, "error", `
          <div><b>🚫 Yeh Aadhaar pehle se registered hai:</b></div>
          <div class="csp-addcust-dup-card">
            <div><span>Naam</span><b>${esc(dup.CustomerName || "—")}</b></div>
            <div><span>Customer ID</span><b>#${esc(dup.CustomerID ?? "—")}</b></div>
            <div><span>Mobile</span><b>${esc(dup.Phone || "—")}</b></div>
            <div><span>Balance</span><b>${esc(balTxt)}</b></div>
          </div>
          <div>Ek Aadhaar sirf ek grahak ke saath jud sakta hai. Naya customer add nahi hoga.</div>
          <div class="csp-addcust-check-actions"><button type="button" class="csp-addcust-btn cancel" data-csp-addcust-close>✕ Close</button></div>
        `);
        aadhaarBlocked = true;
        rememberRegisteredAadhaar(digits, dup);
        setAddCustomerBtnState(true, dup);
        refreshSaveState();
      } else {
        setCheck(aadhaarFeedbackEl, "success", `<div><b>12-Digit Aadhaar Verified:</b> Yeh Aadhaar card number bilkul unique aur valid hai.</div>`);
        if (aadhaarBlocked) { aadhaarBlocked = false; refreshSaveState(); }
        forgetRegisteredAadhaar(digits);
        setAddCustomerBtnState(false);
      }
    }

    const schedulePhoneCheck = () => {
      clearTimeout(phoneCheckTimer);
      phoneCheckTimer = setTimeout(runPhoneCheck, 250);
    };
    const scheduleAadhaarCheck = () => {
      clearTimeout(aadhaarCheckTimer);
      aadhaarCheckTimer = setTimeout(runAadhaarCheck, 250);
    };
    nameInput?.addEventListener("input", () => {
      applyTitleCaseToInput(nameInput);
      schedulePhoneCheck();
    });
    nameInput?.addEventListener("blur", () => applyTitleCaseToInput(nameInput));

    // Bahar click karne par modal band NA ho — sirf ✕ / Cancel / Esc se band ho,
    // taaki galti se click hone par bhara hua form na ud jaye.
    $("csp-addcust-close-btn")?.addEventListener("click", closeAddCustomerPopup);
    $("csp-addcust-cancel")?.addEventListener("click", closeAddCustomerPopup);

    mobileInput?.addEventListener("input", () => {
      const digits = String(mobileInput.value || "").replace(/\D/g, "").slice(0, 10);
      if (mobileInput.value !== digits) mobileInput.value = digits;
      schedulePhoneCheck();
    });
    mobileInput?.addEventListener("blur", schedulePhoneCheck);
    aadhaarInput?.addEventListener("input", () => {
      formatAadhaarForInput(aadhaarInput);
      // 12 digit complete hote hi TURANT project se customer fetch / duplicate check
      runAadhaarCheck();
    });
    aadhaarInput?.addEventListener("blur", () => {
      formatAadhaarForInput(aadhaarInput);
      runAadhaarCheck();
    });

    // Auto-fill current CSP form / remembered data (async, popup turant khulta hai)
    setTimeout(async () => {
      try {
        const stored = (await getData()) || {};
        const mobileEl = pageMobileEl;
        const aadhaarEl = pageAadhaarEl;

        let mobile = String(mobileEl?.value || "").replace(/\D/g, "");
        if (isMaskedValue(mobileEl?.value || "") || mobile.length !== 10) {
          mobile = String(stored.mobile || "").replace(/\D/g, "");
        }
        mobile = mobile.slice(-10);

        let aadDigits = String(liveAadhaarDigits || "").replace(/\D/g, "");
        if (aadDigits.length > 12) aadDigits = aadDigits.slice(-12);
        if (aadDigits.length !== 12) {
          const picked = String(pickValidAadhaar(aadhaarEl?.value || "", stored.aadhaar || "")).replace(/\D/g, "");
          if (picked.length === 12) aadDigits = picked;
        }
        if (aadDigits.length !== 12) {
          const fromMemory = String(stored.aadhaar || "").replace(/\D/g, "");
          if (fromMemory.length === 12) aadDigits = fromMemory;
        }

        if (nameInput && !nameInput.value.trim()) {
          nameInput.value = pageNameValue;
          applyTitleCaseToInput(nameInput);
        }
        if (mobileInput && !mobileInput.value.trim() && mobile) mobileInput.value = mobile;
        if (aadhaarInput && !aadhaarInput.value.trim() && aadDigits.length === 12) {
          aadhaarInput.value = formatAadhaarDigits(aadDigits);
        }

        if (autofillEl) {
          const chips = [];
          if (mobile) chips.push(`<span class="csp-addcust-chip">📱 ${mobile}</span>`);
          if (aadDigits.length === 12) chips.push(`<span class="csp-addcust-chip aad">🪪 ${formatAadhaarDigits(aadDigits)}</span>`);
          autofillEl.innerHTML = chips.length
            ? `<span>✅ CSP se auto-filled:</span> ${chips.join("")} <span style="font-weight:600;color:#0f766e;">(verify karke save karein)</span>`
            : `<span>ℹ️ CSP form par mobile/Aadhaar nahi mila — aap manually bhar sakte hain.</span>`;
        }

        // Pre-filled mobile/Aadhaar par bhi project ka duplicate + family check chalayein
        if (mobile) schedulePhoneCheck();
        if (aadDigits.length === 12) scheduleAadhaarCheck();
      } catch (_) { }
    }, 40);

    saveBtn?.addEventListener("click", async () => {
      const name = toTitleCaseWords(String(nameInput?.value || "").trim());
      const cleanAadhaar = String(aadhaarInput?.value || "").replace(/\D/g, "");
      let phone = String(mobileInput?.value || "").replace(/\D/g, "");
      if (phone.length > 10) phone = phone.slice(-10);

      if (!name) {
        showFeedback("error", "⚠ Customer Name likhna zaroori hai.");
        nameInput?.focus();
        return;
      }
      if (phone && phone.length !== 10) {
        showFeedback("error", `⚠ Mobile number theek 10 digit ka hona chahiye (abhi ${phone.length} digit).`);
        mobileInput?.focus();
        return;
      }
      if (cleanAadhaar && cleanAadhaar.length !== 12) {
        showFeedback("error", `⚠ Aadhaar number theek 12 digit ka hona chahiye (abhi ${cleanAadhaar.length} digit).`);
        aadhaarInput?.focus();
        return;
      }
      if (phoneBlocked || aadhaarBlocked) {
        showFeedback("error", "⚠ Duplicate phone / Aadhaar ke karan save roka gaya hai. Pehle details theek karein.");
        return;
      }

      const payload = {
        CustomerName: name,
        Phone: phone,
        AadhaarNumber: cleanAadhaar || null,
        DateOfBirth: dobInput?.value || null,
        Email: String(emailInput?.value || "").trim(),
        Address: String(addressInput?.value || "").trim(),
        GSTIN: String(gstinInput?.value || "").trim(),
        CreditLimit: parseFloat(creditInput?.value) || 0,
        Notes: String(notesInput?.value || "").trim(),
        OpeningBalance: parseFloat(openingInput?.value) || 0,
        BalanceType: balTypeInput?.value || "ToReceive"
      };

      // Project ka family plan payload: Mukhiya + Rishta + Khata Mode
      const familyVisible = familyEl && familyEl.style.display !== "none";
      const parentId = String(parentIdEl?.value || "").trim();
      if (familyVisible && parentId) {
        payload.ParentCustomerID = parentId;
        payload.Relationship = relationshipEl?.value || "Anya (Other)";
        payload.KhataMode = overlay.querySelector('input[name="cspAddcustKhataMode"]:checked')?.value || "Separate";
        payload.IsFamilyMember = true;
      }

      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = "⏳ Save ho raha hai…";
      }
      showFeedback("info", "⏳ Local CRM me grahak save ho raha hai…");
      logEvent("INFO", "addCustomer:submit", { mobile: maskPII(phone), aadhaar: maskPII(cleanAadhaar) });

      let res = null;
      try {
        res = await send("CRM_ADD_CUSTOMER", { payload });
      } catch (err) {
        res = { ok: false, error: String(err?.message || err) };
      }

      if (res?.ok) {
        const cust = res.customer || {};
        const custId = cust.CustomerID || cust.CustomerId || "";
        const custName = cust.CustomerName || name;
        showFeedback("success", `✅ Grahak save ho gaya!${custId ? ` ID: #${custId} ·` : ""} <b>${custName}</b> ka khata project database me ban gaya.`);
        showAddCustomerToast("success", "✅ Customer Save Ho Gaya", `${custName}${custId ? ` (ID #${custId})` : ""} project CRM me add ho gaya.`);
        logEvent("INFO", "addCustomer:success", { customerId: custId });
        // Turant lock (saved data se), phir DB se force re-fetch karke confirm
        if (cleanAadhaar.length === 12) {
          ++aadhaarCheckSeq; // pehle se chalu popup Aadhaar check ka purana response ignore ho
          rememberRegisteredAadhaar(cleanAadhaar, { CustomerID: custId, CustomerName: custName, Phone: phone });
          setAddCustomerBtnState(true, { ...cust, CustomerID: custId, CustomerName: custName, Phone: phone });
          lastToolbarAadhaarChecked = "";
          checkAadhaarForToolbar(cleanAadhaar, { force: true });
        }
        await saveData({
          ...(phone ? { mobile: phone } : {}),
          ...(cleanAadhaar ? { aadhaar: formatAadhaarDigits(cleanAadhaar) } : {})
        });
        refreshMemory();
        showStatus(`✅ ${custName} CRM me add ho gaya${custId ? ` (ID #${custId})` : ""}`);
        if (saveBtn) {
          saveBtn.disabled = true;
          saveBtn.textContent = "✓ Save Ho Gaya";
        }
        // Save hone par modal band ho jaye (bahar click se nahi).
        closeAddCustomerPopup();
      } else {
        const errMsg = res?.error || "Customer save nahi ho paya.";
        showFeedback("error", `⚠ ${String(errMsg).replace(/</g, "&lt;")}${res?.needLogin ? "<br><small>Local CRM me login karein ya extension Options me API Token set karein.</small>" : ""}`);
        logEvent("WARN", "addCustomer:fail", { needLogin: !!res?.needLogin });
        if (saveBtn) {
          saveBtn.disabled = false;
          saveBtn.textContent = res?.needLogin ? "🔐 Login / Token Zaroori" : "✓ Customer Save Karein";
        }
      }
    });
  }

  document.addEventListener("keydown", (e) => {
    if (!qShortcutEnabled || !e || e.ctrlKey || e.altKey || e.metaKey) return;
    if (String(e.key || "").toLowerCase() !== "q") return;
    const active = document.activeElement;
    const tag = active ? (active.tagName || "").toUpperCase() : "";
    const isTyping = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (active && active.isContentEditable);
    if (isTyping) return;
    e.preventDefault();
    if (document.getElementById("csp-crm-search-overlay")) {
      closeCrmSearchPopup();
    } else {
      openCrmSearchPopup();
    }
  });

  // Alt+G: Naya Grahak popup - portal ke modal (fingerprint scan / device popup) ke
  // dauran bhi khulta hai kyunki popup top-layer <dialog> hai, page ke inert hone se
  // sirf normal clicks block hote hain, shortcut nahi. Capture phase me sunte hain
  // taaki portal ka stopPropagation ise rok na sake.
  document.addEventListener("keydown", (e) => {
    if (!e || !e.altKey || e.ctrlKey || e.metaKey) return;
    if (String(e.key || "").toLowerCase() !== "g") return;
    e.preventDefault();
    if (document.getElementById("csp-addcust-overlay")) {
      closeAddCustomerPopup();
    } else {
      openAddCustomerPopup();
    }
  }, true);

  let lastDeviceHintAt = 0;

  function findVisibleModals() {
    const selectors = [
      '.modal.show', '.modal[style*="display: block"]', '[role="dialog"]',
      '.swal2-popup', '.swal-modal',
      '.mat-dialog-container', '.mat-mdc-dialog-container', '.cdk-overlay-pane',
      '[class*="modal-dialog" i]', '[class*="modal-content" i]', '[class*="popup" i]'
    ].join(',');
    return [...document.querySelectorAll(selectors)].filter(el => {
      if (!visible(el) || inPanel(el)) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 220 && r.height >= 120;
    });
  }

  function findModalCloseButton(modal) {
    // 1. Explicit close button selectors
    const explicit = [...modal.querySelectorAll('button.close,.btn-close,[aria-label*="close" i],[title*="close" i],.close-btn,.modal-close,i.fa-times,i.fa-close,.fa-xmark,mat-icon')]
      .filter(el => visible(el) && !inPanel(el))
      .find(el => {
        if (el.tagName === "MAT-ICON") return /close|clear|cancel/i.test(norm(el.innerText || el.textContent));
        return true;
      });
    if (explicit) return explicit.closest?.("button,a,[role='button']") || explicit;

    // 2. Text-based X or Close button inside modal
    const textBtn = [...modal.querySelectorAll('button,a,span,div,i')]
      .filter(el => visible(el) && !inPanel(el))
      .filter(el => {
        const t = norm(el.innerText || el.textContent);
        return /^(×|✕|✖|x|close)$/.test(t) && el.querySelectorAll("*").length <= 2;
      });
    if (textBtn.length) return textBtn[0];

    // 3. Top-right small icon/SVG/image close button in banner modal
    const mr = modal.getBoundingClientRect();
    const corner = [...modal.querySelectorAll('button,span,div,a,i,svg,img')]
      .filter(el => visible(el) && !inPanel(el))
      .filter(el => {
        const r = el.getBoundingClientRect();
        return r.width > 8 && r.width <= 48 && r.height > 8 && r.height <= 48 &&
          r.right >= mr.right - 65 && r.top <= mr.top + 65;
      });
    return corner[0] || null;
  }

  function dismissBlockingPopups(manual = false) {
    if (!licenseAllowed || isLoginPage()) return "";
    if (!manual && !extensionEnabled) return "";
    const modals = findVisibleModals();
    for (const modal of modals) {
      if (modal.closest?.("#csp-addcust-overlay")) continue; // apna Add Customer modal kabhi na band karein
      const txt = norm(modal.innerText || modal.textContent);
      // NEVER touch OTP / Login / Verification modals!
      if (/\b(otp|one\s*time\s*password|verify\s*otp|resend\s*otp|enter\s*otp|verification\s*code|2fa|mpin)\b/i.test(txt)) {
        continue;
      }

      // 0. DigiPay "Kindly Choose <Mantra/Startek/Morpho/...> Device..." popup -> click Okay & select that exact device!
      const devHint = txt.match(/kindly choose\s+(mantra|startek|morpho|tatvik|precision|iris)/i);
      if (devHint) {
        if (!manual && Date.now() - lastDeviceHintAt < 4000) continue;
        const okBtn = [...modal.querySelectorAll('button,a,[role="button"]')]
          .filter(el => visible(el) && !inPanel(el))
          .find(el => /^(okay|ok)$/i.test(norm(el.innerText || el.textContent)));
        if (okBtn) {
          const deviceWord = devHint[1].toLowerCase();
          lastDeviceHintAt = Date.now();
          realClick(okBtn);
          logEvent("INFO", "device:hintOkay", {deviceWord, manual});
          setTimeout(async () => {
            if (!manual && !extensionEnabled) return;
            const card = [...document.querySelectorAll('button,div,li,a,label,span')]
              .filter(el => visible(el) && !inPanel(el))
              .filter(el => {
                const t = cleanTextWithoutIcons(el);
                return t.includes(deviceWord) && t.includes("device") && t.length <= 35;
              })
              .sort((a, b) => a.querySelectorAll("*").length - b.querySelectorAll("*").length)[0];
            if (card && (manual || extensionEnabled)) {
              realClick(card.closest?.('button,li,a,label,div') || card);
              logEvent("INFO", "device:hintCardClicked", {deviceWord, manual});
              connectClickedOnThisScreen = false;
              lastConnectClickAt = 0;
              await sleep(650);
              if (manual || extensionEnabled) selectSavedDeviceIfOnChooseDevice(manual);
            }
          }, 350);
          return `डिवाइस पॉपअप (${devHint[1]}) 'Okay' किया गया।`;
        }
      }

      // NEVER touch Transaction Success / Failed / Receipt popups!
      if (isTransactionModalText(txt)) {
        pauseAutoUntilTabSwitch = true;
        lastTxAt = Date.now();
        continue;
      }

      // 1. "Change Password" reminder modal -> click its Close button (only on Dashboard, never on AEPS form)
      if (!isAepsFormPage() && /change password/i.test(txt) && /old password/i.test(txt)) {
        if (!manual && (autoClosedChangePwd || Date.now() - userOpenedProfileAt < 12000)) continue;
        const closeBtn = [...modal.querySelectorAll('button,a,[role="button"]')]
          .filter(el => visible(el) && !inPanel(el))
          .find(el => /^close$/i.test(norm(el.innerText || el.textContent)));
        if (closeBtn) {
          realClick(closeBtn);
          autoClosedChangePwd = true;
          logEvent("INFO", "popup:closed", { type: "ChangePassword", manual });
          return "Change Password popup बंद किया गया।";
        }
      }

      // 2. Promotional / announcement image banner popups (ONLY on Dashboard, NEVER on AEPS transaction page!)
      if (!isAepsFormPage()) {
        const hasInputs = modal.querySelectorAll('input:not([type="hidden"]),select,textarea').length > 0;
        const hasBannerImg = [...modal.querySelectorAll('img')].some(img => {
          const r = img.getBoundingClientRect();
          return r.width >= 240 && r.height >= 140;
        });
        const isAnnouncementText = /kyc process|cashout imps|sbi is now live|wallet top up|good news|important notice/i.test(txt);
        if (!hasInputs && (hasBannerImg || isAnnouncementText)) {
          const closeBtn = findModalCloseButton(modal);
          if (closeBtn) {
            realClick(closeBtn);
            logEvent("INFO", "popup:closed", { type: "Announcement", manual });
            return "Announcement popup बंद किया गया।";
          }
        }
      }
    }
    return "";
  }

  function isChooseDevicePage() {
    return [...document.querySelectorAll('h1,h2,h3,h4,h5,div,span')]
      .filter(el => visible(el) && !inPanel(el))
      .some(el => /^choose device$/i.test(norm(el.innerText || el.textContent)));
  }

  function findActionBtn(pattern) {
    return [...document.querySelectorAll('button,a,[role="button"],input[type="button"],input[type="submit"]')]
      .filter(el => visible(el) && !inPanel(el) && !el.disabled)
      .find(el => pattern.test(norm(el.innerText || el.textContent || el.value))) || null;
  }

  function hasVisiblePageText(pattern) {
    return [...document.querySelectorAll('div,span,p,h1,h2,h3,h4,h5,label,li,[role="alert"],[role="status"]')]
      .filter(el => visible(el) && !inPanel(el))
      .some(el => {
        if (el.children.length > 6) return false;
        const t = norm(el.innerText || el.textContent);
        return t.length > 0 && t.length <= 120 && pattern.test(t);
      });
  }

  function isDeviceLoadingOrConnecting() {
    const loaderSelectors = [
      '.spinner', '.spinner-border', '.spinner-grow', '.loader', '.loading',
      'mat-spinner', 'mat-progress-spinner', '.mat-progress-spinner',
      '.ngx-spinner-overlay', '[class*="spinner" i]', '[class*="loader" i]',
      '[class*="loading" i]', '[role="progressbar"]'
    ].join(',');
    const hasSpinner = [...document.querySelectorAll(loaderSelectors)]
      .some(el => visible(el) && !inPanel(el));
    if (hasSpinner) return true;
    return hasVisiblePageText(/connecting|please wait|searching device|scanning device|checking device|initializing|discovering/i);
  }

  // Compare DigiPay Lite Choose Device screen against the 3 known screen states:
  // 1) "aeps"         -> Unified AEPS form (Balance Enquiry / Cash Withdrawal / CAPTURE)
  // 2) "connected"    -> "Device is connected" / "Data Saved" green toast OR "Please Verify Identity" button
  // 3) "connecting"   -> Loader/spinner OR Connect Device already clicked & waiting for RD service
  // 4) "disconnected" -> "Device is not Connected" + "Connect Device" button visible
  function getChooseDeviceScreenState() {
    if (isAepsFormPage()) return { state: "aeps", verifyBtn: null, connectBtn: null };
    if (!isChooseDevicePage()) return { state: "other", verifyBtn: null, connectBtn: null };

    const verifyBtn = findActionBtn(/please verify identity/i);
    const hasConnectedToast = hasVisiblePageText(/\bdevice\s+is\s+connected\b|\bdata\s+saved\b/i);
    if (verifyBtn || hasConnectedToast) {
      return { state: "connected", verifyBtn, connectBtn: null, hasConnectedToast };
    }

    const connectBtn = findActionBtn(/^connect device$/i);
    const hasNotConnected = hasVisiblePageText(/\bdevice\s+is\s+not\s+connected\b/i);
    if (isDeviceLoadingOrConnecting()) {
      return { state: "connecting", verifyBtn: null, connectBtn, reason: "loader" };
    }
    if (connectBtn && (hasNotConnected || !hasConnectedToast)) {
      return { state: "disconnected", verifyBtn: null, connectBtn, hasNotConnected };
    }
    return { state: "connecting", verifyBtn: null, connectBtn: null, reason: "transition" };
  }

  async function selectSavedDeviceIfOnChooseDevice(manual = false) {
    if (!licenseAllowed) return false;
    if (!manual && !extensionEnabled) return false;
    if (!isChooseDevicePage()) {
      connectClickedOnThisScreen = false;
      chooseDeviceEnteredAt = 0;
      return false;
    }
    if (!chooseDeviceEnteredAt) chooseDeviceEnteredAt = Date.now();
    if (deviceConnectInProgress) return true;

    let screen = getChooseDeviceScreenState();

    // STATE 1: Already connected ("Device is connected" / "Data Saved" toast OR "Please Verify Identity" button)
    // -> NEVER click "Connect Device"! Wait briefly for Verify button if toast appeared first, then click once.
    if (screen.state === "connected") {
      deviceConnectInProgress = true;
      try {
        let verifyBtn = screen.verifyBtn;
        if (!verifyBtn) {
          showStatus("✓ डिवाइस कनेक्ट हो गया — 'Please Verify Identity' का इंतज़ार…");
          for (let w = 0; w < 12; w++) {
            await sleep(300);
            if ((!manual && !extensionEnabled) || isAepsFormPage() || !isChooseDevicePage()) return true;
            verifyBtn = findActionBtn(/please verify identity/i);
            if (verifyBtn) break;
          }
        }
        if (verifyBtn && (manual || Date.now() - lastVerifyClickAt >= 12000)) {
          lastVerifyClickAt = Date.now();
          realClick(verifyBtn);
          logEvent("INFO", "device:verifyClick", {manual, step: "connectedState"});
          showStatus("✓ डिवाइस कनेक्ट है — 'Please Verify Identity' क्लिक किया गया।");
        }
        return true;
      } finally {
        deviceConnectInProgress = false;
      }
    }

    // STATE 2: Connecting / loader / transitional DOM -> WAIT patiently, do NOT click Connect Device!
    if (screen.state === "connecting") {
      showStatus("⏳ डिवाइस कनेक्ट हो रहा है, इंतज़ार कर रहे हैं…");
      return true;
    }

    // STATE 3: Disconnected ("Device is not Connected" + "Connect Device")
    if (screen.state === "disconnected" && screen.connectBtn) {
      // If we ALREADY clicked Connect Device on this Choose Device screen (or user clicked it),
      // DO NOT click it again automatically — RD service can take 5-20s while screen still shows "Device is not Connected"!
      if (!manual && (connectClickedOnThisScreen || Date.now() - lastConnectClickAt < 30000)) {
        return true;
      }

      deviceConnectInProgress = true;
      try {
        // Grace wait (1.8s) on first entry to Choose Device: sometimes DigiPay auto-connects without needing a click!
        if (!manual) {
          const elapsed = Date.now() - chooseDeviceEnteredAt;
          if (elapsed < 1800) {
            showStatus("⏳ डिवाइस स्टेटस जाँच रहे हैं…");
            await sleep(1800 - elapsed);
            if (!extensionEnabled || isAepsFormPage() || !isChooseDevicePage()) return true;
            screen = getChooseDeviceScreenState();
            if (screen.state === "connected") {
              if (screen.verifyBtn && Date.now() - lastVerifyClickAt >= 12000) {
                lastVerifyClickAt = Date.now();
                realClick(screen.verifyBtn);
                logEvent("INFO", "device:verifyClick", {manual: false, step: "autoConnectedDuringGrace"});
                showStatus("✓ डिवाइस अपने आप कनेक्ट हो गया — 'Please Verify Identity' क्लिक किया।");
              }
              return true;
            }
            if (screen.state !== "disconnected" || !screen.connectBtn || connectClickedOnThisScreen) {
              return true;
            }
          }
        }

        // Click "Connect Device" EXACTLY ONCE, then compare screen state every 500ms for up to 30 seconds
        connectClickedOnThisScreen = true;
        lastConnectClickAt = Date.now();
        realClick(screen.connectBtn);
        logEvent("INFO", "device:connectClick", {manual, hasNotConnected: !!screen.hasNotConnected});
        showStatus("⏳ 'Connect Device' 1 बार क्लिक किया — डिवाइस कनेक्ट होने का इंतज़ार…");

        for (let i = 0; i < 60; i++) {
          await sleep(500);
          if (!manual && !extensionEnabled) return true;
          if (isAepsFormPage() || !isChooseDevicePage()) {
            connectClickedOnThisScreen = false;
            chooseDeviceEnteredAt = 0;
            return true;
          }

          // If "Kindly Choose <Device> Device..." popup appears during scan, handle it immediately
          const hintMsg = dismissBlockingPopups(manual);
          if (hintMsg) {
            showStatus("✓ " + hintMsg);
            return true;
          }

          const cur = getChooseDeviceScreenState();
          if (cur.state === "aeps") {
            connectClickedOnThisScreen = false;
            chooseDeviceEnteredAt = 0;
            return true;
          }
          if (cur.state === "connected") {
            let vBtn = cur.verifyBtn;
            if (!vBtn) {
              for (let w = 0; w < 10; w++) {
                await sleep(300);
                if ((!manual && !extensionEnabled) || isAepsFormPage() || !isChooseDevicePage()) return true;
                vBtn = findActionBtn(/please verify identity/i);
                if (vBtn) break;
              }
            }
            if (vBtn && (manual || Date.now() - lastVerifyClickAt >= 12000)) {
              lastVerifyClickAt = Date.now();
              realClick(vBtn);
              logEvent("INFO", "device:verifyClick", {manual, step: "afterConnect", waitMs: (i + 1) * 500});
              showStatus("✓ डिवाइस कनेक्ट हो गया — 'Please Verify Identity' क्लिक किया।");
            }
            return true;
          }
        }
        logEvent("WARN", "device:verifyTimeout", {waitedSec: 30});
        showStatus("डिवाइस कनेक्ट नहीं हुआ (30 सेकंड इंतज़ार किया)। डिवाइस चेक करके फिर कोशिश करें।");
        return true;
      } finally {
        deviceConnectInProgress = false;
      }
    }
    return false;
  }

  function cleanTextWithoutIcons(el) {
    if (!el) return "";
    const clone = el.cloneNode(true);
    clone.querySelectorAll?.('mat-icon,.material-icons,.material-icons-outlined,.fa,.fas,.far,.fab,i,svg').forEach(n => n.remove());
    return norm(clone.innerText || clone.textContent).replace(/[→↓↑←❯›▸▾]/g, "").trim();
  }

  function isDashboardPage() {
    if (isAepsFormPage() || isChooseDevicePage()) return false;
    const bodyTxt = norm(document.body?.innerText || "");
    return /earning commission|earnings report|earning by item type|no\.?\s*of\s*txn|wallet & transactions|payout \(bank transfer\)|registered devices/i.test(bodyTxt) ||
      /dashboard/i.test(location.href);
  }

  function findSidebarItem(label) {
    const wanted = norm(label);
    const all = [...document.querySelectorAll('a,button,li,div,span,p')]
      .filter(el => visible(el) && !inPanel(el))
      .filter(el => {
        const r = el.getBoundingClientRect();
        return r.left < 320 && r.width > 15 && r.height > 10 && r.height < 120;
      });

    // 1. Exact match after stripping icon text — keep innermost or direct a/button so click bubbles through div -> li
    const exact = all
      .filter(el => cleanTextWithoutIcons(el) === wanted)
      .sort((a, b) => a.querySelectorAll("*").length - b.querySelectorAll("*").length);
    if (exact.length) {
      return exact[0].closest?.('a,button,[role="button"]') || exact[0];
    }

    // 2. Fallback: raw text ends with or equals wanted (short elements only)
    const fallback = all
      .filter(el => {
        const t = norm(el.innerText || el.textContent).replace(/[→↓↑←❯›▸▾]/g, "").trim();
        return t && t.length <= wanted.length + 22 && (t === wanted || t.endsWith(" " + wanted));
      })
      .sort((a, b) => a.querySelectorAll("*").length - b.querySelectorAll("*").length);
    if (fallback.length) {
      return fallback[0].closest?.('a,button,[role="button"]') || fallback[0];
    }
    return null;
  }

  async function goToUnifiedAeps(fromAuto = false) {
    if (!licenseAllowed) return;
    if (fromAuto && !extensionEnabled) return;
    if (autoNavigatingNow) return;
    autoNavigatingNow = true;
    try {
      showStatus("AEPS पेज खोल रहे हैं…");
      // Step 1: Close any stacked popups (banners + Change Password)
      for (let i = 0; i < 8; i++) {
        if (fromAuto && !extensionEnabled) return;
        const closed = dismissBlockingPopups(!fromAuto);
        if (!closed) break;
        await sleep(380);
      }
      if (fromAuto && !extensionEnabled) return;

      if (isAepsFormPage()) {
        showStatus("✓ आप पहले से AEPS पेज पर हैं।");
        return;
      }

      if (isChooseDevicePage()) {
        await selectSavedDeviceIfOnChooseDevice(!fromAuto);
        return;
      }

      // DigiPay Web (digipayweb.csccloud.in): Sidebar has "AePS Services" -> "Balance Enquiry" (or Dashboard icon)
      if (isDigiPayWeb()) {
        let balItem = findSidebarItem("Balance Enquiry");
        if (!balItem) {
          const aepsMenu = findSidebarItem("AePS Services");
          if (aepsMenu) {
            showStatus("Sidebar में 'AePS Services' खोल रहे हैं…");
            realClick(aepsMenu);
            for (let w = 0; w < 5; w++) {
              await sleep(250);
              if (fromAuto && !extensionEnabled) return;
              balItem = findSidebarItem("Balance Enquiry");
              if (balItem) break;
            }
          }
        }
        if (fromAuto && !extensionEnabled) return;
        if (balItem) {
          autoNavigatedToAeps = true;
          realClick(balItem);
          logEvent("INFO", "nav:digipayWebAeps", {via: "sidebar", fromAuto});
          showStatus("✓ DigiPay Balance Enquiry खुल रहा है…");
        } else if (clickTab("Balance Enquiry", !fromAuto)) {
          autoNavigatedToAeps = true;
          logEvent("INFO", "nav:digipayWebAeps", {via: "card", fromAuto});
          showStatus("✓ DigiPay Balance Enquiry खुल रहा है…");
        } else {
          logEvent("WARN", "nav:digipayWebNotFound", {fromAuto});
          showStatus("DigiPay में 'AePS Services / Balance Enquiry' नहीं मिला।");
          return;
        }
        for (let i = 0; i < 8; i++) {
          await sleep(350);
          if (fromAuto && !extensionEnabled) return;
          if (isAepsFormPage()) {
            showStatus("✓ DigiPay AEPS खुल गया।");
            if (!fromAuto || extensionEnabled) setTimeout(() => autoFillCurrentForm(!fromAuto, true), 450);
            return;
          }
        }
        return;
      }

      // DigiPay Lite (digipaylite.in): Open Services -> Unified AEPS in left sidebar
      let aepsItem = findSidebarItem("Unified AEPS");
      if (!aepsItem) {
        const servicesItem = findSidebarItem("Services");
        if (servicesItem) {
          showStatus("Sidebar में 'Services' खोल रहे हैं…");
          realClick(servicesItem);
          for (let w = 0; w < 5; w++) {
            await sleep(250);
            if (fromAuto && !extensionEnabled) return;
            aepsItem = findSidebarItem("Unified AEPS");
            if (aepsItem) break;
          }
          if (!aepsItem && (!fromAuto || extensionEnabled) && servicesItem.parentElement && !inPanel(servicesItem.parentElement)) {
            realClick(servicesItem.parentElement);
            for (let w = 0; w < 4; w++) {
              await sleep(250);
              if (fromAuto && !extensionEnabled) return;
              aepsItem = findSidebarItem("Unified AEPS");
              if (aepsItem) break;
            }
          }
        }
      }
      if (fromAuto && !extensionEnabled) return;
      if (aepsItem) {
        autoNavigatedToAeps = true;
        realClick(aepsItem);
        logEvent("INFO", "nav:aepsClicked", {fromAuto});
        showStatus("✓ 'Unified AEPS' खोला गया, Choose Device का इंतज़ार…");
        for (let i = 0; i < 10; i++) {
          await sleep(400);
          if (fromAuto && !extensionEnabled) return;
          if (isChooseDevicePage()) {
            await selectSavedDeviceIfOnChooseDevice(!fromAuto);
            return;
          }
          if (isAepsFormPage()) {
            logEvent("INFO", "nav:aepsOpened", {fromAuto});
            showStatus("✓ Unified AEPS खुल गया।");
            return;
          }
        }
        logEvent("WARN", "nav:aepsWaitTimeout", {fromAuto});
      } else {
        logEvent("WARN", "nav:aepsNotFound", {fromAuto, hasServices: !!findSidebarItem("Services")});
        showStatus("Sidebar में 'Unified AEPS' नहीं मिला।");
      }
    } finally {
      autoNavigatingNow = false;
    }
  }

  function schedulePopupAndDeviceCheck() {
    if (!licenseAllowed || !extensionEnabled || !autoSkipPopups || autoNavigatingNow || isLoginPage()) return;
    if (isTransactionResultVisible()) return;
    clearTimeout(popupSweepTimer);
    popupSweepTimer = setTimeout(() => {
      if (!licenseAllowed || !extensionEnabled || isTransactionResultVisible() || isLoginPage()) return;
      // Add Customer modal khula hai to jab tak user save/close na kare, koi auto action na ho
      if (document.getElementById("csp-addcust-overlay")) return;

      // DigiPay Web (digipayweb.csccloud.in): NO login banner popups, NO Choose Device -> only auto-open AEPS from /dashboard
      if (IS_DIGIPAY_WEB) {
        if (!autoNavigatedToAeps && isDashboardPage()) {
          if (findSidebarItem("AePS Services") || findSidebarItem("Balance Enquiry")) {
            goToUnifiedAeps(true);
          }
        }
        return;
      }

      // DigiPay Lite (digipaylite.in): Close login banners/Change Password -> Services -> Unified AEPS -> Connect Device -> Verify Identity
      if (IS_DIGIPAY_LITE) {
        const msg = dismissBlockingPopups(false);
        if (msg) {
          closedLoginPopupThisLoad = true;
          autoNavigatedToAeps = false;
          showStatus("✓ " + msg);
          schedulePopupAndDeviceCheck();
          return;
        }
        if (!autoNavigatedToAeps && (isDashboardPage() || closedLoginPopupThisLoad)) {
          if (findSidebarItem("Services") || findSidebarItem("Unified AEPS")) {
            goToUnifiedAeps(true);
            return;
          }
        }
        if (isChooseDevicePage()) {
          selectSavedDeviceIfOnChooseDevice(false);
        } else {
          connectClickedOnThisScreen = false;
          chooseDeviceEnteredAt = 0;
        }
      }
    }, 450);
  }

  function btn(label, fn, cls = "", shortLabel = "", title = "") {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "csp-helper-btn " + cls;
    b.textContent = label;
    b.dataset.fullLabel = label;
    b.dataset.shortLabel = shortLabel || label;
    b.title = title || label;
    b.addEventListener("click", fn);
    return b;
  }

  function applyPanelAppearance(panel) {
    if (!panel) return;
    panel.style.setProperty("--csp-fs", fontSizePx + "px");
    const settingsBox = document.getElementById("csp-helper-settings");
    if (settingsBox) settingsBox.style.setProperty("--csp-fs", fontSizePx + "px");
  }

  function applyEnabledState(panel = document.getElementById("csp-helper-panel")) {
    if (panel) {
      panel.classList.toggle("csp-manual-mode", !extensionEnabled);
      const pwrBtn = panel.querySelector("#csp-helper-power");
      if (pwrBtn) {
        pwrBtn.textContent = extensionEnabled ? "⚡ Auto" : "✋ Manual";
        pwrBtn.title = extensionEnabled
          ? "अभी Auto मोड चालू है — क्लिक करके Manual मोड (Stop Auto) करें"
          : "अभी Manual मोड चालू है (सिर्फ क्लिक पर काम) — क्लिक करके Auto मोड करें";
        pwrBtn.classList.toggle("is-manual", !extensionEnabled);
      }
    }
    const settingsBox = document.getElementById("csp-helper-settings");
    if (settingsBox) {
      const autoBtn = settingsBox.querySelector('[data-workmode="auto"]');
      const manualBtn = settingsBox.querySelector('[data-workmode="manual"]');
      if (autoBtn) autoBtn.classList.toggle("active-auto", extensionEnabled);
      if (manualBtn) manualBtn.classList.toggle("active-manual", !extensionEnabled);
      const hint = settingsBox.querySelector("#csp-set-workmode-hint");
      if (hint) {
        hint.classList.toggle("is-manual", !extensionEnabled);
        hint.textContent = extensionEnabled
          ? "✓ अभी Auto मोड चालू है — याद रखना, भरना और पॉपअप सब अपने आप होगा।"
          : "✋ अभी Manual मोड चालू है — डेटा हमेशा अपने आप याद होगा, पर भरना/टैब/पॉपअप सिर्फ़ बटन क्लिक करने पर होगा।";
      }
    }
  }

  let rememberHooksAttached = false;
  function attachRememberHooks() {
    if (rememberHooksAttached) return;
    rememberHooksAttached = true;
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("paste", onPaste, true);
    document.addEventListener("input", onInput, true);
    document.addEventListener("change", onFieldChange, true);
    document.addEventListener("focusout", onFocusOut, true);
    document.addEventListener("mousedown", onMouseDown, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("change", onSelectChange, true);
  }

  function detachRememberHooks() {
    clearTimeout(saveTimer);
    if (!rememberHooksAttached) return;
    rememberHooksAttached = false;
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("paste", onPaste, true);
    document.removeEventListener("input", onInput, true);
    document.removeEventListener("change", onFieldChange, true);
    document.removeEventListener("focusout", onFocusOut, true);
    document.removeEventListener("mousedown", onMouseDown, true);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("change", onSelectChange, true);
  }

  function attachPageHooks() {
    if (hooksAttached) return;
    hooksAttached = true;
    observer.observe(document.documentElement, {subtree:true, childList:true, attributes:true, attributeFilter:["class","aria-selected","aria-current"]});
  }

  let mutationDebounceTimer = null;
  function detachPageHooks() {
    clearTimeout(tabFillTimer);
    clearTimeout(popupSweepTimer);
    clearTimeout(mutationDebounceTimer);
    observer.disconnect();
    hooksAttached = false;
  }

  let lastDetectedCscId = "";
  let lastVerifiedCscId = ""; // last CSC ID already sent to background (stops repeated GitHub checks)
  let cscPollTimer = null;

  function detectPageCscId() {
    if (isLoginPage()) return "";
    // Scan ONLY top header/navbar elements (never bare div/span across the whole page,
    // which would cause layout reflows on every 3.5s poll).
    const els = [...document.querySelectorAll('header *,nav *,.navbar *,.topbar *,[class*="header" i] *,[class*="profile" i] *')]
      .filter(el => el.children.length <= 4 && !inPanel(el) && !el.matches?.("input,textarea,select") && visible(el))
      .filter(el => {
        const r = el.getBoundingClientRect();
        return r.top >= -5 && r.top <= 115 && r.height > 8 && r.height <= 90 && r.left >= 180;
      });

    for (const el of els) {
      const txt = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
      if (!txt || txt.length > 90 || /₹|\bW1\b|\bW2\b|\.\d{2}\b/i.test(txt)) continue;
      // 1. DigiPay Web header: "Sanjay Nag (411632300012)"
      const paren12 = txt.match(/\((\d{12})\)/);
      if (paren12) return paren12[1];
      // 2. DigiPay Lite header: "01411632300012" (01 + 12-digit CSC ID)
      const lite14 = txt.match(/\b01(\d{12})\b/);
      if (lite14) return lite14[1];
      // 3. Standalone 12-digit CSC ID in top-right profile bar
      const plain12 = txt.match(/\b(\d{12})\b/);
      if (plain12) return plain12[1];
    }
    return "";
  }

  async function syncDetectedCscId() {
    if (lastDetectedCscId && lastDetectedCscId === lastVerifiedCscId
        && licenseState?.reason !== "csc_waiting" && licenseState?.reason !== "csc_mismatch") {
      return lastDetectedCscId;
    }
    const id = detectPageCscId();
    if (!id) return "";
    const changed = id !== lastDetectedCscId;
    lastDetectedCscId = id;
    // Sirf tab check karo jab CSC ID badla ho, pehla login verify baaki ho,
    // ya pichhli baar mismatch hua ho (page load par 1 baar). Har 3.5 sec
    // baar-baar check karne se GitHub config fetch loop ban raha tha.
    const needVerify = changed || licenseState?.reason === "csc_waiting" || licenseState?.reason === "csc_mismatch";
    if (needVerify && id !== lastVerifiedCscId) {
      const res = await send("CSP_LICENSE_SET_CSCID", {cscId: id});
      if (res?.status) {
        lastVerifiedCscId = id;
        licenseState = {...licenseState, ...res.status};
        applyLicenseState();
      }
    }
    return id;
  }

  function formatDaysLeftLabel(expires, daysLeft) {
    if (!expires) return "असीमित (Unlimited)";
    if (typeof daysLeft === "number") {
      if (daysLeft < 0 || (daysLeft === 0 && licenseState?.reason === "expired")) return `${expires} (समाप्त ❌)`;
      if (daysLeft === 0) return `${expires} (आज अंतिम दिन ⚠)`;
      if (daysLeft > 3650) return `${expires} (Lifetime ✓)`;
      return `${expires} (${daysLeft} दिन बाकी)`;
    }
    return expires;
  }

  function renderLicenseCard(cardEl) {
    if (!cardEl) return;
    cardEl.replaceChildren();
    const st = licenseState || {};
    cardEl.classList.toggle("is-active", !!licenseAllowed && !!st.configured);
    cardEl.classList.toggle("is-locked", !licenseAllowed);

    const statusLabels = {
      local: "🖥 Local Mode",
      active: st.offlineGrace
        ? `✅ Active (Offline — ${typeof st.offlineGraceDaysLeft === "number" ? st.offlineGraceDaysLeft : "?"} दिन बाकी)`
        : "✅ Active (चालू)",
      no_key: "🔑 Access Key नहीं डाली",
      invalid_key: "❌ गलत Access Key",
      key_disabled: "⏸ Admin द्वारा बंद",
      expired: "⏰ लाइसेंस समाप्त (Expired)",
      csc_waiting: "🔑 DigiPay लॉगिन बाकी",
      csc_mismatch: "🔒 दूसरी CSC ID पर लॉक",
      global_disabled: "⏸ मेंटेनेंस (बंद)",
      network_error: "🌐 सर्वर / इंटरनेट एरर"
    };
    const verStr = st.localVersion
      ? (st.updateAvailable && st.latestVersion ? `v${st.localVersion} → 🔔 v${st.latestVersion}` : `v${st.localVersion} (✓ लेटेस्ट)`)
      : `v${chrome.runtime.getManifest().version}`;
    const rows = [
      ["स्टेटस", statusLabels[st.reason] || (licenseAllowed ? "✅ चालू" : "🔒 बंद")],
      ["यूज़र का नाम", st.name || (st.configured ? "रजिस्टर नहीं" : "Local User")],
      ["Access Key", st.key || "नहीं डाली"],
      ["CSC ID लॉक", st.cscLockLabel || (lastDetectedCscId ? `🆔 ${lastDetectedCscId}` : "जाँच रहे हैं…")],
      ["प्लान", st.plan || (st.configured ? "Standard" : "Local")],
      ["वैधता (Expiry)", st.configured ? formatDaysLeftLabel(st.expires, st.daysLeft) : "असीमित"],
      ["वर्ज़न", verStr]
    ];
    if (st.phone) rows.splice(2, 0, ["मोबाइल / ID", st.phone]);
    if (st.checkedAt) {
      const t = new Date(st.checkedAt);
      const pad = n => String(n).padStart(2, "0");
      rows.push(["आखिरी जाँच", `${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}`]);
    }
    rows.forEach(([k, v]) => {
      const r = document.createElement("div");
      r.className = "csp-lic-row";
      const s = document.createElement("span"); s.textContent = k;
      const b = document.createElement("strong"); b.textContent = v; b.title = v;
      r.append(s, b);
      cardEl.append(r);
    });
    if (st.message) {
      const m = document.createElement("div");
      m.className = "csp-lic-msg" + (licenseAllowed ? " ok" : "");
      m.textContent = st.message;
      cardEl.append(m);
    }
  }

  function applyLicenseState(panel = document.getElementById("csp-helper-panel")) {
    licenseAllowed = licenseState?.allowed !== false;
    if (!licenseAllowed) {
      detachPageHooks();
      detachRememberHooks();
    } else {
      attachRememberHooks();
      if (extensionEnabled) {
        attachPageHooks();
      } else {
        detachPageHooks();
      }
    }
    if (panel) {
      panel.classList.toggle("csp-locked-mode", !licenseAllowed);
      const lockMsg = panel.querySelector("#csp-lock-msg");
      if (lockMsg) {
        lockMsg.textContent = licenseState?.message || "🔑 कृपया अपनी Access Key डालकर '✓ Verify' दबाएँ।";
        lockMsg.title = lockMsg.textContent;
      }
      const lockInput = panel.querySelector("#csp-lock-key");
      if (lockInput && !lockInput.value && licenseState?.key) {
        lockInput.value = licenseState.key;
      }
      const badgeEl = panel.querySelector("#csp-helper-user-badge");
      if (badgeEl) {
        if (licenseAllowed && licenseState?.configured && licenseState?.key) {
          const expShort = licenseState.expires
            ? (typeof licenseState.daysLeft === "number" && licenseState.daysLeft <= 3650 ? ` · ${licenseState.expires} (${licenseState.daysLeft}d)` : ` · ${licenseState.expires}`)
            : "";
          badgeEl.textContent = `👤 ${licenseState.name || licenseState.key} (${licenseState.key})${expShort}`;
          badgeEl.classList.add("show");
        } else {
          badgeEl.classList.remove("show");
        }
      }
      const noticeEl = panel.querySelector("#csp-helper-notice");
      if (noticeEl) {
        const parts = [];
        let isWarn = false;
        let isSuccess = false;
        let isUrgent = false;
        if (licenseState?.updateAvailable && licenseState?.latestVersion) {
          parts.push(`🔔 नया अपडेट v${licenseState.latestVersion} उपलब्ध`);
        }
        if (licenseState?.offlineGrace && typeof licenseState?.offlineGraceDaysLeft === "number" && licenseState.offlineGraceDaysLeft <= 1) {
          parts.push("⚠ इंटरनेट जल्द चालू करें — 1 दिन बाद Extension बंद हो जाएगा");
          isWarn = true;
        }
        if (licenseAllowed && typeof licenseState?.daysLeft === "number" && licenseState.daysLeft >= 0 && licenseState.daysLeft <= 7) {
          parts.push(`⚠ लाइसेंस ${licenseState.daysLeft === 0 ? "आज" : `${licenseState.daysLeft} दिन में`} समाप्त होगा (${licenseState.expires})`);
          isWarn = true;
        }
        const barNotif = licenseState?.notification;
        if (barNotif && barNotif.enabled && barNotif.style === "bar") {
          const notifText = [barNotif.title, barNotif.message].filter(Boolean).join(" — ");
          if (notifText) {
            parts.push(`📢 ${notifText}`);
            if (barNotif.type === "warning") isWarn = true;
            else if (barNotif.type === "success") isSuccess = true;
            else if (barNotif.type === "urgent") isUrgent = true;
          }
        }
        if (licenseState?.notice) parts.push(licenseState.notice);
        const msg = parts.join(" · ");
        noticeEl.textContent = msg;
        noticeEl.classList.toggle("warn", isWarn && !isUrgent);
        noticeEl.classList.toggle("notif-success", isSuccess && !isWarn && !isUrgent);
        noticeEl.classList.toggle("notif-urgent", isUrgent);
        noticeEl.classList.toggle("show", !!msg && licenseAllowed);
      }
    }
    renderAdminNotification(licenseState?.notification || null);
    renderLicenseCard(document.getElementById("csp-set-lic-card"));
    const setKeyIn = document.getElementById("csp-set-key-input");
    if (setKeyIn && document.activeElement !== setKeyIn && licenseState?.key) {
      setKeyIn.value = licenseState.key;
    }
  }

  let lastRenderedNotifKey = "";
  let sessionClosedNotifId = "";

  function removeAdminNotificationDom() {
    document.getElementById("csp-notif-overlay")?.remove();
    document.getElementById("csp-notif-toast")?.remove();
    lastRenderedNotifKey = "";
  }

  async function renderAdminNotification(notif) {
    if (!notif || !notif.enabled || notif.style === "bar" || (!notif.title && !notif.message)) {
      removeAdminNotificationDom();
      return;
    }
    const notifKey = JSON.stringify([notif.id, notif.title, notif.message, notif.type, notif.style, notif.dismissible, notif.linkUrl, notif.linkText]);
    if (sessionClosedNotifId === notif.id) {
      removeAdminNotificationDom();
      return;
    }
    if (notif.showOnce !== false) {
      try {
        const {cspDismissedNotifIds} = await chrome.storage.local.get("cspDismissedNotifIds");
        if (Array.isArray(cspDismissedNotifIds) && cspDismissedNotifIds.includes(notif.id)) {
          removeAdminNotificationDom();
          return;
        }
      } catch (_) {}
    }
    if (lastRenderedNotifKey === notifKey && (document.getElementById("csp-notif-overlay") || document.getElementById("csp-notif-toast"))) {
      return;
    }
    removeAdminNotificationDom();
    lastRenderedNotifKey = notifKey;

    const typeIcon = notif.type === "urgent" ? "🚨"
      : notif.type === "warning" ? "⚠️"
      : notif.type === "success" ? "✅"
      : "🔔";

    const card = document.createElement("div");
    card.className = `csp-notif-card type-${notif.type || "info"}`;

    const head = document.createElement("div");
    head.className = "csp-notif-head";
    const titleEl = document.createElement("div");
    titleEl.className = "csp-notif-title";
    titleEl.textContent = `${typeIcon} ${notif.title || "Admin सूचना (Notification)"}`;
    head.appendChild(titleEl);

    const dismissNotif = async () => {
      sessionClosedNotifId = notif.id;
      removeAdminNotificationDom();
      if (notif.showOnce !== false) {
        try {
          const {cspDismissedNotifIds} = await chrome.storage.local.get("cspDismissedNotifIds");
          const arr = Array.isArray(cspDismissedNotifIds) ? cspDismissedNotifIds.slice(-29) : [];
          if (!arr.includes(notif.id)) arr.push(notif.id);
          await chrome.storage.local.set({cspDismissedNotifIds: arr});
        } catch (_) {}
      }
    };

    if (notif.dismissible !== false) {
      const closeX = document.createElement("button");
      closeX.type = "button";
      closeX.className = "csp-notif-x";
      closeX.title = "बंद करें";
      closeX.textContent = "×";
      closeX.addEventListener("click", dismissNotif);
      head.appendChild(closeX);
    }
    card.appendChild(head);

    if (notif.message) {
      const body = document.createElement("div");
      body.className = "csp-notif-body";
      body.textContent = notif.message;
      card.appendChild(body);
    }

    if (notif.linkUrl || notif.dismissible !== false) {
      const foot = document.createElement("div");
      foot.className = "csp-notif-foot";
      if (notif.linkUrl && /^https?:\/\//i.test(notif.linkUrl)) {
        const a = document.createElement("a");
        a.className = "csp-notif-btn link";
        a.href = notif.linkUrl;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = `🔗 ${notif.linkText || "लिंक खोलें"}`;
        foot.appendChild(a);
      }
      if (notif.dismissible !== false) {
        const okBtn = document.createElement("button");
        okBtn.type = "button";
        okBtn.className = "csp-notif-btn primary";
        okBtn.textContent = "✓ ठीक है";
        okBtn.addEventListener("click", dismissNotif);
        foot.appendChild(okBtn);
      }
      card.appendChild(foot);
    }

    if (notif.style === "toast") {
      const toast = document.createElement("div");
      toast.id = "csp-notif-toast";
      toast.appendChild(card);
      document.documentElement.appendChild(toast);
    } else {
      const overlay = document.createElement("div");
      overlay.id = "csp-notif-overlay";
      overlay.appendChild(card);
      document.documentElement.appendChild(overlay);
    }
  }

  function setExtensionEnabled(nextVal, persist = true) {
    extensionEnabled = !!nextVal;
    if (licenseAllowed && extensionEnabled) {
      attachPageHooks();
      lastActiveTab = getActiveTabSignature();
    } else {
      detachPageHooks();
    }
    if (persist) savePrefs({cspExtensionEnabled: extensionEnabled});
    applyEnabledState();
    logEvent("INFO", extensionEnabled ? "mode:auto" : "mode:manual");
    showStatus(extensionEnabled
      ? "⚡ Auto मोड चालू — याद रखना, भरना और पॉपअप सब अपने आप होंगे।"
      : "✋ Manual मोड चालू — डेटा हमेशा अपने आप याद होगा; भरने/खोलने के लिए बटन (AEPS, Balance, Cash, भरें) दबाएँ।");
  }

  function applyPanelMode(panel) {
    if (!panel) return;
    const isBar = panelMode === "bar";
    if (isBar) {
      if (panel.style.left || panel.style.top) {
        savedBoxPos = {left: panel.style.left, top: panel.style.top, right: panel.style.right};
      }
      panel.style.left = "";
      panel.style.top = "";
      panel.style.right = "";
    } else if (savedBoxPos) {
      if (savedBoxPos.left) panel.style.left = savedBoxPos.left;
      if (savedBoxPos.top) panel.style.top = savedBoxPos.top;
      if (savedBoxPos.right) panel.style.right = savedBoxPos.right;
    }
    panel.classList.toggle("csp-bar-mode", isBar);
    applyPanelAppearance(panel);
    applyEnabledState(panel);
    const titleEl = panel.querySelector("#csp-helper-title");
    if (titleEl) {
      const tag = IS_DIGIPAY_WEB ? "Web" : (IS_DIGIPAY_LITE ? "Lite" : "");
      titleEl.textContent = isBar ? (tag ? `CSP ${tag}` : "CSP") : (tag ? `CSP (${tag})` : "CSP Automation");
    }
    const modeBtn = panel.querySelector("#csp-helper-mode");
    if (modeBtn) {
      modeBtn.textContent = isBar ? "⬆ बॉक्स" : "⬇ पट्टी";
      modeBtn.title = isBar ? "बॉक्स मोड में बदलें" : "नीचे एक लाइन पट्टी मोड में बदलें";
    }
    const autoChk = panel.querySelector("#csp-helper-autoskip");
    if (autoChk) autoChk.checked = autoSkipPopups;
    const autoText = panel.querySelector("#csp-helper-autoskip-label");
    if (autoText) autoText.textContent = isBar ? "Auto" : "Login Popups बंद + Auto AEPS";
    panel.querySelectorAll("button.csp-helper-btn").forEach(b => {
      b.textContent = isBar ? (b.dataset.shortLabel || b.dataset.fullLabel) : (b.dataset.fullLabel || b.textContent);
    });
    const settingsBox = document.getElementById("csp-helper-settings");
    if (settingsBox) settingsBox.classList.toggle("csp-settings-above-bar", isBar);
  }

  function toggleSettingsModal() {
    const existing = document.getElementById("csp-helper-settings");
    if (existing) {
      existing.remove();
      return;
    }
    const panel = document.getElementById("csp-helper-panel");
    const box = document.createElement("aside");
    box.id = "csp-helper-settings";
    box.style.setProperty("--csp-fs", fontSizePx + "px");
    if (panelMode === "bar") box.classList.add("csp-settings-above-bar");

    box.innerHTML = `
      <div class="csp-set-head">
        <strong>⚙ CSP सेटिंग्स</strong>
        <button type="button" id="csp-set-close" title="बंद करें">×</button>
      </div>
      <div class="csp-set-row">
        <label>कार्य मोड (Work Mode)</label>
        <div class="csp-set-seg">
          <button type="button" data-workmode="auto" class="${extensionEnabled ? "active-auto" : ""}">⚡ Auto (अपने आप)</button>
          <button type="button" data-workmode="manual" class="${!extensionEnabled ? "active-manual" : ""}">✋ Manual (सिर्फ क्लिक पर)</button>
        </div>
        <div id="csp-set-workmode-hint" class="csp-set-mode-hint ${!extensionEnabled ? "is-manual" : ""}">
          ${extensionEnabled
            ? "✓ अभी Auto मोड चालू है — याद रखना, भरना और पॉपअप सब अपने आप होगा।"
            : "✋ अभी Manual मोड चालू है — डेटा हमेशा अपने आप याद होगा, पर भरना/टैब/पॉपअप सिर्फ़ बटन क्लिक करने पर होगा।"}
        </div>
      </div>
      <div class="csp-set-row">
        <label>डिस्प्ले मोड</label>
        <div class="csp-set-seg">
          <button type="button" data-mode="panel" class="${panelMode === "panel" ? "active" : ""}">⬆ बॉक्स</button>
          <button type="button" data-mode="bar" class="${panelMode === "bar" ? "active" : ""}">⬇ नीचे पट्टी</button>
        </div>
      </div>
      <div class="csp-set-row">
        <label>टेक्स्ट साइज़: <strong id="csp-set-fs-val">${fontSizePx}px</strong></label>
        <div class="csp-set-range">
          <button type="button" id="csp-set-fs-dec">A-</button>
          <input type="range" id="csp-set-fs" min="12" max="19" step="1" value="${fontSizePx}">
          <button type="button" id="csp-set-fs-inc">A+</button>
        </div>
      </div>
      <div class="csp-set-row">
        <label>Auto-Save समय (टाइप रुकने पर)</label>
        <select id="csp-set-delay">
          <option value="1000" ${autoSaveDelayMs === 1000 ? "selected" : ""}>1 सेकंड</option>
          <option value="2000" ${autoSaveDelayMs === 2000 ? "selected" : ""}>2 सेकंड (डिफ़ॉल्ट)</option>
          <option value="3000" ${autoSaveDelayMs === 3000 ? "selected" : ""}>3 सेकंड</option>
          <option value="4000" ${autoSaveDelayMs === 4000 ? "selected" : ""}>4 सेकंड</option>
          <option value="0" ${autoSaveDelayMs === 0 ? "selected" : ""}>बंद (सिर्फ 'याद रखें' बटन से)</option>
        </select>
      </div>
      <label class="csp-set-check">
        <input type="checkbox" id="csp-set-autoskip" ${autoSkipPopups ? "checked" : ""}>
        <span>Login Popups अपने आप बंद + Auto AEPS</span>
      </label>
      <div class="csp-set-sep"></div>
      <div class="csp-set-row">
        <label>ऑटो लॉग फाइल सेव</label>
        <select id="csp-set-logmode">
          <option value="off" ${autoLogMode === "off" ? "selected" : ""}>बंद (सिर्फ Manual बटन से) (डिफ़ॉल्ट)</option>
          <option value="errors" ${autoLogMode === "errors" ? "selected" : ""}>सिर्फ Error / Problem आने पर</option>
          <option value="always" ${autoLogMode === "always" ? "selected" : ""}>हमेशा (हर एक्टिविटी पर)</option>
        </select>
      </div>
      <div class="csp-set-row">
        <label>डिबग लॉग टूल्स</label>
        <div class="csp-set-logs" id="csp-set-logs"></div>
      </div>
      <div class="csp-set-sep"></div>
      <div class="csp-set-row">
        <label>🪪 यूज़र और लाइसेंस जानकारी (License)</label>
        <div id="csp-set-lic-card" class="csp-lic-card"></div>
        <div class="csp-set-key-row">
          <input type="text" id="csp-set-key-input" placeholder="Access Key डालें (जैसे DOST1)" value="${licenseState?.key || ""}">
          <button type="button" id="csp-set-key-save" class="csp-helper-btn">✓ Verify</button>
        </div>
        <div class="csp-set-key-actions">
          <button type="button" id="csp-set-key-check" class="csp-helper-btn">🔄 स्टेटस चेक</button>
          <button type="button" id="csp-set-key-logout" class="csp-helper-btn danger-btn">🚪 Key हटाएँ</button>
        </div>
      </div>
      <button type="button" id="csp-set-reset" class="csp-set-reset">डिफ़ॉल्ट सेटिंग्स रीसेट करें</button>
    `;

    document.documentElement.appendChild(box);
    box.querySelector("#csp-set-close").addEventListener("click", () => box.remove());
    box.querySelectorAll("[data-workmode]").forEach(b => {
      b.addEventListener("click", () => {
        setExtensionEnabled(b.dataset.workmode === "auto", true);
      });
    });

    // Mode buttons
    box.querySelectorAll("[data-mode]").forEach(b => {
      b.addEventListener("click", () => {
        panelMode = b.dataset.mode;
        savePrefs({cspPanelMode: panelMode});
        box.querySelectorAll("[data-mode]").forEach(x => x.classList.toggle("active", x.dataset.mode === panelMode));
        applyPanelMode(panel);
        logEvent("INFO", "settings:mode", {mode: panelMode});
        showStatus(panelMode === "bar" ? "✓ नीचे पट्टी मोड सेव हो गया।" : "✓ बॉक्स मोड सेव हो गया।");
      });
    });

    // Font size controls
    const fsInput = box.querySelector("#csp-set-fs");
    const fsVal = box.querySelector("#csp-set-fs-val");
    const updateFontSize = val => {
      fontSizePx = Math.max(12, Math.min(19, Number(val) || 14));
      fsInput.value = String(fontSizePx);
      fsVal.textContent = `${fontSizePx}px`;
      savePrefs({cspFontSizePx: fontSizePx});
      applyPanelAppearance(panel);
      logEvent("INFO", "settings:fontSize", {fontSizePx});
    };
    fsInput.addEventListener("input", () => updateFontSize(fsInput.value));
    box.querySelector("#csp-set-fs-dec").addEventListener("click", () => updateFontSize(fontSizePx - 1));
    box.querySelector("#csp-set-fs-inc").addEventListener("click", () => updateFontSize(fontSizePx + 1));

    // Auto-save delay
    box.querySelector("#csp-set-delay").addEventListener("change", e => {
      autoSaveDelayMs = Number(e.target.value);
      savePrefs({cspAutoSaveDelayMs: autoSaveDelayMs});
      logEvent("INFO", "settings:autoSaveDelay", {autoSaveDelayMs});
      showStatus(autoSaveDelayMs === 0 ? "✓ Auto-Save बंद (सिर्फ 'याद रखें' बटन काम करेगा)।" : `✓ Auto-Save समय ${autoSaveDelayMs / 1000} सेकंड सेव हुआ।`);
    });

    // Auto skip toggle
    box.querySelector("#csp-set-autoskip").addEventListener("change", e => {
      autoSkipPopups = !!e.target.checked;
      savePrefs({cspAutoSkipPopups: autoSkipPopups});
      const mainChk = document.getElementById("csp-helper-autoskip");
      if (mainChk) mainChk.checked = autoSkipPopups;
      logEvent("INFO", "settings:autoSkip", {enabled: autoSkipPopups});
      if (autoSkipPopups) schedulePopupAndDeviceCheck();
      showStatus(autoSkipPopups ? "✓ Login Popups + Auto AEPS चालू किया गया।" : "Login Popups + Auto AEPS बंद किया गया।");
    });

    // Auto log file mode
    box.querySelector("#csp-set-logmode").addEventListener("change", e => {
      autoLogMode = e.target.value;
      savePrefs({cspAutoLogMode: autoLogMode});
      const labels = {
        errors: "सिर्फ Error/Problem आने पर",
        off: "बंद (Manual)",
        always: "हमेशा (हर एक्टिविटी पर)"
      };
      showStatus(`✓ ऑटो लॉग सेव: ${labels[autoLogMode] || autoLogMode} (स्थायी सेव)`);
    });

    // Log buttons inside settings
    box.querySelector("#csp-set-logs").append(
      btn("📋 लॉग कॉपी", copyLogs, "subtle", "📋 कॉपी", "लॉग कॉपी करें"),
      btn("⬇ लॉग सेव", downloadLogs, "subtle", "⬇ सेव", "Downloads में सेव करें"),
      btn("🗑 साफ", clearLogs, "subtle", "🗑 साफ", "पुराने लॉग साफ करें")
    );

    // Access Key & Remote Status controls
    const keyInput = box.querySelector("#csp-set-key-input");
    const saveKeyBtn = box.querySelector("#csp-set-key-save");
    const checkKeyBtn = box.querySelector("#csp-set-key-check");
    const logoutKeyBtn = box.querySelector("#csp-set-key-logout");
    const runKeyAction = async (mode) => {
      const cardEl = box.querySelector("#csp-set-lic-card");
      if (mode === "save" && !(keyInput?.value || "").trim()) {
        licenseState = {...licenseState, message: "🔑 कृपया पहले अपनी Access Key लिखें।"};
        renderLicenseCard(cardEl);
        return;
      }
      if (saveKeyBtn) saveKeyBtn.disabled = true;
      if (checkKeyBtn) checkKeyBtn.disabled = true;
      if (logoutKeyBtn) logoutKeyBtn.disabled = true;
      try {
        const curCsc = detectPageCscId() || lastDetectedCscId;
        let res;
        if (mode === "save") res = await send("CSP_LICENSE_SET_KEY", {key: keyInput?.value || "", cscId: curCsc});
        else if (mode === "logout") res = await send("CSP_LICENSE_CLEAR_KEY");
        else res = await send("CSP_LICENSE_CHECK_NOW", {cscId: curCsc});
        if (res?.ok && res?.status) {
          licenseState = {...licenseState, ...res.status};
          applyLicenseState(panel);
          if (licenseAllowed) {
            refreshMemory();
            showStatus(licenseState.message || `✅ रजिस्ट्रेशन सफल! (${licenseState.name || licenseState.key})`);
          }
        } else {
          licenseState = {...licenseState, message: "⚠ Extension से संपर्क नहीं हो पाया — कृपया पेज रिफ्रेश या chrome://extensions में Reload (↻) करें।"};
          renderLicenseCard(cardEl);
        }
      } finally {
        if (saveKeyBtn) saveKeyBtn.disabled = false;
        if (checkKeyBtn) checkKeyBtn.disabled = false;
        if (logoutKeyBtn) logoutKeyBtn.disabled = false;
      }
    };
    saveKeyBtn?.addEventListener("click", () => runKeyAction("save"));
    keyInput?.addEventListener("keydown", e => { if (e.key === "Enter") runKeyAction("save"); });
    checkKeyBtn?.addEventListener("click", () => runKeyAction("check"));
    logoutKeyBtn?.addEventListener("click", () => {
      if (keyInput) keyInput.value = "";
      runKeyAction("logout");
    });
    applyLicenseState(panel);

    // Reset button
    box.querySelector("#csp-set-reset").addEventListener("click", () => {
      panelMode = "bar";
      fontSizePx = 14;
      autoSaveDelayMs = 2000;
      autoSkipPopups = true;
      autoLogMode = "off";
      savePrefs({cspPanelMode: panelMode, cspFontSizePx: fontSizePx, cspAutoSaveDelayMs: autoSaveDelayMs, cspAutoSkipPopups: autoSkipPopups, cspAutoLogMode: autoLogMode});
      setExtensionEnabled(false, true);
      applyPanelMode(panel);
      box.remove();
      showStatus("✓ सेटिंग्स डिफ़ॉल्ट पर रीसेट हो गईं (Manual, नीचे पट्टी, 14px, 2s, लॉग बंद)।");
    });
  }

  function makeDraggable(panel, handle) {
    let dragging = false, sx = 0, sy = 0, left = 0, top = 0;
    handle.addEventListener("pointerdown", e => {
      if (panel.classList.contains("csp-bar-mode")) return;
      if (e.target.closest("button")) return;
      const r = panel.getBoundingClientRect(); dragging = true; sx = e.clientX; sy = e.clientY; left = r.left; top = r.top;
      panel.style.right = "auto"; handle.setPointerCapture(e.pointerId); e.preventDefault();
    });
    handle.addEventListener("pointermove", e => {
      if (!dragging) return;
      panel.style.left = Math.max(0, Math.min(innerWidth - panel.offsetWidth, left + e.clientX - sx)) + "px";
      panel.style.top = Math.max(0, Math.min(innerHeight - 60, top + e.clientY - sy)) + "px";
    });
    const stop = () => {
      if (dragging && !panel.classList.contains("csp-bar-mode")) {
        savedBoxPos = {left: panel.style.left, top: panel.style.top, right: panel.style.right};
      }
      dragging = false;
    };
    handle.addEventListener("pointerup", stop); handle.addEventListener("pointercancel", stop);
  }

  // Toolbar ka "+ नया ग्राहक" button — Aadhaar pehle se registered mile to RED + LOCK ho jata hai
  function onAddCustomerButtonClick() {
    if (addCustomerExists) {
      const c = toolbarCustomerInfo || {};
      showAddCustomerToast(
        "info",
        "🔒 Customer Pehle Se Maujood Hai",
        `${c.CustomerName || "Yeh grahak"}${c.CustomerID ? ` (ID #${c.CustomerID})` : ""}${c.Phone ? ` · Mobile ${c.Phone}` : ""} — naya customer add karne ki zaroorat nahi.`
      );
      return;
    }
    openAddCustomerPopup();
  }

  function setAddCustomerBtnState(exists, customer) {
    addCustomerExists = !!exists;
    if (customer !== undefined) toolbarCustomerInfo = customer || null;
    if (!addCustomerBtn) return;
    addCustomerBtn.classList.toggle("success", !exists);
    addCustomerBtn.classList.toggle("danger", exists);
    addCustomerBtn.classList.toggle("csp-helper-btn-locked", exists);
    if (exists) {
      const c = toolbarCustomerInfo || {};
      addCustomerBtn.dataset.fullLabel = "🔒 यह ग्राहक पहले से मौजूद है — Add नहीं करें";
      addCustomerBtn.dataset.shortLabel = "🔒 मौजूद";
      addCustomerBtn.title = `Customer pehle se maujood hai${c.CustomerName ? `: ${c.CustomerName}` : ""}${c.CustomerID ? ` (ID #${c.CustomerID})` : ""}${c.Phone ? `, Mobile ${c.Phone}` : ""}. Naya add karne ki zaroorat nahi.`;
    } else {
      addCustomerBtn.dataset.fullLabel = "➕ नया ग्राहक जोड़ें · Alt+Shift+G";
      addCustomerBtn.dataset.shortLabel = "➕ ग्राहक";
      addCustomerBtn.title = "CSP ke Mobile/Aadhaar auto-fill karke naya grahak add karein (Page block ho to browser-level shortcut Alt+Shift+G dabayein)";
    }
    const panel = document.getElementById("csp-helper-panel");
    const isBar = panel?.classList.contains("csp-bar-mode");
    addCustomerBtn.textContent = isBar ? addCustomerBtn.dataset.shortLabel : addCustomerBtn.dataset.fullLabel;
  }

  let serverStatusTimer = null;
  async function refreshServerStatus() {
    const el = document.getElementById("csp-helper-server");
    if (!el) return;
    let r = null;
    try { r = await send("CRM_SERVER_STATUS", {}, 3500); } catch (_) { }
    const online = !!(r && r.ok && r.online);
    el.textContent = online ? "🟢 Online" : "🔴 Offline";
    el.classList.toggle("online", online);
    el.classList.toggle("offline", !online);
    el.title = online
      ? `Cash Management server chal raha hai${r.base ? " · " + r.base : ""}`
      : "Cash Management server (localhost:4000) se connect nahi ho raha";
  }

  function buildPanel() {
    if (document.getElementById("csp-helper-panel")) return;
    const panel = document.createElement("section"); panel.id = "csp-helper-panel";
    panel.innerHTML = `
      <div class="csp-helper-head" id="csp-helper-drag">
        <strong id="csp-helper-title">CSP Automation</strong>
        <span id="csp-helper-server" class="csp-helper-server" title="Server status check ho raha hai…">🟡</span>
        <div class="csp-helper-head-actions">
          <button id="csp-helper-power" type="button" class="csp-helper-power-btn" title="Auto / Manual मोड बदलें">⚡ Auto</button>
          <button id="csp-helper-settings-btn" type="button" class="csp-helper-mode-btn" title="सेटिंग्स (मोड, टेक्स्ट साइज़, लॉग)">⚙</button>
          <button id="csp-helper-close" type="button" title="बंद करें">×</button>
        </div>
      </div>
      <div id="csp-helper-user-badge"></div>
      <div id="csp-helper-notice"></div>
      <div id="csp-helper-lockbox">
        <div id="csp-lock-msg" class="csp-lock-msg">🔑 कृपया अपनी Access Key डालकर '✓ Verify' दबाएँ।</div>
        <div class="csp-lock-form">
          <input type="text" id="csp-lock-key" placeholder="Access Key डालें">
          <button type="button" id="csp-lock-verify">✓ Verify</button>
        </div>
      </div>
      <div class="csp-helper-grid" id="csp-helper-tabs"></div>
      <div class="csp-helper-sep"></div>
      <div class="csp-helper-subtitle">याद की गई जानकारी</div>
      <div id="csp-helper-memory-state" class="csp-helper-memory-state">मेमोरी जाँच रहे हैं…</div>
      <div id="csp-helper-memory-details" class="csp-helper-memory-details"></div>
      <div class="csp-helper-grid" id="csp-helper-customer"></div>
      <div class="csp-helper-logs" id="csp-helper-logs"></div>
      <p id="csp-helper-status" role="status">Mobile/Aadhaar टाइप करें। डेटा अपने आप सेव होगा। Other चुनकर सूची से बैंक चुनें।</p>
      <small>सेव होने पर ✓ पुष्टि दिखेगी। डेटा Chrome session memory में रहता है। ग्राहक की अनुमति लें और काम पूरा होने पर Clear करें। पेज block हो (finger scan / transaction) तो <b>Alt+Shift+G</b> दबाएँ — ग्राहक जोड़ने की अलग विंडो खुलेगी।</small>`;
    document.documentElement.appendChild(panel);
    clearInterval(serverStatusTimer);
    refreshServerStatus();
    serverStatusTimer = setInterval(refreshServerStatus, 8000);
    panel.querySelector("#csp-helper-close").addEventListener("click", () => { document.getElementById("csp-helper-settings")?.remove(); panel.remove(); });
    panel.querySelector("#csp-helper-power").addEventListener("click", () => setExtensionEnabled(!extensionEnabled, true));
    panel.querySelector("#csp-helper-settings-btn").addEventListener("click", toggleSettingsModal);
    makeDraggable(panel, panel.querySelector("#csp-helper-drag"));
    panel.querySelector("#csp-helper-tabs").append(
      btn("Popups बंद → Unified AEPS खोलें", () => goToUnifiedAeps(false), "success", "AEPS", "Popups बंद करके Unified AEPS खोलें"),
      btn("Balance Enquiry · Alt+1", () => showStatus(clickTab("Balance Enquiry", true) ? "Balance Enquiry चुना गया।" : "Balance Enquiry टैब नहीं मिला।"), "", "Balance", "Balance Enquiry (Alt+1)"),
      btn("Cash Withdrawal · Alt+2", () => showStatus(clickTab("Cash Withdrawal", true) ? "Cash Withdrawal चुना गया।" : "Cash Withdrawal टैब नहीं मिला।"), "", "Cash", "Cash Withdrawal (Alt+2)")
    );
    addCustomerBtn = btn("➕ नया ग्राहक जोड़ें", onAddCustomerButtonClick, "success", "➕ ग्राहक", "CSP ke Mobile/Aadhaar auto-fill karke naya grahak add karein");
    setAddCustomerBtnState(addCustomerExists, toolbarCustomerInfo);
    // Foorced immediate check — ticket: lock nahi laga pada page refresh ke baad.
    // Isse button pe lock shuru se dikhega aur 3.5s scan bhi force-re-fetch karega.
    checkAadhaarFromDom();
    const clearCustomerData = async () => {
      clearTimeout(saveTimer);
      liveAadhaarDigits = "";
      lastToolbarAadhaarChecked = "";
      setAddCustomerBtnState(false);
      await clearSessionFallback();
      await send("CSP_SESSION_CLEAR");
      selectedBank = "";
      bankCategory = "";
      lastSavedSignature = "";
      renderMemory({}, false);
      logEvent("INFO", "session:cleared");
      showStatus("ग्राहक डेटा साफ कर दिया गया।");
    };
    // Jagah bachane ke liye: याद रखें · भरें · साफ करें ek 3-dot menu me
    const moreWrap = document.createElement("div");
    moreWrap.className = "csp-more-wrap";
    const moreMenu = document.createElement("div");
    moreMenu.className = "csp-more-menu";
    moreMenu.innerHTML = `
      <button type="button" data-more="remember">💾 याद रखें</button>
      <button type="button" data-more="fill">⬇ दूसरे फॉर्म में भरें</button>
      <button type="button" data-more="clear" class="danger-item">🧹 ग्राहक डेटा साफ करें</button>
    `;
    const closeMoreMenu = () => { moreMenu.style.display = "none"; };
    const moreBtn = btn("⋮", () => {
      const willOpen = moreMenu.style.display !== "block";
      moreMenu.style.display = willOpen ? "block" : "none";
      if (willOpen) setTimeout(() => document.addEventListener("click", closeMoreMenu, { once: true }), 0);
    }, "subtle", "⋮", "Aur options: याद रखें · भरें · साफ करें");
    moreMenu.querySelector('[data-more="remember"]').addEventListener("click", () => { closeMoreMenu(); rememberManually(); });
    moreMenu.querySelector('[data-more="fill"]').addEventListener("click", () => { closeMoreMenu(); fillManually(); });
    moreMenu.querySelector('[data-more="clear"]').addEventListener("click", () => { closeMoreMenu(); clearCustomerData(); });
    moreWrap.append(moreBtn, moreMenu);

    panel.querySelector("#csp-helper-customer").append(
      btn("🔍 CRM Search", openCrmSearchPopup, "subtle", "🔍", "Local CRM (localhost:4000) se customer search karein (Shortcut: Q)"),
      addCustomerBtn,
      moreWrap
    );
    panel.querySelector("#csp-helper-logs").append(
      btn("📋 लॉग कॉपी", copyLogs, "subtle", "📋", "लॉग कॉपी करें"),
      btn("⬇ लॉग सेव", downloadLogs, "subtle", "⬇", "लॉग फाइल Downloads में सेव करें"),
      btn("लॉग साफ", clearLogs, "subtle", "🗑", "पुराने लॉग साफ करें")
    );
    const lockInput = panel.querySelector("#csp-lock-key");
    const lockBtn = panel.querySelector("#csp-lock-verify");
    const verifyLockKey = async () => {
      const msgEl = panel.querySelector("#csp-lock-msg");
      const rawKey = (lockInput?.value || "").trim().toUpperCase();
      if (!rawKey) {
        if (msgEl) msgEl.textContent = "🔑 कृपया पहले अपनी Access Key लिखें (जैसे DOST1)।";
        lockInput?.focus();
        return;
      }
      if (lockBtn) {
        lockBtn.disabled = true;
        lockBtn.textContent = "⏳ जाँच…";
      }
      if (msgEl) msgEl.textContent = `⏳ Access Key ('${rawKey}') वेरिफाई कर रहे हैं…`;
      try {
        const curCsc = detectPageCscId() || lastDetectedCscId;
        const res = await send("CSP_LICENSE_SET_KEY", {key: rawKey, cscId: curCsc});
        if (res?.ok && res?.status) {
          licenseState = {...licenseState, ...res.status};
          applyLicenseState(panel);
          if (licenseAllowed) {
            refreshMemory();
            showStatus(licenseState.message || `✅ रजिस्ट्रेशन सफल! नाम: ${licenseState.name || licenseState.key} · वैधता: ${licenseState.expires || "Unlimited"}`);
          }
        } else if (msgEl) {
          msgEl.textContent = "⚠ Extension से संपर्क नहीं हो पाया — कृपया पेज रिफ्रेश या chrome://extensions में 1 बार Reload (↻) करें।";
        }
      } finally {
        if (lockBtn) {
          lockBtn.disabled = false;
          lockBtn.textContent = "✓ Verify";
        }
      }
    };
    lockBtn?.addEventListener("click", verifyLockKey);
    lockInput?.addEventListener("keydown", e => { if (e.key === "Enter") verifyLockKey(); });
    applyPanelMode(panel);
    applyLicenseState(panel);
    refreshMemory();
  }

  function togglePanel() {
    const p = document.getElementById("csp-helper-panel");
    if (p) { document.getElementById("csp-helper-settings")?.remove(); p.remove(); } else buildPanel();
  }

  function getActiveTabSignature() {
    if (!isAepsFormPage() || isTransactionResultVisible()) return "";
    const activeTexts = [...document.querySelectorAll('[role="tab"][aria-selected="true"],.mat-tab-label-active,.mdc-tab--active,.nav-link.active,.nav-link[aria-current="page"],[data-bs-toggle="tab"].active')]
      .filter(el => visible(el) && !inPanel(el))
      .map(el => norm(el.innerText || el.textContent));
    const serviceMatch = activeTexts.find(t => /balance enquiry|cash withdrawal|mini statement|cash deposit/i.test(t));
    if (serviceMatch) {
      const m = serviceMatch.match(/balance enquiry|cash withdrawal|mini statement|cash deposit/i);
      if (m) return norm(m[0]);
    }
    const route = norm(location.pathname + " " + location.hash);
    if (/balance[-_\s]?enquiry/i.test(route)) return "balance enquiry";
    if (/cash[-_\s]?withdrawal/i.test(route)) return "cash withdrawal";
    if (/mini[-_\s]?statement/i.test(route)) return "mini statement";
    if (/cash[-_\s]?deposit/i.test(route)) return "cash deposit";
    return "";
  }

  lastActiveTab = getActiveTabSignature();

  const observer = new MutationObserver(mutations => {
    if (!licenseAllowed || !extensionEnabled) return;
    if (mutations.every(m => inPanel(m.target))) return;
    if (mutationDebounceTimer) return;
    mutationDebounceTimer = setTimeout(() => {
      mutationDebounceTimer = null;
      if (!licenseAllowed || !extensionEnabled) return;
      if (isTransactionResultVisible()) {
        pauseAutoUntilTabSwitch = true;
        lastTxAt = Date.now();
        return;
      }
      schedulePopupAndDeviceCheck();
      const active = getActiveTabSignature();
      if (active && active !== lastActiveTab) {
        lastActiveTab = active;
        pauseAutoUntilTabSwitch = false;
        lastFilledTab = "";
        clearTimeout(tabFillTimer);
        tabFillTimer = setTimeout(() => {
          if (!licenseAllowed || !extensionEnabled) return;
          const focused = document.activeElement;
          if (focused && !inPanel(focused) && focused.matches?.("input,textarea")) return;
          autoFillCurrentForm(false);
        }, 650);
      }
    }, 120);
  });

  const onStorageChanged = (changes, area) => {
    if (area !== "local") return;
    const panel = document.getElementById("csp-helper-panel");
    if (changes.cspLicenseStatus && changes.cspLicenseStatus.newValue && typeof changes.cspLicenseStatus.newValue === "object") {
      licenseState = {...licenseState, ...changes.cspLicenseStatus.newValue};
      applyLicenseState(panel);
    }
    if (changes.cspExtensionEnabled && typeof changes.cspExtensionEnabled.newValue === "boolean") {
      if (changes.cspExtensionEnabled.newValue !== extensionEnabled) {
        setExtensionEnabled(changes.cspExtensionEnabled.newValue, false);
      }
    }
    if (changes.cspPanelMode && (changes.cspPanelMode.newValue === "bar" || changes.cspPanelMode.newValue === "panel")) {
      panelMode = changes.cspPanelMode.newValue;
      applyPanelMode(panel);
    }
    if (changes.cspFontSizePx && typeof changes.cspFontSizePx.newValue === "number") {
      fontSizePx = changes.cspFontSizePx.newValue;
      applyPanelAppearance(panel);
    }
    if (changes.cspAutoSaveDelayMs && typeof changes.cspAutoSaveDelayMs.newValue === "number") {
      autoSaveDelayMs = changes.cspAutoSaveDelayMs.newValue;
    }
    if (changes.cspAutoSkipPopups && typeof changes.cspAutoSkipPopups.newValue === "boolean") {
      autoSkipPopups = changes.cspAutoSkipPopups.newValue;
      const chk = document.getElementById("csp-helper-autoskip");
      if (chk) chk.checked = autoSkipPopups;
    }
    if (changes.cspAutoLogMode && typeof changes.cspAutoLogMode.newValue === "string") {
      autoLogMode = changes.cspAutoLogMode.newValue;
    }
  };
  try { chrome.storage.onChanged.addListener(onStorageChanged); } catch (_) {}

  const onRuntimeMessage = msg => {
    if (msg?.type !== "CSP_COMMAND") return;
    if (msg.command === "toggle-panel") togglePanel();
    if (!licenseAllowed) return;
    // Browser-level shortcut (Alt+Shift+G) se add-customer popup - page block hone par bhi
    if (msg.command === "add-customer") {
      if (document.getElementById("csp-addcust-overlay")) closeAddCustomerPopup();
      else openAddCustomerPopup();
      return;
    }
    if (msg.command === "balance-enquiry") {
      if (!document.getElementById("csp-helper-panel")) buildPanel();
      clickTab("Balance Enquiry", true);
    }
    if (msg.command === "cash-withdrawal") {
      if (!document.getElementById("csp-helper-panel")) buildPanel();
      clickTab("Cash Withdrawal", true);
    }
  };
  chrome.runtime.onMessage.addListener(onRuntimeMessage);

  window.__cspHelperCleanup = () => {
    flushLogs();
    clearInterval(cscPollTimer);
    cscPollTimer = null;
    detachPageHooks();
    detachRememberHooks();
    window.removeEventListener("error", onWinError);
    window.removeEventListener("unhandledrejection", onUnhandledRejection);
    try { chrome.storage.onChanged.removeListener(onStorageChanged); } catch (_) {}
    try { chrome.runtime.onMessage.removeListener(onRuntimeMessage); } catch (_) {}
    document.getElementById("csp-helper-settings")?.remove();
    document.getElementById("csp-helper-panel")?.remove();
    document.getElementById("csp-notif-overlay")?.remove();
    document.getElementById("csp-notif-toast")?.remove();
  };

  loadPrefs().then(async () => {
    const bootHelper = async () => {
      const initialCsc = detectPageCscId();
      if (initialCsc) lastDetectedCscId = initialCsc;
      logEvent("INFO", "init", {
        path: location.pathname,
        hotReload: wasHotReloaded,
        workMode: extensionEnabled ? "auto" : "manual",
        license: licenseState?.reason || "local",
        autoSkipPopups,
        preferredDevice: preferredDevice || "none",
        panelMode
      });
      if (prevPos) savedBoxPos = prevPos;
      buildPanel();
      if (prevPos && panelMode === "panel") {
        const p = document.getElementById("csp-helper-panel");
        if (p) {
          if (prevPos.left) p.style.left = prevPos.left;
          if (prevPos.top) p.style.top = prevPos.top;
          if (prevPos.right) p.style.right = prevPos.right;
        }
      }
      applyLicenseState();
      syncDetectedCscId();
      clearInterval(cscPollTimer);
      cscPollTimer = setInterval(() => { syncDetectedCscId(); checkAadhaarFromDom(); }, 3500);
      refreshMemory();
      if (licenseAllowed) {
        if (extensionEnabled) {
          lastActiveTab = getActiveTabSignature();
          schedulePopupAndDeviceCheck();
          if (wasHotReloaded) showStatus("✓ Extension अपडेट हो गया (⚡ Auto मोड)।");
        } else {
          showStatus("✋ Manual मोड चालू — डेटा हमेशा अपने आप याद होगा; भरने के लिए बटन दबाएँ।");
        }
      }
      // Sync license asynchronously in background so offline server never delays CSP startup
      send("CSP_LICENSE_GET", {cscId: initialCsc}).then((licRes) => {
        if (licRes?.status) {
          licenseState = {...licenseState, ...licRes.status};
          licenseAllowed = licenseState.allowed !== false;
          applyLicenseState();
        }
      }).catch(() => {});
    };

    // Login / OTP screen par extension ko poori tarah silent rakho —
    // koi panel, observer, hook ya background fetch mat chalao jab tak login poora na ho.
    if (isLoginPage()) {
      const loginWaitTimer = setInterval(() => {
        if (!isLoginPage()) {
          clearInterval(loginWaitTimer);
          bootHelper();
        }
      }, 1500);
      return;
    }

    await bootHelper();
  });
})();
