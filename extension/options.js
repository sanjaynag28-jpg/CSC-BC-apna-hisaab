document.addEventListener('DOMContentLoaded', async () => {
  const $ = (id) => document.getElementById(id);

  const serverUrl = $('serverUrl');
  const apiToken = $('apiToken');
  const grabberMode = $('grabberMode');
  const cspExtEnabled = $('cspExtEnabled');
  const cspAutoSkipPopups = $('cspAutoSkipPopups');
  const cspQShortcut = $('cspQShortcut');
  const cspPanelMode = $('cspPanelMode');
  const cspAutoSaveDelay = $('cspAutoSaveDelay');
  const cspFontSize = $('cspFontSize');
  const cspFontVal = $('cspFontVal');
  const cspFallbackEnabled = $('cspFallbackEnabled');
  const cspFallbackMobile = $('cspFallbackMobile');
  const serverPill = $('serverPill');
  const statusMsg = $('statusMsg');

  function showMsg(text, isError = false) {
    statusMsg.textContent = text;
    statusMsg.style.color = isError ? '#dc2626' : '#15803d';
    statusMsg.style.display = 'block';
    setTimeout(() => { statusMsg.style.display = 'none'; }, 3200);
  }

  function normalizeUrl(raw) {
    let s = (raw || '').trim();
    if (!s) return 'http://localhost:4000';
    if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
    s = s.replace(/\/+$/, '');
    try {
      const parsed = new URL(s);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('Invalid');
      return parsed.origin;
    } catch (_) {
      return null;
    }
  }

  async function testServerConnection() {
    serverPill.classList.remove('online', 'offline');
    serverPill.textContent = '🟡 Checking Server...';
    const base = normalizeUrl(serverUrl.value) || 'http://localhost:4000';
    const headers = { Accept: 'application/json' };
    if (apiToken.value.trim()) headers['X-Api-Token'] = apiToken.value.trim();
    try {
      const res = await fetch(`${base}/api/customers/autofill-search?q=&limit=1`, { headers, credentials: 'include', cache: 'no-store' });
      if (res.ok) {
        serverPill.classList.add('online');
        serverPill.textContent = `🟢 Connected (${base.replace(/^https?:\/\//, '')})`;
      } else {
        serverPill.classList.add('offline');
        serverPill.textContent = `🔴 HTTP ${res.status} (${base.replace(/^https?:\/\//, '')})`;
      }
    } catch (_) {
      serverPill.classList.add('offline');
      serverPill.textContent = `🔴 Offline (${base.replace(/^https?:\/\//, '')})`;
    }
  }

  async function loadMemory() {
    try {
      const r = await chrome.storage.session.get('cspCustomerSession');
      const d = r?.cspCustomerSession || {};
      $('memMob').textContent = d.mobile || '-';
      $('memAad').textContent = d.aadhaar || '-';
      $('memMode').textContent = d.bankCategory || (d.bank ? 'Other' : '-');
      $('memBank').textContent = d.bank || '-';
    } catch (_) { }
  }

  async function loadLogCount() {
    try {
      const { cspDebugLogs } = await chrome.storage.local.get('cspDebugLogs');
      $('logCount').textContent = Array.isArray(cspDebugLogs) ? cspDebugLogs.length : 0;
    } catch (_) { }
  }

  async function loadAllSettings() {
    const items = await chrome.storage.local.get([
      'cm_server_url', 'cm_api_token', 'cm_grabber_mode',
      'cspExtensionEnabled', 'cspAutoSkipPopups', 'cspQShortcutEnabled',
      'cspPanelMode', 'cspAutoSaveDelayMs', 'cspFontSizePx',
      'cspFallbackMobileEnabled', 'cspFallbackMobile'
    ]);
    serverUrl.value = items.cm_server_url || 'http://localhost:4000';
    apiToken.value = items.cm_api_token || '';
    grabberMode.value = items.cm_grabber_mode === 'in_page' ? 'in_page' : 'project_tab';

    cspExtEnabled.checked = items.cspExtensionEnabled === true;
    cspAutoSkipPopups.checked = items.cspAutoSkipPopups !== false;
    cspQShortcut.checked = items.cspQShortcutEnabled !== false;
    cspPanelMode.value = items.cspPanelMode === 'panel' ? 'panel' : 'bar';
    cspAutoSaveDelay.value = String(typeof items.cspAutoSaveDelayMs === 'number' ? items.cspAutoSaveDelayMs : 2000);
    const fs = (typeof items.cspFontSizePx === 'number' && items.cspFontSizePx >= 12 && items.cspFontSizePx <= 19) ? items.cspFontSizePx : 14;
    cspFontSize.value = String(fs);
    cspFontVal.textContent = `${fs}px`;
    cspFallbackEnabled.checked = items.cspFallbackMobileEnabled !== false;
    cspFallbackMobile.value = (items.cspFallbackMobile && /^\d{10}$/.test(items.cspFallbackMobile)) ? items.cspFallbackMobile : '9400000000';
  }

  cspFontSize.addEventListener('input', () => {
    cspFontVal.textContent = `${cspFontSize.value}px`;
  });

  $('saveBtn').addEventListener('click', async () => {
    const cleanUrl = normalizeUrl(serverUrl.value);
    if (!cleanUrl) {
      showMsg('❌ Kripya sahi Server URL dalein (e.g. http://localhost:4000)', true);
      return;
    }
    const fbMob = cspFallbackMobile.value.replace(/\D/g, '').slice(-10);
    if (cspFallbackEnabled.checked && fbMob.length !== 10) {
      showMsg('❌ Fallback Mobile 10 digits ka hona chahiye (e.g. 9400000000)', true);
      return;
    }

    serverUrl.value = cleanUrl;
    if (fbMob) cspFallbackMobile.value = fbMob;

    await chrome.storage.local.set({
      cm_server_url: cleanUrl,
      cm_api_token: apiToken.value.trim(),
      cm_grabber_mode: grabberMode.value,
      cspExtensionEnabled: cspExtEnabled.checked,
      cspAutoSkipPopups: cspAutoSkipPopups.checked,
      cspQShortcutEnabled: cspQShortcut.checked,
      cspPanelMode: cspPanelMode.value,
      cspAutoSaveDelayMs: parseInt(cspAutoSaveDelay.value, 10) || 0,
      cspFontSizePx: parseInt(cspFontSize.value, 10) || 14,
      cspFallbackMobileEnabled: cspFallbackEnabled.checked,
      cspFallbackMobile: fbMob || '9400000000'
    });

    showMsg('✅ Saari settings save ho gayi hain!');
    testServerConnection();
  });

  $('testConnBtn').addEventListener('click', testServerConnection);
  $('openCrmBtn').addEventListener('click', () => {
    const url = normalizeUrl(serverUrl.value) || 'http://localhost:4000';
    chrome.tabs.create({ url });
  });
  $('refreshMemBtn').addEventListener('click', loadMemory);
  $('clearMemBtn').addEventListener('click', async () => {
    await chrome.storage.session.remove('cspCustomerSession');
    try { await chrome.storage.local.remove(['cspCustomerSessionFallback', 'cm_last_typed_aadhaar']); } catch (_) {}
    await loadMemory();
    showMsg('🗑️ Customer memory saaf kar di gayi.');
  });

  $('copyLogsBtn').addEventListener('click', async () => {
    const { cspDebugLogs } = await chrome.storage.local.get('cspDebugLogs');
    const text = JSON.stringify(cspDebugLogs || [], null, 2);
    try {
      await navigator.clipboard.writeText(text);
      showMsg('📋 Debug logs clipboard par copy ho gaye!');
    } catch (_) {
      showMsg('❌ Copy nahi ho saka', true);
    }
  });

  $('clearLogsBtn').addEventListener('click', async () => {
    await chrome.storage.local.remove('cspDebugLogs');
    await loadLogCount();
    showMsg('🗑️ Debug logs saaf ho gaye.');
  });

  $('resetAllBtn').addEventListener('click', async () => {
    if (!confirm('Kya aap saari extension settings default par reset karna chahte hain?')) return;
    await chrome.storage.local.remove([
      'cm_server_url', 'cm_api_token', 'cm_grabber_mode',
      'cspExtensionEnabled', 'cspAutoSkipPopups', 'cspQShortcutEnabled',
      'cspPanelMode', 'cspAutoSaveDelayMs', 'cspFontSizePx',
      'cspFallbackMobileEnabled', 'cspFallbackMobile'
    ]);
    await loadAllSettings();
    await testServerConnection();
    showMsg('✅ Saari settings default par reset ho gayi hain.');
  });

  await loadAllSettings();
  await Promise.all([testServerConnection(), loadMemory(), loadLogCount()]);
});
