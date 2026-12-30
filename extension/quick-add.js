// Quick Add Customer window - Digipay page se bilkul alag context me chalta hai.
// Page block/freeze ho to bhi ye window kaam karti hai.
// Logic CSP panel ke "Naya Grahak" popup jaisa hi hai (family detect, duplicate checks, khata mode),
// bas data page ke bajaye CSP session se prefill hota hai.
(function () {
  const $ = (id) => document.getElementById(id);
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

  // In-page `send()` jaisa hi: chrome.runtime message + timeout
  const send = (type, data, timeoutMs) => new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve({ ok: false, error: "timeout" });
    }, Number(timeoutMs) > 0 ? Number(timeoutMs) : 6000);
    try {
      chrome.runtime.sendMessage({ type, data }, (r) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const err = chrome.runtime.lastError;
        resolve(err ? { ok: false, error: String(err.message || err) } : (r || { ok: false, error: "no response" }));
      });
    } catch (e) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ok: false, error: String(e && e.message ? e.message : e) });
    }
  });

  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));

  function formatAadhaarDigits(digits) {
    if (String(digits || "").length === 12) return `${digits.slice(0, 4)} ${digits.slice(4, 8)} ${digits.slice(8, 12)}`;
    return String(digits || "");
  }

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

  async function loadSession() {
    let s = null;
    try {
      const r = await chrome.storage.session.get("cspCustomerSession");
      s = r.cspCustomerSession || null;
    } catch (_) { }
    if (!s) {
      try {
        const r = await chrome.storage.local.get("cspCustomerSessionFallback");
        const fb = r.cspCustomerSessionFallback || null;
        if (fb && (!fb.savedAt || Date.now() - Number(fb.savedAt) < 30 * 60 * 1000)) {
          s = fb;
        }
      } catch (_) { }
    }
    return s || {};
  }

  async function getCrmBases() {
    let cfg = {};
    try { cfg = await chrome.storage.local.get(["cm_server_url", "cm_api_token"]); } catch (_) { }
    const bases = [];
    if (cfg.cm_server_url) bases.push(String(cfg.cm_server_url).replace(/\/+$/, ""));
    for (const h of ["http://127.0.0.1:4000", "http://localhost:4000", "http://127.0.0.1:3000", "http://localhost:3000"]) {
      if (!bases.includes(h)) bases.push(h);
    }
    return { bases, apiToken: cfg.cm_api_token || "" };
  }

  // Background API se seedha project server (jab extension message se reply na aaye)
  async function directCrmGet(path, timeoutMs) {
    const { bases, apiToken } = await getCrmBases();
    for (const base of bases) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs || 4000);
      try {
        const headers = { Accept: "application/json" };
        if (apiToken) headers["X-Api-Token"] = apiToken;
        const resp = await fetch(`${base}${path}`, { headers, credentials: "include", cache: "no-store", signal: ctrl.signal });
        clearTimeout(timer);
        if (resp.ok) {
          const json = await resp.json().catch(() => null);
          if (json) return json;
        }
      } catch (_) {
        clearTimeout(timer);
      }
    }
    return null;
  }

  // Project server (localhost:4000) online hai ya nahi - window khulte hi dikhao
  async function checkServerStatus() {
    const el = $("qaServerStatus");
    const txt = $("qaServerText");
    if (!el || !txt) return;
    const { bases } = await getCrmBases();
    for (const base of bases) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 2500);
      try {
        const resp = await fetch(`${base}/api/health`, { cache: "no-store", signal: ctrl.signal });
        clearTimeout(timer);
        if (resp.ok) {
          el.className = "qa-server online";
          txt.textContent = `Server Online · ${base.replace(/^https?:\/\//, "")}`;
          return;
        }
      } catch (_) {
        clearTimeout(timer);
      }
    }
    el.className = "qa-server offline";
    txt.textContent = "Server Offline · Cash Management (localhost:4000) se connect nahi ho raha";
  }
  checkServerStatus();
  setInterval(checkServerStatus, 8000);

  // Window ki last position/size yaad rakho (drag ya band karne par)
  function saveWindowBounds() {
    try {
      chrome.storage.local.set({
        quickAddWindowBounds: {
          left: window.screenX,
          top: window.screenY,
          width: window.outerWidth,
          height: window.outerHeight
        }
      });
    } catch (_) { }
  }
  window.addEventListener("pagehide", saveWindowBounds);
  window.addEventListener("beforeunload", saveWindowBounds);
  window.addEventListener("resize", saveWindowBounds);

  let phoneBlocked = false;
  let aadhaarBlocked = false;
  let aadhaarCheckSeq = 0;
  let phoneCheckSeq = 0;
  let phoneCheckTimer = null;
  let aadhaarCheckTimer = null;

  const showFeedback = (kind, html) => {
    if (!feedbackEl) return;
    feedbackEl.className = `csp-addcust-feedback csp-addcust-${kind}`;
    feedbackEl.innerHTML = html;
  };

  const setCheck = (el, kind, html) => {
    if (!el) return;
    el.className = `csp-addcust-check csp-addcust-${kind}`;
    el.innerHTML = html;
    el.style.display = html ? "block" : "none";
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
    const joint = document.querySelector('input[name="cspAddcustKhataMode"]:checked')?.value === "Joint";
    khataHelpEl.innerHTML = joint
      ? "🤝 <b>Joint Family Khata:</b> Is sadasya ka sara udhaar-jama hisaab sidhe Parivar Mukhiya ke ledger khate me judega."
      : "👤 <b>Separate Khata:</b> Inka udhaar aur jama inke naam par darz hoga, par ye ek hi parivar aur mobile se jude rahenge.";
  };
  document.querySelectorAll('input[name="cspAddcustKhataMode"]').forEach((r) => r.addEventListener("change", updateKhataHelp));

  function closeFamilySection() {
    if (familyEl) familyEl.style.display = "none";
    if (parentIdEl) parentIdEl.value = "";
  }

  function isDummyMobileQuick(phone) {
    const d = String(phone || "").replace(/\D/g, "");
    if (d.length === 0 || /^0+$/.test(d)) return true;
    if (d.length < 10) return false;
    const l10 = d.slice(-10);
    if (/^[0-5]\d{9}$/.test(l10)) return true;
    if (/^(\d)\1{9}$/.test(l10) || /^\d{1,4}0{6,}$/.test(l10) || /^(\d)\1{4}(\d)\2{4}$/.test(l10) || /^(\d{2})\1{4}$/.test(l10)) return true;
    if (/^(?:94000000|99999999|90000000|80000000|70000000|60000000|98765432)\d{2}$/.test(l10)) return true;
    if (["1234567890", "0123456789", "9876543210", "0987654321", "9988776655", "9876598765"].includes(l10)) return true;
    return false;
  }

  // Project ka handleCustomerPhoneOrNameChange() - same /api/customers/check-phone
  async function runPhoneCheck() {
    const phone = String(mobileInput?.value || "").replace(/\D/g, "").slice(-10);
    const name = String(nameInput?.value || "").trim();
    const seq = ++phoneCheckSeq;

    if (!phone || phone.length < 10 || isDummyMobileQuick(phone)) {
      if (phone && phone.length === 10 && isDummyMobileQuick(phone)) {
        setCheck(phoneFeedbackEl, "warn", "ℹ️ Dummy mobile number — Customer me save nahi hoga.");
      } else {
        setCheck(phoneFeedbackEl, "", "");
      }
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
      res = { ok: false, error: String(err && err.message ? err.message : err) };
    }
    if (seq !== phoneCheckSeq) return;

    if (!res || !res.ok || !res.data) {
      setCheck(phoneFeedbackEl, "info", `ℹ️ Family check abhi nahi hua (${esc((res && res.error) || "server offline")}). Save phir bhi try kar sakte hain.`);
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

  // Project ka handleCustomerAadhaarChange() - same /api/customers/check-aadhaar
  async function runAadhaarCheck() {
    const digits = String(aadhaarInput?.value || "").replace(/\D/g, "").slice(0, 12);
    const seq = ++aadhaarCheckSeq;

    if (!digits) {
      setCheck(aadhaarFeedbackEl, "", "");
      if (aadhaarBlocked) { aadhaarBlocked = false; refreshSaveState(); }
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
      res = { ok: false, error: String(err && err.message ? err.message : err) };
    }
    if (!res || !res.ok || !res.data) {
      const direct = await directPromise;
      if (direct) res = { ok: true, data: direct };
    }
    if (seq !== aadhaarCheckSeq) return;

    if (!res || !res.ok || !res.data) {
      setCheck(aadhaarFeedbackEl, "info", `ℹ️ Aadhaar check abhi nahi hua (${esc((res && res.error) || "server offline")}).`);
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
      `);
      aadhaarBlocked = true;
      refreshSaveState();
    } else {
      setCheck(aadhaarFeedbackEl, "success", `<div><b>12-Digit Aadhaar Verified:</b> Yeh Aadhaar card number bilkul unique aur valid hai.</div>`);
      if (aadhaarBlocked) { aadhaarBlocked = false; refreshSaveState(); }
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

  mobileInput?.addEventListener("input", () => {
    const digits = String(mobileInput.value || "").replace(/\D/g, "").slice(0, 10);
    if (mobileInput.value !== digits) mobileInput.value = digits;
    schedulePhoneCheck();
  });
  mobileInput?.addEventListener("blur", schedulePhoneCheck);
  aadhaarInput?.addEventListener("input", () => {
    const digits = String(aadhaarInput.value || "").replace(/\D/g, "").slice(0, 12);
    const next = digits.length > 8
      ? `${digits.slice(0, 4)} ${digits.slice(4, 8)} ${digits.slice(8)}`
      : (digits.length > 4 ? `${digits.slice(0, 4)} ${digits.slice(4)}` : digits);
    if (aadhaarInput.value !== next) aadhaarInput.value = next;
    runAadhaarCheck();
  });
  aadhaarInput?.addEventListener("blur", runAadhaarCheck);

  $("csp-addcust-close-btn")?.addEventListener("click", () => window.close());
  $("csp-addcust-cancel")?.addEventListener("click", () => window.close());
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") window.close(); });

  // CSP session se auto-fill (page yahan nahi hai, isliye saved session se)
  setTimeout(async () => {
    try {
      const stored = await loadSession();
      const mobile = String(stored.mobile || "").replace(/\D/g, "").slice(-10);
      const aadDigits = String(stored.aadhaar || "").replace(/\D/g, "").slice(-12);

      if (mobileInput && !mobileInput.value.trim() && mobile) mobileInput.value = mobile;
      if (aadhaarInput && !aadhaarInput.value.trim() && aadDigits.length === 12) {
        aadhaarInput.value = formatAadhaarDigits(aadDigits);
      }

      if (autofillEl) {
        const chips = [];
        if (mobile) chips.push(`<span class="csp-addcust-chip">📱 ${mobile}</span>`);
        if (aadDigits.length === 12) chips.push(`<span class="csp-addcust-chip aad">🪪 ${formatAadhaarDigits(aadDigits)}</span>`);
        autofillEl.innerHTML = chips.length
          ? `<span>✅ CSP session se auto-filled:</span> ${chips.join("")} <span style="font-weight:600;color:#0f766e;">(verify karke save karein)</span>`
          : `<span>ℹ️ CSP session me mobile/Aadhaar nahi mila — aap manually bhar sakte hain.</span>`;
      }

      // Pre-filled mobile/Aadhaar par bhi duplicate + family check chalayein
      if (mobile) schedulePhoneCheck();
      if (aadDigits.length === 12) scheduleAadhaarCheck();
    } catch (_) { }
  }, 40);

  saveBtn?.addEventListener("click", async () => {
    const name = toTitleCaseWords(String(nameInput?.value || "").trim());
    const cleanAadhaar = String(aadhaarInput?.value || "").replace(/\D/g, "");
    let phone = String(mobileInput?.value || "").replace(/\D/g, "");
    if (phone.length > 10) phone = phone.slice(-10);
    if (phone && isDummyMobileQuick(phone)) phone = "";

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
      payload.KhataMode = document.querySelector('input[name="cspAddcustKhataMode"]:checked')?.value || "Separate";
      payload.IsFamilyMember = true;
    }

    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = "⏳ Save ho raha hai…";
    }
    showFeedback("info", "⏳ Local CRM me grahak save ho raha hai…");

    let res = null;
    try {
      res = await send("CRM_ADD_CUSTOMER", { payload });
    } catch (err) {
      res = { ok: false, error: String(err && err.message ? err.message : err) };
    }

    if (res && res.ok) {
      const cust = res.customer || {};
      const custId = cust.CustomerID || cust.CustomerId || "";
      const custName = cust.CustomerName || name;
      showFeedback("success", `✅ Grahak save ho gaya!${custId ? ` ID: #${custId} ·` : ""} <b>${custName}</b> ka khata project database me ban gaya.`);
      // Agla sadasya add kar sake isliye name/aadhaar clear, mobile rakho
      if (nameInput) nameInput.value = "";
      if (aadhaarInput) aadhaarInput.value = "";
      if (dobInput) dobInput.value = "";
      setCheck(aadhaarFeedbackEl, "", "");
      aadhaarBlocked = false;
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = "✓ Customer Save Karein";
      }
      schedulePhoneCheck();
      nameInput?.focus();
    } else {
      const errMsg = (res && res.error) || "Customer save nahi ho paya.";
      showFeedback("error", `⚠ ${String(errMsg).replace(/</g, "&lt;")}${res && res.needLogin ? "<br><small>Local CRM me login karein ya extension Options me API Token set karein.</small>" : ""}`);
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = res && res.needLogin ? "🔐 Login / Token Zaroori" : "✓ Customer Save Karein";
      }
    }
  });
})();
