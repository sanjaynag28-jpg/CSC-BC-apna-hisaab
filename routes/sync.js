/**
 * routes/sync.js
 * ---------------------------------------------------------------------------
 * Opt-in Multi-PC LAN Sync Router (Master <-> Agent)
 * - Default: SyncEnabled = false, SyncRole = 'STANDALONE'
 * - Single-user PCs are completely unaffected.
 * ---------------------------------------------------------------------------
 */

const express = require('express');
const router = express.Router();
const os = require('os');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { getDb, closePool, getReplicaDbPath, readSyncMode, updateSyncModeMeta, switchActiveDb } = require('../database/db');
const { getJwtSecret, isLoopback, clearAuthTokenCache } = require('../middleware/auth');
const { clearStaffPermissionCache } = require('../middleware/staffPermissions');
const { ensureSyncSchema, getSyncConfigSync, invalidateSyncConfigCache } = require('../database/syncSchema');
const { resolveStaffPermissions } = require('../utils/pagePermissions');
const { processMasterExchange, runAgentSyncCycle, getPendingSyncCount, discoverMasterOnLan, discoverMastersOnLan, rediscoverPairedMasterUrl, readMasterShopProfile, applyMasterShopProfileOnAgent } = require('../utils/lanSync');

function localTsMs(value) {
    if (!value) return 0;
    const t = new Date(String(value).replace(' ', 'T')).getTime();
    return Number.isFinite(t) ? t : 0;
}

function isPrivateOrLanHost(hostname) {
    const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
    if (!h) return false;
    if (h === 'localhost' || h === '::1' || h.endsWith('.local')) return true;
    if (/^127\./.test(h)) return true;
    if (/^10\./.test(h)) return true;
    if (/^192\.168\./.test(h)) return true;
    const m172 = h.match(/^172\.(\d{1,3})\./);
    if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
    if (/^(fc|fd|fe80)/i.test(h)) return true;
    return false;
}

function normalizeUrl(raw) {
    let s = String(raw || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
    s = s.replace(/\/+$/, '');
    try {
        const u = new URL(s);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
        if (!isPrivateOrLanHost(u.hostname)) return '';
        return u.origin;
    } catch (_) {
        return '';
    }
}

function requireSyncAdmin(req, res) {
    const role = req.user ? req.user.Role : '';
    if (role === 'ShopOwner' || role === 'Operator') {
        res.status(403).json({ success: false, error: 'Access denied: Aapka apna database lock hai; central LAN Sync sirf Admin ke liye hai.' });
        return false;
    }
    const isAdmin = req.user && role === 'SuperAdmin';
    if (isAdmin || isLoopback(req)) return true;
    res.status(403).json({ success: false, error: 'Access denied: Sirf SuperAdmin ya local PC se LAN Sync settings badli ja sakti hain.' });
    return false;
}

// ---------------------------------------------------------------------------
// PIN brute-force protection (LAN-only endpoints are still reachable by any
// device on the same Wi-Fi, so 6-digit PINs must not be guessable forever).
// ---------------------------------------------------------------------------
const PIN_WINDOW_MS = 10 * 60 * 1000;
const PIN_MAX_FAILS = 10;
const PIN_BLOCK_MS = 15 * 60 * 1000;
const pinAttemptBuckets = new Map();

// Weak PIN list - applies to ALL sync endpoints that accept PINs
const WEAK_SYNC_PINS = new Set(['000000', '111111', '222222', '333333', '444444', '555555', '666666', '777777', '888888', '999999', '123456', '654321', '123123']);

function isWeakPin(pin) {
    return WEAK_SYNC_PINS.has(String(pin || '').trim());
}

function clientIp(req) {
    return String(req.ip || req.connection?.remoteAddress || '').replace(/^::ffff:/, '') || 'unknown';
}

function pinLimitKey(req, scope = 'pair') {
    return `${clientIp(req)}::${scope}`;
}

function rejectIfPinBlocked(req, res, scope = 'pair') {
    const key = pinLimitKey(req, scope);
    const now = Date.now();
    const bucket = pinAttemptBuckets.get(key);
    if (!bucket) return false;
    if (bucket.blockedUntil && bucket.blockedUntil > now) {
        const retryAfter = Math.ceil((bucket.blockedUntil - now) / 1000);
        res.set('Retry-After', String(retryAfter));
        res.status(429).json({
            success: false,
            error: `Bahut zyada galat PIN attempts. ${Math.ceil(retryAfter / 60)} minute baad try karein.`
        });
        return true;
    }
    if (bucket.firstAt && (now - bucket.firstAt) > PIN_WINDOW_MS) {
        pinAttemptBuckets.delete(key);
    }
    return false;
}

function recordPinFailure(req, scope = 'pair') {
    const key = pinLimitKey(req, scope);
    const now = Date.now();
    let bucket = pinAttemptBuckets.get(key);
    if (!bucket || !bucket.firstAt || (now - bucket.firstAt) > PIN_WINDOW_MS) {
        bucket = { count: 0, firstAt: now, blockedUntil: 0 };
    }
    bucket.count += 1;
    if (bucket.count >= PIN_MAX_FAILS) {
        bucket.blockedUntil = now + PIN_BLOCK_MS;
    }
    pinAttemptBuckets.set(key, bucket);
    if (pinAttemptBuckets.size > 2000) {
        for (const [k, value] of pinAttemptBuckets) {
            if (!value.blockedUntil || value.blockedUntil <= now) pinAttemptBuckets.delete(k);
        }
    }
}

function clearPinFailures(req, scope = 'pair') {
    pinAttemptBuckets.delete(pinLimitKey(req, scope));
}

// GET /api/sync/config
router.get('/config', (req, res) => {
    try {
        const db = getDb();
        ensureSyncSchema(db);
        const cfg = getSyncConfigSync(db);
        const pendingSyncCount = getPendingSyncCount(db, cfg);
        res.json({ success: true, config: cfg, pendingSnCount: pendingSyncCount.pendingSn, pendingSyncCount });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/sync/config
router.post('/config', async (req, res) => {
    if (!requireSyncAdmin(req, res)) return;
    try {
        let db = getDb();
        ensureSyncSchema(db);
        const body = req.body || {};
        const syncEnabled = body.syncEnabled ? 1 : 0;
        let syncRole = String(body.syncRole || 'STANDALONE').toUpperCase();
        if (!['STANDALONE', 'MASTER', 'AGENT'].includes(syncRole)) syncRole = 'STANDALONE';
        if (!syncEnabled) syncRole = 'STANDALONE';

        const agentCode = String(body.agentCode || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 12);
        const masterUrl = syncRole === 'AGENT' ? normalizeUrl(body.masterUrl) : '';
        if (syncRole === 'AGENT' && !masterUrl) {
            return res.status(400).json({ success: false, error: 'Agent PC ke liye sahi Main Server URL daalein (e.g. http://192.168.10.102:4000)' });
        }
        if (syncRole === 'AGENT' && !agentCode) {
            return res.status(400).json({ success: false, error: 'Agent PC ke liye Agent Code daalein (e.g. AG1, AG2)' });
        }

        // Agar ye PC abhi Agent replica DB (SHARED_MASTER) par chal raha hai aur
        // user Standalone/Master chun raha hai, to active database wapas apne
        // OWN_PC par le aao. Sirf config badalne se app replica data hi dikhata
        // rehta tha aur loopback auto-login bhi agent identity hi deta tha.
        let switchedToOwnPc = false;
        if (syncRole !== 'AGENT' && readSyncMode().activeMode === 'SHARED_MASTER') {
            await switchActiveDb('OWN_PC');
            db = getDb();
            ensureSyncSchema(db);
            switchedToOwnPc = true;
        }

        const existingCfg = getSyncConfigSync(db);
        const WEAK_SYNC_PINS = new Set(['000000', '111111', '222222', '333333', '444444', '555555', '666666', '777777', '888888', '999999', '123456', '654321', '123123']);
        let syncKey = String(body.syncKey || '').trim();
        if (syncEnabled && !syncKey) {
            do {
                syncKey = String(crypto.randomInt(100000, 1000000));
            } while (WEAK_SYNC_PINS.has(syncKey));
        }
        if (syncRole === 'MASTER' && !/^\d{6}$/.test(syncKey)) {
            return res.status(400).json({ success: false, error: '6-digit numeric PIN daalein (jaise 482917)' });
        }
        if (syncRole === 'MASTER' && WEAK_SYNC_PINS.has(syncKey) && syncKey !== existingCfg.syncKey) {
            return res.status(400).json({ success: false, error: '123456 ya 111111 jaise aasan PIN surakshit nahi hain — koi majboot 6-digit PIN daalein.' });
        }
        let syncUserId = Number(body.syncUserId || getSyncConfigSync(db).syncUserId || 1);
        if (syncRole === 'MASTER') {
            if (!req.user || !req.user.UserID) {
                return res.status(401).json({ success: false, error: 'Authentication required' });
            }
            syncUserId = Number(req.user.UserID);
        }

        const lanUpdateEnabled = body.lanUpdateEnabled === undefined
            ? (existingCfg.lanUpdateEnabled ? 1 : 0)
            : (body.lanUpdateEnabled ? 1 : 0);

        db.prepare(`
            UPDATE "LanSyncConfig"
            SET "SyncEnabled" = ?, "SyncRole" = ?, "AgentCode" = ?, "MasterUrl" = ?, "SyncKey" = ?, "SyncUserId" = ?,
                "LanUpdateEnabled" = ?, "UpdatedAt" = datetime('now', 'localtime')
            WHERE "ConfigID" = 1
        `).run(syncEnabled, syncRole, agentCode, masterUrl, syncKey, syncUserId, lanUpdateEnabled);
        invalidateSyncConfigCache();

        const updated = getSyncConfigSync(db);
        res.json({
            success: true,
            config: updated,
            switchedToOwnPc,
            message: switchedToOwnPc
                ? 'Own PC Server (apna local database) active ho gaya! LAN Sync OFF hai.'
                : 'LAN Sync settings save ho gayi!'
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/sync/setup-agent-login - Auto-create isolated local Agent login linked to Main PC
router.post('/setup-agent-login', async (req, res) => {
    if (!requireSyncAdmin(req, res)) return;
    try {
        const db = getDb();
        ensureSyncSchema(db);
        const body = req.body || {};

        const username = String(body.agentUsername || '').trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '');
        const password = String(body.agentPassword || '');
        const agentCode = String(body.agentCode || username || 'AG1').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 12);
        const masterUrl = normalizeUrl(body.masterUrl);
        const syncKey = String(body.syncKey || '').trim();

        if (!username || username.length < 2) {
            return res.status(400).json({ success: false, error: 'Agent Username kam se kam 2 aksharon ka daalein (e.g. ag1)' });
        }
        if (username === 'admin') {
            return res.status(400).json({ success: false, error: 'admin username local shop ke liye safe rakhein — Agent ke liye alag username daalein (e.g. ag1)' });
        }
        if (!password || password.length < 4) {
            return res.status(400).json({ success: false, error: 'Agent Password kam se kam 4 aksharon ka daalein' });
        }
        if (!masterUrl) {
            return res.status(400).json({ success: false, error: 'Main PC ka sahi Wi-Fi URL daalein (e.g. http://192.168.10.102:4000)' });
        }
        if (!syncKey) {
            return res.status(400).json({ success: false, error: 'Main PC wali Shared Sync Key daalein' });
        }

        const hash = await bcrypt.hash(password, 10);
        const existing = db.prepare('SELECT "UserID", "Role" FROM "Users" WHERE LOWER("Username") = ? LIMIT 1').get(username);
        let agentUserId = null;

        if (existing) {
            if (Number(existing.UserID) === 1 || existing.Role === 'SuperAdmin' || existing.Role === 'Staff') {
                return res.status(403).json({ success: false, error: 'Existing admin/staff account ko Agent ke roop me overwrite nahi kiya ja sakta.' });
            }
            agentUserId = Number(existing.UserID);
            db.prepare(`
                UPDATE "Users"
                SET "PasswordHash" = ?, "OwnerName" = ?, "Role" = 'User', "ParentUserID" = NULL, "IsActive" = 1, "UpdatedAt" = datetime('now', 'localtime')
                WHERE "UserID" = ?
            `).run(hash, `Agent ${agentCode}`, agentUserId);
        } else {
            const apiToken = crypto.randomBytes(24).toString('hex');
            const ins = db.prepare(`
                INSERT INTO "Users" ("Username", "PasswordHash", "ShopName", "OwnerName", "Role", "IsActive", "ApiToken", "ParentUserID", "CreatedAt", "UpdatedAt")
                VALUES (?, ?, ?, ?, 'User', 1, ?, NULL, datetime('now', 'localtime'), datetime('now', 'localtime'))
            `).run(username, hash, `Main Shop (${agentCode})`, `Agent ${agentCode}`, apiToken);
            agentUserId = Number(ins.lastInsertRowid);
        }

        db.prepare(`
            UPDATE "LanSyncConfig"
            SET "SyncEnabled" = 1, "SyncRole" = 'AGENT', "AgentCode" = ?, "MasterUrl" = ?, "SyncKey" = ?, "SyncUserId" = ?,
                "UpdatedAt" = datetime('now', 'localtime')
            WHERE "ConfigID" = 1
        `).run(agentCode, masterUrl, syncKey, agentUserId);
        invalidateSyncConfigCache();

        const syncRes = await runAgentSyncCycle().catch(() => ({ ok: false }));
        const updated = getSyncConfigSync(db);
        res.json({
            success: true,
            config: updated,
            agentUsername: username,
            agentUserId,
            syncResult: syncRes,
            message: `✅ Agent Login '${username}' ready hai! Apne data ke liye 'admin' aur Main PC ke liye '${username}' se login karein.`
        });
    } catch (err) {
        console.error('[Setup Agent Login Error]:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// GET /api/sync/status
router.get('/status', (req, res) => {
    try {
        const db = getDb();
        ensureSyncSchema(db);
        const cfg = getSyncConfigSync(db);
        const pendingSyncCount = getPendingSyncCount(db, cfg);

        // Agent view: "connected" only while the background loop is still
        // succeeding. A stale timestamp means the Master PC went down.
        const nowMs = Date.now();
        let masterConnected = false;
        if (cfg.syncRole === 'AGENT') {
            const lastMs = localTsMs(cfg.lastSyncAt);
            masterConnected = /^ONLINE/i.test(String(cfg.lastPeerStatus || ''))
                && lastMs > 0
                && (nowMs - lastMs) < 180000;
        }

        // Master view: how many Agent PCs synced within the last 2 minutes.
        let peersOnline = 0;
        if (cfg.syncRole === 'MASTER') {
            try {
                peersOnline = db.prepare(`SELECT "LastSyncAt" FROM "LanSyncPeers"`).all()
                    .filter(r => {
                        const t = localTsMs(r.LastSyncAt);
                        return t > 0 && (nowMs - t) < 120000;
                    }).length;
            } catch (_) { }
        }

        res.json({
            success: true,
            syncEnabled: cfg.syncEnabled,
            syncRole: cfg.syncRole,
            agentCode: cfg.agentCode,
            lastSyncAt: cfg.lastSyncAt,
            lastPushAt: cfg.lastPushAt,
            lastPeerStatus: cfg.lastPeerStatus,
            lastSyncSummary: cfg.lastSyncSummary,
            pendingSnCount: pendingSyncCount.pendingSn,
            pendingSyncCount,
            masterConnected,
            peersOnline,
            serverTime: new Date().toISOString()
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/sync/run-now (Agent triggers immediate sync with Master)
router.post('/run-now', async (req, res) => {
    try {
        const db = getDb();
        ensureSyncSchema(db);
        const cfg = getSyncConfigSync(db);
        if (!cfg.syncEnabled || cfg.syncRole !== 'AGENT') {
            return res.status(400).json({ success: false, error: 'Sync Now sirf Agent PC mode me chalta hai.' });
        }
        const result = await runAgentSyncCycle();
        const latestCfg = getSyncConfigSync(db);
        const pendingSyncCount = getPendingSyncCount(db, latestCfg);
        res.json({
            success: !!result.ok,
            result,
            config: latestCfg,
            pendingSnCount: pendingSyncCount.pendingSn,
            pendingSyncCount
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// GET /api/sync/beacon - Lightweight LAN discovery beacon (no secrets)
router.get('/beacon', (req, res) => {
    try {
        const db = getDb();
        ensureSyncSchema(db);
        const cfg = getSyncConfigSync(db);
        let shopName = '';
        try {
            const u = db.prepare('SELECT "ShopName", "OwnerName" FROM "Users" WHERE "UserID" = ? LIMIT 1').get(cfg.syncUserId || 1);
            shopName = (u && (u.ShopName || u.OwnerName)) ? String(u.ShopName || u.OwnerName) : '';
        } catch (_) { }
        const modeInfo = typeof readSyncMode === 'function' ? readSyncMode() : {};
        res.json({
            success: true,
            isMaster: Boolean(cfg.syncEnabled && cfg.syncRole === 'MASTER'),
            activeMode: modeInfo.activeMode || 'OWN_PC',
            syncEnabled: Boolean(cfg.syncEnabled),
            syncRole: cfg.syncRole || 'STANDALONE',
            shopName: shopName || 'Main Shop',
            pcName: os.hostname() || 'Main-PC'
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// GET /api/sync/discover - Scan Wi-Fi for available Master PCs
router.get('/discover', async (req, res) => {
    try {
        const port = Number(process.env.PORT || 4000);
        const masters = await discoverMastersOnLan(port);
        res.json({ success: true, masters });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/sync/pair - Master verifies 6-digit PIN & assigns AgentCode (AG1, AG2...)
router.post('/pair', (req, res) => {
    try {
        if (rejectIfPinBlocked(req, res)) return;
        const db = getDb();
        ensureSyncSchema(db);
        const cfg = getSyncConfigSync(db);
        if (!cfg.syncEnabled || cfg.syncRole !== 'MASTER') {
            return res.status(403).json({ success: false, error: 'Ye PC Master Server mode me nahi hai.' });
        }
        const pin = String(req.body?.pin || '').trim();
        if (!cfg.syncKey || pin !== cfg.syncKey) {
            recordPinFailure(req);
            return res.status(401).json({ success: false, error: 'Galat 6-digit PIN! Master PC wala sahi 6-digit PIN daalein.' });
        }
        clearPinFailures(req);

        // Assign AG1, AG2... cleanly based on distinct AgentCodes already seen in UniversalTxnRegistry
        const seen = db.prepare(`SELECT DISTINCT "AgentCode" FROM "UniversalTxnRegistry" WHERE "AgentCode" LIKE 'AG%'`).all();
        const usedNums = new Set(seen.map(r => parseInt(String(r.AgentCode || '').replace(/^AG/i, ''), 10)).filter(n => n > 0));
        let nextNum = 1;
        while (usedNums.has(nextNum)) nextNum++;
        const agentCode = `AG${nextNum}`;
        const agentUsername = `ag${nextNum}`;

        res.json({
            success: true,
            agentCode,
            agentUsername,
            syncKey: cfg.syncKey,
            pcName: os.hostname() || ''
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/sync/auto-connect - Agent enters ONLY 6-digit PIN; auto-detects Master on Wi-Fi & creates Agent Login
router.post('/auto-connect', async (req, res) => {
    if (!requireSyncAdmin(req, res)) return;
    try {
        const db = getDb();
        ensureSyncSchema(db);
        const pin = String(req.body?.pin || '').trim();
        let masterUrl = normalizeUrl(req.body?.masterUrl);

        if (!/^\d{6}$/.test(pin)) {
            return res.status(400).json({ success: false, error: '6-digit numeric PIN daalein (jaise 123456)' });
        }
        if (isWeakPin(pin)) {
            return res.status(400).json({ success: false, error: '123456 ya 111111 jaise aasan PIN surakshit nahi hain — koi majboot 6-digit PIN daalein.' });
        }

        if (!masterUrl) {
            const port = Number(process.env.PORT || 4000);
            masterUrl = await discoverMasterOnLan(port);
        }
        if (!masterUrl) {
            return res.status(404).json({
                success: false,
                needMasterUrl: true,
                error: 'Same Wi-Fi par Main PC auto-detect nahi hua. Check karein ki Main PC ON hai aur Master mode me hai (ya Main PC IP daalein).'
            });
        }

        const pairResp = await fetch(`${masterUrl}/api/sync/pair`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pin })
        });
        const pairJson = await pairResp.json().catch(() => ({}));
        if (!pairResp.ok || !pairJson.success) {
            return res.status(pairResp.status || 401).json({
                success: false,
                error: pairJson.error || '6-digit PIN match nahi hua'
            });
        }

        const agentCode = pairJson.agentCode || 'AG1';
        const username = pairJson.agentUsername || 'ag1';
        const hash = await bcrypt.hash(pin, 10);

        const existing = db.prepare('SELECT "UserID" FROM "Users" WHERE LOWER("Username") = ? LIMIT 1').get(username);
        let agentUserId = null;
        if (existing) {
            agentUserId = Number(existing.UserID);
            db.prepare(`
                UPDATE "Users"
                SET "PasswordHash" = ?, "OwnerName" = ?, "Role" = 'User', "ParentUserID" = NULL, "IsActive" = 1, "UpdatedAt" = datetime('now', 'localtime')
                WHERE "UserID" = ?
            `).run(hash, `Agent ${agentCode}`, agentUserId);
        } else {
            const apiToken = crypto.randomBytes(24).toString('hex');
            const ins = db.prepare(`
                INSERT INTO "Users" ("Username", "PasswordHash", "ShopName", "OwnerName", "Role", "IsActive", "ApiToken", "ParentUserID", "CreatedAt", "UpdatedAt")
                VALUES (?, ?, ?, ?, 'User', 1, ?, NULL, datetime('now', 'localtime'), datetime('now', 'localtime'))
            `).run(username, hash, `Main Shop (${agentCode})`, `Agent ${agentCode}`, apiToken);
            agentUserId = Number(ins.lastInsertRowid);
        }

        const masterPcName = String(pairJson.pcName || '').trim();
        db.prepare(`
            UPDATE "LanSyncConfig"
            SET "SyncEnabled" = 1, "SyncRole" = 'AGENT', "AgentCode" = ?, "MasterUrl" = ?,
                "MasterPcName" = CASE WHEN ? <> '' THEN ? ELSE "MasterPcName" END,
                "SyncKey" = ?, "SyncUserId" = ?, "UpdatedAt" = datetime('now', 'localtime')
            WHERE "ConfigID" = 1
        `).run(agentCode, masterUrl, masterPcName, masterPcName, pin, agentUserId);
        if (masterPcName) updateSyncModeMeta({ masterUrl, masterPcName });
        invalidateSyncConfigCache();

        const syncRes = await runAgentSyncCycle().catch(() => ({ ok: false }));
        const updated = getSyncConfigSync(db);
        res.json({
            success: true,
            config: updated,
            masterUrl,
            agentCode,
            agentUsername: username,
            syncResult: syncRes,
            message: `✅ Connected! Main PC (${masterUrl}) mil gaya. Login ke liye Username: '${username}' aur Password: '${pin}' use karein.`
        });
    } catch (err) {
        console.error('[Auto-Connect Error]:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/sync/verify-agent - Master verifies 6-digit PIN + Dukaan & Mitra (Users) credentials
router.post('/verify-agent', async (req, res) => {
    try {
        if (rejectIfPinBlocked(req, res)) return;
        const db = getDb();
        ensureSyncSchema(db);
        const cfg = getSyncConfigSync(db);
        if (!cfg.syncEnabled || cfg.syncRole !== 'MASTER') {
            return res.status(403).json({ success: false, error: 'Ye PC Master Server mode me nahi hai.' });
        }
        const pin = String(req.body?.pin || '').trim();
        if (!cfg.syncKey || pin !== cfg.syncKey) {
            recordPinFailure(req);
            return res.status(401).json({ success: false, error: 'Galat 6-digit Connect PIN!' });
        }
        if (isWeakPin(pin)) {
            return res.status(400).json({ success: false, error: '123456 ya 111111 jaise aasan PIN surakshit nahi hain — koi majboot 6-digit PIN daalein.' });
        }
        const username = String(req.body?.username || '').trim();
        const password = String(req.body?.password || '');
        if (!username || !password) {
            return res.status(400).json({ success: false, error: 'Dukaan & Mitra ka Agent Username aur Password daalein.' });
        }

        const u = db.prepare('SELECT * FROM "Users" WHERE LOWER("Username") = LOWER(?) AND "IsActive" = 1 LIMIT 1').get(username);
        if (!u) {
            recordPinFailure(req);
            return res.status(401).json({ success: false, error: 'Main PC ke Dukaan & Mitra Prabandhan me ye Agent ID nahi mili.' });
        }
        const okPass = await bcrypt.compare(password, u.PasswordHash || '');
        if (!okPass) {
            recordPinFailure(req);
            return res.status(401).json({ success: false, error: 'Agent Password galat hai.' });
        }
        clearPinFailures(req);

        const cleanCode = String(u.Username || 'AG1').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 12) || 'AG1';
        const masterUserId = Number(cfg.syncUserId || u.ParentUserID || 1);
        const shopProfile = readMasterShopProfile(db, masterUserId);
        res.json({
            success: true,
            masterPcName: os.hostname() || '',
            user: {
                username: u.Username,
                shopName: (shopProfile && shopProfile.shopName) || u.ShopName || 'Main Shop',
                ownerName: u.OwnerName || u.Username,
                agentCode: cleanCode,
                masterUserId,
                masterPcName: os.hostname() || '',
                role: u.Role,
                parentUserId: u.ParentUserID || null,
                permissions: u.Role === 'Staff' ? resolveStaffPermissions(u.PermissionsJson) : null,
                shopProfile
            }
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// GET /api/sync/ping-paired - Lightweight paired-key check used by auto-rediscovery
// Works for BOTH Staff and User Agents (no username/body required).
router.get('/ping-paired', (req, res) => {
    try {
        const db = getDb();
        ensureSyncSchema(db);
        const cfg = getSyncConfigSync(db);
        const syncKey = String(req.headers['x-sync-key'] || '').trim();
        if (!cfg.syncEnabled || cfg.syncRole !== 'MASTER' || !cfg.syncKey || syncKey !== cfg.syncKey) {
            return res.status(401).json({ success: false, error: 'Invalid sync key' });
        }
        let shopName = '';
        try {
            const u = db.prepare('SELECT "ShopName", "OwnerName" FROM "Users" WHERE "UserID" = ? LIMIT 1').get(cfg.syncUserId || 1);
            shopName = (u && (u.ShopName || u.OwnerName)) ? String(u.ShopName || u.OwnerName) : '';
        } catch (_) { }
        res.json({
            success: true,
            isMaster: true,
            pcName: os.hostname() || 'Main-PC',
            shopName: shopName || 'Main Shop',
            port: Number(process.env.PORT || 4000),
            serverNow: new Date().toISOString()
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/sync/agent-profile - Master returns only the current Staff permission profile
router.post('/agent-profile', (req, res) => {
    try {
        const db = getDb();
        ensureSyncSchema(db);
        const cfg = getSyncConfigSync(db);
        const syncKey = String(req.headers['x-sync-key'] || '');
        if (!cfg.syncEnabled || cfg.syncRole !== 'MASTER' || !cfg.syncKey || syncKey !== cfg.syncKey) {
            return res.status(401).json({ success: false, error: 'Agent profile refresh authenticate nahi hua.' });
        }

        const username = String(req.body?.username || '').trim();
        if (!username) {
            return res.status(400).json({ success: false, error: 'Agent username zaroori hai.' });
        }
        const user = db.prepare(`
            SELECT UserID, Username, ShopName, OwnerName, Role, ParentUserID, IsActive, PermissionsJson
            FROM "Users" WHERE LOWER("Username") = LOWER(?) AND "UserID" > 1 AND "Role" <> 'SuperAdmin' LIMIT 1
        `).get(username);
        if (!user) {
            return res.status(404).json({ success: false, error: 'Staff profile nahi mila.' });
        }

        const isActive = Number(user.IsActive) === 1;
        res.json({
            success: true,
            user: {
                username: user.Username,
                shopName: user.ShopName,
                ownerName: user.OwnerName || user.Username,
                role: user.Role,
                isActive,
                parentUserId: user.ParentUserID || null,
                permissions: user.Role === 'Staff' ? resolveStaffPermissions(user.PermissionsJson) : []
            }
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/sync/refresh-agent-profile - Agent refreshes saved permissions from its Master
router.post('/refresh-agent-profile', async (req, res) => {
    try {
        const db = getDb();
        ensureSyncSchema(db);
        const cfg = getSyncConfigSync(db);
        if (!cfg.syncEnabled || cfg.syncRole !== 'AGENT') {
            return res.json({ success: true, refreshed: false });
        }
        if (!req.user || req.user.Role !== 'Staff') {
            return res.status(403).json({ success: false, error: 'Agent Staff login zaroori hai.' });
        }

        const actorId = Number(req.user.ActualUserID || req.user.UserID);
        const localUser = db.prepare(`
            SELECT UserID, Username FROM "Users" WHERE UserID = ? AND IsActive = 1 LIMIT 1
        `).get(actorId);
        if (!localUser || Number(localUser.UserID) === 1) {
            return res.status(404).json({ success: false, error: 'Local Agent Staff account nahi mila.' });
        }
        if (!cfg.masterUrl || !cfg.syncKey) {
            return res.status(503).json({ success: false, error: 'Master connection settings available nahi hain.' });
        }

        let masterResponse;
        const callProfile = async (url) => {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 3500);
            try {
                return await fetch(`${url}/api/sync/agent-profile`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'X-Sync-Key': cfg.syncKey
                    },
                    body: JSON.stringify({ username: localUser.Username }),
                    signal: ctrl.signal
                });
            } finally {
                clearTimeout(timer);
            }
        };
        try {
            masterResponse = await callProfile(cfg.masterUrl);
        } catch (_) {
            const newMasterUrl = await rediscoverPairedMasterUrl(db, cfg, { force: true });
            if (!newMasterUrl) throw new Error('Master PC reachable nahi hai.');
            cfg.masterUrl = newMasterUrl;
            masterResponse = await callProfile(newMasterUrl);
        }
        const masterData = await masterResponse.json().catch(() => ({}));
        if (!masterResponse.ok || !masterData.success || !masterData.user) {
            return res.status(502).json({
                success: false,
                error: masterData.error || `Master profile refresh fail hua (HTTP ${masterResponse.status}).`
            });
        }
        if (String(masterData.user.username || '').toLowerCase() !== String(localUser.Username || '').toLowerCase()) {
            return res.status(502).json({ success: false, error: 'Master se aaya Staff profile match nahi hua.' });
        }

        const isActiveOnMaster = masterData.user.isActive !== false;
        const nextRole = String(masterData.user.role || 'Staff');
        if (!isActiveOnMaster) {
            db.prepare(`
                UPDATE "Users"
                SET "IsActive" = 0, "ActiveSessionToken" = NULL, "UpdatedAt" = datetime('now', 'localtime')
                WHERE "UserID" = ?
            `).run(localUser.UserID);
            clearStaffPermissionCache(localUser.UserID);
            clearAuthTokenCache();
            return res.json({
                success: true,
                refreshed: true,
                accountDisabled: true,
                user: { Role: nextRole, IsActive: false, Permissions: [] }
            });
        }
        if (nextRole !== 'Staff') {
            db.prepare(`
                UPDATE "Users"
                SET "Role" = ?, "ParentUserID" = NULL, "PermissionsJson" = NULL,
                    "ShopName" = ?, "OwnerName" = ?, "UpdatedAt" = datetime('now', 'localtime')
                WHERE "UserID" = ?
            `).run(nextRole, masterData.user.shopName || '', masterData.user.ownerName || localUser.Username, localUser.UserID);
            clearStaffPermissionCache(localUser.UserID);
            clearAuthTokenCache();
            return res.json({
                success: true,
                refreshed: true,
                roleChanged: true,
                user: { Role: nextRole, IsActive: true, Permissions: null }
            });
        }
        if (!Array.isArray(masterData.user.permissions)) {
            return res.status(502).json({ success: false, error: 'Master se aaya Staff permissions format sahi nahi hai.' });
        }

        const permissions = resolveStaffPermissions(masterData.user.permissions);
        db.prepare(`
            UPDATE "Users"
            SET "Role" = 'Staff', "ParentUserID" = ?, "PermissionsJson" = ?, "ShopName" = ?, "OwnerName" = ?,
                "IsActive" = 1, "UpdatedAt" = datetime('now', 'localtime')
            WHERE "UserID" = ?
        `).run(
            masterData.user.parentUserId || null,
            JSON.stringify(permissions),
            masterData.user.shopName || '',
            masterData.user.ownerName || localUser.Username,
            localUser.UserID
        );
        clearStaffPermissionCache(localUser.UserID);

        res.json({
            success: true,
            refreshed: true,
            user: { Role: 'Staff', IsActive: true, Permissions: permissions }
        });
    } catch (err) {
        res.status(502).json({ success: false, error: err.message });
    }
});

async function downloadAndActivateMasterReplica(masterUrl, syncKey, meta = {}) {
    const replicaPath = getReplicaDbPath();
    const tmpDownload = `${replicaPath}.download_${Date.now()}.tmp`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    try {
        const resp = await fetch(`${masterUrl}/api/sync/snapshot`, {
            method: 'GET',
            headers: { 'X-Sync-Key': syncKey || '' },
            signal: ctrl.signal
        });
        if (!resp.ok) {
            const j = await resp.json().catch(() => ({}));
            throw new Error(j.error || `Snapshot download failed (HTTP ${resp.status})`);
        }
        const buf = Buffer.from(await resp.arrayBuffer());
        fs.mkdirSync(path.dirname(replicaPath), { recursive: true });
        fs.writeFileSync(tmpDownload, buf);

        // Integrity check before replacing replica DB
        const chkDb = new Database(tmpDownload, { readonly: true, fileMustExist: true });
        try {
            const chk = chkDb.pragma('quick_check', { simple: true });
            if (String(chk).toLowerCase() !== 'ok') {
                throw new Error('Downloaded replica failed quick_check: ' + chk);
            }
        } finally {
            chkDb.close();
        }

        await closePool();
        for (const ext of ['-wal', '-shm']) {
            try { if (fs.existsSync(replicaPath + ext)) fs.unlinkSync(replicaPath + ext); } catch (_) { }
        }
        if (fs.existsSync(replicaPath)) {
            try { fs.unlinkSync(replicaPath); } catch (_) { }
        }
        fs.renameSync(tmpDownload, replicaPath);

        const db = await switchActiveDb('SHARED_MASTER', {
            masterUrl,
            agentCode: meta.agentCode || 'AG1',
            agentUsername: meta.agentUsername || '',
            masterUserId: Number(meta.masterUserId || 1),
            lastSnapshotAt: new Date().toISOString()
        });
        ensureSyncSchema(db);
        const nowRow = db.prepare(`SELECT datetime('now', 'localtime') AS now`).get();
        db.prepare(`
            UPDATE "LanSyncConfig"
            SET "SyncEnabled" = 1, "SyncRole" = 'AGENT', "AgentCode" = ?, "MasterUrl" = ?, "SyncKey" = ?,
                "SyncUserId" = ?, "LastSyncAt" = ?, "LastPeerStatus" = 'ONLINE',
                "LastSyncSummary" = 'Full Master DB Replica Active', "UpdatedAt" = datetime('now', 'localtime')
            WHERE "ConfigID" = 1
        `).run(meta.agentCode || 'AG1', masterUrl, syncKey || '', Number(meta.masterUserId || 1), nowRow?.now || null);
        invalidateSyncConfigCache();
        setImmediate(() => {
            try {
                require('../utils/lanDocProxy').syncAllDocFilesFromMaster({ force: true }).catch(() => { });
            } catch (_) { }
        });
        return db;
    } finally {
        clearTimeout(timer);
        try { if (fs.existsSync(tmpDownload)) fs.unlinkSync(tmpDownload); } catch (_) { }
    }
}

// POST /api/sync/agent-login - Authenticate Agent against Master (or offline cache) & activate isolated master_replica.db
router.post('/agent-login', async (req, res) => {
    if (!requireSyncAdmin(req, res)) return;
    try {
        let db = getDb();
        ensureSyncSchema(db);
        const body = req.body || {};
        const pin = String(body.pin || '').trim();
        let masterUrl = normalizeUrl(body.masterUrl);
        const username = String(body.username || '').trim();
        const password = String(body.password || '');

        if (!username || !password) {
            return res.status(400).json({ success: false, error: 'Agent Username aur Password dono daalein.' });
        }

        const modeInfo = readSyncMode();
        if (!masterUrl) {
            const curCfg = getSyncConfigSync(db);
            masterUrl = curCfg.masterUrl || modeInfo.masterUrl || '';
        }

        let verifiedProfile = null;
        let masterReachable = false;

        if (masterUrl && pin) {
            const tryVerify = async (targetUrl) => {
                const ctrl = new AbortController();
                const t = setTimeout(() => ctrl.abort(), 3000);
                try {
                    return await fetch(`${targetUrl}/api/sync/verify-agent`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ pin, username, password }),
                        signal: ctrl.signal
                    });
                } finally {
                    clearTimeout(t);
                }
            };
            let resp = null;
            try {
                resp = await tryVerify(masterUrl);
                masterReachable = true;
            } catch (_) {
                // Router / Wi-Fi badalne par Master PC ka naya IP auto-find karein
                const curCfg = getSyncConfigSync(db);
                const rediscovered = await rediscoverPairedMasterUrl(db, {
                    ...curCfg,
                    masterUrl,
                    syncKey: pin
                }, { force: true });
                if (rediscovered) {
                    masterUrl = rediscovered;
                    try {
                        resp = await tryVerify(masterUrl);
                        masterReachable = true;
                    } catch (_) {
                        masterReachable = false;
                    }
                } else {
                    masterReachable = false;
                }
            }
            if (masterReachable && resp) {
                const j = await resp.json().catch(() => ({}));
                if (!resp.ok || !j.success) {
                    return res.status(resp.status || 401).json({
                        success: false,
                        error: j.error || 'Agent Login verify nahi hua.'
                    });
                }
                verifiedProfile = j.user;
            }
        }

        const replicaPath = getReplicaDbPath();
        let agentUserRow = null;
        let masterUserId = Number(verifiedProfile?.masterUserId || modeInfo.masterUserId || 1);

        if (masterReachable && verifiedProfile) {
            const verifiedPcName = String(verifiedProfile.masterPcName || '').trim();
            const sameMasterHost = Boolean(
                verifiedPcName && modeInfo.masterPcName && verifiedPcName.toLowerCase() === String(modeInfo.masterPcName).toLowerCase()
            );
            const needFreshReplica = !fs.existsSync(replicaPath) || (!sameMasterHost && modeInfo.masterUrl && modeInfo.masterUrl !== masterUrl);
            if (needFreshReplica) {
                db = await downloadAndActivateMasterReplica(masterUrl, pin, {
                    agentCode: verifiedProfile.agentCode,
                    agentUsername: verifiedProfile.username,
                    masterUserId,
                    ...(verifiedPcName ? { masterPcName: verifiedPcName } : {})
                });
            } else {
                db = await switchActiveDb('SHARED_MASTER', {
                    masterUrl,
                    agentCode: verifiedProfile.agentCode,
                    agentUsername: verifiedProfile.username,
                    masterUserId,
                    ...(verifiedPcName ? { masterPcName: verifiedPcName } : {})
                });
                ensureSyncSchema(db);
                db.prepare(`
                    UPDATE "LanSyncConfig"
                    SET "SyncEnabled" = 1, "SyncRole" = 'AGENT', "AgentCode" = ?, "MasterUrl" = ?,
                        "MasterPcName" = CASE WHEN ? <> '' THEN ? ELSE "MasterPcName" END,
                        "SyncKey" = ?, "SyncUserId" = ?, "UpdatedAt" = datetime('now', 'localtime')
                    WHERE "ConfigID" = 1
                `).run(verifiedProfile.agentCode, masterUrl, verifiedPcName, verifiedPcName, pin, masterUserId);
                invalidateSyncConfigCache();
            }

            const hash = await bcrypt.hash(password, 10);
            agentUserRow = db.prepare('SELECT * FROM "Users" WHERE LOWER("Username") = LOWER(?) AND "IsActive" = 1 LIMIT 1').get(username);
            if (agentUserRow && Number(agentUserRow.UserID) !== 1 && agentUserRow.Role !== 'SuperAdmin'
                && (agentUserRow.Role === 'Staff' || verifiedProfile.role === 'Staff')) {
                const role = verifiedProfile.role || agentUserRow.Role || 'User';
                const permissionsJson = role === 'Staff'
                    ? JSON.stringify(resolveStaffPermissions(
                        Array.isArray(verifiedProfile.permissions)
                            ? verifiedProfile.permissions
                            : agentUserRow.PermissionsJson
                    ))
                    : null;
                db.prepare(`
                    UPDATE "Users"
                    SET "PasswordHash" = ?, "ShopName" = ?, "OwnerName" = ?, "Role" = ?, "ParentUserID" = ?,
                        "PermissionsJson" = ?, "IsActive" = 1, "UpdatedAt" = datetime('now', 'localtime')
                    WHERE "UserID" = ?
                `).run(
                    hash,
                    verifiedProfile.shopName,
                    verifiedProfile.ownerName,
                    role,
                    verifiedProfile.parentUserId || null,
                    permissionsJson,
                    agentUserRow.UserID
                );
                agentUserRow = db.prepare('SELECT * FROM "Users" WHERE "UserID" = ?').get(agentUserRow.UserID);
            } else if (agentUserRow && Number(agentUserRow.UserID) !== 1 && agentUserRow.Role !== 'SuperAdmin') {
                db.prepare(`
                    UPDATE "Users"
                    SET "PasswordHash" = ?, "ShopName" = ?, "OwnerName" = ?, "IsActive" = 1,
                        "UpdatedAt" = datetime('now', 'localtime')
                    WHERE "UserID" = ?
                `).run(hash, verifiedProfile.shopName, verifiedProfile.ownerName, agentUserRow.UserID);
                agentUserRow = db.prepare('SELECT * FROM "Users" WHERE "UserID" = ?').get(agentUserRow.UserID);
            } else if (!agentUserRow) {
                const apiToken = crypto.randomBytes(24).toString('hex');
                const role = verifiedProfile.role || 'User';
                const ins = db.prepare(`
                    INSERT INTO "Users" ("Username", "PasswordHash", "ShopName", "OwnerName", "Role", "IsActive", "ApiToken", "ParentUserID", "PermissionsJson", "CreatedAt", "UpdatedAt")
                    VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, datetime('now', 'localtime'), datetime('now', 'localtime'))
                `).run(
                    verifiedProfile.username,
                    hash,
                    verifiedProfile.shopName,
                    verifiedProfile.ownerName,
                    role,
                    apiToken,
                    verifiedProfile.parentUserId || null,
                    role === 'Staff' && Array.isArray(verifiedProfile.permissions)
                        ? JSON.stringify(resolveStaffPermissions(verifiedProfile.permissions))
                        : null
                );
                agentUserRow = db.prepare('SELECT * FROM "Users" WHERE "UserID" = ?').get(ins.lastInsertRowid);
            }

            if (verifiedProfile.shopProfile) {
                applyMasterShopProfileOnAgent(db, masterUserId, verifiedProfile.shopProfile);
            }
        } else {
            // Main PC is offline -> switch to existing master_replica.db and verify locally
            if (!fs.existsSync(replicaPath)) {
                return res.status(401).json({ success: false, error: 'Main PC offline hai aur is PC par Master Replica pehle se save nahi hai. Ek baar Main PC ON karke connect karein.' });
            }
            db = await switchActiveDb('SHARED_MASTER', { agentUsername: username });
            ensureSyncSchema(db);
            agentUserRow = db.prepare('SELECT * FROM "Users" WHERE LOWER("Username") = LOWER(?) AND "IsActive" = 1 LIMIT 1').get(username);
            if (!agentUserRow || Number(agentUserRow.UserID) === 1) {
                return res.status(401).json({ success: false, error: 'Main PC offline hai aur is PC par ye Agent pehle se login nahi tha.' });
            }
            const okLocal = await bcrypt.compare(password, agentUserRow.PasswordHash || '');
            if (!okLocal) {
                return res.status(401).json({ success: false, error: 'Galat Agent Password.' });
            }
            const curCfg = getSyncConfigSync(db);
            masterUserId = Number(curCfg.syncUserId || modeInfo.masterUserId || 1);
            db.prepare(`
                UPDATE "LanSyncConfig"
                SET "SyncEnabled" = 1, "SyncRole" = 'AGENT', "SyncUserId" = ?, "UpdatedAt" = datetime('now', 'localtime')
                WHERE "ConfigID" = 1
            `).run(masterUserId);
            invalidateSyncConfigCache();
        }

        // Trigger delta sync (non-blocking if offline)
        const syncRes = await runAgentSyncCycle().catch(() => ({ ok: false }));

        const userPayload = {
            UserID: Number(masterUserId),
            ActualUserID: Number(agentUserRow.UserID),
            Username: agentUserRow.Username,
            ShopName: verifiedProfile?.shopName || agentUserRow.ShopName,
            OwnerName: agentUserRow.OwnerName || agentUserRow.Username,
            ActorName: agentUserRow.OwnerName || agentUserRow.Username,
            Role: agentUserRow.Role || 'User',
            IsStaff: agentUserRow.Role === 'Staff',
            Permissions: agentUserRow.Role === 'Staff'
                ? resolveStaffPermissions(agentUserRow.PermissionsJson)
                : null,
            // Agent session sirf Shared Master replica DB par valid hai. OWN_PC
            // par switch hote hi middleware ise reject karke local identity deta hai.
            dataMode: 'SHARED_MASTER'
        };
        const token = jwt.sign(userPayload, getJwtSecret(), { expiresIn: '30d' });

        res.cookie('token', token, {
            httpOnly: false,
            maxAge: 30 * 24 * 60 * 60 * 1000,
            sameSite: 'lax',
            path: '/'
        });

        res.json({
            success: true,
            token,
            user: userPayload,
            syncResult: syncRes,
            message: `✅ Shared Network Server (Master Replica DB) se connect ho gaye! (${userPayload.ShopName})`
        });
    } catch (err) {
        console.error('[Agent Login Error]:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/sync/switch-own-pc - Switch back to Own PC Server (cash_management.db)
// Single-flight: agar user dobara click kare to same switch join ho jaye, do
// parallel DB switches na chalein.
let ownPcSwitchPromise = null;

function withSwitchTimeout(promise, ms) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            const err = new Error('Own PC switch timeout');
            err.code = 'SWITCH_TIMEOUT';
            reject(err);
        }, ms);
        promise.then(
            (value) => { clearTimeout(timer); resolve(value); },
            (err) => { clearTimeout(timer); reject(err); }
        );
    });
}

function switchToOwnPcOnce() {
    if (ownPcSwitchPromise) return ownPcSwitchPromise;
    ownPcSwitchPromise = (async () => {
        const startedAt = Date.now();
        const db = await switchActiveDb('OWN_PC');
        ensureSyncSchema(db);
        db.prepare(`
            UPDATE "LanSyncConfig"
            SET "SyncEnabled" = 0, "SyncRole" = 'STANDALONE', "UpdatedAt" = datetime('now', 'localtime')
            WHERE "ConfigID" = 1
        `).run();
        invalidateSyncConfigCache();
        const elapsedMs = Date.now() - startedAt;
        console.log(`[Sync] Own PC switch complete in ${elapsedMs}ms`);
        return { elapsedMs };
    })().finally(() => { ownPcSwitchPromise = null; });
    return ownPcSwitchPromise;
}

router.post('/switch-own-pc', async (req, res) => {
    if (!requireSyncAdmin(req, res)) return;
    try {
        const result = await withSwitchTimeout(switchToOwnPcOnce(), 25000);
        res.json({
            success: true,
            switchedToOwnPc: true,
            activeMode: 'OWN_PC',
            elapsedMs: result.elapsedMs,
            message: '✅ Own PC Server (Apna Local Database) active ho gaya.'
        });
    } catch (err) {
        console.error('[Sync] switch-own-pc failed:', err && err.message ? err.message : err);
        if (err && err.code === 'SWITCH_TIMEOUT') {
            return res.status(504).json({
                success: false,
                code: 'SWITCH_TIMEOUT',
                error: 'Own PC switch me zyada samay lag raha hai. Server background me switch kar raha hai — 10 second baad app dobara try karein.'
            });
        }
        res.status(500).json({ success: false, error: err.message });
    }
});

// GET /api/sync/peers - List connected Agent PCs, usernames & entry counts
router.get('/peers', (req, res) => {
    try {
        const db = getDb();
        ensureSyncSchema(db);
        const peers = db.prepare('SELECT * FROM "LanSyncPeers" ORDER BY "LastSyncAt" DESC').all();
        const enriched = peers.map(p => {
            let entryCount = p.EntryCount || 0;
            if (p.AgentCode) {
                try {
                    const r = db.prepare('SELECT COUNT(*) AS cnt FROM "UniversalTxnRegistry" WHERE "AgentCode" = ? AND "IsActive" = 1').get(p.AgentCode);
                    if (r) entryCount = r.cnt || 0;
                } catch (_) { }
            }
            const lastTs = p.LastSyncAt ? new Date(String(p.LastSyncAt).replace(' ', 'T')).getTime() : 0;
            const isOnline = lastTs > 0 && (Date.now() - lastTs) < 120000;
            return { ...p, EntryCount: entryCount, isOnline };
        });
        res.json({ success: true, peers: enriched });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// GET /api/sync/document-files (Master lists active document files so Agents mirror public/uploads/documents/)
router.get('/document-files', (req, res) => {
    try {
        if (rejectIfPinBlocked(req, res, 'docfile')) return;
        const db = getDb();
        ensureSyncSchema(db);
        const cfg = getSyncConfigSync(db);
        if (!cfg.syncEnabled || cfg.syncRole !== 'MASTER') {
            return res.status(403).json({ success: false, error: 'Ye PC Master Server mode me set nahi hai.' });
        }
        const providedKey = String(req.headers['x-sync-key'] || '').trim();
        if (!cfg.syncKey || providedKey !== cfg.syncKey) {
            recordPinFailure(req, 'docfile');
            return res.status(401).json({ success: false, error: 'Galat Sync Key' });
        }
        clearPinFailures(req, 'docfile');

        const { listLocalDocFiles } = require('../utils/lanDocProxy');
        return res.json({ success: true, files: listLocalDocFiles() });
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});

// GET /api/sync/document-file/:fileName (Master serves document files to authenticated Agents via X-Sync-Key)
router.get('/document-file/:fileName', (req, res) => {
    try {
        if (rejectIfPinBlocked(req, res, 'docfile')) return;
        const db = getDb();
        ensureSyncSchema(db);
        const cfg = getSyncConfigSync(db);
        if (!cfg.syncEnabled || cfg.syncRole !== 'MASTER') {
            return res.status(403).json({ success: false, error: 'Ye PC Master Server mode me set nahi hai.' });
        }
        const providedKey = String(req.headers['x-sync-key'] || '').trim();
        if (!cfg.syncKey || providedKey !== cfg.syncKey) {
            recordPinFailure(req, 'docfile');
            return res.status(401).json({ success: false, error: 'Galat Sync Key' });
        }
        clearPinFailures(req, 'docfile');

        const { sanitizeDocFileName, resolveExistingLocalDoc } = require('../utils/lanDocProxy');
        const safeName = sanitizeDocFileName(req.params.fileName);
        if (!safeName) {
            return res.status(400).json({ success: false, error: 'Invalid document filename' });
        }
        const fullPath = resolveExistingLocalDoc(safeName);
        if (!fullPath) {
            return res.status(404).json({ success: false, error: 'Document file Master PC par nahi mili' });
        }
        res.setHeader('Cache-Control', 'private, max-age=3600');
        return res.sendFile(fullPath);
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});

// GET /api/sync/snapshot - Master serves atomic online SQLite snapshot for Agent's master_replica.db
router.get('/snapshot', async (req, res) => {
    let tmpFile = null;
    try {
        if (rejectIfPinBlocked(req, res)) return;
        const db = getDb();
        ensureSyncSchema(db);
        const cfg = getSyncConfigSync(db);

        if (!cfg.syncEnabled || cfg.syncRole !== 'MASTER') {
            return res.status(403).json({ success: false, error: 'Ye PC Master Server mode me set nahi hai.' });
        }

        const providedKey = String(req.headers['x-sync-key'] || '').trim();
        if (!cfg.syncKey || providedKey !== cfg.syncKey) {
            recordPinFailure(req);
            return res.status(401).json({ success: false, error: 'Galat Sync Key!' });
        }
        clearPinFailures(req);

        tmpFile = path.join(os.tmpdir(), `cmbc_master_snap_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.db`);
        await db.backup(tmpFile);

        // Strip Master's LanSyncConfig/Peers from snapshot before sending
        const snapDb = new Database(tmpFile);
        try {
            snapDb.exec(`
                UPDATE "LanSyncConfig" SET "SyncEnabled" = 0, "SyncRole" = 'STANDALONE', "SyncKey" = '', "MasterUrl" = '' WHERE "ConfigID" = 1;
                DELETE FROM "LanSyncPeers";
            `);
        } catch (_) { } finally {
            snapDb.close();
        }

        const cleanup = () => {
            if (tmpFile) {
                const f = tmpFile;
                tmpFile = null;
                try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_) { }
            }
        };
        res.on('finish', cleanup);
        res.on('close', cleanup);
        res.sendFile(tmpFile);
    } catch (err) {
        if (tmpFile) {
            try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (_) { }
        }
        console.error('[LAN Sync Snapshot Error]:', err);
        if (!res.headersSent) res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/sync/exchange (Master endpoint called by Agent PCs via X-Sync-Key)
router.post('/exchange', (req, res) => {
    try {
        if (rejectIfPinBlocked(req, res, 'exchange')) return;
        const db = getDb();
        ensureSyncSchema(db);
        const cfg = getSyncConfigSync(db);

        if (!cfg.syncEnabled || cfg.syncRole !== 'MASTER') {
            return res.status(403).json({ success: false, error: 'Ye PC Master Server mode me set nahi hai.' });
        }

        const providedKey = String(req.headers['x-sync-key'] || '').trim();
        if (!cfg.syncKey || providedKey !== cfg.syncKey) {
            recordPinFailure(req, 'exchange');
            return res.status(401).json({ success: false, error: 'Galat Sync Key! Master aur Agent me same Sync Key daalein.' });
        }
        clearPinFailures(req, 'exchange');

        const result = processMasterExchange(req.body || {}, { ip: req.ip || req.connection?.remoteAddress || '' });
        // Only wake up the Master's open screens when the Agent actually changed
        // something. A normal 45-second heartbeat must stay completely silent.
        res.locals.syncChanged = Number(result.appliedCount || 0) > 0
            || Number(result.deletedCount || 0) > 0
            || (Array.isArray(result.confirmedNumbers) && result.confirmedNumbers.length > 0);
        res.json({ success: true, ...result });
    } catch (err) {
        console.error('[LAN Sync Exchange Error]:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

const LAN_BUNDLE_SKIP_DIRS = new Set([
    'database/data', 'logs', 'uploads', 'backups', 'temp_update_extract', 'scratch', 'dist', 'build', 'tmp'
]);
const LAN_BUNDLE_SKIP_FILES = new Set([
    'config/telemetry-admin.local.json',
    'config/licenses.json',
    'config/personal_keys_history.json',
    'config/node-path.txt',
    'telemetry-worker/.dev.vars'
]);
const LAN_BUNDLE_SKIP_EXTENSIONS = ['.db', '.db-wal', '.db-shm', '.db-journal', '.log', '.zip'];
let cachedLanBundle = { version: null, fingerprint: null, buf: null, etag: null };

function getLanBundleSourceFingerprint(rootDir) {
    const hash = crypto.createHash('sha256');
    const walk = (dir) => {
        const entries = fs.readdirSync(dir, { withFileTypes: true })
            .sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
            if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
            const fullPath = path.join(dir, entry.name);
            const relativePath = path.relative(rootDir, fullPath).replace(/\\/g, '/');
            const normalizedPath = relativePath.toLowerCase();
            if (entry.isDirectory()) {
                if (LAN_BUNDLE_SKIP_DIRS.has(entry.name.toLowerCase()) || LAN_BUNDLE_SKIP_DIRS.has(normalizedPath)) continue;
                walk(fullPath);
            } else if (entry.isFile()) {
                if (LAN_BUNDLE_SKIP_FILES.has(normalizedPath)) continue;
                const lowerName = entry.name.toLowerCase();
                if (LAN_BUNDLE_SKIP_EXTENSIONS.some((ext) => lowerName.endsWith(ext))) continue;
                const stat = fs.statSync(fullPath);
                hash.update(`${relativePath}\0${stat.size}\0${stat.mtimeMs}\0${stat.ctimeMs}\n`);
            }
        }
    };
    walk(rootDir);
    return hash.digest('hex');
}

function readLocalVersionMeta() {
    try {
        const vPath = path.join(__dirname, '..', 'version.json');
        return JSON.parse(fs.readFileSync(vPath, 'utf8'));
    } catch (_) {
        return { version: '1.0.0', branch: 'sqlite', notes: '' };
    }
}

// GET /api/sync/update-manifest (Master serves its version.json to authenticated Agents)
router.get('/update-manifest', (req, res) => {
    try {
        if (rejectIfPinBlocked(req, res)) return;
        const db = getDb();
        ensureSyncSchema(db);
        const cfg = getSyncConfigSync(db);
        if (!cfg.syncEnabled || cfg.syncRole !== 'MASTER') {
            return res.status(403).json({ success: false, error: 'Ye PC Master Server mode me set nahi hai.' });
        }
        const providedKey = String(req.headers['x-sync-key'] || '').trim();
        if (!cfg.syncKey || providedKey !== cfg.syncKey) {
            recordPinFailure(req);
            return res.status(401).json({ success: false, error: 'Galat Sync Key' });
        }
        clearPinFailures(req);

        const meta = readLocalVersionMeta();
        res.json({
            success: true,
            version: meta.version || '1.0.0',
            branch: meta.branch || 'sqlite',
            notes: meta.notes || '',
            lanUpdateEnabled: cfg.lanUpdateEnabled !== false
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// GET /api/sync/update-bundle (Master streams clean app ZIP over LAN to authenticated Agents)
router.get('/update-bundle', (req, res) => {
    try {
        if (rejectIfPinBlocked(req, res)) return;
        const db = getDb();
        ensureSyncSchema(db);
        const cfg = getSyncConfigSync(db);
        if (!cfg.syncEnabled || cfg.syncRole !== 'MASTER') {
            return res.status(403).json({ success: false, error: 'Ye PC Master Server mode me set nahi hai.' });
        }
        if (cfg.lanUpdateEnabled === false) {
            return res.status(403).json({ success: false, error: 'Master PC par LAN Auto-Update OFF hai.' });
        }
        const providedKey = String(req.headers['x-sync-key'] || '').trim();
        if (!cfg.syncKey || providedKey !== cfg.syncKey) {
            recordPinFailure(req);
            return res.status(401).json({ success: false, error: 'Galat Sync Key' });
        }
        clearPinFailures(req);

        const meta = readLocalVersionMeta();
        const ver = meta.version || '1.0.0';
        const rootDir = path.join(__dirname, '..');
        const fingerprint = getLanBundleSourceFingerprint(rootDir);
        if (!cachedLanBundle.buf || cachedLanBundle.version !== ver || cachedLanBundle.fingerprint !== fingerprint) {
            const { createZipFromFolder } = require('../utils/zip');
            const zipBuf = createZipFromFolder(rootDir, {
                skip: [...LAN_BUNDLE_SKIP_FILES],
                skipDirs: [...LAN_BUNDLE_SKIP_DIRS],
                skipExtensions: LAN_BUNDLE_SKIP_EXTENSIONS
            });
            if (getLanBundleSourceFingerprint(rootDir) !== fingerprint) {
                return res.status(503).json({ success: false, error: 'Project files badalte samay update bundle bana; retry karein.' });
            }
            cachedLanBundle = {
                version: ver,
                fingerprint,
                buf: zipBuf,
                etag: `"${crypto.createHash('sha256').update(zipBuf).digest('hex')}"`
            };
        }

        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="cash-management-lan-v${ver}.zip"`);
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('ETag', cachedLanBundle.etag);
        const rangeHeader = String(req.headers.range || '');
        const ifRange = String(req.headers['if-range'] || '');
        const mayResume = rangeHeader && (!ifRange || ifRange === cachedLanBundle.etag);
        if (mayResume) {
            const match = rangeHeader.match(/^bytes=(\d+)-(\d*)$/i);
            if (!match) {
                res.status(416);
                res.setHeader('Content-Range', `bytes */${cachedLanBundle.buf.length}`);
                return res.end();
            }
            const start = Number(match[1]);
            const requestedEnd = match[2] ? Number(match[2]) : cachedLanBundle.buf.length - 1;
            if (start >= cachedLanBundle.buf.length || requestedEnd < start) {
                res.status(416);
                res.setHeader('Content-Range', `bytes */${cachedLanBundle.buf.length}`);
                return res.end();
            }
            const end = Math.min(requestedEnd, cachedLanBundle.buf.length - 1);
            const chunk = cachedLanBundle.buf.subarray(start, end + 1);
            res.status(206);
            res.setHeader('Content-Range', `bytes ${start}-${end}/${cachedLanBundle.buf.length}`);
            res.setHeader('Content-Length', chunk.length);
            return res.end(chunk);
        }
        res.setHeader('Content-Length', cachedLanBundle.buf.length);
        return res.end(cachedLanBundle.buf);
    } catch (err) {
        console.error('[LAN Update Bundle Error]:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;
