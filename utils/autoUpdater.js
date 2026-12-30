/**
 * utils/autoUpdater.js
 * ============================================================================
 * Automatic Silent Update Engine for CSC-BC-apna-hisaab
 * Repo: https://github.com/sanjaynag28-jpg/CSC-BC-apna-hisaab (Public)
 *
 * Guarantees:
 * - Zero Data Loss: NEVER touches .env, database/data/, public/uploads/,
 *   backups/, logs/, or SQL Server user records.
 * - Auto-Backup First: Runs database/backup-runner.js before applying code.
 * - Dual-Mode: Works with Git (git fetch + reset) OR without Git (GitHub ZIP).
 * - Offline Safe: 5-second timeout; if internet is down, skips silently.
 * - Developer Safe: Skips automatically if AUTO_UPDATE_DISABLED=true in .env
 *   or if local uncommitted Git changes exist (unless --force is passed).
 * - Download-First, Apply-Later: runSilentAutoUpdate hamesha pehle poora
 *   code+npm packages download/verify karke stage karta hai. Live server par
 *   kabhi seedha apply/restart nahi hota (direct path sirf explicit
 *   allowImmediateApply opt-in par, koi production caller use nahi karta).
 * - Startup Apply: Staged update sirf user ke "Abhi Update Karein" ya PC
 *   cold restart par apply hota hai — supervisor crash-restart par nahi, taaki
 *   beech kaam me app band na ho.
 * ============================================================================
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const os = require('os');
const { execFileSync, execFile, spawn } = require('child_process');
const { pipeline } = require('stream');
const { createRequire } = require('module');

const ROOT_DIR = path.resolve(__dirname, '..');
const VERSION_FILE = path.join(ROOT_DIR, 'version.json');
const PKG_FILE = path.join(ROOT_DIR, 'package.json');
const LOG_DIR = path.join(ROOT_DIR, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'auto-update.log');
const STAGING_DIR = path.join(ROOT_DIR, '.auto-update-staging');
const PENDING_UPDATE_FILE = path.join(STAGING_DIR, 'pending-update.json');
const TMP_DIR = path.join(STAGING_DIR, 'download-cache');
const LOCK_FILE = path.join(LOG_DIR, '.auto_update.lock');
const UPDATING_FLAG_FILE = path.join(LOG_DIR, '.updating');
// Startup-apply gating: staged update sirf tab apply hoga jab (a) user ne khud
// "Abhi Update Karein" dabakar authorize kiya ho, ya (b) PC cold restart ho
// (heartbeat purana / nayi Windows boot). Supervisor ke crash-restart par aur
// heartbeat file na hone par beech kaam me apply NAHI hoga taaki kaam band na ho.
const HEARTBEAT_FILE = path.join(LOG_DIR, '.server-heartbeat.json');
const APPLY_AUTHORIZED_FILE = path.join(LOG_DIR, '.apply-update-authorized.json');
const DEFERRED_UPDATE_FILE = path.join(LOG_DIR, 'deferred-update.json');
const COLD_START_HEARTBEAT_AGE_MS = 45000;

const REPO_OWNER = 'sanjaynag28-jpg';
const REPO_NAME = 'CSC-BC-apna-hisaab';
let BRANCH = 'sqlite';
let branchFromManifest = false;
try {
    const vJson = JSON.parse(fs.readFileSync(VERSION_FILE, 'utf8').replace(/^\uFEFF/, ''));
    if (vJson.branch) {
        BRANCH = vJson.branch;
        branchFromManifest = true;
    }
} catch (_) { }

// version.json hi edition ka source of truth hai. Git checkout galti se main par
// ho lekin build SQLite ka hai, to bhi updater ko sqlite branch hi use karni chahiye.
if (!branchFromManifest) {
    try {
        const gitBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ROOT_DIR, encoding: 'utf8', timeout: 3000, windowsHide: true }).trim();
        if (gitBranch && gitBranch !== 'HEAD' && (gitBranch === 'sqlite' || gitBranch === 'main')) {
            BRANCH = gitBranch;
        }
    } catch (_) { }
}
// Sirf is installation ka apna branch use karo. "main" fallback kabhi mat lagao —
// agar SQLite edition galti se SQL Server edition ka code utha le to app poori tarah
// break ho sakti hai. Same branch ke liye 3 independent mirrors kaafi hain.
function getRemoteVersionUrls() {
    const urls = [
        `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/contents/version.json?ref=${BRANCH}`,
        `https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${BRANCH}/version.json`,
        `https://cdn.jsdelivr.net/gh/${REPO_OWNER}/${REPO_NAME}@${BRANCH}/version.json`,
        `https://fastly.jsdelivr.net/gh/${REPO_OWNER}/${REPO_NAME}@${BRANCH}/version.json`
    ];
    return [...new Set(urls)];
}

function getRemoteZipUrls() {
    const urls = [
        `https://github.com/${REPO_OWNER}/${REPO_NAME}/archive/refs/heads/${BRANCH}.zip`,
        `https://codeload.github.com/${REPO_OWNER}/${REPO_NAME}/zip/refs/heads/${BRANCH}`,
        `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/zipball/${BRANCH}`
    ];
    return [...new Set(urls)];
}
const REMOTE_VERSION_URL = `https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${BRANCH}/version.json`;
const REMOTE_ZIP_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}/archive/refs/heads/${BRANCH}.zip`;

// Paths that MUST NEVER be overwritten or deleted during ZIP-mode updates
const PROTECTED_RELATIVE_PATHS = new Set([
    '.env',
    '.git',
    'node_modules',
    '.runtime',
    'backups',
    'logs',
    'bin',
    '.auto-update-tmp',
    '.auto-update-staging',
    '.previous-release',
    '.antigravity',
    'database/data',
    'database/backups',
    'public/uploads',
    '.admin-login.txt',
    '.sql-server-credentials.txt',
    'version.json.bak',
    // Admin-managed license cache (universal keys + hardware blacklist).
    // Release ZIP me iski purani copy hoti hai, isliye local file ko overwrite mat karo.
    'config/licenses.json',
    'config/telemetry-admin.local.json'
]);

// These tracked files are expected to differ locally and must survive an update.
const LOCAL_DATA_FILES = new Set(['version.json', 'config/licenses.json', 'extension/manifest.json']);
const LOCAL_UPDATE_SKIP_DIRS = new Set([
    'database/data', 'database/backups', 'logs', 'backups',
    'public/uploads', 'uploads', 'scratch', 'dist', 'build', 'tmp',
    'temp_update_extract'
]);
const LOCAL_UPDATE_SKIP_FILES = new Set(['config/licenses.json', 'config/telemetry-admin.local.json']);
const LOCAL_UPDATE_SKIP_EXTENSIONS = [
    '.db', '.db-wal', '.db-shm', '.db-journal', '.sqlite', '.sqlite3',
    '.sqlite-wal', '.sqlite-shm', '.sqlite-journal', '.mdf', '.ldf', '.ndf',
    '.bak', '.log', '.zip'
];

const state = {
    checking: false,
    updating: false,
    stage: 'idle', // 'idle' | 'manifest' | 'safety' | 'download' | 'database' | 'restarting' | 'completed' | 'error'
    progressPercent: 0,
    progressMessage: 'System idle',
    downloadedBytes: 0,
    totalBytes: 0,
    recentLogs: [],
    onProgress: null,
    lastCheckedAt: null,
    lastResult: 'idle',
    currentVersion: null,
    latestVersion: null,
    stagedVersion: null,
    updateReady: false,
    backgroundStaging: false,
    releaseNotes: null,
    lastError: null,
    failedVersion: null,
    failedAt: 0,
    periodicTimer: null,
    periodicIntervalMs: null
};
let lastPendingMetadataError = null;

function setProgress(stage, percent, message) {
    state.stage = stage;
    state.progressPercent = Math.min(100, Math.max(0, percent));
    state.progressMessage = message;
    const timeStr = new Date().toLocaleTimeString();
    if (!state.recentLogs) state.recentLogs = [];
    state.recentLogs.push({ time: timeStr, msg: message, stage, percent });
    if (state.recentLogs.length > 60) state.recentLogs.shift();
    logUpdate(`[${percent}%] [${stage}] ${message}`);

    if (typeof state.onProgress === 'function') {
        try {
            state.onProgress({
                type: state.backgroundStaging ? 'UPDATE_STAGE_PROGRESS' : 'UPDATE_PROGRESS',
                stage,
                percent,
                message,
                backgroundStaging: state.backgroundStaging,
                time: timeStr,
                currentVersion: state.currentVersion,
                latestVersion: state.latestVersion
            });
        } catch (_) { }
    }
}

function loadDotEnvIfNeeded() {
    try {
        const envPath = path.join(ROOT_DIR, '.env');
        if (!fs.existsSync(envPath)) return;
        let rawEnv = fs.readFileSync(envPath, 'utf8');
        if (rawEnv.charCodeAt(0) === 0xFEFF) rawEnv = rawEnv.slice(1);
        const lines = rawEnv.split(/\r?\n/);
        for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) continue;
            const eq = trimmed.indexOf('=');
            if (eq === -1) continue;
            const k = trimmed.slice(0, eq).trim();
            let v = trimmed.slice(eq + 1).trim();
            if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
                v = v.slice(1, -1);
            }
            if (process.env[k] === undefined) process.env[k] = v;
        }
    } catch (_) { }
}
loadDotEnvIfNeeded();

function logUpdate(msg) {
    const line = `[${new Date().toISOString()}] ${msg}`;
    try {
        if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
        fs.appendFileSync(LOG_FILE, line + '\n', 'utf8');
    } catch (_) { }
    if (!process.argv.includes('--quiet')) {
        console.log(`🔄 [Auto-Update] ${msg}`);
    }
}

function getLocalVersionInfo() {
    try {
        if (fs.existsSync(VERSION_FILE)) {
            return JSON.parse(fs.readFileSync(VERSION_FILE, 'utf8').replace(/^\uFEFF/, ''));
        }
    } catch (_) { }
    try {
        const pkg = JSON.parse(fs.readFileSync(PKG_FILE, 'utf8').replace(/^\uFEFF/, ''));
        return { version: pkg.version || '1.0.0', notes: '' };
    } catch (_) {
        return { version: '1.0.0', notes: '' };
    }
}

function compareVersions(a, b) {
    const pa = String(a || '0.0.0').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
    const pb = String(b || '0.0.0').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
    const len = Math.max(pa.length, pb.length, 3);
    for (let i = 0; i < len; i++) {
        const na = pa[i] || 0;
        const nb = pb[i] || 0;
        if (na > nb) return 1;
        if (na < nb) return -1;
    }
    return 0;
}

// Update available only when the remote version is strictly newer.
// Equal ya older version par update offer nahi karna chahiye, warna app
// har 20 minute me same release download karke restart hoti rehti hai.
function isUpdateAvailable(current, latest) {
    return compareVersions(latest, current) > 0;
}

// version.json me "branch" field hota hai. Agar remote manifest kisi doosre
// branch ka hai (jaise SQL Server edition ka main), use reject karo.
function isRemoteInfoForBranch(info, branch = BRANCH) {
    if (!info || typeof info !== 'object' || !info.version) return false;
    if (!info.branch) return true; // purane manifests me branch field nahi tha
    return String(info.branch).trim().toLowerCase() === String(branch).trim().toLowerCase();
}

function readVersionInfoFromDir(dir) {
    try {
        return JSON.parse(fs.readFileSync(path.join(dir, 'version.json'), 'utf8').replace(/^\uFEFF/, ''));
    } catch (_) {
        return null;
    }
}

// Validate the downloaded archive BEFORE it overwrites the live installation.
function validateArchiveVersion(archiveDir, expectedVersion) {
    const info = readVersionInfoFromDir(archiveDir);
    if (!info || !info.version) {
        return { ok: false, reason: 'Downloaded archive me valid version.json nahi hai' };
    }
    if (!isRemoteInfoForBranch(info)) {
        return { ok: false, reason: `Archive branch '${info.branch || 'unknown'}' hai, expected '${BRANCH}'` };
    }
    // Accept archive if its version is >= expectedVersion: raw/CDN mirrors can lag
    // behind the live ZIP branch by a few minutes right after a new push.
    if (expectedVersion && compareVersions(info.version, expectedVersion) < 0) {
        return { ok: false, reason: `Archive stale hai (v${info.version} < expected v${expectedVersion})` };
    }
    return { ok: true, version: info.version };
}

function validateArchiveChecksums(archiveDir) {
    const info = readVersionInfoFromDir(archiveDir);
    const requiredFiles = [
        'server.js',
        'package.json',
        'package-lock.json',
        'database/sqlite_schema.sql',
        'database/db.js'
    ];
    if (!info || !info.checksums || typeof info.checksums !== 'object') {
        return { ok: false, reason: 'Downloaded update has no critical-file checksum manifest' };
    }

    for (const rel of requiredFiles) {
        const expected = String(info.checksums[rel] || '').toLowerCase();
        if (!/^[a-f0-9]{64}$/.test(expected)) {
            return { ok: false, reason: `Downloaded update has no valid SHA256 checksum for ${rel}` };
        }
        try {
            const rawBuf = fs.readFileSync(path.join(archiveDir, rel));
            const actualRaw = crypto.createHash('sha256').update(rawBuf).digest('hex');
            const lfBuf = Buffer.from(rawBuf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
            const actualLf = crypto.createHash('sha256').update(lfBuf).digest('hex');
            if (actualRaw !== expected && actualLf !== expected) {
                return { ok: false, reason: `Downloaded update checksum mismatch for ${rel}` };
            }
        } catch (error) {
            return { ok: false, reason: `Could not verify downloaded ${rel}: ${error.message}` };
        }
    }
    return { ok: true };
}

function fileHash(filePath) {
    try {
        if (!fs.existsSync(filePath)) return '';
        return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
    } catch (_) {
        return '';
    }
}

function findGitBinary() {
    const candidates = [
        'git',
        'C:\\Program Files\\Git\\bin\\git.exe',
        'C:\\Program Files\\Git\\cmd\\git.exe',
        'C:\\Program Files (x86)\\Git\\bin\\git.exe'
    ];
    for (const bin of candidates) {
        try {
            if (bin !== 'git' && !fs.existsSync(bin)) continue;
            execFileSync(bin, ['--version'], { stdio: 'ignore', timeout: 3000, windowsHide: true });
            return bin;
        } catch (_) { }
    }
    return null;
}

function isHtmlPayload(buf) {
    const head = Buffer.isBuffer(buf) ? buf.toString('utf8', 0, Math.min(buf.length, 256)) : String(buf || '').slice(0, 256);
    return /^\s*(?:<!DOCTYPE|<html)/i.test(head);
}

function parseVersionJsonPayload(raw) {
    if (isHtmlPayload(raw)) throw new Error('Captive portal HTML returned');
    const parsed = JSON.parse(String(raw || '').replace(/^\uFEFF/, ''));
    if (parsed && parsed.encoding === 'base64' && typeof parsed.content === 'string') {
        const decoded = Buffer.from(parsed.content.replace(/\s+/g, ''), 'base64').toString('utf8');
        return JSON.parse(decoded.replace(/^\uFEFF/, ''));
    }
    return parsed;
}

function curlFetchFallback(url, destPath = null, timeoutMs = 15000) {
    if (process.platform !== 'win32') throw new Error('curl fallback only on win32');
    const sec = Math.max(5, Math.ceil(timeoutMs / 1000));
    const commonArgs = ['-fSL', '--retry', '2', '--connect-timeout', String(sec), '--max-time', String(sec * 2)];
    if (!destPath && url.includes('api.github.com/repos/')) {
        commonArgs.push('-H', 'Accept: application/vnd.github.raw+json');
    }
    const dohArgs = ['--doh-url', 'https://cloudflare-dns.com/dns-query'];
    const transferArgs = (withDoh, resume) => [
        ...commonArgs,
        ...(withDoh ? dohArgs : []),
        ...(destPath && resume ? ['--continue-at', '-'] : []),
        url,
        ...(destPath ? ['-o', destPath] : [])
    ];
    const attempts = destPath
        ? [transferArgs(true, true), transferArgs(false, true), transferArgs(false, false)]
        : [transferArgs(true, false), transferArgs(false, false)];
    for (const args of attempts) {
        try {
            if (destPath) {
                execFileSync('curl.exe', args, { stdio: 'ignore', timeout: timeoutMs * 2 + 5000, windowsHide: true });
                return destPath;
            }
            return execFileSync('curl.exe', args, { encoding: 'utf8', timeout: timeoutMs + 3000, windowsHide: true });
        } catch (_) { }
    }
    throw new Error('curl DoH/fallback fetch failed');
}

function fetchJson(url, timeoutMs = 5000, redirects = 0) {
    if (redirects > 5) return Promise.reject(new Error('Too many redirects'));
    return new Promise((resolve, reject) => {
        const headers = {
            'User-Agent': 'CSC-BC-Apna-Hisaab-Updater/1.0',
            'Cache-Control': 'no-cache'
        };
        if (url.includes('api.github.com/repos/')) {
            headers.Accept = 'application/vnd.github.raw+json';
        }
        const req = https.get(url, { headers }, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                res.resume();
                let nextUrl;
                try { nextUrl = new URL(res.headers.location, url).toString(); } catch (e) { return reject(e); }
                return fetchJson(nextUrl, timeoutMs, redirects + 1).then(resolve, reject);
            }
            if (res.statusCode !== 200) {
                res.resume();
                return reject(new Error(`HTTP ${res.statusCode}`));
            }
            let raw = '';
            res.setEncoding('utf8');
            res.on('error', reject);
            res.on('data', chunk => { raw += chunk; });
            res.on('end', () => {
                try {
                    return resolve(parseVersionJsonPayload(raw));
                } catch (err) {
                    reject(err && err.message && err.message.includes('Captive') ? err : new Error('Invalid JSON in remote version.json'));
                }
            });
        });
        req.setTimeout(timeoutMs, () => {
            req.destroy(new Error('Network timeout'));
        });
        req.on('error', (err) => {
            if (redirects === 0 && process.platform === 'win32') {
                try {
                    const out = curlFetchFallback(url, null, timeoutMs);
                    return resolve(parseVersionJsonPayload(out));
                } catch (_) { }
            }
            reject(err);
        });
    });
}

function verifyZipFile(filePath) {
    try {
        const st = fs.statSync(filePath);
        if (st.size < 10000) return false;
        const fd = fs.openSync(filePath, 'r');
        try {
            const tailLength = Math.min(st.size, 22 + 0xffff);
            const tail = Buffer.alloc(tailLength);
            fs.readSync(fd, tail, 0, tailLength, st.size - tailLength);
            for (let i = tail.length - 22; i >= 0; i--) {
                if (tail.readUInt32LE(i) !== 0x06054b50) continue;
                const commentLength = tail.readUInt16LE(i + 20);
                if (i + 22 + commentLength !== tail.length) continue;
                if (tail.readUInt16LE(i + 4) !== 0 || tail.readUInt16LE(i + 6) !== 0) return false;
                const diskEntries = tail.readUInt16LE(i + 8);
                const totalEntries = tail.readUInt16LE(i + 10);
                if (diskEntries !== totalEntries || totalEntries === 0 || totalEntries === 0xffff) return false;
                const centralSize = tail.readUInt32LE(i + 12);
                const centralOffset = tail.readUInt32LE(i + 16);
                const eocdOffset = st.size - tailLength + i;
                return centralOffset + centralSize <= eocdOffset;
            }
            return false;
        } finally {
            fs.closeSync(fd);
        }
    } catch (_) {
        return false;
    }
}

function downloadFile(url, destPath, timeoutMs = 60000, redirects = 0, options = {}) {
    return new Promise((resolve, reject) => {
        if (redirects > 5) return reject(new Error('Too many redirects'));
        let parsedUrl;
        try {
            parsedUrl = new URL(url);
        } catch (err) {
            return reject(err);
        }
        const requestFn = parsedUrl.protocol === 'https:' ? https : parsedUrl.protocol === 'http:' ? http : null;
        if (!requestFn) return reject(new Error(`Unsupported update URL protocol: ${parsedUrl.protocol}`));

        const etagPath = `${destPath}.etag`;
        if (options.forceRestart) {
            try { fs.writeFileSync(destPath, Buffer.alloc(0)); } catch (_) { }
            try { fs.unlinkSync(etagPath); } catch (_) { }
        }

        let existingBytes = 0;
        try { existingBytes = fs.statSync(destPath).size; } catch (_) { }
        let previousEtag = '';
        try { previousEtag = fs.readFileSync(etagPath, 'utf8').trim(); } catch (_) { }

        const headers = {
            'User-Agent': 'CSC-BC-Apna-Hisaab-Updater/1.0',
            ...(options.headers || {})
        };
        if (existingBytes > 0) {
            headers.Range = `bytes=${existingBytes}-`;
            if (previousEtag && !/^W\//i.test(previousEtag)) headers['If-Range'] = previousEtag;
        }

        let settled = false;
        let responseStarted = false;
        const finishWithError = (err, allowCurl = false) => {
            if (settled) return;
            settled = true;
            const canUseCurl = allowCurl && redirects === 0 && process.platform === 'win32' &&
                parsedUrl.protocol === 'https:' && !headers['X-Sync-Key'];
            if (canUseCurl) {
                try {
                    curlFetchFallback(url, destPath, timeoutMs);
                    if (verifyZipFile(destPath)) {
                        try { fs.unlinkSync(etagPath); } catch (_) { }
                        const finalSize = fs.statSync(destPath).size;
                        state.downloadedBytes = finalSize;
                        state.totalBytes = finalSize;
                        setProgress('download', 70, `${options.label || 'GitHub'} bundle download complete: ${(finalSize / (1024 * 1024)).toFixed(2)} MB (100%)`);
                        return resolve(destPath);
                    }
                } catch (_) { }
            }
            reject(err);
        };

        const req = requestFn.get(parsedUrl, { headers }, (res) => {
            responseStarted = true;
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                res.resume();
                let nextUrl;
                try { nextUrl = new URL(res.headers.location, url).toString(); } catch (e) { return finishWithError(e); }
                const next = new URL(nextUrl);
                if (parsedUrl.protocol === 'https:' && next.protocol !== 'https:') {
                    return finishWithError(new Error('Refusing HTTPS downgrade for update download'));
                }
                const nextOptions = { ...options, headers: { ...(options.headers || {}) } };
                if (headers['X-Sync-Key'] && next.origin !== parsedUrl.origin) {
                    return finishWithError(new Error('Refusing cross-origin LAN update redirect'));
                }
                return downloadFile(nextUrl, destPath, timeoutMs, redirects + 1, nextOptions).then(resolve, reject);
            }
            if (res.statusCode === 416) {
                res.resume();
                const rangeMatch = String(res.headers['content-range'] || '').match(/^bytes \*\/(\d+)$/i);
                const remoteSize = rangeMatch ? Number(rangeMatch[1]) : -1;
                if (remoteSize === existingBytes && verifyZipFile(destPath)) {
                    settled = true;
                    try { fs.unlinkSync(etagPath); } catch (_) { }
                    return resolve(destPath);
                }
                if (!options.rangeRestarted) {
                    return downloadFile(url, destPath, timeoutMs, redirects, {
                        ...options,
                        forceRestart: true,
                        rangeRestarted: true
                    }).then(resolve, reject);
                }
                return finishWithError(new Error('Server rejected the resumed download range'));
            }

            const statusCode = Number(res.statusCode);
            if (statusCode !== 200 && statusCode !== 206) {
                res.resume();
                return finishWithError(new Error(`Download failed with HTTP ${statusCode}`));
            }

            let offset = 0;
            let totalBytes = Number(res.headers['content-length'] || 0) || 0;
            let append = false;
            if (statusCode === 206) {
                const rangeMatch = String(res.headers['content-range'] || '').match(/^bytes (\d+)-(\d+)\/(\d+|\*)$/i);
                if (!rangeMatch) {
                    res.resume();
                    return finishWithError(new Error('Server returned an invalid Content-Range'));
                }
                const start = Number(rangeMatch[1]);
                const end = Number(rangeMatch[2]);
                if (start !== existingBytes || end < start || (rangeMatch[3] !== '*' && end >= Number(rangeMatch[3]))) {
                    res.resume();
                    if (!options.rangeRestarted) {
                        return downloadFile(url, destPath, timeoutMs, redirects, {
                            ...options,
                            forceRestart: true,
                            rangeRestarted: true
                        }).then(resolve, reject);
                    }
                    return finishWithError(new Error('Server returned a mismatched Content-Range'));
                }
                offset = start;
                append = start > 0;
                totalBytes = rangeMatch[3] === '*' ? (totalBytes ? start + totalBytes : 0) : Number(rangeMatch[3]);
                const responseEtag = String(res.headers.etag || '').trim();
                if (previousEtag && responseEtag && previousEtag !== responseEtag) {
                    res.resume();
                    if (!options.rangeRestarted) {
                        return downloadFile(url, destPath, timeoutMs, redirects, {
                            ...options,
                            forceRestart: true,
                            rangeRestarted: true
                        }).then(resolve, reject);
                    }
                    return finishWithError(new Error('Update bundle changed during resumed download'));
                }
            } else if (existingBytes > 0) {
                logUpdate('Update server restarted the response; restarting this file from byte 0.');
            }

            const responseEtag = String(res.headers.etag || '').trim();
            if (responseEtag && !/^W\//i.test(responseEtag)) {
                try { fs.writeFileSync(etagPath, responseEtag, 'utf8'); } catch (_) { }
            } else if (!append) {
                try { fs.unlinkSync(etagPath); } catch (_) { }
            }

            let receivedBytes = 0;
            let lastEmit = 0;
            state.downloadedBytes = offset;
            state.totalBytes = totalBytes;
            res.on('data', (chunk) => {
                receivedBytes += chunk.length;
                state.downloadedBytes = offset + receivedBytes;
                const now = Date.now();
                if (now - lastEmit >= 250) {
                    lastEmit = now;
                    const dlMb = (state.downloadedBytes / (1024 * 1024)).toFixed(2);
                    if (totalBytes > 0) {
                        const totMb = (totalBytes / (1024 * 1024)).toFixed(2);
                        const ratio = Math.min(1, state.downloadedBytes / totalBytes);
                        const pct = Math.round(50 + ratio * 20);
                        setProgress('download', pct, `${options.label || 'GitHub'} se download: ${dlMb} MB / ${totMb} MB (${Math.round(ratio * 100)}%)`);
                    } else {
                        setProgress('download', 58, `${options.label || 'GitHub'} se download: ${dlMb} MB...`);
                    }
                }
            });
            const ws = fs.createWriteStream(destPath, { flags: append ? 'a' : 'w' });
            pipeline(res, ws, (err) => {
                if (settled) return;
                if (err || !res.complete) {
                    return finishWithError(err || new Error('Download connection ended before completion'), true);
                }
                let finalSize = 0;
                try { finalSize = fs.statSync(destPath).size; } catch (_) { }
                if (totalBytes > 0 && finalSize !== totalBytes) {
                    return finishWithError(new Error(`Incomplete download (${finalSize}/${totalBytes} bytes)`), true);
                }
                if (!verifyZipFile(destPath)) {
                    return finishWithError(new Error('Downloaded file is not a complete ZIP archive'));
                }
                settled = true;
                try { fs.unlinkSync(etagPath); } catch (_) { }
                state.downloadedBytes = finalSize;
                state.totalBytes = finalSize;
                setProgress('download', 70, `${options.label || 'GitHub'} bundle download complete: ${(finalSize / (1024 * 1024)).toFixed(2)} MB (100%)`);
                resolve(destPath);
            });
        });
        req.setTimeout(timeoutMs, () => {
            req.destroy(new Error('Download timeout'));
        });
        req.on('error', (err) => {
            if (!responseStarted) finishWithError(err, true);
        });
    });
}

function downloadFileWithRetry(url, destPath, attempts = 4, timeoutMs = 60000, options = {}) {
    return (async () => {
        let lastErr = null;
        for (let i = 1; i <= attempts; i++) {
            try {
                return await downloadFile(url, destPath, timeoutMs, 0, options);
            } catch (err) {
                lastErr = err;
                logUpdate(`Download attempt ${i}/${attempts} failed: ${err.message}`);
                if (i < attempts) await new Promise(r => setTimeout(r, Math.min(20000, 3000 * i)));
            }
        }
        throw lastErr || new Error('Download failed');
    })();
}

// Critical code files: agar update ke baad koi missing/corrupt mile to fresh copy force karo
const CRITICAL_FILES = {
    'server.js': 2000,
    'package.json': 200,
    'package-lock.json': 1000,
    'setup-database.js': 200,
    'database/setup_sqlite.js': 5000,
    'database/sqlite_schema.sql': 5000,
    'database/db.js': 3000,
    'public/index.html': 50000,
    'public/app.js': 50000,
    'routes/auth.js': 500,
    'middleware/auth.js': 500,
    'utils/pagePermissions.js': 1000,
    'utils/autoUpdater.js': 1000
};

function findBrokenFiles(baseDir = ROOT_DIR) {
    const broken = [];
    for (const rel of Object.keys(CRITICAL_FILES)) {
        const abs = path.join(baseDir, rel);
        try {
            const st = fs.statSync(abs);
            if (!st.isFile() || st.size < CRITICAL_FILES[rel]) broken.push(rel);
        } catch (_) {
            broken.push(rel);
        }
    }
    return broken;
}

function isProtectedPath(relPath) {
    const normalized = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized) return false;
    const lower = normalized.toLowerCase();
    for (const p of PROTECTED_RELATIVE_PATHS) {
        const pLower = p.toLowerCase();
        if (lower === pLower || lower.startsWith(pLower + '/')) return true;
    }
    if (/^\.env(\.|$)/i.test(normalized) && lower !== '.env.example') return true;
    if (/\.(mdf|ldf|ndf|bak|db|db-wal|db-shm|db-journal|sqlite|sqlite3|sqlite-wal|sqlite-shm|sqlite-journal)$/i.test(normalized)) return true;
    if (lower === '.admin-login.txt' || lower === '.sql-server-credentials.txt') return true;
    return false;
}

function isLockPidAlive(pid) {
    if (!pid || typeof pid !== 'number' || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        return e && e.code === 'EPERM';
    }
}

function acquireUpdateLock() {
    try {
        if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                fs.writeFileSync(LOCK_FILE, JSON.stringify({ pid: process.pid, startedAt: Date.now() }), { flag: 'wx' });
                try { fs.writeFileSync(UPDATING_FLAG_FILE, String(process.pid), 'utf8'); } catch (_) { }
                return true;
            } catch (err) {
                if (err.code !== 'EEXIST') return false;
                let stale = false;
                try {
                    const existing = JSON.parse(fs.readFileSync(LOCK_FILE, 'utf8'));
                    const ageMs = Date.now() - Number(existing.startedAt || 0);
                    if (ageMs > 15 * 60 * 1000 || !isLockPidAlive(Number(existing.pid))) {
                        stale = true;
                    }
                } catch (_) {
                    stale = true;
                }
                if (stale) {
                    try { fs.unlinkSync(LOCK_FILE); } catch (_) { }
                    try { fs.unlinkSync(UPDATING_FLAG_FILE); } catch (_) { }
                    continue;
                }
                return false;
            }
        }
    } catch (_) { }
    return false;
}

function releaseUpdateLock() {
    try { if (fs.existsSync(LOCK_FILE)) fs.unlinkSync(LOCK_FILE); } catch (_) { }
    try { if (fs.existsSync(UPDATING_FLAG_FILE)) fs.unlinkSync(UPDATING_FLAG_FILE); } catch (_) { }
}

function copyFileAtomic(srcPath, dstPath) {
    const dir = path.dirname(dstPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmpDst = `${dstPath}.updating-tmp`;
    fs.copyFileSync(srcPath, tmpDst);
    try {
        fs.renameSync(tmpDst, dstPath);
    } catch (renameErr) {
        try {
            fs.copyFileSync(tmpDst, dstPath);
            try { fs.unlinkSync(tmpDst); } catch (_) { }
        } catch (fallbackErr) {
            try { fs.unlinkSync(tmpDst); } catch (_) { }
            throw fallbackErr;
        }
    }
}

function collectFilesRecursively(baseDir, relBase = '', out = []) {
    const entries = fs.readdirSync(baseDir, { withFileTypes: true });
    for (const entry of entries) {
        const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
        if (isProtectedPath(rel)) continue;
        const abs = path.join(baseDir, entry.name);
        if (entry.isDirectory()) {
            collectFilesRecursively(abs, rel, out);
        } else if (entry.isFile()) {
            out.push({ rel, abs });
        }
    }
    return out;
}

function copyDirectorySafely(srcDir, dstDir, relBase = '') {
    const entries = fs.readdirSync(srcDir, { withFileTypes: true });
    for (const entry of entries) {
        const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
        if (isProtectedPath(rel)) continue;
        const srcPath = path.join(srcDir, entry.name);
        const dstPath = path.join(dstDir, entry.name);
        if (entry.isDirectory()) {
            if (!fs.existsSync(dstPath)) fs.mkdirSync(dstPath, { recursive: true });
            copyDirectorySafely(srcPath, dstPath, rel);
        } else if (entry.isFile()) {
            copyFileAtomic(srcPath, dstPath);
        }
    }
}

function syncGoldenAppBackup() {
    try {
        const appJsPath = path.join(ROOT_DIR, 'public', 'app.js');
        const goldenPath = path.join(ROOT_DIR, 'backups', 'app.js.golden.bak');
        if (fs.existsSync(appJsPath) && fs.statSync(appJsPath).size > 100000) {
            fs.mkdirSync(path.dirname(goldenPath), { recursive: true });
            copyFileAtomic(appJsPath, goldenPath);
        }
    } catch (_) { }
}

function stageAndApplyDirectory(srcDir, dstDir) {
    const rollbackRoot = path.join(dstDir, '.previous-release');
    try { if (fs.existsSync(rollbackRoot)) fs.rmSync(rollbackRoot, { recursive: true, force: true }); } catch (_) { }
    fs.mkdirSync(rollbackRoot, { recursive: true });

    const files = collectFilesRecursively(srcDir);
    const backedUp = [];
    const newlyCreated = [];

    try {
        for (const item of files) {
            const dstPath = path.join(dstDir, item.rel);
            const snapPath = path.join(rollbackRoot, item.rel);
            if (fs.existsSync(dstPath)) {
                fs.mkdirSync(path.dirname(snapPath), { recursive: true });
                const tempSnapshot = `${snapPath}.backup-tmp`;
                fs.copyFileSync(dstPath, tempSnapshot);
                fs.renameSync(tempSnapshot, snapPath);
                backedUp.push(item.rel);
            } else {
                newlyCreated.push(item.rel);
            }
            copyFileAtomic(item.abs, dstPath);
        }
    } catch (applyErr) {
        const rollbackFailures = [];
        try {
            for (const rel of backedUp) {
                const snapPath = path.join(rollbackRoot, rel);
                const dstPath = path.join(dstDir, rel);
                if (fs.existsSync(snapPath)) copyFileAtomic(snapPath, dstPath);
                else rollbackFailures.push(`Missing snapshot for ${rel}`);
            }
            for (const rel of newlyCreated) {
                const dstPath = path.join(dstDir, rel);
                if (fs.existsSync(dstPath)) fs.unlinkSync(dstPath);
            }
        } catch (rollbackErr) {
            rollbackFailures.push(rollbackErr.message);
        }
        if (rollbackFailures.length) {
            throw new Error(`Update apply failed: ${applyErr.message}; rollback incomplete: ${rollbackFailures.join('; ')}`);
        }
        try { if (fs.existsSync(rollbackRoot)) fs.rmSync(rollbackRoot, { recursive: true, force: true }); } catch (_) { }
        throw applyErr;
    }

    return {
        rollback() {
            const failures = [];
            for (const rel of backedUp) {
                try {
                    const snapPath = path.join(rollbackRoot, rel);
                    const dstPath = path.join(dstDir, rel);
                    if (fs.existsSync(snapPath)) copyFileAtomic(snapPath, dstPath);
                    else failures.push(`Missing snapshot for ${rel}`);
                } catch (error) {
                    failures.push(`${rel}: ${error.message}`);
                }
            }
            for (const rel of newlyCreated) {
                try {
                    const dstPath = path.join(dstDir, rel);
                    if (fs.existsSync(dstPath)) fs.unlinkSync(dstPath);
                } catch (error) {
                    failures.push(`${rel}: ${error.message}`);
                }
            }
            if (failures.length) throw new Error(`Could not fully roll back update: ${failures.join('; ')}`);
            try { if (fs.existsSync(rollbackRoot)) fs.rmSync(rollbackRoot, { recursive: true, force: true }); } catch (_) { }
        },
        commit() {
            syncGoldenAppBackup();
            try { if (fs.existsSync(rollbackRoot)) fs.rmSync(rollbackRoot, { recursive: true, force: true }); } catch (_) { }
        }
    };
}

function writeBootUpdateDatabaseBackup() {
    const dbPath = path.join(ROOT_DIR, 'database', 'data', 'cash_management.db');
    if (!fs.existsSync(dbPath)) return;
    const backupDir = path.join(ROOT_DIR, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const backupPath = path.join(backupDir, `pre_update_${stamp}.db`);
    fs.copyFileSync(dbPath, backupPath);
    for (const ext of ['-wal', '-shm']) {
        if (fs.existsSync(dbPath + ext)) fs.copyFileSync(dbPath + ext, backupPath + ext);
    }
}

function rollbackInterruptedStagedApply(journal) {
    const rollbackRoot = path.join(ROOT_DIR, '.previous-release');
    const resolveWithin = (root, rel) => {
        const resolved = path.resolve(root, rel);
        if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
            throw new Error('Update recovery path escapes its recovery directory');
        }
        return resolved;
    };

    for (const rel of journal.backedUp || []) {
        const snapshot = resolveWithin(rollbackRoot, rel);
        const destination = resolveWithin(ROOT_DIR, rel);
        if (fs.existsSync(snapshot)) copyFileAtomic(snapshot, destination);
    }
    for (const rel of journal.newlyCreated || []) {
        const destination = resolveWithin(ROOT_DIR, rel);
        if (fs.existsSync(destination)) fs.rmSync(destination, { recursive: true, force: true });
    }

    const nodeModules = path.join(ROOT_DIR, 'node_modules');
    const nodeModulesBackup = path.join(STAGING_DIR, 'previous-node_modules');
    if (fs.existsSync(nodeModulesBackup)) {
        if (fs.existsSync(nodeModules)) fs.rmSync(nodeModules, { recursive: true, force: true });
        fs.renameSync(nodeModulesBackup, nodeModules);
    } else if (!journal.hadNodeModules && fs.existsSync(nodeModules)) {
        fs.rmSync(nodeModules, { recursive: true, force: true });
    }
    try { if (fs.existsSync(rollbackRoot)) fs.rmSync(rollbackRoot, { recursive: true, force: true }); } catch (_) { }
    try { if (fs.existsSync(PENDING_UPDATE_FILE + '.apply-journal')) fs.unlinkSync(PENDING_UPDATE_FILE + '.apply-journal'); } catch (_) { }
}

// ---------------------------------------------------------------------------
// Startup apply gating helpers (beech kaam me update apply rokne ke liye)
// Server har 10s me heartbeat likhta hai: { at, bootEpoch }.
// - bootEpoch (Date.now - os.uptime) PC restart par badal jata hai, jabki
//   supervisor crash-restart par wahi rehta hai -> isse PC restart aur
//   server crash-restart reliably alag pehchane ja sakte hain.
// ---------------------------------------------------------------------------
function getCurrentBootEpochMs() {
    try { return Date.now() - Math.round(os.uptime() * 1000); } catch (_) { return null; }
}

function touchServerHeartbeat(filePath = HEARTBEAT_FILE) {
    try {
        if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
        fs.writeFileSync(filePath, JSON.stringify({ at: Date.now(), bootEpoch: getCurrentBootEpochMs() }), 'utf8');
        return true;
    } catch (_) { return false; }
}

function readServerHeartbeat(filePath = HEARTBEAT_FILE) {
    try {
        const data = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
        if (!data || typeof data.at !== 'number') return null;
        const bootEpochNow = getCurrentBootEpochMs();
        const sameBoot = (bootEpochNow == null || typeof data.bootEpoch !== 'number')
            ? null
            : Math.abs(bootEpochNow - data.bootEpoch) <= 10000;
        return {
            at: data.at,
            bootEpoch: typeof data.bootEpoch === 'number' ? data.bootEpoch : null,
            ageMs: Math.max(0, Date.now() - data.at),
            sameBoot
        };
    } catch (_) { return null; }
}

function decideStartupApply({
    pendingVersion,
    currentVersion,
    heartbeatAgeMs = null,
    sameBoot = null,
    authorizedVersion = null,
    thresholdMs = COLD_START_HEARTBEAT_AGE_MS
} = {}) {
    if (!pendingVersion || compareVersions(pendingVersion, currentVersion) <= 0) {
        return { apply: false, reason: 'no-newer-pending-update' };
    }
    if (authorizedVersion && compareVersions(authorizedVersion, pendingVersion) === 0) {
        return { apply: true, reason: 'user-authorized' };
    }
    if (heartbeatAgeMs === null || heartbeatAgeMs === undefined) {
        // Heartbeat hi nahi hai (pehli baar / file delete / write fail). Is case
        // me server crash-restart aur PC restart me farq nahi kar sakte, isliye
        // safe side: apply mat karo. Agle restart par heartbeat milne se
        // (sameBoot=false) update khud apply ho jayega.
        return { apply: false, reason: 'no-heartbeat-hold' };
    }
    if (sameBoot === false) {
        return { apply: true, reason: 'pc-restart-new-boot' };
    }
    if (heartbeatAgeMs > thresholdMs) {
        return { apply: true, reason: 'cold-start-heartbeat-stale' };
    }
    return { apply: false, reason: 'recent-server-restart' };
}

function readJsonFileSafe(filePath) {
    try { return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')); } catch (_) { return null; }
}

function writeJsonFileSafe(filePath, value) {
    try {
        if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
        fs.writeFileSync(filePath, JSON.stringify(value, null, 2) + '\n', 'utf8');
        return true;
    } catch (_) { return false; }
}

function readAuthorizedApply(filePath = APPLY_AUTHORIZED_FILE) {
    const data = readJsonFileSafe(filePath);
    return data && data.version ? String(data.version) : null;
}

function authorizeStagedApply(version, filePath = APPLY_AUTHORIZED_FILE) {
    return writeJsonFileSafe(filePath, { version: String(version || ''), authorizedAt: new Date().toISOString() });
}

function clearAuthorizedApply(filePath = APPLY_AUTHORIZED_FILE) {
    try { fs.unlinkSync(filePath); } catch (_) { }
}

function deferStagedUpdate(version, filePath = DEFERRED_UPDATE_FILE) {
    return writeJsonFileSafe(filePath, { version: String(version || ''), deferredAt: new Date().toISOString() });
}

function readDeferredUpdate(filePath = DEFERRED_UPDATE_FILE) {
    const data = readJsonFileSafe(filePath);
    return data && data.version ? data : null;
}

function clearDeferredUpdate(filePath = DEFERRED_UPDATE_FILE) {
    try { fs.unlinkSync(filePath); } catch (_) { }
}

// Agent ka data-mode marker (DB init se pehle bhi available). SHARED_MASTER
// matlab ye PC Master ka replica use kar raha hai, isliye update bhi sirf LAN
// Master se hi lena chahiye — GitHub se aage/peeche hokar data sync na toote.
function isAgentReplicaMode(rootDir = ROOT_DIR) {
    try {
        const modePath = path.join(rootDir, 'database', 'data', '.sync_mode.json');
        const mode = JSON.parse(fs.readFileSync(modePath, 'utf8').replace(/^\uFEFF/, ''));
        return Boolean(mode && mode.activeMode === 'SHARED_MASTER');
    } catch (_) { return false; }
}

const DEVELOPER_ONLY_FOLDERS = [
    'telemetry-worker',
    'customer-portal-worker'
];

function isDeveloperMasterPcForCleanup() {
    if (String(process.env.LICENSE_MASTER_ADMIN || '').trim().toLowerCase() === 'true') {
        return true;
    }
    try {
        if (fs.existsSync(path.join(ROOT_DIR, 'config', 'telemetry-admin.local.json'))) {
            return true;
        }
    } catch (_) { }
    try {
        if (fs.existsSync(path.join(ROOT_DIR, 'customer-portal-worker', 'CHECK_USAGE_LIMIT.ps1'))) {
            return true;
        }
    } catch (_) { }
    return false;
}

function cleanupDeveloperOnlyFoldersOnClient() {
    if (isDeveloperMasterPcForCleanup()) return;
    for (const rel of DEVELOPER_ONLY_FOLDERS) {
        const target = path.join(ROOT_DIR, rel);
        try {
            if (fs.existsSync(target)) {
                fs.rmSync(target, { recursive: true, force: true });
                logUpdate(`Removed developer-only folder on client PC: ${rel}`);
            }
        } catch (err) {
            logUpdate(`Could not remove ${rel} on client PC: ${err.message}`);
        }
    }
}

function applyPendingUpdateAtStartup() {
    const journalPath = `${PENDING_UPDATE_FILE}.apply-journal`;
    const appliedPath = `${PENDING_UPDATE_FILE}.applied`;
    try {
        cleanupDeveloperOnlyFoldersOnClient();
        if (fs.existsSync(appliedPath)) {
            try { fs.rmSync(STAGING_DIR, { recursive: true, force: true }); } catch (_) { }
            try { fs.rmSync(path.join(ROOT_DIR, '.previous-release'), { recursive: true, force: true }); } catch (_) { }
            return true;
        }
        if (fs.existsSync(journalPath)) {
            const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
            rollbackInterruptedStagedApply(journal);
            logUpdate('Recovered an interrupted update apply; restored the previous code and dependencies.');
        }

        const pending = readStagedUpdate();
        if (!pending) return false;
        if (compareVersions(pending.version, getLocalVersionInfo().version) <= 0) {
            logUpdate(`Discarding stale staged update v${pending.version}; current version is ${getLocalVersionInfo().version}.`);
            try { fs.unlinkSync(PENDING_UPDATE_FILE); } catch (_) { }
            return false;
        }
        // Agent (Master replica) PC par GitHub-sourced staged package apply nahi
        // hoga — warna Master aur Agent ka version alag ho kar shared data sync
        // toot sakta hai. Aisa package discard karo; periodic check Master se
        // sahi bundle dobara stage kar dega.
        if (pending.source === 'GitHub' && isAgentReplicaMode()) {
            logUpdate(`Agent (SHARED_MASTER) par GitHub-sourced staged v${pending.version} discard kiya; update sirf LAN Master se aayega.`);
            try { fs.rmSync(STAGING_DIR, { recursive: true, force: true }); } catch (_) { }
            return false;
        }
        // Beech kaam me apply roko: sirf user-authorized ya PC cold restart par.
        // Supervisor crash-restart (heartbeat taaza, wahi Windows boot) par
        // staged update ready rakho, apply mat karo.
        const heartbeat = readServerHeartbeat();
        const authorizedVersion = readAuthorizedApply();
        const decision = decideStartupApply({
            pendingVersion: pending.version,
            currentVersion: getLocalVersionInfo().version,
            heartbeatAgeMs: heartbeat ? heartbeat.ageMs : null,
            sameBoot: heartbeat ? heartbeat.sameBoot : null,
            authorizedVersion
        });
        if (!decision.apply) {
            logUpdate(`Staged update v${pending.version} abhi apply NAHI hoga (${decision.reason}); "Abhi Update Karein" dabane ya PC restart par apply hoga.`);
            return false;
        }
        if (authorizedVersion) clearAuthorizedApply();
        logUpdate(`Staged update v${pending.version} startup par apply ho raha hai (${decision.reason}).`);
        const archiveCheck = validateArchiveVersion(pending.archiveRoot, pending.version);
        const checksumCheck = validateArchiveChecksums(pending.archiveRoot);
        if (!archiveCheck.ok || !checksumCheck.ok) {
            throw new Error(!archiveCheck.ok ? archiveCheck.reason : checksumCheck.reason);
        }
        const broken = findBrokenFiles(pending.archiveRoot);
        if (broken.length) throw new Error(`Staged update has missing critical files: ${broken.join(', ')}`);
        const stagedModules = path.join(pending.dependenciesRoot, 'node_modules');
        const stagedRequire = createRequire(path.join(pending.dependenciesRoot, 'package.json'));
        const packageJson = JSON.parse(fs.readFileSync(path.join(pending.archiveRoot, 'package.json'), 'utf8'));
        const missing = findMissingDependencies(packageJson.dependencies, (name) => stagedRequire.resolve(name));
        if (missing.length) throw new Error(`Staged update is missing npm packages: ${missing.join(', ')}`);
        const Database = stagedRequire('better-sqlite3');
        const testDb = new Database(':memory:');
        testDb.close();

        writeBootUpdateDatabaseBackup();
        const files = collectFilesRecursively(pending.archiveRoot);
        const journal = {
            backedUp: files.filter((item) => fs.existsSync(path.join(ROOT_DIR, item.rel))).map((item) => item.rel),
            newlyCreated: files.filter((item) => !fs.existsSync(path.join(ROOT_DIR, item.rel))).map((item) => item.rel),
            hadNodeModules: fs.existsSync(path.join(ROOT_DIR, 'node_modules'))
        };
        let reuseInstalledDependencies = false;
        const nodeModules = path.join(ROOT_DIR, 'node_modules');
        if (journal.hadNodeModules) {
            try {
                const stagedLock = JSON.parse(fs.readFileSync(path.join(pending.archiveRoot, 'package-lock.json'), 'utf8'));
                const installedLock = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package-lock.json'), 'utf8'));
                const installedRequire = createRequire(path.join(ROOT_DIR, 'package.json'));
                const missingInstalled = findMissingDependencies(
                    packageJson.dependencies,
                    (name) => installedRequire.resolve(name)
                );
                if (shouldReuseLockedDependencies(stagedLock, installedLock, missingInstalled)) {
                    const InstalledDatabase = installedRequire('better-sqlite3');
                    const installedDb = new InstalledDatabase(':memory:');
                    installedDb.close();
                    if (packageJson.dependencies.sharp) installedRequire('sharp');
                    reuseInstalledDependencies = true;
                    logUpdate('Installed npm packages match the staged lockfile; keeping the active node_modules folder.');
                }
            } catch (error) {
                logUpdate(`Installed dependency reuse unavailable; staged packages will replace node_modules: ${error.message}`);
            }
        }
        const rollbackRoot = path.join(ROOT_DIR, '.previous-release');
        if (fs.existsSync(rollbackRoot)) fs.rmSync(rollbackRoot, { recursive: true, force: true });
        fs.writeFileSync(journalPath, JSON.stringify(journal, null, 2), 'utf8');

        const nodeModulesBackup = path.join(STAGING_DIR, 'previous-node_modules');
        if (!reuseInstalledDependencies) {
            if (fs.existsSync(nodeModulesBackup)) fs.rmSync(nodeModulesBackup, { recursive: true, force: true });
            if (journal.hadNodeModules) fs.renameSync(nodeModules, nodeModulesBackup);
            fs.cpSync(stagedModules, nodeModules, { recursive: true, force: true });
        }

        const tx = stageAndApplyDirectory(pending.archiveRoot, ROOT_DIR);
        const appliedBroken = findBrokenFiles();
        if (appliedBroken.length) {
            tx.rollback();
            throw new Error(`Applied update is missing critical files: ${appliedBroken.join(', ')}`);
        }
        const appliedChecksum = validateArchiveChecksums(ROOT_DIR);
        if (!appliedChecksum.ok) {
            tx.rollback();
            throw new Error(`Applied update failed checksum verification: ${appliedChecksum.reason}`);
        }
        fs.writeFileSync(appliedPath, JSON.stringify({ version: pending.version, appliedAt: new Date().toISOString() }), 'utf8');
        tx.commit();
        clearDeferredUpdate();
        cleanupDeveloperOnlyFoldersOnClient();
        try { fs.unlinkSync(journalPath); } catch (_) { }
        try { fs.rmSync(STAGING_DIR, { recursive: true, force: true }); } catch (cleanupErr) {
            logUpdate(`Applied update staging cleanup warning: ${cleanupErr.message}`);
        }
        logUpdate(`Staged update v${pending.version} applied successfully during startup.`);
        return true;
    } catch (error) {
        let rollbackOk = true;
        try {
            if (fs.existsSync(journalPath)) {
                rollbackInterruptedStagedApply(JSON.parse(fs.readFileSync(journalPath, 'utf8')));
            }
        } catch (rollbackError) {
            rollbackOk = false;
            logUpdate(`Startup update recovery failed: ${rollbackError.message}`);
        }
        logUpdate(`Staged update was not applied; current project will continue: ${error.message}`);
        // Kharab/incomplete staged package ko discard karo taaki har startup par
        // wahi fail apply retry hokar server start late na kare. Periodic check
        // sahi package dobara download karke stage kar dega.
        if (rollbackOk) {
            try { fs.rmSync(STAGING_DIR, { recursive: true, force: true }); } catch (_) { }
        }
        return false;
    }
}

async function runSafeBackupBeforeUpdate() {
    const dbPath = path.join(ROOT_DIR, 'database', 'data', 'cash_management.db');
    if (fs.existsSync(dbPath)) {
        try {
            logUpdate('Running pre-update online SQLite safety backup...');
            const backupDir = path.join(ROOT_DIR, 'backups');
            if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
            const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
            const dest = path.join(backupDir, `pre_update_${stamp}.db`);
            let backedUp = false;
            try {
                const Database = require('better-sqlite3');
                const db = new Database(dbPath, { readonly: true, timeout: 7000 });
                try {
                    await db.backup(dest);
                    backedUp = true;
                } finally {
                    try { db.close(); } catch (_) { }
                }
            } catch (_) {
                backedUp = false;
            }
            if (!backedUp) {
                fs.copyFileSync(dbPath, dest);
                for (const ext of ['-wal', '-shm']) {
                    if (fs.existsSync(dbPath + ext)) {
                        try { fs.copyFileSync(dbPath + ext, dest + ext); } catch (_) { }
                    }
                }
            }
            // Keep latest 15 pre-update backups
            try {
                const oldBackups = fs.readdirSync(backupDir)
                    .filter(f => /^pre_update_.*\.db$/i.test(f))
                    .map(f => ({ name: f, mtime: fs.statSync(path.join(backupDir, f)).mtimeMs }))
                    .sort((a, b) => b.mtime - a.mtime);
                for (const old of oldBackups.slice(15)) {
                    try { fs.unlinkSync(path.join(backupDir, old.name)); } catch (_) { }
                }
            } catch (_) { }
            logUpdate(`Pre-update SQLite backup completed: ${path.basename(dest)}`);
            return;
        } catch (err) {
            logUpdate(`Pre-update SQLite backup warning (non-fatal): ${err.message}`);
            return;
        }
    }

    const backupScript = path.join(ROOT_DIR, 'database', 'backup-runner.js');
    if (!fs.existsSync(backupScript)) return;
    try {
        logUpdate('Running pre-update safety database backup...');
        execFileSync(process.execPath, [backupScript], {
            cwd: ROOT_DIR,
            stdio: 'ignore',
            timeout: 45000,
            windowsHide: true
        });
        logUpdate('Pre-update database backup completed.');
    } catch (err) {
        logUpdate(`Pre-update backup skipped/warning (non-fatal): ${err.message}`);
    }
}

function assertGitWorktreeSafeForZip(gitBin, force = false) {
    if (force) return;
    const safeDirArg = ['-c', `safe.directory=${ROOT_DIR.replace(/\\/g, '/')}`];
    const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    const gitOptions = {
        cwd: ROOT_DIR,
        encoding: 'utf8',
        timeout: 10000,
        env: gitEnv,
        windowsHide: true
    };

    const statusOut = execFileSync(gitBin, [...safeDirArg, 'status', '--porcelain'], gitOptions);
    const changedPaths = statusOut
        .split(/\r?\n/)
        .filter((line) => line.length >= 4)
        .map((line) => {
            const raw = line.slice(3).trim();
            const renamed = raw.includes(' -> ') ? raw.split(' -> ').pop() : raw;
            return renamed.replace(/^["']|["']$/g, '').replace(/\\/g, '/');
        })
        .filter(Boolean);
    if (changedPaths.some((file) => !LOCAL_DATA_FILES.has(file))) {
        throw new Error('LOCAL_CHANGES_PRESENT');
    }

    const upstreamRef = `refs/remotes/origin/${BRANCH}`;
    try {
        execFileSync(gitBin, [...safeDirArg, 'show-ref', '--verify', '--quiet', upstreamRef], {
            ...gitOptions,
            stdio: 'ignore'
        });
    } catch (_) {
        throw new Error('LOCAL_GIT_STATE_UNKNOWN');
    }

    const ahead = parseInt(execFileSync(gitBin, [
        ...safeDirArg,
        'rev-list',
        '--count',
        `origin/${BRANCH}..HEAD`
    ], gitOptions).trim(), 10) || 0;
    if (ahead > 0) throw new Error('LOCAL_COMMITS_PRESENT');
}

function prepareUpdateDownloadCache(identity) {
    const markerPath = path.join(TMP_DIR, 'resume-context.json');
    const identityHash = crypto.createHash('sha256').update(String(identity)).digest('hex');
    let existingHash = '';
    try {
        existingHash = JSON.parse(fs.readFileSync(markerPath, 'utf8')).identityHash || '';
    } catch (_) { }

    if (existingHash !== identityHash && fs.existsSync(TMP_DIR)) {
        fs.rmSync(TMP_DIR, { recursive: true, force: true });
        state.downloadedBytes = 0;
        state.totalBytes = 0;
    }
    fs.mkdirSync(TMP_DIR, { recursive: true });
    if (existingHash !== identityHash) {
        fs.writeFileSync(markerPath, JSON.stringify({ identityHash }), 'utf8');
    }
}

function clearUpdateDownloadCache() {
    try {
        if (fs.existsSync(TMP_DIR)) fs.rmSync(TMP_DIR, { recursive: true, force: true });
    } catch (err) {
        logUpdate(`Update download cache cleanup warning: ${err.message}`);
    }
}

async function downloadLanZipBundle(url, syncKey, destPath, timeoutMs = 30000) {
    return downloadFileWithRetry(url, destPath, 3, timeoutMs, {
        headers: { 'X-Sync-Key': syncKey || '' },
        label: '🌐 LAN'
    });
}

function getLanUpdateContext() {
    try {
        const { getDb } = require('../database/db');
        const { getSyncConfigSync } = require('../database/syncSchema');
        const cfg = getSyncConfigSync(getDb());
        if (cfg && cfg.syncEnabled && cfg.syncRole === 'AGENT' && cfg.masterUrl && cfg.lanUpdateEnabled !== false) {
            return { masterUrl: cfg.masterUrl, syncKey: cfg.syncKey || '' };
        }
    } catch (_) { }
    return null;
}

function readStagedUpdate() {
    try {
        const pending = JSON.parse(fs.readFileSync(PENDING_UPDATE_FILE, 'utf8'));
        const resolveStagedPath = (relativePath) => {
            const resolved = path.resolve(STAGING_DIR, relativePath);
            if (resolved !== STAGING_DIR && !resolved.startsWith(`${STAGING_DIR}${path.sep}`)) {
                throw new Error('Staged update path escapes the staging directory');
            }
            return resolved;
        };
        const archiveRoot = resolveStagedPath(pending.archiveRoot);
        const dependenciesRoot = resolveStagedPath(pending.dependenciesRoot);
        if (!fs.existsSync(path.join(archiveRoot, 'version.json'))
            || !fs.existsSync(path.join(dependenciesRoot, 'node_modules'))) {
            return null;
        }
        lastPendingMetadataError = null;
        return { ...pending, archiveRoot, dependenciesRoot };
    } catch (error) {
        if (fs.existsSync(PENDING_UPDATE_FILE) && lastPendingMetadataError !== error.message) {
            lastPendingMetadataError = error.message;
            logUpdate(`Pending staged update metadata is invalid: ${error.message}`);
        }
        return null;
    }
}

// Expand-Archive ko async chalao. Pehle execFileSync tha jo server process ka
// event loop poori extraction tak block kar deta tha — staging ke dauran saare
// API/health requests atak jate the ("beech me kaam band"). Ab server live rehta hai.
function expandArchiveAsync(zipPath, extractDir) {
    return new Promise((resolve, reject) => {
        const command = `$ErrorActionPreference='Stop'; Expand-Archive -LiteralPath '${String(zipPath).replace(/'/g, "''")}' -DestinationPath '${String(extractDir).replace(/'/g, "''")}' -Force; try { Get-ChildItem -LiteralPath '${String(extractDir).replace(/'/g, "''")}' -Recurse -File | Unblock-File -ErrorAction SilentlyContinue } catch {}`;
        execFile('powershell', [
            '-NoProfile',
            '-NonInteractive',
            '-WindowStyle', 'Hidden',
            '-ExecutionPolicy', 'Bypass',
            '-Command',
            command
        ], { stdio: 'ignore', timeout: 120000, windowsHide: true }, (err) => {
            if (err) return reject(err);
            resolve();
        });
    });
}

async function applyCodeUpdateViaZip(expectedVersion, options = {}) {
    let lastErr = null;
    const isLan = options && options.source === 'LAN' && options.lanMasterUrl;
    const sourceIdentity = isLan
        ? `LAN:${new URL(options.lanMasterUrl).origin}:${expectedVersion}`
        : `GitHub:${BRANCH}:${expectedVersion}`;
    let staged = readStagedUpdate();
    if (staged && compareVersions(staged.version, expectedVersion) !== 0) {
        try { fs.unlinkSync(PENDING_UPDATE_FILE); } catch (_) { }
        state.updateReady = false;
        state.stagedVersion = null;
        staged = null;
    }
    if (staged && compareVersions(staged.version, expectedVersion) === 0 && options.stageOnly !== false) {
        state.stagedVersion = staged.version;
        state.updateReady = true;
        state.downloadedBytes = state.totalBytes;
        return { staged: true, version: staged.version, archiveRoot: staged.archiveRoot };
    }
    prepareUpdateDownloadCache(sourceIdentity);
    const zipPath = path.join(TMP_DIR, 'release.zip');
    const extractDir = path.join(TMP_DIR, 'extracted');

    for (let round = 1; round <= 3; round++) {
        logUpdate(isLan
            ? `🌐 LAN ke through Master PC se update ZIP download ho raha hai... (attempt ${round}/3)`
            : `Downloading latest release ZIP from GitHub... (attempt ${round}/3)`);

        try {
            if (!verifyZipFile(zipPath)) {
                try { if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath); } catch (_) { }
                if (isLan) {
                    // Agent ko update sirf Master PC se milta hai. LAN download
                    // fail ho to GitHub fallback NAHI (version skew se shared
                    // data sync toot sakta hai) — fail-fast karo.
                    const partPath = path.join(TMP_DIR, 'release-lan.part');
                    try {
                        await downloadLanZipBundle(`${options.lanMasterUrl}/api/sync/update-bundle`, options.lanSyncKey, partPath, 30000);
                        fs.renameSync(partPath, zipPath);
                        try { fs.unlinkSync(`${partPath}.etag`); } catch (_) { }
                    } catch (lanErr) {
                        throw new Error(`LAN Master se update bundle download fail hua: ${lanErr.message}`);
                    }
                } else {
                    const zipUrls = getRemoteZipUrls();
                    let gotZip = false;
                    for (let i = 0; i < zipUrls.length; i++) {
                        const zUrl = zipUrls[i];
                        const partPath = path.join(TMP_DIR, `release-github-${i}.part`);
                        try {
                            await downloadFileWithRetry(zUrl, partPath, 2, 60000, { label: 'GitHub' });
                            fs.renameSync(partPath, zipPath);
                            try { fs.unlinkSync(`${partPath}.etag`); } catch (_) { }
                            gotZip = true;
                            break;
                        } catch (zErr) {
                            logUpdate(`ZIP mirror (${zUrl}) download failed: ${zErr.message}`);
                        }
                    }
                    if (!gotZip) throw new Error('All ZIP mirrors failed to download');
                }
            }

            // ----- 100% DOWNLOAD KO PHELKE APPLY SHURU NAHI HOGA -----
            const finalSize = fs.statSync(zipPath).size;
            if (state.totalBytes > 0 && finalSize < state.totalBytes) {
                throw new Error(`Download incomplete: ${finalSize}/${state.totalBytes} bytes`);
            }
            if (!verifyZipFile(zipPath)) {
                throw new Error('Downloaded file is not a complete ZIP archive (pre-extraction check failed)');
            }
            state.downloadedBytes = finalSize;
            state.totalBytes = finalSize;
            setProgress('download-complete', 70, `Code bundle 100% download ho gaya (${(finalSize / (1024 * 1024)).toFixed(2)} MB); ab extraction aur package verification chalegi...`);

            let extracted = false;
            for (let i = 1; i <= 2 && !extracted; i++) {
                try {
                    await fs.promises.rm(extractDir, { recursive: true, force: true });
                    await fs.promises.mkdir(extractDir, { recursive: true });
                    await expandArchiveAsync(zipPath, extractDir);
                    extracted = true;
                } catch (extractErr) {
                    logUpdate(`ZIP extract attempt ${i}/2 failed: ${extractErr.message}`);
                    if (i === 2) {
                        try { fs.unlinkSync(zipPath); } catch (_) { }
                        throw extractErr;
                    }
                }
            }

            let extractedRoot = null;
            if (fs.existsSync(path.join(extractDir, 'version.json'))) {
                extractedRoot = extractDir;
            } else {
                const topEntries = fs.readdirSync(extractDir, { withFileTypes: true }).filter(e => e.isDirectory());
                if (topEntries.length === 0) throw new Error('Extracted ZIP archive was empty');
                extractedRoot = path.join(extractDir, topEntries[0].name);
            }

            const archiveCheck = validateArchiveVersion(extractedRoot, expectedVersion);
            if (!archiveCheck.ok) {
                throw new Error(archiveCheck.reason);
            }
            const checksumCheck = validateArchiveChecksums(extractedRoot);
            if (!checksumCheck.ok) {
                throw new Error(checksumCheck.reason);
            }
            const brokenArchive = findBrokenFiles(extractedRoot);
            if (brokenArchive.length > 0) {
                try { fs.unlinkSync(zipPath); } catch (_) { }
                throw new Error(`Downloaded archive incomplete: ${brokenArchive.join(', ')}`);
            }

            if (options.stageOnly) {
                let dependenciesRoot = path.join(TMP_DIR, 'dependencies');
                try {
                    await fs.promises.rm(dependenciesRoot, { recursive: true, force: true });
                } catch (_) { }
                if (fs.existsSync(dependenciesRoot)) {
                    // Fallback to a fresh staging dir if a locked .node file prevents unlinking the old one
                    dependenciesRoot = path.join(TMP_DIR, `dependencies-${Date.now()}`);
                }
                await installDependenciesToStage(extractedRoot, dependenciesRoot);
                const pending = {
                    version: archiveCheck.version,
                    branch: BRANCH,
                    source: isLan ? 'LAN' : 'GitHub',
                    archiveRoot: path.relative(STAGING_DIR, extractedRoot),
                    dependenciesRoot: path.relative(STAGING_DIR, dependenciesRoot),
                    stagedAt: new Date().toISOString()
                };
                fs.writeFileSync(PENDING_UPDATE_FILE, JSON.stringify(pending, null, 2) + '\n', 'utf8');
                state.stagedVersion = archiveCheck.version;
                state.updateReady = true;
                state.downloadedBytes = finalSize;
                state.totalBytes = finalSize;
                setProgress('ready', 100, `Code aur saare npm packages 100% download/verify ho gaye. v${archiveCheck.version} apply ke liye ready hai.`);
                return { staged: true, version: archiveCheck.version, archiveRoot: extractedRoot };
            }

            logUpdate(`Archive verified as v${archiveCheck.version}; applying files atomically...`);

            const tx = stageAndApplyDirectory(extractedRoot, ROOT_DIR);

            const broken = findBrokenFiles();
            if (broken.length > 0) {
                tx.rollback();
                try { fs.unlinkSync(zipPath); } catch (_) { }
                throw new Error(`Update incomplete - missing/corrupt: ${broken.join(', ')}`);
            }

            cleanupDeveloperOnlyFoldersOnClient();
            logUpdate('ZIP code files staged & applied cleanly (user data & .env preserved).');
            return tx;
        } catch (err) {
            lastErr = err;
            if (/Invalid|complete ZIP|Extracted ZIP|Downloaded archive|Archive branch|Archive stale|valid version\.json|mismatched Content-Range|checksum/i.test(err.message)) {
                try { if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath); } catch (_) { }
            }
            logUpdate(`ZIP update attempt ${round}/3 failed: ${err.message}`);
            if (round < 3) {
                await new Promise(r => setTimeout(r, Math.min(15000, 4000 * round)));
            }
        }
    }

    throw lastErr || new Error('ZIP update failed');
}

async function checkForUpdate() {
    const localInfo = getLocalVersionInfo();
    state.currentVersion = localInfo.version;
    state.checking = true;
    state.lastError = null;

    try {
        // 1. LAN Update Source: Agent PC (LAN Update ON) update SIRF apne Master
        // PC se leta hai. Master offline/purana ho to GitHub fallback NAHI karte,
        // warna agent Master se aage/peechhe ho kar shared-data sync toot sakta
        // hai. Master par LAN updates OFF ho to bhi agent GitHub nahi jayega.
        const lanCtx = getLanUpdateContext();
        if (!lanCtx && isAgentReplicaMode()) {
            state.lastCheckedAt = new Date().toISOString();
            state.latestVersion = localInfo.version;
            state.lastResult = 'lan-update-disabled';
            return {
                success: true,
                hasUpdate: false,
                source: 'LAN',
                currentVersion: state.currentVersion,
                latestVersion: localInfo.version,
                notes: 'Agent PC par LAN auto-update OFF hai (GitHub fallback suraksha ke liye band hai).'
            };
        }
        if (lanCtx) {
            let lanCandidate = null;
            let lanError = null;
            const fetchLanManifest = async (url) => {
                const ctrl = new AbortController();
                const timer = setTimeout(() => ctrl.abort(), 2500);
                try {
                    const lanRes = await fetch(`${url}/api/sync/update-manifest`, {
                        headers: { 'X-Sync-Key': lanCtx.syncKey },
                        signal: ctrl.signal
                    });
                    if (!lanRes.ok) {
                        return { err: `Master manifest HTTP ${lanRes.status}` };
                    }
                    return { data: await lanRes.json().catch(() => null) };
                } catch (err) {
                    return {
                        err: (err && err.name === 'AbortError')
                            ? 'Master timeout (2.5s)'
                            : (err && err.message ? err.message : 'Master unreachable')
                    };
                } finally {
                    clearTimeout(timer);
                }
            };

            let manifestRes = await fetchLanManifest(lanCtx.masterUrl);
            if (!manifestRes.data) {
                // Subah PC on hone par agar Master PC ka IP badal gaya ho to turant auto-rediscover karke retry karein
                try {
                    const { getDb } = require('../database/db');
                    const { getSyncConfigSync } = require('../database/syncSchema');
                    const { rediscoverPairedMasterUrl } = require('./lanSync');
                    const db = getDb();
                    const cfg = getSyncConfigSync(db);
                    const newMasterUrl = await rediscoverPairedMasterUrl(db, cfg, { force: true });
                    if (newMasterUrl) {
                        lanCtx.masterUrl = newMasterUrl;
                        manifestRes = await fetchLanManifest(newMasterUrl);
                    }
                } catch (_) { }
            }
            lanCandidate = manifestRes.data || null;
            lanError = manifestRes.err || null;

            if (lanCandidate && lanCandidate.lanUpdateEnabled === false) {
                // Master ne LAN updates OFF rakhe hain -> agent ke liye koi
                // update nahi (GitHub fallback bhi nahi, warna version skew).
                state.lastCheckedAt = new Date().toISOString();
                state.latestVersion = localInfo.version;
                state.lastResult = 'lan-update-disabled';
                return {
                    success: true,
                    hasUpdate: false,
                    source: 'LAN',
                    currentVersion: state.currentVersion,
                    latestVersion: localInfo.version,
                    notes: 'Master PC par LAN auto-update OFF hai.'
                };
            } else if (!lanCandidate || !lanCandidate.success || !lanCandidate.version || !isRemoteInfoForBranch(lanCandidate)) {
                state.lastCheckedAt = new Date().toISOString();
                state.lastError = lanError || 'LAN Master ka update manifest valid nahi hai';
                state.lastResult = 'lan-master-unavailable';
                return {
                    success: false,
                    hasUpdate: false,
                    source: 'LAN',
                    currentVersion: state.currentVersion,
                    latestVersion: state.currentVersion,
                    error: `LAN Master (${lanCtx.masterUrl}) se update check nahi hua: ${state.lastError}`
                };
            } else {
                const hasUpdate = isUpdateAvailable(localInfo.version, lanCandidate.version);
                state.lastCheckedAt = new Date().toISOString();
                state.latestVersion = lanCandidate.version;
                state.releaseNotes = lanCandidate.notes || 'LAN ke through Master PC se update';
                state.lastResult = hasUpdate ? 'update-available' : 'up-to-date';
                return {
                    success: true,
                    hasUpdate,
                    source: 'LAN',
                    lanMasterUrl: lanCtx.masterUrl,
                    lanSyncKey: lanCtx.syncKey,
                    critical: false,
                    currentVersion: state.currentVersion,
                    latestVersion: lanCandidate.version,
                    notes: state.releaseNotes,
                    releasedAt: null
                };
            }
        }

        const vUrls = getRemoteVersionUrls();
        let remoteInfo = null;
        let lastNetErr = null;
        for (const url of vUrls) {
            try {
                const sep = url.includes('?') ? '&' : '?';
                const candidate = await fetchJson(`${url}${sep}t=${Date.now()}`, 8000);
                if (candidate && candidate.version && isRemoteInfoForBranch(candidate)) {
                    if (!remoteInfo || compareVersions(candidate.version, remoteInfo.version) > 0) {
                        remoteInfo = candidate;
                    }
                    // If primary raw.githubusercontent.com or api.github.com already returned an update, no need to wait on CDN mirrors
                    if (isUpdateAvailable(localInfo.version, remoteInfo.version)) break;
                } else {
                    lastNetErr = new Error(`Manifest branch mismatch (${candidate && candidate.branch ? candidate.branch : 'unknown'})`);
                }
            } catch (netErr) {
                lastNetErr = netErr;
            }
        }
        if (!remoteInfo) {
            throw lastNetErr || new Error('Version mirrors unreachable');
        }
        state.lastCheckedAt = new Date().toISOString();
        state.latestVersion = remoteInfo.version || localInfo.version;
        state.releaseNotes = remoteInfo.notes || '';
        const hasUpdate = isUpdateAvailable(state.currentVersion, state.latestVersion);
        const critical = String(remoteInfo.critical || '').toLowerCase() === 'true';
        state.lastResult = hasUpdate ? (critical ? 'critical-update-available' : 'update-available') : 'up-to-date';
        return {
            success: true,
            hasUpdate,
            critical,
            currentVersion: state.currentVersion,
            latestVersion: state.latestVersion,
            notes: state.releaseNotes,
            releasedAt: remoteInfo.releasedAt || null
        };
    } catch (err) {
        state.lastCheckedAt = new Date().toISOString();
        state.lastError = err.message;
        state.lastResult = 'offline-or-error';
        return {
            success: false,
            hasUpdate: false,
            currentVersion: state.currentVersion,
            error: err.message
        };
    } finally {
        state.checking = false;
    }
}

let beforeRestartHandler = null;
function setBeforeRestartHandler(fn) {
    beforeRestartHandler = typeof fn === 'function' ? fn : null;
}

// Standalone restart helper. `timeout` command redirect ke saath turant fail ho
// jata hai ("Input redirection is not supported"), isliye Node ka chhota helper
// process spawn karte hain jo 2 second wait karke naya server start karta hai.
function buildStandaloneRelaunch() {
    let port = 4000;
    try {
        const envPath = path.join(ROOT_DIR, '.env');
        if (fs.existsSync(envPath)) {
            const m = fs.readFileSync(envPath, 'utf8').match(/^\s*PORT\s*=\s*(\d+)/m);
            if (m) port = Number(m[1]) || 4000;
        }
    } catch (_) { }
    const inline = [
        'const fs = require("fs");',
        'const path = require("path");',
        'const http = require("http");',
        'const { spawn } = require("child_process");',
        `const cwd = ${JSON.stringify(ROOT_DIR)};`,
        `const port = ${Number(port) || 4000};`,
        'const supBat = path.join(cwd, "server-supervisor.bat");',
        'const silentPs = path.join(cwd, "scripts", "silent-launch.ps1");',
        'const wscript = (process.env.WINDIR || "C:\\\\Windows") + "\\\\System32\\\\wscript.exe";',
        'const wdVbs = path.join(cwd, "scripts", "watchdog-silent.vbs");',
        'function launchOnce() {',
        '  if (process.platform === "win32") {',
        '    if (fs.existsSync(wscript) && fs.existsSync(wdVbs)) {',
        '      const child = spawn(wscript, [wdVbs], { cwd, detached: true, stdio: "ignore", windowsHide: true });',
        '      child.unref(); return;',
        '    }',
        '    const ps = (process.env.WINDIR || "C:\\\\Windows") + "\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe";',
        '    if (fs.existsSync(silentPs)) {',
        '      const child = spawn(ps, ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", silentPs, "-ProjectDir", cwd, "-Mode", "supervisor"], { cwd, detached: true, stdio: "ignore", windowsHide: true });',
        '      child.unref();',
        '    } else {',
        '      const exe = fs.existsSync(supBat) ? (process.env.ComSpec || "cmd.exe") : process.execPath;',
        '      const argStr = fs.existsSync(supBat) ? `"/d","/c","${supBat}"` : `"server.js"`;',
        '      const child = spawn(ps, ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", `Start-Process -FilePath \'${exe}\' -ArgumentList @(${argStr}) -WorkingDirectory \'${cwd}\' -WindowStyle Hidden`], { cwd, detached: true, stdio: "ignore", windowsHide: true });',
        '      child.unref();',
        '    }',
        '  } else {',
        '    const child = spawn(process.execPath, ["server.js"], { cwd, detached: true, stdio: "ignore", windowsHide: true });',
        '    child.unref();',
        '  }',
        '}',
        'function isUp(cb) {',
        '  const req = http.get(`http://127.0.0.1:${port}/api/health`, { timeout: 1500 }, (res) => { res.resume(); cb(res.statusCode === 200 || res.statusCode === 503); });',
        '  req.on("error", () => cb(false));',
        '  req.on("timeout", () => { req.destroy(); cb(false); });',
        '}',
        'let attempts = 0;',
        'function ensureUp() {',
        '  attempts++;',
        '  isUp((up) => {',
        '    if (up || attempts >= 5) return;',
        '    launchOnce();',
        '    setTimeout(ensureUp, 5000);',
        '  });',
        '}',
        'setTimeout(() => { launchOnce(); setTimeout(ensureUp, 5500); }, 2000);'
    ].join(' ');
    return {
        command: process.execPath,
        args: ['-e', inline],
        options: {
            cwd: ROOT_DIR,
            detached: true,
            stdio: 'ignore',
            windowsHide: true
        }
    };
}

async function restoreCanonicalPortIfFree() {
    try {
        const envPath = path.join(ROOT_DIR, '.env');
        if (!fs.existsSync(envPath)) return false;
        const raw = fs.readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '');
        const m = raw.match(/^\s*PORT\s*=\s*(\d+)/m);
        const curPort = m ? parseInt(m[1], 10) : 4000;
        const autoFallbackPorts = new Set([4001, 4545, 4040, 4800, 5050, 8090]);
        if (!autoFallbackPorts.has(curPort)) return false;

        const net = require('net');
        const free4000 = await new Promise((resolve) => {
            const srv = net.createServer();
            srv.once('error', () => resolve(false));
            srv.once('listening', () => { srv.close(() => resolve(true)); });
            srv.listen(4000, '0.0.0.0');
        });
        if (!free4000) return false;

        const nextEnv = raw.replace(/^\s*PORT\s*=.*$/m, 'PORT=4000');
        fs.writeFileSync(envPath, nextEnv, 'utf8');
        logUpdate(`Restored .env PORT from ${curPort} back to canonical 4000.`);
        return true;
    } catch (_) {
        return false;
    }
}

async function triggerCleanRestart(options = {}) {
    const supervisorChanged = Boolean(options && options.supervisorChanged);
    try {
        await restoreCanonicalPortIfFree();
    } catch (_) { }
    try {
        const stopSentinel = path.join(LOG_DIR, '.stop_supervisor');
        if (fs.existsSync(stopSentinel)) fs.unlinkSync(stopSentinel);
    } catch (_) { }
    try {
        const { writeStartupStatus } = require('./startupStatus');
        writeStartupStatus({
            pct: 90,
            step: 5,
            stage: 'restarting',
            title: 'Naya Update Restart Ho Raha Hai...',
            detail: 'Update install ho gaya — server naye version ke saath start ho raha hai...'
        });
    } catch (_) { }

    const runGracefulExit = async () => {
        if (beforeRestartHandler) {
            try {
                await Promise.race([
                    Promise.resolve(beforeRestartHandler()),
                    new Promise(r => setTimeout(r, 6000))
                ]);
            } catch (_) { }
        }
        process.exit(0);
    };

    // 0. Hidden supervisor mode: exit karo — supervisor khud naya code load karke restart karega.
    // Agar server-supervisor.bat khud update hua hai to safe handoff flag lagao aur fresh supervisor spawn karo.
    if (process.env.CMBC_SUPERVISOR === '1' && !supervisorChanged) {
        logUpdate('Supervisor mode: flushing DB & exiting so hidden supervisor restarts cleanly...');
        setTimeout(() => { runGracefulExit(); }, 600);
        return;
    }

    if (process.env.CMBC_SUPERVISOR === '1' && supervisorChanged) {
        logUpdate('Supervisor script updated — performing clean handoff to new supervisor...');
        try {
            fs.writeFileSync(path.join(LOG_DIR, '.supervisor_relaunch'), String(Date.now()), 'utf8');
        } catch (_) { }
    }

    // 1. If running under PM2, exit cleanly so PM2 auto-restarts with updated code
    if (process.env.pm_id !== undefined || process.env.PM2_HOME) {
        logUpdate('Restarting server via PM2...');
        setTimeout(() => { runGracefulExit(); }, 600);
        return;
    }

    // 2. Standalone Node process (or supervisor handoff): flush HTTP/SQLite WAL first, spawn supervised/delayed relaunch, then exit
    logUpdate('Respawning server process (supervised) with updated code...');
    setTimeout(async () => {
        if (beforeRestartHandler) {
            try {
                await Promise.race([
                    Promise.resolve(beforeRestartHandler()),
                    new Promise(r => setTimeout(r, 6000))
                ]);
            } catch (_) { }
        }
        try {
            const relaunch = buildStandaloneRelaunch();
            const child = spawn(relaunch.command, relaunch.args, relaunch.options);
            child.unref();
        } catch (err) {
            logUpdate(`Auto-respawn warning: ${err.message}`);
        }
        setTimeout(() => process.exit(0), 250);
    }, 500);
}

function findMissingDependencies(dependencies, resolveModule = (name) => require.resolve(name, { paths: [ROOT_DIR] })) {
    return Object.keys(dependencies || {}).filter((name) => {
        try {
            resolveModule(name);
            return false;
        } catch (_) {
            return true;
        }
    });
}

function npmInstallCommand(platform = process.platform, commandShell = process.env.ComSpec || 'cmd.exe') {
    const npmArgs = ['install', '--omit=dev', '--no-audit', '--no-fund'];
    if (platform === 'win32') {
        return {
            command: commandShell,
            args: ['/d', '/c', `npm.cmd ${npmArgs.join(' ')}`]
        };
    }
    return { command: 'npm', args: npmArgs };
}

function resolveNodeBinDir() {
    const nodeDir = path.dirname(process.execPath);
    const curPath = process.env.PATH || process.env.Path || '';
    if (nodeDir && !curPath.toLowerCase().includes(nodeDir.toLowerCase())) {
        return `${nodeDir}${path.delimiter}${curPath}`;
    }
    return curPath;
}

function installDependenciesIfNeeded(force = false) {
    const packageJson = JSON.parse(fs.readFileSync(PKG_FILE, 'utf8'));
    const missing = findMissingDependencies(packageJson.dependencies);
    let sqliteNativeOk = true;
    try {
        const Database = require('better-sqlite3');
        const memDb = new Database(':memory:');
        memDb.close();
    } catch (_) {
        sqliteNativeOk = false;
    }
    if (!force && missing.length === 0 && sqliteNativeOk) return false;

    logUpdate(`Installing npm dependencies${missing.length ? ` (missing: ${missing.join(', ')})` : ''}...`);
    const npmCommand = npmInstallCommand();
    const baseEnv = {
        ...process.env,
        PATH: resolveNodeBinDir(),
        npm_config_ignore_scripts: 'true',
        NODE_OPTIONS: '--dns-result-order=ipv4first'
    };

    const tryRunNpm = (extraFlags = []) => {
        const cmd = extraFlags.length > 0 && process.platform === 'win32'
            ? { command: npmCommand.command, args: ['/d', '/c', `${npmCommand.args[2]} ${extraFlags.join(' ')}`] }
            : (extraFlags.length > 0 ? { command: npmCommand.command, args: [...npmCommand.args, ...extraFlags] } : npmCommand);
        execFileSync(cmd.command, cmd.args, {
            cwd: ROOT_DIR,
            stdio: 'ignore',
            timeout: 300000,
            windowsHide: true,
            env: baseEnv
        });
    };

    try {
        tryRunNpm();
    } catch (firstErr) {
        logUpdate(`Primary npm install failed (${firstErr.message}); trying npmmirror fallback...`);
        tryRunNpm(['--registry=https://registry.npmmirror.com']);
    }

    const stillMissing = findMissingDependencies(packageJson.dependencies);
    if (stillMissing.length > 0) {
        throw new Error(`Dependencies are still missing after npm install: ${stillMissing.join(', ')}`);
    }

    // Verify native better-sqlite3 ABI compatibility post-install
    try {
        const Database = require('better-sqlite3');
        const memDb = new Database(':memory:');
        memDb.close();
    } catch (nativeErr) {
        logUpdate(`better-sqlite3 native verification notice: ${nativeErr.message}`);
        throw new Error(`better-sqlite3 native driver load failed after npm install: ${nativeErr.message}`);
    }

    logUpdate('npm dependencies are ready.');
    return true;
}

function sameLockedDependencyGraph(firstLock, secondLock) {
    if (!firstLock.packages || !secondLock.packages
        || !firstLock.packages[''] || !secondLock.packages['']) return false;
    const dependencyFields = [
        'dependencies',
        'devDependencies',
        'optionalDependencies',
        'peerDependencies',
        'peerDependenciesMeta',
        'bundledDependencies',
        'overrides'
    ];
    const rootDependencies = (lock) => Object.fromEntries(
        dependencyFields.map((field) => [field, lock.packages[''][field] || null])
    );
    if (JSON.stringify(rootDependencies(firstLock)) !== JSON.stringify(rootDependencies(secondLock))) return false;

    const firstPackages = Object.keys(firstLock.packages).filter((name) => name).sort();
    const secondPackages = Object.keys(secondLock.packages).filter((name) => name).sort();
    if (JSON.stringify(firstPackages) !== JSON.stringify(secondPackages)) return false;
    return firstPackages.every((name) =>
        JSON.stringify(firstLock.packages[name]) === JSON.stringify(secondLock.packages[name]));
}

function shouldReuseLockedDependencies(stagedLock, installedLock, missingDependencies = []) {
    return missingDependencies.length === 0
        && sameLockedDependencyGraph(stagedLock, installedLock);
}

async function verifyStagedDependencies(packageJson, destination) {
    const stagedRequire = createRequire(path.join(destination, 'package.json'));
    const missing = findMissingDependencies(packageJson.dependencies, (name) => stagedRequire.resolve(name));
    if (missing.length) {
        throw new Error(`Staged npm packages are missing: ${missing.join(', ')}`);
    }
    const Database = stagedRequire('better-sqlite3');
    const db = new Database(':memory:');
    db.close();
    const sharp = stagedRequire('sharp');
    await sharp({
        create: { width: 1, height: 1, channels: 3, background: '#000000' }
    }).png().toBuffer();
}

async function installDependenciesToStage(archiveRoot, destination, installedRoot = ROOT_DIR) {
    const packagePath = path.join(archiveRoot, 'package.json');
    const lockPath = path.join(archiveRoot, 'package-lock.json');
    const packageJson = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    if (!lock.packages || !lock.packages['']) {
        throw new Error('Downloaded package-lock.json has no root package metadata');
    }

    const stagedModules = path.join(destination, 'node_modules');
    const installedModules = path.join(installedRoot, 'node_modules');
    if (fs.existsSync(installedModules)) {
        try {
            const installedLock = JSON.parse(fs.readFileSync(path.join(installedRoot, 'package-lock.json'), 'utf8'));
            if (sameLockedDependencyGraph(lock, installedLock)) {
                try {
                    await fs.promises.rm(destination, { recursive: true, force: true });
                } catch (_) {
                    if (fs.existsSync(destination)) {
                        try { fs.renameSync(destination, `${destination}-stale-${Date.now()}`); } catch (__) { }
                    }
                }
                fs.mkdirSync(destination, { recursive: true });
                fs.copyFileSync(packagePath, path.join(destination, 'package.json'));
                fs.copyFileSync(lockPath, path.join(destination, 'package-lock.json'));
                // Poora node_modules copy sync karne se event loop minuteon tak
                // block hota tha; async cp rakho taaki live server chalta rahe.
                await fs.promises.cp(installedModules, stagedModules, { recursive: true, force: true });
                await verifyStagedDependencies(packageJson, destination);
                setProgress('packages', 96, 'Lockfile active Master se match hua; installed runtime packages copy aur verify ho gaye.');
                return stagedModules;
            }
        } catch (error) {
            logUpdate(`Installed package reuse unavailable; isolated npm ci try hoga: ${error.message}`);
        }
    }

    try {
        await fs.promises.rm(destination, { recursive: true, force: true });
    } catch (_) {
        if (fs.existsSync(destination)) {
            try { fs.renameSync(destination, `${destination}-stale-${Date.now()}`); } catch (__) { }
        }
    }
    fs.mkdirSync(destination, { recursive: true });
    fs.copyFileSync(packagePath, path.join(destination, 'package.json'));
    fs.copyFileSync(lockPath, path.join(destination, 'package-lock.json'));

    const totalLockedPackages = Object.entries(lock.packages)
        .filter(([name, entry]) => name && entry && entry.resolved).length;
    const fetchedPackages = new Set();
    const command = process.platform === 'win32' ? (process.env.ComSpec || 'cmd.exe') : 'npm';
    const npmArgs = ['ci', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=verbose'];
    const args = process.platform === 'win32'
        ? ['/d', '/c', `npm.cmd ${npmArgs.join(' ')}`]
        : npmArgs;

    setProgress('packages', 74, 'npm packages ko staging mein download aur install kiya ja raha hai...');
    await new Promise((resolve, reject) => {
        const child = spawn(command, args, {
            cwd: destination,
            env: {
                ...process.env,
                PATH: resolveNodeBinDir(),
                NODE_OPTIONS: '--dns-result-order=ipv4first'
            },
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe']
        });
        let output = '';
        const collect = (chunk) => {
            const text = chunk.toString();
            output = (output + text).slice(-6000);
            const matches = text.match(/https?:\/\/[^\s"'<>]+\.tgz/gi) || [];
            for (const url of matches) fetchedPackages.add(url.toLowerCase());
            if (totalLockedPackages > 0) {
                const percent = Math.min(93, 74 + Math.floor((fetchedPackages.size / totalLockedPackages) * 19));
                if (percent > state.progressPercent) {
                    setProgress('packages', percent, `npm packages download/preparation: ${fetchedPackages.size}/${totalLockedPackages}`);
                }
            }
        };
        child.stdout.on('data', collect);
        child.stderr.on('data', collect);
        child.once('error', reject);
        child.once('close', (code) => {
            if (code === 0) return resolve();
            reject(new Error(`npm ci staging failed (exit ${code}): ${output.trim() || 'no npm output'}`));
        });
    });

    await verifyStagedDependencies(packageJson, destination);
    setProgress('packages', 96, 'Saare locked npm packages install aur verify ho gaye.');
    return stagedModules;
}

function getLocalPackageFingerprint(sourceRoot) {
    const hash = crypto.createHash('sha256');
    const walk = (dir) => {
        const entries = fs.readdirSync(dir, { withFileTypes: true })
            .sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
            if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
            const fullPath = path.join(dir, entry.name);
            const relativePath = path.relative(sourceRoot, fullPath).replace(/\\/g, '/');
            const normalizedPath = relativePath.toLowerCase();
            if (entry.isDirectory()) {
                if (LOCAL_UPDATE_SKIP_DIRS.has(entry.name.toLowerCase()) || LOCAL_UPDATE_SKIP_DIRS.has(normalizedPath)) continue;
                walk(fullPath);
            } else if (entry.isFile()) {
                const lowerName = entry.name.toLowerCase();
                if (isProtectedPath(relativePath)
                    || LOCAL_UPDATE_SKIP_FILES.has(normalizedPath)
                    || LOCAL_UPDATE_SKIP_EXTENSIONS.some((ext) => lowerName.endsWith(ext))) continue;
                const fileHash = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
                hash.update(`${normalizedPath}\0${fileHash}\n`);
            }
        }
    };
    walk(sourceRoot);
    return hash.digest('hex');
}

async function stageLocalDevelopmentUpdate(sourceRoot, targetRoot, expectedVersion) {
    const sourceDir = path.resolve(sourceRoot);
    const targetDir = path.resolve(targetRoot);
    if (sourceDir.toLowerCase() === targetDir.toLowerCase()) {
        throw new Error('Development source and active Master folder must be different.');
    }

    const targetInfo = readVersionInfoFromDir(targetDir);
    const sourceInfo = readVersionInfoFromDir(sourceDir);
    if (!targetInfo || !targetInfo.version || !sourceInfo || !sourceInfo.version) {
        throw new Error('Source and active Master folders must both contain a valid version.json.');
    }
    if (expectedVersion && compareVersions(sourceInfo.version, expectedVersion) !== 0) {
        throw new Error(`Dev source is v${sourceInfo.version}, not requested v${expectedVersion}.`);
    }
    if (compareVersions(sourceInfo.version, targetInfo.version) <= 0) {
        throw new Error(`Local update v${sourceInfo.version} must be newer than Master v${targetInfo.version}.`);
    }
    if (String(sourceInfo.branch || '').toLowerCase() !== String(targetInfo.branch || '').toLowerCase()) {
        throw new Error(`Branch mismatch: Dev is '${sourceInfo.branch || 'unknown'}', Master is '${targetInfo.branch || 'unknown'}'.`);
    }
    if (!fs.existsSync(path.join(targetDir, 'server.js'))
        || !fs.existsSync(path.join(targetDir, 'package.json'))
        || !fs.existsSync(path.join(targetDir, 'package-lock.json'))) {
        throw new Error('Target folder does not look like a complete active application.');
    }
    const targetBroken = findBrokenFiles(targetDir);
    if (targetBroken.length) {
        throw new Error(`Active Master installation is already missing critical files: ${targetBroken.join(', ')}`);
    }

    const targetStageDir = path.join(targetDir, '.auto-update-staging');
    const pendingFile = path.join(targetStageDir, 'pending-update.json');
    const targetLogDir = path.join(targetDir, 'logs');
    const targetLockFile = path.join(targetLogDir, '.auto_update.lock');
    const targetUpdatingFile = path.join(targetLogDir, '.updating');
    const lockData = JSON.stringify({ pid: process.pid, startedAt: Date.now() });
    fs.mkdirSync(targetLogDir, { recursive: true });
    let lockAcquired = false;
    for (let attempt = 0; attempt < 2 && !lockAcquired; attempt++) {
        try {
            fs.writeFileSync(targetLockFile, lockData, { flag: 'wx' });
            lockAcquired = true;
        } catch (error) {
            if (error.code !== 'EEXIST') throw error;
            let stale = false;
            try {
                const existing = JSON.parse(fs.readFileSync(targetLockFile, 'utf8'));
                const ageMs = Date.now() - Number(existing.startedAt || 0);
                stale = ageMs > 15 * 60 * 1000 || !isLockPidAlive(Number(existing.pid));
            } catch (_) {
                stale = true;
            }
            if (!stale || attempt > 0) {
                throw new Error('Master par updater ka kaam chal raha hai; uske khatam hone ke baad local update stage karein.');
            }
            try { fs.unlinkSync(targetLockFile); } catch (_) { }
            try { fs.unlinkSync(targetUpdatingFile); } catch (_) { }
        }
    }
    if (!lockAcquired) throw new Error('Could not acquire the Master update lock.');
    try { fs.writeFileSync(targetUpdatingFile, String(process.pid), 'utf8'); } catch (_) { }

    const buildDir = path.join(targetStageDir, `local-build-${sourceInfo.version}`);
    let pendingWritten = false;
    try {
        if (fs.existsSync(pendingFile)) {
            let existingVersion = 'unknown';
            try { existingVersion = JSON.parse(fs.readFileSync(pendingFile, 'utf8')).version || existingVersion; } catch (_) { }
            throw new Error(`Master par update v${existingVersion} pehle se staged hai; use pehle apply/cancel karein.`);
        }

        fs.mkdirSync(targetStageDir, { recursive: true });
        if (fs.existsSync(buildDir)) fs.rmSync(buildDir, { recursive: true, force: true });
        const zipPath = path.join(buildDir, 'local-update.zip');
        const extractDir = path.join(buildDir, 'extracted');
        fs.mkdirSync(buildDir, { recursive: true });

        setProgress('download', 20, `Dev folder se v${sourceInfo.version} ka local update package ban raha hai...`);
        const sourceFingerprint = getLocalPackageFingerprint(sourceDir);
        const { createZipFromFolder } = require('./zip');
        const bundle = createZipFromFolder(sourceDir, {
            skip: [...LOCAL_UPDATE_SKIP_FILES],
            skipDirs: [...LOCAL_UPDATE_SKIP_DIRS],
            skipExtensions: LOCAL_UPDATE_SKIP_EXTENSIONS
        });
        if (getLocalPackageFingerprint(sourceDir) !== sourceFingerprint) {
            throw new Error('Dev source changed while packaging; no update was staged. Run the package command again after edits finish.');
        }
        fs.writeFileSync(zipPath, bundle);
        if (!verifyZipFile(zipPath)) throw new Error('Local update ZIP is incomplete or invalid.');
        state.downloadedBytes = bundle.length;
        state.totalBytes = bundle.length;
        setProgress('download-complete', 55, `Local code bundle poora hai (${(bundle.length / (1024 * 1024)).toFixed(2)} MB); verification shuru...`);

        fs.mkdirSync(extractDir, { recursive: true });
        await expandArchiveAsync(zipPath, extractDir);

        const archiveCheck = validateArchiveVersion(extractDir, sourceInfo.version);
        if (!archiveCheck.ok) throw new Error(archiveCheck.reason);
        const checksumCheck = validateArchiveChecksums(extractDir);
        if (!checksumCheck.ok) throw new Error(checksumCheck.reason);
        const broken = findBrokenFiles(extractDir);
        if (broken.length) throw new Error(`Local update package is missing critical files: ${broken.join(', ')}`);

        const archivePackage = JSON.parse(fs.readFileSync(path.join(extractDir, 'package.json'), 'utf8'));
        const lock = JSON.parse(fs.readFileSync(path.join(extractDir, 'package-lock.json'), 'utf8'));
        if (archivePackage.version !== sourceInfo.version
            || lock.version !== sourceInfo.version
            || !lock.packages || !lock.packages['']
            || lock.packages[''].version !== sourceInfo.version) {
            throw new Error('version.json, package.json, and package-lock.json versions must match.');
        }

        const dependenciesRoot = path.join(buildDir, 'dependencies');
        await installDependenciesToStage(extractDir, dependenciesRoot, targetDir);
        const pending = {
            version: sourceInfo.version,
            branch: sourceInfo.branch,
            source: 'LOCAL_DEV',
            notes: sourceInfo.notes || `Local development update v${sourceInfo.version}`,
            archiveRoot: path.relative(targetStageDir, extractDir),
            dependenciesRoot: path.relative(targetStageDir, dependenciesRoot),
            stagedAt: new Date().toISOString()
        };
        const pendingTemp = `${pendingFile}.tmp`;
        fs.writeFileSync(pendingTemp, JSON.stringify(pending, null, 2) + '\n', 'utf8');
        fs.renameSync(pendingTemp, pendingFile);
        pendingWritten = true;
        setProgress('ready', 100, `Code aur npm packages 100% verify ho gaye. v${sourceInfo.version} Master par ready hai.`);
        return { success: true, version: sourceInfo.version, pendingFile };
    } finally {
        try { fs.unlinkSync(targetLockFile); } catch (_) { }
        try { fs.unlinkSync(targetUpdatingFile); } catch (_) { }
        if (!pendingWritten && fs.existsSync(buildDir)) {
            try { fs.rmSync(buildDir, { recursive: true, force: true }); } catch (_) { }
        }
    }
}

async function runSilentAutoUpdate(options = {}) {
    const { force = false, restartOnUpdate = true, isCli = false, forceCritical = false } = options;
    // GUARANTEE: default hamesha stage-only hai. Live server par files kabhi
    // seedha overwrite/restart nahi hoga — pehle poora download+verify, apply
    // sirf user-click (applyStagedUpdate) ya PC cold restart (startup) par.
    const stageOnlyEffective = Boolean(options.stageOnly) || !options.allowImmediateApply;

    if (state.updating || !acquireUpdateLock()) {
        return { success: false, skipped: true, reason: 'Update already in progress' };
    }

    state.updating = true;
    let zipTx = null;
    try {
        const disabledFlag = String(process.env.AUTO_UPDATE_DISABLED || '').toLowerCase() === 'true';
        if (disabledFlag && !force) {
            state.lastResult = 'disabled-in-env';
            return { success: true, updated: false, skipped: true, reason: 'AUTO_UPDATE_DISABLED=true in .env' };
        }

        if (!stageOnlyEffective && !force && !forceCritical && options.requireIdle && typeof options.isIdle === 'function' && !options.isIdle()) {
            state.lastResult = 'skipped-busy';
            logUpdate('Update skipped: app busy hai (request/transaction in-flight). Next idle window me try hoga.');
            return { success: true, updated: false, skipped: true, reason: 'App busy — update skipped safely' };
        }

        let dependenciesRepaired = false;
        let dependencyRepairError = null;
        const check = await checkForUpdate();
        if (!check.success || !check.hasUpdate) {
            if (stageOnlyEffective) {
                let pending = readStagedUpdate();
                if (pending && pending.source === 'GitHub' && getLanUpdateContext()) {
                    logUpdate(`LAN mode: GitHub-sourced staged v${pending.version} discard kiya (update source sirf Master PC hai).`);
                    try { fs.rmSync(STAGING_DIR, { recursive: true, force: true }); } catch (_) { }
                    pending = null;
                }
                if (pending) {
                    state.stagedVersion = pending.version;
                    state.updateReady = true;
                    state.lastResult = 'update-ready';
                    return { success: true, updated: false, ready: true, stagedVersion: pending.version };
                }
                state.updateReady = false;
                state.lastResult = check.success ? 'up-to-date' : 'offline-or-error';
                return {
                    success: check.success,
                    updated: false,
                    currentVersion: check.currentVersion,
                    latestVersion: check.latestVersion,
                    error: check.error
                };
            }
            try {
                if (findMissingDependencies(JSON.parse(fs.readFileSync(PKG_FILE, 'utf8')).dependencies).length > 0) {
                    state.lastResult = 'repairing-dependencies';
                    dependenciesRepaired = installDependenciesIfNeeded();
                }
            } catch (err) {
                state.lastError = err.message;
                state.lastResult = 'error';
                logUpdate(`Dependency repair failed: ${err.message}`);
                dependencyRepairError = err.message;
            }
            return {
                success: check.success && !dependencyRepairError,
                updated: false,
                dependenciesRepaired,
                error: dependencyRepairError || undefined,
                currentVersion: check.currentVersion,
                latestVersion: check.latestVersion
            };
        }

        const FAILED_UPDATE_COOLDOWN_MS = 45 * 60 * 1000;
        if (!force && state.failedVersion === check.latestVersion && (Date.now() - state.failedAt) < FAILED_UPDATE_COOLDOWN_MS) {
            state.lastResult = 'skipped-recent-failure';
            return {
                success: true,
                updated: false,
                skipped: true,
                reason: `v${check.latestVersion} update recently fail hua; 45 min cooldown active`,
                currentVersion: check.currentVersion,
                latestVersion: check.latestVersion
            };
        }

        // Re-check idle right before applying files/restarting so an in-flight txn started during manifest check isn't disrupted
        if (!stageOnlyEffective && !force && !forceCritical && options.requireIdle && typeof options.isIdle === 'function' && !options.isIdle()) {
            state.lastResult = 'skipped-busy';
            logUpdate('Update deferred: active request/transaction detected right before apply.');
            return { success: true, updated: false, skipped: true, reason: 'App busy — update deferred safely' };
        }

        if (stageOnlyEffective) {
            state.backgroundStaging = true;
            state.lastResult = 'staging';
            state.currentVersion = check.currentVersion;
            state.latestVersion = check.latestVersion;
            state.updateReady = false;
            setProgress('manifest', 10, `Update v${check.latestVersion} mil gaya; verified download shuru ho raha hai...`);

            try {
                const isLanUpdate = check.source === 'LAN' && check.lanMasterUrl;
                const gitBin = !isLanUpdate ? findGitBinary() : null;
                if (gitBin && fs.existsSync(path.join(ROOT_DIR, '.git'))) {
                    assertGitWorktreeSafeForZip(gitBin, force);
                }
                const stagedResult = await applyCodeUpdateViaZip(check.latestVersion, isLanUpdate ? {
                    source: 'LAN',
                    lanMasterUrl: check.lanMasterUrl,
                    lanSyncKey: check.lanSyncKey,
                    stageOnly: true
                } : { stageOnly: true });
                state.stagedVersion = stagedResult.version || check.latestVersion;
                state.updateReady = true;
                state.lastResult = 'update-ready';
                setProgress('ready', 100, `Code aur saare npm packages 100% download/verify ho gaye. v${state.stagedVersion} apply ke liye ready hai.`);
                return {
                    success: true,
                    updated: false,
                    ready: true,
                    currentVersion: check.currentVersion,
                    latestVersion: state.stagedVersion
                };
            } catch (error) {
                state.lastError = error.message;
                state.lastResult = 'error';
                state.updateReady = false;
                // 45-min cooldown: fail hua version har 2 min periodic check par
                // dobara download/extract karke server ko baar-baar busy na kare.
                state.failedVersion = check.latestVersion;
                state.failedAt = Date.now();
                setProgress('error', 0, `Update staging failed; 45 min cooldown ke baad retry hoga: ${error.message}`);
                logUpdate(`Update staging failed (45 min cooldown active): ${error.message}`);
                return { success: false, updated: false, error: error.message };
            }
        }

        state.lastResult = 'updating';
        state.currentVersion = check.currentVersion;
        state.latestVersion = check.latestVersion;
        setProgress('manifest', 15, `GitHub manifest verified. Target release: v${check.latestVersion}`);

        const pkgHashBefore = fileHash(PKG_FILE);
        const supHashBefore = fileHash(path.join(ROOT_DIR, 'server-supervisor.bat'));

        try {
            // Step 1: Safe pre-update online SQLite DB backup
            setProgress('safety', 28, 'Securing database & user records in safety vault (Zero Data Loss Guard)...');
            await runSafeBackupBeforeUpdate();
            setProgress('safety', 38, 'Safety backup verified. Protected data safely isolated.');

            // Step 2: Download and verify the complete update archive before applying it.
            const isLanUpdate = check.source === 'LAN' && check.lanMasterUrl;
            setProgress('download', 50, isLanUpdate
                ? `🌐 LAN ke through Master PC se update ho raha hai (v${check.latestVersion})...`
                : `Downloading verified GitHub release package v${check.latestVersion}...`);
            const gitBin = !isLanUpdate ? findGitBinary() : null;
            if (gitBin && fs.existsSync(path.join(ROOT_DIR, '.git'))) {
                try {
                    assertGitWorktreeSafeForZip(gitBin, force);
                } catch (gitSafetyErr) {
                    if (['LOCAL_CHANGES_PRESENT', 'LOCAL_COMMITS_PRESENT', 'LOCAL_GIT_STATE_UNKNOWN'].includes(gitSafetyErr.message)) {
                        state.lastResult = 'skipped-local-changes';
                        logUpdate(`Git working tree safe nahi hai (${gitSafetyErr.message}) — ZIP update skip kiya gaya.`);
                        return {
                            success: true,
                            updated: false,
                            skipped: true,
                            reason: 'Local Git changes/commits hain ya remote tracking branch verify nahi hui; update skip kiya (--force se override karein)',
                            currentVersion: check.currentVersion,
                            latestVersion: check.latestVersion
                        };
                    }
                    throw gitSafetyErr;
                }
                logUpdate('Git repository safe hai; resumable ZIP download ko poora verify karke apply kiya jayega.');
            } else if (gitBin) {
                logUpdate('Git executable mila, lekin repository metadata nahi hai; verified ZIP update hoga.');
            } else {
                logUpdate('Verified ZIP update; Git install nahi hai.');
            }
            zipTx = await applyCodeUpdateViaZip(check.latestVersion, isLanUpdate ? {
                source: 'LAN',
                lanMasterUrl: check.lanMasterUrl,
                lanSyncKey: check.lanSyncKey
            } : {});
            const brokenAfterApply = findBrokenFiles();
            if (brokenAfterApply.length > 0) {
                throw new Error(`Update incomplete - missing/corrupt: ${brokenAfterApply.join(', ')}`);
            }

            setProgress('download', 72, 'Code package extracted cleanly. Validating dependencies...');

            const pkgHashAfter = fileHash(PKG_FILE);
            dependenciesRepaired = installDependenciesIfNeeded(pkgHashBefore !== pkgHashAfter) || dependenciesRepaired;

            const appliedVersion = getLocalVersionInfo().version;
            if (compareVersions(appliedVersion, check.latestVersion) < 0) {
                throw new Error(`Update incomplete: installed v${appliedVersion}, expected v${check.latestVersion}`);
            }
            state.currentVersion = appliedVersion;
            logUpdate(`Code version verified: v${appliedVersion}`);

            // Step 4: Run safe idempotent database migration (zero data loss)
            setProgress('database', 84, 'Applying database schema self-healing & indexes parity...');
            const setupDbScript = path.join(ROOT_DIR, 'setup-database.js');
            if (fs.existsSync(setupDbScript)) {
                try {
                    logUpdate('Running safe database schema migration check...');
                    execFileSync(process.execPath, [setupDbScript], {
                        cwd: ROOT_DIR,
                        stdio: 'ignore',
                        timeout: 60000,
                        windowsHide: true
                    });
                } catch (migErr) {
                    logUpdate(`DB migration warning (non-fatal): ${migErr.message}`);
                }
            }
            setProgress('database', 92, 'Database integrity & performance indexes verified.');

            if (zipTx) {
                zipTx.commit();
                zipTx = null;
            }
            clearUpdateDownloadCache();
            try {
                const telemetry = require('./telemetryAgent');
                telemetry.sendHeartbeat({ appVersion: state.currentVersion, lastUpdateStatus: `updated to v${state.currentVersion}` }).catch(() => { });
            } catch (_) { }

            state.failedVersion = null;
            state.failedAt = 0;
            state.lastResult = 'updated';
            setProgress('restarting', 96, 'Restarting application engine into latest version...');

            const supervisorChanged = Boolean(supHashBefore && supHashBefore !== fileHash(path.join(ROOT_DIR, 'server-supervisor.bat')));
            if (restartOnUpdate && !isCli) {
                await triggerCleanRestart({ supervisorChanged });
            }

            setProgress('completed', 100, `Successfully updated to v${state.currentVersion}!`);

            return {
                success: true,
                updated: true,
                dependenciesRepaired,
                fromVersion: check.currentVersion,
                toVersion: state.currentVersion,
                notes: check.notes
            };
        } catch (err) {
            if (zipTx) {
                try {
                    logUpdate('Rolling back staged update files to preserve working app...');
                    zipTx.rollback();
                    zipTx = null;
                } catch (_) { }
            }
            state.lastError = err.message;
            state.lastResult = 'error';
            state.failedVersion = stageOnlyEffective ? null : check.latestVersion;
            state.failedAt = stageOnlyEffective ? 0 : Date.now();
            setProgress('error', 0, `${stageOnlyEffective ? 'Update staging failed' : 'Update failed safely (rolled back)'}: ${err.message}`);
            logUpdate(`Update failed safely (app unaffected): ${err.message}`);
            try {
                require('./telemetryAgent').queueErrorSync({
                    source: 'autoUpdater',
                    errorType: 'update_failed',
                    message: `v${check.latestVersion}: ${err.message}`,
                    stack: err.stack || ''
                });
            } catch (_) { }
            return { success: false, updated: false, error: err.message };
        }
    } finally {
        state.backgroundStaging = false;
        state.updating = false;
        releaseUpdateLock();
    }
}

/**
 * Background mein har X minute mein check karein aur update ko safely stage karein.
 * @param {number} intervalMs - Check interval in milliseconds (default 4 hours)
 * @param {Function} [onCheck] - Optional callback(checkResult) for UI notification (SSE)
 */
function startPeriodicCheck(intervalMs = 4 * 60 * 60 * 1000, onCheck = null) {
    if (state.periodicTimer) {
        clearInterval(state.periodicTimer);
    }
    state.periodicIntervalMs = intervalMs;
    state.periodicTimer = setInterval(async () => {
        try {
            logUpdate('Periodic auto-update check chal raha hai...');
            const check = await checkForUpdate();
            if (typeof onCheck === 'function') {
                try { onCheck(check); } catch (_) { }
            }
            if (!check || !check.hasUpdate) return;
            await runSilentAutoUpdate({
                restartOnUpdate: false,
                stageOnly: true
            });
        } catch (_) { }
    }, intervalMs);
    state.periodicTimer.unref?.();
    logUpdate(`Periodic auto-update check start: har ${Math.round(intervalMs / 1000 / 60)} minute`);
}

function stopPeriodicCheck() {
    if (state.periodicTimer) {
        clearInterval(state.periodicTimer);
        state.periodicTimer = null;
        state.periodicIntervalMs = null;
        logUpdate('Periodic auto-update check band kiya gaya.');
    }
}

function getUpdateStatus() {
    const localInfo = getLocalVersionInfo();
    const staged = readStagedUpdate();
    const { periodicTimer, onProgress, ...status } = state;
    const latestCandidate = [state.latestVersion, staged ? staged.version : null]
        .filter(Boolean)
        .sort((a, b) => compareVersions(a, b))
        .pop() || null;
    return {
        ...status,
        stage: state.stage || 'idle',
        progressPercent: state.progressPercent || 0,
        progressMessage: state.progressMessage || '',
        recentLogs: state.recentLogs || [],
        periodicCheckActive: Boolean(periodicTimer),
        currentVersion: localInfo.version,
        stagedVersion: staged ? staged.version : null,
        stagedSource: staged ? staged.source || null : null,
        stagedNotes: staged ? staged.notes || '' : '',
        updateReady: Boolean(staged && compareVersions(staged.version, localInfo.version) > 0),
        latestVersion: latestCandidate && compareVersions(latestCandidate, localInfo.version) > 0
            ? latestCandidate
            : localInfo.version,
        releaseNotes: state.releaseNotes || localInfo.notes || '',
        repo: `https://github.com/${REPO_OWNER}/${REPO_NAME}`,
        autoUpdateEnabled: String(process.env.AUTO_UPDATE_DISABLED || '').toLowerCase() !== 'true',
        deferredVersion: (() => {
            const deferred = readDeferredUpdate();
            return deferred && staged && deferred.version === staged.version && compareVersions(deferred.version, localInfo.version) > 0
                ? deferred.version
                : null;
        })(),
        applyPolicy: 'user-click-or-pc-restart'
    };
}

async function applyStagedUpdate(options = {}) {
    if (state.updating || !acquireUpdateLock()) {
        return { success: false, skipped: true, reason: 'Update already in progress' };
    }

    state.updating = true;
    try {
        const pending = readStagedUpdate();
        if (!pending) {
            return { success: false, error: 'Update code/packages abhi poori tarah stage nahi hue hain.' };
        }
        if (compareVersions(pending.version, getLocalVersionInfo().version) <= 0) {
            return { success: false, error: 'Staged update current version se naya nahi hai; update ko dobara check karein.' };
        }
        if (state.latestVersion && compareVersions(pending.version, state.latestVersion) < 0) {
            return { success: false, error: 'Ek naya update mil gaya hai; pehle uska download aur verification poora hone dein.' };
        }
        if (pending.source === 'GitHub' && getLanUpdateContext()) {
            return { success: false, error: 'LAN mode me sirf Master PC ka update apply hota hai. Update check dobara karein.' };
        }
        if (typeof options.isBusy === 'function' && options.isBusy()) {
            return { success: false, skipped: true, reason: 'Ek transaction abhi chal raha hai — data suraksha ke liye update baad me try karein' };
        }
        await runSafeBackupBeforeUpdate();
        // Backup ke dauran koi naya write transaction shuru ho sakta hai — restart
        // se pehle dobara check karo taaki beech kaam me kuch adhura na chhute.
        if (typeof options.isBusy === 'function' && options.isBusy()) {
            return { success: false, skipped: true, reason: 'Ek transaction abhi chal raha hai — data suraksha ke liye 2 second baad dobara try karein.' };
        }
        state.lastResult = 'applying';
        state.stagedVersion = pending.version;
        setProgress('restarting', 98, `v${pending.version} ready hai; safe restart ke baad apply hoga...`);
        // Startup gate ko authorize karo: agla server start (yehi restart) is
        // version ko apply karega; deferred record hat jayega.
        authorizeStagedApply(pending.version);
        clearDeferredUpdate();
        await triggerCleanRestart({});
        return { success: true, updated: false, applying: true, toVersion: pending.version };
    } catch (error) {
        state.lastError = error.message;
        state.lastResult = 'error';
        setProgress('error', 0, `Update restart request failed: ${error.message}`);
        return { success: false, error: error.message };
    } finally {
        state.updating = false;
        releaseUpdateLock();
    }
}

// Allow direct CLI execution: `node utils/autoUpdater.js [--silent] [--force]`
if (require.main === module) {
    const force = process.argv.includes('--force');
    runSilentAutoUpdate({ force, restartOnUpdate: false, isCli: true, stageOnly: true })
        .then((res) => {
            if (res.updated) {
                console.log(`✅ Updated successfully: v${res.fromVersion} -> v${res.toVersion}`);
            } else if (res.ready) {
                console.log(`✅ Update v${res.latestVersion} is fully staged and will apply on the next restart.`);
            } else if (res.dependenciesRepaired) {
                console.log('✅ Missing npm dependencies repaired.');
            } else if (!process.argv.includes('--silent')) {
                console.log(`ℹ️ App is up-to-date (v${res.currentVersion || getLocalVersionInfo().version}).`);
            }
            if (!res.success) {
                console.error(`❌ Update/repair failed: ${res.error || state.lastError || 'unknown error'}`);
                process.exit(1);
            }
            process.exit(0);
        })
        .catch((err) => {
            console.error(`❌ Update/repair failed: ${err.message}`);
            process.exitCode = 1;
        });
}

function isAutoUpdateDisabledFromEnvOrFile() {
    if (String(process.env.AUTO_UPDATE_DISABLED || '').toLowerCase() === 'true') return true;
    try {
        const envPath = path.join(ROOT_DIR, '.env');
        if (fs.existsSync(envPath)) {
            const raw = fs.readFileSync(envPath, 'utf8');
            if (/^\s*AUTO_UPDATE_DISABLED\s*=\s*true\s*$/im.test(raw)) return true;
        }
    } catch (_) { }
    return false;
}

async function runColdStartUpdateBeforeBoot() {
    if (isAutoUpdateDisabledFromEnvOrFile()) return { skipped: true, reason: 'disabled' };
    const localInfo = getLocalVersionInfo();
    const updateSplash = (detail, pct = 10) => {
        try {
            const { writeStartupStatus } = require('./startupStatus');
            writeStartupStatus({
                pct,
                step: 1,
                stage: 'updating',
                title: 'Naya Update Check Ho Raha Hai...',
                detail,
                version: localInfo.version
            });
        } catch (_) { }
    };

    try {
        updateSplash(
            isAgentReplicaMode()
                ? 'Main PC (Master) se latest update check ho raha hai...'
                : 'Server start se pehle latest update check ho raha hai...',
            8
        );
        const check = await checkForUpdate();
        if (!check || !check.success) {
            const reason = (check && check.error) ? check.error : 'offline';
            logUpdate(`[ColdStart] Update check skipped (${reason}); starting current v${localInfo.version}.`);
            return { skipped: true, reason };
        }
        if (!check.hasUpdate) {
            logUpdate(`[ColdStart] Up to date (v${localInfo.version}).`);
            return { success: true, updated: false, currentVersion: localInfo.version };
        }
        updateSplash(`Naya update v${check.latestVersion} download aur install ho raha hai...`, 20);
        logUpdate(`[ColdStart] New update found (v${localInfo.version} -> v${check.latestVersion}, source=${check.source || 'GitHub'}). Applying before server start...`);
        const res = await runSilentAutoUpdate({
            force: true,
            allowImmediateApply: true,
            restartOnUpdate: false,
            isCli: true
        });
        if (res && res.updated) {
            logUpdate(`[ColdStart] Applied v${res.fromVersion} -> v${res.toVersion} before server start!`);
        } else {
            logUpdate(`[ColdStart] Apply did not complete: ${(res && (res.error || res.reason)) || 'unknown'}`);
        }
        return res;
    } catch (err) {
        logUpdate(`[ColdStart] Skipped due to error: ${err.message}`);
        return { skipped: true, error: err.message };
    }
}

module.exports = {
    state,
    checkForUpdate,
    runSilentAutoUpdate,
    runColdStartUpdateBeforeBoot,
    compareVersions,
    isUpdateAvailable,
    isRemoteInfoForBranch,
    validateArchiveVersion,
    isProtectedPath,
    verifyZipFile,
    downloadFile,
    buildStandaloneRelaunch,
    findMissingDependencies,
    npmInstallCommand,
    getUpdateStatus,
    getLocalVersionInfo,
    findBrokenFiles,
    validateArchiveChecksums,
    sameLockedDependencyGraph,
    shouldReuseLockedDependencies,
    readStagedUpdate,
    stageLocalDevelopmentUpdate,
    applyPendingUpdateAtStartup,
    applyStagedUpdate,
    touchServerHeartbeat,
    readServerHeartbeat,
    decideStartupApply,
    authorizeStagedApply,
    readAuthorizedApply,
    clearAuthorizedApply,
    deferStagedUpdate,
    readDeferredUpdate,
    clearDeferredUpdate,
    isAgentReplicaMode,
    startPeriodicCheck,
    stopPeriodicCheck,
    setBeforeRestartHandler
};
