// ---------------------------------------------------------------------------
// MULTI-PC 2-WAY LAN SYNC SETTINGS (Optional Master / Agent)
// ---------------------------------------------------------------------------
function onLanSyncRoleChange(fromUserAction = false) {
    const role = document.getElementById('lanSyncRole')?.value || 'STANDALONE';
    const isAgent = role === 'AGENT';
    const isMaster = role === 'MASTER';
    const show = (id, vis) => {
        const el = document.getElementById(id);
        if (el) el.style.display = vis ? '' : 'none';
    };
    show('lanSyncKeyGroup', isMaster);
    show('lanSyncMasterUrlGroup', isAgent);
    show('lanSyncDiscoverBox', isAgent);
    show('lanSyncSaveBtn', !isAgent);
    show('lanSyncAgentBtn', isAgent);
    show('lanSyncMetaRow', isAgent || isMaster);
    show('lanSyncNowBtn', isAgent);
    show('lanSyncPeersBox', isMaster);
    if (isMaster && typeof loadLanSyncPeers === 'function') loadLanSyncPeers();
    if (fromUserAction && isAgent && typeof window.showServerModePickerModal === 'function') {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        window.currentUser = null;
        window.showServerModePickerModal();
        const sharedBtn = document.getElementById('smpSharedPcBtn');
        if (sharedBtn) sharedBtn.click();
    } else if (isAgent) {
        discoverMastersForAgent();
    }
}

async function discoverMastersForAgent() {
    const listEl = document.getElementById('lanSyncDiscoveredList');
    if (!listEl) return;
    listEl.innerHTML = '⏳ Same Wi-Fi par Main PC dhoondh raha hai...';
    try {
        const res = await fetch(`${API}/sync/discover`, {
            headers: typeof getAuthHeaders === 'function' ? getAuthHeaders(false) : {}
        });
        const json = await res.json();
        const masters = Array.isArray(json.masters) ? json.masters : [];
        if (!masters.length) {
            listEl.innerHTML = '⚠️ Koi Main PC nahi mila. Check karein ki Main PC par <b>Main Server (Master)</b> ON hai aur dono same Wi-Fi par hain (ya neeche Main PC IP daalein).';
            return;
        }
        listEl.innerHTML = masters.map(m => `
            <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; padding:10px 12px; margin-bottom:6px; border-radius:9px; background:var(--card-bg, #ffffff); border:1.5px solid rgba(16,185,129,0.45);">
                <div>
                    <div style="font-weight:800; font-size:14px; color:var(--text-primary, #0f172a);">👑 ${escapeHtml(m.shopName || 'Main Shop')} <span style="font-weight:600; font-size:12px; color:#64748b;">(${escapeHtml(m.pcName || '')})</span></div>
                    <div style="font-size:11.5px; font-family:monospace; color:#059669;">${escapeHtml(m.url)}</div>
                </div>
                <button type="button" class="btn-success btn-sm" onclick="connectToDiscoveredMaster('${escapeHtml(m.url)}', '${escapeHtml(m.shopName || m.pcName || 'Main PC')}')">
                    🔗 Connect
                </button>
            </div>
        `).join('');
    } catch (err) {
        listEl.innerHTML = '❌ Scan error: ' + escapeHtml(err.message);
    }
}

function openLanPinModal(masterUrl = '', label = 'Main PC') {
    const existing = document.getElementById('lanSyncPinModal');
    if (existing) existing.remove();

    const modal = document.createElement('div');
    modal.id = 'lanSyncPinModal';
    modal.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,0.45);backdrop-filter:blur(6px);z-index:999999;display:flex;align-items:center;justify-content:center;padding:16px;font-family:"Segoe UI",system-ui,sans-serif;';
    modal.innerHTML = `
        <div style="background:#ffffff;width:100%;max-width:420px;border-radius:16px;border:1.5px solid #cbd5e1;box-shadow:0 22px 50px rgba(15,23,42,0.2);overflow:hidden;color:#0f172a;">
            <div style="padding:16px 20px;background:#f8fafc;border-bottom:1.5px solid #e2e8f0;display:flex;align-items:center;justify-content:space-between;gap:10px;">
                <div>
                    <div style="font-size:15.5px;font-weight:800;color:#0f172a;">🔗 Main PC se Connect Karein</div>
                    <div style="font-size:12px;color:#475569;font-weight:600;margin-top:2px;">${escapeHtml(label || 'Main PC')}${masterUrl ? ` (${escapeHtml(masterUrl)})` : ''}</div>
                </div>
                <button type="button" id="lanPinModalClose" style="background:#e2e8f0;color:#334155;border:none;width:28px;height:28px;border-radius:8px;font-weight:800;cursor:pointer;">✕</button>
            </div>
            <form id="lanPinModalForm" style="padding:18px 20px;display:flex;flex-direction:column;gap:12px;">
                <label style="font-size:12.5px;font-weight:700;color:#334155;">Main PC ka 6-Digit Connect PIN daalein:</label>
                <input type="text" id="lanPinModalInput" inputmode="numeric" maxlength="6" autocomplete="off" placeholder="• • • • • •"
                    style="width:100%;box-sizing:border-box;padding:12px 14px;border:1.5px solid #cbd5e1;border-radius:10px;background:#f8fafc;color:#0f172a;font-family:monospace;font-size:22px;font-weight:800;letter-spacing:0.28em;text-align:center;outline:none;" />
                <div id="lanPinModalErr" style="display:none;font-size:12px;font-weight:700;color:#dc2626;background:#fef2f2;border:1px solid #fecaca;padding:8px 10px;border-radius:8px;"></div>
                <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:4px;">
                    <button type="button" id="lanPinModalCancel" style="padding:9px 16px;border-radius:9px;border:1.5px solid #cbd5e1;background:#ffffff;color:#334155;font-weight:700;font-size:13px;cursor:pointer;">Cancel</button>
                    <button type="submit" id="lanPinModalSubmit" style="padding:9px 18px;border-radius:9px;border:none;background:#059669;color:#ffffff;font-weight:800;font-size:13px;cursor:pointer;box-shadow:0 2px 8px rgba(5,150,105,0.28);">Connect Karein</button>
                </div>
            </form>
        </div>
    `;
    document.body.appendChild(modal);

    const inp = document.getElementById('lanPinModalInput');
    const errBox = document.getElementById('lanPinModalErr');
    const submitBtn = document.getElementById('lanPinModalSubmit');
    const close = () => modal.remove();
    document.getElementById('lanPinModalClose').onclick = close;
    document.getElementById('lanPinModalCancel').onclick = close;
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    setTimeout(() => inp?.focus(), 40);

    document.getElementById('lanPinModalForm').onsubmit = async (e) => {
        e.preventDefault();
        const cleanPin = (inp?.value || '').trim();
        if (!/^\d{6}$/.test(cleanPin)) {
            errBox.textContent = 'Sahi 6-digit numeric PIN daalein (jaise 836025).';
            errBox.style.display = 'block';
            inp?.focus();
            return;
        }
        errBox.style.display = 'none';
        submitBtn.disabled = true;
        submitBtn.textContent = 'Connect ho raha hai...';

        const keyEl = document.getElementById('lanSyncKey');
        const urlEl = document.getElementById('lanSyncMasterUrl');
        if (keyEl) keyEl.value = cleanPin;
        if (urlEl && masterUrl) urlEl.value = masterUrl;

        const ok = await autoConnectAgentWithPin({ silentModalError: (msg) => {
            errBox.textContent = msg;
            errBox.style.display = 'block';
            submitBtn.disabled = false;
            submitBtn.textContent = 'Connect Karein';
        }});
        if (ok) close();
    };
}

async function connectToDiscoveredMaster(masterUrl, label) {
    openLanPinModal(masterUrl, label);
}

let lanSyncTopbarTimer = null;

function openLanSyncFromTopbar() {
    const nav = document.getElementById('nav-settings');
    if (typeof showPage === 'function') showPage('settings', nav);
    setTimeout(() => {
        if (typeof switchSettingsTab === 'function') switchSettingsTab('sync');
    }, 300);
}
window.openLanSyncFromTopbar = openLanSyncFromTopbar;

async function refreshLanSyncTopbar() {
    const badge = document.getElementById('topbarLanSyncBadge');
    if (!badge) return;
    if (document.hidden) return;

    const isLocalHost = ['localhost', '127.0.0.1'].includes(window.location.hostname);
    const hasToken = Boolean(localStorage.getItem('token'));
    if (!isLocalHost && !hasToken) {
        badge.style.display = 'none';
        return;
    }

    try {
        const res = await fetch(`${API}/sync/status`, {
            headers: typeof getAuthHeaders === 'function' ? getAuthHeaders(false) : {},
            silent: true
        });
        if (!res.ok) return;
        const json = await res.json();
        if (!json.success || !json.syncEnabled || !json.syncRole || json.syncRole === 'STANDALONE') {
            badge.style.display = 'none';
            return;
        }

        const textEl = document.getElementById('topbarLanSyncText');
        const pendEl = document.getElementById('topbarLanSyncPending');
        const pending = json.pendingSyncCount || {};
        const pendingTotal = Number(pending.total != null ? pending.total : (json.pendingSnCount || 0));
        const pendingSn = Number(pending.pendingSn != null ? pending.pendingSn : (json.pendingSnCount || 0));

        badge.style.display = 'inline-flex';

        if (json.syncRole === 'AGENT') {
            const connected = json.masterConnected === true;
            const hasPending = pendingTotal > 0;
            const narrow = window.innerWidth < 1200;
            badge.className = 'lan-sync-topbar ' + (connected ? (hasPending ? 'pending' : 'online') : 'offline');
            if (textEl) {
                textEl.textContent = connected
                    ? (narrow ? 'Master ✓' : 'Master Connected')
                    : (narrow ? 'Offline' : 'Master Offline');
            }
            if (pendEl) {
                if (hasPending) {
                    const snNote = pendingSn > 0 && pendingSn !== pendingTotal ? ` (SN ${pendingSn})` : '';
                    pendEl.textContent = narrow
                        ? `• ⏳ ${pendingTotal}${snNote}`
                        : `• ⏳ ${pendingTotal} pending${snNote}`;
                } else {
                    pendEl.textContent = narrow ? '• ✓' : '• ✓ All synced';
                }
            }
            badge.title = `Agent ${json.agentCode || ''}`
                + ` • Master: ${connected ? 'Connected' : 'Offline'}`
                + ` • Last sync: ${json.lastSyncAt || 'Never'}`
                + (json.lastSyncSummary ? `\n${json.lastSyncSummary}` : '');
        } else {
            const agents = Number(json.peersOnline || 0);
            badge.className = 'lan-sync-topbar online';
            if (textEl) textEl.textContent = `Master • ${agents} agent${agents === 1 ? '' : 's'} online`;
            if (pendEl) pendEl.textContent = '';
            badge.title = `Main Server (Master) • Last peer sync: ${json.lastSyncAt || 'Never'}`;
        }
    } catch (_) {
        // Network hiccup: keep the last known state, the next poll retries.
    }
}
window.refreshLanSyncTopbar = refreshLanSyncTopbar;

function ensureLanSyncTopbarPolling() {
    if (lanSyncTopbarTimer) return;
    refreshLanSyncTopbar();
    lanSyncTopbarTimer = setInterval(() => {
        if (!document.hidden) refreshLanSyncTopbar();
    }, 20000);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) refreshLanSyncTopbar();
    });
}
window.ensureLanSyncTopbarPolling = ensureLanSyncTopbarPolling;

function renderLanSyncBadge(cfg, pendingSnCount = 0, pendingSyncCount = null) {
    const badge = document.getElementById('lanSyncBadge');
    const lastEl = document.getElementById('lanSyncLastInfo');
    const pendEl = document.getElementById('lanSyncPendingInfo');
    if (badge) {
        if (!cfg || !cfg.syncEnabled || cfg.syncRole === 'STANDALONE') {
            badge.textContent = 'Standalone (OFF)';
            badge.style.background = 'rgba(100,116,139,0.18)';
            badge.style.color = '#94a3b8';
        } else if (cfg.syncRole === 'MASTER') {
            badge.textContent = '👑 Main Server (Master)';
            badge.style.background = 'rgba(16,185,129,0.18)';
            badge.style.color = '#10b981';
        } else {
            const st = cfg.lastPeerStatus === 'ONLINE' ? '🟢 Connected' : '🟡 Pending / Offline';
            badge.textContent = `👤 Agent (${cfg.agentCode || 'AG'}) • ${st}`;
            badge.style.background = cfg.lastPeerStatus === 'ONLINE' ? 'rgba(16,185,129,0.18)' : 'rgba(245,158,11,0.18)';
            badge.style.color = cfg.lastPeerStatus === 'ONLINE' ? '#10b981' : '#d97706';
        }
    }
    if (lastEl) {
        lastEl.textContent = `Last Sync: ${cfg?.lastSyncAt || 'Never'}${cfg?.lastSyncSummary ? ' (' + cfg.lastSyncSummary + ')' : ''}`;
    }
    if (pendEl) {
        if (cfg && cfg.syncRole === 'AGENT') {
            const total = pendingSyncCount && pendingSyncCount.total != null
                ? Number(pendingSyncCount.total)
                : Number(pendingSnCount || 0);
            const sn = pendingSyncCount && pendingSyncCount.pendingSn != null
                ? Number(pendingSyncCount.pendingSn)
                : Number(pendingSnCount || 0);
            pendEl.textContent = total > 0
                ? `⏳ ${total} Pending${sn > 0 ? ` (SN ${sn})` : ''}`
                : '✓ Sabhi records sync hain';
        } else {
            pendEl.textContent = '';
        }
    }
    if (typeof refreshLanSyncTopbar === 'function') refreshLanSyncTopbar();
}

async function loadLanSyncSettings() {
    try {
        const res = await fetch(`${API}/sync/config`, {
            headers: typeof getAuthHeaders === 'function' ? getAuthHeaders(false) : {}
        });
        const json = await res.json();
        if (!json.success) return;
        const cfg = json.config || {};
        const roleEl = document.getElementById('lanSyncRole');
        const agEl = document.getElementById('lanSyncAgentCode');
        const urlEl = document.getElementById('lanSyncMasterUrl');
        const keyEl = document.getElementById('lanSyncKey');
        const lanUpdEl = document.getElementById('lanUpdateEnabled');
        if (roleEl) roleEl.value = cfg.syncEnabled ? (cfg.syncRole || 'STANDALONE') : 'STANDALONE';
        if (agEl) agEl.value = cfg.agentCode || '';
        if (urlEl) urlEl.value = cfg.masterUrl || '';
        if (keyEl) keyEl.value = cfg.syncKey || '';
        if (lanUpdEl) lanUpdEl.checked = cfg.lanUpdateEnabled !== false;
        onLanSyncRoleChange();
        renderLanSyncBadge(cfg, json.pendingSnCount || 0, json.pendingSyncCount || null);
        if (window.lucide && typeof lucide.createIcons === 'function') lucide.createIcons();
    } catch (_) { }
}

async function saveLanSyncSettings() {
    const role = document.getElementById('lanSyncRole')?.value || 'STANDALONE';
    const syncEnabled = role !== 'STANDALONE';
    const lanUpdEl = document.getElementById('lanUpdateEnabled');
    const payload = {
        syncEnabled,
        syncRole: role,
        agentCode: document.getElementById('lanSyncAgentCode')?.value?.trim() || '',
        masterUrl: document.getElementById('lanSyncMasterUrl')?.value?.trim() || '',
        syncKey: document.getElementById('lanSyncKey')?.value?.trim() || '',
        lanUpdateEnabled: lanUpdEl ? lanUpdEl.checked : true
    };
    try {
        const res = await fetch(`${API}/sync/config`, {
            method: 'POST',
            headers: typeof getAuthHeaders === 'function' ? getAuthHeaders(true) : { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const json = await res.json();
        if (!json.success) {
            alert('❌ ' + (json.error || 'Sync settings save nahi ho saki'));
            return;
        }
        const cfg = json.config || {};
        const keyEl = document.getElementById('lanSyncKey');
        if (keyEl && cfg.syncKey) keyEl.value = cfg.syncKey;
        onLanSyncRoleChange();
        renderLanSyncBadge(cfg, 0);
        // Agent replica DB se Own PC par switch hua: purana agent token hata kar
        // reload karo taaki local (own) identity ke saath app fresh khule.
        if (json.switchedToOwnPc) {
            if (typeof window.clearClientAuth === 'function') window.clearClientAuth(false);
            else {
                localStorage.removeItem('token');
                localStorage.removeItem('user');
            }
            setTimeout(() => window.location.reload(), 600);
            return;
        }
        if (typeof showToast === 'function') showToast('✅ ' + (json.message || 'LAN Sync settings saved!'), 'success');
    } catch (err) {
        alert('❌ Error: ' + err.message);
    }
}

async function runLanSyncNow() {
    try {
        const res = await fetch(`${API}/sync/run-now`, {
            method: 'POST',
            headers: typeof getAuthHeaders === 'function' ? getAuthHeaders(true) : { 'Content-Type': 'application/json' }
        });
        const json = await res.json();
        if (json.config) renderLanSyncBadge(json.config, json.pendingSnCount || 0, json.pendingSyncCount || null);
        if (json.success) {
            const r = json.result || {};
            if (typeof showToast === 'function') {
                showToast(`✅ Sync Done! Pulled: ${r.appliedCount || 0}, Confirmed SNs: ${r.confirmedCount || 0}`, 'success');
            }
        } else {
            if (typeof showToast === 'function') {
                showToast('⚠️ Main Server offline ya connect nahi hua', 'warning');
            }
        }
    } catch (err) {
        if (typeof showToast === 'function') showToast('❌ Sync error: ' + err.message, 'error');
    }
}

async function autoConnectAgentWithPin(opts = {}) {
    const pin = document.getElementById('lanSyncKey')?.value?.trim() || '';
    const masterUrl = document.getElementById('lanSyncMasterUrl')?.value?.trim() || '';
    const onErr = typeof opts.silentModalError === 'function' ? opts.silentModalError : null;
    if (!/^\d{6}$/.test(pin)) {
        if (onErr) {
            onErr('Main PC wala 6-digit numeric PIN daalein.');
        } else {
            openLanPinModal(masterUrl, 'Main PC');
        }
        return false;
    }
    const btn = document.getElementById('lanSyncAgentBtn');
    const oldHtml = btn ? btn.innerHTML : '';
    if (btn) {
        btn.disabled = true;
        btn.textContent = '🔍 Main PC dhoondh raha hai...';
    }
    try {
        const res = await fetch(`${API}/sync/auto-connect`, {
            method: 'POST',
            headers: typeof getAuthHeaders === 'function' ? getAuthHeaders(true) : { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pin, masterUrl })
        });
        const json = await res.json();
        if (!json.success) {
            const msg = json.error || 'Connect nahi ho saka';
            if (onErr) onErr(msg);
            else if (typeof showToast === 'function') showToast('❌ ' + msg, 'error');
            else alert('❌ ' + msg);
            return false;
        }
        const urlEl = document.getElementById('lanSyncMasterUrl');
        if (urlEl && json.masterUrl) urlEl.value = json.masterUrl;
        if (json.config) renderLanSyncBadge(json.config, 0);
        if (typeof showToast === 'function') showToast(json.message || '✅ Connected!', 'success');
        return true;
    } catch (err) {
        if (onErr) onErr(err.message);
        else if (typeof showToast === 'function') showToast('❌ Error: ' + err.message, 'error');
        else alert('❌ Error: ' + err.message);
        return false;
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = oldHtml;
        }
    }
}

async function loadLanSyncPeers() {
    const tbody = document.getElementById('lanSyncPeersTbody');
    const cntEl = document.getElementById('lanSyncPeersCount');
    if (!tbody) return;
    try {
        const res = await fetch(`${API}/sync/peers`, {
            headers: typeof getAuthHeaders === 'function' ? getAuthHeaders(false) : {}
        });
        const json = await res.json();
        const peers = Array.isArray(json.peers) ? json.peers : [];
        if (cntEl) cntEl.textContent = String(peers.length);
        if (!peers.length) {
            tbody.innerHTML = '<tr><td colspan="5" style="padding:12px; text-align:center; color:var(--text-muted);">Abhi koi Agent PC connect nahi hua hai</td></tr>';
            return;
        }
        tbody.innerHTML = peers.map(p => `
            <tr style="border-bottom:1px solid rgba(148,163,184,0.15);">
                <td style="padding:8px;">
                    <div style="font-weight:700;">🖥️ ${escapeHtml(p.PcName || 'Agent PC')}</div>
                    <div style="font-size:11px; color:var(--text-muted); font-family:monospace;">${escapeHtml(p.LastIp || '-')}</div>
                </td>
                <td style="padding:8px;">
                    <b>${escapeHtml(p.Username || '-')}</b>
                    ${p.AgentCode ? `<span style="font-size:11px; color:#7c3aed; font-weight:700;"> (${escapeHtml(p.AgentCode)})</span>` : ''}
                </td>
                <td style="padding:8px; font-weight:800; color:#2563eb;">${p.EntryCount || 0}</td>
                <td style="padding:8px; font-size:11.5px; color:var(--text-muted);">${escapeHtml(p.LastSyncAt || '-')}</td>
                <td style="padding:8px;">
                    ${p.isOnline
                        ? '<span style="color:#10b981; font-weight:800;">🟢 Online</span>'
                        : '<span style="color:#d97706; font-weight:700;">🟡 Offline / Idle</span>'}
                </td>
            </tr>
        `).join('');
    } catch (_) { }
}

window.onLanSyncRoleChange = onLanSyncRoleChange;
window.loadLanSyncSettings = loadLanSyncSettings;
window.saveLanSyncSettings = saveLanSyncSettings;
window.runLanSyncNow = runLanSyncNow;
window.autoConnectAgentWithPin = autoConnectAgentWithPin;
window.discoverMastersForAgent = discoverMastersForAgent;
window.connectToDiscoveredMaster = connectToDiscoveredMaster;
window.loadLanSyncPeers = loadLanSyncPeers;


