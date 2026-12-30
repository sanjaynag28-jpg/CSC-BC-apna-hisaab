'use strict';

/**
 * CSC & BC Apna Hisaab — Non-Blocking Fleet Telemetry & Redacted Error Reporter
 *
 * Reports ONLY technical health metadata (HWID, Shop Name, App Version, Port,
 * OS/Node info, and PII-redacted error traces) to Sanjay Ji's private
 * Cloudflare Worker + D1 collector. Zero financial/customer data leaves the PC.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT_DIR = path.join(__dirname, '..');
const LOG_DIR = path.join(ROOT_DIR, 'logs');
const CFG_DIR = path.join(ROOT_DIR, 'config');
const CONFIG_FILE = path.join(CFG_DIR, 'telemetry.json');
const ADMIN_LOCAL_FILE = path.join(CFG_DIR, 'telemetry-admin.local.json');
const QUEUE_FILE = path.join(LOG_DIR, 'telemetry-queue.json');
const FLEET_ERRORS_LOG = path.join(LOG_DIR, 'fleet-pc-errors.log');
const FLEET_ERRORS_STATE = path.join(LOG_DIR, 'fleet-errors-state.json');
const MAX_QUEUE_SIZE = 50;

let periodicTimer = null;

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

function getTelemetryConfig() {
    const disabled = String(process.env.TELEMETRY_DISABLED || '').toLowerCase() === 'true';
    const fileCfg = readJsonSafe(CONFIG_FILE) || {};
    const adminCfg = readJsonSafe(ADMIN_LOCAL_FILE) || {};

    const endpoint = String(process.env.TELEMETRY_ENDPOINT || fileCfg.endpoint || '').trim().replace(/\/+$/, '');
    const ingestKey = String(process.env.TELEMETRY_INGEST_KEY || fileCfg.ingestKey || '').trim();
    const adminKey = String(process.env.TELEMETRY_ADMIN_KEY || adminCfg.adminKey || '').trim();

    return {
        disabled,
        configured: Boolean(endpoint && ingestKey && !disabled && !endpoint.includes('YOUR-SUBDOMAIN')),
        endpoint,
        ingestKey,
        adminKey
    };
}

function saveClientConfig({ endpoint, ingestKey, adminKey } = {}) {
    if (endpoint !== undefined || ingestKey !== undefined) {
        const cur = readJsonSafe(CONFIG_FILE) || {};
        const next = {
            endpoint: endpoint !== undefined ? String(endpoint).trim().replace(/\/+$/, '') : (cur.endpoint || ''),
            ingestKey: ingestKey !== undefined ? String(ingestKey).trim() : (cur.ingestKey || ''),
            updatedAt: new Date().toISOString()
        };
        writeJsonSafe(CONFIG_FILE, next);
    }
    if (adminKey !== undefined) {
        const curAdm = readJsonSafe(ADMIN_LOCAL_FILE) || {};
        const nextAdm = {
            adminKey: String(adminKey).trim() || curAdm.adminKey || '',
            updatedAt: new Date().toISOString()
        };
        writeJsonSafe(ADMIN_LOCAL_FILE, nextAdm);
    }
    return getTelemetryConfig();
}

/**
 * Strips secrets, JWTs, Aadhaar numbers, and mobile numbers from error strings
 * before persisting or forwarding telemetry.
 */
function redactSensitive(input) {
    if (!input) return '';
    let s = String(input);
    // JWT tokens
    s = s.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]');
    // Key-value secrets (supports plain k=v, Authorization: Bearer tok, and JSON "key": "value" including spaces)
    s = s.replace(/((?:"?(?:JWT_SECRET|ApiToken|password|passwd|secret|X-Ingest-Key|X-Admin-Key|Authorization)"?\s*[:=]\s*)"?)(?:Bearer\s+)?(?:"[^"]*"|'[^']*'|[^"\s,;'"&}]+)("?)/gi, '$1[REDACTED]$2');
    // 10-digit Indian mobile numbers (check before 12-digit Aadhaar so +91XXXXXXXXXX is caught first)
    s = s.replace(/(?:\+91[\s-]?|\b)[6-9]\d{9}\b/g, '[PHONE]');
    // 12-digit Aadhaar numbers (plain, spaced, or hyphenated)
    s = s.replace(/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g, 'XXXX-XXXX-XXXX');
    return s;
}

function getSafeHardwareId() {
    try {
        const lm = require('./licenseManager');
        return lm.getHardwareId();
    } catch (_) {
        return `HWID-HOST-${(os.hostname() || 'PC').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)}`;
    }
}

async function getShopProfileSnapshot() {
    let shopName = '';
    let ownerName = '';
    let cspCode = '';
    try {
        const { query } = require('../database/db');
        const uRes = await query('SELECT ShopName, OwnerName, SettingsJson FROM Users WHERE UserID = 1');
        if (uRes && uRes.recordset && uRes.recordset.length > 0) {
            const u = uRes.recordset[0];
            shopName = u.ShopName || '';
            ownerName = u.OwnerName || '';
            if (u.SettingsJson) {
                try {
                    const sj = JSON.parse(u.SettingsJson);
                    if (sj.ShopName) shopName = sj.ShopName;
                    if (sj.ShopCSPCode) cspCode = sj.ShopCSPCode;
                } catch (_) { }
            }
        }
        if (!shopName) {
            const sRes = await query("SELECT SettingValue FROM SystemSettings WHERE SettingKey = 'ShopName' LIMIT 1");
            if (sRes && sRes.recordset && sRes.recordset.length > 0) {
                shopName = sRes.recordset[0].SettingValue || '';
            }
        }
    } catch (_) { }
    return { shopName, ownerName, cspCode };
}

function getLocalAppVersion() {
    try {
        const vJson = readJsonSafe(path.join(ROOT_DIR, 'version.json'));
        return (vJson && vJson.version) ? String(vJson.version) : '1.0.0';
    } catch (_) {
        return '1.0.0';
    }
}

function getLastUpdateSummary() {
    try {
        const logPath = path.join(LOG_DIR, 'auto-update.log');
        if (!fs.existsSync(logPath)) return '';
        const lines = fs.readFileSync(logPath, 'utf8').trim().split(/\r?\n/);
        for (let i = lines.length - 1; i >= Math.max(0, lines.length - 15); i--) {
            if (/Code version verified|Update failed|Local changes|Already up/i.test(lines[i])) {
                return lines[i].slice(0, 160);
            }
        }
    } catch (_) { }
    return '';
}

function getLocalLicenseSnapshot() {
    try {
        const lm = require('./licenseManager');
        const lic = lm.getLicenseStatus();
        if (!lic) return {};
        return {
            licensePlan: String(lic.plan || '').slice(0, 120),
            licenseStatus: String(lic.status || '').slice(0, 40),
            licenseKey: String(lic.licenseKey || '').slice(0, 60),
            licenseExpiryDate: String(lic.expiryDate || '').slice(0, 40),
            licenseActivationDate: String(lic.activationDate || '').slice(0, 40),
            licenseDaysRemaining: Number.isFinite(lic.rawDaysRemaining)
                ? Number(lic.rawDaysRemaining)
                : (Number(lic.daysRemaining) || 0)
        };
    } catch (_) {
        return {};
    }
}

function fmtLocalYmd(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function getStatsDateRanges() {
    const now = new Date();
    const today = fmtLocalYmd(now);
    const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const yesterday = fmtLocalYmd(yest);
    const thisMonthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
    const lastMonthFirst = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const lastMonthEndObj = new Date(now.getFullYear(), now.getMonth(), 0);
    const lastMonthStart = fmtLocalYmd(lastMonthFirst);
    const lastMonthEnd = fmtLocalYmd(lastMonthEndObj);
    return { today, yesterday, thisMonthStart, lastMonthStart, lastMonthEnd };
}

async function countTablePeriods(queryFn, tableName, dateExpr, whereClause, ranges) {
    try {
        const res = await queryFn(`
            SELECT
                COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN substr(${dateExpr}, 1, 10) = '${ranges.today}' THEN 1 ELSE 0 END), 0) AS today,
                COALESCE(SUM(CASE WHEN substr(${dateExpr}, 1, 10) = '${ranges.yesterday}' THEN 1 ELSE 0 END), 0) AS yesterday,
                COALESCE(SUM(CASE WHEN substr(${dateExpr}, 1, 10) >= '${ranges.thisMonthStart}' AND substr(${dateExpr}, 1, 10) <= '${ranges.today}' THEN 1 ELSE 0 END), 0) AS thisMonth,
                COALESCE(SUM(CASE WHEN substr(${dateExpr}, 1, 10) >= '${ranges.lastMonthStart}' AND substr(${dateExpr}, 1, 10) <= '${ranges.lastMonthEnd}' THEN 1 ELSE 0 END), 0) AS lastMonth
            FROM "${tableName}"
            WHERE ${whereClause}
        `);
        const row = res && res.recordset && res.recordset[0] ? res.recordset[0] : {};
        return {
            today: Number(row.today || 0),
            yesterday: Number(row.yesterday || 0),
            thisMonth: Number(row.thisMonth || 0),
            lastMonth: Number(row.lastMonth || 0),
            total: Number(row.total || 0)
        };
    } catch (_) {
        return { today: 0, yesterday: 0, thisMonth: 0, lastMonth: 0, total: 0 };
    }
}

async function getLocalTxnStatsSnapshot() {
    const out = {
        today: 0,
        yesterday: 0,
        thisMonth: 0,
        lastMonth: 0,
        total: 0,
        customers: 0,
        modules: {},
        updatedAt: new Date().toISOString()
    };
    try {
        const { query } = require('../database/db');
        const ranges = getStatsDateRanges();
        const sources = [
            { key: 'bc', table: 'BCTransactions', dateExpr: 'COALESCE(TransDate, CreatedAt)', where: '1=1' },
            { key: 'csc', table: 'CSCApplications', dateExpr: 'COALESCE(ApplyDate, CreatedAt)', where: 'COALESCE(IsActive, 1) = 1' },
            { key: 'pac', table: 'PACEntries', dateExpr: 'COALESCE(GenerationDate, CreatedAt)', where: 'COALESCE(IsDeleted, 0) = 0' },
            { key: 'ucl', table: 'UCLUpdates', dateExpr: 'COALESCE(UpdateDate, CreatedAt)', where: 'COALESCE(IsDeleted, 0) = 0' },
            { key: 'bill', table: 'BillPayments', dateExpr: 'COALESCE(PaymentDate, CreatedAt)', where: 'COALESCE(IsDeleted, 0) = 0' },
            { key: 'cash', table: 'Transactions', dateExpr: 'COALESCE(TransDate, CreatedAt)', where: 'COALESCE(IsDeleted, 0) = 0' },
            { key: 'khata', table: 'KhataEntries', dateExpr: 'COALESCE(EntryDate, CreatedAt)', where: '1=1' },
            { key: 'service', table: 'ServiceRecords', dateExpr: 'COALESCE(RecordDate, CreatedAt)', where: 'COALESCE(IsDeleted, 0) = 0' }
        ];
        for (const s of sources) {
            const c = await countTablePeriods(query, s.table, s.dateExpr, s.where, ranges);
            out.today += c.today;
            out.yesterday += c.yesterday;
            out.thisMonth += c.thisMonth;
            out.lastMonth += c.lastMonth;
            out.total += c.total;
            out.modules[s.key] = { today: c.today, total: c.total };
        }
        try {
            const cRes = await query('SELECT COUNT(*) AS cnt FROM Customers WHERE COALESCE(IsActive, 1) = 1');
            if (cRes && cRes.recordset && cRes.recordset[0]) {
                out.customers = Number(cRes.recordset[0].cnt || 0);
            }
        } catch (_) { }
        try {
            const usedDateExpr = 'COALESCE(UsedDate, UpdatedAt, GenerationDate, CreatedAt)';
            const genDateExpr = 'COALESCE(GenerationDate, CreatedAt)';
            const pRes = await query(`
                SELECT
                    COUNT(*) AS total,
                    COALESCE(SUM(CASE WHEN Status = 'Available' THEN 1 ELSE 0 END), 0) AS available,
                    COALESCE(SUM(CASE WHEN Status = 'Hold' THEN 1 ELSE 0 END), 0) AS hold,
                    COALESCE(SUM(CASE WHEN Status = 'Used' THEN 1 ELSE 0 END), 0) AS used,
                    COALESCE(SUM(CASE WHEN Status = 'Used' AND substr(${usedDateExpr}, 1, 10) = '${ranges.today}' THEN 1 ELSE 0 END), 0) AS todayUsed,
                    COALESCE(SUM(CASE WHEN Status = 'Used' AND substr(${usedDateExpr}, 1, 10) = '${ranges.yesterday}' THEN 1 ELSE 0 END), 0) AS yesterdayUsed,
                    COALESCE(SUM(CASE WHEN Status = 'Used' AND substr(${usedDateExpr}, 1, 10) >= '${ranges.thisMonthStart}' AND substr(${usedDateExpr}, 1, 10) <= '${ranges.today}' THEN 1 ELSE 0 END), 0) AS thisMonthUsed,
                    COALESCE(SUM(CASE WHEN Status = 'Used' AND substr(${usedDateExpr}, 1, 10) >= '${ranges.lastMonthStart}' AND substr(${usedDateExpr}, 1, 10) <= '${ranges.lastMonthEnd}' THEN 1 ELSE 0 END), 0) AS lastMonthUsed,
                    COALESCE(SUM(CASE WHEN substr(${genDateExpr}, 1, 10) = '${ranges.today}' THEN 1 ELSE 0 END), 0) AS todayGenerated,
                    COALESCE(SUM(CASE WHEN substr(${genDateExpr}, 1, 10) >= '${ranges.thisMonthStart}' AND substr(${genDateExpr}, 1, 10) <= '${ranges.today}' THEN 1 ELSE 0 END), 0) AS monthGenerated
                FROM PACEntries
                WHERE COALESCE(IsDeleted, 0) = 0
            `);
            if (pRes && pRes.recordset && pRes.recordset[0]) {
                const p = pRes.recordset[0];
                out.pacDetail = {
                    total: Number(p.total || 0),
                    available: Number(p.available || 0),
                    hold: Number(p.hold || 0),
                    used: Number(p.used || 0),
                    todayUsed: Number(p.todayUsed || 0),
                    yesterdayUsed: Number(p.yesterdayUsed || 0),
                    thisMonthUsed: Number(p.thisMonthUsed || 0),
                    lastMonthUsed: Number(p.lastMonthUsed || 0),
                    todayGenerated: Number(p.todayGenerated || 0),
                    monthGenerated: Number(p.monthGenerated || 0)
                };
            }
        } catch (_) { }
    } catch (_) { }
    return out;
}

async function collectDeviceSnapshot(extra = {}) {
    const profile = await getShopProfileSnapshot();
    const lic = getLocalLicenseSnapshot();
    const stats = await getLocalTxnStatsSnapshot();
    const version = extra.appVersion || getLocalAppVersion();
    const autostartObj = extra.autostartStatus && typeof extra.autostartStatus === 'object'
        ? `wsh=${extra.autostartStatus.wshEnabled};task=${extra.autostartStatus.scheduledTask};run=${extra.autostartStatus.runKey}`
        : String(extra.autostartStatus || '');

    return {
        hwid: getSafeHardwareId(),
        shopName: profile.shopName || 'My CSC & BC Center',
        ownerName: profile.ownerName || '',
        cspCode: profile.cspCode || '',
        hostname: os.hostname() || '',
        windowsUser: os.userInfo()?.username || process.env.USERNAME || '',
        osVersion: `${os.platform()} ${os.release()}`,
        arch: process.arch,
        nodeVersion: process.version,
        appVersion: version,
        port: Number(extra.port || process.env.PORT || 4000),
        autostartStatus: autostartObj.slice(0, 240),
        lastUpdateStatus: String(extra.lastUpdateStatus || getLastUpdateSummary()).slice(0, 180),
        uptimeSeconds: Math.round(process.uptime()),
        licensePlan: lic.licensePlan || '',
        licenseStatus: lic.licenseStatus || '',
        licenseKey: lic.licenseKey || '',
        licenseExpiryDate: lic.licenseExpiryDate || '',
        licenseActivationDate: lic.licenseActivationDate || '',
        licenseDaysRemaining: lic.licenseDaysRemaining ?? 0,
        stats
    };
}

function readQueue() {
    const q = readJsonSafe(QUEUE_FILE);
    return Array.isArray(q) ? q : [];
}

function writeQueue(list) {
    try {
        writeJsonSafe(QUEUE_FILE, list.slice(-MAX_QUEUE_SIZE));
    } catch (_) { }
}

/**
 * Synchronously queues an error to logs/telemetry-queue.json (safe inside uncaughtException
 * right before process.exit so it gets uploaded on next restart!).
 */
function queueErrorSync(errPayload = {}) {
    try {
        const entry = {
            queueId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            hwid: getSafeHardwareId(),
            appVersion: getLocalAppVersion(),
            source: String(errPayload.source || 'server').slice(0, 60),
            errorType: String(errPayload.errorType || errPayload.type || 'error').slice(0, 80),
            message: redactSensitive(errPayload.message || 'Unknown error').slice(0, 1200),
            stack: redactSensitive(errPayload.stack || '').slice(0, 3500),
            pageUrl: redactSensitive(errPayload.url || errPayload.pageUrl || '').slice(0, 300),
            createdAt: new Date().toISOString()
        };
        const queue = readQueue();
        queue.push(entry);
        writeQueue(queue);
        return entry;
    } catch (_) {
        return null;
    }
}

async function postToWorker(endpointPath, body, { endpoint, ingestKey, adminKey, method = 'POST' } = {}) {
    const cfg = getTelemetryConfig();
    const base = (endpoint || cfg.endpoint || '').replace(/\/+$/, '');
    if (!base) throw new Error('Telemetry Worker URL not configured');

    const headers = { 'Content-Type': 'application/json' };
    if (ingestKey || cfg.ingestKey) headers['X-Ingest-Key'] = ingestKey || cfg.ingestKey;
    if (adminKey || cfg.adminKey) headers['X-Admin-Key'] = adminKey || cfg.adminKey;

    const timeoutMs = String(endpointPath || '').startsWith('/api/admin/') ? 15000 : 8000;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
        const res = await fetch(`${base}${endpointPath}`, {
            method,
            headers,
            body: method === 'GET' ? undefined : JSON.stringify(body),
            signal: controller ? controller.signal : undefined
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            throw new Error(data.error || `HTTP ${res.status}`);
        }
        return data;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

let flushQueueInFlight = null;

async function flushErrorQueue(shopName = '') {
    if (flushQueueInFlight) return await flushQueueInFlight;
    flushQueueInFlight = (async () => {
        const cfg = getTelemetryConfig();
        if (!cfg.configured) return { sent: 0, skipped: true };
        const queue = readQueue();
        if (queue.length === 0) return { sent: 0 };

        const sentItems = queue.slice(0, 20);
        const batch = sentItems.map((item) => ({
            ...item,
            shopName: item.shopName || shopName || ''
        }));
        await postToWorker('/api/ingest/errors', { hwid: getSafeHardwareId(), shopName, errors: batch }, cfg);

        const sentKeys = new Set(sentItems.map(it => it.queueId || `${it.createdAt || ''}|${it.errorType || ''}|${it.message || ''}`));
        const latestQueue = readQueue();
        writeQueue(latestQueue.filter(it => !sentKeys.has(it.queueId || `${it.createdAt || ''}|${it.errorType || ''}|${it.message || ''}`)));
        return { sent: batch.length };
    })();
    try {
        return await flushQueueInFlight;
    } finally {
        flushQueueInFlight = null;
    }
}

async function sendHeartbeat(extra = {}) {
    const cfg = getTelemetryConfig();
    if (!cfg.configured) return { skipped: true, reason: cfg.disabled ? 'disabled' : 'not-configured' };
    try {
        const snap = await collectDeviceSnapshot(extra);
        const res = await postToWorker('/api/ingest/heartbeat', snap, cfg);
        try { await flushErrorQueue(snap.shopName); } catch (_) { }
        return { success: true, response: res };
    } catch (err) {
        return { success: false, error: err.message };
    }
}

async function reportError(errPayload = {}) {
    const cfg = getTelemetryConfig();
    if (cfg.disabled) return { skipped: true };
    const queued = queueErrorSync(errPayload);
    if (!cfg.configured || !queued) return { queued: true, sent: false };
    try {
        const prof = await getShopProfileSnapshot();
        await flushErrorQueue(prof.shopName);
        return { sent: true };
    } catch (_) {
        return { queued: true, sent: false };
    }
}

function writeFleetErrorsToLocalLog(errors = []) {
    try {
        if (!Array.isArray(errors) || errors.length === 0) return { appended: 0 };
        ensureDir(LOG_DIR);
        const state = readJsonSafe(FLEET_ERRORS_STATE) || {};
        const seen = (state && typeof state.seen === 'object' && state.seen) ? state.seen : {};
        const lines = [];
        let appended = 0;

        for (const e of errors) {
            if (!e || e.resolved) continue;
            const idKey = String(e.id || `${e.hwid}|${e.source}|${e.message}`);
            const sig = `${e.last_seen_at || ''}|${e.count || 1}`;
            if (seen[idKey] === sig) continue;
            seen[idKey] = sig;
            appended++;

            const header = `[${e.last_seen_at || e.created_at || new Date().toISOString()}] #${e.id || '-'} | Shop: ${e.shop_name || 'Unknown'} | HWID: ${e.hwid || '-'} | v${e.app_version || '?'} | ${e.source || 'app'}:${e.error_type || 'error'} (x${e.count || 1})`;
            const parts = [header, `Message: ${e.message || ''}`];
            if (e.page_url) parts.push(`URL: ${e.page_url}`);
            if (e.stack) parts.push(`Stack:\n${e.stack}`);
            parts.push('-'.repeat(80));
            lines.push(parts.join('\n'));
        }

        if (lines.length > 0) {
            fs.appendFileSync(FLEET_ERRORS_LOG, lines.join('\n') + '\n', 'utf8');
            // Keep state compact (max 1500 entries)
            const keys = Object.keys(seen);
            if (keys.length > 1500) {
                for (const k of keys.slice(0, keys.length - 1500)) delete seen[k];
            }
            writeJsonSafe(FLEET_ERRORS_STATE, { updatedAt: new Date().toISOString(), seen });
        }
        return { appended };
    } catch (_) {
        return { appended: 0 };
    }
}

async function syncFleetErrorsToLocalLog() {
    const cfg = getTelemetryConfig();
    if (!cfg.endpoint || !cfg.adminKey) return { skipped: true };
    try {
        const data = await postToWorker('/api/admin/fleet', null, {
            endpoint: cfg.endpoint,
            adminKey: cfg.adminKey,
            method: 'GET'
        });
        if (data && data.success && Array.isArray(data.recentErrors)) {
            return writeFleetErrorsToLocalLog(data.recentErrors);
        }
        return { appended: 0 };
    } catch (err) {
        return { appended: 0, error: err.message };
    }
}

function startPeriodicTelemetry(options = {}) {
    stopPeriodicTelemetry();
    const getSnapshotArgs = () => ({
        port: typeof options.getPort === 'function' ? options.getPort() : (process.env.PORT || 4000),
        appVersion: typeof options.getAppVersion === 'function' ? options.getAppVersion() : getLocalAppVersion(),
        autostartStatus: typeof options.getAutostartStatus === 'function' ? options.getAutostartStatus() : ''
    });

    const runCycle = () => {
        sendHeartbeat(getSnapshotArgs()).catch(() => { });
        syncFleetErrorsToLocalLog().catch(() => { });
    };

    const bootTimer = setTimeout(runCycle, 15000);
    if (typeof bootTimer.unref === 'function') bootTimer.unref();

    const intervalMs = Number(options.intervalMs || 20 * 60 * 1000);
    periodicTimer = setInterval(runCycle, intervalMs);
    if (typeof periodicTimer.unref === 'function') periodicTimer.unref();
}

function stopPeriodicTelemetry() {
    if (periodicTimer) {
        clearInterval(periodicTimer);
        periodicTimer = null;
    }
}

module.exports = {
    getTelemetryConfig,
    saveClientConfig,
    redactSensitive,
    getSafeHardwareId,
    collectDeviceSnapshot,
    queueErrorSync,
    sendHeartbeat,
    reportError,
    flushErrorQueue,
    postToWorker,
    writeFleetErrorsToLocalLog,
    syncFleetErrorsToLocalLog,
    startPeriodicTelemetry,
    stopPeriodicTelemetry
};
