// ============================================================================
// HISAABC LICENSE & SUBSCRIPTION CLIENT ENGINE
// 1. Live License Status & Auto-Provisioning (TEST123)
// 2. Hardware ID Fingerprint display & 1-click copy
// 3. Cloud / GitHub Sync & Expiry Extension
// 4. Expiry Guard (Dashboard warning banner & friendly lock modal)
// ============================================================================
let currentLicenseStatus = null;

let lastLicenseRenderSignature = '';

async function loadLicenseSettingsUI(silent = false) {
    try {
        const res = await fetch('/api/license/status');
        if (!res.ok) return;
        const data = await res.json();
        if (data && data.success && data.license) {
            currentLicenseStatus = data.license;

            // Periodic 15-minute checks must not repaint the dashboard/license
            // tab when nothing actually changed — that caused visible flicker.
            let signature = '';
            try { signature = JSON.stringify(data.license); } catch (_) { signature = String(data.license.updatedAt || ''); }
            if (!silent || signature !== lastLicenseRenderSignature) {
                lastLicenseRenderSignature = signature;
                renderLicenseUI(data.license);
                renderDashboardLicenseBanner(data.license);
                renderAnnouncementBanner(data.license.announcement);
                if (data.license.isExpired) {
                    showLicenseLockModal(data.license);
                } else {
                    hideLicenseLockModal();
                }
            }
        }
    } catch (e) {
        if (!silent) console.warn('[LicenseClient] Status fetch error:', e.message);
    }
}

function renderLicenseUI(lic) {
    if (!lic) return;

    // 1. Settings Tab Badge
    const badgeTab = document.getElementById('tabBadgeLicense');
    if (badgeTab) {
        if (lic.isExpired) {
            badgeTab.textContent = 'समाप्त';
            badgeTab.className = 'stb-badge';
            badgeTab.style.background = 'rgba(239, 68, 68, 0.2)';
            badgeTab.style.color = '#f87171';
        } else {
            badgeTab.textContent = `${lic.daysRemaining} दिन`;
            badgeTab.className = 'stb-badge live';
            badgeTab.style.background = 'rgba(16, 185, 129, 0.2)';
            badgeTab.style.color = '#34d399';
        }
    }

    // 2. Hero Card elements
    const statusBadge = document.getElementById('lhcStatusBadge');
    if (statusBadge) {
        statusBadge.textContent = lic.statusHindi || (lic.isLicensed ? '🟢 सक्रिय (Active)' : '🔴 समाप्त (Expired)');
        statusBadge.className = 'lhc-status-pill ' + (lic.isExpired ? 'expired' : (lic.daysRemaining <= 7 ? 'warning' : 'active'));
    }

    const keyTag = document.getElementById('lhcKeyTag');
    if (keyTag) keyTag.textContent = 'की: ' + (lic.licenseKey || 'TEST123');

    const planTitle = document.getElementById('lhcPlanTitle');
    if (planTitle) planTitle.textContent = lic.plan || '९० दिन फ्री ट्रायल';

    const shopName = document.getElementById('lhcShopName');
    if (shopName) shopName.textContent = 'दुकान: ' + (lic.shopName || 'Apna CSC / BC Kendra');

    const ownerName = document.getElementById('lhcOwnerName');
    if (ownerName) ownerName.textContent = 'संचालक: ' + (lic.ownerName || 'Sanchalak');

    const daysRemaining = document.getElementById('lhcDaysRemaining');
    if (daysRemaining) daysRemaining.textContent = lic.daysRemaining;

    const expiryDate = document.getElementById('lhcExpiryDate');
    if (expiryDate) expiryDate.textContent = lic.expiryDate || 'N/A';

    // 2.5 Notice Message Box
    const noticeBox = document.getElementById('lhcNoticeBox');
    const noticeText = document.getElementById('lhcNoticeText');
    const msg = (lic.keyMessage || lic.message || lic.noticeMessage || (lic.announcement && lic.announcement.message) || '').trim();
    if (noticeBox && noticeText) {
        if (msg) {
            noticeText.textContent = msg;
            noticeBox.style.display = 'flex';
        } else {
            noticeBox.style.display = 'none';
        }
    }

    // 3. Hardware ID
    const hwDisplay = document.getElementById('displayHardwareId');
    if (hwDisplay) hwDisplay.textContent = lic.hardwareId || 'HWID-0000-0000-0000';

    const lockHw = document.getElementById('lockModalHwId');
    if (lockHw) lockHw.textContent = lic.hardwareId || 'HWID-0000-0000-0000';

    // 4. WhatsApp Links
    const adminPhone = (lic.adminContact && lic.adminContact.whatsapp) ? lic.adminContact.whatsapp.replace(/\D/g, '') : '919616928635';
    const adminName = (lic.adminContact && lic.adminContact.name) ? lic.adminContact.name : 'संजय जी';
    const rawMsg = `नमस्ते ${adminName}! मुझे अपने सॉफ़्टवेयर HisaabBC के लिए लाइसेंस की चाहिए।\nदुकान: ${lic.shopName || ''}\nमशीन कोड: ${lic.hardwareId}\nकृपया नया लाइसेंस एक्टिवेट करें।`;
    const waUrl = `https://wa.me/${adminPhone}?text=${encodeURIComponent(rawMsg)}`;

    const waLink = document.getElementById('linkWhatsappAdmin');
    if (waLink) waLink.href = waUrl;

    const lockWa = document.getElementById('lockModalWhatsappBtn');
    if (lockWa) {
        lockWa.href = waUrl;
        const lockSpan = lockWa.querySelector('span');
        if (lockSpan) lockSpan.textContent = `${adminName} से व्हाट्सएप पर नई की प्राप्त करें (+${adminPhone})`;
    }

    try { if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons(); } catch (e) {}
}

function playNotificationChime() {
    try {
        if (sessionStorage.getItem('ann_chime_played')) return;
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.type = 'sine';
        const now = ctx.currentTime;
        osc.frequency.setValueAtTime(587.33, now); // D5
        osc.frequency.exponentialRampToValueAtTime(880, now + 0.15); // A5
        gain.gain.setValueAtTime(0, now);
        gain.gain.linearRampToValueAtTime(0.2, now + 0.05);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.6);
        osc.start(now);
        osc.stop(now + 0.6);
        sessionStorage.setItem('ann_chime_played', '1');
    } catch (_) {}
}

function shouldShowAnnouncementToClient(ann, lic) {
    if (!ann || !ann.isActive) return false;

    // 1. Auto-expiry date check
    if (ann.validUntil) {
        const todayStr = new Date().toISOString().slice(0, 10);
        if (todayStr > ann.validUntil) return false;
    }

    // 2. Target audience filtering
    const audience = ann.targetAudience || 'all';
    if (audience === 'trial') {
        const isTrial = /trial|ट्रायल/i.test(lic?.plan || '') || (lic?.licenseKey === 'TEST123');
        if (!isTrial) return false;
    } else if (audience === 'expiring') {
        if (!lic || lic.daysRemaining > 7 || lic.daysRemaining < 0) return false;
    } else if (audience === 'expired') {
        if (!lic || (!lic.isExpired && lic.daysRemaining >= 0)) return false;
    } else if (audience === 'specific_hw') {
        if (!ann.targetHardwareId || (lic?.hardwareId || '').trim().toUpperCase() !== ann.targetHardwareId.trim().toUpperCase()) {
            return false;
        }
    }

    // 3. User dismiss state check
    const dismissKey = 'ann_dismissed_' + (ann.updatedAt || ann.title || 'active');
    const duration = ann.dismissDuration || 'session';
    if (duration === 'session') {
        if (sessionStorage.getItem(dismissKey)) return false;
    } else if (duration === '24h') {
        const ts = localStorage.getItem(dismissKey);
        if (ts && (Date.now() - parseInt(ts, 10) < 24 * 60 * 60 * 1000)) return false;
    } else if (duration === 'permanent') {
        if (localStorage.getItem(dismissKey)) return false;
    }
    // 'mandatory' cannot be dismissed

    return true;
}

function dismissCurrentAnnouncement(source) {
    const ann = currentLicenseStatus?.announcement;
    if (ann) {
        const dismissKey = 'ann_dismissed_' + (ann.updatedAt || ann.title || 'active');
        const duration = ann.dismissDuration || 'session';
        if (duration === '24h') {
            localStorage.setItem(dismissKey, Date.now().toString());
        } else if (duration === 'permanent') {
            localStorage.setItem(dismissKey, '1');
        } else {
            sessionStorage.setItem(dismissKey, '1');
        }
    }

    // Close Popup modal if open
    const modal = document.getElementById('announcementPopupModal');
    if (modal) {
        modal.classList.remove('active');
        modal.style.display = 'none';
    }

    // Clear Dashboard banner
    const banner = document.getElementById('dashboardAnnouncementBanner');
    if (banner) banner.innerHTML = '';
}
window.dismissCurrentAnnouncement = dismissCurrentAnnouncement;

function executeAnnouncementAction(ann) {
    if (!ann) return;
    const actionType = ann.actionType || 'whatsapp';
    if (actionType === 'update') {
        if (typeof window.checkLiveUpdate === 'function') {
            window.checkLiveUpdate(true);
        } else {
            showToast('🔄 अपडेट की जांच की जा रही है...', 'info');
        }
    } else if (actionType === 'settings') {
        if (typeof navigateToSettingsTab === 'function') {
            navigateToSettingsTab('license');
        }
    } else {
        const url = ann.actionUrl || 'https://wa.me/919616928635';
        window.open(url, '_blank');
    }
}
window.executeAnnouncementAction = executeAnnouncementAction;

function renderAnnouncementBanner(ann) {
    const lic = currentLicenseStatus;

    // Check all criteria: active, expiry date, audience targeting, dismiss state
    if (!shouldShowAnnouncementToClient(ann, lic)) {
        const existingBanner = document.getElementById('dashboardAnnouncementBanner');
        if (existingBanner) existingBanner.innerHTML = '';
        const modal = document.getElementById('announcementPopupModal');
        if (modal) modal.style.display = 'none';
        return;
    }

    // Play gentle chime sound if enabled
    if (ann.playSound) {
        playNotificationChime();
    }

    const typeThemes = {
        info: { bg: 'rgba(56, 189, 248, 0.15)', border: 'rgba(56, 189, 248, 0.4)', text: '#38bdf8', icon: 'info', modalBg: '#0f172a' },
        success: { bg: 'rgba(52, 211, 153, 0.15)', border: 'rgba(52, 211, 153, 0.4)', text: '#34d399', icon: 'sparkles', modalBg: '#064e3b' },
        warning: { bg: 'rgba(245, 158, 11, 0.15)', border: 'rgba(245, 158, 11, 0.4)', text: '#fbbf24', icon: 'alert-triangle', modalBg: '#78350f' },
        urgent: { bg: 'rgba(239, 68, 68, 0.15)', border: 'rgba(239, 68, 68, 0.4)', text: '#f87171', icon: 'alert-octagon', modalBg: '#7f1d1d' }
    };
    const t = typeThemes[ann.type] || typeThemes.info;
    const placement = ann.placement || 'dashboard';

    // 1. POPUP MODAL DIALOG PLACEMENT
    if (placement === 'popup') {
        const modal = document.getElementById('announcementPopupModal');
        const titleEl = document.getElementById('apmTitle');
        const bodyEl = document.getElementById('apmBody');
        const iconBox = document.getElementById('apmIconBox');
        const primaryBtn = document.getElementById('apmBtnPrimary');
        const secondaryBtn = document.getElementById('apmBtnSecondary');
        const closeX = document.getElementById('apmBtnCloseX');

        if (modal && titleEl && bodyEl) {
            titleEl.textContent = ann.title || 'विशेष सूचना';
            titleEl.style.color = t.text;
            bodyEl.textContent = ann.message || '';
            if (iconBox) {
                iconBox.style.background = t.bg;
                iconBox.style.color = t.text;
                iconBox.innerHTML = `<i data-lucide="${t.icon}"></i>`;
            }
            if (primaryBtn) {
                if (ann.showButton !== false && ann.actionText) {
                    primaryBtn.textContent = ann.actionText;
                    primaryBtn.style.display = 'inline-flex';
                    primaryBtn.style.background = t.text;
                    primaryBtn.style.color = '#0f172a';
                    primaryBtn.onclick = (e) => { e.preventDefault(); executeAnnouncementAction(ann); };
                } else {
                    primaryBtn.style.display = 'none';
                }
            }
            if (secondaryBtn) {
                if (ann.showSecondaryButton && ann.secondaryButtonText) {
                    secondaryBtn.textContent = ann.secondaryButtonText;
                    secondaryBtn.style.display = 'inline-block';
                } else {
                    secondaryBtn.style.display = 'none';
                }
            }
            if (closeX) {
                closeX.style.display = (ann.dismissDuration === 'mandatory') ? 'none' : 'block';
            }

            modal.classList.add('active');
            modal.style.display = 'flex';
            try { if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons(); } catch (e) {}
            return;
        }
    }

    // 2. DASHBOARD / DEFAULT BANNER PLACEMENT
    let banner = document.getElementById('dashboardAnnouncementBanner');
    if (!banner) {
        const licBanner = document.getElementById('dashboardLicenseNotificationBanner');
        if (licBanner && licBanner.parentNode) {
            banner = document.createElement('div');
            banner.id = 'dashboardAnnouncementBanner';
            banner.style.marginBottom = '16px';
            licBanner.parentNode.insertBefore(banner, licBanner.nextSibling);
        }
    }
    if (!banner) return;

    let primaryBtnHtml = '';
    if (ann.showButton !== false && ann.actionText) {
        primaryBtnHtml = `<button type="button" class="btn" onclick="executeAnnouncementAction(currentLicenseStatus?.announcement)" style="padding: 6px 14px; font-size: 12px; font-weight: 700; background: ${t.text}; color: #0f172a; border: none; border-radius: 6px; white-space: nowrap; cursor: pointer;">${escapeHtml(ann.actionText)}</button>`;
    }

    let secondaryBtnHtml = '';
    if (ann.showSecondaryButton && ann.secondaryButtonText) {
        secondaryBtnHtml = `<button type="button" class="btn btn-secondary" onclick="dismissCurrentAnnouncement('dashboard')" style="padding: 6px 12px; font-size: 11.5px; font-weight: 600; color: ${t.text}; border-color: ${t.border}; background: transparent; white-space: nowrap;">${escapeHtml(ann.secondaryButtonText)}</button>`;
    }

    let closeBtnHtml = '';
    if (ann.dismissDuration !== 'mandatory') {
        closeBtnHtml = `<button type="button" onclick="dismissCurrentAnnouncement('dashboard')" style="background: none; border: none; font-size: 18px; color: ${t.text}; cursor: pointer; padding: 2px 6px; opacity: 0.8; line-height: 1;" title="नोटिस बंद करें">✕</button>`;
    }

    banner.innerHTML = `
        <div style="background: ${t.bg}; border: 1.5px solid ${t.border}; border-radius: 10px; padding: 12px 18px; display: flex; align-items: center; justify-content: space-between; gap: 14px; color: ${t.text}; box-shadow: 0 4px 12px rgba(0,0,0,0.15);">
            <div style="display: flex; align-items: center; gap: 12px;">
                <i data-lucide="${t.icon}" style="width: 22px; height: 22px; flex-shrink: 0;"></i>
                <div>
                    <div style="font-size: 13.5px; font-weight: 800; line-height: 1.3;">${escapeHtml(ann.title || 'विशेष सूचना')}</div>
                    <div style="font-size: 12.5px; font-weight: 500; opacity: 0.95; margin-top: 2px;">${escapeHtml(ann.message || '')}</div>
                </div>
            </div>
            <div style="display: flex; align-items: center; gap: 8px;">
                ${secondaryBtnHtml}
                ${primaryBtnHtml}
                ${closeBtnHtml}
            </div>
        </div>
    `;
    try { if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons(); } catch (e) {}
}

function renderDashboardLicenseBanner(lic) {
    const banner = document.getElementById('dashboardLicenseNotificationBanner');
    if (!banner) return;

    if (!lic || lic.isExpired) {
        banner.innerHTML = `
            <div class="license-banner-warning" style="background: rgba(239, 68, 68, 0.15); border-color: rgba(239, 68, 68, 0.4); color: #f87171;">
                <div style="display: flex; align-items: center; gap: 10px;">
                    <i data-lucide="lock" style="width: 20px; height: 20px;"></i>
                    <span><b>लाइसेंस समाप्त:</b> सॉफ़्टवेयर की वैधता समाप्त हो चुकी है। नया कार्य जारी रखने के लिए रिन्यू कराएं।</span>
                </div>
                <button onclick="navigateToSettingsTab('license')" class="btn btn-primary" style="padding: 6px 14px; font-size: 12px; font-weight: 700; background: #ef4444; border: none; white-space: nowrap;">
                    ⚡ अभी एक्टिवेट करें
                </button>
            </div>
        `;
        try { if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons(); } catch (e) {}
        return;
    }

    if (lic.daysRemaining <= 7) {
        banner.innerHTML = `
            <div class="license-banner-warning">
                <div style="display: flex; align-items: center; gap: 10px;">
                    <i data-lucide="alert-triangle" style="width: 20px; height: 20px;"></i>
                    <span><b>लाइसेंस शीघ्र समाप्त:</b> आपके सॉफ़्टवेयर की वैधता में केवल <b>${lic.daysRemaining} दिन</b> शेष हैं (समाप्ति: ${lic.expiryDate})।</span>
                </div>
                <button onclick="navigateToSettingsTab('license')" class="btn btn-secondary" style="padding: 6px 14px; font-size: 12px; font-weight: 700; white-space: nowrap;">
                    🔍 रिन्यूअल विवरण देखें
                </button>
            </div>
        `;
        try { if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons(); } catch (e) {}
    } else {
        banner.innerHTML = '';
    }
}

async function copyHardwareId(targetId = 'displayHardwareId') {
    const el = document.getElementById(targetId);
    const code = el ? el.textContent.trim() : '';
    if (!code) return;

    try {
        await navigator.clipboard.writeText(code);
        const txt = document.getElementById('txtCopyHw');
        if (txt) {
            const old = txt.textContent;
            txt.textContent = 'कॉपी हो गया!';
            setTimeout(() => { txt.textContent = old; }, 2000);
        }
        if (typeof showToast === 'function') {
            showToast('✓ मशीन कोड क्लिपबोर्ड पर कॉपी हो गया!', 'success');
        }
    } catch (e) {
        const temp = document.createElement('textarea');
        temp.value = code;
        document.body.appendChild(temp);
        temp.select();
        document.execCommand('copy');
        document.body.removeChild(temp);
        if (typeof showToast === 'function') {
            showToast('✓ मशीन कोड क्लिपबोर्ड पर कॉपी हो गया!', 'success');
        }
    }
}

async function activateLicenseKey() {
    const input = document.getElementById('inputLicenseKey');
    const msgEl = document.getElementById('licenseActivationMsg');
    const btn = document.getElementById('btnActivateKey');
    const key = input ? input.value.trim().toUpperCase() : '';

    if (!key) {
        if (msgEl) {
            msgEl.textContent = '❌ कृपया लाइसेंस की दर्ज करें!';
            msgEl.style.color = '#f87171';
            msgEl.style.display = 'block';
        }
        return;
    }

    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i data-lucide="loader-2" class="spin"></i> एक्टिवेट हो रहा है...';
    }

    try {
        const res = await fetch('/api/license/activate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ licenseKey: key })
        });
        const data = await res.json();

        if (data && data.success) {
            if (msgEl) {
                msgEl.textContent = '🎉 ' + (data.message || 'सफलतापूर्वक सक्रिय हो गया!');
                msgEl.style.color = '#34d399';
                msgEl.style.display = 'block';
            }
            if (input) input.value = '';
            if (typeof showToast === 'function') {
                showToast('🎉 बधाई! लाइसेंस सक्रिय हो गया है!', 'success');
            }
            hideLicenseLockModal();
            loadLicenseSettingsUI(false);
        } else {
            if (msgEl) {
                msgEl.textContent = '❌ ' + (data.error || 'अमान्य लाइसेंस की');
                msgEl.style.color = '#f87171';
                msgEl.style.display = 'block';
            }
        }
    } catch (err) {
        if (msgEl) {
            msgEl.textContent = '❌ कनेक्शन त्रुटि: ' + err.message;
            msgEl.style.color = '#f87171';
            msgEl.style.display = 'block';
        }
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i data-lucide="zap"></i> <span>एक्टिवेट करें</span>';
            try { if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons(); } catch (e) {}
        }
    }
}

async function activateLicenseKeyFromLockModal() {
    const input = document.getElementById('lockModalKeyInput');
    const msgEl = document.getElementById('lockModalMsg');
    const key = input ? input.value.trim().toUpperCase() : '';

    if (!key) {
        if (msgEl) {
            msgEl.textContent = '❌ कृपया लाइसेंस की दर्ज करें!';
            msgEl.style.color = '#f87171';
            msgEl.style.display = 'block';
        }
        return;
    }

    try {
        const res = await fetch('/api/license/activate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ licenseKey: key })
        });
        const data = await res.json();
        if (data && data.success) {
            hideLicenseLockModal();
            if (typeof showToast === 'function') {
                showToast('🎉 बधाई! सॉफ़्टवेयर अनलॉक हो गया है!', 'success');
            }
            loadLicenseSettingsUI(false);
        } else {
            if (msgEl) {
                msgEl.textContent = '❌ ' + (data.error || 'अमान्य की!');
                msgEl.style.color = '#f87171';
                msgEl.style.display = 'block';
            }
        }
    } catch (e) {
        if (msgEl) {
            msgEl.textContent = '❌ त्रुटि: ' + e.message;
            msgEl.style.color = '#f87171';
            msgEl.style.display = 'block';
        }
    }
}

async function syncLicenseWithCloud() {
    const btn = document.getElementById('btnSyncLicense');
    const icon = document.getElementById('iconSyncLicense');
    if (icon) icon.classList.add('spin');
    if (btn) btn.disabled = true;

    try {
        const res = await fetch('/api/license/sync', { method: 'POST' });
        const data = await res.json();
        if (data && data.success) {
            if (typeof showToast === 'function') {
                showToast('✓ GitHub क्लाउड लाइसेंस सिंक संपन्न हुआ!', 'success');
            }
            loadLicenseSettingsUI(false);
        } else {
            if (typeof showToast === 'function') {
                showToast('⚠️ सिंक विफल: ' + (data.error || 'ऑफलाइन'), 'warning');
            }
        }
    } catch (e) {
        if (typeof showToast === 'function') {
            showToast('⚠️ GitHub सिंक नहीं हो सका (ऑफ़लाइन मोड सक्रिय)', 'warning');
        }
    } finally {
        if (icon) icon.classList.remove('spin');
        if (btn) btn.disabled = false;
    }
}

function showLicenseLockModal(lic) {
    if (typeof openModal === 'function') {
        openModal('licenseLockModal');
    } else {
        const modal = document.getElementById('licenseLockModal');
        if (modal) {
            modal.classList.add('active');
            modal.style.removeProperty('display');
        }
    }
    const hwEl = document.getElementById('lockModalHwId');
    if (hwEl && lic) hwEl.textContent = lic.hardwareId || '';
    try { if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons(); } catch (e) {}
}

function hideLicenseLockModal() {
    if (typeof closeModal === 'function') {
        closeModal('licenseLockModal');
    } else {
        const modal = document.getElementById('licenseLockModal');
        if (modal) {
            modal.classList.remove('active');
            modal.style.display = 'none';
        }
    }
}

// Global Interceptor: If backend returns 403 LICENSE_EXPIRED on any transaction, open lock modal!
(function hookLicenseNetworkInterceptor() {
    const origFetch = window.fetch;
    window.fetch = async function(...args) {
        const response = await origFetch.apply(this, args);
        if (response && response.status === 403) {
            try {
                const clone = response.clone();
                const json = await clone.json();
                if (json && json.code === 'LICENSE_EXPIRED') {
                    showLicenseLockModal(json.license || currentLicenseStatus);
                }
            } catch (_) {}
        }
        return response;
    };
})();

// Auto-check license on startup & periodically
setTimeout(() => loadLicenseSettingsUI(true), 1200);
setInterval(() => loadLicenseSettingsUI(true), 15 * 60 * 1000);

// ============================================================================
// ADMIN CLOUD LICENSE CONTROL PANEL WIZARD (GitHub Cloud Manager)
// ============================================================================
let currentAdminCloudConfig = null;
let adminBlacklistHwIds = [];

async function openAdminCloudControlModal() {
    const modal = document.getElementById('adminCloudControlModal');
    if (!modal) return;

    const progressArea = document.getElementById('accProgressArea');
    if (progressArea) progressArea.style.display = 'none';

    // Instantly open modal with application's modal stack system
    if (typeof openModal === 'function') {
        openModal('adminCloudControlModal');
    } else {
        modal.classList.add('active');
        modal.style.removeProperty('display');
    }

    try {
        const token = localStorage.getItem('token') || sessionStorage.getItem('token');
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers['Authorization'] = `Bearer ${token}`;

        const res = await fetch('/api/license/admin/cloud-config', { headers });
        if (!res.ok) {
            if (typeof closeModal === 'function') closeModal('adminCloudControlModal');
            if (typeof showToast === 'function') {
                showToast('❌ केवल एडमिन को ही इस पैनल की अनुमति है', 'error');
            }
            return;
        }
        const data = await res.json();
        if (data && data.success && data.config) {
            currentAdminCloudConfig = data.config;
            const u = (data.config.universalKeys && data.config.universalKeys['TEST123']) || {};
            
            const expInput = document.getElementById('accExpiryDate');
            if (expInput) expInput.value = u.expiryDate || '2027-02-23';

            const planInput = document.getElementById('accPlanName');
            if (planInput) planInput.value = u.planHindi || u.plan || '९० दिन फ्री ट्रायल (Universal Offer)';

            const msgInput = document.getElementById('accMessage');
            if (msgInput) msgInput.value = u.message || '९० दिन का विशेष फ्री ट्रायल ऑफर सभी केंद्रों के लिए सक्रिय है!';

            const activeCheck = document.getElementById('accKeyActive');
            if (activeCheck) {
                activeCheck.checked = u.isActive !== false;
                updateAccActiveLabel();
            }

            // Populate Broadcast Announcement controls (Full Suite)
            const ann = data.config.announcement || {};
            const chkAnn = document.getElementById('accAnnounceActive');
            if (chkAnn) {
                chkAnn.checked = ann.isActive === true;
                updateAccAnnounceLabel();
            }
            const tAnn = document.getElementById('accAnnounceTitle');
            if (tAnn) tAnn.value = ann.title || 'विशेष सूचना';
            const mAnn = document.getElementById('accAnnounceMessage');
            if (mAnn) mAnn.value = ann.message || '';
            const typeAnn = document.getElementById('accAnnounceType');
            if (typeAnn) typeAnn.value = ann.type || 'info';

            const plcAnn = document.getElementById('accAnnouncePlacement');
            if (plcAnn) plcAnn.value = ann.placement || 'dashboard';

            const tgtAnn = document.getElementById('accAnnounceTarget');
            if (tgtAnn) tgtAnn.value = ann.targetAudience || 'all';

            const hwAnn = document.getElementById('accAnnounceTargetHwId');
            if (hwAnn) hwAnn.value = ann.targetHardwareId || '';
            updateAccAnnounceTargetHwVisibility();

            const expAnn = document.getElementById('accAnnounceExpiry');
            if (expAnn) expAnn.value = ann.validUntil || '';

            const disAnn = document.getElementById('accAnnounceDismiss');
            if (disAnn) disAnn.value = ann.dismissDuration || 'session';

            const sndAnn = document.getElementById('accAnnounceSound');
            if (sndAnn) sndAnn.checked = ann.playSound === true;

            const shwBtn = document.getElementById('accAnnounceShowBtn');
            if (shwBtn) shwBtn.checked = ann.showButton !== false;

            const btnTextAnn = document.getElementById('accAnnounceBtnText');
            if (btnTextAnn) btnTextAnn.value = ann.actionText || 'बात करें';

            const actTypeAnn = document.getElementById('accAnnounceActionType');
            if (actTypeAnn) actTypeAnn.value = ann.actionType || 'whatsapp';

            const btnUrlAnn = document.getElementById('accAnnounceBtnUrl');
            if (btnUrlAnn) btnUrlAnn.value = ann.actionUrl || 'https://wa.me/919616928635';

            const secChk = document.getElementById('accAnnounceSecondary');
            if (secChk) secChk.checked = ann.showSecondaryButton === true;

            const secTxt = document.getElementById('accAnnounceSecondaryText');
            if (secTxt) secTxt.value = ann.secondaryButtonText || 'बाद में';

            adminBlacklistHwIds = Array.isArray(data.config.blacklistedHardwareIds) ? [...data.config.blacklistedHardwareIds] : [];
            renderAccBlacklist();

            try { if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons(); } catch (e) {}
        }
    } catch (e) {
        if (typeof closeModal === 'function') closeModal('adminCloudControlModal');
        if (typeof showToast === 'function') {
            showToast('❌ त्रुटि: ' + e.message, 'error');
        }
    }
}

function closeAdminCloudControlModal(e) {
    if (e && e.target && e.target.id !== 'adminCloudControlModal' && !e.target.classList.contains('btn-close')) {
        return;
    }
    if (typeof closeModal === 'function') {
        closeModal('adminCloudControlModal');
    } else {
        const modal = document.getElementById('adminCloudControlModal');
        if (modal) {
            modal.classList.remove('active');
            modal.style.display = 'none';
        }
    }
}


function updateAccAnnounceTargetHwVisibility() {
    const tgt = document.getElementById('accAnnounceTarget')?.value;
    const row = document.getElementById('accTargetHwRow');
    if (row) {
        row.style.display = (tgt === 'specific_hw') ? 'block' : 'none';
    }
}
window.updateAccAnnounceTargetHwVisibility = updateAccAnnounceTargetHwVisibility;

function updateAccAnnounceActionUrlPreset() {
    const type = document.getElementById('accAnnounceActionType')?.value;
    const urlInput = document.getElementById('accAnnounceBtnUrl');
    if (!urlInput) return;
    if (type === 'whatsapp') urlInput.value = 'https://wa.me/919616928635';
    else if (type === 'update') urlInput.value = '#update';
    else if (type === 'settings') urlInput.value = '#settings/license';
}
window.updateAccAnnounceActionUrlPreset = updateAccAnnounceActionUrlPreset;

function applyAnnouncePreset(presetKey) {
    const titleInput = document.getElementById('accAnnounceTitle');
    const msgInput = document.getElementById('accAnnounceMessage');
    const typeSelect = document.getElementById('accAnnounceType');
    const plcSelect = document.getElementById('accAnnouncePlacement');
    const tgtSelect = document.getElementById('accAnnounceTarget');
    const disSelect = document.getElementById('accAnnounceDismiss');
    const btnTextInput = document.getElementById('accAnnounceBtnText');
    const actTypeSelect = document.getElementById('accAnnounceActionType');
    const btnUrlInput = document.getElementById('accAnnounceBtnUrl');
    const activeCheck = document.getElementById('accAnnounceActive');

    if (presetKey === 'update') {
        if (titleInput) titleInput.value = '🚀 नया अपडेट उपलब्ध है!';
        if (msgInput) msgInput.value = 'सॉफ़्टवेयर का नया वर्ज़न लाइव हो चुका है। कृपया सेटिंग्स में जाकर Check Update बटन दबाएं अथवा नया वर्ज़न इंस्टॉल करें।';
        if (typeSelect) typeSelect.value = 'info';
        if (plcSelect) plcSelect.value = 'dashboard';
        if (tgtSelect) tgtSelect.value = 'all';
        if (disSelect) disSelect.value = 'session';
        if (btnTextInput) btnTextInput.value = 'अपडेट चेक करें';
        if (actTypeSelect) actTypeSelect.value = 'update';
        if (btnUrlInput) btnUrlInput.value = '#update';
        if (activeCheck) activeCheck.checked = true;
    } else if (presetKey === 'trial') {
        if (titleInput) titleInput.value = '🎁 90 दिन का विशेष फ्री ट्रायल ऑफर';
        if (msgInput) msgInput.value = 'सभी केंद्रों के लिए 90 दिन फ्री ट्रायल ऑफर सक्रिय है! पूरी तरह फ्री है डेट ऑटोमेटिक आगे बढ़ती रहेगी।';
        if (typeSelect) typeSelect.value = 'success';
        if (plcSelect) plcSelect.value = 'dashboard';
        if (tgtSelect) tgtSelect.value = 'trial';
        if (disSelect) disSelect.value = 'session';
        if (btnTextInput) btnTextInput.value = 'बात करें';
        if (actTypeSelect) actTypeSelect.value = 'whatsapp';
        if (btnUrlInput) btnUrlInput.value = 'https://wa.me/919616928635';
        if (activeCheck) activeCheck.checked = true;
    } else if (presetKey === 'slow') {
        if (titleInput) titleInput.value = '⚠️ बैंक सर्वर / CSP नेटवर्क डाउन';
        if (msgInput) msgInput.value = 'प्रमुख बैंकों (SBI / PNB / BOB) का सर्वर स्लो चल रहा है अथवा बायोमेट्रिक प्रमाणीकरण में देरी हो रही है। कृपया ग्राहकों को पहले ही सूचित करें।';
        if (typeSelect) typeSelect.value = 'warning';
        if (plcSelect) plcSelect.value = 'dashboard';
        if (tgtSelect) tgtSelect.value = 'all';
        if (disSelect) disSelect.value = 'session';
        if (btnTextInput) btnTextInput.value = 'व्हाट्सएप ग्रुप';
        if (actTypeSelect) actTypeSelect.value = 'whatsapp';
        if (btnUrlInput) btnUrlInput.value = 'https://wa.me/919616928635';
        if (activeCheck) activeCheck.checked = true;
    } else if (presetKey === 'maint') {
        if (titleInput) titleInput.value = '🚨 आवश्यक सिस्टम मेंटेनेंस अलर्ट';
        if (msgInput) msgInput.value = 'आज रात 11:00 PM से 11:30 PM तक आवश्यक सर्वर मेंटेनेंस रहेगा। कृपया अपने कार्य समय पर सेव कर लें।';
        if (typeSelect) typeSelect.value = 'urgent';
        if (plcSelect) plcSelect.value = 'popup';
        if (tgtSelect) tgtSelect.value = 'all';
        if (disSelect) disSelect.value = 'mandatory';
        const snd = document.getElementById('accAnnounceSound');
        if (snd) snd.checked = true;
        if (btnTextInput) btnTextInput.value = 'संजय जी से संपर्क';
        if (actTypeSelect) actTypeSelect.value = 'whatsapp';
        if (btnUrlInput) btnUrlInput.value = 'https://wa.me/919616928635';
        if (activeCheck) activeCheck.checked = true;
    } else if (presetKey === 'festive') {
        if (titleInput) titleInput.value = '✨ हार्दिक शुभकामनाएं';
        if (msgInput) msgInput.value = 'CSC व BC अपना हिसाब परिवार की ओर से आप सभी संचालक बंधुओं को बहुत-बहुत बधाई व हार्दिक शुभकामनाएं!';
        if (typeSelect) typeSelect.value = 'success';
        if (plcSelect) plcSelect.value = 'dashboard';
        if (tgtSelect) tgtSelect.value = 'all';
        if (disSelect) disSelect.value = '24h';
        if (btnTextInput) btnTextInput.value = 'बात करें';
        if (actTypeSelect) actTypeSelect.value = 'whatsapp';
        if (btnUrlInput) btnUrlInput.value = 'https://wa.me/919616928635';
        if (activeCheck) activeCheck.checked = true;
    } else if (presetKey === 'clear') {
        if (titleInput) titleInput.value = 'विशेष सूचना';
        if (msgInput) msgInput.value = '';
        if (typeSelect) typeSelect.value = 'info';
        if (plcSelect) plcSelect.value = 'dashboard';
        if (tgtSelect) tgtSelect.value = 'all';
        if (disSelect) disSelect.value = 'session';
        const hw = document.getElementById('accAnnounceTargetHwId');
        if (hw) hw.value = '';
        const exp = document.getElementById('accAnnounceExpiry');
        if (exp) exp.value = '';
        const snd = document.getElementById('accAnnounceSound');
        if (snd) snd.checked = false;
        if (btnTextInput) btnTextInput.value = 'बात करें';
        if (btnUrlInput) btnUrlInput.value = 'https://wa.me/919616928635';
        if (activeCheck) activeCheck.checked = false;
    }

    updateAccAnnounceLabel();
    updateAccAnnounceTargetHwVisibility();
    if (typeof showToast === 'function') {
        showToast('✓ टेम्पलेट लागू हुआ: ' + (titleInput ? titleInput.value : ''), 'info');
    }
}
window.applyAnnouncePreset = applyAnnouncePreset;

function updateAccAnnounceLabel() {
    const chk = document.getElementById('accAnnounceActive');
    const lbl = document.getElementById('accAnnounceActiveLabel');
    if (chk && lbl) {
        if (chk.checked) {
            lbl.textContent = 'सक्रिय (Live on Dashboard)';
            lbl.style.color = '#38bdf8';
        } else {
            lbl.textContent = 'निष्क्रिय (Off)';
            lbl.style.color = 'var(--text-secondary)';
        }
    }
}
window.updateAccAnnounceLabel = updateAccAnnounceLabel;

function updateAccActiveLabel() {
    const chk = document.getElementById('accKeyActive');
    const lbl = document.getElementById('accKeyActiveLabel');
    if (chk && lbl) {
        if (chk.checked) {
            lbl.textContent = 'सक्रिय (Active)';
            lbl.style.color = '#34d399';
        } else {
            lbl.textContent = 'निष्क्रिय (Disabled - Lock All)';
            lbl.style.color = '#f87171';
        }
    }
}

function extendAdminLicenseDays(daysToAdd) {
    const expInput = document.getElementById('accExpiryDate');
    if (!expInput) return;

    let base = new Date();
    if (expInput.value) {
        const parts = expInput.value.split('-').map(Number);
        if (parts.length === 3) {
            const parsed = new Date(parts[0], parts[1] - 1, parts[2]);
            if (!isNaN(parsed.getTime()) && parsed > base) {
                base = parsed;
            }
        }
    }

    base.setDate(base.getDate() + Number(daysToAdd));
    const yyyy = base.getFullYear();
    const mm = String(base.getMonth() + 1).padStart(2, '0');
    const dd = String(base.getDate()).padStart(2, '0');
    const newDateStr = `${yyyy}-${mm}-${dd}`;

    expInput.value = newDateStr;
    expInput.style.borderColor = '#10b981';
    expInput.style.boxShadow = '0 0 10px rgba(16, 185, 129, 0.4)';
    setTimeout(() => {
        expInput.style.borderColor = '';
        expInput.style.boxShadow = '';
    }, 1500);

    if (typeof showToast === 'function') {
        showToast(`+${daysToAdd} दिन जोड़े गए! नई समाप्ति तारीख: ${newDateStr}`, 'info');
    }
}

function renderAccBlacklist() {
    const container = document.getElementById('accBlacklistContainer');
    if (!container) return;

    if (!adminBlacklistHwIds.length) {
        container.innerHTML = '<span style="font-size: 12px; color: var(--text-secondary); font-style: italic;">वर्तमान में कोई मशीन ब्लॉक नहीं है।</span>';
        return;
    }

    container.innerHTML = adminBlacklistHwIds.map(hw => `
        <span style="display: inline-flex; align-items: center; gap: 6px; background: rgba(239, 68, 68, 0.15); border: 1px solid rgba(239, 68, 68, 0.35); color: #f87171; padding: 4px 10px; border-radius: 6px; font-family: monospace; font-size: 12px;">
            <span>${escapeHtml(hw)}</span>
            <button type="button" data-hw="${escapeHtml(hw)}" onclick="removeBlacklistHardwareId(this.getAttribute('data-hw'))" style="background: none; border: none; color: #f87171; cursor: pointer; padding: 0 2px; font-weight: bold;">✕</button>
        </span>
    `).join('');
}

function addBlacklistHardwareId() {
    const input = document.getElementById('accNewBlacklistHwId');
    const val = input ? input.value.trim().toUpperCase() : '';
    if (!val) return;

    if (!adminBlacklistHwIds.includes(val)) {
        adminBlacklistHwIds.push(val);
        renderAccBlacklist();
        if (input) input.value = '';
    }
}

function removeBlacklistHardwareId(hwId) {
    adminBlacklistHwIds = adminBlacklistHwIds.filter(x => x !== hwId);
    renderAccBlacklist();
}

async function saveAndPushCloudLicenses() {
    const expDate = document.getElementById('accExpiryDate')?.value;
    const planName = document.getElementById('accPlanName')?.value;
    const message = document.getElementById('accMessage')?.value;
    const isActive = document.getElementById('accKeyActive')?.checked !== false;

    if (!expDate) {
        if (typeof showToast === 'function') showToast('❌ कृपया एक्सपायरी तारीख चुनें!', 'error');
        return;
    }

    const btn = document.getElementById('btnSavePushCloud');
    const progressArea = document.getElementById('accProgressArea');
    const progressText = document.getElementById('accProgressText');

    if (btn) btn.disabled = true;
    if (progressArea) progressArea.style.display = 'block';
    if (progressText) {
        progressText.innerHTML = '<i data-lucide="loader-2" class="spin" style="color: #a78bfa;"></i> <span>GitHub पर सेव और लाइव पुश किया जा रहा है... कृपया 5-10 सेकंड प्रतीक्षा करें</span>';
        try { if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons(); } catch (e) {}
    }

    const payload = {
        universalKeys: {
            'TEST123': {
                key: 'TEST123',
                plan: planName || '90 Days Free Trial',
                planHindi: planName || '९० दिन फ्री ट्रायल (Universal Offer)',
                expiryDate: expDate,
                isActive: isActive,
                maxDevices: 99999,
                message: message || '९० दिन का विशेष फ्री ट्रायल ऑफर सभी केंद्रों के लिए सक्रिय है!'
            }
        },
        announcement: {
            isActive: document.getElementById('accAnnounceActive')?.checked === true,
            title: document.getElementById('accAnnounceTitle')?.value?.trim() || 'विशेष सूचना',
            message: document.getElementById('accAnnounceMessage')?.value?.trim() || '',
            type: document.getElementById('accAnnounceType')?.value || 'info',
            placement: document.getElementById('accAnnouncePlacement')?.value || 'dashboard',
            targetAudience: document.getElementById('accAnnounceTarget')?.value || 'all',
            targetHardwareId: document.getElementById('accAnnounceTargetHwId')?.value?.trim().toUpperCase() || '',
            validUntil: document.getElementById('accAnnounceExpiry')?.value || '',
            allowDismiss: document.getElementById('accAnnounceDismiss')?.value !== 'mandatory',
            dismissDuration: document.getElementById('accAnnounceDismiss')?.value || 'session',
            playSound: document.getElementById('accAnnounceSound')?.checked === true,
            showButton: document.getElementById('accAnnounceShowBtn')?.checked !== false,
            actionType: document.getElementById('accAnnounceActionType')?.value || 'whatsapp',
            actionText: document.getElementById('accAnnounceBtnText')?.value?.trim() || 'बात करें',
            actionUrl: document.getElementById('accAnnounceBtnUrl')?.value?.trim() || 'https://wa.me/919616928635',
            showSecondaryButton: document.getElementById('accAnnounceSecondary')?.checked === true,
            secondaryButtonText: document.getElementById('accAnnounceSecondaryText')?.value?.trim() || 'बाद में',
            updatedAt: new Date().toISOString()
        },
        blacklistedHardwareIds: adminBlacklistHwIds
    };

    try {
        const token = localStorage.getItem('token') || sessionStorage.getItem('token');
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers['Authorization'] = `Bearer ${token}`;

        const res = await fetch('/api/license/admin/cloud-config', {
            method: 'POST',
            headers: headers,
            body: JSON.stringify(payload)
        });
        const data = await res.json();

        if (data && data.success) {
            const pushed = data.pushedToGitHub !== false;
            if (progressText) {
                if (pushed) {
                    progressText.innerHTML = '<i data-lucide="check-circle" style="color: #34d399;"></i> <span style="color: #34d399;">🎉 बधाई! ' + escapeHtml(data.message || 'GitHub पर सफलतापूर्वक लाइव हो गया!') + '</span>';
                } else {
                    progressText.innerHTML = '<i data-lucide="alert-triangle" style="color: #fbbf24;"></i> <span style="color: #fbbf24;">⚠️ लोकल सेव हो गया, पर GitHub पुश नहीं हुआ: ' + escapeHtml(data.warning || data.error || '') + '</span>';
                }
                try { if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons(); } catch (e) {}
            }
            if (pushed) {
                if (typeof showToast === 'function') {
                    showToast('🎉 GitHub पर नई तारीख तुरंत लाइव हो गई!', 'success');
                }
                setTimeout(() => {
                    syncLicenseWithCloud();
                    closeAdminCloudControlModal();
                    if (progressArea) progressArea.style.display = 'none';
                    if (btn) btn.disabled = false;
                }, 1800);
            } else {
                if (typeof showToast === 'function') {
                    showToast('⚠️ लोकल सेव हो गया, GitHub पुश विफल', 'warning');
                }
                if (typeof loadLicenseSettingsUI === 'function') loadLicenseSettingsUI(false);
                if (btn) btn.disabled = false;
            }
        } else {
            if (progressText) {
                progressText.innerHTML = '<i data-lucide="alert-circle" style="color: #f87171;"></i> <span style="color: #f87171;">❌ ' + (data.error || 'पुश विफल') + '</span>';
                try { if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons(); } catch (e) {}
            }
            if (btn) btn.disabled = false;
        }
    } catch (e) {
        if (progressText) {
            progressText.innerHTML = '<i data-lucide="alert-circle" style="color: #f87171;"></i> <span style="color: #f87171;">❌ कनेक्शन त्रुटि: ' + e.message + '</span>';
            try { if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons(); } catch (e) {}
        }
        if (btn) btn.disabled = false;
    }
}

// Launch Desktop Master License Wizard (PowerShell WPF)
async function launchDesktopLicenseWizard() {
    try {
        const token = localStorage.getItem('token') || sessionStorage.getItem('token');
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers['Authorization'] = 'Bearer ' + token;
        if (typeof showToast === 'function') {
            showToast('🖥️ डेस्कटॉप मास्टर लाइसेंस विजार्ड शुरू हो रहा है...', 'info');
        }
        const res = await fetch('/api/license/admin/launch-wizard', { method: 'POST', headers });
        const data = await res.json();
        if (data && data.success) {
            if (typeof showToast === 'function') {
                showToast('✅ ' + (data.message || 'विजार्ड स्क्रीन पर खुल गया है!'), 'success');
            }
        } else {
            if (typeof showToast === 'function') {
                showToast('⚠️ ' + (data.error || data.message || 'विजार्ड शुरू नहीं हो सका'), 'warning');
            }
        }
    } catch (e) {
        if (typeof showToast === 'function') {
            showToast('❌ त्रुटि: ' + e.message, 'error');
        }
    }
}

// Global window exposure for reliable button click handlers
window.launchDesktopLicenseWizard = launchDesktopLicenseWizard;
window.openAdminCloudControlModal = openAdminCloudControlModal;
window.closeAdminCloudControlModal = closeAdminCloudControlModal;
window.extendAdminLicenseDays = extendAdminLicenseDays;
window.updateAccActiveLabel = updateAccActiveLabel;
window.addBlacklistHardwareId = addBlacklistHardwareId;
window.removeBlacklistHardwareId = removeBlacklistHardwareId;
window.saveAndPushCloudLicenses = saveAndPushCloudLicenses;
window.showLicenseLockModal = showLicenseLockModal;
window.hideLicenseLockModal = hideLicenseLockModal;
window.copyHardwareId = copyHardwareId;
window.activateLicenseKey = activateLicenseKey;
window.activateLicenseKeyFromLockModal = activateLicenseKeyFromLockModal;
window.syncLicenseWithCloud = syncLicenseWithCloud;
window.loadLicenseSettingsUI = loadLicenseSettingsUI;
