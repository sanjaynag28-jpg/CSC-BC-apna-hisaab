/**
 * Cash Management - Embedded SQLite Database Engine & Compatibility Layer
 * 100% Zero-Install SQLite Edition
 * Provides drop-in compatibility with existing routes (query, withTransaction, sp_*, etc.)
 */
const path = require('path');
const fs = require('fs');
const { AsyncLocalStorage } = require('async_hooks');
const Database = require('better-sqlite3');
const { getCurrentActor, runWithActor } = require('../utils/requestContext');

const dataDir = path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
}

const baseDbPath = process.env.CMBC_DB_PATH ? path.resolve(process.env.CMBC_DB_PATH) : path.join(dataDir, 'cash_management.db');
const replicaDbPath = path.join(path.dirname(baseDbPath), 'master_replica.db');
const syncModePath = path.join(path.dirname(baseDbPath), '.sync_mode.json');

function readSyncMode() {
    try {
        if (fs.existsSync(syncModePath)) {
            const parsed = JSON.parse(fs.readFileSync(syncModePath, 'utf8'));
            if (parsed && typeof parsed === 'object') return parsed;
        }
    } catch (_) { }
    return { activeMode: 'OWN_PC' };
}

function resolveActiveDbPath() {
    const mode = readSyncMode();
    if (mode && mode.activeMode === 'SHARED_MASTER' && fs.existsSync(replicaDbPath)) {
        return replicaDbPath;
    }
    return baseDbPath;
}

let dbPath = resolveActiveDbPath();
let db = null;
let dbSetupDone = false;
const dbPool = new Map();
const dbSetupPaths = new Set();
const dbContextAls = new AsyncLocalStorage();
let activeTransactions = 0;
const txAls = new AsyncLocalStorage();
let txMutex = Promise.resolve();
let savepointSeq = 0;

const CREATED_BY_TABLES = new Map([
    ['accounts', 'Accounts'],
    ['auditlogs', 'AuditLogs'],
    ['bccountersessions', 'BCCounterSessions'],
    ['bctransactions', 'BCTransactions'],
    ['billpayments', 'BillPayments'],
    ['bills', 'Bills'],
    ['budgets', 'Budgets'],
    ['categories', 'Categories'],
    ['cscapplications', 'CSCApplications'],
    ['customers', 'Customers'],
    ['documents', 'Documents'],
    ['invoices', 'Invoices'],
    ['khataentries', 'KhataEntries'],
    ['pacentries', 'PACEntries'],
    ['parties', 'Parties'],
    ['recurringtransactions', 'RecurringTransactions'],
    ['servicerecords', 'ServiceRecords'],
    ['transactions', 'Transactions'],
    ['uclupdates', 'UCLUpdates'],
    ['universaltxnregistry', 'UniversalTxnRegistry']
]);

function stampCreatedByAfterInsert(d, sqlText, rowid) {
    const actor = getCurrentActor();
    if (!actor || !actor.actorUserId) return;
    const match = String(sqlText || '').match(/^\s*INSERT\s+(?:OR\s+\w+\s+)?INTO\s+["`\[]?([A-Za-z0-9_]+)["`\]]?/i);
    if (!match) return;
    const canonical = CREATED_BY_TABLES.get(match[1].toLowerCase());
    if (!canonical) return;

    let targetRowid = rowid;
    if (!targetRowid) {
        try {
            targetRowid = d.prepare('SELECT last_insert_rowid() AS id').get()?.id;
        } catch (_) {
            targetRowid = null;
        }
    }
    if (!targetRowid) return;

    try {
        d.prepare(
            `UPDATE "${canonical}" SET CreatedByUserID = COALESCE(CreatedByUserID, @uid), CreatedByName = COALESCE(CreatedByName, @uname) WHERE rowid = @rid`
        ).run({
            uid: actor.actorUserId,
            uname: actor.actorName || null,
            rid: targetRowid
        });
    } catch (_) {
        // Legacy/partial test schemas may omit CreatedBy columns — never break the business write
    }
}

const updatedByColCache = new WeakMap();
function tableHasUpdatedByCols(d, canonical) {
    let map = updatedByColCache.get(d);
    if (!map) {
        map = new Map();
        updatedByColCache.set(d, map);
    }
    if (map.has(canonical)) return map.get(canonical);
    let has = false;
    try {
        const cols = d.prepare(`PRAGMA table_info("${canonical}")`).all();
        has = cols.some(c => c.name === 'UpdatedByName') && cols.some(c => c.name === 'UpdatedByUserID');
    } catch (_) { }
    map.set(canonical, has);
    return has;
}

function injectUpdatedByOnUpdate(d, sqlText, params) {
    const actor = getCurrentActor();
    if (!actor || !actor.actorUserId) return { sql: sqlText, params };
    const m = String(sqlText || '').match(/^(\s*UPDATE\s+(?:OR\s+\w+\s+)?["`\[]?([A-Za-z0-9_]+)["`\]]?\s+SET\s+)([\s\S]*)$/i);
    if (!m) return { sql: sqlText, params };
    const canonical = CREATED_BY_TABLES.get(m[2].toLowerCase());
    if (!canonical || canonical === 'AuditLogs') return { sql: sqlText, params };
    if (/UpdatedByName|UpdatedByUserID/i.test(m[3])) return { sql: sqlText, params };
    if (!tableHasUpdatedByCols(d, canonical)) return { sql: sqlText, params };

    return {
        sql: `${m[1]}"UpdatedByUserID" = @__updActorUid, "UpdatedByName" = @__updActorName, ${m[3]}`,
        params: {
            ...(params || {}),
            __updActorUid: actor.actorUserId,
            __updActorName: actor.actorName || null
        }
    };
}

function getActiveTransactions() {
    return activeTransactions;
}

function configureSqliteConnection(conn) {
    conn.pragma('journal_mode = WAL');
    conn.pragma('synchronous = NORMAL');
    conn.pragma('foreign_keys = ON');
    conn.pragma('busy_timeout = 7000');
    conn.pragma('cache_size = -64000');
    conn.pragma('temp_store = MEMORY');
    conn.pragma('mmap_size = 268435456');

    conn.function('GETDATE', () => new Date().toISOString().replace('T', ' ').slice(0, 19));
    conn.function('YEAR', (d) => (!d ? null : new Date(d).getFullYear()));
    conn.function('MONTH', (d) => (!d ? null : new Date(d).getMonth() + 1));
    conn.function('DAY', (d) => (!d ? null : new Date(d).getDate()));
    conn.function('DATEDIFF', (unit, d1, d2) => {
        if (!d1 || !d2) return 0;
        const dt1 = new Date(d1);
        const dt2 = new Date(d2);
        if (isNaN(dt1.getTime()) || isNaN(dt2.getTime())) return 0;
        const u = String(unit || 'day').toLowerCase();
        if (u === 'year' || u === 'yyyy' || u === 'yy') return dt2.getFullYear() - dt1.getFullYear();
        if (u === 'month' || u === 'mm' || u === 'm') {
            return (dt2.getFullYear() - dt1.getFullYear()) * 12 + (dt2.getMonth() - dt1.getMonth());
        }
        const diffMs = dt2.getTime() - dt1.getTime();
        if (u === 'week' || u === 'wk' || u === 'ww') return Math.round(diffMs / (1000 * 60 * 60 * 24 * 7));
        if (u === 'hour' || u === 'hh') return Math.round(diffMs / (1000 * 60 * 60));
        if (u === 'minute' || u === 'mi' || u === 'n') return Math.round(diffMs / (1000 * 60));
        if (u === 'second' || u === 'ss' || u === 's') return Math.round(diffMs / 1000);
        return Math.round(diffMs / (1000 * 60 * 60 * 24));
    });
    conn.function('DATEADD', (unit, n, d) => {
        if (!d) return null;
        const dt = new Date(d);
        if (isNaN(dt.getTime())) return null;
        const num = Number(n) || 0;
        const u = String(unit || 'day').toLowerCase();
        if (u === 'year' || u === 'yyyy' || u === 'yy') dt.setFullYear(dt.getFullYear() + num);
        else if (u === 'month' || u === 'mm' || u === 'm') dt.setMonth(dt.getMonth() + num);
        else if (u === 'week' || u === 'wk' || u === 'ww') dt.setDate(dt.getDate() + num * 7);
        else if (u === 'hour' || u === 'hh') dt.setHours(dt.getHours() + num);
        else if (u === 'minute' || u === 'mi' || u === 'n') dt.setMinutes(dt.getMinutes() + num);
        else if (u === 'second' || u === 'ss' || u === 's') dt.setSeconds(dt.getSeconds() + num);
        else dt.setDate(dt.getDate() + num);
        const y = dt.getFullYear();
        const m = String(dt.getMonth() + 1).padStart(2, '0');
        const day = String(dt.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    });
    conn.function('CONVERT', (type, val) => {
        if (val === null || val === undefined) return null;
        const sType = String(type).toLowerCase();
        if (sType === 'date') return String(val).slice(0, 10);
        return String(val);
    });
    conn.function('VARCHAR', () => 'VARCHAR');
    conn.function('NVARCHAR', () => 'NVARCHAR');
    conn.function('INT', () => 'INT');
    conn.function('FORMAT', (val) => (val === null || val === undefined ? '' : String(val)));
    conn.function('RIGHT', (str, n) => {
        if (str === null || str === undefined || n === null || n === undefined) return '';
        const s = String(str);
        const len = Number(n);
        return len <= 0 ? '' : s.slice(-len);
    });
    conn.function('LEFT', (str, n) => {
        if (str === null || str === undefined || n === null || n === undefined) return '';
        const s = String(str);
        const len = Number(n);
        return len <= 0 ? '' : s.slice(0, len);
    });
    conn.function('LEN', (s) => (s === null || s === undefined ? 0 : String(s).length));
    conn.function('ISNULL', (a, b) => ((a !== null && a !== undefined) ? a : b));
    conn.function('CHARINDEX', (needle, haystack) => {
        if (!needle || !haystack) return 0;
        const idx = String(haystack).indexOf(String(needle));
        return idx >= 0 ? idx + 1 : 0;
    });
    conn.function('TRY_CAST', (val) => {
        if (val === null || val === undefined) return null;
        const n = Number(val);
        return isNaN(n) ? null : n;
    });
}

function getUserDbPath(userId) {
    const uid = Number(userId);
    if (!Number.isInteger(uid) || uid <= 1) return baseDbPath;
    return path.join(path.dirname(baseDbPath), 'users', `user_${uid}.db`);
}

function resolveUserDbPath(user) {
    const mode = readSyncMode();
    if (mode && mode.activeMode === 'SHARED_MASTER' && fs.existsSync(replicaDbPath)) {
        return replicaDbPath;
    }
    if (user && Number(user.UserID) > 1 && String(user.Role || '').toLowerCase() !== 'staff') {
        return getUserDbPath(user.UserID);
    }
    return dbPath;
}

function getActiveCtxStore() {
    const store = dbContextAls.getStore();
    if (!store) return null;
    return typeof store === 'string' ? { path: store, locked: false, userId: null } : store;
}

function runWithDbPath(targetPath, fn, options = {}) {
    if (!targetPath) return fn();
    const resolved = path.resolve(targetPath);
    const cur = getActiveCtxStore();
    if (cur && cur.locked && cur.path !== resolved) {
        throw new Error(`Cross-database access blocked: active DB locked for user ${cur.userId || 'current'}`);
    }
    return dbContextAls.run({
        path: resolved,
        locked: Boolean(options && options.locked),
        userId: (options && options.userId) || (cur && cur.userId) || null
    }, fn);
}

function openConnectionAt(targetPath, options = {}) {
    const skipSetup = Boolean(options && options.skipSetup);
    let conn = dbPool.get(targetPath);
    if (!conn) {
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        conn = new Database(targetPath, { timeout: 7000 });
        configureSqliteConnection(conn);
        dbPool.set(targetPath, conn);
        if (targetPath === dbPath) db = conn;
    }

    if (!skipSetup && !dbSetupPaths.has(targetPath)) {
        try {
            const { setupSQLite } = require('./setup_sqlite');
            setupSQLite(conn);
            dbSetupPaths.add(targetPath);
            if (targetPath === dbPath) dbSetupDone = true;
        } catch (e) {
            console.warn('⚠️ [DB Init] auto-setup notice:', e.message);
        }
    }
    return conn;
}

function getDb(options = {}) {
    const ctx = getActiveCtxStore();
    const targetPath = (ctx && ctx.path) || dbPath;
    return openConnectionAt(targetPath, options);
}

// Machine-wide system tables (AppLicenses) live on the installation DB even when a request is locked to user_N.db.
function getMachineDb(options = {}) {
    return openConnectionAt(dbPath, options);
}

function ensureUserDbInitialized(userId) {
    const uid = Number(userId);
    if (!Number.isInteger(uid) || uid <= 1) return baseDbPath;
    const uPath = getUserDbPath(uid);
    if (dbSetupPaths.has(uPath) && fs.existsSync(uPath)) return uPath;

    const alreadyHadFile = fs.existsSync(uPath);
    const uDb = runWithDbPath(uPath, () => getDb({ skipSetup: true }));
    const { setupSQLite } = require('./setup_sqlite');

    if (!alreadyHadFile) {
        // 1. Create tables/schema without creating a fake admin or touching .admin-login.txt
        setupSQLite(uDb, { schemaOnly: true, skipAdminSeed: true });

        // 2. Mirror user row & any legacy user-scoped data from baseDb (without deleting baseDb rows)
        const baseConn = runWithDbPath(baseDbPath, () => getDb({ skipSetup: true }));
        const userRow = baseConn.prepare('SELECT * FROM "Users" WHERE "UserID" = ? LIMIT 1').get(uid);
        if (userRow) {
            const uCols = uDb.prepare('PRAGMA table_info("Users")').all().map(c => c.name);
            const commonCols = uCols.filter(c => Object.prototype.hasOwnProperty.call(userRow, c));
            if (commonCols.length) {
                const colSql = commonCols.map(c => `"${c}"`).join(', ');
                const valSql = commonCols.map(c => `@${c}`).join(', ');
                uDb.prepare(`INSERT OR IGNORE INTO "Users" (${colSql}) VALUES (${valSql})`).run(userRow);
            }
        }
        const migrateTables = [
            'Categories', 'Accounts', 'Parties', 'Customers', 'Transactions', 'BCTransactions',
            'CSCApplications', 'Invoices', 'Bills', 'BillPayments', 'KhataEntries', 'UCLUpdates',
            'PACEntries', 'ServiceRecords', 'Documents', 'AuditLogs', 'UniversalTxnRegistry',
            'Budgets', 'RecurringTransactions', 'SystemSettings'
        ];
        uDb.pragma('foreign_keys = OFF');
        try {
            uDb.transaction(() => {
                for (const tbl of migrateTables) {
                    try {
                        const targetCols = new Set(uDb.prepare(`PRAGMA table_info("${tbl}")`).all().map(c => c.name));
                        if (!targetCols.has('UserID')) continue;
                        const srcRows = baseConn.prepare(`SELECT * FROM "${tbl}" WHERE "UserID" = ?`).all(uid);
                        if (!srcRows.length) continue;
                        const srcCols = Object.keys(srcRows[0]).filter(c => targetCols.has(c));
                        if (!srcCols.length) continue;
                        const ins = uDb.prepare(
                            `INSERT OR IGNORE INTO "${tbl}" (${srcCols.map(c => `"${c}"`).join(', ')}) VALUES (${srcCols.map(c => `@${c}`).join(', ')})`
                        );
                        for (const r of srcRows) ins.run(r);
                    } catch (_) { }
                }
                // Child InvoiceItems (linked via InvoiceID rather than UserID)
                try {
                    const invItemCols = new Set(uDb.prepare('PRAGMA table_info("InvoiceItems")').all().map(c => c.name));
                    const items = baseConn.prepare('SELECT ii.* FROM "InvoiceItems" ii INNER JOIN "Invoices" inv ON inv."InvoiceID" = ii."InvoiceID" WHERE inv."UserID" = ?').all(uid);
                    if (items.length) {
                        const cols = Object.keys(items[0]).filter(c => invItemCols.has(c));
                        if (cols.length) {
                            const insItem = uDb.prepare(`INSERT OR IGNORE INTO "InvoiceItems" (${cols.map(c => `"${c}"`).join(', ')}) VALUES (${cols.map(c => `@${c}`).join(', ')})`);
                            for (const it of items) insItem.run(it);
                        }
                    }
                } catch (_) { }
            })();
        } finally {
            uDb.pragma('foreign_keys = ON');
        }
    }

    // 3. Complete schema repair + starter seeds scoped to uid (skipping starter admin)
    setupSQLite(uDb, { skipAdminSeed: true, ownerUserId: uid });
    dbSetupPaths.add(uPath);
    return uPath;
}

async function initDatabase(onProgress) {
    const conn = getDb({ skipSetup: true });
    if (!dbSetupDone) {
        try {
            const { setupSQLiteAsync } = require('./setup_sqlite');
            await setupSQLiteAsync(conn, onProgress);
            try { require('./syncSchema').ensureDummyPhoneLock(conn); } catch (_) { }
            dbSetupDone = true;
        } catch (e) {
            console.warn('⚠️ [DB Init] async auto-setup notice:', e.message);
            throw e;
        }
    }
    return conn;
}

// Ensure database is initialized unless caller explicitly defers boot for instant HTTP bind
if (process.env.CMBC_DEFER_DB_INIT !== '1') {
    getDb();
}

// Mock mssql types (supports both property refs like sql.Int and calls like sql.Char(64) / sql.NVarChar(sql.MAX))
function makeSqlType(name) {
    const typeFn = length => ({ name, length });
    typeFn.typeName = name;
    return typeFn;
}

const sql = {
    MAX: -1,
    Int: makeSqlType('Int'),
    BigInt: makeSqlType('BigInt'),
    NVarChar: makeSqlType('NVarChar'),
    VarChar: makeSqlType('VarChar'),
    Char: makeSqlType('Char'),
    Text: makeSqlType('Text'),
    Decimal: makeSqlType('Decimal'),
    Numeric: makeSqlType('Numeric'),
    Bit: makeSqlType('Bit'),
    Date: makeSqlType('Date'),
    DateTime: makeSqlType('DateTime'),
    UniqueIdentifier: makeSqlType('UniqueIdentifier')
};

function normalizeValue(v) {
    if (v === undefined || v === null) return null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (v instanceof Date) {
        if (isNaN(v.getTime())) return null;
        return v.toISOString().replace('T', ' ').slice(0, 19);
    }
    if (typeof v === 'object') {
        if ('value' in v) {
            return normalizeValue(v.value);
        }
        if (Buffer.isBuffer(v)) return v;
        try {
            return JSON.stringify(v);
        } catch (_) {
            return String(v);
        }
    }
    if (typeof v === 'symbol' || typeof v === 'function') return null;
    return v;
}

function normalizeParams(params) {
    if (!params || typeof params !== 'object') return {};
    const norm = {};
    for (const [k, v] of Object.entries(params)) {
        norm[k] = normalizeValue(v);
    }
    return norm;
}

function translateSql(queryStr) {
    let s = String(queryStr || '').trim();

    // 0. Strip SQL Server N'...' Unicode string literal prefix outside quoted strings
    let strippedN = '';
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (ch === "'") {
            strippedN += ch;
            i++;
            while (i < s.length) {
                strippedN += s[i];
                if (s[i] === "'") {
                    if (s[i + 1] === "'") {
                        strippedN += s[i + 1];
                        i++;
                    } else {
                        break;
                    }
                }
                i++;
            }
            continue;
        }
        if ((ch === 'N' || ch === 'n') && s[i + 1] === "'" && (i === 0 || !/[A-Za-z0-9_$]/.test(s[i - 1]))) {
            continue;
        }
        strippedN += ch;
    }
    s = strippedN;

    // 1. Remove dbo prefix
    s = s.replace(/\[dbo\]\.|\bdbo\./gi, '');

    // 2. Remove SQL Server Locking hints: WITH (NOLOCK), WITH (UPDLOCK, HOLDLOCK)
    s = s.replace(/WITH\s*\([^)]+\)/gi, '');

    // 3. ISNULL(a, b) -> IFNULL(a, b)
    s = s.replace(/\bISNULL\(/gi, 'IFNULL(');

    // 4. OUTPUT INSERTED.col -> RETURNING col at end of statement
    const outputRegex = /\bOUTPUT\s+((?:INSERTED\.\*)|(?:\*)|(?:INSERTED\.\w+(?:\s*,\s*INSERTED\.\w+)*))/i;
    const outMatch = s.match(outputRegex);
    if (outMatch) {
        const rawCols = outMatch[1];
        s = s.replace(outputRegex, '');
        const retCols = rawCols.replace(/INSERTED\./gi, '');
        s = s.trim();
        if (s.endsWith(';')) {
            s = s.slice(0, -1).trim() + ` RETURNING ${retCols};`;
        } else {
            s = s + ` RETURNING ${retCols}`;
        }
    }

    // 5. SCOPE_IDENTITY() & @@IDENTITY -> last_insert_rowid()
    s = s.replace(/\bSCOPE_IDENTITY\(\)/gi, 'last_insert_rowid()');
    s = s.replace(/\b@@IDENTITY\b/gi, 'last_insert_rowid()');

    // 6. DATEDIFF & DATEADD unquoted identifier fix: DATEDIFF(day, ...) -> DATEDIFF('day', ...)
    s = s.replace(/\bDATEDIFF\s*\(\s*([A-Za-z]+)\s*,/gi, "DATEDIFF('$1',");
    s = s.replace(/\bDATEADD\s*\(\s*([A-Za-z]+)\s*,/gi, "DATEADD('$1',");

    // 7. TRY_CAST(x AS type) -> CAST(x AS NUMERIC)
    s = s.replace(/\bTRY_CAST\s*\(\s*([\s\S]*?)\s+AS\s+([A-Za-z0-9_]+(?:\s*\([^)]*\))?)\s*\)/gi, (m, expr) => `CAST(${expr} AS NUMERIC)`);

    // 8. VALUES (1),(2)... as tbl(col) -> (SELECT 1 AS col UNION ALL SELECT 2 ...) AS tbl
    s = s.replace(/\(\s*VALUES\s*(\(\s*\d+\s*\)(?:\s*,\s*\(\s*\d+\s*\))*)\s*\)\s*(?:AS\s+)?(\w+)\s*\(\s*(\w+)\s*\)/gi, (m, vals, tbl, col) => {
        const numbers = vals.match(/\d+/g) || [];
        const unionSql = numbers.map(n => `SELECT ${n} AS ${col}`).join(' UNION ALL ');
        return `(${unionSql}) AS ${tbl}`;
    });

    // 8. JSON_VALUE(col, path) -> json_extract(col, path)
    s = s.replace(/\bJSON_VALUE\s*\(/gi, 'json_extract(');

    // 9. CHARINDEX(needle, haystack) -> INSTR(haystack, needle)
    s = s.replace(/\bCHARINDEX\s*\(\s*('[^']+'|[^,]+)\s*,\s*([^)]+)\s*\)/gi, 'INSTR($2, $1)');

    // 10. String functions: SUBSTRING -> SUBSTR, LEN -> LENGTH
    s = s.replace(/\bSUBSTRING\s*\(/gi, 'SUBSTR(');
    s = s.replace(/\bLEN\s*\(/gi, 'LENGTH(');

    // 11. SQL Server Date/Time translations
    s = s.replace(/CONVERT\s*\(\s*VARCHAR\s*\(\s*5\s*\)\s*,\s*GETDATE\s*\(\s*\)\s*,\s*108\s*\)/gi, "strftime('%H:%M', 'now', 'localtime')");
    s = s.replace(/CONVERT\s*\(\s*VARCHAR\s*\(\s*8\s*\)\s*,\s*GETDATE\s*\(\s*\)\s*,\s*108\s*\)/gi, "strftime('%H:%M:%S', 'now', 'localtime')");
    s = s.replace(/CONVERT\s*\(\s*VARCHAR\s*\(\s*10\s*\)\s*,\s*GETDATE\s*\(\s*\)\s*,\s*120\s*\)/gi, "date('now', 'localtime')");
    s = s.replace(/CONVERT\s*\(\s*DATE\s*,\s*GETDATE\s*\(\s*\)\s*\)/gi, "date('now', 'localtime')");
    s = s.replace(/CAST\s*\(\s*GETDATE\s*\(\s*\)\s*AS\s*DATE\s*\)/gi, "date('now', 'localtime')");
    s = s.replace(/CAST\s*\(\s*GETDATE\s*\(\s*\)\s*AS\s*TIME\s*\)/gi, "time('now', 'localtime')");
    // Balanced CAST(... AS DATETIME|TIME|DATE) translation for nested expressions (e.g. CAST(ISNULL(a, CAST(b AS DATETIME)) AS TIME))
    {
        const fnByType = { DATETIME: 'datetime', TIME: 'time', DATE: 'date' };
        let changed = true;
        let guard = 0;
        while (changed && guard++ < 25) {
            changed = false;
            const castRx = /\bCAST\s*\(/gi;
            let m;
            while ((m = castRx.exec(s)) !== null) {
                let depth = 1;
                let i = m.index + m[0].length;
                let inStr = false;
                while (i < s.length && depth > 0) {
                    const ch = s[i];
                    if (inStr) {
                        if (ch === "'") {
                            if (s[i + 1] === "'") i++;
                            else inStr = false;
                        }
                    } else if (ch === "'") {
                        inStr = true;
                    } else if (ch === '(') {
                        depth++;
                    } else if (ch === ')') {
                        depth--;
                        if (depth === 0) break;
                    }
                    i++;
                }
                if (depth === 0) {
                    const inner = s.slice(m.index + m[0].length, i);
                    const asMatch = inner.match(/^([\s\S]+?)\s+AS\s+(DATETIME|TIME|DATE)\s*$/i);
                    if (asMatch) {
                        const fn = fnByType[asMatch[2].toUpperCase()];
                        s = s.slice(0, m.index) + `${fn}(${asMatch[1].trim()})` + s.slice(i + 1);
                        changed = true;
                        break;
                    }
                }
            }
        }
    }
    s = s.replace(/GETDATE\s*\(\s*\)/gi, "datetime('now', 'localtime')");
    s = s.replace(/SYSUTCDATETIME\s*\(\s*\)/gi, "datetime('now')");

    // 12a. Universal subquery SELECT TOP n converter (with balanced parenthesis)
    if (/\bTOP\b/i.test(s)) {
        s = s.replace(/\(\s*SELECT\s+TOP\s+(\d+|\(\d+\))\s+/gi, (m, num) => {
            return `(SELECT /*TOP_${num.replace(/[()]/g, '')}*/ `;
        });
        let tagMatch;
        while ((tagMatch = s.match(/\(SELECT\s+\/\*TOP_(\d+)\*\/\s+/i))) {
            const tagIndex = tagMatch.index;
            const num = tagMatch[1];
            let depth = 1;
            let i = tagIndex + tagMatch[0].length;
            while (i < s.length && depth > 0) {
                if (s[i] === '(') depth++;
                else if (s[i] === ')') depth--;
                if (depth === 0) break;
                i++;
            }
            if (depth === 0) {
                const inner = s.slice(tagIndex + tagMatch[0].length, i);
                const before = s.slice(0, tagIndex);
                const after = s.slice(i + 1);
                const limitClause = /\bLIMIT\s+\d+/i.test(inner) ? '' : ` LIMIT ${num}`;
                s = `${before}(SELECT ${inner}${limitClause})${after}`;
            } else {
                s = s.replace(`/*TOP_${num}*/`, '');
            }
        }
    }

    // 12b. SELECT TOP n ... -> SELECT ... LIMIT n (Single query)
    const topMatch = s.match(/^(\s*SELECT(?:\s+DISTINCT)?)\s+TOP\s+(\d+|\(\d+\))\s+([\s\S]+)$/i);
    if (topMatch && !/\b(?:UNION|EXCEPT)\b/i.test(s)) {
        const sel = topMatch[1];
        const num = topMatch[2].replace(/[()]/g, '');
        let rest = topMatch[3].trim();
        const hadSemi = rest.endsWith(';');
        if (hadSemi) rest = rest.slice(0, -1).trim();
        // If query does not already have a LIMIT
        if (!/\bLIMIT\s+\d+/i.test(rest)) {
            s = `${sel} ${rest} LIMIT ${num}${hadSemi ? ';' : ''}`;
        }
    }

    // 13. OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY -> LIMIT limit OFFSET offset
    s = s.replace(/OFFSET\s+(@?\w+)\s+ROWS\s+FETCH\s+NEXT\s+(@?\w+)\s+ROWS\s+ONLY/gi, 'LIMIT $2 OFFSET $1');
    s = s.replace(/FETCH\s+NEXT\s+(@?\w+)\s+ROWS\s+ONLY/gi, 'LIMIT $1');

    return s;
}

// Stored Procedure Interceptor
async function handleStoredProcedure(execSql, rawParams) {
    const d = getDb();
    const params = normalizeParams(rawParams);

    // 1. sp_UpdateAccountBalance
    if (/sp_UpdateAccountBalance/i.test(execSql)) {
        const accId = params.AccountID || params.id || params.accId;
        if (!accId) return { recordset: [], rowsAffected: [0] };

        const acc = d.prepare('SELECT UserID, OpeningBalance FROM Accounts WHERE AccountID = @id').get({ id: accId });
        if (!acc) return { recordset: [], rowsAffected: [0] };
        const accUid = Number(acc.UserID || 1);
        const opening = Number(acc.OpeningBalance || 0);

        // Ledger
        const ledgerRow = d.prepare(`
            SELECT 
                IFNULL((SELECT SUM(Amount) FROM Transactions WHERE AccountID = @id AND UserID = @uid AND TransType IN ('Income', 'Loan Received', 'Loan Recovery') AND IsDeleted = 0), 0) +
                IFNULL((SELECT SUM(Amount) FROM Transactions WHERE ToAccountID = @id AND UserID = @uid AND TransType = 'Transfer' AND IsDeleted = 0), 0) -
                IFNULL((SELECT SUM(Amount) FROM Transactions WHERE AccountID = @id AND UserID = @uid AND TransType IN ('Expense', 'Loan Given', 'Loan Repay') AND IsDeleted = 0), 0) -
                IFNULL((SELECT SUM(Amount) FROM Transactions WHERE AccountID = @id AND UserID = @uid AND TransType = 'Transfer' AND IsDeleted = 0), 0) AS NetLedger
        `).get({ id: accId, uid: accUid });
        const ledger = Number(ledgerRow?.NetLedger || 0);

        // BC Cash
        const bcCashRow = d.prepare(`
            SELECT 
                IFNULL((SELECT SUM(CASE
                    WHEN ServiceType IN ('Cash Deposit', 'Money Transfer') THEN Amount
                    WHEN ServiceType = 'Cash Withdrawal' THEN -Amount
                    WHEN ServiceType = 'QR Pay' AND QROperation = 'Cash Given to Customer' THEN -Amount
                    WHEN ServiceType = 'QR Pay' AND QROperation = 'Send - Cash Taken from Customer' THEN Amount
                    ELSE 0 END) FROM BCTransactions WHERE CashAccountID = @id AND UserID = @uid AND Status = 'Success'), 0) +
                IFNULL((SELECT SUM(IFNULL(b.CustomerCharge, 0)) FROM BCTransactions b WHERE b.CashAccountID = @id AND b.UserID = @uid AND b.Status = 'Success' AND NOT EXISTS (SELECT 1 FROM KhataEntries k WHERE k.BCID = b.BCID AND k.EntryType = 'Gave')), 0) AS NetBCCash
        `).get({ id: accId, uid: accUid });
        const bcCash = Number(bcCashRow?.NetBCCash || 0);

        // BC Portal
        const bcPortalRow = d.prepare(`
            SELECT 
                IFNULL((SELECT SUM(CASE
                    WHEN ServiceType = 'Cash Withdrawal' THEN Amount
                    WHEN ServiceType = 'QR Pay' AND QROperation IN ('Cash Given to Customer', 'Deposit/Payment') THEN Amount
                    WHEN ServiceType = 'QR Pay' AND QROperation IN ('Send - Cash Taken from Customer', 'Send - Direct Transfer') THEN -Amount
                    WHEN ServiceType IN ('Cash Deposit', 'Money Transfer') THEN -Amount
                    ELSE 0 END) + SUM(IFNULL(CommissionEarned, 0)) FROM BCTransactions WHERE PortalAccountID = @id AND UserID = @uid AND Status = 'Success'), 0) AS NetBCPortal
        `).get({ id: accId, uid: accUid });
        const bcPortal = Number(bcPortalRow?.NetBCPortal || 0);

        const currentBal = Math.round((opening + ledger + bcCash + bcPortal) * 100) / 100;
        d.prepare("UPDATE Accounts SET CurrentBalance = @bal, UpdatedAt = datetime('now', 'localtime') WHERE AccountID = @id").run({ bal: currentBal, id: accId });
        return { recordset: [{ CurrentBalance: currentBal }], rowsAffected: [1] };
    }

    // 2. sp_UpdateCustomerBalance
    if (/sp_UpdateCustomerBalance/i.test(execSql)) {
        const custId = params.CustomerID || params.id || params.custId;
        if (!custId) return { recordset: [], rowsAffected: [0] };

        const cust = d.prepare('SELECT OpeningBalance FROM Customers WHERE CustomerID = @id').get({ id: custId });
        const opening = Number(cust?.OpeningBalance || 0);
        const hasOpeningRow = d.prepare("SELECT COUNT(*) as cnt FROM KhataEntries WHERE CustomerID = @id AND ReferenceNo = 'OPENING-BAL'").get({ id: custId });
        const hasOpening = (hasOpeningRow?.cnt || 0) > 0;

        const balRow = d.prepare(`
            SELECT 
                IFNULL((SELECT SUM(Amount) FROM KhataEntries WHERE CustomerID = @id AND EntryType = 'Gave'), 0) AS TotalGave,
                IFNULL((SELECT SUM(Amount) FROM KhataEntries WHERE CustomerID = @id AND EntryType = 'Got'), 0) AS TotalGot,
                IFNULL((SELECT COUNT(*) FROM KhataEntries WHERE CustomerID = @id), 0) AS TxnCount,
                IFNULL((SELECT SUM(Amount) FROM KhataEntries WHERE CustomerID = @id), 0) AS TotalVol
        `).get({ id: custId });

        const totalGave = Number(balRow?.TotalGave || 0);
        const totalGot = Number(balRow?.TotalGot || 0);
        const bal = Math.round((hasOpening ? (totalGave - totalGot) : (opening + totalGave - totalGot)) * 100) / 100;
        const balType = bal > 0 ? 'ToReceive' : (bal < 0 ? 'ToPay' : 'Settled');

        const custCols = d.prepare('PRAGMA table_info(Customers)').all().map(c => c.name);
        const hasTotalTxn = custCols.includes('TotalTransactions');
        const hasTotalVol = custCols.includes('TotalVolume');

        if (hasTotalTxn && hasTotalVol) {
            d.prepare(`
                UPDATE Customers 
                SET CurrentBalance = @bal, BalanceType = @type, TotalTransactions = @cnt, TotalVolume = @vol, UpdatedAt = datetime('now', 'localtime')
                WHERE CustomerID = @id
            `).run({ bal, type: balType, cnt: balRow?.TxnCount || 0, vol: balRow?.TotalVol || 0, id: custId });
        } else {
            d.prepare(`
                UPDATE Customers 
                SET CurrentBalance = @bal, BalanceType = @type, UpdatedAt = datetime('now', 'localtime')
                WHERE CustomerID = @id
            `).run({ bal, type: balType, id: custId });
        }
        return { recordset: [{ CurrentBalance: bal, BalanceType: balType }], rowsAffected: [1] };
    }

    // 3. sp_UpdatePartyBalance
    if (/sp_UpdatePartyBalance/i.test(execSql)) {
        const pId = params.PartyID || params.id || params.partyId;
        if (!pId) return { recordset: [], rowsAffected: [0] };

        const party = d.prepare('SELECT OpeningBalance FROM Parties WHERE PartyID = @id').get({ id: pId });
        const opening = Number(party?.OpeningBalance || 0);

        const balRow = d.prepare(`
            SELECT 
                IFNULL((SELECT SUM(Amount) FROM Transactions WHERE PartyID = @id AND TransType = 'Loan Given' AND IsDeleted = 0), 0) -
                IFNULL((SELECT SUM(Amount) FROM Transactions WHERE PartyID = @id AND TransType = 'Loan Recovery' AND IsDeleted = 0), 0) -
                IFNULL((SELECT SUM(Amount) FROM Transactions WHERE PartyID = @id AND TransType = 'Loan Received' AND IsDeleted = 0), 0) +
                IFNULL((SELECT SUM(Amount) FROM Transactions WHERE PartyID = @id AND TransType = 'Loan Repay' AND IsDeleted = 0), 0) AS NetBalance
        `).get({ id: pId });

        const bal = Math.round((opening + Number(balRow?.NetBalance || 0)) * 100) / 100;
        d.prepare("UPDATE Parties SET CurrentBalance = @bal, UpdatedAt = datetime('now', 'localtime') WHERE PartyID = @id").run({ bal, id: pId });
        return { recordset: [{ CurrentBalance: bal }], rowsAffected: [1] };
    }

    // 4. sp_RecalculateAllBalances
    if (/sp_RecalculateAllBalances/i.test(execSql)) {
        const accs = d.prepare('SELECT AccountID FROM Accounts').all();
        for (const a of accs) await handleStoredProcedure('EXEC sp_UpdateAccountBalance @id', { id: a.AccountID });
        const custs = d.prepare('SELECT CustomerID FROM Customers').all();
        for (const c of custs) await handleStoredProcedure('EXEC sp_UpdateCustomerBalance @id', { id: c.CustomerID });
        const parties = d.prepare('SELECT PartyID FROM Parties').all();
        for (const p of parties) await handleStoredProcedure('EXEC sp_UpdatePartyBalance @id', { id: p.PartyID });
        return { recordset: [{ Status: 'SUCCESS' }], rowsAffected: [1] };
    }

    // 5. sp_BackupCashManagementDB (Atomic SQLite Online Backup)
    if (/sp_BackupCashManagementDB/i.test(execSql)) {
        const destFolder = params.BackupFolder || params.folder || path.join(__dirname, '..', 'backups');
        if (!fs.existsSync(destFolder)) fs.mkdirSync(destFolder, { recursive: true });
        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        const destFile = path.join(destFolder, `CashManagement_SQLite_${ts}.db`);
        await d.backup(destFile);
        return { recordset: [{ BackupPath: destFile }], rowsAffected: [1] };
    }

    return { recordset: [], rowsAffected: [0] };
}

function runWithWriteMutex(taskFn) {
    let releaseMutex;
    const myLock = new Promise((resolve) => { releaseMutex = resolve; });
    const prevMutex = txMutex;
    txMutex = txMutex.then(() => myLock, () => myLock);
    return prevMutex.then(async () => {
        try {
            return await taskFn();
        } finally {
            releaseMutex();
        }
    });
}

function splitSqlStatements(sqlText) {
    const out = [];
    let cur = '';
    let inSingle = false;
    let inDouble = false;
    let inLineComment = false;
    let inBlockComment = false;
    for (let i = 0; i < sqlText.length; i++) {
        const ch = sqlText[i];
        const next = sqlText[i + 1];
        if (inLineComment) {
            if (ch === '\n') { inLineComment = false; cur += ch; }
            continue;
        }
        if (inBlockComment) {
            if (ch === '*' && next === '/') { inBlockComment = false; i++; }
            continue;
        }
        if (!inSingle && !inDouble) {
            if (ch === '-' && next === '-') { inLineComment = true; i++; continue; }
            if (ch === '/' && next === '*') { inBlockComment = true; i++; continue; }
            if (ch === "'") { inSingle = true; cur += ch; continue; }
            if (ch === '"') { inDouble = true; cur += ch; continue; }
            if (ch === ';') {
                if (cur.trim()) out.push(cur.trim());
                cur = '';
                continue;
            }
        } else if (inSingle) {
            if (ch === "'" && next === "'") { cur += "''"; i++; continue; }
            if (ch === "'") inSingle = false;
        } else if (inDouble) {
            if (ch === '"' && next === '"') { cur += '""'; i++; continue; }
            if (ch === '"') inDouble = false;
        }
        cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
}

function isSelectStatement(stmtSql) {
    if (/\bRETURNING\b/i.test(stmtSql)) return true;
    if (/^\s*(?:SELECT|PRAGMA)\b/i.test(stmtSql)) return true;
    if (/^\s*WITH\b/i.test(stmtSql) && !/^WITH\b[\s\S]*?\b(?:INSERT|UPDATE|DELETE)\b/i.test(stmtSql)) return true;
    return false;
}

async function query(queryStr, rawParams = {}) {
    const s = String(queryStr || '').trim();
    const strippedLead = s.replace(/^(?:\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/))+/, '').trim();
    const isWriteQuery = /^(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|REPLACE|EXEC\s+sp_)/i.test(strippedLead)
        || /^WITH\b[\s\S]*?\b(?:INSERT|UPDATE|DELETE)\b/i.test(strippedLead);

    if (/^EXEC\s+sp_/i.test(strippedLead)) {
        if (!txAls.getStore()) {
            return await runWithWriteMutex(() => handleStoredProcedure(strippedLead, rawParams));
        }
        return await handleStoredProcedure(strippedLead, rawParams);
    }

    const execQueryBody = async () => {
        const d = getDb();
        const cleanSql = translateSql(s);
        const params = normalizeParams(rawParams);

        // Auto-fill missing named parameters with null so better-sqlite3 doesn't complain
        const paramMatches = cleanSql.match(/@([a-zA-Z0-9_]+)/g);
        if (paramMatches) {
            for (const m of paramMatches) {
                const k = m.slice(1);
                if (!(k in params)) params[k] = null;
            }
        }

        try {
            const stmts = splitSqlStatements(cleanSql);

            if (stmts.length > 1) {
                const allRecordsets = [];
                const allRowsAffected = [];
                let lastInsertId = undefined;
                for (let i = 0; i < stmts.length; i++) {
                    let singleSql = stmts[i];
                    const pMatches = singleSql.match(/@([a-zA-Z0-9_]+)/g);
                    let stmtParams = {};
                    if (pMatches) {
                        for (const m of pMatches) {
                            const k = m.slice(1);
                            stmtParams[k] = (k in params) ? params[k] : null;
                        }
                    }
                    const isSel = isSelectStatement(singleSql);
                    const isIns = /^\s*INSERT\b/i.test(singleSql);
                    if (!isSel && /^\s*UPDATE\b/i.test(singleSql)) {
                        const upd = injectUpdatedByOnUpdate(d, singleSql, stmtParams);
                        singleSql = upd.sql;
                        stmtParams = upd.params;
                    }
                    const stmt = d.prepare(singleSql);
                    if (isSel) {
                        const rows = stmt.all(stmtParams);
                        if (isIns && rows.length > 0) {
                            stampCreatedByAfterInsert(d, singleSql, null);
                        }
                        allRecordsets.push(rows);
                        allRowsAffected.push(rows.length);
                    } else {
                        const info = stmt.run(stmtParams);
                        if (isIns && info.changes > 0 && info.lastInsertRowid) {
                            stampCreatedByAfterInsert(d, singleSql, info.lastInsertRowid);
                        }
                        allRowsAffected.push(info.changes);
                        if (info.lastInsertRowid) lastInsertId = info.lastInsertRowid;
                    }
                }
                return {
                    recordset: allRecordsets[0] || [],
                    recordsets: allRecordsets.length ? allRecordsets : [[]],
                    rowsAffected: allRowsAffected.length ? allRowsAffected : [0],
                    ...(lastInsertId !== undefined ? { insertId: lastInsertId } : {})
                };
            }

            const isSelect = isSelectStatement(cleanSql);
            const isInsert = /^\s*INSERT\b/i.test(cleanSql);
            let execSql = cleanSql;
            let execParams = params;
            if (!isSelect && /^\s*UPDATE\b/i.test(cleanSql)) {
                const upd = injectUpdatedByOnUpdate(d, cleanSql, params);
                execSql = upd.sql;
                execParams = upd.params;
            }
            const stmt = d.prepare(execSql);

            if (isSelect) {
                const rows = stmt.all(execParams);
                if (isInsert && rows.length > 0) {
                    stampCreatedByAfterInsert(d, cleanSql, null);
                    const actor = getCurrentActor();
                    if (actor && actor.actorUserId) {
                        for (const r of rows) {
                            if (r && typeof r === 'object') {
                                if (r.CreatedByUserID === undefined || r.CreatedByUserID === null) r.CreatedByUserID = actor.actorUserId;
                                if (r.CreatedByName === undefined || r.CreatedByName === null) r.CreatedByName = actor.actorName || null;
                            }
                        }
                    }
                }
                return {
                    recordset: rows,
                    recordsets: [rows],
                    rowsAffected: [rows.length]
                };
            } else {
                const info = stmt.run(execParams);
                if (isInsert && info.changes > 0 && info.lastInsertRowid) {
                    stampCreatedByAfterInsert(d, cleanSql, info.lastInsertRowid);
                }
                return {
                    recordset: [],
                    recordsets: [[]],
                    rowsAffected: [info.changes],
                    insertId: info.lastInsertRowid
                };
            }
        } catch (err) {
            console.error('❌ SQLite Query Error:', err.message);
            console.error('   SQL:', cleanSql);
            throw err;
        }
    };

    // Prevent standalone writes (including commented / CTE writes) from interleaving with an open transaction
    if (!txAls.getStore() && isWriteQuery) {
        return await runWithWriteMutex(execQueryBody);
    }
    return await execQueryBody();
}

async function withTransaction(callback) {
    const d = getDb();

    // Support nested withTransaction calls inside the same async execution chain via SAVEPOINT
    if (txAls.getStore()) {
        const spName = `sp_${++savepointSeq}`;
        d.exec(`SAVEPOINT ${spName}`);
        try {
            const transQuery = async (queryStr, rawParams = {}) => {
                return await query(queryStr, rawParams);
            };
            const result = await callback(transQuery);
            d.exec(`RELEASE SAVEPOINT ${spName}`);
            return result;
        } catch (err) {
            try { d.exec(`ROLLBACK TO SAVEPOINT ${spName}`); } catch (_) { }
            try { d.exec(`RELEASE SAVEPOINT ${spName}`); } catch (_) { }
            throw err;
        }
    }

    // Serialize top-level SQLite write transactions across concurrent LAN/local requests
    const callerActor = getCurrentActor();
    let releaseMutex;
    const myLock = new Promise((resolve) => { releaseMutex = resolve; });
    const prevMutex = txMutex;
    txMutex = txMutex.then(() => myLock, () => myLock);

    await prevMutex;

    return runWithActor(callerActor, () => txAls.run(true, async () => {
        let txStarted = false;
        activeTransactions++;
        try {
            d.exec('BEGIN IMMEDIATE');
            txStarted = true;
            const transQuery = async (queryStr, rawParams = {}) => {
                return await query(queryStr, rawParams);
            };
            const result = await callback(transQuery);
            d.exec('COMMIT');
            return result;
        } catch (err) {
            if (txStarted) {
                try { d.exec('ROLLBACK'); } catch (_) { }
            }
            throw err;
        } finally {
            activeTransactions = Math.max(0, activeTransactions - 1);
            releaseMutex();
        }
    }));
}

async function isDbAlive() {
    try {
        const res = await query('SELECT 1 AS alive');
        return Boolean(res && res.recordset && res.recordset.length > 0);
    } catch (err) {
        return false;
    }
}

async function closePool() {
    db = null;
    dbSetupDone = false;
    dbSetupPaths.clear();
    const conns = Array.from(dbPool.values());
    dbPool.clear();
    for (const oldDb of conns) {
        if (!oldDb) continue;
        // PASSIVE checkpoint turant return karta hai; TRUNCATE readers ka
        // intezaar kar sakta hai aur mode switch ko latka sakta hai.
        try { oldDb.pragma('wal_checkpoint(PASSIVE)'); } catch (_) { }
        try { oldDb.close(); } catch (_) { }
    }
}

async function getPool() {
    return {
        connected: true,
        request: () => {
            let localParams = {};
            const req = {
                input: (k, typeOrVal, val) => {
                    localParams[k] = (val !== undefined) ? val : typeOrVal;
                    return req;
                },
                query: async (q) => query(q, localParams)
            };
            return req;
        },
        close: async () => closePool()
    };
}

async function getMasterPool() {
    return getPool();
}

async function switchActiveDb(mode, extraMeta = {}) {
    const ctx = getActiveCtxStore();
    if (ctx && ctx.locked) {
        throw new Error(`Database switch blocked: locked to active user ${ctx.userId || ''}`);
    }
    const targetMode = mode === 'SHARED_MASTER' ? 'SHARED_MASTER' : 'OWN_PC';
    return await runWithWriteMutex(async () => {
        await closePool();
        const prev = readSyncMode();
        const next = {
            ...prev,
            ...extraMeta,
            activeMode: targetMode,
            updatedAt: new Date().toISOString()
        };
        fs.mkdirSync(path.dirname(syncModePath), { recursive: true });
        fs.writeFileSync(syncModePath, JSON.stringify(next, null, 2));
        dbPath = resolveActiveDbPath();
        // Gap me koi request purane path par connection khol chuki ho to use
        // band karo, taaki getDb() hamesha naye mode ki DB hi return kare.
        await closePool();
        dbSetupDone = false;
        return getDb();
    });
}

function updateSyncModeMeta(patch = {}) {
    try {
        const prev = readSyncMode();
        const next = {
            ...prev,
            ...patch,
            updatedAt: new Date().toISOString()
        };
        fs.mkdirSync(path.dirname(syncModePath), { recursive: true });
        fs.writeFileSync(syncModePath, JSON.stringify(next, null, 2));
        return next;
    } catch (_) {
        return null;
    }
}

module.exports = {
    getDb,
    getMachineDb,
    initDatabase,
    getActiveTransactions,
    getPool,
    getMasterPool,
    isDbAlive,
    query,
    translateSql,
    withTransaction,
    closePool,
    sql,
    getBaseDbPath: () => baseDbPath,
    getReplicaDbPath: () => replicaDbPath,
    getActiveDbPath: () => {
        const ctx = getActiveCtxStore();
        return (ctx && ctx.path) || dbPath;
    },
    getUserDbPath,
    resolveUserDbPath,
    runWithDbPath,
    ensureUserDbInitialized,
    readSyncMode,
    updateSyncModeMeta,
    switchActiveDb
};
