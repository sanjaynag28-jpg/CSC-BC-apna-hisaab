'use strict';

const express = require('express');
const router = express.Router();
const { getDb } = require('../database/db');
const portal = require('../utils/customerPortalAgent');
const { getSyncConfigSync } = require('../database/syncSchema');
const { runAgentSyncCycle, triggerAgentSyncSoon } = require('../utils/lanSync');

function isAgentMode(db) {
    try {
        const cfg = getSyncConfigSync(db);
        return Boolean(cfg && cfg.syncEnabled && cfg.syncRole === 'AGENT');
    } catch (_) {
        return false;
    }
}

// GET /api/online-requests - List permanently stored local requests + counts
router.get('/', (req, res) => {
    try {
        const db = getDb();
        portal.ensureOnlineRequestsTable(db);
        const status = String(req.query.status || '').trim();
        const q = String(req.query.q || '').trim().toLowerCase();

        const rows = db.prepare(`
            SELECT LocalID, CloudReqID, ReqCode, ShopHWID, ServiceName, CustomerName, CustomerPhone,
                   Notes, Status, ShopNote, MessagesJson, IsRead, CSCAppID, CreatedAt, UpdatedAt, SavedAt
            FROM OnlineRequests
            ORDER BY CreatedAt DESC, LocalID DESC
            LIMIT 300
        `).all().map(r => {
            let messages = [];
            try { messages = JSON.parse(r.MessagesJson || '[]'); } catch (_) { }
            return { ...r, messages: Array.isArray(messages) ? messages : [] };
        });

        const counts = { total: rows.length, newCount: 0, accepted: 0, completed: 0, rejected: 0, unread: 0 };
        for (const r of rows) {
            if (r.Status === 'New') counts.newCount++;
            else if (r.Status === 'Accepted') counts.accepted++;
            else if (r.Status === 'Completed') counts.completed++;
            else if (r.Status === 'Rejected') counts.rejected++;
            if (!r.IsRead && r.Status === 'New') counts.unread++;
        }

        let filtered = rows;
        if (status && status !== 'All') {
            filtered = filtered.filter(r => r.Status === status);
        }
        if (q) {
            filtered = filtered.filter(r =>
                (String(r.ReqCode) + ' ' + String(r.CustomerName) + ' ' + String(r.CustomerPhone) + ' ' + String(r.ServiceName) + ' ' + String(r.Notes))
                    .toLowerCase().includes(q)
            );
        }

        return res.json({ success: true, counts, requests: filtered });
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});

// GET /api/online-requests/shop-link - Ready-made ?shop=<HWID> direct link & shop location
router.get('/shop-link', (req, res) => {
    try {
        const db = getDb();
        portal.ensureOnlineRequestsTable(db);
        const cfg = portal.getPortalConfig();
        const shop = portal.getShopInfo(db);
        let hwid = portal.getSafeShopHwid();
        if (isAgentMode(db)) {
            const masterRow = db.prepare("SELECT ShopHWID FROM OnlineRequests WHERE ShopHWID IS NOT NULL AND ShopHWID <> '' ORDER BY LocalID DESC LIMIT 1").get();
            if (masterRow && masterRow.ShopHWID) hwid = masterRow.ShopHWID;
        }
        const baseUrl = cfg.endpoint || 'https://cmbc-customer-portal.sanjaynag28.workers.dev';
        const requestUrl = `${baseUrl}/?shop=${encodeURIComponent(hwid)}`;
        return res.json({
            success: true,
            shopHwid: hwid,
            shopName: shop.shopName,
            shopPhone: shop.shopPhone,
            shopAddress: shop.shopAddress,
            areaPincode: cfg.areaPincode || '',
            lat: cfg.lat,
            lng: cfg.lng,
            requestUrl,
            portalUrl: baseUrl,
            configured: cfg.configured,
            isAgentMode: isAgentMode(db)
        });
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/online-requests/shop-location - Save area/pincode & GPS location + sync to Cloudflare
router.post('/shop-location', async (req, res) => {
    try {
        const { areaPincode, lat, lng } = req.body || {};
        const nextCfg = portal.savePortalConfig({
            areaPincode: String(areaPincode || '').trim(),
            lat: (lat === '' || lat === undefined || lat === null) ? null : Number(lat),
            lng: (lng === '' || lng === undefined || lng === null) ? null : Number(lng)
        });
        const db = getDb();
        const syncRes = await portal.syncShopProfileToPortal(db, nextCfg, true);
        return res.json({
            success: true,
            areaPincode: nextCfg.areaPincode,
            lat: nextCfg.lat,
            lng: nextCfg.lng,
            synced: Boolean(syncRes && syncRes.ok)
        });
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/online-requests/sync - Pull new requests & sync shop profile right now
router.post('/sync', async (req, res) => {
    try {
        const db = getDb();
        if (isAgentMode(db)) {
            const syncRes = await runAgentSyncCycle();
            if (!syncRes || !syncRes.ok) {
                return res.status(502).json({ success: false, error: syncRes?.error || 'Main PC se sync nahi ho paya.' });
            }
            return res.json({ success: true, pulledFromMaster: true, saved: syncRes.appliedCount || 0 });
        }
        let cfg = portal.getPortalConfig();
        if (!cfg.configured && cfg.enabled && cfg.endpoint) {
            cfg = await portal.ensureShopRegistered(db, cfg);
        }
        if (!cfg.configured) {
            return res.status(400).json({ success: false, error: 'Customer Status Portal abhi configure/enable nahi hai.' });
        }
        await portal.syncShopProfileToPortal(db, cfg, false);
        const pull = await portal.pullAndSaveServiceRequests(db, cfg);
        return res.json({ success: true, ...pull });
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/online-requests/:localId/status - Update status permanently & push live to Cloudflare
router.post('/:localId/status', async (req, res) => {
    try {
        const localId = Number(req.params.localId);
        const status = ['New', 'Accepted', 'Completed', 'Rejected'].includes(req.body?.status) ? req.body.status : '';
        const shopNote = String(req.body?.shopNote || '').trim().slice(0, 240);
        if (!localId || !status) {
            return res.status(400).json({ success: false, error: 'Valid request ID and status required' });
        }
        const db = getDb();
        portal.ensureOnlineRequestsTable(db);
        const row = db.prepare('SELECT LocalID, CloudReqID, MessagesJson FROM OnlineRequests WHERE LocalID = ? LIMIT 1').get(localId);
        if (!row) return res.status(404).json({ success: false, error: 'Request nahi mili' });

        let msgs = [];
        try { msgs = JSON.parse(row.MessagesJson || '[]'); } catch (_) { }
        const nowIso = new Date().toISOString();
        if (shopNote) msgs.push({ sender: 'shop', text: shopNote, at: nowIso });
        const trimmed = msgs.slice(-30);

        db.prepare(`
            UPDATE OnlineRequests SET Status = ?, ShopNote = ?, MessagesJson = ?, IsRead = 1, UpdatedAt = ?
            WHERE LocalID = ?
        `).run(status, shopNote, JSON.stringify(trimmed), nowIso, localId);

        const cfg = portal.getPortalConfig();
        let cloudSynced = false;
        if (cfg.configured && row.CloudReqID) {
            const pr = await portal.pushRequestStatusToPortal(cfg, row.CloudReqID, status, shopNote, false);
            cloudSynced = Boolean(pr && pr.ok);
        } else if (isAgentMode(db)) {
            triggerAgentSyncSoon(300);
        }

        return res.json({ success: true, localId, status, shopNote, messages: trimmed, cloudSynced, updatedAt: nowIso });
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/online-requests/:localId/reply - Send reply message WITHOUT changing status
router.post('/:localId/reply', async (req, res) => {
    try {
        const localId = Number(req.params.localId);
        const text = String(req.body?.text || '').trim().slice(0, 300);
        if (!localId || !text) return res.status(400).json({ success: false, error: 'Message likhein.' });
        const db = getDb();
        portal.ensureOnlineRequestsTable(db);
        const row = db.prepare('SELECT LocalID, CloudReqID, Status, MessagesJson FROM OnlineRequests WHERE LocalID = ? LIMIT 1').get(localId);
        if (!row) return res.status(404).json({ success: false, error: 'Request nahi mili' });

        let msgs = [];
        try { msgs = JSON.parse(row.MessagesJson || '[]'); } catch (_) { }
        const nowIso = new Date().toISOString();
        msgs.push({ sender: 'shop', text, at: nowIso });
        const trimmed = msgs.slice(-30);
        db.prepare('UPDATE OnlineRequests SET ShopNote = ?, MessagesJson = ?, IsRead = 1, UpdatedAt = ? WHERE LocalID = ?')
            .run(text, JSON.stringify(trimmed), nowIso, localId);

        const cfg = portal.getPortalConfig();
        let cloudSynced = false;
        if (cfg.configured && row.CloudReqID) {
            const pr = await portal.pushRequestStatusToPortal(cfg, row.CloudReqID, row.Status, text, true);
            cloudSynced = Boolean(pr && pr.ok);
        } else if (isAgentMode(db)) {
            triggerAgentSyncSoon(300);
        }
        return res.json({ success: true, localId, messages: trimmed, cloudSynced, updatedAt: nowIso });
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/online-requests/:localId/seen - Mark customer messages seen (Blue Tick) & sync to Cloudflare
router.post('/:localId/seen', async (req, res) => {
    try {
        const localId = Number(req.params.localId);
        if (!localId) return res.status(400).json({ success: false, error: 'Invalid ID' });
        const db = getDb();
        portal.ensureOnlineRequestsTable(db);
        const row = db.prepare('SELECT LocalID, CloudReqID, MessagesJson FROM OnlineRequests WHERE LocalID = ? LIMIT 1').get(localId);
        if (!row) return res.status(404).json({ success: false, error: 'Request nahi mili' });
        let msgs = [];
        try { msgs = JSON.parse(row.MessagesJson || '[]'); } catch (_) { }
        const nowIso = new Date().toISOString();
        const updated = (Array.isArray(msgs) ? msgs : []).map(m => m.sender === 'customer' ? { ...m, seen: true, seenAt: m.seenAt || nowIso } : m);
        db.prepare('UPDATE OnlineRequests SET MessagesJson = ?, IsRead = 1 WHERE LocalID = ?')
            .run(JSON.stringify(updated), localId);
        const cfg = portal.getPortalConfig();
        if (cfg.configured && row.CloudReqID) {
            await portal.pushRequestSeenToPortal(cfg, row.CloudReqID);
        } else if (isAgentMode(db)) {
            triggerAgentSyncSoon(300);
        }
        return res.json({ success: true, messages: updated });
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;
