const jwt = require('jsonwebtoken');
const { query, readSyncMode, resolveUserDbPath, getActiveDbPath, runWithDbPath, ensureUserDbInitialized } = require('../database/db');
const { getActiveSession } = require('../utils/sessionStore');
const { resolveShopScope } = require('../utils/requestContext');

// JWT_SECRET getter - reads from process.env at runtime to avoid race condition with server.js auto-generation
function getJwtSecret() {
    const secret = process.env.JWT_SECRET;
    if (!secret) {
        console.warn('⚠️ [Auth] JWT_SECRET env var set nahi hai — token signing fail hoga. JWT_SECRET set karein.');
    }
    return secret;
}

// Local (loopback) auto-login ko env se band kiya ja sakta hai:
//   ALLOW_LOCAL_AUTO_LOGIN=false
// Default true — taaki Sanjay ji ka existing local workflow na toote.
const ALLOW_LOCAL_AUTO_LOGIN = String(process.env.ALLOW_LOCAL_AUTO_LOGIN || '').toLowerCase() !== 'false';
let loopbackAutoLoginWarned = false;

// Cache API Tokens for extension lookups (60s TTL) & JWT active status (15s TTL)
const tokenCache = new Map();
const jwtStatusCache = new Map();

function isLoopback(req) {
    // If request came through Cloudflare Tunnel, reverse proxy, or remote IP, it is NEVER loopback!
    if (req.headers['cf-ray'] || req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']) {
        return false;
    }

    const host = (req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
    // Only direct localhost:4000 or 127.0.0.1:4000 on local PC
    if (!host.startsWith('localhost') && !host.startsWith('127.0.0.1')) {
        return false;
    }

    const ip = req.ip || req.connection?.remoteAddress || '';
    return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

// Public endpoints that never require auth
const PUBLIC_PATHS = [
    '/auth/login',
    '/api/auth/login',
    '/health',
    '/api/health',
    '/app-version',
    '/api/app-version',
    '/logs/client-error',
    '/api/logs/client-error',
    '/extension/version',
    '/api/extension/version',
    '/extension/download',
    '/api/extension/download',
    '/network-info',
    '/api/network-info',
    '/sync/exchange',
    '/api/sync/exchange',
    '/sync/beacon',
    '/api/sync/beacon',
    '/sync/pair',
    '/api/sync/pair',
    '/sync/switch-own-pc',
    '/api/sync/switch-own-pc',
    '/sync/verify-agent',
    '/api/sync/verify-agent',
    '/sync/agent-profile',
    '/api/sync/agent-profile',
    '/sync/ping-paired',
    '/api/sync/ping-paired',
    '/sync/snapshot',
    '/api/sync/snapshot',
    '/sync/document-files',
    '/api/sync/document-files',
    '/sync/update-manifest',
    '/api/sync/update-manifest',
    '/sync/update-bundle',
    '/api/sync/update-bundle'
];

function normalizePath(p) {
    if (!p) return '';
    return p.length > 1 ? p.replace(/\/+$/, '') : p;
}

function isCentralDirectoryPath(req) {
    const raw = String(req.originalUrl || req.path || '').split('?')[0];
    const p = normalizePath(raw).replace(/^\/api(?=\/|$)/, '') || '/';
    return p === '/auth' || p.startsWith('/auth/')
        || p === '/admin' || p.startsWith('/admin/')
        || p === '/sync' || p.startsWith('/sync/');
}

function proceedWithUserDb(req, next) {
    if (!req.user || isCentralDirectoryPath(req)) {
        return next();
    }
    try {
        const targetDb = resolveUserDbPath(req.user);
        if (targetDb) {
            if (targetDb !== getActiveDbPath()) {
                ensureUserDbInitialized(req.user.UserID);
            }
            return runWithDbPath(targetDb, next, { locked: true, userId: req.user.UserID });
        }
    } catch (err) {
        console.warn('⚠️ [UserDB Routing Warning]:', err.message);
    }
    return next();
}

async function isActorActive(actorId) {
    if (!actorId) return false;
    const now = Date.now();
    const cached = jwtStatusCache.get(actorId);
    if (cached && cached.expiresAt > now) {
        return cached.isActive;
    }
    const res = await query('SELECT IsActive FROM Users WHERE UserID = @id', { id: actorId });
    if (!res.recordset || res.recordset.length === 0) {
        jwtStatusCache.set(actorId, { isActive: false, expiresAt: now + 15000 });
        return false;
    }
    const isActive = Number(res.recordset[0].IsActive) === 1;
    jwtStatusCache.set(actorId, { isActive, expiresAt: now + 15000 });
    return isActive;
}

async function authenticateUser(req, res, next) {
    // Extract token if present (Authorization header, Cookie, or Query)
    let token = null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
        token = authHeader.slice(7).trim();
    } else if (req.query && req.query.token) {
        token = req.query.token;
    } else if (req.headers.cookie) {
        const match = req.headers.cookie.match(/(?:^|;\s*)token=([^;]+)/);
        if (match) token = decodeURIComponent(match[1]);
    }

    // 1. Check if public path (exact normalized path match; never prefix-match /api/logs/client-error -> /api/logs/client-errors)
    const relPath = normalizePath((req.path || '').split('?')[0]);
    const fullPath = normalizePath((req.originalUrl || req.url || '').split('?')[0]);
    const isSyncDocFilePath = /^\/(?:api\/)?sync\/document-file\/[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/.test(relPath)
        || /^\/(?:api\/)?sync\/document-file\/[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/.test(fullPath);
    const isPublic = isSyncDocFilePath || PUBLIC_PATHS.some(p => relPath === p || fullPath === p);

    if (isPublic) {
        // If token was passed to public endpoint (e.g. client error logger), decode it silently
        if (token) {
            try {
                const decoded = jwt.verify(token, getJwtSecret());
                req.user = decoded;
            } catch (e) { }
        }
        return next();
    }

    // 2. Check Extension API Token (Header: X-Api-Token)
    const apiToken = req.headers['x-api-token'];
    if (apiToken && typeof apiToken === 'string') {
        const cached = tokenCache.get(apiToken);
        if (cached && cached.expiresAt > Date.now()) {
            req.user = cached.user;
            return proceedWithUserDb(req, next);
        }

        try {
            const userRes = await query(
                'SELECT UserID, Username, ShopName, OwnerName, MobileNumber, Role, ParentUserID, IsActive FROM Users WHERE ApiToken = @token AND IsActive = 1',
                { token: apiToken }
            );
            if (userRes.recordset.length > 0) {
                const u = userRes.recordset[0];
                const userObj = resolveShopScope(u);
                tokenCache.set(apiToken, { user: userObj, expiresAt: Date.now() + 60000 });
                req.user = userObj;
                return proceedWithUserDb(req, next);
            }
        } catch (e) {
            console.error('API token check error:', e.message);
        }
    }

    // 3. Check JWT token
    if (token) {
        try {
            const decoded = jwt.verify(token, getJwtSecret());
            const actorId = Number(decoded.ActualUserID || decoded.UserID);

            // Verify user account is still active (disabled accounts must lose JWT access immediately)
            try {
                const active = await isActorActive(actorId);
                if (!active) {
                    res.clearCookie('token', { path: '/' });
                    return res.status(401).json({
                        success: false,
                        requireLogin: true,
                        accountDisabled: true,
                        error: 'Aapka account disable kar diya gaya hai. Kripya Admin se sampark karein.'
                    });
                }
            } catch (dbErr) {
                console.error('JWT active status check failed:', dbErr.message);
            }

            // Exclusive Session Check for remote non-SuperAdmin users:
            // If another browser or device has logged into this user's account, invalidate the previous session.
            // Loopback requests (Sanjay on localhost or local server hub) are exempt to prevent kicking out remote tenants!
            if (!isLoopback(req) && decoded.Role !== 'SuperAdmin' && actorId !== 1) {
                const activeSession = await getActiveSession(actorId);
                if (activeSession && decoded.sessionToken && decoded.sessionToken !== activeSession) {
                    res.clearCookie('token', { path: '/' });
                    return res.status(401).json({
                        success: false,
                        requireLogin: true,
                        sessionTerminated: true,
                        error: 'Aapka session kisi doosre browser ya device me login hone ke karan band ho gaya hai. Kripya usi browser me kaam karein ya yahan dobara login karein.'
                    });
                }
            }

            // Agent (Shared Master) token sirf replica DB par valid hai. Agar PC
            // OWN_PC server par switch ho chuka hai to purana agent token reject
            // karo, warna app phir bhi agent identity me auto-login dikhata hai.
            if (decoded.dataMode === 'SHARED_MASTER' && readSyncMode().activeMode !== 'SHARED_MASTER') {
                throw new Error('stale agent token for current OWN_PC mode');
            }

            req.user = resolveShopScope(decoded);
            return proceedWithUserDb(req, next);
        } catch (err) {
            // Token is invalid / expired — on Main PC loopback, fall through cleanly to auto-login!
            if (!isLoopback(req)) {
                return res.status(401).json({
                    success: false,
                    requireLogin: true,
                    error: 'Session expired or invalid token. Please login again.'
                });
            }
        }
    }

    // 4. Fallback for Local Server (Sanjay's PC / localhost)
    // Ensures existing local workflows and tabs work smoothly without sudden interruption.
    // Env flag ALLOW_LOCAL_AUTO_LOGIN=false se ise band kiya ja sakta hai.
    if (isLoopback(req) && ALLOW_LOCAL_AUTO_LOGIN) {
        if (!loopbackAutoLoginWarned) {
            loopbackAutoLoginWarned = true;
            console.warn('⚠️ [Auth] Loopback auto-login active (UserID 1). Band karne ke liye ALLOW_LOCAL_AUTO_LOGIN=false set karein.');
        }
        try {
            const { getDb } = require('../database/db');
            const { getSyncConfigSync } = require('../database/syncSchema');
            const db = getDb();
            const syncCfg = getSyncConfigSync(db);
            const modeInfo = typeof readSyncMode === 'function' ? readSyncMode() : {};
            // Agent identity sirf tab auto-login ho jab PC actually Shared Master
            // replica DB par ho. Sirf config me AGENT likha hona kaafi nahi hai.
            const isAgentReplicaMode = modeInfo.activeMode === 'SHARED_MASTER';
            if (syncCfg && syncCfg.syncEnabled && syncCfg.syncRole === 'AGENT' && isAgentReplicaMode) {
                const agUser = modeInfo.agentUsername
                    ? db.prepare('SELECT UserID, Username, ShopName, OwnerName, MobileNumber, Role, ParentUserID FROM Users WHERE LOWER(Username) = LOWER(?) AND IsActive = 1 LIMIT 1').get(modeInfo.agentUsername)
                    : (Number(syncCfg.syncUserId) > 1 ? db.prepare('SELECT UserID, Username, ShopName, OwnerName, MobileNumber, Role, ParentUserID FROM Users WHERE UserID = ? AND IsActive = 1 LIMIT 1').get(syncCfg.syncUserId) : null);
                if (agUser) {
                    const dataScopeUserId = modeInfo.activeMode === 'SHARED_MASTER'
                        ? Number(syncCfg.syncUserId || modeInfo.masterUserId || 1)
                        : Number(agUser.UserID);
                    req.user = resolveShopScope({
                        UserID: dataScopeUserId,
                        ActualUserID: Number(agUser.UserID),
                        Username: agUser.Username,
                        ShopName: agUser.ShopName || 'Main Shop (Agent)',
                        OwnerName: agUser.OwnerName || agUser.Username,
                        MobileNumber: agUser.MobileNumber || '',
                        Role: agUser.Role || 'User'
                    });
                    return proceedWithUserDb(req, next);
                }
            }
        } catch (_) { }
        req.user = resolveShopScope({
            UserID: 1,
            ActualUserID: 1,
            Username: 'admin',
            ShopName: 'CSC & BC Kendra',
            OwnerName: 'Admin',
            Role: 'SuperAdmin'
        });
        return proceedWithUserDb(req, next);
    }

    // 5. Remote user without valid token -> 401 Unauthorized
    return res.status(401).json({
        success: false,
        requireLogin: true,
        error: 'Authentication required. Please log in to access your shop data.'
    });
}

function requireSuperAdmin(req, res, next) {
    if (!req.user || req.user.Role !== 'SuperAdmin') {
        return res.status(403).json({
            success: false,
            error: 'Access denied: Super Admin privileges required.'
        });
    }
    next();
}

function clearAuthTokenCache() {
    tokenCache.clear();
    jwtStatusCache.clear();
}

module.exports = {
    authenticateUser,
    requireSuperAdmin,
    clearAuthTokenCache,
    isLoopback,
    getJwtSecret,
    get JWT_SECRET() {
        return getJwtSecret();
    }
};

