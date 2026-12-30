/**
 * database/syncSchema.js
 * ---------------------------------------------------------------------------
 * Opt-in Multi-PC LAN Sync Schema & Config Helpers
 * - Default state: SyncEnabled = 0, SyncRole = 'STANDALONE'
 *   (Single-user PCs run 100% unchanged with zero overhead)
 * - Adds SyncUUID, AgentCode, SyncStatus, UpdatedAt to synced tables
 * - Auto-assigns SyncUUID via AFTER INSERT trigger for every new row
 * ---------------------------------------------------------------------------
 */

const crypto = require('crypto');

const SYNC_TABLES = [
    { table: 'Categories', pk: 'CategoryID', fks: [] },
    { table: 'Accounts', pk: 'AccountID', fks: [] },
    { table: 'Parties', pk: 'PartyID', fks: [] },
    { table: 'Customers', pk: 'CustomerID', fks: [] },
    { table: 'BCTransactions', pk: 'BCID', fks: [
        { col: 'CustomerID', ref: 'Customers', refPk: 'CustomerID' },
        { col: 'CashAccountID', ref: 'Accounts', refPk: 'AccountID' },
        { col: 'PortalAccountID', ref: 'Accounts', refPk: 'AccountID' }
    ] },
    { table: 'Invoices', pk: 'InvoiceID', fks: [
        { col: 'CustomerID', ref: 'Customers', refPk: 'CustomerID' }
    ] },
    { table: 'Bills', pk: 'BillID', fks: [
        { col: 'PartyID', ref: 'Parties', refPk: 'PartyID' },
        { col: 'AccountID', ref: 'Accounts', refPk: 'AccountID' },
        { col: 'CategoryID', ref: 'Categories', refPk: 'CategoryID' }
    ] },
    { table: 'BillPayments', pk: 'PaymentID', fks: [
        { col: 'CustomerID', ref: 'Customers', refPk: 'CustomerID' },
        { col: 'WalletAccountID', ref: 'Accounts', refPk: 'AccountID' },
        { col: 'CashAccountID', ref: 'Accounts', refPk: 'AccountID' }
    ] },
    { table: 'ServiceRecords', pk: 'RecordID', fks: [
        { col: 'CustomerID', ref: 'Customers', refPk: 'CustomerID' },
        { col: 'AccountID', ref: 'Accounts', refPk: 'AccountID' },
        { col: 'CashAccountID', ref: 'Accounts', refPk: 'AccountID' }
    ] },
    { table: 'CSCApplications', pk: 'AppID', fks: [
        { col: 'CustomerID', ref: 'Customers', refPk: 'CustomerID' },
        { col: 'AccountID', ref: 'Accounts', refPk: 'AccountID' }
    ] },
    { table: 'UCLUpdates', pk: 'UCLID', fks: [
        { col: 'CustomerID', ref: 'Customers', refPk: 'CustomerID' },
        { col: 'AccountID', ref: 'Accounts', refPk: 'AccountID' }
    ] },
    { table: 'KhataEntries', pk: 'KhataID', fks: [
        { col: 'CustomerID', ref: 'Customers', refPk: 'CustomerID' },
        { col: 'AccountID', ref: 'Accounts', refPk: 'AccountID' },
        { col: 'BCID', ref: 'BCTransactions', refPk: 'BCID' },
        { col: 'CSCAppID', ref: 'CSCApplications', refPk: 'AppID' },
        { col: 'InvoiceID', ref: 'Invoices', refPk: 'InvoiceID' },
        { col: 'PaymentID', ref: 'BillPayments', refPk: 'PaymentID' }
    ] },
    { table: 'Transactions', pk: 'TransactionID', fks: [
        { col: 'AccountID', ref: 'Accounts', refPk: 'AccountID' },
        { col: 'ToAccountID', ref: 'Accounts', refPk: 'AccountID' },
        { col: 'CategoryID', ref: 'Categories', refPk: 'CategoryID' },
        { col: 'CustomerID', ref: 'Customers', refPk: 'CustomerID' },
        { col: 'PartyID', ref: 'Parties', refPk: 'PartyID' }
    ] },
    { table: 'PACEntries', pk: 'PACID', fks: [] },
    { table: 'UniversalTxnRegistry', pk: 'GlobalSerialNo', fks: [] }
];

const UUID_SQL_EXPR = "lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)),2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(6)))";

let cachedConfig = null;

function ensureSyncSchema(db) {
    if (!db) return;

    db.exec(`
        CREATE TABLE IF NOT EXISTS "LanSyncConfig" (
            "ConfigID" INTEGER PRIMARY KEY CHECK ("ConfigID" = 1),
            "SyncEnabled" INTEGER NOT NULL DEFAULT 0,
            "SyncRole" TEXT NOT NULL DEFAULT 'STANDALONE',
            "AgentCode" TEXT DEFAULT '',
            "MasterUrl" TEXT DEFAULT '',
            "MasterPcName" TEXT DEFAULT '',
            "SyncKey" TEXT DEFAULT '',
            "SyncUserId" INTEGER NOT NULL DEFAULT 1,
            "LastSyncAt" TEXT DEFAULT NULL,
            "LastPushAt" TEXT DEFAULT NULL,
            "LastPeerStatus" TEXT DEFAULT '',
            "LastSyncSummary" TEXT DEFAULT '',
            "LanUpdateEnabled" INTEGER NOT NULL DEFAULT 1,
            "UpdatedAt" TEXT DEFAULT (datetime('now', 'localtime'))
        );
    `);

    try {
        const cfgCols = db.prepare('PRAGMA table_info("LanSyncConfig")').all().map(c => c.name.toLowerCase());
        if (!cfgCols.includes('syncuserid')) {
            db.exec('ALTER TABLE "LanSyncConfig" ADD COLUMN "SyncUserId" INTEGER NOT NULL DEFAULT 1');
        }
        if (!cfgCols.includes('lastpushat')) {
            db.exec('ALTER TABLE "LanSyncConfig" ADD COLUMN "LastPushAt" TEXT DEFAULT NULL');
        }
        if (!cfgCols.includes('lanupdateenabled')) {
            db.exec('ALTER TABLE "LanSyncConfig" ADD COLUMN "LanUpdateEnabled" INTEGER NOT NULL DEFAULT 1');
        }
        if (!cfgCols.includes('masterpcname')) {
            db.exec('ALTER TABLE "LanSyncConfig" ADD COLUMN "MasterPcName" TEXT DEFAULT \'\'');
        }
    } catch (_) { }

    db.exec(`
        INSERT OR IGNORE INTO "LanSyncConfig" ("ConfigID", "SyncEnabled", "SyncRole", "SyncUserId")
        VALUES (1, 0, 'STANDALONE', 1);
        CREATE TABLE IF NOT EXISTS "LanSyncPeers" (
            "PeerKey" TEXT PRIMARY KEY,
            "AgentCode" TEXT DEFAULT '',
            "Username" TEXT DEFAULT '',
            "PcName" TEXT DEFAULT '',
            "LastIp" TEXT DEFAULT '',
            "EntryCount" INTEGER DEFAULT 0,
            "LastSyncAt" TEXT DEFAULT NULL,
            "UpdatedAt" TEXT DEFAULT (datetime('now', 'localtime'))
        );
        CREATE TABLE IF NOT EXISTS "SyncTombstones" (
            "TombstoneID" INTEGER PRIMARY KEY AUTOINCREMENT,
            "TableName" TEXT NOT NULL,
            "SyncUUID" TEXT NOT NULL,
            "UserID" INTEGER,
            "AgentCode" TEXT,
            "DeletedAt" TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            "SyncedAt" TEXT DEFAULT NULL,
            UNIQUE ("TableName", "SyncUUID")
        );
        CREATE INDEX IF NOT EXISTS "idx_SyncTombstones_deleted" ON "SyncTombstones" ("DeletedAt");
        CREATE TABLE IF NOT EXISTS "SyncApplyGuard" (
            "GuardID" INTEGER PRIMARY KEY CHECK ("GuardID" = 1),
            "Suppress" INTEGER NOT NULL DEFAULT 0
        );
        INSERT OR IGNORE INTO "SyncApplyGuard" ("GuardID", "Suppress") VALUES (1, 0);
    `);

    // Cleanup: the local serial registry is never synced, so it must not carry
    // dirty-tracking triggers (older intermediate builds may have created them).
    try {
        db.exec('DROP TRIGGER IF EXISTS "trg_dirty_UniversalTxnRegistry_ins"');
        db.exec('DROP TRIGGER IF EXISTS "trg_dirty_UniversalTxnRegistry_upd"');
    } catch (_) { }

    const existingTables = new Set(
        db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name)
    );
    let registrySerialColumnAdded = false;

    for (const def of SYNC_TABLES) {
        const tbl = def.table;
        if (!existingTables.has(tbl)) continue;

        const cols = db.prepare(`PRAGMA table_info("${tbl}")`).all().map(c => c.name.toLowerCase());

        if (!cols.includes('syncuuid')) {
            try { db.exec(`ALTER TABLE "${tbl}" ADD COLUMN "SyncUUID" TEXT`); } catch (_) { }
        }
        if (!cols.includes('agentcode')) {
            try { db.exec(`ALTER TABLE "${tbl}" ADD COLUMN "AgentCode" TEXT`); } catch (_) { }
        }
        if (!cols.includes('syncstatus')) {
            try { db.exec(`ALTER TABLE "${tbl}" ADD COLUMN "SyncStatus" TEXT DEFAULT 'SYNCED'`); } catch (_) { }
        }
        if (!cols.includes('updatedat')) {
            try { db.exec(`ALTER TABLE "${tbl}" ADD COLUMN "UpdatedAt" TEXT`); } catch (_) { }
        }
        if (tbl === 'UniversalTxnRegistry' && !cols.includes('masterglobalserialno')) {
            db.exec(`ALTER TABLE "${tbl}" ADD COLUMN "MasterGlobalSerialNo" INTEGER`);
            registrySerialColumnAdded = true;
        }
        if (!cols.includes('syncdirty')) {
            try { db.exec(`ALTER TABLE "${tbl}" ADD COLUMN "SyncDirty" INTEGER NOT NULL DEFAULT 1`); } catch (_) { }
        }

        // Backfill missing SyncUUID & UpdatedAt on existing rows
        try {
            const missing = db.prepare(`SELECT "${def.pk}" AS id FROM "${tbl}" WHERE "SyncUUID" IS NULL OR "SyncUUID" = ''`).all();
            if (missing.length > 0) {
                const upd = db.prepare(`UPDATE "${tbl}" SET "SyncUUID" = ?, "UpdatedAt" = COALESCE("UpdatedAt", datetime('now', 'localtime')) WHERE "${def.pk}" = ?`);
                const runBatch = db.transaction((rows) => {
                    for (const r of rows) {
                        upd.run(crypto.randomUUID(), r.id);
                    }
                });
                runBatch(missing);
            }
        } catch (_) { }

        try {
            db.exec(`CREATE INDEX IF NOT EXISTS "idx_${tbl}_syncuuid" ON "${tbl}" ("SyncUUID")`);
        } catch (_) { }
        try {
            db.exec(`CREATE INDEX IF NOT EXISTS "idx_${tbl}_updatedat" ON "${tbl}" ("UpdatedAt")`);
        } catch (_) { }

        // Auto-assign SyncUUID on every future INSERT when caller omits SyncUUID
        try {
            db.exec(`
                CREATE TRIGGER IF NOT EXISTS "trg_syncuuid_${tbl}"
                AFTER INSERT ON "${tbl}"
                WHEN NEW."SyncUUID" IS NULL OR NEW."SyncUUID" = ''
                BEGIN
                    UPDATE "${tbl}"
                    SET "SyncUUID" = ${UUID_SQL_EXPR},
                        "UpdatedAt" = COALESCE(NEW."UpdatedAt", datetime('now', 'localtime'))
                    WHERE "${def.pk}" = NEW."${def.pk}";
                END;
            `);
        } catch (_) { }

        // Mark the row dirty on every local INSERT/UPDATE so the Agent can push
        // it without relying on wall-clock comparison (clock-skew safe).
        // The SyncApplyGuard suppresses these while incoming peer rows are applied.
        if (def.table !== 'UniversalTxnRegistry') try {
            db.exec(`
                CREATE TRIGGER IF NOT EXISTS "trg_dirty_${tbl}_ins"
                AFTER INSERT ON "${tbl}"
                WHEN (SELECT "Suppress" FROM "SyncApplyGuard" WHERE "GuardID" = 1) = 0
                BEGIN
                    UPDATE "${tbl}" SET "SyncDirty" = 1 WHERE "${def.pk}" = NEW."${def.pk}";
                END;
            `);
            db.exec(`
                CREATE TRIGGER IF NOT EXISTS "trg_dirty_${tbl}_upd"
                AFTER UPDATE ON "${tbl}"
                WHEN NEW."SyncDirty" IS NOT 1
                 AND (SELECT "Suppress" FROM "SyncApplyGuard" WHERE "GuardID" = 1) = 0
                BEGIN
                    UPDATE "${tbl}" SET "SyncDirty" = 1 WHERE "${def.pk}" = NEW."${def.pk}";
                END;
            `);
        } catch (_) { }

        // Record a tombstone on every hard DELETE so the deletion can be replayed
        // on the other PC. SyncApplyGuard prevents echo tombstones while the sync
        // engine itself is applying an incoming deletion.
        // The global registry is allocated locally on each PC, so it is excluded.
        if (def.table !== 'UniversalTxnRegistry') {
            try {
                const oldUserExpr = cols.includes('userid') ? 'OLD."UserID"' : 'NULL';
                const oldAgentExpr = cols.includes('agentcode') ? 'OLD."AgentCode"' : 'NULL';
                db.exec(`
                    CREATE TRIGGER IF NOT EXISTS "trg_tombstone_${tbl}"
                    AFTER DELETE ON "${tbl}"
                    WHEN OLD."SyncUUID" IS NOT NULL AND OLD."SyncUUID" <> ''
                     AND (SELECT "Suppress" FROM "SyncApplyGuard" WHERE "GuardID" = 1) = 0
                    BEGIN
                        INSERT INTO "SyncTombstones" ("TableName", "SyncUUID", "UserID", "AgentCode", "DeletedAt")
                        VALUES ('${tbl}', OLD."SyncUUID", ${oldUserExpr}, ${oldAgentExpr}, datetime('now', 'localtime'))
                        ON CONFLICT("TableName", "SyncUUID") DO UPDATE SET
                            "DeletedAt" = excluded."DeletedAt",
                            "UserID" = excluded."UserID",
                            "AgentCode" = excluded."AgentCode",
                            "SyncedAt" = NULL;
                    END;
                `);
            } catch (_) { }
        }
    }

    if (registrySerialColumnAdded) {
        db.prepare(`UPDATE "LanSyncConfig" SET "LastSyncAt" = NULL WHERE "SyncRole" = 'AGENT'`).run();
    }
}

function getSyncConfigSync(db) {
    if (cachedConfig) return cachedConfig;
    try {
        const row = db.prepare('SELECT * FROM "LanSyncConfig" WHERE "ConfigID" = 1').get();
        if (row) {
            cachedConfig = {
                syncEnabled: Number(row.SyncEnabled) === 1,
                syncRole: String(row.SyncRole || 'STANDALONE').toUpperCase(),
                agentCode: String(row.AgentCode || '').trim(),
                masterUrl: String(row.MasterUrl || '').trim().replace(/\/+$/, ''),
                masterPcName: String(row.MasterPcName || '').trim(),
                syncKey: String(row.SyncKey || '').trim(),
                syncUserId: Number(row.SyncUserId || 1),
                lastSyncAt: row.LastSyncAt || null,
                lastPushAt: row.LastPushAt || null,
                lastPeerStatus: row.LastPeerStatus || '',
                lastSyncSummary: row.LastSyncSummary || '',
                lanUpdateEnabled: row.LanUpdateEnabled === undefined ? true : Number(row.LanUpdateEnabled) === 1
            };
            return cachedConfig;
        }
    } catch (_) { }
    return {
        syncEnabled: false,
        syncRole: 'STANDALONE',
        agentCode: '',
        masterUrl: '',
        masterPcName: '',
        syncKey: '',
        syncUserId: 1,
        lastSyncAt: null,
        lastPushAt: null,
        lastPeerStatus: '',
        lastSyncSummary: '',
        lanUpdateEnabled: true
    };
}

function invalidateSyncConfigCache() {
    cachedConfig = null;
}

module.exports = {
    SYNC_TABLES,
    ensureSyncSchema,
    getSyncConfigSync,
    invalidateSyncConfigCache
};
