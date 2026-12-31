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
    { table: 'TxnModules', pk: 'ModuleID', fks: [] },
    { table: 'Categories', pk: 'CategoryID', fks: [] },
    { table: 'Accounts', pk: 'AccountID', fks: [] },
    { table: 'Parties', pk: 'PartyID', fks: [] },
    { table: 'Customers', pk: 'CustomerID', fks: [] },
    { table: 'Budgets', pk: 'BudgetID', fks: [
        { col: 'CategoryID', ref: 'Categories', refPk: 'CategoryID' }
    ] },
    { table: 'RecurringTransactions', pk: 'RecurringID', fks: [
        { col: 'AccountID', ref: 'Accounts', refPk: 'AccountID' },
        { col: 'ToAccountID', ref: 'Accounts', refPk: 'AccountID' },
        { col: 'CategoryID', ref: 'Categories', refPk: 'CategoryID' },
        { col: 'PartyID', ref: 'Parties', refPk: 'PartyID' }
    ] },
    { table: 'BCTransactions', pk: 'BCID', fks: [
        { col: 'CustomerID', ref: 'Customers', refPk: 'CustomerID' },
        { col: 'CashAccountID', ref: 'Accounts', refPk: 'AccountID' },
        { col: 'PortalAccountID', ref: 'Accounts', refPk: 'AccountID' }
    ] },
    { table: 'BCCounterSessions', pk: 'SessionID', fks: [] },
    { table: 'Invoices', pk: 'InvoiceID', fks: [
        { col: 'CustomerID', ref: 'Customers', refPk: 'CustomerID' }
    ] },
    { table: 'InvoiceItems', pk: 'ItemID', fks: [
        { col: 'InvoiceID', ref: 'Invoices', refPk: 'InvoiceID' }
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
    { table: 'CSCServices', pk: 'ServiceID', fks: [] },
    { table: 'CSCApplications', pk: 'AppID', fks: [
        { col: 'CustomerID', ref: 'Customers', refPk: 'CustomerID' },
        { col: 'AccountID', ref: 'Accounts', refPk: 'AccountID' }
    ] },
    { table: 'OnlineRequests', pk: 'LocalID', fks: [
        { col: 'CSCAppID', ref: 'CSCApplications', refPk: 'AppID' }
    ] },
    { table: 'Documents', pk: 'DocumentID', fks: [
        { col: 'CustomerID', ref: 'Customers', refPk: 'CustomerID' }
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
    { table: 'UCLReportRecords', pk: 'ReportID', fks: [] },
    { table: 'AuditLogs', pk: 'LogID', fks: [] },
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

    // Ensure UCLReportRecords exists BEFORE iterating SYNC_TABLES so fresh Agent
    // PCs receive Master's UCL Report rows even before opening the UCL Report page.
    try {
        db.exec(`
            CREATE TABLE IF NOT EXISTS "UCLReportRecords" (
                "ReportID" INTEGER PRIMARY KEY AUTOINCREMENT,
                "enrolment_no" TEXT NOT NULL UNIQUE,
                "slno" INTEGER DEFAULT 0,
                "date_iso" TEXT DEFAULT '',
                "time_str" TEXT DEFAULT '',
                "date_time_key" TEXT DEFAULT '',
                "appointment_id" TEXT DEFAULT '',
                "type" TEXT DEFAULT '',
                "mandatory_bio" TEXT DEFAULT '',
                "is_nri" TEXT DEFAULT '',
                "tin_no" TEXT DEFAULT '',
                "operator_id" TEXT DEFAULT '',
                "introducer" TEXT DEFAULT '',
                "proof" TEXT DEFAULT '',
                "resident_name" TEXT DEFAULT '',
                "status" TEXT DEFAULT '',
                "gst_amount" REAL DEFAULT 0,
                "new_amount" REAL DEFAULT 0,
                "update_amount" REAL DEFAULT 0,
                "total_amount" REAL DEFAULT 0,
                "processing_state" TEXT DEFAULT '',
                "reject_reason" TEXT DEFAULT '',
                "packet_skipped" TEXT DEFAULT '',
                "foreign_resident" TEXT DEFAULT '',
                "source_file" TEXT DEFAULT '',
                "updated_at" TEXT DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_ucl_rep_status ON "UCLReportRecords"("status");
            CREATE INDEX IF NOT EXISTS idx_ucl_rep_date ON "UCLReportRecords"("date_iso");
            CREATE INDEX IF NOT EXISTS idx_ucl_rep_operator ON "UCLReportRecords"("operator_id");
            CREATE TABLE IF NOT EXISTS "UCLReportImportLogs" (
                "LogID" INTEGER PRIMARY KEY AUTOINCREMENT,
                "file_name" TEXT DEFAULT '',
                "added_count" INTEGER DEFAULT 0,
                "updated_count" INTEGER DEFAULT 0,
                "skipped_count" INTEGER DEFAULT 0,
                "imported_at" TEXT DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS "OnlineRequests" (
                "LocalID" INTEGER PRIMARY KEY AUTOINCREMENT,
                "CloudReqID" TEXT UNIQUE NOT NULL,
                "ReqCode" TEXT NOT NULL,
                "TokenNo" INTEGER NOT NULL DEFAULT 0,
                "TokenDate" TEXT DEFAULT '',
                "ShopHWID" TEXT NOT NULL,
                "ServiceName" TEXT NOT NULL,
                "ServicesJson" TEXT DEFAULT '[]',
                "CustomerName" TEXT NOT NULL,
                "CustomerPhone" TEXT NOT NULL,
                "Notes" TEXT DEFAULT '',
                "Status" TEXT NOT NULL DEFAULT 'New',
                "ShopNote" TEXT DEFAULT '',
                "MessagesJson" TEXT DEFAULT '[]',
                "IsRead" INTEGER NOT NULL DEFAULT 0,
                "CSCAppID" INTEGER,
                "CreatedAt" TEXT NOT NULL,
                "UpdatedAt" TEXT NOT NULL,
                "SavedAt" TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_onlreq_status ON "OnlineRequests"("Status", "CreatedAt" DESC);
        `);
        try { db.exec(`ALTER TABLE "OnlineRequests" ADD COLUMN "MessagesJson" TEXT DEFAULT '[]'`); } catch (_) { }
        try { db.exec(`ALTER TABLE "OnlineRequests" ADD COLUMN "TokenNo" INTEGER NOT NULL DEFAULT 0`); } catch (_) { }
        try { db.exec(`ALTER TABLE "OnlineRequests" ADD COLUMN "TokenDate" TEXT DEFAULT ''`); } catch (_) { }
        try { db.exec(`ALTER TABLE "OnlineRequests" ADD COLUMN "ServicesJson" TEXT DEFAULT '[]'`); } catch (_) { }
        db.exec(`
            CREATE TABLE IF NOT EXISTS "PortalSearchStats" (
                "StatID" INTEGER PRIMARY KEY AUTOINCREMENT,
                "ReqID" TEXT NOT NULL,
                "EventDate" TEXT NOT NULL,
                "EventAt" TEXT NOT NULL,
                "Matched" INTEGER NOT NULL DEFAULT 0,
                "RepliedOk" INTEGER NOT NULL DEFAULT 0,
                UNIQUE("ReqID", "EventDate")
            );
            CREATE INDEX IF NOT EXISTS idx_pss_date ON "PortalSearchStats"("EventDate");
        `);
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

    ensureDummyPhoneLock(db);
}

// Permanent database-level lock: dummy numbers (e.g. 9400000000, 9999999999, 1234567890)
// are silently stripped to NULL in Customers so transactions/customers save smoothly
// without ever poisoning Customers or causing wrong auto-matching.
function ensureDummyPhoneLock(db) {
    if (!db) return;
    try {
        const hasCustomers = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='Customers'").get();
        if (!hasCustomers) return;
        const digitExpr = (col) => `substr(replace(replace(replace(replace(replace(replace(${col},' ',''),'-',''),'+',''),'.',''),'(',''),')',''), -10)`;
        const dummyListSql = [
            '0000000000','1111111111','2222222222','3333333333','4444444444',
            '5555555555','6666666666','7777777777','8888888888','9999999999',
            '1234567890','0123456789','9876543210','0987654321','6789012345',
            '7890123456','8901234567','9012345678','9123456789','9123456780',
            '9876543211','9876543212','9876543200','9876500000','9876598765',
            '9988776655','8877665544','7766554433','6655443322','9998887776',
            '9999888877','9988998899','9899989998',
            '9999900000','8888800000','7777700000','6666600000','9999988888',
            '8888899999','7777788888','6666699999','9000090000','9800098000',
            '9400000000','9400000001','9400000002','9000000000','9000000001',
            '9100000000','9200000000','9300000000','9500000000','9600000000',
            '9700000000','9800000000','9900000000','8000000000','7000000000',
            '6000000000','9999999990','9999999991','9999999998',
            '9090909090','9898989898','8080808080','7070707070','6060606060',
            '9191919191','9292929292','9393939393','9494949494','9595959595',
            '9696969696','9797979797','8989898989','7878787878','6969696969',
            '1212121212','1010101010'
        ].map(s => `'${s}'`).join(',');
        const dummyCond = (col) => {
            const d = digitExpr(col);
            return `(
                ${d} IN (${dummyListSql})
                OR ${d} LIKE '94000000%'
                OR ${d} LIKE '99999999%'
                OR ${d} LIKE '90000000%'
                OR ${d} LIKE '80000000%'
                OR ${d} LIKE '70000000%'
                OR ${d} LIKE '60000000%'
                OR ${d} LIKE '98765432%'
                OR ${d} GLOB '0*' AND replace(${d},'0','') = ''
                OR ${d} GLOB '[0-5][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'
                OR ${d} GLOB '*000000' OR ${d} GLOB '*111111' OR ${d} GLOB '*222222'
                OR ${d} GLOB '*333333' OR ${d} GLOB '*444444' OR ${d} GLOB '*555555'
                OR ${d} GLOB '*666666' OR ${d} GLOB '*777777' OR ${d} GLOB '*888888'
                OR ${d} GLOB '*999999'
                OR ${d} GLOB '*0000000*' OR ${d} GLOB '*1111111*' OR ${d} GLOB '*2222222*'
                OR ${d} GLOB '*3333333*' OR ${d} GLOB '*4444444*' OR ${d} GLOB '*5555555*'
                OR ${d} GLOB '*6666666*' OR ${d} GLOB '*7777777*' OR ${d} GLOB '*8888888*'
                OR ${d} GLOB '*9999999*'
                OR (length(${d}) = 10 AND substr(${d},1,2) = substr(${d},3,2) AND substr(${d},1,2) = substr(${d},5,2) AND substr(${d},1,2) = substr(${d},7,2) AND substr(${d},1,2) = substr(${d},9,2))
                OR (length(${d}) = 10 AND substr(${d},1,1) = substr(${d},2,1) AND substr(${d},1,1) = substr(${d},3,1) AND substr(${d},1,1) = substr(${d},4,1) AND substr(${d},1,1) = substr(${d},5,1) AND substr(${d},6,1) = substr(${d},7,1) AND substr(${d},6,1) = substr(${d},8,1) AND substr(${d},6,1) = substr(${d},9,1) AND substr(${d},6,1) = substr(${d},10,1))
            )`;
        };

        // 1. Clean any existing dummy phones & install permanent triggers across Customers + transaction/slip tables
        const targets = [
            { table: 'Customers', pk: 'CustomerID', col: 'Phone', insTrig: 'trg_clean_dummy_phone_ins', updTrig: 'trg_clean_dummy_phone_upd' },
            { table: 'BCTransactions', pk: 'BCID', col: 'CustomerPhone', insTrig: 'trg_clean_dummy_bc_phone_ins', updTrig: 'trg_clean_dummy_bc_phone_upd' },
            { table: 'CSCApplications', pk: 'AppID', col: 'CustomerPhone', insTrig: 'trg_clean_dummy_csc_phone_ins', updTrig: 'trg_clean_dummy_csc_phone_upd' },
            { table: 'UCLUpdates', pk: 'UCLID', col: 'CustomerPhone', insTrig: 'trg_clean_dummy_ucl_phone_ins', updTrig: 'trg_clean_dummy_ucl_phone_upd' },
            { table: 'BillPayments', pk: 'PaymentID', col: 'CustomerPhone', insTrig: 'trg_clean_dummy_bp_phone_ins', updTrig: 'trg_clean_dummy_bp_phone_upd' }
        ];
        for (const t of targets) {
            try {
                const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t.table);
                if (!exists) continue;
                const hasCol = db.prepare(`PRAGMA table_info("${t.table}")`).all().some(c => c.name === t.col);
                if (!hasCol) continue;
                db.exec(`UPDATE "${t.table}" SET "${t.col}" = NULL WHERE "${t.col}" IS NOT NULL AND "${t.col}" <> '' AND ${dummyCond(`"${t.col}"`)};`);
                db.exec(`
                    DROP TRIGGER IF EXISTS "${t.insTrig}";
                    CREATE TRIGGER "${t.insTrig}"
                    AFTER INSERT ON "${t.table}"
                    WHEN NEW."${t.col}" IS NOT NULL AND NEW."${t.col}" <> '' AND ${dummyCond(`NEW."${t.col}"`)}
                    BEGIN
                        UPDATE "${t.table}" SET "${t.col}" = NULL WHERE "${t.pk}" = NEW."${t.pk}";
                    END;

                    DROP TRIGGER IF EXISTS "${t.updTrig}";
                    CREATE TRIGGER "${t.updTrig}"
                    AFTER UPDATE OF "${t.col}" ON "${t.table}"
                    WHEN NEW."${t.col}" IS NOT NULL AND NEW."${t.col}" <> '' AND ${dummyCond(`NEW."${t.col}"`)}
                    BEGIN
                        UPDATE "${t.table}" SET "${t.col}" = NULL WHERE "${t.pk}" = NEW."${t.pk}";
                    END;
                `);
            } catch (_) { }
        }
    } catch (_) { }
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
    ensureDummyPhoneLock,
    getSyncConfigSync,
    invalidateSyncConfigCache
};
