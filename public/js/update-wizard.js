// ============================================================================
// LIVE GITHUB UPDATE NOTIFICATION & 1-CLICK WEB UPDATER
// "aur bhi koi naya updte aaye to screen par uske me show kare aur wahi se update kar le"
// ============================================================================
(function initLiveUpdateSystem() {
    let updateCheckInProgress = false;
    let updateBannerDismissed = false;
    let updateStageState = { ready: false, error: false, percent: 0, message: 'Update download shuru hone ka intezar hai.' };
    const isDeferredVersion = (info) => {
        try {
            return Boolean(info && info.latestVersion
                && localStorage.getItem('cmbc_deferred_update_version') === String(info.latestVersion));
        } catch (_) {
            return false;
        }
    };

    async function checkLiveUpdate(isUserClick = false) {
        if (updateCheckInProgress) return;
        if (isUserClick) {
            updateBannerDismissed = false;
            try { localStorage.removeItem('cmbc_deferred_update_version'); } catch (_) { }
        }
        updateCheckInProgress = true;
        const topBtn = document.getElementById('topbarUpdateCheckBtn');
        const oldBtnHtml = topBtn ? topBtn.innerHTML : '';
        if (isUserClick && topBtn) {
            topBtn.style.pointerEvents = 'none';
            topBtn.style.opacity = '0.85';
            topBtn.innerHTML = '<span style="display:inline-block;animation:spin 0.9s linear infinite;">⟳</span> <span>जांच हो रही है...</span>';
            if (typeof showToast === 'function') {
                showToast('Latest update check kiya ja raha hai...', 'info', 'Check Update');
            }
        }
        try {
            const res = await fetch('/api/system/check-update?t=' + Date.now(), { cache: 'no-store' });
            if (!res.ok) {
                if (isUserClick && typeof showToast === 'function') {
                    showToast('Update check nahi ho saka (HTTP ' + res.status + ')', 'warning', 'Update Check');
                }
                if (isUserClick && topBtn) {
                    topBtn.innerHTML = oldBtnHtml;
                    topBtn.style.pointerEvents = '';
                    topBtn.style.opacity = '';
                }
                return;
            }
            const data = await res.json();
            if (data && data.hasUpdate) {
                if (currentTargetUpdateInfo && currentTargetUpdateInfo.latestVersion !== data.latestVersion) {
                    updateBannerDismissed = false;
                }
                currentTargetUpdateInfo = data;
                updateStageState = {
                    ready: Boolean(data.updateReady),
                    error: data.stage === 'error',
                    percent: Number(data.progressPercent) || (data.updateReady ? 100 : 0),
                    message: data.updateReady
                        ? 'Code aur npm packages 100% download aur verify ho chuke hain.'
                        : (data.stage === 'error'
                            ? (data.lastError || data.progressMessage || 'Download/verification failed.')
                            : (data.progressMessage || 'Code aur npm packages background mein download ho rahe hain.'))
                };
                if (isUserClick) window.__cmLastUpdateSignature = '';
                // Repainting the same update banner every 10 minutes caused a
                // visible flicker — only render when the update really changed.
                const updateSignature = `${data.latestVersion || ''}|${data.currentVersion || ''}|${data.releasedAt || ''}|${data.critical ? 1 : 0}`;
                const alreadyShown = window.__cmLastUpdateSignature === updateSignature;
                window.__cmLastUpdateSignature = updateSignature;
                if (!alreadyShown) {
                    renderUpdateBanner(data);
                    renderDashboardUpdateBanner(data);
                    updateSettingsSystemTab(data);
                }
                if (isUserClick && topBtn) {
                    topBtn.innerHTML = `<span>🚀</span> <span>Update v${escapeHtml(data.latestVersion || '')}</span>`;
                    topBtn.style.pointerEvents = '';
                    topBtn.style.opacity = '';
                }
                if (isUserClick && typeof showToast === 'function') {
                    showToast(`Naya update v${escapeHtml(data.latestVersion || '')} available hai!`, 'success', 'Update Available');
                }

            } else if (data && data.success === false && data.error) {
                // Check fail (jaise LAN Master offline) — galti se "up to date" na dikhe.
                if (isUserClick && topBtn) {
                    topBtn.innerHTML = '<span>⚠️</span> <span>Check Fail</span>';
                    topBtn.style.pointerEvents = '';
                    topBtn.style.opacity = '';
                    setTimeout(() => { if (topBtn && oldBtnHtml) topBtn.innerHTML = oldBtnHtml; }, 3500);
                }
                if (isUserClick && typeof showToast === 'function') {
                    showToast(String(data.error), 'warning', 'Update Check');
                }
            } else {
                window.__cmLastUpdateSignature = '';
                const dbBanner = document.getElementById('dashboardUpdateNotificationBanner');
                if (dbBanner) dbBanner.innerHTML = '';
                const topBanner = document.getElementById('cmbcLiveUpdateBanner');
                if (topBanner && !updateBannerDismissed) topBanner.remove();
                const badge = document.getElementById('badge-update-alert');
                if (badge) badge.style.display = 'none';

                if (isUserClick && topBtn) {
                    topBtn.innerHTML = '<span>✅</span> <span>Up to Date</span>';
                    topBtn.style.pointerEvents = '';
                    topBtn.style.opacity = '';
                    setTimeout(() => { if (topBtn && oldBtnHtml) topBtn.innerHTML = oldBtnHtml; }, 3500);
                }
                if (isUserClick && typeof showToast === 'function') {
                    showToast(`Aapka app sabse latest version (v${data.currentVersion || '1.0.59'}) par hai! Koi naya update nahi hai.`, 'success', 'App Up to Date');
                }
            }
        } catch (e) {
            if (isUserClick && topBtn) {
                topBtn.innerHTML = oldBtnHtml;
                topBtn.style.pointerEvents = '';
                topBtn.style.opacity = '';
            }
            if (isUserClick && typeof showToast === 'function') {
                showToast('Update check nahi ho saka: ' + e.message, 'warning', 'Update Check');
            }
        } finally {
            updateCheckInProgress = false;
        }
    }

    function isCurrentUserStaffBlockedFromUpdate() {
        try {
            const u = window.currentUser || JSON.parse(localStorage.getItem('user') || 'null');
            if (!u || u.Role !== 'Staff') return false;
            const host = (location.hostname || '').toLowerCase();
            // On an Agent PC's own localhost browser, allow applying its own Master update.
            // Only block Staff on remote LAN browsers (e.g. http://192.168.x.x:4000).
            if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return false;
            return true;
        } catch (_) {
            return false;
        }
    }

    function renderDashboardUpdateBanner(info) {
        if (isCurrentUserStaffBlockedFromUpdate()) return;
        if (isDeferredVersion(info)) return;
        let container = document.getElementById('dashboardUpdateNotificationBanner');
        if (!container) {
            const pageDashboard = document.getElementById('page-dashboard');
            if (!pageDashboard) return;
            const pageHeader = pageDashboard.querySelector('.page-header');
            container = document.createElement('div');
            container.id = 'dashboardUpdateNotificationBanner';
            if (pageHeader && pageHeader.nextSibling) {
                pageDashboard.insertBefore(container, pageHeader.nextSibling);
            } else {
                pageDashboard.prepend(container);
            }
        }

        const badge = document.getElementById('badge-update-alert');
        if (badge) badge.style.display = 'inline-block';

        const safeVer = escapeHtml(info.latestVersion || '1.0.59');
        const safeCur = escapeHtml(info.currentVersion || '1.0.58');
        const safeNotes = escapeHtml(info.notes || 'Naye features, bugs fix aur automatic database self-repair updates.');
        const statusText = updateStageState.ready
            ? '✅ Code aur npm packages 100% download/verify ho gaye.'
            : updateStageState.error
                ? `⚠️ Download/verification failed; retry hoga: ${escapeHtml(updateStageState.message)}`
                : `⬇️ ${escapeHtml(updateStageState.message)} (${Math.round(updateStageState.percent)}%)`;

        container.innerHTML = `
            <div style="background: linear-gradient(135deg, #0f172a 0%, #1e3a8a 50%, #2563eb 100%); color: #ffffff; padding: 20px 24px; border-radius: 14px; margin-bottom: 22px; box-shadow: 0 10px 25px -5px rgba(37, 99, 235, 0.45); display: flex; align-items: center; justify-content: space-between; gap: 20px; border: 1.5px solid rgba(96, 165, 250, 0.4); animation: fadeIn 0.3s ease-in-out;">
                <div style="display: flex; align-items: center; gap: 18px;">
                    <div style="font-size: 34px; background: rgba(255,255,255,0.15); width: 56px; height: 56px; min-width: 56px; display: flex; align-items: center; justify-content: center; border-radius: 14px; box-shadow: inset 0 2px 4px rgba(255,255,255,0.2);">🚀</div>
                    <div>
                        <div style="font-size: 17px; font-weight: 800; display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
                            <span>नया सॉफ्टवेयर अपडेट उपलब्ध है! (v${safeVer})</span>
                            <span style="background: ${updateStageState.ready ? '#22c55e' : (updateStageState.error ? '#dc2626' : '#f59e0b')}; color: #ffffff; font-size: 11px; padding: 3px 9px; border-radius: 999px; text-transform: uppercase; font-weight: 700; letter-spacing: 0.5px;">${updateStageState.ready ? 'Update Ready' : (updateStageState.error ? 'Download Failed' : 'Downloading')}</span>
                            <span style="background: rgba(255,255,255,0.2); font-size: 11px; padding: 2px 8px; border-radius: 6px;">वर्तमान वर्ज़न: v${safeCur}</span>
                        </div>
                        <div style="font-size: 13.5px; color: #e2e8f0; margin-top: 5px; line-height: 1.45;">
                            ${safeNotes}
                        </div>
                        <div style="font-size: 11.5px; color: #93c5fd; margin-top: 4px; display: flex; align-items: center; gap: 6px;">
                            <span>🔒 <strong>डेटा सुरक्षा गारंटी:</strong> आपका पूरा डेटा (खाता, ग्राहक, बैलेंस, बिल) 100% सुरक्षित रहेगा।</span>
                        </div>
                        <div style="font-size: 12px; color: #bfdbfe; margin-top: 6px;" id="dashboardUpdateStageText">${statusText}</div>
                    </div>
                </div>
                <div style="display: flex; align-items: center; gap: 12px; flex-shrink: 0;">
                    <button onclick="window.applyLiveUpdateFromWeb()" id="btnDashboardApplyUpdate" ${updateStageState.ready ? '' : 'disabled'} style="background: #ffffff; color: #1e40af; border: none; padding: 12px 24px; border-radius: 10px; font-weight: 800; font-size: 14px; cursor: ${updateStageState.ready ? 'pointer' : 'not-allowed'}; display: flex; align-items: center; gap: 8px; box-shadow: 0 4px 14px rgba(0,0,0,0.25); transition: all 0.2s ease; opacity: ${updateStageState.ready ? '1' : '0.6'};" onmouseover="if(!this.disabled){this.style.background='#f8fafc'; this.style.transform='scale(1.04)'}" onmouseout="this.style.background='#ffffff'; this.style.transform='scale(1)'">
                        ⚡ अभी 1-क्लिक में अपडेट करें
                    </button>
                    ${updateStageState.ready ? '<button onclick="window.deferLiveUpdateFromWeb()" class="btn btn-secondary">बाद में</button>' : ''}
                </div>
            </div>
        `;
    }

    window.renderDashboardUpdateBanner = renderDashboardUpdateBanner;
    window.checkLiveUpdate = checkLiveUpdate;

    function renderUpdateBanner(info) {
        if (isCurrentUserStaffBlockedFromUpdate()) return;
        if (currentTargetUpdateInfo && currentTargetUpdateInfo.latestVersion !== info.latestVersion) {
            updateStageState = {
                ready: false,
                error: false,
                percent: 0,
                message: 'Naye update ka download shuru hone ka intezar hai.'
            };
            updateBannerDismissed = false;
        }
        currentTargetUpdateInfo = info;
        if (updateBannerDismissed || isDeferredVersion(info)) return;
        let banner = document.getElementById('cmbcLiveUpdateBanner');
        if (!banner) {
            banner = document.createElement('div');
            banner.id = 'cmbcLiveUpdateBanner';
            banner.style.cssText = 'position: fixed; top: 14px; right: 20px; z-index: 999999; display: flex; align-items: center; gap: 12px; background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%); color: #ffffff; padding: 10px 16px; border-radius: 12px; box-shadow: 0 10px 30px rgba(0, 0, 0, 0.4), 0 0 0 1.5px rgba(59, 130, 246, 0.6); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;';
            document.body.appendChild(banner);
        }

        const safeLatest = escapeHtml(info.latestVersion || '');
        const safeNotes = escapeHtml(info.notes || 'Zaroori bug fixes aur self-repair updates');

        banner.innerHTML = `
            <div style="font-size: 22px; line-height: 1;">🚀</div>
            <div style="display: flex; flex-direction: column; gap: 2px;">
                <div style="font-weight: 700; font-size: 13px; color: #60a5fa;">
                    Naya Update Aaya Hai! (v${safeLatest})
                </div>
                <div style="font-size: 11px; color: #cbd5e1; max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                    ${safeNotes}
                </div>
                <div id="updateStageStatus" style="font-size: 11px; color: #bfdbfe; max-width: 260px;">
                    ${updateStageState.ready ? 'Code aur npm packages 100% verified.' : (updateStageState.error ? `Download/verification failed; retry hoga: ${escapeHtml(updateStageState.message)}` : `${escapeHtml(updateStageState.message)} (${Math.round(updateStageState.percent)}%)`)}
                </div>
                <div style="width: 100%; height: 4px; background: #334155; border-radius: 4px; overflow: hidden;">
                    <div id="updateStageBar" style="width: ${Math.max(0, Math.min(100, updateStageState.percent))}%; height: 100%; background: ${updateStageState.ready ? '#22c55e' : (updateStageState.error ? '#dc2626' : '#38bdf8')}; transition: width 0.3s;"></div>
                </div>
            </div>
            <button id="cmbcBtnApplyUpdate" onclick="window.applyLiveUpdateFromWeb()" ${updateStageState.ready ? '' : 'disabled'} style="background: linear-gradient(135deg, #2563eb, #1d4ed8); color: #ffffff; border: none; padding: 6px 14px; border-radius: 8px; font-weight: 700; font-size: 12px; cursor: ${updateStageState.ready ? 'pointer' : 'not-allowed'}; display: flex; align-items: center; gap: 6px; box-shadow: 0 4px 12px rgba(37, 99, 235, 0.4); opacity: ${updateStageState.ready ? '1' : '0.55'};">
                ⚡ Abhi Update Karein
            </button>
            ${updateStageState.ready ? '<button onclick="window.deferLiveUpdateFromWeb()" style="background: transparent; border: 1px solid #64748b; color: #e2e8f0; border-radius: 8px; padding: 6px 10px; cursor: pointer;">बाद में</button>' : ''}
            <button onclick="window.dismissLiveUpdateBanner()" title="Band karein" style="background: transparent; border: none; color: #94a3b8; font-size: 20px; line-height: 1; cursor: pointer; padding: 2px 4px;">&times;</button>
        `;
    }

    function updateSettingsSystemTab(info) {
        if (isDeferredVersion(info)) return;
        const host = document.getElementById('settingsAppVersionNotice') || document.getElementById('settingsSystemInfoCard');
        if (!host) return;
        let notice = document.getElementById('settingsUpdateNoticeBlock');
        if (!notice) {
            notice = document.createElement('div');
            notice.id = 'settingsUpdateNoticeBlock';
            notice.style.cssText = 'margin-top: 12px; padding: 12px 16px; background: #eff6ff; border: 1.5px solid #3b82f6; border-radius: 10px; display: flex; align-items: center; justify-content: space-between; gap: 12px;';
            host.appendChild(notice);
        }
        const safeLatest = escapeHtml(info.latestVersion || '');
        const safeNotes = escapeHtml(info.notes || 'Latest update ready to install.');
        notice.innerHTML = `
            <div>
                <div style="font-weight: 700; color: #1e40af; font-size: 13px;">🚀 Naya Version Available: v${safeLatest}</div>
                <div style="font-size: 11.5px; color: #475569;">${safeNotes}</div>
                <div style="font-size: 11.5px; color: #475569;">${updateStageState.ready ? 'Code aur npm packages 100% verified.' : (updateStageState.error ? `Download/verification failed; retry hoga: ${escapeHtml(updateStageState.message)}` : `${escapeHtml(updateStageState.message)} (${Math.round(updateStageState.percent)}%)`)}</div>
            </div>
            <button onclick="window.applyLiveUpdateFromWeb()" class="btn-primary" ${updateStageState.ready ? '' : 'disabled'} style="padding: 6px 14px; font-size: 12px; font-weight: 700;">
                ⚡ Abhi Update Karein
            </button>
            ${updateStageState.ready ? '<button onclick="window.deferLiveUpdateFromWeb()" class="btn btn-secondary">बाद में</button>' : ''}
        `;
    }

    window.showUpdateStageProgress = function (data) {
        if (!data) return;
        updateStageState = {
            ready: data.stage === 'ready',
            error: data.stage === 'error',
            percent: Math.min(100, Math.max(0, Number(data.percent) || 0)),
            message: data.message || 'Code aur npm packages download ho rahe hain.'
        };
        if (!currentTargetUpdateInfo && data.latestVersion) {
            currentTargetUpdateInfo = {
                latestVersion: data.latestVersion,
                currentVersion: data.currentVersion,
                notes: data.releaseNotes || ''
            };
        } else if (currentTargetUpdateInfo && data.latestVersion
            && currentTargetUpdateInfo.latestVersion !== data.latestVersion) {
            updateBannerDismissed = false;
            currentTargetUpdateInfo = {
                latestVersion: data.latestVersion,
                currentVersion: data.currentVersion,
                notes: data.releaseNotes || ''
            };
        }
        if (!currentTargetUpdateInfo) return;
        renderUpdateBanner(currentTargetUpdateInfo);
        renderDashboardUpdateBanner(currentTargetUpdateInfo);
        updateSettingsSystemTab(currentTargetUpdateInfo);
    };

    async function pollStagedUpdateStatus() {
        try {
            const response = await fetch('/api/system/update-status?t=' + Date.now(), { cache: 'no-store' });
            if (!response.ok) return;
            const payload = await response.json();
            const status = payload && payload.data;
            if (!status) return;
            if (status.updateReady && status.stagedVersion && String(status.stagedVersion) !== String(status.currentVersion)) {
                window.showUpdateStageProgress({
                    stage: 'ready',
                    percent: 100,
                    message: `Local update v${status.stagedVersion} ke code aur npm packages 100% verify ho gaye.`,
                    currentVersion: status.currentVersion,
                    latestVersion: status.stagedVersion,
                    releaseNotes: status.stagedNotes || ''
                });
                return;
            }
            if (status.latestVersion && String(status.latestVersion) !== String(status.currentVersion)) {
                if (status.updating || status.backgroundStaging) {
                    window.showUpdateStageProgress({
                        stage: status.stage || 'download',
                        percent: Number(status.progressPercent) || 0,
                        message: status.progressMessage || 'Code aur npm packages download ho rahe hain.',
                        currentVersion: status.currentVersion,
                        latestVersion: status.latestVersion,
                        releaseNotes: status.releaseNotes || ''
                    });
                } else if (status.stage === 'error') {
                    window.showUpdateStageProgress({
                        stage: 'error',
                        percent: 0,
                        message: status.lastError || status.progressMessage || 'Download/verification failed.',
                        currentVersion: status.currentVersion,
                        latestVersion: status.latestVersion,
                        releaseNotes: status.releaseNotes || ''
                    });
                }
            }
        } catch (_) { }
    }

    window.dismissLiveUpdateBanner = function () {
        updateBannerDismissed = true;
        const b = document.getElementById('cmbcLiveUpdateBanner');
        if (b) b.remove();
    };

    window.deferLiveUpdateFromWeb = function () {
        updateBannerDismissed = true;
        let deferredVersion = '';
        try {
            if (currentTargetUpdateInfo && currentTargetUpdateInfo.latestVersion) {
                deferredVersion = String(currentTargetUpdateInfo.latestVersion);
                localStorage.setItem('cmbc_deferred_update_version', deferredVersion);
            }
        } catch (_) { }
        // Server par bhi defer record rakho: status API deferredVersion dikhata
        // hai aur apply policy wahi rehti hai (user-click ya PC restart).
        try {
            fetch('/api/system/defer-update', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ version: deferredVersion })
            }).catch(function () { });
        } catch (_) { }
        const banner = document.getElementById('cmbcLiveUpdateBanner');
        const dashboard = document.getElementById('dashboardUpdateNotificationBanner');
        const settings = document.getElementById('settingsUpdateNoticeBlock');
        if (banner) banner.remove();
        if (dashboard) dashboard.remove();
        if (settings) settings.remove();
        if (typeof showToast === 'function') {
            showToast('Update poora download ho chuka hai. Yeh agle PC restart par apply hoga; tab tak app yun hi chalta rahega.', 'info', 'Update baad mein');
        }
    };

    window.checkAppUpdateManual = function () {
        try { localStorage.removeItem('cmbc_deferred_update_version'); } catch (_) { }
        updateBannerDismissed = false;
        checkLiveUpdate(true);
    };

    let currentTargetUpdateInfo = null;

    window.applyLiveUpdateFromWeb = async function (targetInfo = null) {
        if (!updateStageState.ready) {
            if (typeof showToast === 'function') {
                showToast('Pehle code aur npm packages ka download/verification poora hone dein.', 'info', 'Update tayyar ho raha hai');
            }
            return;
        }
        const info = targetInfo || currentTargetUpdateInfo || { latestVersion: '1.0.77', currentVersion: '1.0.76', notes: 'Latest release' };
        openUpdateWizard(info, true);
    };

    window.showForegroundUpdateProgress = function (data) {
        if (!data) return;
        const info = {
            latestVersion: data.latestVersion || (currentTargetUpdateInfo && currentTargetUpdateInfo.latestVersion) || '1.0.77',
            currentVersion: data.currentVersion || (currentTargetUpdateInfo && currentTargetUpdateInfo.currentVersion) || '1.0.76',
            notes: data.notes || (currentTargetUpdateInfo && currentTargetUpdateInfo.notes) || 'नवीनतम सिस्टम अपडेट'
        };

        let modal = document.getElementById('cmbcUpdateWizardModal');
        if (!modal) {
            openUpdateWizard(info, false);
            modal = document.getElementById('cmbcUpdateWizardModal');
        }

        if (typeof updateWizardUI === 'function') {
            updateWizardUI(data.percent || 15, data.message || 'अपडेट प्रगति पर है...', data.stage || 'download');
        }
        if (data.message && typeof addWizardLog === 'function') {
            addWizardLog(data.message, '#93c5fa');
        }

        if (data.stage === 'restarting' || (data.percent && data.percent >= 95)) {
            if (typeof sessionStorage !== 'undefined') {
                sessionStorage.setItem('cmbc_update_in_progress', JSON.stringify({
                    targetVersion: info.latestVersion,
                    active: true,
                    stage: 'restarting'
                }));
            }
            if (typeof updateWizardUI === 'function') {
                updateWizardUI(95, 'सर्वर इंजन रीस्टार्ट हो रहा है... नए वर्ज़न से कनेक्ट किया जा रहा है...', 'restarting');
            }
            if (typeof monitorServerRebootAndReload === 'function') {
                monitorServerRebootAndReload(info);
            }
        }
    };

    let rebootPollerActive = false;
    function monitorServerRebootAndReload(info) {
        if (rebootPollerActive) return;
        rebootPollerActive = true;

        const initialBootId = (typeof window !== 'undefined' && window.__SERVER_BOOT_ID__) ? window.__SERVER_BOOT_ID__ : null;
        let sawOfflineCycle = false;

        if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem('cmbc_update_in_progress', JSON.stringify({
                targetVersion: info.latestVersion || '',
                active: true,
                stage: 'rebooting'
            }));
        }

        let attempts = 0;
        const maxAttempts = 150;
        const checkTimer = setInterval(async () => {
            attempts++;
            try {
                const res = await fetch('/api/health?t=' + Date.now(), { cache: 'no-store' });
                if (res.ok) {
                    const json = await res.json();
                    const bootChanged = initialBootId && json && json.bootId && json.bootId !== initialBootId;
                    const versionChanged = info && info.latestVersion && json && json.version === info.latestVersion && json.version !== window.__APP_VERSION__;
                    if (json && json.success && json.dbReady && (bootChanged || sawOfflineCycle || versionChanged)) {
                        clearInterval(checkTimer);
                        rebootPollerActive = false;
                        try { sessionStorage.removeItem('cmbc_update_in_progress'); } catch (_) { }
                        if (typeof updateWizardUI === 'function') {
                            updateWizardUI(100, 'सर्वर पुनः चालू हो गया! डैशबोर्ड खोला जा रहा है...', 'completed');
                        }
                        if (typeof addWizardLog === 'function') {
                            addWizardLog('New server instance online and database ready! Opening dashboard...', '#34d399');
                        }
                        setTimeout(() => {
                            window.location.reload();
                        }, 500);
                        return;
                    }
                } else {
                    sawOfflineCycle = true;
                }
            } catch (_) {
                sawOfflineCycle = true;
            }

            if (attempts >= maxAttempts) {
                clearInterval(checkTimer);
                rebootPollerActive = false;
                try { sessionStorage.removeItem('cmbc_update_in_progress'); } catch (_) { }
                showWizardErrorBanner('सर्वर रीस्टार्ट होने में अपेक्षा से अधिक समय लगा। कृपया ऐप को मैन्युअली रीलोड करें।');
            }
        }, 600);
    }

    function openUpdateWizard(info, triggerBackend = true) {
        let modal = document.getElementById('cmbcUpdateWizardModal');
        if (!modal) {
            modal = document.createElement('div');
            modal.id = 'cmbcUpdateWizardModal';
            modal.style.cssText = 'position: fixed; inset: 0; background: rgba(15, 23, 42, 0.45); backdrop-filter: blur(8px); z-index: 9999999; display: flex; align-items: center; justify-content: center; padding: 14px; font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, "Helvetica Neue", Arial, sans-serif; animation: wizardFadeIn 0.3s ease-out;';
            document.body.appendChild(modal);
        }

        const safeCur = escapeHtml(info.currentVersion || '1.0.60');
        const safeTarget = escapeHtml(info.latestVersion || '1.0.61');

        modal.innerHTML = `
            <style>
                @keyframes wizardFadeIn { from { opacity: 0; transform: scale(0.97); } to { opacity: 1; transform: scale(1); } }
                @keyframes pulseDot { 0% { opacity: 0.45; transform: scale(0.9); } 50% { opacity: 1; transform: scale(1.1); } 100% { opacity: 0.45; transform: scale(0.9); } }
                .w-steps-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
                @media (max-width: 720px) { .w-steps-grid { grid-template-columns: 1fr; } }
                .w-step-item { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border-radius: 10px; background: #f8fafc; border: 1.5px solid #cbd5e1; transition: all 0.25s ease; min-width: 0; }
                .w-step-active { background: #eff6ff !important; border-color: #3b82f6 !important; box-shadow: 0 4px 12px rgba(37,99,235,0.12); }
                .w-step-done { background: #ecfdf5 !important; border-color: #10b981 !important; }
                .w-icon-circle { width: 26px; height: 26px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 800; flex-shrink: 0; }
                .w-icon-pending { background: #e2e8f0; color: #475569; border: 1.5px solid #94a3b8; }
                .w-icon-active { background: #2563eb; color: #ffffff; border: 1.5px solid #1d4ed8; box-shadow: 0 2px 8px rgba(37,99,235,0.35); }
                .w-icon-done { background: #059669; color: #ffffff; border: 1.5px solid #047857; }
                .w-step-track { width: 100%; height: 6px; background: #e2e8f0; border-radius: 999px; overflow: hidden; }
                .w-step-fill { height: 100%; width: 0%; border-radius: 999px; background: linear-gradient(90deg, #2563eb, #0284c7); transition: width 0.3s ease; }
                .w-step-done .w-step-fill { background: #10b981; }
            </style>
            <div style="background: #ffffff; width: 100%; max-width: 960px; max-height: 92vh; border-radius: 18px; border: 1.5px solid #cbd5e1; box-shadow: 0 25px 60px rgba(15,23,42,0.22); overflow: hidden; color: #0f172a; display: flex; flex-direction: column;">
                
                <!-- Wizard Header -->
                <div style="padding: 13px 22px; background: #f8fafc; border-bottom: 1.5px solid #e2e8f0; display: flex; align-items: center; justify-content: space-between; flex-shrink: 0;">
                    <div style="display: flex; align-items: center; gap: 12px;">
                        <div style="font-size: 22px; background: #dbeafe; width: 40px; height: 40px; border-radius: 10px; display: flex; align-items: center; justify-content: center; border: 1.5px solid #93c5fd;">🚀</div>
                        <div>
                            <div style="font-size: 15.5px; font-weight: 800; color: #0f172a; letter-spacing: -0.2px;">
                                CSC &amp; BC Apna Hisaab — System Update Wizard
                            </div>
                            <div style="font-size: 12px; color: #475569; font-weight: 600; margin-top: 1px;">
                                1-क्लिक स्वचालित सुरक्षित सिस्टम अपग्रेड प्रक्रिया
                            </div>
                        </div>
                    </div>
                    <div style="display: flex; align-items: center; gap: 10px;">
                        <div style="background: #eff6ff; border: 1.5px solid #3b82f6; color: #1d4ed8; padding: 4px 11px; border-radius: 999px; font-size: 12px; font-weight: 800;">
                            v${safeCur} ➔ v${safeTarget}
                        </div>
                        <div style="display: flex; align-items: center; gap: 6px; font-size: 12px; color: #047857; font-weight: 800; background: #ecfdf5; border: 1px solid #a7f3d0; padding: 4px 10px; border-radius: 999px;">
                            <span style="display: inline-block; width: 7px; height: 7px; background: #10b981; border-radius: 50%; animation: pulseDot 1.5s infinite;"></span>
                            लाइव
                        </div>
                    </div>
                </div>

                <!-- Wizard Body -->
                <div id="wizardMainBody" style="padding: 14px 20px; display: flex; flex-direction: column; gap: 12px; overflow-y: auto; background: #ffffff;">
                    
                    <!-- 1. TOP: Total Overall Progress Section -->
                    <div style="background: #f8fafc; padding: 12px 16px; border-radius: 12px; border: 1.5px solid #cbd5e1;">
                        <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; gap: 12px; flex-wrap: wrap;">
                            <div style="display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1;">
                                <div id="wizardActiveStatusText" style="font-size: 13.5px; font-weight: 800; color: #1d4ed8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                                    कनेक्शन व सुरक्षा जांच शुरू हो रही है...
                                </div>
                                <span id="wizardDownloadSizeBadge" style="display: none; background: #dbeafe; color: #1e40af; border: 1px solid #93c5fd; padding: 2px 9px; border-radius: 999px; font-size: 11.5px; font-weight: 800; white-space: nowrap; font-variant-numeric: tabular-nums;">
                                    📦 0.00 MB
                                </span>
                            </div>
                            <div style="font-size: 22px; font-weight: 900; color: #0284c7; font-variant-numeric: tabular-nums; flex-shrink: 0;">
                                Total: <span id="wizardPercentNumber">5</span>%
                            </div>
                        </div>
                        <div style="width: 100%; height: 10px; background: #e2e8f0; border-radius: 999px; overflow: hidden; padding: 1.5px;">
                            <div id="wizardProgressBar" style="width: 5%; height: 100%; border-radius: 999px; background: linear-gradient(90deg, #2563eb 0%, #0284c7 50%, #10b981 100%); transition: width 0.35s cubic-bezier(0.4, 0, 0.2, 1);"></div>
                        </div>
                    </div>

                    <!-- 2. MIDDLE: 5-Step Process Split into 2 Parts (Left & Right) -->
                    <div class="w-steps-grid" id="wizardStepsList">
                        <!-- Left Column: Steps 1, 2, 3 -->
                        <div style="display: flex; flex-direction: column; gap: 8px; min-width: 0;">
                            <div class="w-step-item w-step-active" id="wStep1">
                                <div class="w-step-top">
                                    <div class="w-icon-circle w-icon-active" id="wStepIcon1">1</div>
                                    <div style="flex: 1; min-width: 0;">
                                        <div style="font-size: 12.5px; font-weight: 800; color: #0f172a; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">स्टेप 1: कनेक्शन व वर्ज़न सत्यापन</div>
                                        <div style="font-size: 11.5px; color: #475569; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" id="wStepSub1">नया कोड वर्ज़न व पैकेज सत्यापित हो रहा है...</div>
                                    </div>
                                    <div style="font-size: 11.5px; font-weight: 800; color: #1d4ed8; flex-shrink: 0;" id="wStepState1">0%</div>
                                </div>
                                <div class="w-step-track"><div class="w-step-fill" id="wStepBar1"></div></div>
                            </div>

                            <div class="w-step-item" id="wStep2">
                                <div class="w-step-top">
                                    <div class="w-icon-circle w-icon-pending" id="wStepIcon2">2</div>
                                    <div style="flex: 1; min-width: 0;">
                                        <div style="font-size: 12.5px; font-weight: 800; color: #0f172a; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">स्टेप 2: डेटा वॉल्ट सुरक्षा जांच</div>
                                        <div style="font-size: 11.5px; color: #475569; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" id="wStepSub2">डेटाबेस, .env व कस्टमर खाते सुरक्षित लॉक...</div>
                                    </div>
                                    <div style="font-size: 11.5px; font-weight: 800; color: #475569; flex-shrink: 0;" id="wStepState2">0%</div>
                                </div>
                                <div class="w-step-track"><div class="w-step-fill" id="wStepBar2"></div></div>
                            </div>

                            <div class="w-step-item" id="wStep3">
                                <div class="w-step-top">
                                    <div class="w-icon-circle w-icon-pending" id="wStepIcon3">3</div>
                                    <div style="flex: 1; min-width: 0;">
                                        <div style="font-size: 12.5px; font-weight: 800; color: #0f172a; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">स्टेप 3: पैकेज डाउनलोड व एक्सट्रैक्ट</div>
                                        <div style="font-size: 11.5px; color: #475569; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" id="wStepSub3">v${safeTarget} फ़ाइलें डाउनलोड व एक्सट्रैक्ट...</div>
                                    </div>
                                    <div style="font-size: 11.5px; font-weight: 800; color: #475569; flex-shrink: 0;" id="wStepState3">0%</div>
                                </div>
                                <div class="w-step-track"><div class="w-step-fill" id="wStepBar3"></div></div>
                            </div>
                        </div>

                        <!-- Right Column: Steps 4, 5 + Safety Card -->
                        <div style="display: flex; flex-direction: column; gap: 8px; min-width: 0;">
                            <div class="w-step-item" id="wStep4">
                                <div class="w-step-top">
                                    <div class="w-icon-circle w-icon-pending" id="wStepIcon4">4</div>
                                    <div style="flex: 1; min-width: 0;">
                                        <div style="font-size: 12.5px; font-weight: 800; color: #0f172a; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">स्टेप 4: डेटाबेस स्कीमा व इंडेक्स सिंक</div>
                                        <div style="font-size: 11.5px; color: #475569; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" id="wStepSub4">SQLite टेबल्स, कॉलम्स व इंडेक्स सेल्फ-हीलिंग...</div>
                                    </div>
                                    <div style="font-size: 11.5px; font-weight: 800; color: #475569; flex-shrink: 0;" id="wStepState4">0%</div>
                                </div>
                                <div class="w-step-track"><div class="w-step-fill" id="wStepBar4"></div></div>
                            </div>

                            <div class="w-step-item" id="wStep5">
                                <div class="w-step-top">
                                    <div class="w-icon-circle w-icon-pending" id="wStepIcon5">5</div>
                                    <div style="flex: 1; min-width: 0;">
                                        <div style="font-size: 12.5px; font-weight: 800; color: #0f172a; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">स्टेप 5: बैकग्राउंड इंजन रीस्टार्ट व रीलॉन्च</div>
                                        <div style="font-size: 11.5px; color: #475569; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" id="wStepSub5">नए वर्ज़न पर रीस्टार्ट करके डैशबोर्ड लोड...</div>
                                    </div>
                                    <div style="font-size: 11.5px; font-weight: 800; color: #475569; flex-shrink: 0;" id="wStepState5">0%</div>
                                </div>
                                <div class="w-step-track"><div class="w-step-fill" id="wStepBar5"></div></div>
                            </div>

                            <div id="wizardSafetyBanner" style="flex: 1; display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 11.5px; color: #1e3a8a; font-weight: 600; background: #eff6ff; padding: 9px 12px; border-radius: 10px; border: 1.5px solid #bfdbfe;">
                                <div style="display: flex; align-items: center; gap: 8px;">
                                    <span style="font-size: 15px;">🔒</span>
                                    <span><strong>डेटा सुरक्षा गारंटी:</strong> आपका कोई भी खाता, ग्राहक, बिल या .env डेटा कभी डिलीट नहीं होगा।</span>
                                </div>
                                <button id="wizardCloseBtn" onclick="document.getElementById('cmbcUpdateWizardModal')?.remove()" style="display: none; background: #dc2626; color: #fff; border: none; padding: 6px 12px; border-radius: 8px; font-size: 11.5px; font-weight: 700; cursor: pointer; white-space: nowrap;">बंद करें</button>
                            </div>
                        </div>
                    </div>

                    <!-- 3. BOTTOM: Full-Width Live Terminal Logs Console -->
                    <div style="background: #f8fafc; border: 1.5px solid #cbd5e1; border-radius: 12px; padding: 10px 14px;">
                        <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 5px; font-size: 11.5px; font-weight: 800; color: #334155; text-transform: uppercase; letter-spacing: 0.4px;">
                            <span>💻 लाइव प्रक्रिया लॉग्स (Live Console Logs)</span>
                            <span style="color: #059669;">● Online</span>
                        </div>
                        <div id="wizardTerminalLogs" style="height: 92px; overflow-y: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11.5px; color: #1e293b; font-weight: 600; line-height: 1.55; display: flex; flex-direction: column; gap: 2px;">
                            <div style="color: #475569;">[${new Date().toLocaleTimeString()}] Wizard session initialized. Ready for update...</div>
                            <div style="color: #1d4ed8;">[${new Date().toLocaleTimeString()}] Target release: v${safeTarget} | Local version: v${safeCur}</div>
                            <div style="color: #047857;">[${new Date().toLocaleTimeString()}] Initiating silent zero-downtime update engine...</div>
                        </div>
                    </div>

                </div>
            </div>
        `;

        lastWizardLogMsg = '';
        // Start real-time wizard tracking
        startWizardProcess(info, triggerBackend);
    }

    let lastWizardLogMsg = '';
    function addWizardLog(msg, color = '#1e293b') {
        if (!msg || msg === lastWizardLogMsg) return;
        lastWizardLogMsg = msg;
        const box = document.getElementById('wizardTerminalLogs');
        if (!box) return;
        const div = document.createElement('div');
        div.style.color = color;
        div.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
        box.appendChild(div);
        box.scrollTop = box.scrollHeight;
    }

    function showWizardErrorBanner(errText) {
        const txtEl = document.getElementById('wizardActiveStatusText');
        if (txtEl) {
            txtEl.textContent = '❌ ' + (errText || 'अपडेट विफल रहा — आपका पुराना ऐप व डेटा सुरक्षित है');
            txtEl.style.color = '#dc2626';
        }
        const barEl = document.getElementById('wizardProgressBar');
        if (barEl) barEl.style.background = '#dc2626';
        const closeBtn = document.getElementById('wizardCloseBtn');
        if (closeBtn) closeBtn.style.display = 'inline-block';
        addWizardLog('Error: ' + errText, '#dc2626');
    }

    function updateWizardUI(percent, statusText, stage) {
        const numEl = document.getElementById('wizardPercentNumber');
        const barEl = document.getElementById('wizardProgressBar');
        const txtEl = document.getElementById('wizardActiveStatusText');
        if (!numEl || !barEl) return;

        const p = Math.min(100, Math.max(0, Math.round(percent)));
        numEl.textContent = p;
        barEl.style.width = p + '%';
        if (statusText && txtEl) txtEl.textContent = statusText;

        function setStep(idx, state, sub = null, stepPct = 0) {
            const row = document.getElementById('wStep' + idx);
            const icon = document.getElementById('wStepIcon' + idx);
            const stateEl = document.getElementById('wStepState' + idx);
            const subEl = document.getElementById('wStepSub' + idx);
            const fillEl = document.getElementById('wStepBar' + idx);
            if (!row || !icon || !stateEl) return;

            if (state === 'done') {
                row.className = 'w-step-item w-step-done';
                icon.className = 'w-icon-circle w-icon-done';
                icon.innerHTML = '✓';
                stateEl.textContent = '100% ✓';
                stateEl.style.color = '#047857';
                if (fillEl) fillEl.style.width = '100%';
            } else if (state === 'active') {
                row.className = 'w-step-item w-step-active';
                icon.className = 'w-icon-circle w-icon-active';
                icon.innerHTML = idx;
                const pctClean = Math.min(99, Math.max(5, Math.round(stepPct)));
                stateEl.textContent = `${pctClean}%`;
                stateEl.style.color = '#1d4ed8';
                if (fillEl) fillEl.style.width = `${pctClean}%`;
            } else {
                row.className = 'w-step-item';
                icon.className = 'w-icon-circle w-icon-pending';
                icon.innerHTML = idx;
                stateEl.textContent = '0%';
                stateEl.style.color = '#64748b';
                if (fillEl) fillEl.style.width = '0%';
            }
            if (sub && subEl) subEl.textContent = sub;
        }

        if (p < 25) {
            setStep(1, 'active', null, (p / 25) * 100);
            setStep(2, 'pending');
            setStep(3, 'pending');
            setStep(4, 'pending');
            setStep(5, 'pending');
        } else if (p < 48) {
            setStep(1, 'done');
            setStep(2, 'active', null, ((p - 25) / 23) * 100);
            setStep(3, 'pending');
            setStep(4, 'pending');
            setStep(5, 'pending');
        } else if (p < 75) {
            setStep(1, 'done');
            setStep(2, 'done');
            setStep(3, 'active', null, ((p - 48) / 27) * 100);
            setStep(4, 'pending');
            setStep(5, 'pending');
        } else if (p < 92) {
            setStep(1, 'done');
            setStep(2, 'done');
            setStep(3, 'done');
            setStep(4, 'active', null, ((p - 75) / 17) * 100);
            setStep(5, 'pending');
        } else if (p < 100) {
            setStep(1, 'done');
            setStep(2, 'done');
            setStep(3, 'done');
            setStep(4, 'done');
            setStep(5, 'active', null, ((p - 92) / 8) * 100);
        } else {
            setStep(1, 'done');
            setStep(2, 'done');
            setStep(3, 'done');
            setStep(4, 'done');
            setStep(5, 'done');
        }
    }

    async function startWizardProcess(info, triggerBackend = true) {
        addWizardLog('Live Update Wizard connected.', '#38bdf8');
        updateWizardUI(15, 'GitHub रिपॉजिटरी से कोड सत्यापन किया जा रहा है...', 'manifest');

        const initialBootId = (typeof window !== 'undefined' && window.__SERVER_BOOT_ID__) ? window.__SERVER_BOOT_ID__ : null;
        let currentPercent = 15;
        let pollCount = 0;
        const maxPolls = 180;
        let serverRebootDetected = false;
        let aborted = false;

        if (triggerBackend) {
            addWizardLog('Calling backend auto-update engine (/api/system/apply-update)...', '#38bdf8');
            fetch('/api/system/apply-update', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ force: true })
            }).then(async r => {
                const res = await r.json().catch(() => ({}));
                if (!r.ok) {
                    clearInterval(updateTimer);
                    aborted = true;
                    showWizardErrorBanner(res.error || res.reason || `HTTP ${r.status}: अपडेट की अनुमति नहीं या डेटाबेस व्यस्त है`);
                    return;
                }
                if (res && res.applying) {
                    currentPercent = 98;
                    serverRebootDetected = true;
                    updateWizardUI(98, 'पूरे code और packages सत्यापित हैं; सुरक्षित restart के बाद apply होगा...', 'restarting');
                    addWizardLog('Verified staged update will be applied during the clean restart.', '#fbbf24');
                } else if (res && res.updated) {
                    addWizardLog(`Update applied cleanly: v${res.fromVersion} -> v${res.toVersion}`, '#34d399');
                } else if (res && res.skipped) {
                    if (!/already in progress/i.test(String(res.reason || ''))) {
                        clearInterval(updateTimer);
                        aborted = true;
                        showWizardErrorBanner(res.reason || 'अपडेट सुरक्षित रूप से रोका गया');
                    }
                } else if (res && res.success && !res.updated) {
                    clearInterval(updateTimer);
                    aborted = true;
                    updateWizardUI(100, `आपका ऐप पहले से नवीनतम वर्ज़न (v${res.currentVersion || info.currentVersion}) पर है`, 'completed');
                    const closeBtn = document.getElementById('wizardCloseBtn');
                    if (closeBtn) {
                        closeBtn.textContent = 'ठीक है (Close)';
                        closeBtn.style.background = '#10b981';
                        closeBtn.style.display = 'inline-block';
                    }
                } else if (res && !res.success) {
                    clearInterval(updateTimer);
                    aborted = true;
                    showWizardErrorBanner(res.error || 'अपडेट प्रक्रिया विफल रही');
                }
            }).catch(() => { });
        }

        const updateTimer = setInterval(async () => {
            if (aborted) { clearInterval(updateTimer); return; }
            pollCount++;

            // 1. Fetch live backend update status
            try {
                const sRes = await fetch('/api/system/update-status?t=' + Date.now(), { cache: 'no-store' });
                if (sRes.ok) {
                    const st = await sRes.json();
                    if (st && st.data) {
                        const d = st.data;
                        if (d.stage === 'error') {
                            clearInterval(updateTimer);
                            aborted = true;
                            showWizardErrorBanner(d.lastError || d.progressMessage || 'अपडेट सुरक्षित रूप से रोलबैक किया गया');
                            return;
                        }
                        if (d.progressPercent && d.progressPercent > currentPercent) {
                            currentPercent = d.progressPercent;
                        }
                        if (d.progressMessage) {
                            addWizardLog(d.progressMessage, '#0369a1');
                        }
                        const sizeBadge = document.getElementById('wizardDownloadSizeBadge');
                        if (sizeBadge && Number(d.downloadedBytes) > 0) {
                            const dlMb = (Number(d.downloadedBytes) / (1024 * 1024)).toFixed(2);
                            const totMb = Number(d.totalBytes) > 0 ? (Number(d.totalBytes) / (1024 * 1024)).toFixed(2) : null;
                            sizeBadge.textContent = totMb ? `📦 ${dlMb} MB / ${totMb} MB` : `📦 ${dlMb} MB`;
                            sizeBadge.style.display = 'inline-block';
                        }
                        updateWizardUI(currentPercent, d.progressMessage || 'अपडेट प्रगति पर है...', d.stage);
                        if (d.stage === 'restarting' || d.stage === 'completed') {
                            serverRebootDetected = true;
                        }
                    }
                }
            } catch (_) {
                // If fetch failed, server might be restarting!
                if (currentPercent >= 65 && !serverRebootDetected) {
                    serverRebootDetected = true;
                    currentPercent = 95;
                    updateWizardUI(95, 'सर्वर इंजन रीस्टार्ट हो रहा है... नए वर्ज़न से कनेक्ट किया जा रहा है...', 'restarting');
                    addWizardLog('Server process gracefully rebooting with updated code...', '#fbbf24');
                }
            }

            // Modest progress indicator while backend works (capped below reload threshold)
            if (!serverRebootDetected && currentPercent < 68) {
                currentPercent += 2;
                updateWizardUI(currentPercent, 'अपडेट प्रक्रिया प्रगति पर है...');
            }

            // 2. Health check requiring true new server instance (bootId change or offline->online)
            if (serverRebootDetected || pollCount > 5) {
                try {
                    const hRes = await fetch('/api/health?t=' + Date.now(), { cache: 'no-store' });
                    if (hRes.ok) {
                        const hJson = await hRes.json().catch(() => null);
                        const bootChanged = initialBootId && hJson && hJson.bootId && hJson.bootId !== initialBootId;
                        const versionUpgraded = info && info.latestVersion && hJson && hJson.version === info.latestVersion && hJson.version !== window.__APP_VERSION__;
                        if (hJson && hJson.success && hJson.dbReady && hJson.startupStage === 'ready' && (bootChanged || versionUpgraded || (serverRebootDetected && currentPercent >= 95))) {
                            // Verify CSS and JS assets are also serving cleanly before reloading page
                            const assetChecks = await Promise.all([
                                fetch('/style.css?t=' + Date.now(), { cache: 'reload' }).catch(() => null),
                                fetch('/app.js?t=' + Date.now(), { cache: 'reload' }).catch(() => null),
                                fetch('/js/update-wizard.js?t=' + Date.now(), { cache: 'reload' }).catch(() => null),
                                fetch('/js/lan-sync.js?t=' + Date.now(), { cache: 'reload' }).catch(() => null),
                                fetch('/js/ucl-pac.js?t=' + Date.now(), { cache: 'reload' }).catch(() => null),
                                fetch('/js/license-ui.js?t=' + Date.now(), { cache: 'reload' }).catch(() => null)
                            ]);
                            if (assetChecks.some(r => !r || !r.ok)) {
                                updateWizardUI(97, 'ऐप की फ़ाइलें (CSS/JS) तैयार हो रही हैं...', 'restarting');
                                return;
                            }
                            clearInterval(updateTimer);
                            currentPercent = 100;
                            updateWizardUI(100, 'अपडेट 100% पूरा हुआ! पूरा डैशबोर्ड लोड किया जा रहा है...', 'completed');
                            addWizardLog('Connection & assets verified! Loading full dashboard...', '#047857');
                            try {
                                sessionStorage.setItem('cmbc_update_in_progress', JSON.stringify({ targetVersion: hJson.version || info.latestVersion || '' }));
                            } catch (_) { }
                            setTimeout(() => {
                                window.location.reload();
                            }, 700);
                            return;
                        }
                    } else {
                        serverRebootDetected = true;
                    }
                } catch (_) {
                    if (currentPercent >= 65) serverRebootDetected = true;
                }
            }

            if (pollCount >= maxPolls) {
                clearInterval(updateTimer);
                showWizardErrorBanner('अपडेट टाइमआउट — कृपया कुछ सेकंड बाद पेज रीलोड करें या सेटिंग्स से पुनः जांचें।');
            }
        }, 800);
    }

    function showWizardCompletion(info) {
        const body = document.getElementById('wizardMainBody');
        if (!body) return;
        const safeTarget = escapeHtml(info.latestVersion || '1.0.61');

        body.innerHTML = `
            <div style="text-align: center; padding: 20px 10px; display: flex; flex-direction: column; align-items: center; gap: 16px; animation: wizardFadeIn 0.4s ease-out;">
                <div style="font-size: 56px; background: rgba(16,185,129,0.2); width: 84px; height: 84px; border-radius: 50%; display: flex; align-items: center; justify-content: center; border: 2px solid #10b981; box-shadow: 0 0 30px rgba(16,185,129,0.6);">
                    🎉
                </div>
                <div>
                    <h2 style="font-size: 24px; font-weight: 900; color: #34d399; margin: 0 0 6px;">
                        अपडेट सफलतापूर्वक संपन्न हुआ!
                    </h2>
                    <div style="font-size: 14px; color: #cbd5e1; max-width: 480px; line-height: 1.5;">
                        आपका <strong>CSC & BC Apna Hisaab</strong> अब नवीनतम वर्ज़न <strong>v${safeTarget}</strong> पर अपग्रेड हो चुका है। आपका सारा डेटा पूर्णतः सुरक्षित है।
                    </div>
                </div>

                <div style="background: rgba(16,185,129,0.1); border: 1.5px solid #10b981; border-radius: 12px; padding: 12px 24px; display: flex; align-items: center; gap: 12px;">
                    <span style="font-size: 13px; font-weight: 700; color: #a7f3d0;">
                        ऐप <strong id="wizardCountdownNum" style="color: #ffffff; font-size: 16px;">3</strong> सेकंड में स्वतः रीलोड हो रही है...
                    </span>
                </div>

                <button onclick="window.location.reload(true)" style="background: linear-gradient(135deg, #10b981 0%, #059669 100%); color: #ffffff; border: none; padding: 12px 32px; border-radius: 12px; font-weight: 800; font-size: 15px; cursor: pointer; box-shadow: 0 6px 20px rgba(16,185,129,0.4); display: flex; align-items: center; gap: 8px;">
                    🚀 अभी शुरू करें (Launch Now)
                </button>
            </div>
        `;

        let count = 3;
        const cdTimer = setInterval(() => {
            count--;
            const el = document.getElementById('wizardCountdownNum');
            if (el) el.textContent = count;
            if (count <= 0) {
                clearInterval(cdTimer);
                window.location.reload(true);
            }
        }, 1000);
    }

    setTimeout(() => checkLiveUpdate(false), 2000);
    setInterval(() => checkLiveUpdate(false), 10 * 60 * 1000);
    setInterval(pollStagedUpdateStatus, 15000);
})();
