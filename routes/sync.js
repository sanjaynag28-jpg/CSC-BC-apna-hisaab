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
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { getDb } = require('../database/db');
const { ensureSyncSchema, getSyncConfigSync, invalidateSyncConfigCache } = require('../database/syncSchema');
const { processMasterExchange, runAgentSyncCycle, getPendingSnCount } = require('../utils/lanSync');

function normalizeUrl(raw) {
    let s = String(raw || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
    s = s.replace(/\/+$/, '');
    try {
        const u = new URL(s);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
        return u.origin;
    } catch (_) {
        return '';
    }
}

// GET /api/sync/config
router.get('/config', (req, res) => {
    try {
        const db = getDb();
        ensureSyncSchema(db);
        const cfg = getSyncConfigSync(db);
        const pendingSnCount = getPendingSnCount(db);
        res.json({ success: true, config: cfg, pendingSnCount });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/sync/config
router.post('/config', (req, res) => {
    try {
        const db = getDb();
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

        let syncKey = String(body.syncKey || '').trim();
        if (syncEnabled && !syncKey) {
            syncKey = crypto.randomBytes(6).toString('hex').toUpperCase();
        }
        let syncUserId = Number(body.syncUserId || getSyncConfigSync(db).syncUserId || 1);
        if (syncRole === 'MASTER') {
            if (!req.user || !req.user.UserID) {
                return res.status(401).json({ success: false, error: 'Authentication required' });
            }
            syncUserId = Number(req.user.UserID);
        }

        db.prepare(`
            UPDATE "LanSyncConfig"
            SET "SyncEnabled" = ?, "SyncRole" = ?, "AgentCode" = ?, "MasterUrl" = ?, "SyncKey" = ?, "SyncUserId" = ?,
                "UpdatedAt" = datetime('now', 'localtime')
            WHERE "ConfigID" = 1
        `).run(syncEnabled, syncRole, agentCode, masterUrl, syncKey, syncUserId);
        invalidateSyncConfigCache();

        const updated = getSyncConfigSync(db);
        res.json({ success: true, config: updated, message: 'LAN Sync settings save ho gayi!' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/sync/setup-agent-login - Auto-create isolated local Agent login linked to Main PC
router.post('/setup-agent-login', async (req, res) => {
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
        const pendingSnCount = getPendingSnCount(db);
        res.json({
            success: true,
            syncEnabled: cfg.syncEnabled,
            syncRole: cfg.syncRole,
            agentCode: cfg.agentCode,
            lastSyncAt: cfg.lastSyncAt,
            lastPeerStatus: cfg.lastPeerStatus,
            lastSyncSummary: cfg.lastSyncSummary,
            pendingSnCount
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
        const pendingSnCount = getPendingSnCount(db);
        const latestCfg = getSyncConfigSync(db);
        res.json({ success: !!result.ok, result, config: latestCfg, pendingSnCount });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/sync/exchange (Master endpoint called by Agent PCs via X-Sync-Key)
router.post('/exchange', (req, res) => {
    try {
        const db = getDb();
        ensureSyncSchema(db);
        const cfg = getSyncConfigSync(db);

        if (!cfg.syncEnabled || cfg.syncRole !== 'MASTER') {
            return res.status(403).json({ success: false, error: 'Ye PC Master Server mode me set nahi hai.' });
        }

        const providedKey = String(req.headers['x-sync-key'] || '').trim();
        if (!cfg.syncKey || providedKey !== cfg.syncKey) {
            return res.status(401).json({ success: false, error: 'Galat Sync Key! Master aur Agent me same Sync Key daalein.' });
        }

        const result = processMasterExchange(req.body || {});
        res.json({ success: true, ...result });
    } catch (err) {
        console.error('[LAN Sync Exchange Error]:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;
