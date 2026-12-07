/**
 * HisaabBC - Universal License & Hardware-Lock Management Engine
 * Supports:
 * 1. Hardware Fingerprinting (Machine ID)
 * 2. Universal / Community Cloud Keys (e.g., TEST123 with remote GitHub expiry extension)
 * 3. Cryptographically Signed Personal Keys (Locked to specific Hardware ID)
 * 4. 100% Offline Resilience (Local SQLite caching + background GitHub sync)
 * 5. Auto-Provisioning for Zero Disruption
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execSync } = require('child_process');
const https = require('https');
const dbMod = require('../database/db');

function getLicenseDb() {
    return typeof dbMod.getMachineDb === 'function' ? dbMod.getMachineDb() : dbMod.getDb();
}

// Master Cryptographic Salt for Signed Personal Keys (Admin Only)
const MASTER_KEY_SALT = 'HISAAB_BC_APNA_HISAAB_SECURE_SALT_2026_X98';

// GitHub Raw & CDN URLs for Remote Cloud Sync (raw GitHub before CDN mirrors to avoid stale CDN cache)
const GITHUB_LICENSE_URLS = [
    'https://raw.githubusercontent.com/sanjaynag28-jpg/CSC-BC-apna-hisaab/sqlite/config/licenses.json',
    'https://raw.githubusercontent.com/sanjaynag28-jpg/CSC-BC-apna-hisaab/main/config/licenses.json',
    'https://cdn.jsdelivr.net/gh/sanjaynag28-jpg/CSC-BC-apna-hisaab@sqlite/config/licenses.json',
    'https://fastly.jsdelivr.net/gh/sanjaynag28-jpg/CSC-BC-apna-hisaab@sqlite/config/licenses.json'
];
const GITHUB_LICENSE_URL = GITHUB_LICENSE_URLS[0];
const LOCAL_CONFIG_PATH = path.join(__dirname, '..', 'config', 'licenses.json');

let cachedHardwareId = null;
let lastSyncTime = null;

/**
 * U+FFFD kabhi bhi genuine Hindi text me nahi aata. Remote mirrors ya local
 * file me ye milna encoding corruption ka sign hai - aise data ko kabhi bhi
 * disk par overwrite nahi karna chahiye.
 */
function hasReplacementChars(value) {
    if (typeof value === 'string') return value.includes('\uFFFD');
    if (Array.isArray(value)) return value.some(hasReplacementChars);
    if (value && typeof value === 'object') {
        return Object.keys(value).some((key) => hasReplacementChars(value[key]));
    }
    return false;
}

/**
 * Generate or retrieve stable Hardware ID on Windows
 */
function getHardwareId() {
    if (cachedHardwareId) return cachedHardwareId;

    let rawGuid = '';
    try {
        const out = execSync('reg query HKLM\\SOFTWARE\\Microsoft\\Cryptography /v MachineGuid', {
            encoding: 'utf8',
            timeout: 2500,
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'ignore']
        });
        const match = out.match(/MachineGuid\s+REG_SZ\s+([a-fA-F0-9\-]+)/);
        if (match && match[1]) {
            rawGuid = match[1].trim();
        }
    } catch (e) {
        // Fallback if reg query is restricted
    }

    if (!rawGuid) {
        const nics = os.networkInterfaces();
        let mac = '';
        for (const name of Object.keys(nics)) {
            for (const net of nics[name]) {
                if (!net.internal && net.mac && net.mac !== '00:00:00:00:00:00') {
                    mac = net.mac;
                    break;
                }
            }
            if (mac) break;
        }
        rawGuid = (process.env.COMPUTERNAME || os.hostname()) + '-' + (os.userInfo()?.username || 'user') + '-' + mac;
    }

    const cpuModel = os.cpus()?.[0]?.model || 'StandardCPU';
    const composite = `${rawGuid}_${cpuModel}_HISAAB`;
    const hash = crypto.createHash('sha256').update(composite).digest('hex').toUpperCase();

    cachedHardwareId = `HWID-${hash.substring(0, 4)}-${hash.substring(4, 8)}-${hash.substring(8, 12)}`;
    return cachedHardwareId;
}

/**
 * Load local config file fallback
 */
function getLocalConfig() {
    try {
        if (fs.existsSync(LOCAL_CONFIG_PATH)) {
            const raw = fs.readFileSync(LOCAL_CONFIG_PATH, 'utf8').replace(/^\uFEFF/, '');
            return JSON.parse(raw);
        }
    } catch (e) {
        console.warn('[LicenseManager] Could not read local config:', e.message);
    }
    return {
        version: 1,
        universalKeys: {
            'TEST123': {
                key: 'TEST123',
                plan: '90 Days Free Trial',
                planHindi: '90 दिन फ्री ट्रायल (Universal Offer)',
                expiryDate: '2027-02-23',
                isActive: true,
                message: '90 दिन का विशेष फ्री ट्रायल ऑफर सभी केंद्रों के लिए सक्रिय है!'
            }
        },
        blacklistedHardwareIds: []
    };
}

/**
 * Fetch remote licenses config from GitHub/CDN with multi-mirror fallback
 */
function fetchSingleUrl(u) {
    return new Promise((resolve) => {
        try {
            const req = https.get(u, { timeout: 3500 }, (res) => {
                if (res.statusCode !== 200) {
                    res.resume();
                    return resolve(null);
                }
                let data = '';
                res.on('data', chunk => { data += chunk; });
                res.on('end', () => {
                    try {
                        const parsed = JSON.parse(data.replace(/^\uFEFF/, ''));
                        if (hasReplacementChars(parsed)) {
                            console.warn('[LicenseManager] Remote config has broken text (U+FFFD) - mirror skipped:', u);
                            return resolve(null);
                        }
                        resolve(parsed);
                    } catch (err) {
                        resolve(null);
                    }
                });
            });
            req.on('error', () => resolve(null));
            req.on('timeout', () => {
                req.destroy();
                resolve(null);
            });
        } catch (_) {
            resolve(null);
        }
    });
}

async function fetchRemoteConfig() {
    for (const u of GITHUB_LICENSE_URLS) {
        try {
            const res = await fetchSingleUrl(u);
            if (res && res.universalKeys) {
                return res;
            }
        } catch (_) { }
    }
    return null;
}

/**
 * Get active license record from SQLite
 */
function getActiveRecord() {
    const db = getLicenseDb();
    const row = db.prepare(`
        SELECT * FROM AppLicenses 
        WHERE IsActive = 1 
        ORDER BY LicenseID DESC 
        LIMIT 1
    `).get();
    return row || null;
}

/**
 * Calculate days remaining between today and expiry date (YYYY-MM-DD)
 */
function getDaysRemaining(expiryDateStr) {
    if (!expiryDateStr) return 9999;
    const datePart = String(expiryDateStr).trim().split('T')[0].split(' ')[0];
    const [y, m, d] = datePart.split('-').map(Number);
    if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return 0;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const exp = new Date(y, m - 1, d);
    const diffMs = exp.getTime() - today.getTime();
    return Math.ceil(diffMs / (1000 * 60 * 60 * 24));
}

/**
 * Initialize / Auto-provision license on server boot
 */
async function initLicense() {
    const db = getLicenseDb();
    const hwId = getHardwareId();

    let record = getActiveRecord();

    if (!record) {
        // Never re-provision a blacklisted or revoked machine
        const localCfg = getLocalConfig();
        const revokedRow = db.prepare('SELECT IsActive FROM AppLicenses WHERE HardwareID = ? ORDER BY LicenseID DESC LIMIT 1').get(hwId);
        const isBlacklisted = Array.isArray(localCfg.blacklistedHardwareIds) && localCfg.blacklistedHardwareIds.includes(hwId);
        if (isBlacklisted || (revokedRow && Number(revokedRow.IsActive) === 0)) {
            console.warn(`[LicenseManager] Machine ${hwId} revoked/inactive — auto-provision skipped.`);
            return revokedRow || null;
        }
        // Auto-provision TEST123 only if still marked active in local licenses config
        const testKeyInfo = localCfg.universalKeys?.['TEST123'] || {
            expiryDate: '2027-02-23',
            plan: '90 Days Free Trial',
            isActive: true
        };
        if (testKeyInfo.isActive === false) {
            return null;
        }

        let shopName = 'Apna CSC / BC Kendra';
        let ownerName = 'Sanchalak';
        let mobile = '';
        try {
            const u = db.prepare('SELECT ShopName, MobileNumber FROM Users LIMIT 1').get();
            if (u) {
                if (u.ShopName) shopName = u.ShopName;
                if (u.MobileNumber) mobile = u.MobileNumber;
            }
        } catch (e) {}

        const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);

        db.prepare(`
            INSERT INTO AppLicenses (
                LicenseKey, CustomerShopName, OwnerName, MobileNumber,
                HardwareID, LicenseType, ActivationDate, ExpiryDate,
                MaxDevices, IsActive, Notes, CreatedAt, UpdatedAt
            ) VALUES (
                @key, @shop, @owner, @mobile,
                @hw, @type, @now, @exp,
                9999, 1, @notes, @now, @now
            )
        `).run({
            key: 'TEST123',
            shop: shopName,
            owner: ownerName,
            mobile: mobile,
            hw: hwId,
            type: '90 Days Free Trial',
            now: nowStr,
            exp: testKeyInfo.expiryDate,
            notes: 'Auto-provisioned 90-day universal key on v1.0.62 upgrade'
        });

        console.log(`[LicenseManager] Auto-provisioned TEST123 license for machine ${hwId} (Expires: ${testKeyInfo.expiryDate})`);
        record = getActiveRecord();
    }

    // Trigger non-blocking cloud sync in background
    syncWithCloud().catch(err => {
        console.warn('[LicenseManager] Background sync deferred:', err.message);
    });

    return record;
}

/**
 * Sync active universal license with GitHub remote config
 */
async function syncWithCloud() {
    const db = getLicenseDb();
    const hwId = getHardwareId();
    const record = getActiveRecord();
    if (!record) return null;

    const remoteCfg = await fetchRemoteConfig();
    const existingCfg = getLocalConfig();
    const localBroken = hasReplacementChars(existingCfg);
    const remoteOk = Boolean(remoteCfg && remoteCfg.universalKeys && !hasReplacementChars(remoteCfg));
    if (remoteOk) {
        try {
            const localTime = existingCfg?.updatedAt ? new Date(existingCfg.updatedAt).getTime() : 0;
            const remoteTime = remoteCfg.updatedAt ? new Date(remoteCfg.updatedAt).getTime() : 0;
            // A broken local file must always be healed from a clean cloud copy,
            // even if its timestamp is newer than the remote one.
            if (localBroken || !localTime || remoteTime >= localTime) {
                fs.writeFileSync(LOCAL_CONFIG_PATH, JSON.stringify(remoteCfg, null, 2), 'utf8');
                if (localBroken) {
                    console.warn('[LicenseManager] Local config had broken text - restored from clean cloud copy.');
                }
            }
        } catch (_) {}
    }
    const cfg = (remoteOk && (localBroken || !existingCfg?.updatedAt || new Date(remoteCfg.updatedAt || 0) >= new Date(existingCfg.updatedAt))) ? remoteCfg : (existingCfg || remoteCfg);
    if (!cfg) return null;

    lastSyncTime = new Date().toISOString();

    // 1. Check Hardware ID Blacklist
    if (Array.isArray(cfg.blacklistedHardwareIds) && cfg.blacklistedHardwareIds.includes(hwId)) {
        db.prepare(`
            UPDATE AppLicenses 
            SET IsActive = 0, Notes = 'Hardware ID blacklisted via remote control', UpdatedAt = datetime('now', 'localtime')
            WHERE HardwareID = ?
        `).run(hwId);
        console.warn(`[LicenseManager] Machine ${hwId} has been revoked by admin via GitHub.`);
        return { revoked: true, reason: 'Machine blacklisted' };
    }

    // 2. Check Universal Key sync (e.g. TEST123)
    const upperKey = (record.LicenseKey || '').trim().toUpperCase();
    if (cfg.universalKeys && cfg.universalKeys[upperKey]) {
        const uInfo = cfg.universalKeys[upperKey];
        const newExpiry = uInfo.expiryDate;
        const newActive = uInfo.isActive ? 1 : 0;
        const newPlan = uInfo.plan || record.LicenseType;

        const currentExpiry = record.ExpiryDate;
        let changed = false;

        if (newExpiry && newExpiry !== currentExpiry) {
            changed = true;
        }
        if (newActive !== record.IsActive) {
            changed = true;
        }

        if (changed) {
            db.prepare(`
                UPDATE AppLicenses 
                SET ExpiryDate = @newExp,
                    IsActive = @newAct,
                    LicenseType = @newPlan,
                    UpdatedAt = datetime('now', 'localtime')
                WHERE LicenseID = @id
            `).run({
                newExp: newExpiry,
                newAct: newActive,
                newPlan: newPlan,
                id: record.LicenseID
            });
            console.log(`[LicenseManager] Remote sync updated ${upperKey}: Expiry=${newExpiry}, Active=${newActive}`);
        }
    }

    return getLicenseStatus();
}

/**
 * Cryptographic validation for Personal Signed Keys:
 * Format: HISAAB-<PLAN>-<HW_SHORT>-<EXPIRY_YYYYMMDD>-<SIGNATURE>
 * e.g., HISAAB-PRO-A01E-20271123-8B3F21
 */
function verifyPersonalKey(keyStr, hwId) {
    if (!keyStr || typeof keyStr !== 'string') return null;
    const parts = keyStr.trim().toUpperCase().split('-');
    if (parts.length < 5 || parts[0] !== 'HISAAB') return null;

    const [prefix, plan, hwShort, expiryYmd, signature] = parts;

    // Verify Hardware ID segment
    const localHwShort = hwId.replace(/[^A-F0-9]/g, '').substring(0, 4);
    if (hwShort !== localHwShort && hwShort !== 'ALL') {
        return { valid: false, error: 'यह लाइसेंस की इस कंप्यूटर के लिए मान्य नहीं है (Hardware Mismatch)' };
    }

    // Verify Signature
    const payload = `${prefix}-${plan}-${hwShort}-${expiryYmd}`;
    const expectedSig = crypto.createHmac('sha256', MASTER_KEY_SALT)
        .update(payload)
        .digest('hex')
        .substring(0, 6)
        .toUpperCase();

    if (signature !== expectedSig) {
        return { valid: false, error: 'अमान्य डिजिटल सिग्नेचर (Invalid Cryptographic Signature)' };
    }

    // Parse & validate Expiry Date
    let expFormatted = '2099-12-31';
    if (expiryYmd !== 'LIFETIME') {
        if (!/^\d{8}$/.test(expiryYmd)) {
            return { valid: false, error: 'अमान्य लाइसेंस समाप्ति तिथि (Invalid Expiry Format)' };
        }
        const y = expiryYmd.substring(0, 4);
        const m = expiryYmd.substring(4, 6);
        const d = expiryYmd.substring(6, 8);
        expFormatted = `${y}-${m}-${d}`;
        const parsedDate = new Date(`${expFormatted}T00:00:00Z`);
        if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== expFormatted) {
            return { valid: false, error: 'अमान्य लाइसेंस समाप्ति तिथि (Invalid Calendar Date)' };
        }
        const now = new Date();
        const todayLocal = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        if (expFormatted < todayLocal) {
            return { valid: false, error: `यह लाइसेंस की पहले ही एक्सपायर हो चुकी है (${expFormatted})` };
        }
    }

    let planName = 'Annual Pro Plan';
    if (plan === 'LIFE') planName = 'Lifetime Pro Plan';
    else if (plan === 'MONTH') planName = 'Monthly Plan';

    return {
        valid: true,
        plan: planName,
        expiryDate: expFormatted
    };
}

/**
 * Helper to generate Personal Signed Key (Used by Admin tool)
 */
function generatePersonalKey(planCode, hwId, expiryYmd) {
    const hwShort = hwId ? hwId.replace(/[^A-F0-9]/g, '').substring(0, 4) : 'ALL';
    const plan = planCode || 'PRO';
    const exp = expiryYmd || '20271123';
    const payload = `HISAAB-${plan}-${hwShort}-${exp}`;
    const signature = crypto.createHmac('sha256', MASTER_KEY_SALT)
        .update(payload)
        .digest('hex')
        .substring(0, 6)
        .toUpperCase();

    return `${payload}-${signature}`;
}

/**
 * Activate a license key entered by user
 */
async function activateKey(keyInput, shopDetails = {}) {
    const db = getLicenseDb();
    const hwId = getHardwareId();
    const cleanKey = (keyInput || '').trim().toUpperCase();

    if (!cleanKey) {
        return { success: false, error: 'कृपया लाइसेंस की दर्ज करें' };
    }

    // Check Cloud & Local Universal Keys
    const remoteCfg = await fetchRemoteConfig();
    const existingCfg = getLocalConfig();
    const localBroken = hasReplacementChars(existingCfg);
    const remoteOk = Boolean(remoteCfg && remoteCfg.universalKeys && !hasReplacementChars(remoteCfg));
    if (remoteOk) {
        try {
            const localTime = existingCfg?.updatedAt ? new Date(existingCfg.updatedAt).getTime() : 0;
            const remoteTime = remoteCfg.updatedAt ? new Date(remoteCfg.updatedAt).getTime() : 0;
            if (localBroken || !localTime || remoteTime >= localTime) {
                fs.writeFileSync(LOCAL_CONFIG_PATH, JSON.stringify(remoteCfg, null, 2), 'utf8');
            }
        } catch (_) {}
    }
    const cfg = (remoteOk && (localBroken || !existingCfg?.updatedAt || new Date(remoteCfg.updatedAt || 0) >= new Date(existingCfg.updatedAt))) ? remoteCfg : (existingCfg || remoteCfg);

    if (cfg && Array.isArray(cfg.blacklistedHardwareIds) && cfg.blacklistedHardwareIds.includes(hwId)) {
        return { success: false, error: 'यह डिवाइस ब्लॉक (Blacklisted) कर दिया गया है। कृपया संजय जी से संपर्क करें।' };
    }

    let planName = 'Universal Free Trial';
    let expiryDate = '2027-02-23';
    let isUniversal = false;

    if (cfg.universalKeys && cfg.universalKeys[cleanKey]) {
        const u = cfg.universalKeys[cleanKey];
        if (!u.isActive) {
            return { success: false, error: 'यह ट्रायल की अब सक्रिय नहीं है (Expired Offer)' };
        }
        planName = u.planHindi || u.plan || '90 Days Free Trial';
        expiryDate = u.expiryDate;
        isUniversal = true;
    } else {
        // Try personal signed key verification
        const personal = verifyPersonalKey(cleanKey, hwId);
        if (!personal || !personal.valid) {
            return {
                success: false,
                error: personal?.error || 'अमान्य लाइसेंस की! कृपया सही की दर्ज करें अथवा संजय जी से संपर्क करें।'
            };
        }
        planName = personal.plan;
        expiryDate = personal.expiryDate;
    }

    const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
    const shop = shopDetails.shopName || 'Apna CSC / BC Kendra';
    const owner = shopDetails.ownerName || 'Sanchalak';
    const mobile = shopDetails.mobileNumber || '';

    // Deactivate previous licenses
    db.prepare(`UPDATE AppLicenses SET IsActive = 0 WHERE IsActive = 1`).run();

    // Insert new license
    const res = db.prepare(`
        INSERT INTO AppLicenses (
            LicenseKey, CustomerShopName, OwnerName, MobileNumber,
            HardwareID, LicenseType, ActivationDate, ExpiryDate,
            MaxDevices, IsActive, Notes, CreatedAt, UpdatedAt
        ) VALUES (
            @key, @shop, @owner, @mobile,
            @hw, @type, @now, @exp,
            @maxDev, 1, @notes, @now, @now
        )
    `).run({
        key: cleanKey,
        shop: shop,
        owner: owner,
        mobile: mobile,
        hw: hwId,
        type: planName,
        now: nowStr,
        exp: expiryDate,
        maxDev: isUniversal ? 9999 : 1,
        notes: isUniversal ? 'Activated via Universal Key' : 'Activated via Signed Personal Key'
    });

    return {
        success: true,
        message: 'लाइसेंस सफलतापूर्वक सक्रिय हो गया!',
        licenseId: res.lastInsertRowid,
        status: getLicenseStatus()
    };
}

/**
 * Get comprehensive license status for API and UI
 */
function getLicenseStatus() {
    const hwId = getHardwareId();
    const record = getActiveRecord();

    const localCfg = getLocalConfig();
    let keyNoticeMessage = '';
    if (localCfg.universalKeys && record && record.LicenseKey) {
        const uKey = localCfg.universalKeys[record.LicenseKey];
        if (uKey && uKey.message) {
            keyNoticeMessage = uKey.message.trim();
        }
    }
    if (!keyNoticeMessage && localCfg.universalKeys && localCfg.universalKeys['TEST123'] && localCfg.universalKeys['TEST123'].message) {
        keyNoticeMessage = localCfg.universalKeys['TEST123'].message.trim();
    }
    if (!keyNoticeMessage && localCfg.announcement && localCfg.announcement.message) {
        keyNoticeMessage = localCfg.announcement.message.trim();
    }

    if (!record) {
        return {
            isLicensed: false,
            isExpired: true,
            daysRemaining: 0,
            hardwareId: hwId,
            plan: 'लाइसेंस अनुपलब्ध',
            status: 'Inactive',
            expiryDate: null,
            message: keyNoticeMessage || 'कृपया सॉफ्टवेयर एक्टिवेट करें',
            keyMessage: keyNoticeMessage,
            noticeMessage: keyNoticeMessage,
            announcement: localCfg.announcement || null,
            adminContact: localCfg.adminContact || { whatsapp: '919616928635', name: 'Sanjay Nag' }
        };
    }

    const days = getDaysRemaining(record.ExpiryDate);
    const isExpired = !record.IsActive || days < 0;

    let statusText = 'Active';
    let statusBadgeHindi = 'सक्रिय';
    if (!record.IsActive) {
        statusText = 'Revoked';
        statusBadgeHindi = 'रद्द (Revoked)';
    } else if (days < 0) {
        statusText = 'Expired';
        statusBadgeHindi = 'समाप्त (Expired)';
    } else if (days <= 7) {
        statusText = 'ExpiringSoon';
        statusBadgeHindi = 'शीघ्र समाप्त';
    }

    return {
        isLicensed: record.IsActive === 1 && days >= 0,
        isExpired: isExpired,
        daysRemaining: Math.max(0, days),
        rawDaysRemaining: days,
        status: statusText,
        statusHindi: statusBadgeHindi,
        licenseKey: record.LicenseKey,
        plan: record.LicenseType || 'Standard Plan',
        expiryDate: record.ExpiryDate,
        activationDate: record.ActivationDate,
        hardwareId: hwId,
        shopName: record.CustomerShopName || '',
        ownerName: record.OwnerName || '',
        mobileNumber: record.MobileNumber || '',
        lastSync: lastSyncTime,
        message: keyNoticeMessage,
        keyMessage: keyNoticeMessage,
        noticeMessage: keyNoticeMessage,
        announcement: localCfg.announcement || null,
        adminContact: localCfg.adminContact || { whatsapp: '919616928635', name: 'Sanjay Nag' }
    };
}

module.exports = {
    getHardwareId,
    initLicense,
    syncWithCloud,
    activateKey,
    getLicenseStatus,
    verifyPersonalKey,
    generatePersonalKey,
    hasReplacementChars
};
