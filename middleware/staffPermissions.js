/**
 * Staff / Agent Permission Guard (Model A: Shared Shop Data, Locked Admin Actions)
 *
 * Per-agent page permissions:
 *  - SuperAdmin sets a Staff account's allowed sidebar pages from
 *    Settings -> Dukaan & Mitra (Users.PermissionsJson).
 *  - UI sidebar + showPage() enforce page access on the client.
 *  - This middleware enforces the same rule on the API:
 *      * Normal module not allowed  -> writes (POST/PUT/PATCH) blocked,
 *        reads allowed so shared dropdowns / dashboard keep working.
 *      * Private admin module not allowed (History / Recycle Bin) -> all blocked.
 *      * Hard safety rules (DELETE, admin, database, import/export, logs)
 *        always stay blocked even if a page is granted.
 */

const { query } = require('../database/db');
const { isLoopback } = require('./auth');
const {
    resolveStaffPermissions,
    pageForApiPath,
    normalizeApiPath,
    PRIVATE_FULL_BLOCK_PAGES
} = require('../utils/pagePermissions');

const ALWAYS_DENIED_PREFIXES = [
    '/admin',
    '/database',
    '/recyclebin',
    '/history',
    '/sync'
];

const WRITE_DENIED_PREFIXES = [
    '/accounts',
    '/categories',
    '/budgets',
    '/csc/services',
    '/settings',
    '/service/modules',
    '/service/services'
];

const EXACT_OR_PREFIX_DENIED = [
    '/system/apply-update',
    '/system/version-reports',
    '/license/activate',
    '/license/admin',
    '/csc/import',
    '/csc/export',
    '/customers/import',
    '/customers/export',
    '/reports/export',
    '/settings/customers/export',
    '/settings/csc/export'
];

// Hard safety blocks — per-agent permission inhe override nahi kar sakti.
const HARD_BLOCK_PREFIXES = ['/admin', '/database'];
const HARD_BLOCK_EXACT_OR_PREFIX = [
    ...EXACT_OR_PREFIX_DENIED,
    '/settings/reset-test-data'
];

function matchesPrefix(p, prefix) {
    return p === prefix || p.startsWith(prefix + '/');
}

/**
 * Legacy synchronous matrix (kept for unit tests / diagnostics).
 * Live API enforcement happens in enforceStaffPermissions() below.
 */
function isStaffBlockedRequest(method, rawPath) {
    const m = String(method || 'GET').toUpperCase();
    const p = normalizeApiPath(rawPath);

    if (m === 'DELETE') {
        return {
            blocked: true,
            reason: 'Suraksha Lock: Staff account se koi record DELETE nahi kiya ja sakta. Kripya Admin (Owner) se kahein.'
        };
    }

    // Agent PCs (logged in as Staff) need top-bar sync status badge and manual Sync Now.
    if ((m === 'GET' && p === '/sync/status') || (m === 'POST' && (p === '/sync/run-now' || p === '/sync/now'))) {
        return { blocked: false };
    }

    if (ALWAYS_DENIED_PREFIXES.some(pref => matchesPrefix(p, pref))) {
        return {
            blocked: true,
            reason: 'Suraksha Lock: Yeh Admin section hai — Staff account par band hai.'
        };
    }

    // Staff can submit browser crash reports (POST /logs/client-error), but cannot view/modify log endpoints.
    if (matchesPrefix(p, '/logs') && !(m === 'POST' && p === '/logs/client-error')) {
        return {
            blocked: true,
            reason: 'Suraksha Lock: System Error Logs sirf Admin ke liye hain.'
        };
    }

    if (EXACT_OR_PREFIX_DENIED.some(pref => matchesPrefix(p, pref))) {
        return {
            blocked: true,
            reason: 'Suraksha Lock: Bulk import/export aur system controls sirf Admin ke liye hain.'
        };
    }

    if (['POST', 'PUT', 'PATCH'].includes(m) && WRITE_DENIED_PREFIXES.some(pref => matchesPrefix(p, pref))) {
        return {
            blocked: true,
            reason: 'Suraksha Lock: Accounts, Service Rates, Categories aur Settings me badlaav sirf Admin kar sakta hai.'
        };
    }

    return { blocked: false };
}

// ---------------------------------------------------------------------------
// Per-agent permission cache (10s) so every API call doesn't hit SQLite.
// ---------------------------------------------------------------------------
const permissionCache = new Map();
const PERMISSION_CACHE_TTL_MS = 10 * 1000;

function clearStaffPermissionCache(userId) {
    if (userId === null || userId === undefined) {
        permissionCache.clear();
        return;
    }
    permissionCache.delete(Number(userId));
}

async function getStaffPermissions(user) {
    const uid = Number(user && (user.ActualUserID || user.UserID));
    if (!uid) return [];

    const now = Date.now();
    const cached = permissionCache.get(uid);
    if (cached && cached.expiresAt > now) return cached.permissions;

    try {
        const res = await query('SELECT PermissionsJson FROM Users WHERE UserID = @id', { id: uid });
        const raw = (res && res.recordset && res.recordset[0]) ? res.recordset[0].PermissionsJson : null;
        const permissions = resolveStaffPermissions(raw);
        permissionCache.set(uid, { permissions, expiresAt: now + PERMISSION_CACHE_TTL_MS });
        return permissions;
    } catch (err) {
        console.error('[Staff Permissions] Failed to load permissions:', err.message);
        const permissions = [];
        permissionCache.set(uid, { permissions, expiresAt: now + PERMISSION_CACHE_TTL_MS });
        return permissions;
    }
}

function deny(res, reason) {
    return res.status(403).json({
        success: false,
        code: 'STAFF_PERMISSION_DENIED',
        error: reason
    });
}

async function enforceStaffPermissions(req, res, next) {
    if (!req.user || req.user.Role !== 'Staff') {
        return next();
    }

    const m = String(req.method || 'GET').toUpperCase();
    const p = normalizeApiPath(req.path || req.originalUrl || req.url);

    // 1) Hard safety blocks — never overridable by a page permission.
    if (m === 'DELETE') {
        return deny(res, 'Suraksha Lock: Staff account se koi record DELETE nahi kiya ja sakta. Kripya Admin (Owner) se kahein.');
    }
    // Local Agent PC (strict loopback only) may apply/defer its own verified LAN update from Master.
    if (m === 'POST' && (p === '/system/apply-update' || p === '/system/defer-update') && isLoopback(req)) {
        try {
            const { isAgentReplicaMode } = require('../utils/autoUpdater');
            if (isAgentReplicaMode()) return next();
        } catch (_) { }
    }
    if (HARD_BLOCK_PREFIXES.some(pref => matchesPrefix(p, pref))) {
        return deny(res, 'Suraksha Lock: Yeh Admin-only section hai — Staff account par band hai.');
    }
    if (HARD_BLOCK_EXACT_OR_PREFIX.some(pref => matchesPrefix(p, pref))) {
        return deny(res, 'Suraksha Lock: Bulk import/export aur system controls sirf Admin ke liye hain.');
    }
    if (matchesPrefix(p, '/logs') && !(m === 'POST' && p === '/logs/client-error')) {
        return deny(res, 'Suraksha Lock: System Error Logs sirf Admin ke liye hain.');
    }

    // 2) Agent PCs need top-bar sync badge and manual Sync Now.
    if ((m === 'GET' && p === '/sync/status') || (m === 'POST' && (p === '/sync/run-now' || p === '/sync/now'))) {
        return next();
    }

    // Permission refresh and version telemetry are not Settings page access.
    if (m === 'POST' && (p === '/sync/refresh-agent-profile' || p === '/system/version-report')) {
        return next();
    }

    // 3) Per-agent page permission.
    const page = pageForApiPath(p);
    if (page) {
        const permissions = await getStaffPermissions(req.user);
        const allowed = permissions.includes(page);
        if (!allowed) {
            const isWrite = m === 'POST' || m === 'PUT' || m === 'PATCH' || m === 'DELETE';
            if (PRIVATE_FULL_BLOCK_PAGES.has(page) || isWrite) {
                return deny(
                    res,
                    `Suraksha Lock: is Staff account ko "${page}" section ki permission nahi hai. Kripya Admin (Shop Owner) se sampark karein.`
                );
            }
        }
    }

    return next();
}

module.exports = {
    enforceStaffPermissions,
    isStaffBlockedRequest,
    clearStaffPermissionCache
};
