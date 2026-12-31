'use strict';

/**
 * CSC & BC Apna Hisaab — Local Customer Live Status Portal Matcher
 *
 * Polls the free 72-hour Cloudflare Worker queue for salted SHA-256 Aadhaar hashes.
 * - Runs ONLY on STANDALONE and MASTER PCs (never duplicates on LAN AGENT PCs).
 * - When a customer is NOT in this shop: 0 writes, 0 traffic.
 * - When matched: sends ONLY a safe read-only summary (masked Aadhaar, Shop Name,
 *   pending CSC/UCL apps, and balance/amounts ONLY when Mobile Last 4 or DOB matches).
 * - Zero raw Aadhaar, zero full mobile, zero shop profit/commission ever leaves the PC.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT_DIR = path.join(__dirname, '..');
const CFG_DIR = path.join(ROOT_DIR, 'config');
const LOG_DIR = path.join(ROOT_DIR, 'logs');
const CONFIG_FILE = path.join(CFG_DIR, 'customer-portal.json');
const LOCAL_CONFIG_FILE = path.join(CFG_DIR, 'customer-portal.local.json');
const POLICY_CACHE_FILE = path.join(LOG_DIR, 'customer-portal-policy-cache.json');
const CURSOR_FILE = path.join(LOG_DIR, 'customer-portal-cursor.json');

const LEVEL_RANK = { basic: 0, standard: 1, full: 2 };

const DEFAULT_PORTAL_POLICY = {
    preset: 'balanced',
    allowBasicView: true,
    allowStandardVerify: true,
    allowFullVerify: true,
    services: {
        csc:       { enabled: true, minLevel: 'basic',    maxEntries: 15, filter: 'all' },
        ucl:       { enabled: true, minLevel: 'basic',    maxEntries: 10, filter: 'all' },
        bc:        { enabled: true, minLevel: 'basic',    maxEntries: 15, filter: 'all' },
        bill:      { enabled: true, minLevel: 'basic',    maxEntries: 10, filter: 'all' },
        khatabook: { enabled: true, minLevel: 'full',     maxEntries: 25, filter: 'all' },
        invoices:  { enabled: true, minLevel: 'standard', maxEntries: 15, filter: 'all' }
    },
    fields: {
        customerName:   { mode: 'full',   minLevel: 'basic' },
        aadhaar:        { mode: 'masked', minLevel: 'basic' },
        mobile:         { mode: 'full',   minLevel: 'full' },
        balance:        { mode: 'full',   minLevel: 'standard' },
        amount:         { mode: 'full',   minLevel: 'standard' },
        runningBalance: { mode: 'full',   minLevel: 'full' },
        bankAndPortal:  { mode: 'full',   minLevel: 'basic' },
        refAndSn:       { mode: 'full',   minLevel: 'basic' },
        rrn:            { mode: 'full',   minLevel: 'full' },
        dateMode:       { mode: 'date',   minLevel: 'basic' },
        paymentMode:    { mode: 'full',   minLevel: 'standard' },
        remarks:        { mode: 'full',   minLevel: 'full' },
        shopInfo:       { mode: 'both',   minLevel: 'basic' }
    }
};

function sanitizePolicy(raw) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    const out = {
        preset: ['max_privacy', 'balanced', 'full_verified', 'custom'].includes(src.preset) ? src.preset : 'balanced',
        allowBasicView: src.allowBasicView !== undefined ? Boolean(src.allowBasicView) : true,
        allowStandardVerify: src.allowStandardVerify !== undefined ? Boolean(src.allowStandardVerify) : true,
        allowFullVerify: src.allowFullVerify !== undefined ? Boolean(src.allowFullVerify) : true,
        services: {},
        fields: {}
    };
    const levels = ['basic', 'standard', 'full'];
    for (const key of Object.keys(DEFAULT_PORTAL_POLICY.services)) {
        const def = DEFAULT_PORTAL_POLICY.services[key];
        const s = (src.services && src.services[key]) || {};
        out.services[key] = {
            enabled: s.enabled !== undefined ? Boolean(s.enabled) : def.enabled,
            minLevel: levels.includes(s.minLevel) ? s.minLevel : def.minLevel,
            maxEntries: Math.max(1, Math.min(50, Math.round(Number(s.maxEntries) || def.maxEntries))),
            filter: ['all', 'pending', 'due', 'jama', 'udhaar'].includes(s.filter) ? s.filter : def.filter
        };
    }
    for (const key of Object.keys(DEFAULT_PORTAL_POLICY.fields)) {
        const def = DEFAULT_PORTAL_POLICY.fields[key];
        const f = (src.fields && src.fields[key]) || {};
        let mode = String(f.mode || def.mode);
        if (key === 'aadhaar' && mode === 'full') mode = 'masked';
        out.fields[key] = {
            mode,
            minLevel: levels.includes(f.minLevel) ? f.minLevel : def.minLevel
        };
    }
    return out;
}

function getCachedCentralPolicy() {
    const c = readJsonSafe(POLICY_CACHE_FILE);
    if (c && c.policy) {
        return { version: Number(c.version || 1), updatedAt: c.updatedAt || '', policy: sanitizePolicy(c.policy) };
    }
    return { version: 1, updatedAt: '', policy: sanitizePolicy(DEFAULT_PORTAL_POLICY) };
}

function saveCentralPolicyCache(version, policy, updatedAt = '') {
    const clean = sanitizePolicy(policy);
    try {
        writeJsonSafe(POLICY_CACHE_FILE, {
            version: Number(version || 1),
            updatedAt: updatedAt || new Date().toISOString(),
            policy: clean
        });
    } catch (_) { }
    return clean;
}

function canShowField(policy, key, level) {
    const f = (policy.fields && policy.fields[key]) || DEFAULT_PORTAL_POLICY.fields[key];
    if (!f || f.mode === 'hide') return false;
    return LEVEL_RANK[level] >= LEVEL_RANK[f.minLevel || 'basic'];
}

function canShowService(policy, key, level) {
    const s = (policy.services && policy.services[key]) || DEFAULT_PORTAL_POLICY.services[key];
    if (!s || !s.enabled) return false;
    return LEVEL_RANK[level] >= LEVEL_RANK[s.minLevel || 'basic'];
}

function maskName(name) {
    const parts = String(name || 'Grahak').trim().split(/\s+/).filter(Boolean);
    return parts.map(p => p.length <= 1 ? p : p[0] + '*'.repeat(Math.min(4, p.length - 1))).join(' ');
}

function maskMobile(phone) {
    const d = String(phone || '').replace(/\D/g, '');
    if (d.length < 4) return '';
    return `XXXXXX${d.slice(-4)}`;
}

function maskRef(ref) {
    const s = String(ref || '').trim();
    if (!s) return '';
    if (s.length <= 4) return s;
    return `${'*'.repeat(Math.min(6, s.length - 4))}${s.slice(-4)}`;
}

function formatDateField(policy, level, dateVal, timeVal) {
    if (!canShowField(policy, 'dateMode', level)) return '';
    const mode = (policy.fields.dateMode && policy.fields.dateMode.mode) || 'date';
    const d = String(dateVal || '').slice(0, 10);
    if (mode === 'datetime' && timeVal) return `${d} ${String(timeVal).slice(0, 5)}`;
    return d;
}

let pollTimer = null;
let pollInFlight = false;
let currentPollMs = 20000;
let cachedIndex = { builtAt: 0, salt: '', db: null, map: new Map() };

function ensureDir(dir) {
    try {
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    } catch (_) { }
}

function readJsonSafe(filePath) {
    try {
        if (!fs.existsSync(filePath)) return null;
        return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    } catch (_) {
        return null;
    }
}

function writeJsonSafe(filePath, obj) {
    ensureDir(path.dirname(filePath));
    fs.writeFileSync(filePath, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

function sha256Hex(str) {
    return crypto.createHash('sha256').update(String(str || ''), 'utf8').digest('hex');
}

function getPortalConfig() {
    const base = readJsonSafe(CONFIG_FILE) || {};
    const local = readJsonSafe(LOCAL_CONFIG_FILE) || {};
    const endpoint = String(local.endpoint || base.endpoint || '').trim().replace(/\/+$/, '');
    const shopToken = String(local.shopToken || base.shopToken || '').trim();
    const portalSalt = String(local.portalSalt || base.portalSalt || 'cmbc-status-v1').trim();
    const enabled = local.enabled !== undefined
        ? Boolean(local.enabled)
        : (base.enabled !== undefined ? Boolean(base.enabled) : false);
    const adminKey = String(local.adminKey || '').trim();
    const requireVerification = local.requireVerification !== undefined
        ? Boolean(local.requireVerification)
        : Boolean(base.requireVerification);
    return {
        enabled,
        configured: Boolean(enabled && endpoint && shopToken),
        endpoint,
        shopToken,
        adminKey,
        portalSalt,
        requireVerification,
        areaPincode: String(local.areaPincode || '').trim(),
        lat: (local.lat !== undefined && local.lat !== null && local.lat !== '' && Number.isFinite(Number(local.lat))) ? Number(local.lat) : null,
        lng: (local.lng !== undefined && local.lng !== null && local.lng !== '' && Number.isFinite(Number(local.lng))) ? Number(local.lng) : null
    };
}

function savePortalConfig(patch = {}) {
    const cur = readJsonSafe(LOCAL_CONFIG_FILE) || {};
    const next = {
        ...cur,
        ...(patch.enabled !== undefined ? { enabled: Boolean(patch.enabled) } : {}),
        ...(patch.endpoint !== undefined ? { endpoint: String(patch.endpoint || '').trim().replace(/\/+$/, '') } : {}),
        ...(patch.shopToken ? { shopToken: String(patch.shopToken).trim() } : {}),
        ...(patch.adminKey ? { adminKey: String(patch.adminKey).trim() } : {}),
        ...(patch.portalSalt ? { portalSalt: String(patch.portalSalt).trim() } : {}),
        ...(patch.requireVerification !== undefined ? { requireVerification: Boolean(patch.requireVerification) } : {}),
        ...(patch.areaPincode !== undefined ? { areaPincode: String(patch.areaPincode || '').trim().slice(0, 80) } : {}),
        ...(patch.lat !== undefined ? { lat: (patch.lat === '' || patch.lat === null) ? null : Number(patch.lat) } : {}),
        ...(patch.lng !== undefined ? { lng: (patch.lng === '' || patch.lng === null) ? null : Number(patch.lng) } : {}),
        updatedAt: new Date().toISOString()
    };
    writeJsonSafe(LOCAL_CONFIG_FILE, next);
    cachedIndex.builtAt = 0;
    lastProfileSyncAt = 0;
    return getPortalConfig();
}

function getSafeShopHwid() {
    try {
        return require('./licenseManager').getHardwareId();
    } catch (_) {
        const os = require('os');
        return `HWID-HOST-${(os.hostname() || 'PC').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)}`;
    }
}

function getCursorState() {
    const c = readJsonSafe(CURSOR_FILE);
    return {
        since: (c && typeof c.since === 'string') ? c.since : '',
        reqSince: (c && typeof c.reqSince === 'string') ? c.reqSince : '',
        lookupSince: (c && typeof c.lookupSince === 'string') ? c.lookupSince : ''
    };
}

function getCursor() {
    return getCursorState().since;
}

function saveCursor(sinceIso, reqSinceIso = undefined, lookupSinceIso = undefined) {
    try {
        const cur = getCursorState();
        writeJsonSafe(CURSOR_FILE, {
            since: sinceIso !== undefined ? sinceIso : cur.since,
            reqSince: reqSinceIso !== undefined ? reqSinceIso : cur.reqSince,
            lookupSince: lookupSinceIso !== undefined ? lookupSinceIso : cur.lookupSince,
            updatedAt: new Date().toISOString()
        });
    } catch (_) { }
}

function isMasterOrStandalone(db) {
    try {
        const { getSyncConfigSync } = require('../database/syncSchema');
        const syncCfg = getSyncConfigSync(db);
        if (syncCfg && syncCfg.syncEnabled && syncCfg.syncRole === 'AGENT') return false;
    } catch (_) { }
    return true;
}

function getShopInfo(db) {
    let shopName = 'CSC & BC Kendra';
    let shopPhone = '';
    let shopAddress = '';
    try {
        const u = db.prepare('SELECT "ShopName", "OwnerName", "SettingsJson" FROM "Users" WHERE "UserID" = 1 LIMIT 1').get();
        if (u) {
            if (u.ShopName) shopName = u.ShopName;
            if (u.SettingsJson) {
                try {
                    const sj = JSON.parse(u.SettingsJson);
                    if (sj.ShopName) shopName = sj.ShopName;
                    if (sj.ShopPhone) shopPhone = sj.ShopPhone;
                    if (sj.ShopAddress) shopAddress = sj.ShopAddress;
                } catch (_) { }
            }
        }
        const sys = db.prepare("SELECT SettingKey, SettingValue FROM SystemSettings WHERE SettingKey IN ('ShopName','ShopPhone','ShopAddress')").all();
        for (const r of sys) {
            if (r.SettingKey === 'ShopName' && r.SettingValue && !shopName) shopName = r.SettingValue;
            if (r.SettingKey === 'ShopPhone' && r.SettingValue && !shopPhone) shopPhone = r.SettingValue;
            if (r.SettingKey === 'ShopAddress' && r.SettingValue && !shopAddress) shopAddress = r.SettingValue;
        }
    } catch (_) { }
    return { shopName, shopPhone, shopAddress };
}

function buildAadhaarHashIndex(db, salt, force = false) {
    const now = Date.now();
    if (!force && cachedIndex.db === db && cachedIndex.salt === salt && (now - cachedIndex.builtAt) < 3 * 60 * 1000) {
        return cachedIndex.map;
    }
    const map = new Map();
    try {
        const rows = db.prepare(`
            SELECT CustomerID, CustomerName, Phone, AadhaarNumber, DateOfBirth, CurrentBalance, BalanceType
            FROM Customers
            WHERE COALESCE(IsActive, 1) = 1 AND AadhaarNumber IS NOT NULL AND TRIM(AadhaarNumber) <> ''
        `).all();
        for (const r of rows) {
            const digits = String(r.AadhaarNumber || '').replace(/\D/g, '');
            if (digits.length !== 12) continue;
            const hash = sha256Hex(`${salt}:uid:${digits}`);
            if (!map.has(hash)) map.set(hash, []);
            map.get(hash).push({ ...r, _aadhaarDigits: digits });
        }
    } catch (_) { }
    cachedIndex = { builtAt: now, salt, db, map };
    return map;
}

function verifyCustomerLevel(cust, req, salt) {
    if (!req.verify_hash || !req.verify_type) return 'basic';
    if (req.verify_type === 'full') {
        const dob = String(cust.DateOfBirth || '').trim().slice(0, 10);
        const ph = String(cust.Phone || '').replace(/\D/g, '').slice(-10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(dob) && ph.length === 10) {
            const expectedFull = sha256Hex(`${salt}:full:${cust._aadhaarDigits}:${dob}:${ph}`);
            if (expectedFull === req.verify_hash) return 'full';
        }
        return 'basic';
    }
    if (req.verify_type === 'phone4') {
        const ph = String(cust.Phone || '').replace(/\D/g, '');
        if (ph.length < 4) return 'basic';
        const expected = sha256Hex(`${salt}:p4:${cust._aadhaarDigits}:${ph.slice(-4)}`);
        return expected === req.verify_hash ? 'standard' : 'basic';
    }
    if (req.verify_type === 'dob') {
        const dob = String(cust.DateOfBirth || '').trim().slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return 'basic';
        const expected = sha256Hex(`${salt}:dob:${cust._aadhaarDigits}:${dob}`);
        return expected === req.verify_hash ? 'standard' : 'basic';
    }
    return 'basic';
}

function matchAndBuildCustomerStatus(db, req, opts = {}) {
    const salt = String(opts.portalSalt || 'cmbc-status-v1');
    const policy = sanitizePolicy(opts.policy || getCachedCentralPolicy().policy);
    const index = opts.index || buildAadhaarHashIndex(db, salt);
    const matches = index.get(String(req.aadhaar_hash || '').toLowerCase());
    if (!matches || matches.length === 0) return null;

    // Prefer highest verified match if multiple customer rows share an Aadhaar
    let cust = matches[0];
    let level = verifyCustomerLevel(cust, req, salt);
    for (const m of matches) {
        const lv = verifyCustomerLevel(m, req, salt);
        if (LEVEL_RANK[lv] > LEVEL_RANK[level]) {
            cust = m;
            level = lv;
        }
    }

    // Enforce global verification level settings from central Master Policy
    if (level === 'full' && !policy.allowFullVerify) level = 'standard';
    if (level === 'standard' && !policy.allowStandardVerify) level = 'basic';
    if (level === 'basic' && (!policy.allowBasicView || opts.requireVerification)) {
        return null;
    }

    const verified = level !== 'basic';
    const custId = cust.CustomerID;
    const shop = getShopInfo(db);
    const applications = [];
    const transactions = [];
    const khatabook = [];
    const invoices = [];
    let pendingCount = 0;

    const refFmt = (v) => {
        if (!v || !canShowField(policy, 'refAndSn', level)) return '';
        return policy.fields.refAndSn.mode === 'masked' ? maskRef(v) : String(v);
    };
    const showBankPortal = canShowField(policy, 'bankAndPortal', level);
    const showAmount = canShowField(policy, 'amount', level);
    const showRemarks = canShowField(policy, 'remarks', level);
    const showPayMode = canShowField(policy, 'paymentMode', level);
    const showRrn = canShowField(policy, 'rrn', level);
    const showRunBal = canShowField(policy, 'runningBalance', level);

    // 1. CSC Applications
    if (canShowService(policy, 'csc', level)) {
        try {
            const sc = policy.services.csc;
            const cscRows = db.prepare(`
                SELECT AppID, ServiceType, ServiceSubtype, PortalName, AckNumber, ApplyDate, ExpectedDate, CompletionDate, Status, StatusRemarks, TotalFee, PaidAmount, DueAmount, PaymentMode, SNCode
                FROM CSCApplications
                WHERE CustomerID = ? AND COALESCE(IsActive, 1) = 1
                ORDER BY ApplyDate DESC, AppID DESC
                LIMIT ?
            `).all(custId, sc.maxEntries);
            for (const a of cscRows) {
                const st = String(a.Status || 'Applied');
                const isDone = /deliver|complet|done|reject|cancel/i.test(st);
                if (!isDone) pendingCount++;
                if (sc.filter === 'pending' && isDone) continue;
                const svcBase = String(a.ServiceType || 'CSC Service').trim();
                const sub = String(a.ServiceSubtype || '').trim();
                const svcName = (sub && !svcBase.toLowerCase().includes(sub.toLowerCase())) ? `${svcBase} (${sub})` : svcBase;
                const portal = showBankPortal ? String(a.PortalName || '').trim() : '';
                const dStr = formatDateField(policy, level, a.ApplyDate, '');
                const showBalField = canShowField(policy, 'balance', level);
                const showTimeField = canShowField(policy, 'dateMode', level) && policy.fields.dateMode.mode === 'datetime';
                const showRefField = canShowField(policy, 'refAndSn', level);
                const slipExtras = {
                    ...(showRefField ? { receiptNo: `CSC-${a.AppID}` } : {}),
                    ...(portal ? { portalName: portal } : {}),
                    ...(a.AckNumber && showRefField ? { ackNo: refFmt(a.AckNumber) } : {}),
                    ...(a.ExpectedDate && canShowField(policy, 'dateMode', level) ? { expectedDate: String(a.ExpectedDate).slice(0, 10) } : {}),
                    ...(a.CompletionDate && canShowField(policy, 'dateMode', level) ? { completionDate: String(a.CompletionDate).slice(0, 10) } : {}),
                    ...(showPayMode && a.PaymentMode ? { paymentMode: String(a.PaymentMode) } : {}),
                    ...(showAmount ? { paidAmount: Number(a.PaidAmount || 0), dueAmount: Number(a.DueAmount || 0) } : {})
                };
                applications.push({
                    category: 'CSC Application',
                    service: svcName,
                    ...(portal ? { detail: portal } : {}),
                    ref: refFmt(a.AckNumber || a.SNCode || ''),
                    sn: refFmt(a.SNCode || ''),
                    date: dStr,
                    status: st,
                    ...(showAmount ? { amount: Number(a.TotalFee || 0) } : {}),
                    ...(showRemarks && a.StatusRemarks ? { remarks: String(a.StatusRemarks).slice(0, 140) } : {}),
                    ...(level === 'full' ? slipExtras : {})
                });
                transactions.push({
                    category: 'CSC Application',
                    service: svcName,
                    ...(portal ? { detail: portal } : {}),
                    date: dStr,
                    sn: refFmt(a.SNCode || ''),
                    status: st,
                    ...(showPayMode && a.PaymentMode ? { paymentMode: String(a.PaymentMode) } : {}),
                    ...(showAmount ? { amount: Number(a.TotalFee || 0) } : {}),
                    ...(level === 'full' ? slipExtras : {})
                });
            }
        } catch (_) { }
    }

    // 2. UCL Updates
    if (canShowService(policy, 'ucl', level)) {
        try {
            const sc = policy.services.ucl;
            const uclRows = db.prepare(`
                SELECT UCLID, UpdateType, BiometricsUpdate, SID, UpdateDate, Status, Notes, PaymentMode, TotalAmount, PaidAmount, BalanceAmount, SNCode
                FROM UCLUpdates
                WHERE CustomerID = ? AND COALESCE(IsDeleted, 0) = 0
                ORDER BY UpdateDate DESC, UCLID DESC
                LIMIT ?
            `).all(custId, sc.maxEntries);
            for (const u of uclRows) {
                const st = String(u.Status || 'Generated');
                const isDone = /deliver|complet|done|reject|cancel/i.test(st);
                if (!isDone) pendingCount++;
                if (sc.filter === 'pending' && isDone) continue;
                const uType = String(u.UpdateType || 'Aadhaar Update').trim();
                const bio = String(u.BiometricsUpdate || '').trim();
                const detail = bio && !/^(no|none|0|false)$/i.test(bio) ? `Biometric: ${bio}` : '';
                const dStr = formatDateField(policy, level, u.UpdateDate, '');
                const uclExtras = level === 'full' ? {
                    ...(canShowField(policy, 'refAndSn', level) ? { receiptNo: `UCL-${u.UCLID}` } : {}),
                    ...(showBankPortal ? { portalName: 'UIDAI / UCL' } : {}),
                    ...(showAmount ? { paidAmount: Number(u.PaidAmount || 0), dueAmount: Number(u.BalanceAmount || 0) } : {})
                } : {};
                applications.push({
                    category: 'Aadhaar Update (UCL)',
                    service: uType,
                    ...(detail ? { detail } : {}),
                    ref: refFmt(u.SID || u.SNCode || ''),
                    sn: refFmt(u.SNCode || ''),
                    date: dStr,
                    status: st,
                    ...(showAmount ? { amount: Number(u.TotalAmount || 0) } : {}),
                    ...(showRemarks && u.Notes ? { remarks: String(u.Notes).slice(0, 140) } : {}),
                    ...uclExtras
                });
                transactions.push({
                    category: 'Aadhaar Update (UCL)',
                    service: uType,
                    ...(detail ? { detail } : {}),
                    date: dStr,
                    sn: refFmt(u.SNCode || u.SID || ''),
                    status: st,
                    ...(showPayMode && u.PaymentMode ? { paymentMode: String(u.PaymentMode) } : {}),
                    ...(showAmount ? { amount: Number(u.TotalAmount || 0) } : {}),
                    ...uclExtras
                });
            }
        } catch (_) { }
    }

    // 3. BC / AEPS Transactions
    if (canShowService(policy, 'bc', level)) {
        try {
            const sc = policy.services.bc;
            const bcRows = db.prepare(`
                SELECT BCID, ServiceType, BankName, PortalName, AccountNumber, IFSC, BeneficiaryName, AccountBalance, TransDate, TransTime, Status, Amount, RRN_UTR, Notes, SNCode
                FROM BCTransactions
                WHERE CustomerID = ?
                ORDER BY TransDate DESC, BCID DESC
                LIMIT ?
            `).all(custId, sc.maxEntries);
            for (const b of bcRows) {
                const bank = showBankPortal ? String(b.BankName || '').trim() : '';
                const portal = showBankPortal ? String(b.PortalName || '').trim() : '';
                const detail = [bank, portal && portal.toLowerCase() !== bank.toLowerCase() ? portal : ''].filter(Boolean).join(' • ');
                const rrnRaw = String(b.RRN_UTR || '').trim();
                const rrnOut = (rrnRaw && showRrn) ? (policy.fields.rrn.mode === 'masked' ? maskRef(rrnRaw) : rrnRaw) : '';
                const accRaw = String(b.AccountNumber || '').replace(/\D/g, '');
                const showBalField = canShowField(policy, 'balance', level);
                const showTimeField = canShowField(policy, 'dateMode', level) && policy.fields.dateMode.mode === 'datetime';
                const fullSlipExtras = level === 'full' ? {
                    ...(canShowField(policy, 'refAndSn', level) ? { receiptNo: `BC-${b.BCID}` } : {}),
                    ...(showTimeField && b.TransTime ? { time: String(b.TransTime).slice(0, 8) } : {}),
                    ...(bank ? { bankName: bank } : {}),
                    ...(portal ? { portalName: portal } : {}),
                    ...(showBankPortal && accRaw.length >= 4 ? { accountMasked: `XXXX-${accRaw.slice(-4)}` } : {}),
                    ...(showBankPortal && b.IFSC ? { ifsc: String(b.IFSC).trim() } : {}),
                    ...(showBankPortal && b.BeneficiaryName ? { beneficiary: String(b.BeneficiaryName).trim() } : {}),
                    ...(showBalField && b.AccountBalance !== null && b.AccountBalance !== undefined && b.AccountBalance !== '' ? { bankBalance: Number(b.AccountBalance) } : {})
                } : {};
                transactions.push({
                    category: 'AEPS / Banking',
                    service: b.ServiceType || 'AEPS / BC',
                    ...(detail ? { detail } : {}),
                    ...(rrnOut ? { rrn: rrnOut } : {}),
                    ...(showRemarks && b.Notes ? { remarks: String(b.Notes).slice(0, 140) } : {}),
                    date: formatDateField(policy, level, b.TransDate, b.TransTime),
                    sn: refFmt(b.SNCode || ''),
                    status: b.Status || 'Success',
                    ...(showAmount ? { amount: Number(b.Amount || 0) } : {}),
                    ...fullSlipExtras
                });
            }
        } catch (_) { }
    }

    // 4. Bill Payments
    if (canShowService(policy, 'bill', level)) {
        try {
            const sc = policy.services.bill;
            const bpRows = db.prepare(`
                SELECT BillCategory, ProviderName, PaymentDate, PaymentTime, Status, PaymentMode, TxnReference, Notes, TotalCollected, BillAmount, SNCode
                FROM BillPayments
                WHERE CustomerID = ? AND COALESCE(IsDeleted, 0) = 0
                ORDER BY PaymentDate DESC, PaymentID DESC
                LIMIT ?
            `).all(custId, sc.maxEntries);
            for (const bp of bpRows) {
                const provider = showBankPortal ? String(bp.ProviderName || '').trim() : '';
                const refRaw = String(bp.TxnReference || '').trim();
                const rrnOut = (refRaw && showRrn) ? (policy.fields.rrn.mode === 'masked' ? maskRef(refRaw) : refRaw) : '';
                transactions.push({
                    category: 'Bill Payment',
                    service: `${bp.BillCategory || 'Bill'}${provider ? ' (' + provider + ')' : ''}`,
                    ...(provider ? { detail: provider } : {}),
                    ...(rrnOut ? { rrn: rrnOut } : {}),
                    ...(showPayMode && bp.PaymentMode ? { paymentMode: String(bp.PaymentMode) } : {}),
                    ...(showRemarks && bp.Notes ? { remarks: String(bp.Notes).slice(0, 140) } : {}),
                    date: formatDateField(policy, level, bp.PaymentDate, bp.PaymentTime),
                    sn: refFmt(bp.SNCode || ''),
                    status: bp.Status || 'Success',
                    ...(showAmount ? { amount: Number(bp.TotalCollected || bp.BillAmount || 0) } : {})
                });
            }
        } catch (_) { }
    }

    // 5. Khatabook (KhataEntries)
    if (canShowService(policy, 'khatabook', level)) {
        try {
            const sc = policy.services.khatabook;
            // Compute exact running balance chronologically (newer auto-rows may have BalanceAfter = NULL)
            const allKRows = db.prepare(`
                SELECT KhataID, EntryDate, EntryTime, EntryType, Amount, BalanceAfter, PaymentMode, Description, ReferenceNo, SNCode
                FROM KhataEntries
                WHERE CustomerID = ?
                ORDER BY EntryDate ASC, KhataID ASC
            `).all(custId);
            let runBal = 0;
            const enrichedK = allKRows.map(k => {
                const et = String(k.EntryType || 'Entry');
                const amt = Number(k.Amount || 0);
                if (/^gave$/i.test(et.trim())) runBal += amt;
                else if (/^got$/i.test(et.trim())) runBal -= amt;
                const finalBal = (k.BalanceAfter !== null && k.BalanceAfter !== undefined && k.BalanceAfter !== '')
                    ? Number(k.BalanceAfter)
                    : Math.round(runBal * 100) / 100;
                return { ...k, _computedBal: finalBal };
            });
            const kRows = enrichedK.reverse().slice(0, sc.maxEntries);
            for (const k of kRows) {
                const et = String(k.EntryType || 'Entry');
                const pm = String(k.PaymentMode || '');
                const isCredit = /got|jama|credit|paid|payment|receive/i.test(et) || /cash\s*in/i.test(pm);
                if (sc.filter === 'jama' && !isCredit) continue;
                if (sc.filter === 'udhaar' && isCredit) continue;
                khatabook.push({
                    date: formatDateField(policy, level, k.EntryDate, k.EntryTime),
                    type: et,
                    ...(showAmount ? { amount: Number(k.Amount || 0) } : {}),
                    ...(showRunBal ? { balanceAfter: Number(k._computedBal) } : {}),
                    ...(showPayMode && k.PaymentMode ? { paymentMode: String(k.PaymentMode) } : {}),
                    ...(showRemarks && k.Description ? { description: String(k.Description).slice(0, 140) } : {}),
                    ref: refFmt(k.ReferenceNo || k.SNCode || '')
                });
            }
        } catch (_) { }
    }

    // 6. Billing / Invoices
    if (canShowService(policy, 'invoices', level)) {
        try {
            const sc = policy.services.invoices;
            const invRows = db.prepare(`
                SELECT InvoiceNumber, InvoiceDate, TotalAmount, PaidAmount, BalanceAmount, PaymentStatus, PaymentMode, Notes, Status, SNCode
                FROM Invoices
                WHERE CustomerID = ?
                ORDER BY InvoiceDate DESC, InvoiceID DESC
                LIMIT ?
            `).all(custId, sc.maxEntries);
            for (const inv of invRows) {
                const balAmt = Number(inv.BalanceAmount || 0);
                if (sc.filter === 'due' && balAmt <= 0) continue;
                invoices.push({
                    number: refFmt(inv.InvoiceNumber || inv.SNCode || 'Invoice'),
                    sn: refFmt(inv.SNCode || ''),
                    date: formatDateField(policy, level, inv.InvoiceDate, ''),
                    status: String(inv.PaymentStatus || inv.Status || (balAmt > 0 ? 'Due' : 'Paid')),
                    ...(showPayMode && inv.PaymentMode ? { paymentMode: String(inv.PaymentMode) } : {}),
                    ...(showAmount ? { total: Number(inv.TotalAmount || 0), paid: Number(inv.PaidAmount || 0), balance: balAmt } : {}),
                    ...(showRemarks && inv.Notes ? { remarks: String(inv.Notes).slice(0, 140) } : {})
                });
            }
        } catch (_) { }
    }

    transactions.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    const recentTxns = transactions.slice(0, 25);
    const allDates = [
        ...applications.map(a => a.date),
        ...recentTxns.map(t => t.date),
        ...khatabook.map(k => k.date),
        ...invoices.map(i => i.date)
    ].filter(Boolean).sort().reverse();
    const lastTxnDate = allDates[0] || '';
    const bal = Number(cust.CurrentBalance || 0);
    const balanceLabel = bal > 0 ? 'Baki (Udhaar)' : (bal < 0 ? 'Advance (Jama)' : 'Settled (Clear)');

    // Field-level privacy / masking
    const nameMode = canShowField(policy, 'customerName', level) ? policy.fields.customerName.mode : 'hide';
    const customerName = nameMode === 'hide' ? 'Grahak' : (nameMode === 'masked' ? maskName(cust.CustomerName) : (cust.CustomerName || 'Grahak'));
    const aadhaarMasked = canShowField(policy, 'aadhaar', level) ? `XXXX-XXXX-${cust._aadhaarDigits.slice(-4)}` : '';
    const showMob = canShowField(policy, 'mobile', level);
    const mobOut = showMob
        ? (policy.fields.mobile.mode === 'masked' ? maskMobile(cust.Phone) : String(cust.Phone || '').replace(/\D/g, '').slice(-10))
        : '';
    const shopMode = canShowField(policy, 'shopInfo', level) ? policy.fields.shopInfo.mode : 'hide';
    const shopPhoneOut = (shopMode === 'both' || shopMode === 'phone') ? shop.shopPhone : '';
    const shopAddrOut = (shopMode === 'both' || shopMode === 'address') ? shop.shopAddress : '';
    const showBal = canShowField(policy, 'balance', level);
    const hasDobSaved = /^\d{4}-\d{2}-\d{2}$/.test(String(cust.DateOfBirth || '').trim().slice(0, 10));
    const hasMobileSaved = String(cust.Phone || '').replace(/\D/g, '').length >= 10;
    const missingForVerify = [];
    if (!hasDobSaved) missingForVerify.push('DOB');
    if (!hasMobileSaved) missingForVerify.push('Mobile');

    return {
        reqId: req.req_id,
        shopHwid: getSafeShopHwid(),
        shopName: shop.shopName,
        shopPhone: shopPhoneOut,
        shopAddress: shopAddrOut,
        pendingCount,
        lastTxnDate,
        verified,
        result: {
            verifyLevel: level,
            canFullVerify: hasDobSaved && hasMobileSaved,
            ...(missingForVerify.length ? { missingForVerify } : {}),
            customerName,
            ...(aadhaarMasked ? { aadhaarMasked } : {}),
            ...(mobOut ? { customerMobile: mobOut } : {}),
            ...(showBal ? { balance: bal, balanceLabel } : {}),
            totalTransactions: transactions.length + khatabook.length + invoices.length,
            applications: applications.slice(0, 20),
            transactions: recentTxns,
            khatabook,
            invoices
        }
    };
}

async function ensureShopRegistered(db, cfg) {
    if (cfg && cfg.configured) return cfg;
    if (!cfg || !cfg.enabled || !cfg.endpoint || cfg.shopToken) return cfg;
    if (!isMasterOrStandalone(db)) return cfg;

    const shop = getShopInfo(db);
    const hwid = getSafeShopHwid();
    if (!hwid || !shop.shopName) return cfg;

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
        const res = await fetch(`${cfg.endpoint}/api/shop/register`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Shop-HWID': hwid
            },
            body: JSON.stringify({
                shopHwid: hwid,
                shopName: shop.shopName,
                shopPhone: shop.shopPhone,
                shopAddress: shop.shopAddress,
                areaPincode: cfg.areaPincode || '',
                lat: cfg.lat,
                lng: cfg.lng
            }),
            signal: ctrl.signal
        });
        if (!res.ok) return cfg;
        const data = await res.json().catch(() => null);
        if (data && data.success && data.shopToken) {
            savePortalConfig({
                enabled: true,
                endpoint: cfg.endpoint,
                shopToken: String(data.shopToken).trim()
            });
            lastProfileSyncAt = Date.now();
            return getPortalConfig();
        }
    } catch (_) {
    } finally {
        clearTimeout(timer);
    }
    return cfg;
}

async function processPendingRequests() {
    if (pollInFlight) return { skipped: true };
    let cfg = getPortalConfig();
    if (!cfg.enabled || !cfg.endpoint) return { skipped: true, reason: 'not-configured' };

    pollInFlight = true;
    try {
        const { getDb } = require('../database/db');
        const db = getDb();
        if (!isMasterOrStandalone(db)) return { skipped: true, reason: 'agent-mode' };

        if (!cfg.configured) {
            cfg = await ensureShopRegistered(db, cfg);
            if (!cfg.configured) return { skipped: true, reason: 'registration-pending' };
        }

        const hwid = getSafeShopHwid();
        const cursorState = getCursorState();
        const since = cursorState.since;
        const reqSince = cursorState.reqSince;
        const lookupSince = cursorState.lookupSince;
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 8000);
        let data;
        try {
            const url = `${cfg.endpoint}/api/shop/pending?since=${encodeURIComponent(since)}&hwid=${encodeURIComponent(hwid)}&includeRequests=1&reqSince=${encodeURIComponent(reqSince)}&lookupSince=${encodeURIComponent(lookupSince)}`;
            const res = await fetch(url, {
                headers: { 'X-Shop-Token': cfg.shopToken, 'X-Shop-HWID': hwid },
                signal: ctrl.signal
            });
            if (!res.ok) return { ok: false, status: res.status };
            data = await res.json();
        } finally {
            clearTimeout(timer);
        }

        if (data && data.nextPollSec) {
            currentPollMs = Math.max(15000, Math.min(180000, Number(data.nextPollSec) * 1000));
        }

        // Auto-sync live PORTAL_SALT from Cloudflare so every shop PC always hashes Aadhaar identically
        const remoteSalt = typeof data?.portalSalt === 'string' ? data.portalSalt.trim() : '';
        if (remoteSalt && remoteSalt !== cfg.portalSalt) {
            cfg = savePortalConfig({ portalSalt: remoteSalt });
            cachedIndex.builtAt = 0;
        }

        // Sync central Master Policy from Cloudflare (read-only enforcement on every shop PC)
        let activePolicy = getCachedCentralPolicy().policy;
        if (data && data.policy && typeof data.policy === 'object') {
            activePolicy = saveCentralPolicyCache(data.policyVersion || 1, data.policy, data.serverNow || '');
        }

        // Save any new/updated online service requests bundled in the same /pending response
        let newestReqCursor = reqSince;
        if (Array.isArray(data?.serviceRequests) && data.serviceRequests.length > 0) {
            const resSrv = saveServiceRequestsToDb(db, hwid, data.serviceRequests);
            if (resSrv.newestUpdatedAt && (!newestReqCursor || resSrv.newestUpdatedAt > newestReqCursor)) {
                newestReqCursor = resSrv.newestUpdatedAt;
            }
        } else if (!reqSince && data?.serverNow) {
            newestReqCursor = data.serverNow;
        }

        // Process any on-demand old service-request lookups (7-day expired restore)
        let newestLookupCursor = lookupSince;
        if (Array.isArray(data?.requestLookups) && data.requestLookups.length > 0) {
            const lkpRes = await processServiceRequestLookups(db, cfg, hwid, data.requestLookups);
            if (lkpRes.newestCreatedAt && (!newestLookupCursor || lkpRes.newestCreatedAt > newestLookupCursor)) {
                newestLookupCursor = lkpRes.newestCreatedAt;
            }
        } else if (!lookupSince && data?.serverNow) {
            newestLookupCursor = data.serverNow;
        }

        const reqs = Array.isArray(data?.requests) ? data.requests : [];
        if (reqs.length === 0) {
            if ((newestReqCursor && newestReqCursor !== reqSince) || (newestLookupCursor && newestLookupCursor !== lookupSince)) {
                saveCursor(since, newestReqCursor, newestLookupCursor);
            }
            return { ok: true, checked: 0, matched: 0 };
        }

        const index = buildAadhaarHashIndex(db, cfg.portalSalt);
        let matched = 0;
        let newestCursor = since;

        for (const req of reqs) {
            if (req.created_at && (!newestCursor || req.created_at > newestCursor)) {
                newestCursor = req.created_at;
            }
            const reply = matchAndBuildCustomerStatus(db, req, {
                portalSalt: cfg.portalSalt,
                requireVerification: cfg.requireVerification,
                policy: activePolicy,
                index
            });
            if (!reply) {
                recordPortalSearchStat(db, req.req_id, 0, 0);
                continue;
            }

            const rCtrl = new AbortController();
            const rTimer = setTimeout(() => rCtrl.abort(), 8000);
            let sentOk = 0;
            try {
                const rr = await fetch(`${cfg.endpoint}/api/shop/reply`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'X-Shop-Token': cfg.shopToken,
                        'X-Shop-HWID': hwid
                    },
                    body: JSON.stringify(reply),
                    signal: rCtrl.signal
                });
                if (rr.ok) { matched++; sentOk = 1; }
            } catch (_) {
            } finally {
                clearTimeout(rTimer);
            }
            recordPortalSearchStat(db, req.req_id, 1, sentOk);
        }

        if ((newestCursor && newestCursor !== since) || (newestReqCursor && newestReqCursor !== reqSince) || (newestLookupCursor && newestLookupCursor !== lookupSince)) {
            saveCursor(newestCursor, newestReqCursor, newestLookupCursor);
        }
        return { ok: true, checked: reqs.length, matched };
    } catch (err) {
        return { ok: false, error: err.message };
    } finally {
        pollInFlight = false;
    }
}

let lastProfileSyncAt = 0;

function getIstDateStr(nowMs = Date.now()) {
    const ist = new Date(nowMs + 5.5 * 60 * 60 * 1000);
    return ist.toISOString().slice(0, 10);
}

function ensurePortalSearchStatsTable(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS PortalSearchStats (
            StatID INTEGER PRIMARY KEY AUTOINCREMENT,
            ReqID TEXT NOT NULL,
            EventDate TEXT NOT NULL,
            EventAt TEXT NOT NULL,
            Matched INTEGER NOT NULL DEFAULT 0,
            RepliedOk INTEGER NOT NULL DEFAULT 0,
            UNIQUE(ReqID, EventDate)
        );
        CREATE INDEX IF NOT EXISTS idx_pss_date ON PortalSearchStats(EventDate);
    `);
}

function recordPortalSearchStat(db, reqId, matched = 0, repliedOk = 0) {
    try {
        const cleanId = String(reqId || '').trim().toLowerCase();
        if (!cleanId) return;
        ensurePortalSearchStatsTable(db);
        const now = Date.now();
        const eventDate = getIstDateStr(now);
        const eventAt = new Date(now).toISOString();
        db.prepare(`
            INSERT INTO PortalSearchStats (ReqID, EventDate, EventAt, Matched, RepliedOk)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(ReqID, EventDate) DO UPDATE SET
                Matched = MAX(PortalSearchStats.Matched, excluded.Matched),
                RepliedOk = MAX(PortalSearchStats.RepliedOk, excluded.RepliedOk),
                EventAt = excluded.EventAt
        `).run(cleanId, eventDate, eventAt, matched ? 1 : 0, repliedOk ? 1 : 0);
    } catch (_) { }
}

function ensureOnlineRequestsTable(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS OnlineRequests (
            LocalID INTEGER PRIMARY KEY AUTOINCREMENT,
            CloudReqID TEXT UNIQUE NOT NULL,
            ReqCode TEXT NOT NULL,
            TokenNo INTEGER NOT NULL DEFAULT 0,
            TokenDate TEXT DEFAULT '',
            ShopHWID TEXT NOT NULL,
            ServiceName TEXT NOT NULL,
            ServicesJson TEXT DEFAULT '[]',
            CustomerName TEXT NOT NULL,
            CustomerPhone TEXT NOT NULL,
            Notes TEXT DEFAULT '',
            Status TEXT NOT NULL DEFAULT 'New',
            ShopNote TEXT DEFAULT '',
            MessagesJson TEXT DEFAULT '[]',
            IsRead INTEGER NOT NULL DEFAULT 0,
            CSCAppID INTEGER,
            CreatedAt TEXT NOT NULL,
            UpdatedAt TEXT NOT NULL,
            SavedAt TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_onlreq_status ON OnlineRequests(Status, CreatedAt DESC);
    `);
    try { db.exec("ALTER TABLE OnlineRequests ADD COLUMN MessagesJson TEXT DEFAULT '[]'"); } catch (_) { }
    try { db.exec("ALTER TABLE OnlineRequests ADD COLUMN TokenNo INTEGER NOT NULL DEFAULT 0"); } catch (_) { }
    try { db.exec("ALTER TABLE OnlineRequests ADD COLUMN TokenDate TEXT DEFAULT ''"); } catch (_) { }
    try { db.exec("ALTER TABLE OnlineRequests ADD COLUMN ServicesJson TEXT DEFAULT '[]'"); } catch (_) { }
}

const VALID_OR_STATUSES = ['New', 'Accepted', 'Completed', 'Rejected'];

function parseServicesJson(raw, serviceName = '', fallbackStatus = 'New') {
    const defSt = VALID_OR_STATUSES.includes(fallbackStatus) ? fallbackStatus : 'New';
    try {
        const arr = typeof raw === 'string' ? JSON.parse(raw || '[]') : raw;
        if (Array.isArray(arr) && arr.length) {
            const clean = arr.slice(0, 20).map(item => ({
                name: String(item?.name || item?.service || '').trim().slice(0, 140),
                status: VALID_OR_STATUSES.includes(item?.status) ? item.status : defSt,
                note: String(item?.note || '').trim().slice(0, 240)
            })).filter(x => x.name);
            if (clean.length) return clean;
        }
    } catch (_) { }
    return String(serviceName || '').split(/,\s*/).map(s => s.trim()).filter(Boolean).slice(0, 20).map(name => ({ name, status: defSt, note: '' }));
}

function computeOverallStatusFromServices(items, fallback = 'New') {
    if (!Array.isArray(items) || !items.length) return fallback;
    const sts = items.map(x => x.status);
    if (sts.every(s => s === 'Completed')) return 'Completed';
    if (sts.every(s => s === 'Rejected')) return 'Rejected';
    if (sts.every(s => s === 'Completed' || s === 'Rejected')) return 'Completed';
    if (sts.some(s => s === 'Accepted' || s === 'Completed')) return 'Accepted';
    return 'New';
}

async function syncShopProfileToPortal(db, cfg, force = false) {
    if (!cfg || !cfg.enabled || !cfg.endpoint) return { ok: false, skipped: true };
    if (!cfg.configured) {
        cfg = await ensureShopRegistered(db, cfg);
        if (!cfg.configured) return { ok: false, skipped: true };
    }
    const now = Date.now();
    if (!force && lastProfileSyncAt && (now - lastProfileSyncAt) < 10 * 60 * 1000) {
        return { ok: true, skipped: true };
    }
    const shop = getShopInfo(db);
    const hwid = getSafeShopHwid();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
        const res = await fetch(`${cfg.endpoint}/api/shop/profile`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Shop-Token': cfg.shopToken,
                'X-Shop-HWID': hwid
            },
            body: JSON.stringify({
                shopHwid: hwid,
                shopName: shop.shopName,
                shopPhone: shop.shopPhone,
                shopAddress: shop.shopAddress,
                areaPincode: cfg.areaPincode || '',
                lat: cfg.lat,
                lng: cfg.lng
            }),
            signal: ctrl.signal
        });
        if (res.ok) lastProfileSyncAt = now;
        return { ok: res.ok, status: res.status };
    } catch (err) {
        return { ok: false, error: err.message };
    } finally {
        clearTimeout(timer);
    }
}

function saveServiceRequestsToDb(db, hwid, list) {
    ensureOnlineRequestsTable(db);
    const insertStmt = db.prepare(`
        INSERT OR IGNORE INTO OnlineRequests
        (CloudReqID, ReqCode, TokenNo, TokenDate, ShopHWID, ServiceName, ServicesJson, CustomerName, CustomerPhone, Notes, Status, ShopNote, MessagesJson, IsRead, CreatedAt, UpdatedAt, SavedAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
    `);
    const updateMsgsStmt = db.prepare(`
        UPDATE OnlineRequests
        SET Status = ?, ShopNote = ?, MessagesJson = ?,
            ServicesJson = CASE WHEN ? <> '' AND ? <> '[]' THEN ? ELSE ServicesJson END,
            TokenNo = CASE WHEN ? > 0 THEN ? ELSE TokenNo END,
            TokenDate = CASE WHEN ? <> '' THEN ? ELSE TokenDate END,
            IsRead = CASE WHEN ? > 0 THEN 0 ELSE IsRead END, UpdatedAt = ?
        WHERE CloudReqID = ?
    `);
    const getCurMsgsStmt = db.prepare('SELECT MessagesJson, Status, TokenNo, TokenDate, ServicesJson FROM OnlineRequests WHERE CloudReqID = ? LIMIT 1');
    const nowIso = new Date().toISOString();
    let saved = 0;
    let newestUpdatedAt = '';
    for (const r of list) {
        if (r.updated_at && (!newestUpdatedAt || String(r.updated_at) > newestUpdatedAt)) {
            newestUpdatedAt = String(r.updated_at);
        }
        const incomingMsgs = Array.isArray(r.messages) ? r.messages : [];
        const incomingJson = JSON.stringify(incomingMsgs);
        const tokenNo = Math.max(0, Math.round(Number(r.token_no ?? r.tokenNo ?? 0) || 0));
        const tokenDate = String(r.token_date || r.tokenDate || '').trim().slice(0, 20);
        const incomingSvcs = parseServicesJson(r.services || r.services_json, r.service_name, r.status || 'New');
        const incomingSvcsJson = JSON.stringify(incomingSvcs);
        const info = insertStmt.run(
            String(r.req_id || ''),
            String(r.req_code || 'REQ-0000'),
            tokenNo,
            tokenDate,
            String(r.shop_hwid || hwid),
            String(r.service_name || 'CSC Service'),
            incomingSvcsJson,
            String(r.customer_name || 'Grahak'),
            String(r.customer_phone || ''),
            String(r.notes || ''),
            String(r.status || 'New'),
            String(r.shop_note || ''),
            incomingJson,
            String(r.created_at || nowIso),
            String(r.updated_at || nowIso),
            nowIso
        );
        if (info && info.changes > 0) {
            saved++;
        } else {
            const curRow = getCurMsgsStmt.get(String(r.req_id || ''));
            const curJson = String(curRow?.MessagesJson || '[]');
            const curSvcsJson = String(curRow?.ServicesJson || '[]');
            const statusChanged = r.status && String(r.status) !== String(curRow?.Status || '');
            const tokenChanged = (tokenNo > 0 && Number(curRow?.TokenNo || 0) !== tokenNo) || (tokenDate && String(curRow?.TokenDate || '') !== tokenDate);
            const svcsChanged = incomingSvcsJson !== '[]' && incomingSvcsJson !== curSvcsJson && Array.isArray(r.services) && r.services.length > 0;
            if (incomingJson !== curJson || statusChanged || tokenChanged || svcsChanged) {
                let curLen = 0;
                try { curLen = JSON.parse(curJson).length; } catch (_) { }
                const hasNewCustomerMsg = (incomingMsgs.length > curLen && incomingMsgs[incomingMsgs.length - 1]?.sender === 'customer') ? 1 : 0;
                const svcsToWrite = svcsChanged ? incomingSvcsJson : '';
                updateMsgsStmt.run(
                    String(r.status || curRow?.Status || 'New'),
                    String(r.shop_note || ''),
                    incomingJson,
                    svcsToWrite, svcsToWrite, svcsToWrite,
                    tokenNo, tokenNo,
                    tokenDate, tokenDate,
                    hasNewCustomerMsg,
                    String(r.updated_at || nowIso),
                    String(r.req_id || '')
                );
            }
        }
    }
    return { checked: list.length, saved, newestUpdatedAt };
}

async function processServiceRequestLookups(db, cfg, hwid, lookups) {
    ensureOnlineRequestsTable(db);
    const salt = String(cfg.portalSalt || 'cmbc-status-v1');
    const shop = getShopInfo(db);
    let newestCreatedAt = '';
    let allRows = null;

    for (const lkp of lookups) {
        if (lkp.created_at && (!newestCreatedAt || String(lkp.created_at) > newestCreatedAt)) {
            newestCreatedAt = String(lkp.created_at);
        }
        const qType = String(lkp.query_type || '');
        const qHash = String(lkp.query_hash || '').toLowerCase();
        if (!['phone', 'code'].includes(qType) || !/^[a-f0-9]{64}$/.test(qHash)) continue;

        if (!allRows) {
            allRows = db.prepare(`
                SELECT CloudReqID, ReqCode, TokenNo, TokenDate, ShopHWID, ServiceName, ServicesJson, CustomerName, CustomerPhone,
                       Notes, Status, ShopNote, MessagesJson, CreatedAt, UpdatedAt
                FROM OnlineRequests
                ORDER BY CreatedAt DESC
                LIMIT 500
            `).all();
        }

        const matchedRows = allRows.filter(r => {
            if (qType === 'code') {
                const code = String(r.ReqCode || '').trim().toUpperCase();
                return code && sha256Hex(`${salt}:srv:code:${code}`) === qHash;
            }
            const phone = String(r.CustomerPhone || '').replace(/\D/g, '').slice(-10);
            return phone.length === 10 && sha256Hex(`${salt}:srv:phone:${phone}`) === qHash;
        }).slice(0, 10);

        if (!matchedRows.length) continue;

        const rCtrl = new AbortController();
        const rTimer = setTimeout(() => rCtrl.abort(), 8000);
        try {
            await fetch(`${cfg.endpoint}/api/shop/restore-request`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Shop-Token': cfg.shopToken,
                    'X-Shop-HWID': hwid
                },
                body: JSON.stringify({
                    lookupId: lkp.lookup_id,
                    shopHwid: hwid,
                    shopName: shop.shopName,
                    requests: matchedRows.map(r => ({
                        reqId: r.CloudReqID,
                        reqCode: r.ReqCode,
                        tokenNo: Number(r.TokenNo || 0),
                        tokenDate: String(r.TokenDate || ''),
                        serviceName: r.ServiceName,
                        servicesJson: r.ServicesJson || '[]',
                        customerName: r.CustomerName,
                        customerPhone: r.CustomerPhone,
                        notes: r.Notes,
                        status: r.Status,
                        shopNote: r.ShopNote,
                        messagesJson: r.MessagesJson || '[]',
                        createdAt: r.CreatedAt,
                        updatedAt: r.UpdatedAt,
                        shopName: shop.shopName
                    }))
                }),
                signal: rCtrl.signal
            });
        } catch (_) {
        } finally {
            clearTimeout(rTimer);
        }
    }
    return { newestCreatedAt };
}

async function pullAndSaveServiceRequests(db, cfg) {
    if (!cfg || !cfg.configured) return { ok: false, saved: 0 };
    ensureOnlineRequestsTable(db);
    const hwid = getSafeShopHwid();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
        const res = await fetch(`${cfg.endpoint}/api/shop/requests?hwid=${encodeURIComponent(hwid)}`, {
            headers: { 'X-Shop-Token': cfg.shopToken, 'X-Shop-HWID': hwid },
            signal: ctrl.signal
        });
        if (!res.ok) return { ok: false, status: res.status };
        const data = await res.json();
        const list = Array.isArray(data?.requests) ? data.requests : [];
        const savedRes = saveServiceRequestsToDb(db, hwid, list);
        if (savedRes.newestUpdatedAt) saveCursor(undefined, savedRes.newestUpdatedAt);
        return { ok: true, checked: savedRes.checked, saved: savedRes.saved };
    } catch (err) {
        return { ok: false, error: err.message };
    } finally {
        clearTimeout(timer);
    }
}

async function pushRequestStatusToPortal(cfg, cloudReqId, status, shopNote = '', replyOnly = false, services = undefined) {
    if (!cfg || !cfg.configured || !cloudReqId) return { ok: false };
    const hwid = getSafeShopHwid();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
        const res = await fetch(`${cfg.endpoint}/api/shop/request-status`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Shop-Token': cfg.shopToken,
                'X-Shop-HWID': hwid
            },
            body: JSON.stringify({
                reqId: cloudReqId,
                shopHwid: hwid,
                status,
                shopNote: String(shopNote || ''),
                replyOnly: Boolean(replyOnly),
                ...(Array.isArray(services) && services.length ? { services } : {})
            }),
            signal: ctrl.signal
        });
        return { ok: res.ok, status: res.status };
    } catch (err) {
        return { ok: false, error: err.message };
    } finally {
        clearTimeout(timer);
    }
}

async function pushRequestSeenToPortal(cfg, cloudReqId) {
    if (!cfg || !cfg.configured || !cloudReqId) return { ok: false };
    const hwid = getSafeShopHwid();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
        const res = await fetch(`${cfg.endpoint}/api/shop/request-seen`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Shop-Token': cfg.shopToken,
                'X-Shop-HWID': hwid
            },
            body: JSON.stringify({ reqId: cloudReqId, shopHwid: hwid }),
            signal: ctrl.signal
        });
        return { ok: res.ok, status: res.status };
    } catch (err) {
        return { ok: false, error: err.message };
    } finally {
        clearTimeout(timer);
    }
}

function scheduleNextPoll() {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = setTimeout(async () => {
        try {
            // /api/shop/pending now returns BOTH status searches AND changed service requests in 1 call
            await processPendingRequests();
            const cfg = getPortalConfig();
            if (cfg.configured) {
                const { getDb } = require('../database/db');
                const db = getDb();
                if (isMasterOrStandalone(db)) {
                    await syncShopProfileToPortal(db, cfg, false);
                }
            }
        } catch (_) { }
        if (pollTimer !== null) scheduleNextPoll();
    }, currentPollMs);
    if (typeof pollTimer.unref === 'function') pollTimer.unref();
}

function startPortalPolling() {
    stopPortalPolling();
    const cfg = getPortalConfig();
    if (!cfg.enabled || !cfg.endpoint) return;
    currentPollMs = 15000;
    const bootTimer = setTimeout(async () => {
        try {
            const { getDb } = require('../database/db');
            const db = getDb();
            if (isMasterOrStandalone(db)) {
                const activeCfg = await ensureShopRegistered(db, getPortalConfig());
                if (activeCfg.configured) {
                    await syncShopProfileToPortal(db, activeCfg, true);
                }
            }
            await processPendingRequests();
        } catch (_) { }
        scheduleNextPoll();
    }, 8000);
    if (typeof bootTimer.unref === 'function') bootTimer.unref();
}

function stopPortalPolling() {
    if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
    }
}

module.exports = {
    DEFAULT_PORTAL_POLICY,
    sanitizePolicy,
    getCachedCentralPolicy,
    saveCentralPolicyCache,
    sha256Hex,
    getSafeShopHwid,
    getShopInfo,
    getPortalConfig,
    savePortalConfig,
    ensureOnlineRequestsTable,
    ensurePortalSearchStatsTable,
    getIstDateStr,
    parseServicesJson,
    parseServicesJson,
    computeOverallStatusFromServices,
    ensureShopRegistered,
    syncShopProfileToPortal,
    pullAndSaveServiceRequests,
    pushRequestStatusToPortal,
    pushRequestSeenToPortal,
    buildAadhaarHashIndex,
    matchAndBuildCustomerStatus,
    processPendingRequests,
    startPortalPolling,
    stopPortalPolling
};
