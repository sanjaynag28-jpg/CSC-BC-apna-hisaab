// ============================================================================
// CASH MANAGEMENT BC — MULTI-TENANT AUTH & GLOBAL NETWORK INTERCEPTOR
// Handles JWT authentication, remote login, shop identification,
// SuperAdmin friend shop creation and offline identity restoration.
// ============================================================================

(function () {
    // ------------------------------------------------------------------------
    // 0. SYNCHRONOUS CURRENT USER RESTORATION FROM LOCAL STORAGE
    // ------------------------------------------------------------------------
    try {
        const rawUser = localStorage.getItem('user');
        if (rawUser) {
            window.currentUser = JSON.parse(rawUser);
        }
    } catch (e) { }

    // ------------------------------------------------------------------------
    // 1. GLOBAL FETCH INTERCEPTOR & AUTH STATE HELPERS
    // ------------------------------------------------------------------------
    const originalFetch = window.fetch;

    function isLocalServerHost() {
        return ['localhost', '127.0.0.1'].includes(window.location.hostname);
    }

    async function refreshAgentStaffPermissions(token) {
        if (!token && !isLocalServerHost()) return null;
        try {
            const headers = token ? { 'Authorization': `Bearer ${token}` } : {};
            const res = await originalFetch('/api/sync/refresh-agent-profile', {
                method: 'POST',
                headers
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.success) {
                console.warn('[Staff Permissions] Live Master refresh failed; cached permissions remain active:', data.error || res.status);
                return null;
            }
            if (!data.refreshed) return { refreshed: false, user: null };
            if (data.accountDisabled) {
                return { refreshed: true, accountDisabled: true, user: data.user || { IsActive: false, Permissions: [] } };
            }
            if (data.roleChanged) {
                return { refreshed: true, roleChanged: true, user: data.user || {} };
            }
            const refreshedUser = data.user || {};
            // केवल तभी permissions overwrite करें जब मास्टर से वैध array आया हो।
            // अन्यथा login response की permissions बरकरार रहेंगी।
            if (!Array.isArray(refreshedUser.Permissions) && !Array.isArray(refreshedUser.permissions)) {
                console.warn('[Staff Permissions] Master profile missing valid Permissions array; keeping login permissions.');
                return null;
            }
            return { refreshed: true, user: refreshedUser };
        } catch (err) {
            console.warn('[Staff Permissions] Live Master refresh failed; cached permissions remain active:', err.message);
            return null;
        }
    }

    function forceDisabledStaffLogout(message) {
        clearClientAuth(false);
        showLoginModal();
        const errEl = document.getElementById('loginErrorMsg');
        if (errEl) {
            errEl.innerHTML = message || '⚠️ <b>Account Disabled:</b> Aapka Staff account Admin dwara disable kar diya gaya hai.';
            errEl.style.display = 'block';
            errEl.style.background = 'rgba(239, 68, 68, 0.15)';
            errEl.style.borderColor = '#ef4444';
            errEl.style.color = '#fca5a5';
        }
    }

    // Live SSE event handler — Master ya Agent LAN sync se permission update aate hi TURANT sidebar/page lock lagata hai.
    window.applyLiveStaffPermissions = function (data = {}) {
        if (!window.currentUser || window.currentUser.Role !== 'Staff') return;
        const myActorId = Number(window.currentUser.ActualUserID || window.currentUser.UserID);
        if (data.userId != null && Number(data.userId) !== myActorId) return;

        if (data.role && data.role !== 'Staff') {
            window.refreshStaffPermissions({ silent: true }).then(() => {
                try { window.location.reload(); } catch (_) { }
            });
            return;
        }

        if (Array.isArray(data.permissions)) {
            const nextPerms = cmNormalizePermissions(data.permissions) || [];
            const freshUser = {
                ...window.currentUser,
                Permissions: nextPerms,
                permissions: nextPerms
            };
            window.currentUser = freshUser;
            localStorage.setItem('user', JSON.stringify(freshUser));
            localStorage.setItem('cm_last_active_user', JSON.stringify(freshUser));
            applyStaffSidebarLock(freshUser);
            return;
        }

        window.refreshStaffPermissions({ silent: true });
    };

    window.handleLiveAccountStatusChange = function (data = {}) {
        if (!window.currentUser) return;
        const myActorId = Number(window.currentUser.ActualUserID || window.currentUser.UserID);
        if (data.userId != null && Number(data.userId) !== myActorId) return;
        if (data.isActive === false) {
            forceDisabledStaffLogout('⚠️ <b>Account Disabled:</b> Aapka account Admin dwara band kar diya gaya hai.');
            return;
        }
        if (data.roleChanged) {
            window.refreshStaffPermissions({ silent: true }).then(() => {
                try { window.location.reload(); } catch (_) { }
            });
        }
    };

    let staffPermissionRefreshPromise = null;

    // क्लाइंट-साइड permission refresh — admin द्वारा permissions बदलने के बाद बिना logout किये नए permissions लेकर आता है।
    window.refreshStaffPermissions = async function (options = {}) {
        if (!window.currentUser || window.currentUser.Role !== 'Staff') return false;
        const token = localStorage.getItem('token');
        if (!token && !isLocalServerHost()) return false;
        if (staffPermissionRefreshPromise) return staffPermissionRefreshPromise;

        staffPermissionRefreshPromise = (async () => {
            try {
                const profileRefresh = await refreshAgentStaffPermissions(token);
                if (!profileRefresh) {
                    if (!options.silent && typeof showToast === 'function') {
                        showToast('⚠️ Master se latest permissions nahi mil paayi. Connection check karke dobara try karein.', 'warning');
                    }
                    return false;
                }
                if (profileRefresh.accountDisabled) {
                    forceDisabledStaffLogout('⚠️ <b>Account Disabled:</b> Aapka Staff account Admin dwara disable kar diya gaya hai.');
                    return false;
                }
                if (profileRefresh.roleChanged) {
                    try { window.location.reload(); } catch (_) { }
                    return true;
                }

                const headers = token ? { 'Authorization': `Bearer ${token}` } : {};
                const res = await originalFetch('/api/auth/me', {
                    method: 'GET',
                    headers
                });
                const data = await res.json();
                if (!res.ok || !data.success || !data.user) {
                    if (res.status === 401 && data && data.accountDisabled) {
                        forceDisabledStaffLogout();
                        return false;
                    }
                    throw new Error(data.error || `Profile refresh failed (HTTP ${res.status})`);
                }
                const freshUser = { ...window.currentUser, ...data.user };
                localStorage.setItem('user', JSON.stringify(freshUser));
                localStorage.setItem('cm_last_active_user', JSON.stringify(freshUser));
                window.currentUser = freshUser;
                applyStaffSidebarLock(freshUser);
                if (!options.silent && typeof showToast === 'function') {
                    showToast('✅ Latest permissions load ho gayi hain.', 'success');
                }
                return true;
            } catch (err) {
                console.warn('[Staff Permissions] Client refresh failed:', err.message);
                if (!options.silent && typeof showToast === 'function') {
                    showToast(`⚠️ Permissions refresh nahi ho paayi: ${err.message}`, 'warning');
                }
                return false;
            } finally {
                staffPermissionRefreshPromise = null;
            }
        })();
        return staffPermissionRefreshPromise;
    };

    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && window.currentUser && window.currentUser.Role === 'Staff') {
            window.refreshStaffPermissions({ silent: true });
        }
    });
    setInterval(() => {
        if (!document.hidden && window.currentUser && window.currentUser.Role === 'Staff') {
            window.refreshStaffPermissions({ silent: true });
        }
    }, 30000);

    function escHtml(v) {
        if (v === null || v === undefined) return '';
        return String(v)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    window.isStaffUser = function () {
        return Boolean(window.currentUser && window.currentUser.Role === 'Staff');
    };

    function clearClientAuth(preserveUserForOffline = true) {
        localStorage.removeItem('token');
        if (!preserveUserForOffline) {
            localStorage.removeItem('user');
            localStorage.removeItem('cm_last_active_user');
            window.currentUser = null;
        }
        try {
            const host = window.location.hostname;
            const domains = ['', host, '.' + host];
            const paths = ['/', '/api', ''];
            domains.forEach(d => {
                paths.forEach(p => {
                    const domainStr = d ? `; domain=${d}` : '';
                    document.cookie = `token=; Max-Age=0; path=${p || '/'}${domainStr}; expires=Thu, 01 Jan 1970 00:00:00 GMT;`;
                });
            });
        } catch (e) { }
    }
    window.clearClientAuth = clearClientAuth;

    let isTerminatingSession = false;

    function handleSessionTermination(isTerminated = false) {
        // Retain the last identity for presentation only; mutations still require
        // a valid server session.
        clearClientAuth(true);

        // Main PC (localhost) NEVER requires login — silently fall back to local SuperAdmin
        if (isLocalServerHost()) {
            hideLoginModal();
            if (!window.currentUser || window.currentUser.Role !== 'SuperAdmin') {
                checkAuthSession();
            }
            return;
        }

        if (typeof finishUniversalLoading === 'function') {
            try { finishUniversalLoading(); } catch (e) { }
        }

        if (isTerminatingSession) return;
        isTerminatingSession = true;

        showLoginModal();

        const errEl = document.getElementById('loginErrorMsg');
        if (errEl) {
            if (isTerminated) {
                errEl.innerHTML = '⚠️ <b>Session Terminated:</b> Aapka account kisi doosre device/browser me login ho gaya hai.<br><br>Ek samay me sirf ek hi browser active reh sakta hai.<br>👉 Agar aap is browser me kaam karna chahte hain, to dobara login karein.';
            } else {
                errEl.innerHTML = '⚠️ <b>Session Expired:</b> Kripya dobara login karein.';
            }
            errEl.style.display = 'block';
            errEl.style.background = 'rgba(239, 68, 68, 0.15)';
            errEl.style.borderColor = '#ef4444';
            errEl.style.color = '#fca5a5';
        }

        setTimeout(() => {
            isTerminatingSession = false;
        }, 3000);
    }

    window.fetch = async function (url, options = {}) {
        options = options || {};
        options.headers = options.headers || {};

        const token = localStorage.getItem('token');
        if (token) {
            if (options.headers instanceof Headers) {
                if (!options.headers.has('Authorization')) {
                    options.headers.set('Authorization', `Bearer ${token}`);
                }
            } else if (Array.isArray(options.headers)) {
                options.headers.push(['Authorization', `Bearer ${token}`]);
            } else {
                options.headers['Authorization'] = options.headers['Authorization'] || `Bearer ${token}`;
            }
        }

        const response = await originalFetch(url, options);

        // Only terminate client login when backend explicitly signals session/login invalidation
        // (never log the user out on non-session 401s like wrong LAN Sync PIN).
        if (response.status === 401 && typeof url === 'string' && !url.includes('/api/auth/login') && !url.includes('/api/sync/')) {
            try {
                const clone = response.clone();
                clone.json().then(data => {
                    if (data && (data.requireLogin || data.sessionTerminated || data.accountDisabled)) {
                        handleSessionTermination(Boolean(data.sessionTerminated));
                    }
                }).catch(() => { });
            } catch (e) { }
        }

        return response;
    };

    // ------------------------------------------------------------------------
    // 2. AUTH STATE & UI HELPERS
    // ------------------------------------------------------------------------
    window.currentUser = null;

    window.showLoginModal = function () {
        let overlay = document.getElementById('loginOverlay');
        if (!overlay) {
            injectLoginOverlay();
            overlay = document.getElementById('loginOverlay');
        }
        if (overlay) {
            overlay.style.display = 'flex';
            const userInp = document.getElementById('loginUsername');
            if (userInp) userInp.focus();
        }
    };

    window.hideLoginModal = function () {
        const overlay = document.getElementById('loginOverlay');
        if (overlay) overlay.style.display = 'none';
    };

    window.primeShopLocalCaches = async function () {
        try {
            console.log('🔄 Refreshing available shop data for local viewing...');
            if (typeof initCachedShopSettings === 'function') initCachedShopSettings();
            if (typeof loadMasterData === 'function') await loadMasterData();
            if (typeof loadShopSettings === 'function') await loadShopSettings();
            if (typeof loadCSCServices === 'function') await loadCSCServices();
            if (typeof loadCSCPage === 'function') await loadCSCPage();
            if (typeof loadCustomersPage === 'function') await loadCustomersPage();
            if (typeof loadTransactions === 'function') await loadTransactions(1);
            if (typeof loadBills === 'function') await loadBills();
            if (typeof loadDashboard === 'function') await loadDashboard();
            if (typeof updateAllSidebarBadges === 'function') updateAllSidebarBadges().catch(() => { });
            console.log('✅ Shop data refresh finished. New mutations still require a live server session.');
        } catch (e) {
            console.warn('Cache priming warning:', e.message);
        }
    };

    window.handleLoginSubmit = async function (e) {
        if (e) e.preventDefault();
        const usernameEl = document.getElementById('loginUsername');
        const passwordEl = document.getElementById('loginPassword');
        const errEl = document.getElementById('loginErrorMsg');
        const btn = document.getElementById('loginSubmitBtn');

        const username = usernameEl ? usernameEl.value.trim() : '';
        const password = passwordEl ? passwordEl.value : '';

        if (!username || !password) {
            if (errEl) {
                errEl.innerText = 'Kripya Username aur Password dono daalein';
                errEl.style.display = 'block';
            }
            return;
        }

        if (btn) {
            btn.disabled = true;
            btn.innerText = 'Login Ho Raha Hai...';
        }
        if (errEl) errEl.style.display = 'none';

        try {
            const res = await originalFetch('/api/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, password })
            });
            const data = await res.json();

            if (data.success && data.token) {
                const refreshedProfile = await refreshAgentStaffPermissions(data.token);
                const loginUser = {
                    ...data.user,
                    ...((refreshedProfile && refreshedProfile.user) || {})
                };
                localStorage.setItem('token', data.token);
                localStorage.setItem('user', JSON.stringify(loginUser));
                localStorage.setItem('cm_last_active_user', JSON.stringify(loginUser));
                window.currentUser = loginUser;

                updateUserHeaderUI(loginUser);
                hideLoginModal();

                if (typeof showToast === 'function') {
                    showToast(`Swagat hai, ${loginUser.ShopName || loginUser.OwnerName || loginUser.Username}!`, 'success');
                }

                // Refresh available local views; this does not queue or persist mutations.
                primeShopLocalCaches();
            } else {
                if (errEl) {
                    errEl.innerText = data.error || 'Username ya Password galat hai';
                    errEl.style.display = 'block';
                    errEl.style.background = 'rgba(239, 68, 68, 0.15)';
                    errEl.style.borderColor = '#ef4444';
                    errEl.style.color = '#fca5a5';
                }
            }
        } catch (err) {
            if (errEl) {
                errEl.innerHTML = '⚠️ <b>Main Server (Sanjay Ji ka PC) is unavailable.</b><br><br>A new browser needs the server to be online to log in. Only allowlisted transaction, account, party, budget, and category creates can be queued when server idempotency was previously verified; other changes are not saved offline. If a save request lost its connection, check the server record before trying again.';
                errEl.style.display = 'block';
                errEl.style.background = 'rgba(239, 68, 68, 0.15)';
                errEl.style.borderColor = '#ef4444';
                errEl.style.color = '#fca5a5';
            }
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerText = 'Login Karein 🚀';
            }
        }
    };

    window.handleLogout = async function () {
        if (confirm('Kya aap logout karna chahte hain?')) {
            try {
                await fetch('/api/auth/logout', { method: 'POST' });
            } catch (e) { }
            clearClientAuth(false);
            if (isLocalServerHost() && typeof window.showServerModePickerModal === 'function') {
                window.showServerModePickerModal();
                return;
            }
            showLoginModal();
            const errEl = document.getElementById('loginErrorMsg');
            if (errEl) {
                errEl.innerHTML = '✅ Safalta se logout ho gaya. Naye session ke liye login karein.';
                errEl.style.display = 'block';
                errEl.style.background = 'rgba(16, 185, 129, 0.15)';
                errEl.style.borderColor = '#10b981';
                errEl.style.color = '#34d399';
            }
        }
    };

    window.showServerModePickerModal = function () {
        let ov = document.getElementById('serverModePickerOverlay');
        if (ov) ov.remove();

        ov = document.createElement('div');
        ov.id = 'serverModePickerOverlay';
        ov.style.cssText = 'position:fixed;inset:0;z-index:999999;background:rgba(15,23,42,0.85);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:14px;font-family:"Segoe UI",-apple-system,BlinkMacSystemFont,Roboto,"Helvetica Neue",Arial,sans-serif;';
        ov.innerHTML = `
            <div style="width:100%;max-width:560px;max-height:92vh;display:flex;flex-direction:column;background:#ffffff;color:#0f172a;border-radius:16px;box-shadow:0 24px 64px rgba(0,0,0,0.45);overflow:hidden;">
                <div style="background:linear-gradient(135deg,#1e293b 0%,#2563eb 60%,#7c3aed 100%);color:#fff;padding:14px 20px;flex-shrink:0;">
                    <h3 style="margin:0;font-size:17px;font-weight:800;">🔄 Server Mode Chunein (Switch Server)</h3>
                    <div style="font-size:12px;opacity:0.88;margin-top:2px;">Apna PC Server chalayein, Shared Network se connect karein, ya Agent Login karein</div>
                </div>
                <div style="padding:16px 20px;overflow-y:auto;flex:1;" id="smpBody">
                    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(155px,1fr));gap:10px;margin-bottom:12px;">
                        <button type="button" id="smpOwnPcBtn" style="text-align:left;padding:12px 14px;border-radius:11px;border:2px solid #cbd5e1;background:#f8fafc;cursor:pointer;">
                            <div style="font-size:20px;margin-bottom:4px;">💻</div>
                            <div style="font-size:14px;font-weight:800;color:#0f172a;">Own PC Server</div>
                            <div style="font-size:11.5px;color:#475569;margin-top:2px;">Apna local data (Zero Mix)</div>
                        </button>
                        <button type="button" id="smpSharedPcBtn" style="text-align:left;padding:12px 14px;border-radius:11px;border:2px solid #3b82f6;background:#eff6ff;cursor:pointer;">
                            <div style="font-size:20px;margin-bottom:4px;">🌐</div>
                            <div style="font-size:14px;font-weight:800;color:#1d4ed8;">Shared Network PC</div>
                            <div style="font-size:11.5px;color:#1e40af;margin-top:2px;">Main PC + Agent Login</div>
                        </button>
                        <button type="button" id="smpAgentLoginBtn" style="text-align:left;padding:12px 14px;border-radius:11px;border:2px solid #a855f7;background:#faf5ff;cursor:pointer;">
                            <div style="font-size:20px;margin-bottom:4px;">👤</div>
                            <div style="font-size:14px;font-weight:800;color:#7e22ce;">Agent Login</div>
                            <div style="font-size:11.5px;color:#6b21a8;margin-top:2px;">Staff account — is PC par</div>
                        </button>
                    </div>

                    <div id="smpSharedArea" style="display:none;border-top:1px solid #e2e8f0;padding-top:12px;">
                        <div id="smpStepDiscover">
                            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                                <strong style="font-size:12.5px;">📡 Wi-Fi par Available Main PCs:</strong>
                                <button type="button" id="smpRescanBtn" style="border:1px solid #cbd5e1;background:#f1f5f9;color:#1e293b;border-radius:7px;padding:4px 10px;font-size:11.5px;font-weight:700;cursor:pointer;">🔍 Scan Again</button>
                            </div>
                            <div id="smpMasterList" style="font-size:12.5px;color:#475569;margin-bottom:8px;max-height:170px;overflow-y:auto;">⏳ Scan ho raha hai...</div>
                            <div style="display:flex;gap:8px;align-items:center;margin-top:6px;">
                                <input type="text" id="smpManualUrl" placeholder="Optional: Main PC IP (e.g. http://192.168.10.102:4000)" style="flex:1;padding:8px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:12.5px;" />
                                <button type="button" id="smpManualConnectBtn" style="border:none;background:#2563eb;color:#fff;border-radius:8px;padding:8px 12px;font-size:12.5px;font-weight:700;cursor:pointer;">Connect</button>
                            </div>
                        </div>

                        <div id="smpStepPin" style="display:none;padding:14px;border-radius:10px;background:#f8fafc;border:1px solid #cbd5e1;">
                            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                                <div style="font-size:13px;font-weight:800;color:#0f172a;" id="smpSelectedLabel">🔑 Connect PIN Daalein</div>
                                <button type="button" id="smpBackToDiscover" style="border:none;background:transparent;color:#2563eb;font-size:12px;font-weight:700;cursor:pointer;">← Change PC</button>
                            </div>
                            <input type="text" id="smpPinInput" inputmode="numeric" maxlength="6" placeholder="6-digit PIN (e.g. 123456)" style="width:100%;box-sizing:border-box;padding:10px 12px;border:1.5px solid #94a3b8;border-radius:8px;font-size:16px;font-weight:800;letter-spacing:0.15em;margin-bottom:10px;" />
                            <button type="button" id="smpVerifyPinBtn" style="width:100%;border:none;background:#2563eb;color:#fff;border-radius:8px;padding:10px;font-size:13.5px;font-weight:800;cursor:pointer;">Verify PIN &amp; Continue →</button>
                        </div>

                        <div id="smpStepAgentLogin" style="display:none;padding:14px;border-radius:10px;background:#f0fdf4;border:1px solid #86efac;">
                            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
                                <div style="font-size:13.5px;font-weight:800;color:#166534;">👤 Dukaan &amp; Mitra — Agent Login</div>
                                <button type="button" id="smpBackToPin" style="border:none;background:transparent;color:#15803d;font-size:12px;font-weight:700;cursor:pointer;">← Back</button>
                            </div>
                            <div style="font-size:11.5px;color:#15803d;margin-bottom:10px;">Main PC ke Dukaan &amp; Mitra Prabandhan me bana Agent Username aur Password daalein:</div>
                            <input type="text" id="smpAgentUser" placeholder="Agent Username (e.g. ag1 / shop2)" style="width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid #cbd5e1;border-radius:8px;font-size:13.5px;margin-bottom:8px;" />
                            <input type="password" id="smpAgentPass" placeholder="Agent Password" style="width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid #cbd5e1;border-radius:8px;font-size:13.5px;margin-bottom:10px;" />
                            <button type="button" id="smpAgentSubmitBtn" style="width:100%;border:none;background:#16a34a;color:#fff;border-radius:8px;padding:10px;font-size:13.5px;font-weight:800;cursor:pointer;">🔓 Agent Login Karein &amp; Data Sync Karein</button>
                        </div>

                        <div id="smpStepDirectLogin" style="display:none;padding:14px;border-radius:10px;background:#faf5ff;border:1px solid #d8b4fe;">
                            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
                                <div style="font-size:13.5px;font-weight:800;color:#6b21a8;">👤 Agent Login (is PC par)</div>
                                <button type="button" id="smpBackToDiscover2" style="border:none;background:transparent;color:#7e22ce;font-size:12px;font-weight:700;cursor:pointer;">← Back</button>
                            </div>
                            <div style="font-size:11.5px;color:#6b21a8;margin-bottom:10px;">Staff / Agent ka Username aur Password daalein. Login ke baad aap agent ke permissions ke hisaab se kaam karenge.</div>
                            <input type="text" id="smpDirectUser" placeholder="Agent Username (e.g. test)" autocapitalize="none" style="width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid #cbd5e1;border-radius:8px;font-size:13.5px;margin-bottom:8px;" />
                            <input type="password" id="smpDirectPass" placeholder="Agent Password" style="width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid #cbd5e1;border-radius:8px;font-size:13.5px;margin-bottom:10px;" />
                            <button type="button" id="smpDirectSubmitBtn" style="width:100%;border:none;background:#7c3aed;color:#fff;border-radius:8px;padding:10px;font-size:13.5px;font-weight:800;cursor:pointer;">🔓 Agent Login Karein</button>
                        </div>
                    </div>

                    <div id="smpOwnPcStatus" style="display:none;margin-top:10px;padding:9px 12px;border-radius:8px;background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8;font-size:12.5px;font-weight:700;"></div>
                    <div id="smpErrorMsg" style="display:none;margin-top:10px;padding:9px 12px;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;font-size:12.5px;font-weight:700;"></div>
                </div>
            </div>
        `;
        document.body.appendChild(ov);

        let chosenMasterUrl = '';
        let verifiedPin = '';
        const errBox = document.getElementById('smpErrorMsg');
        const showErr = (m) => { if (errBox) { errBox.textContent = m; errBox.style.display = m ? 'block' : 'none'; } };
        const showStep = (stepName) => {
            document.getElementById('smpStepDiscover').style.display = stepName === 'discover' ? 'block' : 'none';
            document.getElementById('smpStepPin').style.display = stepName === 'pin' ? 'block' : 'none';
            document.getElementById('smpStepAgentLogin').style.display = stepName === 'login' ? 'block' : 'none';
            document.getElementById('smpStepDirectLogin').style.display = stepName === 'direct' ? 'block' : 'none';
        };

        document.getElementById('smpOwnPcBtn').onclick = async () => {
            showErr('');
            const ownBtn = document.getElementById('smpOwnPcBtn');
            const statusEl = document.getElementById('smpOwnPcStatus');
            const setStatus = (msg) => {
                if (!statusEl) return;
                statusEl.textContent = msg || '';
                statusEl.style.display = msg ? 'block' : 'none';
            };
            const restoreBtn = () => {
                if (!ownBtn) return;
                ownBtn.disabled = false;
                if (ownBtn.dataset.prevHtml) ownBtn.innerHTML = ownBtn.dataset.prevHtml;
            };
            if (ownBtn) {
                ownBtn.disabled = true;
                ownBtn.dataset.prevHtml = ownBtn.innerHTML;
                ownBtn.innerHTML = '<div style="font-size:20px;margin-bottom:4px;">⏳</div>'
                    + '<div style="font-size:14px;font-weight:800;color:#0f172a;">Switch ho raha hai...</div>'
                    + '<div style="font-size:11.5px;color:#475569;margin-top:2px;">Local database activate kiya ja raha hai</div>';
            }
            setStatus('⏳ Own PC Server activate ho raha hai... 10-15 second lag sakte hain.');

            const callSwitch = async () => {
                const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
                const timer = ctrl ? setTimeout(() => ctrl.abort(), 30000) : null;
                try {
                    return await originalFetch('/api/sync/switch-own-pc', {
                        method: 'POST',
                        signal: ctrl ? ctrl.signal : undefined
                    });
                } finally {
                    if (timer) clearTimeout(timer);
                }
            };

            try {
                let r = null;
                let j = {};
                try {
                    r = await callSwitch();
                    j = await r.json().catch(() => ({}));
                } catch (netErr) {
                    // Ek baar auto-retry: pehla attempt busy/timeout ho sakta hai.
                    setStatus('⏳ Server busy tha — dobara try kar raha hai...');
                    await new Promise((resolve) => setTimeout(resolve, 1500));
                    r = await callSwitch();
                    j = await r.json().catch(() => ({}));
                }
                if (!r || !r.ok || !j.success) {
                    setStatus('');
                    const detail = (j && j.error) ? j.error : ('HTTP ' + (r ? r.status : 'network'));
                    showErr('Own PC Server switch nahi hua: ' + detail + ' — dobara try karein.');
                    restoreBtn();
                    return;
                }
                setStatus('✅ Own PC Server active! App reload ho raha hai...');
                clearClientAuth(false);
                ov.remove();
                try { sessionStorage.setItem('cmbc_own_pc_switched_at', String(Date.now())); } catch (_) { }
                window.location.hash = '#dashboard';
                window.location.reload();
            } catch (e) {
                setStatus('');
                showErr('Own PC Server switch fail: ' + (e && e.message ? e.message : e));
                restoreBtn();
            }
        };

        const runDiscover = async () => {
            const listEl = document.getElementById('smpMasterList');
            listEl.innerHTML = '⏳ Wi-Fi par Main PC dhoondh raha hai...';
            showErr('');
            try {
                const r = await originalFetch('/api/sync/discover');
                const j = await r.json();
                const masters = Array.isArray(j.masters) ? j.masters : [];
                if (!masters.length) {
                    listEl.innerHTML = '⚠️ Koi Main PC auto-detect nahi hua. Neeche Main PC IP daal kar Connect karein.';
                    return;
                }
                listEl.innerHTML = masters.map(m => `
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;margin-bottom:6px;border-radius:9px;border:1.5px solid #86efac;background:#f0fdf4;">
                        <div>
                            <div style="font-weight:800;font-size:13.5px;color:#0f172a;">👑 ${escHtml(m.shopName)} <span style="font-size:11.5px;color:#64748b;">(${escHtml(m.pcName)})</span></div>
                            <div style="font-size:11px;font-family:monospace;color:#059669;">${escHtml(m.url)}</div>
                        </div>
                        <button type="button" class="smp-pick-master" data-url="${escHtml(m.url)}" data-label="${escHtml(m.shopName)}" style="border:none;background:#16a34a;color:#fff;border-radius:7px;padding:7px 14px;font-size:12.5px;font-weight:800;cursor:pointer;">🔗 Connect</button>
                    </div>
                `).join('');
                listEl.querySelectorAll('.smp-pick-master').forEach(b => {
                    b.onclick = () => {
                        chosenMasterUrl = b.dataset.url;
                        showErr('');
                        document.getElementById('smpSelectedLabel').textContent = `🔑 "${b.dataset.label}" — 6-digit Connect PIN`;
                        showStep('pin');
                        document.getElementById('smpPinInput').focus();
                    };
                });
            } catch (e) {
                listEl.innerHTML = '❌ Scan error: ' + escHtml(e.message);
            }
        };

        document.getElementById('smpSharedPcBtn').onclick = () => {
            document.getElementById('smpSharedArea').style.display = 'block';
            showStep('discover');
            runDiscover();
        };
        document.getElementById('smpRescanBtn').onclick = runDiscover;
        document.getElementById('smpBackToDiscover').onclick = () => { showErr(''); showStep('discover'); };
        document.getElementById('smpBackToPin').onclick = () => { showErr(''); showStep('pin'); };

        // Third option: Agent Login directly on this PC (no LAN discovery / PIN needed).
        document.getElementById('smpAgentLoginBtn').onclick = () => {
            showErr('');
            document.getElementById('smpSharedArea').style.display = 'block';
            showStep('direct');
            setTimeout(() => {
                const el = document.getElementById('smpDirectUser');
                if (el) el.focus();
            }, 50);
        };
        document.getElementById('smpBackToDiscover2').onclick = () => { showErr(''); showStep('discover'); };
        document.getElementById('smpDirectSubmitBtn').onclick = async () => {
            const usernameEl = document.getElementById('smpDirectUser');
            const passwordEl = document.getElementById('smpDirectPass');
            const username = usernameEl ? usernameEl.value.trim() : '';
            const password = passwordEl ? passwordEl.value : '';
            if (!username || !password) return showErr('Agent Username aur Password dono daalein.');
            showErr('');
            const btn = document.getElementById('smpDirectSubmitBtn');
            const oldText = btn ? btn.textContent : '🔓 Agent Login Karein';
            if (btn) { btn.disabled = true; btn.textContent = '⏳ Login ho raha hai...'; }
            try {
                const r = await originalFetch('/api/auth/login', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ username, password })
                });
                const j = await r.json().catch(() => ({}));
                if (!r.ok || !j.success || !j.token) {
                    showErr(j.error || ('Agent Login fail (HTTP ' + r.status + ')'));
                    return;
                }
                localStorage.setItem('token', j.token);
                localStorage.setItem('user', JSON.stringify(j.user || {}));
                localStorage.setItem('cm_last_active_user', JSON.stringify(j.user || {}));
                window.currentUser = j.user;
                if (ov && ov.parentNode) ov.remove();
                try { window.location.hash = '#dashboard'; } catch (_) { }
                // Agent session token localStorage me hai — logout tak yahi user rahega.
                window.location.reload();
            } catch (e) {
                showErr('Login error: ' + e.message);
            } finally {
                if (btn) { btn.disabled = false; btn.textContent = oldText; }
            }
        };
        document.getElementById('smpManualConnectBtn').onclick = () => {
            const u = document.getElementById('smpManualUrl').value.trim();
            if (!u) return showErr('Main PC IP daalein (e.g. http://192.168.10.102:4000)');
            chosenMasterUrl = /^https?:\/\//i.test(u) ? u.replace(/\/+$/, '') : ('http://' + u.replace(/\/+$/, ''));
            showErr('');
            document.getElementById('smpSelectedLabel').textContent = `🔑 "${chosenMasterUrl}" — 6-digit Connect PIN`;
            showStep('pin');
            document.getElementById('smpPinInput').focus();
        };

        document.getElementById('smpVerifyPinBtn').onclick = async () => {
            const pin = document.getElementById('smpPinInput').value.trim();
            if (!/^\d{6}$/.test(pin)) return showErr('Sahi 6-digit numeric PIN daalein (e.g. 123456)');
            showErr('');
            const btn = document.getElementById('smpVerifyPinBtn');
            btn.disabled = true;
            btn.textContent = '⏳ PIN Check ho raha hai...';
            try {
                const r = await originalFetch(`${chosenMasterUrl}/api/sync/pair`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ pin })
                });
                const j = await r.json();
                if (!r.ok || !j.success) return showErr(j.error || 'Galat 6-digit PIN!');
                verifiedPin = pin;
                showStep('login');
                document.getElementById('smpAgentUser').focus();
            } catch (e) {
                showErr('Main PC se PIN verify nahi ho saka: ' + e.message);
            } finally {
                btn.disabled = false;
                btn.textContent = 'Verify PIN & Continue →';
            }
        };

        document.getElementById('smpAgentSubmitBtn').onclick = async () => {
            const username = document.getElementById('smpAgentUser').value.trim();
            const password = document.getElementById('smpAgentPass').value;
            if (!username || !password) return showErr('Dukaan & Mitra ka Agent Username aur Password dono daalein.');
            showErr('');
            const btn = document.getElementById('smpAgentSubmitBtn');
            btn.disabled = true;
            btn.textContent = '⏳ Verify & Sync ho raha hai...';
            try {
                const r = await originalFetch('/api/sync/agent-login', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ pin: verifiedPin, masterUrl: chosenMasterUrl, username, password })
                });
                const j = await r.json();
                if (!r.ok || !j.success || !j.token) {
                    showErr(j.error || 'Agent Login fail ho gaya');
                    return;
                }
                localStorage.setItem('token', j.token);
                localStorage.setItem('user', JSON.stringify(j.user));
                localStorage.setItem('cm_last_active_user', JSON.stringify(j.user));
                window.currentUser = j.user;
                ov.remove();
                window.location.hash = '#dashboard';
                window.location.reload();
            } catch (e) {
                showErr('Login error: ' + e.message);
            } finally {
                btn.disabled = false;
                btn.textContent = '🔓 Agent Login Karein & Data Sync Karein';
            }
        };
    };

    // ------------------------------------------------------------------------
    // Staff / LAN-Agent per-page permissions.
    // Admin (Settings -> Dukaan & Mitra) har Staff ke liye tick karta hai ki
    // kaun-kaunse sidebar sections khulenge. Non-granted sections dikhte hain
    // par gray + lock + non-clickable hote hain, aur direct page open bhi band.
    // ------------------------------------------------------------------------
    const CM_PAGE_KEYS = [
        'dashboard', 'bc', 'transactions', 'accounts', 'parties', 'customers',
        'billing', 'khatabook', 'documents', 'csc', 'billpayments', 'ucl', 'ucl-report',
        'pac', 'tolls', 'budgets', 'bills', 'reports', 'categories',
        'recyclebin', 'history', 'online-requests', 'settings'
    ];
    const CM_PAGE_LABELS = {
        dashboard: 'Dashboard',
        bc: 'BC Counter (CSP)',
        transactions: 'Transactions (Cashbook)',
        accounts: 'Accounts',
        parties: 'Parties',
        customers: 'Customers',
        billing: 'Billing / Invoices',
        khatabook: 'Khatabook',
        documents: 'Documents',
        csc: 'CSC Services',
        billpayments: 'Bill Payments',
        ucl: 'UCL',
        'ucl-report': 'UCL Report',
        pac: 'PAC',
        tolls: 'Tolls',
        budgets: 'Budgets',
        bills: 'Bills',
        reports: 'Reports',
        categories: 'Categories',
        recyclebin: 'Recycle Bin',
        history: 'Activity History',
        'online-requests': 'Online Requests',
        settings: 'Settings'
    };

    // Auto-discover any new sidebar nav-<key> pages added in index.html
    // so new services automatically appear in Dukaan & Mitra permissions.
    function cmSyncDynamicSidebarPages() {
        try {
            document.querySelectorAll('.nav-menu .nav-item[id^="nav-"]').forEach((el) => {
                const key = String(el.id || '').replace(/^nav-/, '').trim().toLowerCase();
                if (!key || CM_PAGE_KEYS.includes(key)) return;
                const span = el.querySelector('span:not(.nav-badge):not(.nav-lock-icon)');
                const label = (span ? span.textContent : el.textContent || key).trim().slice(0, 40) || key;
                const settingsIdx = CM_PAGE_KEYS.indexOf('settings');
                if (settingsIdx >= 0) CM_PAGE_KEYS.splice(settingsIdx, 0, key);
                else CM_PAGE_KEYS.push(key);
                CM_PAGE_LABELS[key] = label;
            });
        } catch (_) { }
    }
    const CM_DEFAULT_STAFF_PERMISSIONS = CM_PAGE_KEYS.slice();

    function cmNormalizePermissions(input) {
        if (input === null || input === undefined) return null;
        let raw = input;
        if (typeof raw === 'string') {
            const s = raw.trim();
            if (!s) return [];
            try { raw = JSON.parse(s); } catch (_) { return []; }
        }
        if (!Array.isArray(raw)) return [];
        const seen = new Set();
        const out = [];
        raw.forEach((v) => {
            const key = String(v || '').trim().toLowerCase();
            if (CM_PAGE_KEYS.includes(key) && !seen.has(key)) {
                seen.add(key);
                out.push(key);
            }
        });
        return out;
    }

    function cmResolveStaffPermissions(user) {
        if (!user || (user.Role || user.role) !== 'Staff') return CM_PAGE_KEYS.slice();
        const permissions = user.Permissions !== null && user.Permissions !== undefined
            ? user.Permissions
            : user.permissions;
        if (permissions !== undefined) {
            const norm = cmNormalizePermissions(permissions);
            if (norm !== null) return norm;
        }
        // Legacy account / old server: allow all sidebar pages until permissions are set.
        return CM_DEFAULT_STAFF_PERMISSIONS.slice();
    }

    function cmPermissionPageKey(page) {
        return (page === 'database' || page === 'extension') ? 'settings' : page;
    }

    window.getStaffPermissions = function () {
        return cmResolveStaffPermissions(window.currentUser);
    };

    window.isStaffPageAllowed = function (page) {
        if (!window.currentUser || (window.currentUser.Role || window.currentUser.role) !== 'Staff') return true;
        return window.getStaffPermissions().includes(cmPermissionPageKey(page));
    };

    function showStaffAccessDenied(page) {
        const key = cmPermissionPageKey(page);
        const label = CM_PAGE_LABELS[key] || key || 'Yeh section';
        if (typeof showToast === 'function') {
            showToast(`🔒 ${label} ki permission nahi hai. Kripya Admin (Shop Owner) se sampark karein.`, 'warning', 'Access Restricted');
        } else {
            console.warn('[Staff Permissions] denied:', key);
        }
    }

    function showStaffLockedNotice() {
        try {
            const main = document.getElementById('mainContent');
            if (!main) return;
            document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
            let box = document.getElementById('cm-staff-locked');
            if (!box) {
                box = document.createElement('div');
                box.id = 'cm-staff-locked';
                box.className = 'page';
                box.innerHTML = `
                    <div style="max-width:520px;margin:8vh auto 0;background:var(--bg-card,#ffffff);border:1.5px solid var(--border,#e2e8f0);border-radius:16px;padding:34px 26px;text-align:center;box-shadow:0 10px 30px rgba(0,0,0,0.10);">
                        <div style="font-size:44px;line-height:1;">🔒</div>
                        <h2 style="margin:14px 0 8px;font-size:19px;font-weight:800;color:var(--text-primary,#0f172a);">Access Restricted</h2>
                        <p style="margin:0;font-size:13.5px;line-height:1.6;color:var(--text-muted,#475569);">
                            Is Staff / Agent account par abhi koi section allowed nahi hai.<br>
                            Admin (Shop Owner) <b>Settings → Dukaan &amp; Mitra</b> me permissions set karein.
                        </p>
                    </div>`;
                main.appendChild(box);
            }
            box.classList.add('active');
            document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
        } catch (_) { }
    }

    function hideStaffLockedNotice() {
        try {
            const box = document.getElementById('cm-staff-locked');
            if (box) box.remove();
        } catch (_) { }
    }

    function applyStaffSidebarLock(user) {
        cmSyncDynamicSidebarPages();
        const isStaff = Boolean(user && (user.Role || user.role) === 'Staff');
        const allowed = isStaff ? new Set(cmResolveStaffPermissions(user)) : null;
        try {
            document.querySelectorAll('.nav-menu .nav-item').forEach((el) => {
                if (!el.dataset.cmLockSaved) {
                    el.dataset.cmLockSaved = '1';
                    el.dataset.cmPrevHref = el.getAttribute('href') || '';
                    el.dataset.cmPrevOnclick = el.getAttribute('onclick') || '';
                }
                const key = String(el.id || '').replace(/^nav-/, '');
                const isAllowed = !isStaff || Boolean(key && allowed.has(key));
                if (!isAllowed) {
                    el.classList.add('nav-locked');
                    el.style.pointerEvents = 'none';
                    el.style.opacity = '0.45';
                    el.style.cursor = 'not-allowed';
                    el.style.filter = 'grayscale(1)';
                    el.setAttribute('aria-disabled', 'true');
                    el.setAttribute('tabindex', '-1');
                    el.removeAttribute('href');
                    el.setAttribute('onclick', 'return false;');
                    if (!el.querySelector('.nav-lock-icon')) {
                        const lock = document.createElement('span');
                        lock.className = 'nav-lock-icon';
                        lock.textContent = '🔒';
                        lock.style.cssText = 'margin-left:auto;font-size:11px;opacity:0.9;';
                        el.appendChild(lock);
                    }
                } else {
                    el.classList.remove('nav-locked');
                    el.style.pointerEvents = '';
                    el.style.opacity = '';
                    el.style.cursor = '';
                    el.style.filter = '';
                    el.removeAttribute('aria-disabled');
                    el.removeAttribute('tabindex');
                    if ('cmPrevHref' in el.dataset) el.setAttribute('href', el.dataset.cmPrevHref);
                    if ('cmPrevOnclick' in el.dataset) el.setAttribute('onclick', el.dataset.cmPrevOnclick);
                    const lock = el.querySelector('.nav-lock-icon');
                    if (lock) lock.remove();
                }
            });

            if (!isStaff) {
                hideStaffLockedNotice();
                return;
            }
            if (allowed.size === 0) {
                showStaffLockedNotice();
                return;
            }
            hideStaffLockedNotice();

            // Agar current page allowed nahi hai to pehla allowed page kholo.
            const activeEl = document.querySelector('.page.active');
            const activeKey = (activeEl && activeEl.id && activeEl.id !== 'cm-staff-locked')
                ? activeEl.id.replace(/^page-/, '')
                : '';
            const hashKey = (window.location.hash || '').replace(/^#/, '');
            const candidate = activeKey || hashKey;
            if (!candidate || !allowed.has(cmPermissionPageKey(candidate))) {
                const first = CM_PAGE_KEYS.find(k => allowed.has(k));
                if (first && typeof window.showPage === 'function') {
                    setTimeout(() => {
                        try {
                            const cur = document.querySelector('.page.active');
                            const curKey = (cur && cur.id && cur.id !== 'cm-staff-locked')
                                ? cur.id.replace(/^page-/, '')
                                : '';
                            if (!curKey || !allowed.has(cmPermissionPageKey(curKey))) {
                                window.showPage(first, document.getElementById(`nav-${first}`));
                            }
                        } catch (_) { }
                    }, 30);
                }
            }
        } catch (_) { }
    }

    // ------------------------------------------------------------------------
    // Staff Permissions modal (SuperAdmin -> Settings -> Dukaan & Mitra)
    // ------------------------------------------------------------------------
    function renderStaffPermissionCheckboxes(selected) {
        const grid = document.getElementById('permsCheckboxGrid');
        if (!grid) return;
        const set = new Set(selected || []);
        grid.innerHTML = (cmSyncDynamicSidebarPages(), CM_PAGE_KEYS).map(k => `
            <label style="display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--border,#e2e8f0);border-radius:8px;background:var(--bg-secondary,#f8fafc);font-size:12.5px;font-weight:700;color:var(--text-primary,#0f172a);cursor:pointer;">
                <input type="checkbox" class="perms-cb" data-page-key="${k}" ${set.has(k) ? 'checked' : ''} style="width:16px;height:16px;accent-color:#7c3aed;cursor:pointer;">
                <span>${CM_PAGE_LABELS[k] || k}</span>
            </label>
        `).join('');
    }

    window.staffPermsSelectAll = function (checked) {
        document.querySelectorAll('#permsCheckboxGrid .perms-cb').forEach(cb => { cb.checked = Boolean(checked); });
    };

    function injectStaffPermissionsModal() {
        if (document.getElementById('modal-staff-perms')) return;
        const m = document.createElement('div');
        m.id = 'modal-staff-perms';
        m.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(15,23,42,0.75);backdrop-filter:blur(6px);display:none;align-items:center;justify-content:center;padding:20px;';
        m.innerHTML = `
            <div style="background:var(--bg-card,#ffffff);color:var(--text-primary,#0f172a);border:1.5px solid var(--border,#cbd5e1);border-radius:14px;width:min(96vw,820px);max-height:92vh;display:flex;flex-direction:column;box-shadow:0 20px 50px rgba(0,0,0,0.3);overflow:hidden;">
                <div style="padding:16px 22px;border-bottom:1.5px solid var(--border,#e2e8f0);display:flex;justify-content:space-between;align-items:center;background:var(--bg-secondary,#f8fafc);flex-shrink:0;">
                    <div>
                        <h3 style="margin:0;font-size:16px;font-weight:800;">🔐 Staff Permissions</h3>
                        <div id="permsStaffName" style="font-size:11.5px;color:var(--text-muted,#64748b);font-weight:700;margin-top:3px;"></div>
                    </div>
                    <button type="button" onclick="closeStaffPermissionsModal()" style="background:none;border:none;color:var(--text-muted,#64748b);font-size:24px;cursor:pointer;line-height:1;">&times;</button>
                </div>
                <form onsubmit="submitStaffPermissions(event)" style="display:flex;flex-direction:column;min-height:0;flex:1;">
                    <div style="padding:18px 22px;overflow-y:auto;flex:1;min-height:0;">
                        <input type="hidden" id="permsStaffId">
                        <p style="margin:0 0 12px;font-size:12.5px;line-height:1.5;color:var(--text-muted,#475569);">Jo sections tick karenge wahi is agent ke browser me khulenge. Baaki sidebar me dikhenge par gray + 🔒 lock rahenge.</p>
                        <div id="permsCheckboxGrid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:8px;"></div>
                        <div style="display:flex;gap:8px;margin-top:14px;">
                            <button type="button" onclick="staffPermsSelectAll(true)" style="background:#ecfdf5;color:#047857;border:1.5px solid #a7f3d0;border-radius:7px;padding:7px 12px;font-size:11.5px;font-weight:800;cursor:pointer;">✅ Select All</button>
                            <button type="button" onclick="staffPermsSelectAll(false)" style="background:#fef2f2;color:#b91c1c;border:1.5px solid #fecaca;border-radius:7px;padding:7px 12px;font-size:11.5px;font-weight:800;cursor:pointer;">⬜ Clear All</button>
                        </div>
                    </div>
                    <div style="display:flex;gap:10px;justify-content:flex-end;border-top:1.5px solid var(--border,#e2e8f0);padding:14px 22px;background:var(--bg-card,#ffffff);flex-shrink:0;">
                        <button type="button" onclick="closeStaffPermissionsModal()" style="background:var(--bg-secondary,#e2e8f0);color:var(--text-primary,#334155);border:1px solid var(--border,#cbd5e1);border-radius:8px;padding:10px 16px;font-weight:700;cursor:pointer;">Cancel</button>
                        <button type="submit" id="saveStaffPermsBtn" style="background:#7c3aed;color:#ffffff;border:none;border-radius:8px;padding:10px 20px;font-weight:800;cursor:pointer;box-shadow:0 2px 6px rgba(124,58,237,0.3);">Save Permissions 💾</button>
                    </div>
                </form>
            </div>
        `;
        document.body.appendChild(m);
    }

    window.openStaffPermissionsModal = function (userId) {
        const u = (window.allTenantUsers || []).find(item => Number(item.UserID) === Number(userId));
        if (!u) { alert('Staff ki jaankari nahi mili'); return; }
        if (u.Role !== 'Staff') { alert('Permissions sirf Staff / Agent accounts ke liye hain.'); return; }
        let m = document.getElementById('modal-staff-perms');
        if (!m) { injectStaffPermissionsModal(); m = document.getElementById('modal-staff-perms'); }
        const nameEl = document.getElementById('permsStaffName');
        if (nameEl) nameEl.textContent = `${u.OwnerName || 'Staff'} (@${u.Username || ''}) • Staff #${u.UserID}`;
        document.getElementById('permsStaffId').value = u.UserID;
        const norm = cmNormalizePermissions(u.PermissionsJson);
        renderStaffPermissionCheckboxes(norm === null ? CM_DEFAULT_STAFF_PERMISSIONS : norm);
        if (m) m.style.display = 'flex';
    };

    window.closeStaffPermissionsModal = function () {
        const m = document.getElementById('modal-staff-perms');
        if (m) m.style.display = 'none';
    };

    window.submitStaffPermissions = async function (e) {
        if (e) e.preventDefault();
        const id = document.getElementById('permsStaffId').value;
        const permissions = Array.from(document.querySelectorAll('#permsCheckboxGrid .perms-cb'))
            .filter(cb => cb.checked)
            .map(cb => cb.getAttribute('data-page-key'));
        const btn = document.getElementById('saveStaffPermsBtn');
        const oldText = btn ? btn.textContent : 'Save Permissions 💾';
        if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }
        try {
            const res = await fetch(`/api/admin/users/${id}/permissions`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ permissions })
            });
            const data = await res.json();
            if (data.success) {
                if (typeof showToast === 'function') showToast(data.message || 'Permissions update ho gayi!', 'success');
                else alert('Permissions update ho gayi!');
                window.closeStaffPermissionsModal();
                if (typeof loadTenantShops === 'function') loadTenantShops();
            } else {
                alert(data.error || 'Permissions save nahi hui');
            }
        } catch (err) {
            alert(err.message);
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = oldText; }
        }
    };

    window.showStaffLockedNotice = showStaffLockedNotice;
    window.showStaffAccessDenied = showStaffAccessDenied;
    window.applyStaffSidebarLock = applyStaffSidebarLock;

    function updateUserHeaderUI(user) {
        if (!user) return;
        const shopEl = document.getElementById('activeShopName');
        const userEl = document.getElementById('activeUserName');
        const pill = document.getElementById('userShopPill');
        const logoutBtn = document.getElementById('logoutBtn');
        const isStaff = user.Role === 'Staff';

        document.body.classList.toggle('role-staff', isStaff);

        if (shopEl) shopEl.innerText = user.ShopName || 'Meri Dukaan';
        if (userEl) {
            const actorDisplay = user.ActorName || user.OwnerName || user.Username || 'Admin';
            userEl.innerText = isStaff
                ? `${actorDisplay} (Staff • Shared Shop)`
                : `${actorDisplay} (${user.Role || 'Admin'})`;
        }
        if (logoutBtn) {
            // Logout option sabhi roles ke liye visible rahe (SuperAdmin bhi).
            // Logout ke baad user Own PC / Shared Network / Agent Login choose kar sakta hai.
            logoutBtn.style.display = 'flex';
        }
        if (pill) {
            pill.style.display = 'block';
            if (window.lucide && typeof window.lucide.createIcons === 'function') {
                try { window.lucide.createIcons(); } catch (e) { }
            }
        }

        // SuperAdmin specific UI buttons (Shops/Staff management tab in Settings)
        // Note: #btn-tab-errors & #btn-tab-fleet are Master/Developer-PC only (controlled by syncFleetTabVisibility)
        const tenantTabBtn = document.getElementById('btn-tab-tenants');
        if (tenantTabBtn) {
            tenantTabBtn.style.display = (user.Role === 'SuperAdmin') ? 'flex' : 'none';
        }

        // Staff / LAN-Agent: sidebar ke saare options lock kar do (gray + 🔒, non-clickable)
        applyStaffSidebarLock(user);
    }

    // ------------------------------------------------------------------------
    // 3. INJECT LOGIN OVERLAY HTML
    // ------------------------------------------------------------------------
    function injectLoginOverlay() {
        if (document.getElementById('loginOverlay')) return;

        const isLocal = ['localhost', '127.0.0.1'].includes(window.location.hostname);
        const hasToken = !!localStorage.getItem('token');
        const initialDisplay = (!isLocal && !hasToken) ? 'flex' : 'none';

        const overlay = document.createElement('div');
        overlay.id = 'loginOverlay';
        overlay.style.cssText = `
            position: fixed; inset: 0; z-index: 99999;
            background: rgba(15, 23, 42, 0.95); backdrop-filter: blur(8px);
            display: ${initialDisplay}; align-items: center; justify-content: center; padding: 20px;
        `;

        overlay.innerHTML = `
            <div style="background: #1e293b; border: 1px solid rgba(255,255,255,0.12); border-radius: 16px; width: 100%; max-width: 420px; box-shadow: 0 25px 50px -12px rgba(0,0,0,0.5); overflow: hidden;">
                <div style="background: linear-gradient(135deg, #059669, #0284c7); padding: 24px; text-align: center; color: white;">
                    <div style="display: inline-flex; align-items: center; justify-content: center; width: 56px; height: 56px; background: rgba(255,255,255,0.2); border-radius: 50%; margin-bottom: 12px;">
                        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m2 7 4.41-4.41A2 2 0 0 1 7.83 2h8.34a2 2 0 0 1 1.42.59L22 7"/><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><path d="M15 22v-4a2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2v4"/><path d="M2 7h20"/></svg>
                    </div>
                    <h2 style="margin: 0; font-size: 20px; font-weight: 800; letter-spacing: -0.5px;">Cash Management & BC</h2>
                    <p style="margin: 6px 0 0; font-size: 13px; opacity: 0.9;">Apni Dukaan / CSP Login Karein</p>
                </div>

                <form id="loginForm" onsubmit="handleLoginSubmit(event)" style="padding: 24px;">
                    <div id="loginErrorMsg" style="display: none; background: rgba(239, 68, 68, 0.15); border: 1px solid #ef4444; color: #fca5a5; padding: 10px 14px; border-radius: 8px; font-size: 13px; margin-bottom: 16px;"></div>

                    <div style="margin-bottom: 16px;">
                        <label style="display: block; font-size: 12px; font-weight: 600; color: #94a3b8; margin-bottom: 6px; text-transform: uppercase;">Username (यूज़रनेम)</label>
                        <input type="text" id="loginUsername" placeholder="e.g. admin ya dukan username" autocomplete="username" required style="width: 100%; box-sizing: border-box; background: #0f172a; border: 1px solid rgba(255,255,255,0.15); border-radius: 8px; padding: 12px 14px; color: white; font-size: 14px; outline: none;">
                    </div>

                    <div style="margin-bottom: 20px;">
                        <label style="display: block; font-size: 12px; font-weight: 600; color: #94a3b8; margin-bottom: 6px; text-transform: uppercase;">Password (पासवर्ड)</label>
                        <input type="password" id="loginPassword" placeholder="••••••••" autocomplete="current-password" required style="width: 100%; box-sizing: border-box; background: #0f172a; border: 1px solid rgba(255,255,255,0.15); border-radius: 8px; padding: 12px 14px; color: white; font-size: 14px; outline: none;">
                    </div>

                    <button type="submit" id="loginSubmitBtn" style="width: 100%; background: linear-gradient(135deg, #10b981, #059669); color: white; border: none; border-radius: 8px; padding: 12px; font-size: 15px; font-weight: 700; cursor: pointer; box-shadow: 0 4px 14px rgba(16, 185, 129, 0.35);">
                        Login Karein 🚀
                    </button>

                    ${isLocal ? `
                    <div style="margin-top: 14px; text-align: center;">
                        <button type="button" onclick="autoLoginLocalAdmin()" style="background: none; border: none; color: #38bdf8; font-size: 12px; text-decoration: underline; cursor: pointer;">
                            ⚡ Localhost Super Admin Direct Login
                        </button>
                    </div>
                    ` : ''}

                    <div style="margin-top: 18px; border-top: 1px solid rgba(255,255,255,0.08); padding-top: 14px; text-align: center; font-size: 11px; color: #64748b;">
                        Surakshit Local Server Hub • 100% Isolated Shop Data
                    </div>
                </form>
            </div>
        `;

        document.body.appendChild(overlay);
    }

    window.autoLoginLocalAdmin = async function () {
        const u = document.getElementById('loginUsername');
        const p = document.getElementById('loginPassword');
        if (u) u.value = 'admin';
        if (p) p.value = 'admin';
        await handleLoginSubmit();
    };

    // ------------------------------------------------------------------------
    // 4. CHECK AUTH STATE ON STARTUP (LOCAL NO-LOGIN & SAME WI-FI / LAN)
    // ------------------------------------------------------------------------
    async function checkAuthSession() {
        try {
            injectLoginOverlay();
            const isLocal = isLocalServerHost();
            const token = localStorage.getItem('token');

            // Main PC (localhost / 127.0.0.1) NEVER requires login — load real SuperAdmin profile directly!
            if (isLocal) {
                hideLoginModal();
                try {
                    const headers = token ? { 'Authorization': `Bearer ${token}` } : {};
                    const refreshed = await refreshAgentStaffPermissions(token);
                    if (refreshed && refreshed.accountDisabled) {
                        forceDisabledStaffLogout('⚠️ <b>Account Disabled:</b> Aapka Staff account Admin dwara disable kar diya gaya hai.');
                        return;
                    }
                    if (refreshed && refreshed.refreshed && window.currentUser) {
                        const freshUser = { ...window.currentUser, ...refreshed.user };
                        window.currentUser = freshUser;
                        localStorage.setItem('user', JSON.stringify(freshUser));
                        localStorage.setItem('cm_last_active_user', JSON.stringify(freshUser));
                        applyStaffSidebarLock(freshUser);
                    }
                    let res = await originalFetch('/api/auth/me', { method: 'GET', headers });
                    if (res.status === 401 && token) {
                        clearClientAuth(true);
                        res = await originalFetch('/api/auth/me', { method: 'GET' });
                    }
                    if (res.ok) {
                        const data = await res.json();
                        if (data.success && data.user) {
                            window.currentUser = data.user;
                            localStorage.setItem('user', JSON.stringify(data.user));
                            updateUserHeaderUI(data.user);
                            if (typeof loadMasterData === 'function') await loadMasterData();
                            if (typeof loadDashboard === 'function') await loadDashboard();
                            return;
                        }
                    }
                } catch (localErr) {
                    console.warn('⚠️ Local /auth/me check notice:', localErr.message);
                }

                const fallbackUser = { UserID: 1, ActualUserID: 1, ShopName: 'My CSC & BC Center', OwnerName: 'Admin', ActorName: 'Admin', Role: 'SuperAdmin', IsStaff: false };
                window.currentUser = window.currentUser || fallbackUser;
                updateUserHeaderUI(window.currentUser);
                if (typeof loadMasterData === 'function') loadMasterData();
                if (typeof loadDashboard === 'function') loadDashboard();
                return;
            }

            // Other connected PCs on same Wi-Fi without token must log in to their Staff or Shop account
            if (!token) {
                showLoginModal();
                return;
            }

            try {
                const refreshed = await refreshAgentStaffPermissions(token);
                if (refreshed && refreshed.accountDisabled) {
                    forceDisabledStaffLogout('⚠️ <b>Account Disabled:</b> Aapka Staff account Admin dwara disable kar diya gaya hai.');
                    return;
                }
                if (refreshed && refreshed.refreshed && window.currentUser) {
                    window.currentUser.Permissions = refreshed.user.Permissions;
                    window.currentUser.permissions = refreshed.user.Permissions;
                    // Sidebar ko turant nayi permissions ke hisaab se re-lock karein taaki
                    // agent ko update permissions bina page reload mile (agar /api/auth/me fail ho jaye to bhi).
                    applyStaffSidebarLock(window.currentUser);
                }
                const res = await originalFetch('/api/auth/me', {
                    method: 'GET',
                    headers: { 'Authorization': `Bearer ${token}` }
                });

                if (res.ok) {
                    const data = await res.json();
                    if (data.success && data.user) {
                        window.currentUser = data.user;
                        localStorage.setItem('user', JSON.stringify(data.user));
                        updateUserHeaderUI(data.user);
                        hideLoginModal();
                        if (typeof loadMasterData === 'function') await loadMasterData();
                        if (typeof loadDashboard === 'function') await loadDashboard();
                        return;
                    }
                }

                if (res.status === 401) {
                    handleSessionTermination(false);
                    return;
                }
            } catch (netErr) {
                console.warn('⚠️ Server unreachable:', netErr.message);
                // लॉगिन मोडल न दिखायें — सेफ्टी नेट नीचे कैश से लॉक लगायेगा।
            }
        } catch (e) {
            console.warn('Auth check error:', e.message);
        }

        // 🛡️ सेफ्टी नेट: अगर window.currentUser सेट है (localStorage से) और Staff है,
        // तो भले ही सर्वर अनरिचेबल हो, साइडबार लॉक लागू हो।
        try {
            if (window.currentUser && window.currentUser.Role === 'Staff') {
                applyStaffSidebarLock(window.currentUser);
            }
        } catch (_) { }
    }

    // Purge ONLY legacy PWA Service Workers/Caches — preserve Offline Splash Guard (/sw.js)
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.getRegistrations().then(function (registrations) {
            for (let registration of registrations) {
                const scriptUrl = (registration.active && registration.active.scriptURL) || '';
                if (!scriptUrl.endsWith('/sw.js')) {
                    registration.unregister();
                    console.log('🧹 [ServiceWorker] Unregistered legacy PWA Service Worker');
                }
            }
        });
    }
    if ('caches' in window) {
        caches.keys().then(function (names) {
            for (let name of names) {
                if (!String(name).startsWith('cmbc-offline-splash')) {
                    caches.delete(name);
                }
            }
        });
    }

    document.addEventListener('DOMContentLoaded', checkAuthSession);

    // ------------------------------------------------------------------------
    // 5. SUPERADMIN SHOPS / MITRA MANAGEMENT
    // ------------------------------------------------------------------------
    window.loadTenantShops = async function () {
        const listEl = document.getElementById('tenantsListTableBody');
        if (!listEl) return;

        listEl.innerHTML = '<tr><td colspan="7" style="text-align: center; padding: 20px; color: #94a3b8;">Dukaan list load ho rahi hai...</td></tr>';

        try {
            const res = await fetch('/api/admin/users');
            const data = await res.json();

            const users = data.data || data.users;
            if (!data.success || !users) {
                listEl.innerHTML = `<tr><td colspan="7" style="color: #ef4444; text-align: center;">Error: ${escHtml(data.error || 'Shops load nahi ho payi')}</td></tr>`;
                return;
            }
            if (users.length === 0) {
                listEl.innerHTML = '<tr><td colspan="7" style="text-align: center; color: #94a3b8;">Abhi koi doosri dukan nahi bani hai. "+ Nayi Dukaan Jodein" button dabayein.</td></tr>';
                return;
            }

            window.allTenantUsers = users;

            listEl.innerHTML = users.map(u => `
                <tr style="border-bottom: 1.5px solid var(--border, #cbd5e1); transition: background 0.15s ease;" onmouseover="this.style.background='var(--bg-card-hover, #f8fafc)'" onmouseout="this.style.background='transparent'">
                    <td style="padding: 14px 16px; vertical-align: middle;">
                        <span style="background: rgba(2, 132, 199, 0.12); color: #0284c7; padding: 5px 10px; border-radius: 6px; font-size: 13px; font-weight: 800; display: inline-block;">#${Number(u.UserID)}</span>
                    </td>
                    <td style="padding: 14px 16px; vertical-align: middle;">
                        <div style="font-weight: 800; font-size: 14.5px; color: var(--text-primary, #0f172a); line-height: 1.3; display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                            <span>${escHtml(u.ShopName || 'N/A')}</span>
                            ${u.Role === 'Staff'
                                ? `<span style="background: rgba(16,185,129,0.14); color: #059669; border: 1px solid rgba(16,185,129,0.35); padding: 2px 7px; border-radius: 5px; font-size: 10.5px; font-weight: 800;">Staff • Shared #${Number(u.ParentUserID || 1)} (${Number(u.StaffEntryCount || 0)} entries)</span>`
                                : (u.UserID === 1
                                    ? `<span style="background: rgba(37,99,235,0.12); color: #2563eb; border: 1px solid rgba(37,99,235,0.3); padding: 2px 7px; border-radius: 5px; font-size: 10.5px; font-weight: 800;">Main PC (Owner)</span>`
                                    : `<span style="background: rgba(139,92,246,0.12); color: #7c3aed; border: 1px solid rgba(139,92,246,0.3); padding: 2px 7px; border-radius: 5px; font-size: 10.5px; font-weight: 800;">${escHtml(u.Role || 'Shop')}</span>`)}
                        </div>
                        <div style="font-size: 12px; color: var(--text-muted, #475569); font-weight: 600; margin-top: 3px;">👤 ${u.Role === 'Staff' ? 'Staff' : 'Owner'}: ${escHtml(u.OwnerName || '-')}</div>
                    </td>
                    <td style="padding: 14px 16px; vertical-align: middle; font-size: 13.5px; font-weight: 700; color: var(--text-secondary, #1e293b); font-family: monospace;">
                        ${escHtml(u.MobileNumber || '-')}
                    </td>
                    <td style="padding: 14px 16px; vertical-align: middle;">
                        <span style="background: #ecfdf5; border: 1.5px solid #a7f3d0; color: #047857; padding: 4px 10px; border-radius: 6px; font-size: 12.5px; font-weight: 800; font-family: monospace; display: inline-block;">
                            ${escHtml(u.Username || '')}
                        </span>
                    </td>
                    <td style="padding: 14px 16px; vertical-align: middle;">
                        <div style="display: flex; align-items: center; gap: 8px;">
                            <input type="text" readonly value="${escHtml(u.ApiToken || '')}" style="width: 135px; background: var(--bg-input, #f1f5f9); border: 1.5px solid var(--border, #cbd5e1); border-radius: 6px; padding: 6px 8px; font-size: 11px; font-weight: 600; color: var(--text-primary, #0f172a); font-family: monospace; outline: none;" id="tok-${Number(u.UserID)}">
                            <button type="button" data-token="${escHtml(u.ApiToken || '')}" onclick="copyToClipboard(this.getAttribute('data-token'))" style="background: #0284c7; color: white; border: none; border-radius: 6px; padding: 6px 12px; font-size: 11px; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; box-shadow: 0 2px 4px rgba(2, 132, 199, 0.25);">
                                Copy
                            </button>
                        </div>
                    </td>
                    <td style="padding: 14px 16px; vertical-align: middle;">
                        <span style="display: inline-flex; align-items: center; gap: 4px; padding: 4px 10px; border-radius: 20px; font-size: 11.5px; font-weight: 800; ${u.IsActive ? 'background: #ecfdf5; border: 1.5px solid #10b981; color: #047857;' : 'background: #fef2f2; border: 1.5px solid #ef4444; color: #b91c1c;'}">
                            ${u.IsActive ? '● Active' : '○ Blocked'}
                        </span>
                    </td>
                    <td style="padding: 14px 16px; vertical-align: middle; text-align: right;">
                        <div style="display: flex; gap: 6px; justify-content: flex-end; align-items: center;">
                            ${u.Role === 'Staff' ? `
                                <button type="button" onclick="openStaffPermissionsModal(${Number(u.UserID)})" style="background: #7c3aed; color: white; border: none; padding: 6px 10px; border-radius: 6px; font-size: 11.5px; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; box-shadow: 0 2px 4px rgba(124, 58, 237, 0.25);" title="Is agent ko kaun-kaunse section khulenge">
                                    🔐 Permissions
                                </button>
                            ` : ''}
                            <button type="button" onclick="openEditShopModal(${Number(u.UserID)})" style="background: #2563eb; color: white; border: none; padding: 6px 10px; border-radius: 6px; font-size: 11.5px; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; box-shadow: 0 2px 4px rgba(37, 99, 235, 0.25);" title="Dukaan ki details edit karein">
                                ✏️ Edit
                            </button>
                            <button type="button" data-uname="${escHtml(u.Username || '')}" onclick="promptResetPassword(${Number(u.UserID)}, this.getAttribute('data-uname'))" style="background: #d97706; color: white; border: none; padding: 6px 10px; border-radius: 6px; font-size: 11.5px; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; box-shadow: 0 2px 4px rgba(217, 119, 6, 0.25);" title="Naya password set karein">
                                Reset PWD
                            </button>
                            ${u.UserID !== 1 ? `
                                <button type="button" onclick="toggleShopStatus(${Number(u.UserID)}, ${u.IsActive ? 0 : 1})" style="background: ${u.IsActive ? '#dc2626' : '#059669'}; color: white; border: none; padding: 6px 10px; border-radius: 6px; font-size: 11.5px; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; box-shadow: 0 2px 4px rgba(0,0,0,0.15);" title="${u.IsActive ? 'Dukaan ko block karein' : 'Dukaan ko activate karein'}">
                                    ${u.IsActive ? 'Block' : 'Activate'}
                                </button>
                            ` : ''}
                        </div>
                    </td>
                </tr>
            `).join('');

        } catch (err) {
            listEl.innerHTML = `<tr><td colspan="7" style="color: #ef4444; text-align: center;">Error: ${escHtml(err.message)}</td></tr>`;
        }
    };

    window.copyToClipboard = function (text) {
        if (!text) return;
        navigator.clipboard.writeText(text).then(() => {
            if (typeof showToast === 'function') showToast('API Token Copy Ho Gaya! Extension me paste karein.', 'success');
            else alert('API Token Copied!');
        });
    };

    window.toggleShopStatus = async function (userId, newStatus) {
        if (!confirm(`Kya aap is dukan ka status badalna chahte hain?`)) return;
        try {
            const res = await fetch(`/api/admin/users/${userId}/status`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ isActive: newStatus })
            });
            const data = await res.json();
            if (data.success) {
                if (typeof showToast === 'function') showToast('Status update ho gaya!', 'success');
                loadTenantShops();
            } else {
                alert(data.error || 'Status update fail');
            }
        } catch (e) {
            alert(e.message);
        }
    };

    window.promptResetPassword = async function (userId, username) {
        const newPwd = prompt(`Dukaan '${username}' ke liye naya password darz karein:`);
        if (!newPwd || !newPwd.trim()) return;

        try {
            const res = await fetch(`/api/admin/users/${userId}/reset-password`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ newPassword: newPwd.trim() })
            });
            const data = await res.json();
            if (data.success) {
                if (typeof showToast === 'function') showToast(`Password update ho gaya!`, 'success');
                else alert('Password reset ho gaya!');
            } else {
                alert(data.error || 'Password reset fail');
            }
        } catch (e) {
            alert(e.message);
        }
    };

    // ------------------------------------------------------------------------
    // EDIT SHOP MODAL
    // ------------------------------------------------------------------------
    window.openEditShopModal = function (userId) {
        const u = (window.allTenantUsers || []).find(item => item.UserID === userId);
        if (!u) {
            alert('Dukaan ki jaankari nahi mili');
            return;
        }

        let m = document.getElementById('modal-edit-shop');
        if (!m) {
            injectEditShopModal();
            m = document.getElementById('modal-edit-shop');
        }

        document.getElementById('editShopId').value = u.UserID;
        document.getElementById('editShopName').value = u.ShopName || '';
        document.getElementById('editOwnerName').value = u.OwnerName || '';
        document.getElementById('editShopMobile').value = u.MobileNumber || '';
        document.getElementById('editShopUsername').value = u.Username || '';
        document.getElementById('editShopRole').value = u.Role || 'ShopOwner';

        if (m) m.style.display = 'flex';
    };

    window.closeEditShopModal = function () {
        const m = document.getElementById('modal-edit-shop');
        if (m) m.style.display = 'none';
    };

    window.submitEditShopForm = async function (e) {
        if (e) e.preventDefault();
        const id = document.getElementById('editShopId').value;
        const shopName = document.getElementById('editShopName').value.trim();
        const ownerName = document.getElementById('editOwnerName').value.trim();
        const mobileNumber = document.getElementById('editShopMobile').value.trim();
        const role = document.getElementById('editShopRole').value;
        const btn = document.getElementById('submitEditShopBtn');

        if (!shopName || !ownerName) {
            alert('Dukaan ka naam aur malik ka naam zaroori hain.');
            return;
        }

        if (btn) {
            btn.disabled = true;
            btn.innerText = 'Updating...';
        }

        try {
            const res = await fetch(`/api/admin/users/${id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ shopName, ownerName, mobileNumber, role })
            });
            const data = await res.json();
            if (data.success) {
                if (typeof showToast === 'function') showToast(`🎉 '${shopName}' ki details update ho gayi!`, 'success');
                else alert('Dukaan update ho gayi!');
                closeEditShopModal();
                loadTenantShops();
                if (window.currentUser && Number(id) === Number(window.currentUser.UserID) && typeof loadShopSettings === 'function') {
                    loadShopSettings();
                }
            } else {
                alert(data.error || 'Update failed');
            }
        } catch (err) {
            alert(err.message);
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerText = 'Save Changes 💾';
            }
        }
    };

    function injectEditShopModal() {
        if (document.getElementById('modal-edit-shop')) return;

        const m = document.createElement('div');
        m.id = 'modal-edit-shop';
        m.style.cssText = `
            position: fixed; inset: 0; z-index: 99998;
            background: rgba(15, 23, 42, 0.75); backdrop-filter: blur(6px);
            display: none; align-items: center; justify-content: center; padding: 20px;
        `;

        m.innerHTML = `
            <div style="background: var(--bg-card, #ffffff); color: var(--text-primary, #0f172a); border: 1.5px solid var(--border, #cbd5e1); border-radius: 14px; width: 100%; max-width: 480px; box-shadow: 0 20px 50px rgba(0,0,0,0.3); overflow: hidden;">
                <div style="padding: 18px 24px; border-bottom: 1.5px solid var(--border, #e2e8f0); display: flex; justify-content: space-between; align-items: center; background: var(--bg-secondary, #f8fafc);">
                    <h3 style="margin: 0; font-size: 16px; font-weight: 800; color: var(--text-primary, #0f172a);">✏️ Dukaan Details Edit Karein</h3>
                    <button type="button" onclick="closeEditShopModal()" style="background: none; border: none; color: var(--text-muted, #64748b); font-size: 24px; cursor: pointer; line-height: 1;">&times;</button>
                </div>
                <form onsubmit="submitEditShopForm(event)" style="padding: 20px 24px;">
                    <input type="hidden" id="editShopId">

                    <div style="margin-bottom: 14px;">
                        <label style="display: block; font-size: 12.5px; font-weight: 700; color: var(--text-secondary, #334155); margin-bottom: 5px;">Dukaan / Center Ka Naam *</label>
                        <input type="text" id="editShopName" required style="width: 100%; box-sizing: border-box; background: var(--bg-input, #ffffff); border: 1.5px solid var(--border, #cbd5e1); border-radius: 8px; padding: 10px 12px; font-size: 14px; font-weight: 600; color: var(--text-primary, #0f172a); outline: none;">
                    </div>
                    <div style="margin-bottom: 14px;">
                        <label style="display: block; font-size: 12.5px; font-weight: 700; color: var(--text-secondary, #334155); margin-bottom: 5px;">Dukandar (Owner) Ka Naam *</label>
                        <input type="text" id="editOwnerName" required style="width: 100%; box-sizing: border-box; background: var(--bg-input, #ffffff); border: 1.5px solid var(--border, #cbd5e1); border-radius: 8px; padding: 10px 12px; font-size: 14px; font-weight: 600; color: var(--text-primary, #0f172a); outline: none;">
                    </div>
                    <div style="margin-bottom: 14px;">
                        <label style="display: block; font-size: 12.5px; font-weight: 700; color: var(--text-secondary, #334155); margin-bottom: 5px;">Mobile Number</label>
                        <input type="text" id="editShopMobile" style="width: 100%; box-sizing: border-box; background: var(--bg-input, #ffffff); border: 1.5px solid var(--border, #cbd5e1); border-radius: 8px; padding: 10px 12px; font-size: 14px; font-weight: 600; color: var(--text-primary, #0f172a); outline: none;">
                    </div>
                    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 14px;">
                        <div>
                            <label style="display: block; font-size: 12.5px; font-weight: 700; color: var(--text-secondary, #334155); margin-bottom: 5px;">Username (Readonly)</label>
                            <input type="text" id="editShopUsername" readonly style="width: 100%; box-sizing: border-box; background: var(--bg-secondary, #f1f5f9); border: 1.5px solid var(--border, #cbd5e1); border-radius: 8px; padding: 10px 12px; font-size: 14px; font-weight: 700; color: var(--text-muted, #64748b); outline: none; cursor: not-allowed;">
                        </div>
                        <div>
                            <label style="display: block; font-size: 12.5px; font-weight: 700; color: var(--text-secondary, #334155); margin-bottom: 5px;">Role</label>
                            <select id="editShopRole" style="width: 100%; box-sizing: border-box; background: var(--bg-input, #ffffff); border: 1.5px solid var(--border, #cbd5e1); border-radius: 8px; padding: 10px 12px; font-size: 14px; font-weight: 600; color: var(--text-primary, #0f172a); outline: none;">
                                <option value="Staff">Staff / Agent (Apni Dukaan — Shared Data)</option>
                                <option value="ShopOwner">Shop Owner (Alag Dukaan)</option>
                                <option value="Operator">Operator (Alag Dukaan)</option>
                            </select>
                        </div>
                    </div>
                    <div style="display: flex; gap: 10px; justify-content: flex-end; margin-top: 20px; border-top: 1.5px solid var(--border, #e2e8f0); padding-top: 16px;">
                        <button type="button" onclick="closeEditShopModal()" style="background: var(--bg-secondary, #e2e8f0); color: var(--text-primary, #334155); border: 1px solid var(--border, #cbd5e1); border-radius: 8px; padding: 10px 16px; font-weight: 700; cursor: pointer;">Cancel</button>
                        <button type="submit" id="submitEditShopBtn" style="background: #2563eb; color: white; border: none; border-radius: 8px; padding: 10px 20px; font-weight: 800; cursor: pointer; box-shadow: 0 2px 6px rgba(37,99,235,0.3);">Save Changes 💾</button>
                    </div>
                </form>
            </div>
        `;
        document.body.appendChild(m);
    }

    // ------------------------------------------------------------------------
    // CREATE SHOP / STAFF MODAL
    // ------------------------------------------------------------------------
    function renderNewStaffPermissionCheckboxes() {
        const grid = document.getElementById('newStaffPermsGrid');
        if (!grid || grid.dataset.rendered === '1') return;
        grid.dataset.rendered = '1';
        const set = new Set(CM_DEFAULT_STAFF_PERMISSIONS);
        grid.innerHTML = (cmSyncDynamicSidebarPages(), CM_PAGE_KEYS).map(k => `
            <label style="display:flex;align-items:center;gap:5px;padding:4px 6px;border:1px solid var(--border,#e2e8f0);border-radius:6px;background:var(--bg-secondary,#f8fafc);font-size:11px;line-height:1.25;font-weight:700;color:var(--text-primary,#0f172a);cursor:pointer;">
                <input type="checkbox" class="new-perm-cb" data-page-key="${k}" ${set.has(k) ? 'checked' : ''} style="width:14px;height:14px;flex:0 0 14px;accent-color:#10b981;cursor:pointer;">
                <span>${CM_PAGE_LABELS[k] || k}</span>
            </label>
        `).join('');
    }

    window.newStaffPermsSelectAll = function (checked) {
        document.querySelectorAll('#newStaffPermsGrid .new-perm-cb').forEach(cb => { cb.checked = Boolean(checked); });
    };

    window.handleNewAccountRoleChange = function () {
        const roleEl = document.getElementById('newShopRole');
        const shopGroup = document.getElementById('newShopNameGroup');
        const shopInp = document.getElementById('newShopName');
        const ownerLbl = document.getElementById('newOwnerNameLabel');
        const ownerInp = document.getElementById('newOwnerName');
        const staffHint = document.getElementById('newStaffRoleHint');
        const submitBtn = document.getElementById('submitNewShopBtn');
        const isStaff = roleEl && roleEl.value === 'Staff';

        const permsGroup = document.getElementById('newStaffPermissionsGroup');
        if (permsGroup) permsGroup.style.display = isStaff ? 'block' : 'none';
        if (isStaff) renderNewStaffPermissionCheckboxes();

        if (isStaff) {
            const parentShop = (window.currentUser && window.currentUser.ShopName) || 'My CSC & BC Center';
            if (shopInp) {
                shopInp.value = parentShop;
                shopInp.required = false;
            }
            if (shopGroup) shopGroup.style.display = 'none';
            if (ownerLbl) ownerLbl.innerText = 'Staff / Agent Ka Naam *';
            if (ownerInp) ownerInp.placeholder = 'e.g. Rahul Kumar';
            if (staffHint) staffHint.style.display = 'block';
            if (submitBtn) submitBtn.innerText = '+ Staff Agent Banayein';
        } else {
            if (shopGroup) shopGroup.style.display = 'block';
            if (shopInp) {
                shopInp.required = true;
                if (window.currentUser && shopInp.value === window.currentUser.ShopName) shopInp.value = '';
            }
            if (ownerLbl) ownerLbl.innerText = 'Dukandar (Owner) Ka Naam *';
            if (ownerInp) ownerInp.placeholder = 'e.g. Ramesh Kumar';
            if (staffHint) staffHint.style.display = 'none';
            if (submitBtn) submitBtn.innerText = '+ Dukaan Banayein';
        }
    };

    window.openCreateShopModal = function () {
        let m = document.getElementById('modal-create-shop');
        if (!m) {
            injectCreateShopModal();
            m = document.getElementById('modal-create-shop');
        }
        const permsGrid = document.getElementById('newStaffPermsGrid');
        if (permsGrid) { permsGrid.dataset.rendered = ''; permsGrid.innerHTML = ''; }
        window.handleNewAccountRoleChange();
        if (m) m.style.display = 'flex';
    };

    window.closeCreateShopModal = function () {
        const m = document.getElementById('modal-create-shop');
        if (m) m.style.display = 'none';
    };

    window.submitCreateShopForm = async function (e) {
        if (e) e.preventDefault();
        const shopName = document.getElementById('newShopName').value.trim();
        const ownerName = document.getElementById('newOwnerName').value.trim();
        const mobile = document.getElementById('newShopMobile').value.trim();
        const username = document.getElementById('newShopUsername').value.trim();
        const password = document.getElementById('newShopPassword').value;
        const role = document.getElementById('newShopRole').value;
        const btn = document.getElementById('submitNewShopBtn');
        const isStaff = role === 'Staff';
        const permissions = isStaff
            ? Array.from(document.querySelectorAll('#newStaffPermsGrid .new-perm-cb'))
                .filter(cb => cb.checked)
                .map(cb => cb.getAttribute('data-page-key'))
            : null;

        if (!ownerName || !username || !password || (!isStaff && !shopName)) {
            alert(isStaff ? 'Staff Name, Username, aur Password zaroori hain!' : 'Shop Name, Owner Name, Username, aur Password zaroori hain!');
            return;
        }

        if (btn) {
            btn.disabled = true;
            btn.innerText = isStaff ? 'Staff Ban Raha Hai...' : 'Creating Shop...';
        }

        try {
            const res = await fetch('/api/admin/users', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    shopName: isStaff ? ((window.currentUser && window.currentUser.ShopName) || shopName) : shopName,
                    ownerName,
                    mobileNumber: mobile,
                    username,
                    password,
                    role,
                    parentUserId: isStaff ? ((window.currentUser && window.currentUser.UserID) || 1) : null,
                    permissions
                })
            });
            const data = await res.json();

            if (data.success) {
                if (typeof showToast === 'function') showToast(data.message || `🎉 '${ownerName}' safalta se jud gaya!`, 'success');
                else alert(data.message || 'Account ban gaya!');
                closeCreateShopModal();
                loadTenantShops();
            } else {
                alert(data.error || 'Account create nahi ho paya');
            }
        } catch (err) {
            alert(err.message);
        } finally {
            window.handleNewAccountRoleChange();
            if (btn) btn.disabled = false;
        }
    };

    function injectCreateShopModal() {
        if (document.getElementById('modal-create-shop')) return;

        const m = document.createElement('div');
        m.id = 'modal-create-shop';
        m.style.cssText = `
            position: fixed; inset: 0; z-index: 99998;
            background: rgba(15, 23, 42, 0.75); backdrop-filter: blur(6px);
            display: none; align-items: center; justify-content: center; padding: 20px;
        `;

        m.innerHTML = `
            <div style="background: var(--bg-card, #ffffff); color: var(--text-primary, #0f172a); border: 1.5px solid var(--border, #cbd5e1); border-radius: 14px; width: min(96vw, 1000px); max-height: 92vh; display: flex; flex-direction: column; box-shadow: 0 20px 50px rgba(0,0,0,0.3); overflow: hidden;">
                <div style="padding: 16px 24px; border-bottom: 1.5px solid var(--border, #e2e8f0); display: flex; justify-content: space-between; align-items: center; background: var(--bg-secondary, #f8fafc); flex-shrink: 0;">
                    <h3 style="margin: 0; font-size: 16px; font-weight: 800; color: var(--text-primary, #0f172a);">🏪 Naya Staff / Dukaan Jodein</h3>
                    <button type="button" onclick="closeCreateShopModal()" style="background: none; border: none; color: var(--text-muted, #64748b); font-size: 24px; cursor: pointer; line-height: 1;">&times;</button>
                </div>
                <form onsubmit="submitCreateShopForm(event)" style="display: flex; flex-direction: column; min-height: 0; flex: 1;">
                    <div style="padding: 18px 24px; overflow-y: auto; flex: 1; min-height: 0;">
                        <div id="newShopFormGrid" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 18px; align-items: start;">
                            <div>
                                <div style="margin-bottom: 14px;">
                                    <label style="display: block; font-size: 12.5px; font-weight: 700; color: var(--text-secondary, #334155); margin-bottom: 5px;">Account Type / Role</label>
                                    <select id="newShopRole" onchange="handleNewAccountRoleChange()" style="width: 100%; box-sizing: border-box; background: var(--bg-input, #ffffff); border: 1.5px solid var(--border, #cbd5e1); border-radius: 8px; padding: 10px 12px; font-size: 14px; font-weight: 600; color: var(--text-primary, #0f172a); outline: none;">
                                        <option value="Staff">Staff / Agent (Apni Dukaan — Shared Data)</option>
                                        <option value="ShopOwner">Separate Shop Owner (Alag Dukaan — Isolated Data)</option>
                                    </select>
                                    <div id="newStaffRoleHint" style="margin-top: 6px; padding: 8px 10px; border-radius: 8px; background: rgba(16, 185, 129, 0.1); border: 1px solid rgba(16, 185, 129, 0.3); color: #059669; font-size: 11.5px; font-weight: 600;">
                                        ✅ Staff aapki dukaan ke ek hi Cash Galla, Customers, CSC aur BC data me save karega. Delete lock rahega; side ke Permissions box me tick karein.
                                    </div>
                                </div>
                                <div id="newShopNameGroup" style="margin-bottom: 14px;">
                                    <label style="display: block; font-size: 12.5px; font-weight: 700; color: var(--text-secondary, #334155); margin-bottom: 5px;">Dukaan / Center Ka Naam *</label>
                                    <input type="text" id="newShopName" placeholder="e.g. Radhey Online Center" required style="width: 100%; box-sizing: border-box; background: var(--bg-input, #ffffff); border: 1.5px solid var(--border, #cbd5e1); border-radius: 8px; padding: 10px 12px; font-size: 14px; font-weight: 600; color: var(--text-primary, #0f172a); outline: none;">
                                </div>
                                <div style="margin-bottom: 14px;">
                                    <label id="newOwnerNameLabel" style="display: block; font-size: 12.5px; font-weight: 700; color: var(--text-secondary, #334155); margin-bottom: 5px;">Staff / Agent Ka Naam *</label>
                                    <input type="text" id="newOwnerName" placeholder="e.g. Rahul Kumar" required style="width: 100%; box-sizing: border-box; background: var(--bg-input, #ffffff); border: 1.5px solid var(--border, #cbd5e1); border-radius: 8px; padding: 10px 12px; font-size: 14px; font-weight: 600; color: var(--text-primary, #0f172a); outline: none;">
                                </div>
                                <div style="margin-bottom: 14px;">
                                    <label style="display: block; font-size: 12.5px; font-weight: 700; color: var(--text-secondary, #334155); margin-bottom: 5px;">Mobile Number</label>
                                    <input type="text" id="newShopMobile" placeholder="e.g. 9876543210" style="width: 100%; box-sizing: border-box; background: var(--bg-input, #ffffff); border: 1.5px solid var(--border, #cbd5e1); border-radius: 8px; padding: 10px 12px; font-size: 14px; font-weight: 600; color: var(--text-primary, #0f172a); outline: none;">
                                </div>
                                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
                                    <div>
                                        <label style="display: block; font-size: 12.5px; font-weight: 700; color: var(--text-secondary, #334155); margin-bottom: 5px;">Username *</label>
                                        <input type="text" id="newShopUsername" placeholder="e.g. rahul" required style="width: 100%; box-sizing: border-box; background: var(--bg-input, #ffffff); border: 1.5px solid var(--border, #cbd5e1); border-radius: 8px; padding: 10px 12px; font-size: 14px; font-weight: 600; color: var(--text-primary, #0f172a); outline: none;">
                                    </div>
                                    <div>
                                        <label style="display: block; font-size: 12.5px; font-weight: 700; color: var(--text-secondary, #334155); margin-bottom: 5px;">Password *</label>
                                        <input type="password" id="newShopPassword" placeholder="••••••••" required style="width: 100%; box-sizing: border-box; background: var(--bg-input, #ffffff); border: 1.5px solid var(--border, #cbd5e1); border-radius: 8px; padding: 10px 12px; font-size: 14px; font-weight: 600; color: var(--text-primary, #0f172a); outline: none;">
                                    </div>
                                </div>
                            </div>
                            <div id="newStaffPermissionsGroup" style="display: none; background: var(--bg-secondary, #f8fafc); border: 1.5px solid var(--border, #e2e8f0); border-radius: 10px; padding: 10px;">
                                <label style="display: block; font-size: 12.5px; font-weight: 700; color: var(--text-secondary, #334155); margin-bottom: 3px;">🔐 Staff Permissions (kaun-kaunse section khulenge)</label>
                                <div style="font-size: 11px; color: var(--text-muted, #64748b); font-weight: 600; margin-bottom: 8px;">Default: sabhi sidebar options unlocked. Permissions badalne par untick kiye gaye sections lock honge.</div>
                                <div id="newStaffPermsGrid" style="display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 5px;"></div>
                                <div style="display: flex; gap: 8px; margin-top: 8px;">
                                    <button type="button" onclick="newStaffPermsSelectAll(true)" style="background:#ecfdf5;color:#047857;border:1.5px solid #a7f3d0;border-radius:7px;padding:6px 10px;font-size:11px;font-weight:800;cursor:pointer;">✅ Select All</button>
                                    <button type="button" onclick="newStaffPermsSelectAll(false)" style="background:#fef2f2;color:#b91c1c;border:1.5px solid #fecaca;border-radius:7px;padding:6px 10px;font-size:11px;font-weight:800;cursor:pointer;">⬜ Clear All</button>
                                </div>
                            </div>
                        </div>
                    </div>
                    <div style="display: flex; gap: 10px; justify-content: flex-end; border-top: 1.5px solid var(--border, #e2e8f0); padding: 14px 24px; background: var(--bg-card, #ffffff); flex-shrink: 0;">
                        <button type="button" onclick="closeCreateShopModal()" style="background: var(--bg-secondary, #e2e8f0); color: var(--text-primary, #334155); border: 1px solid var(--border, #cbd5e1); border-radius: 8px; padding: 10px 16px; font-weight: 700; cursor: pointer;">Cancel</button>
                        <button type="submit" id="submitNewShopBtn" style="background: #10b981; color: white; border: none; border-radius: 8px; padding: 10px 20px; font-weight: 800; cursor: pointer; box-shadow: 0 2px 6px rgba(16,185,129,0.3);">+ Staff Agent Banayein</button>
                    </div>
                </form>
            </div>
        `;
        document.body.appendChild(m);
    }

    // ------------------------------------------------------------------------
    // 6. AUTOMATIC LIVE PROJECT UPDATE PROPAGATION
    // Whenever Sanjay Nag updates the codebase on the server, Mitra's browser
    // automatically detects the new build, purges stale caches, and reloads
    // cleanly to run the latest version.
    // ------------------------------------------------------------------------
    let isUpdatingApp = false;
    let updateReloadTimer = null;
    let tabLoadedVersion = (typeof window !== 'undefined' && window.__APP_VERSION__) ? String(window.__APP_VERSION__) : '';

    async function checkForProjectUpdates() {
        if (!navigator.onLine || isUpdatingApp) return;
        try {
            const res = await originalFetch(`/api/app-version?_t=${Date.now()}`, { cache: 'no-store' });
            if (!res.ok) return;
            const data = await res.json();
            if (!data || !data.success || !data.version) return;

            const serverVersion = String(data.version);
            if (!tabLoadedVersion) {
                tabLoadedVersion = sessionStorage.getItem('cm_tab_app_version') || '';
                if (!tabLoadedVersion) {
                    tabLoadedVersion = serverVersion;
                    try { sessionStorage.setItem('cm_tab_app_version', serverVersion); } catch (_) { }
                    return;
                }
            }

            if (serverVersion !== tabLoadedVersion) {
                isUpdatingApp = true;
                console.log(`🚀 [AutoUpdate] Naya update mila! Server: ${serverVersion}, Tab: ${tabLoadedVersion}`);

                // 1. Clear old caches if any
                if ('caches' in window) {
                    try {
                        const keys = await caches.keys();
                        await Promise.all(keys.map(k => caches.delete(k)));
                    } catch (e) { }
                }

                // 2. Show smooth floating update toast (safe — never wipes unsaved user form)
                showUpdateBannerAndReload(serverVersion);
            }
        } catch (e) { }
    }

    function showUpdateBannerAndReload(serverVersion) {
        try {
            const existing = document.getElementById('cm-update-banner');
            if (existing) existing.remove();
            if (updateReloadTimer) { clearInterval(updateReloadTimer); updateReloadTimer = null; }

            const banner = document.createElement('div');
            banner.id = 'cm-update-banner';
            banner.style.cssText = `
                position: fixed; top: 18px; left: 50%; transform: translateX(-50%);
                background: linear-gradient(135deg, #059669, #0284c7); color: white;
                padding: 10px 20px; border-radius: 30px; font-size: 13px; font-weight: 800;
                box-shadow: 0 10px 30px rgba(0,0,0,0.5); z-index: 9999999;
                display: flex; align-items: center; gap: 12px; font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, "Helvetica Neue", Arial, sans-serif;
                border: 1.5px solid rgba(255,255,255,0.4); animation: slideDown 0.3s ease;
            `;
            const verLabel = document.createElement('span');
            verLabel.textContent = serverVersion ? `🚀 Naya version v${serverVersion} update ho gaya!` : '🚀 Naya version update ho gaya!';
            const countLabel = document.createElement('span');
            countLabel.style.cssText = 'opacity:0.9;font-weight:700;font-size:12px;';
            let secondsLeft = 10;
            countLabel.textContent = `${secondsLeft}s me auto reload...`;
            const reloadBtn = document.createElement('button');
            reloadBtn.textContent = '⚡ Abhi Reload Karein';
            reloadBtn.style.cssText = 'background: white; color: #0284c7; border: none; padding: 4px 12px; border-radius: 20px; font-weight: 800; cursor: pointer; font-size: 12px;';
            reloadBtn.onclick = () => {
                try { if (serverVersion) sessionStorage.setItem('cm_tab_app_version', serverVersion); } catch (_) { }
                window.location.reload();
            };
            const closeBtn = document.createElement('button');
            closeBtn.textContent = '✕';
            closeBtn.title = 'Auto reload rok do';
            closeBtn.style.cssText = 'background: transparent; border: none; color: white; cursor: pointer; font-size: 14px; margin-left: 4px;';
            closeBtn.onclick = () => {
                if (updateReloadTimer) { clearInterval(updateReloadTimer); updateReloadTimer = null; }
                banner.remove();
            };
            banner.append(verLabel, countLabel, reloadBtn, closeBtn);
            document.body.appendChild(banner);

            updateReloadTimer = setInterval(() => {
                secondsLeft--;
                if (secondsLeft <= 0) {
                    if (updateReloadTimer) { clearInterval(updateReloadTimer); updateReloadTimer = null; }
                    try { if (serverVersion) sessionStorage.setItem('cm_tab_app_version', serverVersion); } catch (_) { }
                    window.location.reload();
                    return;
                }
                countLabel.textContent = `${secondsLeft}s me auto reload...`;
            }, 1000);
        } catch (e) { }
    }

    // SSE reconnect ke baad turant check karo (server restart = naya version)
    try { window.__cmCheckForProjectUpdates = checkForProjectUpdates; } catch (_) { }

    window.addEventListener('load', () => setTimeout(checkForProjectUpdates, 3000));
    window.addEventListener('online', () => setTimeout(checkForProjectUpdates, 2000));
    // Har 60 second light check — purana tab naye version ko turant pakad le
    setInterval(checkForProjectUpdates, 60 * 1000);

    // ------------------------------------------------------------------------
    // 7. SUPERADMIN CLIENT ERROR LOGS VIEWER
    // ------------------------------------------------------------------------
    window.loadClientErrorLogs = async function () {
        const tbody = document.getElementById('clientErrorsTableBody');
        if (!tbody) return;
        tbody.innerHTML = '<tr><td colspan="5" style="text-align: center; padding: 20px; color: #94a3b8;">Error logs load ho rahe hain...</td></tr>';

        try {
            const res = await fetch('/api/admin/client-errors');
            const data = await res.json();
            if (!data.success || !Array.isArray(data.errors)) {
                tbody.innerHTML = `<tr><td colspan="5" style="text-align: center; color: #ef4444; padding: 20px;">Error: ${escHtml(data.error || 'Logs load nahi ho paye')}</td></tr>`;
                return;
            }

            const badge = document.getElementById('tabBadgeErrorLogs');
            if (badge) badge.innerText = `${data.total || 0} Logs`;

            if (data.errors.length === 0) {
                tbody.innerHTML = '<tr><td colspan="5" style="text-align: center; padding: 30px; color: #10b981; font-weight: 700;">✅ Sab kuch theek hai! Koi client error nahi mila.</td></tr>';
                return;
            }

            tbody.innerHTML = data.errors.map(e => `
                <tr style="border-bottom: 1px solid var(--border, #cbd5e1);">
                    <td style="padding: 12px 16px; font-weight: 800; color: #64748b; font-size: 12px; vertical-align: top;">#${Number(e.ErrorID)}</td>
                    <td style="padding: 12px 16px; vertical-align: top;">
                        <div style="font-weight: 700; font-size: 13.5px; color: var(--text-primary);">${escHtml(e.ShopName || 'N/A')}</div>
                        <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 2px;">👤 ${escHtml(e.OwnerName || e.Username || '-')}</div>
                    </td>
                    <td style="padding: 12px 16px; vertical-align: top;">
                        <span style="background: rgba(239,68,68,0.12); color: #ef4444; border: 1px solid rgba(239,68,68,0.3); padding: 4px 8px; border-radius: 6px; font-size: 11px; font-weight: 800; font-family: monospace; display: inline-block;">
                            ${escHtml(e.ErrorType || 'error')}
                        </span>
                    </td>
                    <td style="padding: 12px 16px; vertical-align: top;">
                        <div style="font-size: 13px; font-weight: 700; color: #ef4444; word-break: break-word;">${escHtml(e.ErrorMessage || '')}</div>
                        <div style="font-size: 11px; color: var(--text-muted); margin-top: 4px; font-family: monospace;">${escHtml(e.Url || '')}</div>
                        ${e.ErrorStack ? `
                            <details style="margin-top: 6px;">
                                <summary style="font-size: 11px; color: #0284c7; cursor: pointer; font-weight: 600;">🔍 View Stack Trace</summary>
                                <pre style="background: var(--bg-secondary, #0f172a); color: var(--text-secondary, #94a3b8); padding: 10px; border-radius: 6px; font-size: 11px; overflow-x: auto; margin-top: 6px; white-space: pre-wrap; font-family: monospace; border: 1px solid var(--border);">${escHtml(e.ErrorStack)}</pre>
                            </details>
                        ` : ''}
                    </td>
                    <td style="padding: 12px 16px; font-size: 11.5px; color: var(--text-muted); text-align: right; white-space: nowrap; vertical-align: top;">
                        ${new Date(e.CreatedAt).toLocaleString('hi-IN')}
                    </td>
                </tr>
            `).join('');
            if (window.lucide) lucide.createIcons();
        } catch (err) {
            tbody.innerHTML = `<tr><td colspan="5" style="text-align: center; color: #ef4444; padding: 20px;">Error: ${escHtml(err.message)}</td></tr>`;
        }
    };

    window.clearAllClientErrors = async function () {
        if (!confirm('Kya aap sabhi client error logs saaf karna chahte hain?')) return;
        try {
            const res = await fetch('/api/admin/client-errors', { method: 'DELETE' });
            const data = await res.json();
            if (data.success) {
                if (typeof showToast === 'function') showToast('Sabhi client error logs saaf kar diye gaye!', 'success');
                loadClientErrorLogs();
            } else {
                alert(data.error || 'Clear failed');
            }
        } catch (e) {
            alert(e.message);
        }
    };
})();

