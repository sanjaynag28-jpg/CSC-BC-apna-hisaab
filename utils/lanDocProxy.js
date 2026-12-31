'use strict';

/**
 * utils/lanDocProxy.js
 * ---------------------------------------------------------------------------
 * Secure LAN document file proxy between Master <-> Agent PCs.
 * - Strictly sanitizes filenames (zero path traversal).
 * - Serves missing document files on Agent PC directly from Master while
 *   Master is online, caching them atomically under public/uploads/documents/.
 * ---------------------------------------------------------------------------
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DOCS_DIR = path.resolve(path.join(__dirname, '..', 'public', 'uploads', 'documents'));
const MAX_DOC_FETCH_BYTES = 30 * 1024 * 1024; // 30 MB
const FETCH_TIMEOUT_MS = 12000;
const SAFE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/;
const DOC_SYNC_COOLDOWN_MS = 60 * 1000;

let docSyncInFlight = false;
let lastDocSyncAt = 0;

function ensureDocsDir() {
    try {
        if (!fs.existsSync(DOCS_DIR)) fs.mkdirSync(DOCS_DIR, { recursive: true });
    } catch (_) { }
}

function sanitizeDocFileName(rawName) {
    if (!rawName || typeof rawName !== 'string') return null;
    const trimmed = rawName.trim();
    if (!trimmed || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0') || trimmed.includes('..')) {
        return null;
    }
    if (!SAFE_NAME_RE.test(trimmed)) return null;
    return trimmed;
}

function extractSafeDocFileName(rawFileName, rawFilePath) {
    if (rawFileName) {
        const direct = sanitizeDocFileName(String(rawFileName));
        if (direct) return direct;
    }
    if (rawFilePath && typeof rawFilePath === 'string') {
        const base = path.basename(rawFilePath.trim().replace(/\\/g, '/'));
        return sanitizeDocFileName(base);
    }
    return null;
}

function resolveDocPathStrict(rawName) {
    const safeName = sanitizeDocFileName(rawName);
    if (!safeName) return null;
    const resolved = path.resolve(path.join(DOCS_DIR, safeName));
    if (!resolved.startsWith(DOCS_DIR + path.sep)) return null;
    return resolved;
}

function resolveExistingLocalDoc(rawName) {
    const full = resolveDocPathStrict(rawName);
    if (!full) return null;
    try {
        const st = fs.statSync(full);
        if (st.isFile()) return full;
    } catch (_) { }
    return null;
}

async function fetchFromUrl(baseUrl, syncKey, safeName) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
        return await fetch(`${baseUrl}/api/sync/document-file/${encodeURIComponent(safeName)}`, {
            method: 'GET',
            headers: { 'X-Sync-Key': syncKey },
            signal: ctrl.signal
        });
    } finally {
        clearTimeout(timer);
    }
}

async function fetchDocFileFromMaster(rawName) {
    const safeName = sanitizeDocFileName(rawName);
    if (!safeName) return null;

    const { getDb } = require('../database/db');
    const { getSyncConfigSync } = require('../database/syncSchema');
    const db = getDb();
    const cfg = getSyncConfigSync(db);
    if (!cfg || !cfg.syncEnabled || cfg.syncRole !== 'AGENT' || !cfg.masterUrl || !cfg.syncKey) {
        return null;
    }

    let resp = null;
    try {
        resp = await fetchFromUrl(cfg.masterUrl, cfg.syncKey, safeName);
    } catch (_) {
        try {
            const { rediscoverPairedMasterUrl } = require('./lanSync');
            const newUrl = await rediscoverPairedMasterUrl(db, cfg, { force: true });
            if (!newUrl) return null;
            resp = await fetchFromUrl(newUrl, cfg.syncKey, safeName);
        } catch (__) {
            return null;
        }
    }

    if (!resp || !resp.ok) return null;
    const lenHeader = Number(resp.headers.get('content-length') || 0);
    if (lenHeader > MAX_DOC_FETCH_BYTES) return null;

    const buf = Buffer.from(await resp.arrayBuffer());
    if (!buf.length || buf.length > MAX_DOC_FETCH_BYTES) return null;

    ensureDocsDir();
    const targetPath = resolveDocPathStrict(safeName);
    if (!targetPath) return null;

    const tmpPath = `${targetPath}.tmp_${crypto.randomBytes(6).toString('hex')}`;
    try {
        fs.writeFileSync(tmpPath, buf);
        fs.renameSync(tmpPath, targetPath);
        return targetPath;
    } catch (_) {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (__) { }
        return null;
    }
}

async function ensureDocFileAvailable(fileName, filePath) {
    const candidate = extractSafeDocFileName(fileName, filePath);
    if (!candidate) return null;
    const local = resolveExistingLocalDoc(candidate);
    if (local) return local;
    return await fetchDocFileFromMaster(candidate);
}

function listLocalDocFiles() {
    ensureDocsDir();
    const out = [];
    try {
        const entries = fs.readdirSync(DOCS_DIR, { withFileTypes: true });
        for (const entry of entries) {
            if (!entry.isFile()) continue;
            if (entry.name.includes('.tmp_')) continue;
            const safeName = sanitizeDocFileName(entry.name);
            if (!safeName) continue;
            try {
                const st = fs.statSync(path.join(DOCS_DIR, safeName));
                if (st.isFile()) {
                    out.push({ fileName: safeName, size: st.size, mtimeMs: Math.round(st.mtimeMs) });
                }
            } catch (_) { }
        }
    } catch (_) { }
    return out;
}

async function fetchManifestFromUrl(baseUrl, syncKey) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
        return await fetch(`${baseUrl}/api/sync/document-files`, {
            method: 'GET',
            headers: { 'X-Sync-Key': syncKey },
            signal: ctrl.signal
        });
    } finally {
        clearTimeout(timer);
    }
}

async function syncAllDocFilesFromMaster(options = {}) {
    if (docSyncInFlight) return { ok: false, skipped: true, reason: 'already_running' };
    const now = Date.now();
    if (!options.force && (now - lastDocSyncAt) < DOC_SYNC_COOLDOWN_MS) {
        return { ok: true, skipped: true, reason: 'cooldown' };
    }

    const { getDb } = require('../database/db');
    const { getSyncConfigSync } = require('../database/syncSchema');
    let cfg = null;
    let db = null;
    try {
        db = getDb();
        cfg = getSyncConfigSync(db);
    } catch (_) {
        return { ok: false, skipped: true, reason: 'db_unavailable' };
    }
    if (!cfg || !cfg.syncEnabled || cfg.syncRole !== 'AGENT' || !cfg.masterUrl || !cfg.syncKey) {
        return { ok: false, skipped: true, reason: 'not_agent' };
    }

    docSyncInFlight = true;
    try {
        ensureDocsDir();
        let activeUrl = cfg.masterUrl;
        let resp = null;
        try {
            resp = await fetchManifestFromUrl(activeUrl, cfg.syncKey);
        } catch (_) {
            const { rediscoverPairedMasterUrl } = require('./lanSync');
            const newUrl = await rediscoverPairedMasterUrl(db, cfg, { force: true });
            if (!newUrl) return { ok: false, offline: true };
            activeUrl = newUrl;
            resp = await fetchManifestFromUrl(activeUrl, cfg.syncKey);
        }
        if (!resp || !resp.ok) {
            return { ok: false, status: resp ? resp.status : 0 };
        }
        const data = await resp.json().catch(() => ({}));
        const remoteFiles = Array.isArray(data.files) ? data.files : [];
        const localMap = new Map(listLocalDocFiles().map(f => [f.fileName, f.size]));

        let downloaded = 0;
        let failed = 0;
        for (const rf of remoteFiles) {
            if (!rf || !rf.fileName) continue;
            const safeName = sanitizeDocFileName(rf.fileName);
            if (!safeName) continue;
            const remoteSize = Number(rf.size || 0);
            if (remoteSize > MAX_DOC_FETCH_BYTES) continue;
            if (localMap.has(safeName) && localMap.get(safeName) === remoteSize) continue;

            const saved = await fetchDocFileFromMaster(safeName);
            if (saved) downloaded++;
            else failed++;
        }

        lastDocSyncAt = Date.now();
        if (downloaded > 0) {
            console.log(`📁 [LAN Doc Sync] Synced ${downloaded} document file(s) from Master into public/uploads/documents/`);
        }
        return { ok: true, totalRemote: remoteFiles.length, downloaded, failed };
    } catch (err) {
        return { ok: false, error: err.message };
    } finally {
        docSyncInFlight = false;
    }
}

module.exports = {
    DOCS_DIR,
    ensureDocsDir,
    sanitizeDocFileName,
    extractSafeDocFileName,
    resolveDocPathStrict,
    resolveExistingLocalDoc,
    listLocalDocFiles,
    fetchDocFileFromMaster,
    ensureDocFileAvailable,
    syncAllDocFilesFromMaster
};
