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

        db.prepare(`
            UPDATE "LanSyncConfig"
            SET "SyncEnabled" = ?, "SyncRole" = ?, "AgentCode" = ?, "MasterUrl" = ?, "SyncKey" = ?,
                "UpdatedAt" = datetime('now', 'localtime')
            WHERE "ConfigID" = 1
        `).run(syncEnabled, syncRole, agentCode, masterUrl, syncKey);
        invalidateSyncConfigCache();

        const updated = getSyncConfigSync(db);
        res.json({ success: true, config: updated, message: 'LAN Sync settings save ho gayi!' });
    } catch (err) {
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
