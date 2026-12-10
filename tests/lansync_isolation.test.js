const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmbc-lansync-test-'));
process.env.CMBC_DB_PATH = path.join(tmpDir, 'test_lansync.db');
process.env.CMBC_DEFER_DB_INIT = '1';

const { getDb, query, initDatabase, closePool, getBaseDbPath, getReplicaDbPath, getActiveDbPath, switchActiveDb, readSyncMode, getUserDbPath, resolveUserDbPath, runWithDbPath, ensureUserDbInitialized } = require('../database/db');
const { runWithActor } = require('../utils/requestContext');
const { getSyncConfigSync } = require('../database/syncSchema');
const { ensureSyncSchema } = require('../database/syncSchema');
const { repairAgentCrossUserAccountLinks, recalculateBalancesAfterSync, syncAndRefreshSn, processMasterExchange, runAgentSyncCycle } = require('../utils/lanSync');
const { ensureSyncSchema: ensureSync, invalidateSyncConfigCache } = require('../database/syncSchema');
const { lookupBySN } = require('../database/globalTxnRegistry');
const { runConsistencyPass } = require('../utils/consistencyEngine');

test('LAN sync cross-user AccountID repair & consistency engine keep balances isolated and accurate', async (t) => {
    await initDatabase();
    const db = getDb();
    ensureSyncSchema(db);

    t.after(async () => {
        await closePool();
    });

    // Create Agent user (UserID 2) with its own Cash & Bank accounts
    db.prepare(`
        INSERT INTO Users (UserID, Username, PasswordHash, ShopName, Role, IsActive)
        VALUES (2, 'ag1', 'hash', 'Agent Shop', 'User', 1)
    `).run();

    const u2Cash = db.prepare(`
        INSERT INTO Accounts (UserID, AccountName, AccountType, OpeningBalance, CurrentBalance, IsActive)
        VALUES (2, 'PHYSICAL CASH', 'Cash', 5000, 5000, 1)
    `).run().lastInsertRowid;

    const u2Bank = db.prepare(`
        INSERT INTO Accounts (UserID, AccountName, AccountType, OpeningBalance, CurrentBalance, IsActive)
        VALUES (2, 'APNA BANK', 'Bank', 10000, 10000, 1)
    `).run().lastInsertRowid;

    // Simulate legacy broken sync row for UserID 2 pointing to UserID 1's AccountID = 1
    db.prepare(`
        INSERT INTO BCTransactions (UserID, ServiceType, CustomerName, Amount, CustomerCharge, CommissionEarned, CashAccountID, PortalAccountID, Status)
        VALUES (2, 'Cash Withdrawal', 'Test Cust', 1000, 10, 2, 1, ?, 'Success')
    `).run(u2Bank);

    // Also insert a KhataEntry with NULL SourceModule/SourceID
    const custId = db.prepare(`
        INSERT INTO Customers (UserID, CustomerName, Phone, OpeningBalance, CurrentBalance, IsActive)
        VALUES (2, 'Test Cust', '9999999999', 0, 0, 1)
    `).run().lastInsertRowid;

    const khataId = db.prepare(`
        INSERT INTO KhataEntries (UserID, CustomerID, EntryType, Amount, Description)
        VALUES (2, ?, 'Gave', 250, 'Udhaar')
    `).run(custId).lastInsertRowid;

    // Run repair + balance recalculation + consistency pass
    const fixedLinks = repairAgentCrossUserAccountLinks(db, 2);
    assert.equal(fixedLinks, 1);

    recalculateBalancesAfterSync(db, null, 0, true);
    const passRes = runConsistencyPass();
    assert.equal(passRes.ok, true);

    const cashAcc = db.prepare('SELECT CurrentBalance FROM Accounts WHERE AccountID = ?').get(u2Cash);
    const bankAcc = db.prepare('SELECT CurrentBalance FROM Accounts WHERE AccountID = ?').get(u2Bank);
    const cust = db.prepare('SELECT CurrentBalance FROM Customers WHERE CustomerID = ?').get(custId);
    const khata = db.prepare('SELECT SourceModule, SourceID FROM KhataEntries WHERE KhataID = ?').get(khataId);

    // Cash: 5000 - 1000 + 10 = 4010; Bank: 10000 + 1000 + 2 = 11002
    assert.equal(cashAcc.CurrentBalance, 4010);
    assert.equal(bankAcc.CurrentBalance, 11002);
    assert.equal(cust.CurrentBalance, 250);
    assert.equal(khata.SourceModule, 'Khata');
    assert.equal(khata.SourceID, khataId);
});

test('2-DB mode switching isolates Own PC (cash_management.db) from Shared Master (master_replica.db)', async (t) => {
    t.after(async () => {
        await closePool();
    });
    fs.mkdirSync(tmpDir, { recursive: true });
    await initDatabase();
    const ownDb = getDb();
    ownDb.prepare(`INSERT INTO Customers (UserID, CustomerName, Phone, IsActive) VALUES (1, 'Own PC Customer', '9111111111', 1)`).run();

    // Create a separate replica DB file and switch to SHARED_MASTER
    const replicaPath = getReplicaDbPath();
    fs.copyFileSync(getBaseDbPath(), replicaPath);
    const sharedDb = await switchActiveDb('SHARED_MASTER', { agentCode: 'AG1', masterUserId: 1 });
    assert.equal(getActiveDbPath(), replicaPath);
    assert.equal(readSyncMode().activeMode, 'SHARED_MASTER');

    sharedDb.prepare(`INSERT INTO Customers (UserID, CustomerName, Phone, IsActive) VALUES (1, 'Shared Master Customer', '9222222222', 1)`).run();

    // Switch back to OWN_PC and verify Shared Master Customer did NOT leak into Own PC DB
    const backToOwnDb = await switchActiveDb('OWN_PC');
    assert.equal(getActiveDbPath(), getBaseDbPath());
    const ownCusts = backToOwnDb.prepare(`SELECT CustomerName FROM Customers WHERE CustomerName = 'Shared Master Customer'`).all();
    assert.equal(ownCusts.length, 0);

    const ownCheck = backToOwnDb.prepare(`SELECT CustomerName FROM Customers WHERE CustomerName = 'Own PC Customer'`).all();
    assert.equal(ownCheck.length, 1);
});

test('saving Standalone on an Agent replica switches the active DB back to OWN_PC', async (t) => {
    const express = require('express');
    t.after(async () => {
        await closePool();
    });

    await initDatabase();
    const replicaPath = getReplicaDbPath();
    if (!fs.existsSync(replicaPath)) fs.copyFileSync(getBaseDbPath(), replicaPath);

    const sharedDb = await switchActiveDb('SHARED_MASTER', { agentCode: 'AG1', masterUserId: 1 });
    ensureSync(sharedDb);
    sharedDb.prepare(`
        UPDATE LanSyncConfig
        SET SyncEnabled = 1, SyncRole = 'AGENT', MasterUrl = 'http://127.0.0.1:4000',
            AgentCode = 'AG1', SyncKey = '482917'
        WHERE ConfigID = 1
    `).run();
    invalidateSyncConfigCache();
    assert.equal(readSyncMode().activeMode, 'SHARED_MASTER');

    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
        req.user = { UserID: 1, ActualUserID: 1, Role: 'SuperAdmin' };
        next();
    });
    app.use('/api/sync', require('../routes/sync'));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const port = server.address().port;
    try {
        const r = await fetch(`http://127.0.0.1:${port}/api/sync/config`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ syncEnabled: false, syncRole: 'STANDALONE' })
        });
        const j = await r.json();
        assert.equal(r.status, 200);
        assert.equal(j.success, true);
        assert.equal(j.switchedToOwnPc, true);
        assert.equal(readSyncMode().activeMode, 'OWN_PC');

        const cfg = getSyncConfigSync(getDb());
        assert.equal(cfg.syncEnabled, false);
        assert.equal(cfg.syncRole, 'STANDALONE');
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});

test('syncAndRefreshSn confirms official SN immediately when Master is online and falls back cleanly when offline', async (t) => {
    const origFetch = global.fetch;
    t.after(async () => {
        global.fetch = origFetch;
        await closePool();
    });

    await initDatabase();
    const db = getDb();
    ensureSync(db);
    db.prepare(`
        UPDATE LanSyncConfig
        SET SyncEnabled = 1, SyncRole = 'AGENT', MasterUrl = 'http://127.0.0.1:49999',
            SyncKey = '1234', AgentCode = 'SANJAY', SyncUserID = 1, LastSyncAt = '2026-12-06 16:00:00'
        WHERE ConfigID = 1
    `).run();
    invalidateSyncConfigCache();

    // 1. Online case: Master immediately returns confirmed SN-5001
    const onlineRes = db.prepare(`
        INSERT INTO BCTransactions (UserID, ServiceType, CustomerName, Amount, GlobalSerialNo, SNCode, ModuleCode, SyncStatus, SyncDirty, SyncUUID, Status)
        VALUES (1, 'Balance Enquiry', 'Online Test', 0, 1, 'PENDING-SANJAY-1', 'PENDING-BC-SANJAY-1', 'PENDING_SN', 1, 'uuid-online-1', 'Success')
    `).run();
    db.prepare(`
        INSERT INTO UniversalTxnRegistry
            (SourceModule, RecordID, ModuleSerialNo, ModuleCode, SNCode, SyncStatus, AgentCode, UserID)
        VALUES ('BC', ?, 1, 'PENDING-BC-SANJAY-1', 'PENDING-SANJAY-1', 'PENDING_SN', 'SANJAY', 1)
    `).run(onlineRes.lastInsertRowid);
    const onlineRow = {
        BCID: onlineRes.lastInsertRowid,
        GlobalSerialNo: 1,
        SNCode: 'PENDING-SANJAY-1',
        ModuleCode: 'PENDING-BC-SANJAY-1',
        SyncStatus: 'PENDING_SN'
    };

    global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
            success: true,
            confirmedNumbers: [{
                table: 'BCTransactions',
                syncUUID: 'uuid-online-1',
                globalSerialNo: 5001,
                snCode: 'SN-5001',
                moduleCode: 'BC-501'
            }],
            serverRows: {},
            tombstones: [],
            serverNow: '2026-12-06 16:45:00'
        })
    });

    await syncAndRefreshSn('BCTransactions', 'BCID', onlineRow.BCID, onlineRow, { timeoutMs: 1000 });
    assert.equal(onlineRow.SNCode, 'SN-5001');
    assert.equal(onlineRow.ModuleCode, 'BC-501');
    assert.equal(onlineRow.GlobalSerialNo, 5001);
    assert.equal(onlineRow.SyncStatus, 'SYNCED');
    const confirmedRegistry = db.prepare(`
        SELECT MasterGlobalSerialNo, SNCode FROM UniversalTxnRegistry
        WHERE SourceModule = 'BC' AND RecordID = ?
    `).get(onlineRes.lastInsertRowid);
    assert.equal(confirmedRegistry.MasterGlobalSerialNo, 5001);
    assert.equal(confirmedRegistry.SNCode, 'SN-5001');
    const numericLookup = await lookupBySN('5001', 1);
    assert.equal(numericLookup.RecordID, onlineRes.lastInsertRowid);

    // 2. Offline case: Master unreachable -> no throw, keeps PENDING-SANJAY-2
    const offlineRes = db.prepare(`
        INSERT INTO BCTransactions (UserID, ServiceType, CustomerName, Amount, GlobalSerialNo, SNCode, ModuleCode, SyncStatus, SyncDirty, SyncUUID, Status)
        VALUES (1, 'Balance Enquiry', 'Offline Test', 0, 2, 'PENDING-SANJAY-2', 'PENDING-BC-SANJAY-2', 'PENDING_SN', 1, 'uuid-offline-2', 'Success')
    `).run();
    const offlineRow = {
        BCID: offlineRes.lastInsertRowid,
        GlobalSerialNo: 2,
        SNCode: 'PENDING-SANJAY-2',
        ModuleCode: 'PENDING-BC-SANJAY-2',
        SyncStatus: 'PENDING_SN'
    };

    global.fetch = async () => {
        throw new Error('connect ECONNREFUSED 127.0.0.1:49999');
    };

    const offSync = await syncAndRefreshSn('BCTransactions', 'BCID', offlineRow.BCID, offlineRow, { timeoutMs: 500 });
    assert.equal(offSync.ok, false);
    assert.equal(offlineRow.SNCode, 'PENDING-SANJAY-2');
});

test('syncAndRefreshSn retries after an in-flight exchange so a new record gets an immediate official SN', async (t) => {
    const origFetch = global.fetch;
    t.after(async () => {
        global.fetch = origFetch;
        await closePool();
    });

    await initDatabase();
    const db = getDb();
    ensureSync(db);
    db.prepare(`
        UPDATE LanSyncConfig
        SET SyncEnabled = 1, SyncRole = 'AGENT', MasterUrl = 'http://127.0.0.1:49999',
            SyncKey = '1234', AgentCode = 'SANJAY', SyncUserID = 1, LastSyncAt = '2026-12-06 16:00:00'
        WHERE ConfigID = 1
    `).run();
    invalidateSyncConfigCache();

    let firstRequestStarted;
    const firstStarted = new Promise(resolve => { firstRequestStarted = resolve; });
    let requestCount = 0;
    global.fetch = async (_url, init) => {
        requestCount++;
        const body = JSON.parse(init.body);
        if (requestCount === 1) {
            firstRequestStarted();
            await new Promise(resolve => setTimeout(resolve, 1800));
            return {
                ok: true,
                status: 200,
                json: async () => ({ success: true, confirmedNumbers: [], serverRows: {}, tombstones: [], serverNow: '2026-12-06 16:45:00' })
            };
        }

        assert.ok(body.rows.BCTransactions?.some(row => row.SyncUUID === 'uuid-after-inflight'));
        return {
            ok: true,
            status: 200,
            json: async () => ({
                success: true,
                confirmedNumbers: [{
                    table: 'BCTransactions',
                    syncUUID: 'uuid-after-inflight',
                    globalSerialNo: 5002,
                    snCode: 'SN-5002',
                    moduleCode: 'BC-502'
                }],
                serverRows: {},
                tombstones: [],
                serverNow: '2026-12-06 16:45:01'
            })
        };
    };

    const backgroundSync = runAgentSyncCycle();
    await firstStarted;
    const inserted = db.prepare(`
        INSERT INTO BCTransactions (
            UserID, ServiceType, CustomerName, Amount, GlobalSerialNo, SNCode,
            ModuleCode, SyncStatus, SyncDirty, SyncUUID, Status
        ) VALUES (1, 'Balance Enquiry', 'New CSC-adjacent record', 0, 3,
            'PENDING-SANJAY-3', 'PENDING-BC-SANJAY-3', 'PENDING_SN', 1,
            'uuid-after-inflight', 'Success')
    `).run();
    db.prepare(`
        INSERT INTO UniversalTxnRegistry
            (SourceModule, RecordID, ModuleSerialNo, ModuleCode, SNCode, SyncStatus, AgentCode, UserID)
        VALUES ('BC', ?, 3, 'PENDING-BC-SANJAY-3', 'PENDING-SANJAY-3', 'PENDING_SN', 'SANJAY', 1)
    `).run(inserted.lastInsertRowid);

    const row = {
        BCID: inserted.lastInsertRowid,
        GlobalSerialNo: 3,
        SNCode: 'PENDING-SANJAY-3',
        ModuleCode: 'PENDING-BC-SANJAY-3',
        SyncStatus: 'PENDING_SN'
    };
    const result = await syncAndRefreshSn('BCTransactions', 'BCID', row.BCID, row);
    await backgroundSync;

    assert.equal(result.ok, true);
    assert.equal(requestCount, 2);
    assert.equal(row.SNCode, 'SN-5002');
    assert.equal(row.ModuleCode, 'BC-502');
    assert.equal(row.SyncStatus, 'SYNCED');
});

test('Actor tracking stamps UpdatedByName on updates/deletes and LanUpdateEnabled toggles cleanly', async (t) => {
    t.after(async () => {
        await closePool();
    });
    await initDatabase();
    const db = getDb();
    ensureSync(db);

    // Default LanUpdateEnabled is true; toggling to 0 disables it
    assert.equal(getSyncConfigSync(db).lanUpdateEnabled, true);
    db.prepare('UPDATE LanSyncConfig SET LanUpdateEnabled = 0 WHERE ConfigID = 1').run();
    invalidateSyncConfigCache();
    assert.equal(getSyncConfigSync(db).lanUpdateEnabled, false);

    // Actor tracking on INSERT (Admin) -> UPDATE (Sanjay2)
    let bcId = null;
    await runWithActor({ UserID: 1, ActualUserID: 1, OwnerName: 'Admin', Role: 'SuperAdmin' }, async () => {
        const ins = await query(
            `INSERT INTO BCTransactions (UserID, ServiceType, CustomerName, Amount, Status) VALUES (1, 'Cash Withdrawal', 'Actor Test', 500, 'Success')`
        );
        bcId = ins.insertId;
    });

    await runWithActor({ UserID: 1, ActualUserID: 6, ParentUserID: 1, OwnerName: 'Sanjay2', Username: 'sanjay', Role: 'Staff' }, async () => {
        await query(`UPDATE BCTransactions SET CustomerName = 'Actor Edited' WHERE BCID = @id`, { id: bcId });
    });

    const row = db.prepare('SELECT CreatedByName, UpdatedByUserID, UpdatedByName FROM BCTransactions WHERE BCID = ?').get(bcId);
    assert.equal(row.CreatedByName, 'Admin');
    assert.equal(row.UpdatedByUserID, 6);
    assert.equal(row.UpdatedByName, 'Sanjay2');
});

test('Per-user physical DB isolation: ShopOwner gets isolated users/user_N.db with legacy data preserved and zero mix', async (t) => {
    t.after(async () => {
        await closePool();
    });
    await initDatabase();
    const baseDb = getDb();

    // Create separate ShopOwner (UserID 5) + legacy customer in baseDb
    baseDb.prepare(`
        INSERT OR IGNORE INTO Users (UserID, Username, PasswordHash, ShopName, OwnerName, Role, IsActive)
        VALUES (5, 'shop5', 'hash', 'Shop Five', 'Owner Five', 'ShopOwner', 1)
    `).run();
    baseDb.prepare(`
        INSERT INTO Customers (UserID, CustomerName, Phone, IsActive)
        VALUES (5, 'Legacy Shop5 Customer', '9555555555', 1)
    `).run();

    // Staff (ParentUserID 1) stays on baseDb; ShopOwner 5 resolves to users/user_5.db
    assert.equal(resolveUserDbPath({ UserID: 1, Role: 'Staff' }), getActiveDbPath());
    const u5Path = resolveUserDbPath({ UserID: 5, Role: 'ShopOwner' });
    assert.equal(u5Path, getUserDbPath(5));
    assert.notEqual(u5Path, getBaseDbPath());

    ensureUserDbInitialized(5);
    assert.equal(fs.existsSync(u5Path), true);

    // Verify no fake admin (UserID=1) was seeded in user_5.db and starter Accounts/Categories belong to User 5
    await runWithDbPath(u5Path, async () => {
        const fakeAdmin = (await query(`SELECT COUNT(*) AS cnt FROM Users WHERE UserID = 1`)).recordset[0].cnt;
        const u5Accs = (await query(`SELECT COUNT(*) AS cnt FROM Accounts WHERE UserID = 5`)).recordset[0].cnt;
        const u5Cats = (await query(`SELECT COUNT(*) AS cnt FROM Categories WHERE UserID = 5`)).recordset[0].cnt;
        assert.equal(fakeAdmin, 0);
        assert.equal(u5Accs >= 2, true);
        assert.equal(u5Cats >= 10, true);
    });

    // Concurrent writes to User 1 (baseDb) and User 5 (user_5.db) never mix
    await Promise.all([
        runWithDbPath(u5Path, async () => {
            await query(`INSERT INTO Customers (UserID, CustomerName, Phone, IsActive) VALUES (5, 'Isolated User5 Customer', '9666666666', 1)`);
        }),
        query(`INSERT INTO Customers (UserID, CustomerName, Phone, IsActive) VALUES (1, 'Main User1 Customer', '9777777777', 1)`)
    ]);

    const u5Custs = await runWithDbPath(u5Path, async () => {
        return (await query(`SELECT CustomerName FROM Customers WHERE UserID = 5`)).recordset.map(r => r.CustomerName);
    });
    assert.equal(u5Custs.includes('Legacy Shop5 Customer'), true);
    assert.equal(u5Custs.includes('Isolated User5 Customer'), true);

    // Verify User 5's new customer is NOT in baseDb and User 1's customer is NOT in user_5.db
    const leakedToBase = baseDb.prepare(`SELECT 1 FROM Customers WHERE CustomerName = 'Isolated User5 Customer'`).all();
    assert.equal(leakedToBase.length, 0);
    const leakedToU5 = await runWithDbPath(u5Path, async () => {
        return (await query(`SELECT CustomerName FROM Customers WHERE CustomerName = 'Main User1 Customer'`)).recordset;
    });
    assert.equal(leakedToU5.length, 0);

    // Machine-wide license stays active even inside a locked per-user DB (users/user_5.db has 0 AppLicenses rows)
    baseDb.prepare(`
        INSERT INTO AppLicenses (LicenseKey, HardwareID, LicenseType, ExpiryDate, MaxDevices, IsActive)
        VALUES ('TEST123', ?, '90 Days Free Trial', '2099-12-31', 9999, 1)
    `).run(require('../utils/licenseManager').getHardwareId());
    await runWithDbPath(u5Path, async () => {
        const lm = require('../utils/licenseManager');
        const licStatus = lm.getLicenseStatus();
        assert.equal(licStatus.isLicensed, true);
        assert.equal(licStatus.isExpired, false);
        assert.equal(licStatus.licenseKey, 'TEST123');
    }, { locked: true, userId: 5 });

    // Locked DB context blocks any cross-database access or mode switch
    await runWithDbPath(u5Path, async () => {
        await assert.rejects(
            async () => runWithDbPath(getBaseDbPath(), () => getDb()),
            /Cross-database access blocked/i
        );
        await assert.rejects(
            async () => switchActiveDb('OWN_PC'),
            /Database switch blocked/i
        );
    }, { locked: true, userId: 5 });
});

test('E2E LAN Sync: Online immediate SN + Offline queue -> Back Online full reconciliation between Master & Agent DBs', async (t) => {
    const origFetch = global.fetch;
    const Database = require('better-sqlite3');
    const masterPath = path.join(tmpDir, 'e2e_master.db');
    const agentPath = path.join(tmpDir, 'e2e_agent_replica.db');

    t.after(async () => {
        global.fetch = origFetch;
        await closePool();
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { }
    });

    // Seed identical Master & Agent DBs with Cash + Bank accounts and 1 Customer
    await initDatabase();
    const base = getDb();
    base.prepare(`INSERT OR IGNORE INTO Customers (CustomerID, UserID, CustomerName, Phone, OpeningBalance, CurrentBalance, SyncUUID, IsActive) VALUES (10, 1, 'Ramesh E2E', '9888888888', 0, 0, 'cust-e2e-10', 1)`).run();
    base.prepare(`
        INSERT OR IGNORE INTO TxnModules
            (ModuleCode, ModuleName, Prefix, TargetTable, PrimaryKeyColumn, IsCore, IsActive, DisplayOrder, DocPrefix, RecordTable, SortOrder, UserID)
        VALUES ('INSURANCE', 'Insurance', 'INS', 'ServiceRecords', 'RecordID', 0, 1, 998, 'INS', 'ServiceRecords', 998, 1)
    `).run();
    const serviceId = base.prepare(`SELECT ServiceID FROM CSCServices WHERE IsActive = 1 LIMIT 1`).get()?.ServiceID;
    assert.ok(serviceId, 'Test database must have an active service definition');
    const cashAcc = base.prepare(`SELECT AccountID FROM Accounts WHERE UserID = 1 AND AccountType = 'Cash' LIMIT 1`).get();
    const bankAcc = base.prepare(`SELECT AccountID FROM Accounts WHERE UserID = 1 AND AccountType = 'Bank' LIMIT 1`).get();
    base.prepare(`UPDATE Accounts SET OpeningBalance = 10000, CurrentBalance = 10000, SyncUUID = 'acc-cash-1' WHERE AccountID = ?`).run(cashAcc.AccountID);
    base.prepare(`UPDATE Accounts SET OpeningBalance = 20000, CurrentBalance = 20000, SyncUUID = 'acc-bank-1' WHERE AccountID = ?`).run(bankAcc.AccountID);
    await closePool();

    fs.copyFileSync(getBaseDbPath(), masterPath);
    fs.copyFileSync(getBaseDbPath(), agentPath);

    // Configure Master DB
    await runWithDbPath(masterPath, async () => {
        const mDb = getDb();
        ensureSync(mDb);
        mDb.prepare(`UPDATE LanSyncConfig SET SyncEnabled = 1, SyncRole = 'MASTER', SyncKey = '836025', SyncUserID = 1 WHERE ConfigID = 1`).run();
    });

    // Configure Agent DB
    await runWithDbPath(agentPath, async () => {
        const aDb = getDb();
        ensureSync(aDb);
        aDb.prepare(`UPDATE LanSyncConfig SET SyncEnabled = 1, SyncRole = 'AGENT', MasterUrl = 'http://127.0.0.1:49998', SyncKey = '836025', AgentCode = 'SANJAY', SyncUserID = 1, LastSyncAt = '2026-12-07 00:00:00' WHERE ConfigID = 1`).run();
    });
    invalidateSyncConfigCache();

    // Wire fetch to call real processMasterExchange on masterPath when online
    let masterOnline = true;
    let serviceOut;
    global.fetch = async (_url, opts) => {
        if (!masterOnline) throw new Error('connect ECONNREFUSED 127.0.0.1:49998');
        const body = JSON.parse(opts.body || '{}');
        const result = await runWithDbPath(masterPath, () => {
            invalidateSyncConfigCache();
            return processMasterExchange(body, { ip: '192.168.10.103' });
        });
        invalidateSyncConfigCache();
        return { ok: true, status: 200, json: async () => ({ success: true, ...result }) };
    };

    // --- PHASE 1: ONLINE --- Agent creates BC withdrawal -> gets official SN immediately
    await runWithDbPath(agentPath, async () => {
        invalidateSyncConfigCache();
        const aDb = getDb();
        const ins = aDb.prepare(`
            INSERT INTO BCTransactions (UserID, CustomerID, ServiceType, CustomerName, Amount, CashAccountID, PortalAccountID, GlobalSerialNo, SNCode, ModuleCode, SyncStatus, SyncDirty, SyncUUID, Status, CreatedByUserID, CreatedByName)
            VALUES (1, 10, 'Cash Withdrawal', 'Ramesh E2E', 1000, ?, ?, 1, 'PENDING-SANJAY-1', 'PENDING-BC-SANJAY-1', 'PENDING_SN', 1, 'bc-e2e-1', 'Success', 6, 'Sanjay2')
        `).run(cashAcc.AccountID, bankAcc.AccountID);
        const obj = { BCID: ins.lastInsertRowid, GlobalSerialNo: 1, SNCode: 'PENDING-SANJAY-1', ModuleCode: 'PENDING-BC-SANJAY-1', SyncStatus: 'PENDING_SN' };

        await syncAndRefreshSn('BCTransactions', 'BCID', obj.BCID, obj, { timeoutMs: 1500 });
        assert.match(obj.SNCode, /^SN-\d+$/);
        assert.equal(obj.SyncStatus, 'SYNCED');
    });

    // Verify Master received Agent's entry + CreatedByName='Sanjay2' + recalculated balances
    await runWithDbPath(masterPath, async () => {
        const mDb = getDb();
        const mRow = mDb.prepare(`SELECT SNCode, CreatedByName, Amount FROM BCTransactions WHERE SyncUUID = 'bc-e2e-1'`).get();
        assert.ok(mRow && /^SN-\d+$/.test(mRow.SNCode));
        assert.equal(mRow.CreatedByName, 'Sanjay2');
        const mCash = mDb.prepare(`SELECT CurrentBalance FROM Accounts WHERE AccountID = ?`).get(cashAcc.AccountID).CurrentBalance;
        const mBank = mDb.prepare(`SELECT CurrentBalance FROM Accounts WHERE AccountID = ?`).get(bankAcc.AccountID).CurrentBalance;
        assert.equal(mCash, 9000);
        assert.equal(mBank, 21000);
    });

    // --- PHASE 2: OFFLINE -> BACK ONLINE ---
    masterOnline = false;
    await runWithDbPath(agentPath, async () => {
        invalidateSyncConfigCache();
        const aDb = getDb();
        const insOff = aDb.prepare(`
            INSERT INTO BCTransactions (UserID, CustomerID, ServiceType, CustomerName, Amount, CashAccountID, PortalAccountID, GlobalSerialNo, SNCode, ModuleCode, SyncStatus, SyncDirty, SyncUUID, Status, CreatedByUserID, CreatedByName)
            VALUES (1, 10, 'Cash Deposit', 'Ramesh E2E', 500, ?, ?, 2, 'PENDING-SANJAY-2', 'PENDING-BC-SANJAY-2', 'PENDING_SN', 1, 'bc-e2e-2', 'Success', 6, 'Sanjay2')
        `).run(cashAcc.AccountID, bankAcc.AccountID);
        const offObj = { BCID: insOff.lastInsertRowid, GlobalSerialNo: 2, SNCode: 'PENDING-SANJAY-2', ModuleCode: 'PENDING-BC-SANJAY-2', SyncStatus: 'PENDING_SN' };
        const offSync = await syncAndRefreshSn('BCTransactions', 'BCID', offObj.BCID, offObj, { timeoutMs: 500 });
        assert.equal(offSync.ok, false);
        assert.equal(offObj.SNCode, 'PENDING-SANJAY-2'); // Safe fallback while offline

        aDb.prepare(`
            INSERT INTO Transactions (
                UserID, TransDate, TransType, Amount, AccountID, Description,
                SourceModule, SourceID, LineType, GlobalSerialNo, SNCode, ModuleCode,
                SyncUUID, SyncStatus, SyncDirty
            ) VALUES (
                1, '2026-12-07', 'Expense', 0, ?, 'BC linked ledger mirror',
                'BC', ?, 'BC_FLOW', 2, 'PENDING-SANJAY-2', 'PENDING-BC-SANJAY-2',
                'txn-bc-mirror-e2e', 'PENDING_SN', 1
            )
        `).run(cashAcc.AccountID, offObj.BCID);

        const invoiceInsert = aDb.prepare(`
            INSERT INTO Invoices (
                InvoiceNumber, CustomerID, InvoiceDate, SubTotal, TotalAmount,
                BalanceAmount, PaymentStatus, UserID, GlobalSerialNo, SNCode,
                ModuleCode, SyncUUID, SyncStatus, SyncDirty
            ) VALUES (
                'INV-2026-AG1-0001', 10, '2026-12-07', 250, 250,
                250, 'Unpaid', 1, 3, 'PENDING-SANJAY-3',
                'PENDING-INV-SANJAY-1', 'invoice-e2e-1', 'PENDING_SN', 1
            )
        `).run();
        aDb.prepare(`
            INSERT INTO KhataEntries (
                CustomerID, EntryDate, EntryType, Amount, InvoiceID,
                UserID,
                SyncUUID, SyncStatus, SyncDirty
            ) VALUES (
                10, '2026-12-07', 'Gave', 250, ?,
                1,
                'khata-invoice-mirror-e2e', 'PENDING_SN', 1
            )
        `).run(invoiceInsert.lastInsertRowid);

        const serviceInsert = aDb.prepare(`
            INSERT INTO ServiceRecords (
                ModuleCode, ServiceID, CustomerID, UserID, CustomerName,
                GovtFee, OperatorFee, TotalFee, PaidAmount, BalanceAmount,
                RecordDate, Status, PaymentStatus, PaymentMode, SyncUUID, SyncStatus
            ) VALUES (
                'INSURANCE', ?, 10, 1, 'Ramesh E2E',
                100, 20, 120, 120, 0, '2026-12-07', 'Completed', 'Paid', 'Cash',
                'service-e2e-1', 'PENDING_SN'
            )
        `).run(serviceId);
        const { registerGlobalTransaction } = require('../database/globalTxnRegistry');
        const { clearModuleCache } = require('../database/moduleRegistry');
        clearModuleCache();
        const pendingServiceNumber = await registerGlobalTransaction({
            sourceModule: 'INSURANCE',
            recordId: serviceInsert.lastInsertRowid,
            entityName: 'Ramesh E2E',
            amount: 120,
            transDate: '2026-12-07',
            userId: 1
        });
        serviceOut = {
            recordID: serviceInsert.lastInsertRowid,
            moduleCode: 'INSURANCE',
            snCode: pendingServiceNumber.snCode,
            globalSerialNo: pendingServiceNumber.globalSerialNo,
            moduleSerialCode: pendingServiceNumber.moduleCode
        };
        aDb.prepare(`
            INSERT INTO Transactions (
                UserID, TransDate, TransType, Amount, AccountID, Description,
                SourceModule, SourceID, GlobalSerialNo, SNCode, ModuleCode,
                SyncUUID, SyncStatus, SyncDirty
            ) VALUES (
                1, '2026-12-07', 'Income', 0, ?, 'Custom service ledger mirror',
                'INSURANCE', ?, ?, ?, ?, 'txn-service-mirror-e2e', 'PENDING_SN', 1
            )
        `).run(cashAcc.AccountID, serviceOut.recordID, serviceOut.globalSerialNo, serviceOut.snCode, serviceOut.moduleSerialCode);
        aDb.prepare(`
            INSERT INTO KhataEntries (
                CustomerID, EntryDate, EntryType, Amount, SourceModule, SourceID,
                UserID, GlobalSerialNo, SNCode, ModuleCode, SyncUUID, SyncStatus, SyncDirty
            ) VALUES (
                10, '2026-12-07', 'Gave', 0, 'INSURANCE', ?, 1,
                ?, ?, ?, 'khata-service-mirror-e2e', 'PENDING_SN', 1
            )
        `).run(serviceOut.recordID, serviceOut.globalSerialNo, serviceOut.snCode, serviceOut.moduleSerialCode);

        const cscInsert = aDb.prepare(`
            INSERT INTO CSCApplications (
                UserID, CustomerID, CustomerName, ServiceType, TotalFee, PaidAmount,
                DueAmount, GlobalSerialNo, SNCode, ModuleCode, SyncUUID, SyncStatus, SyncDirty
            ) VALUES (
                1, 10, 'Ramesh E2E', 'PAN Service', 50, 0,
                50, 4, 'PENDING-SANJAY-4', 'PENDING-CSC-SANJAY-1',
                'csc-independent-khata-e2e', 'PENDING_SN', 1
            )
        `).run();
        aDb.prepare(`
            INSERT INTO KhataEntries (
                CustomerID, EntryDate, EntryType, Amount, CSCAppID,
                UserID, GlobalSerialNo, SNCode, ModuleCode,
                SyncUUID, SyncStatus, SyncDirty
            ) VALUES (
                10, '2026-12-07', 'Gave', 50, ?,
                1, 5, 'PENDING-SANJAY-5', 'PENDING-KH-SANJAY-1',
                'khata-independent-csc-e2e', 'PENDING_SN', 1
            )
        `).run(cscInsert.lastInsertRowid);
        aDb.prepare(`
            INSERT INTO KhataEntries (
                CustomerID, EntryDate, EntryType, Amount, CSCAppID,
                UserID, GlobalSerialNo, SNCode, ModuleCode,
                SyncUUID, SyncStatus, SyncDirty
            ) VALUES (
                10, '2026-12-07', 'Gave', 0, ?,
                1, 4, 'PENDING-SANJAY-4', 'PENDING-CSC-SANJAY-1',
                'khata-csc-mirror-e2e', 'PENDING_SN', 1
            )
        `).run(cscInsert.lastInsertRowid);

        const pendingServiceSync = await syncAndRefreshSn('ServiceRecords', 'RecordID', serviceOut.recordID, serviceOut, { timeoutMs: 500 });
        assert.equal(pendingServiceSync.ok, false);
        assert.match(serviceOut.snCode, /^PENDING-/);
        assert.equal(serviceOut.moduleCode, 'INSURANCE');
        assert.match(serviceOut.moduleSerialCode, /^PENDING-/);
    });

    // Master also adds an entry while offline (+300 cash expense)
    await runWithDbPath(masterPath, async () => {
        const mDb = getDb();
        mDb.prepare(`
            INSERT INTO Transactions (UserID, TransDate, TransType, Amount, AccountID, Description, GlobalSerialNo, SNCode, ModuleCode, SyncUUID, CreatedByUserID, CreatedByName)
            VALUES (1, '2026-12-07', 'Expense', 300, ?, 'Master Offline Expense', 99, 'SN-99', 'CB-99', 'txn-master-99', 1, 'Admin')
        `).run(cashAcc.AccountID);
    });

    // Master comes back online -> Agent runs sync cycle -> both PCs reconcile 100%
    masterOnline = true;
    await runWithDbPath(agentPath, async () => {
        invalidateSyncConfigCache();
        const res = await syncAndRefreshSn('ServiceRecords', 'RecordID', serviceOut.recordID, serviceOut, { timeoutMs: 2000 });
        assert.equal(res.ok, true);
        const aDb = getDb();
        const aRow2 = aDb.prepare(`SELECT SNCode, SyncStatus FROM BCTransactions WHERE SyncUUID = 'bc-e2e-2'`).get();
        assert.match(aRow2.SNCode, /^SN-\d+$/);
        assert.equal(aRow2.SyncStatus, 'SYNCED');
        assert.match(serviceOut.snCode, /^SN-\d+$/);
        assert.equal(serviceOut.moduleCode, 'INSURANCE');
        assert.match(serviceOut.moduleSerialCode, /^INS-\d+$/);
        const aService = aDb.prepare(`
            SELECT ModuleCode, DocCode, ModuleCodeSerial, SNCode, SyncStatus
            FROM ServiceRecords WHERE SyncUUID = 'service-e2e-1'
        `).get();
        assert.equal(aService.ModuleCode, 'INSURANCE');
        assert.equal(aService.DocCode, serviceOut.moduleSerialCode);
        assert.equal(aService.ModuleCodeSerial, serviceOut.moduleSerialCode);
        assert.equal(aService.SNCode, serviceOut.snCode);
        assert.equal(aService.SyncStatus, 'SYNCED');
        const aServiceRegistry = aDb.prepare(`
            SELECT SourceModule, ModuleCode, SNCode, MasterGlobalSerialNo FROM UniversalTxnRegistry
            WHERE SourceModule = 'INSURANCE' AND RecordID = ?
        `).get(serviceOut.recordID);
        assert.ok(aServiceRegistry);
        assert.equal(aServiceRegistry.ModuleCode, serviceOut.moduleSerialCode);
        assert.equal(aServiceRegistry.SNCode, serviceOut.snCode);
        assert.equal(aServiceRegistry.MasterGlobalSerialNo, serviceOut.globalSerialNo);
        const aServiceTransactionMirror = aDb.prepare(`
            SELECT GlobalSerialNo, SNCode, ModuleCode FROM Transactions
            WHERE SyncUUID = 'txn-service-mirror-e2e'
        `).get();
        const aServiceKhataMirror = aDb.prepare(`
            SELECT GlobalSerialNo, SNCode, ModuleCode FROM KhataEntries
            WHERE SyncUUID = 'khata-service-mirror-e2e'
        `).get();
        assert.deepEqual(aServiceTransactionMirror, {
            GlobalSerialNo: serviceOut.globalSerialNo,
            SNCode: aService.SNCode,
            ModuleCode: aService.ModuleCodeSerial
        });
        assert.deepEqual(aServiceKhataMirror, aServiceTransactionMirror);
        const aCsc = aDb.prepare(`SELECT GlobalSerialNo, SNCode, ModuleCode FROM CSCApplications WHERE SyncUUID = 'csc-independent-khata-e2e'`).get();
        const aCscKhata = aDb.prepare(`SELECT GlobalSerialNo, SNCode, ModuleCode FROM KhataEntries WHERE SyncUUID = 'khata-independent-csc-e2e'`).get();
        assert.notEqual(aCscKhata.SNCode, aCsc.SNCode);
        assert.match(aCscKhata.ModuleCode, /^KH-\d+$/);
        const aCscMirror = aDb.prepare(`SELECT GlobalSerialNo, SNCode, ModuleCode FROM KhataEntries WHERE SyncUUID = 'khata-csc-mirror-e2e'`).get();
        assert.deepEqual(aCscMirror, aCsc);
        const aMirrorTxn = aDb.prepare(`
            SELECT GlobalSerialNo, SNCode, ModuleCode FROM Transactions
            WHERE SyncUUID = 'txn-bc-mirror-e2e'
        `).get();
        const aBcParent = aDb.prepare(`SELECT GlobalSerialNo, SNCode, ModuleCode FROM BCTransactions WHERE SyncUUID = 'bc-e2e-2'`).get();
        assert.deepEqual(aMirrorTxn, aBcParent);
        const aInvoice = aDb.prepare(`SELECT GlobalSerialNo, SNCode, ModuleCode, InvoiceNumber FROM Invoices WHERE SyncUUID = 'invoice-e2e-1'`).get();
        const aInvoiceMirror = aDb.prepare(`SELECT GlobalSerialNo, SNCode, ModuleCode FROM KhataEntries WHERE SyncUUID = 'khata-invoice-mirror-e2e'`).get();
        assert.deepEqual(aInvoiceMirror, {
            GlobalSerialNo: aInvoice.GlobalSerialNo,
            SNCode: aInvoice.SNCode,
            ModuleCode: aInvoice.ModuleCode
        });
        assert.equal(aInvoice.InvoiceNumber, 'INV-2026-AG1-0001');
        const aMasterTxn = aDb.prepare(`SELECT Amount, CreatedByName FROM Transactions WHERE SyncUUID = 'txn-master-99'`).get();
        assert.equal(aMasterTxn.Amount, 300);
        assert.equal(aMasterTxn.CreatedByName, 'Admin');
        const aMasterTxnId = aDb.prepare(`SELECT TransactionID FROM Transactions WHERE SyncUUID = 'txn-master-99'`).get().TransactionID;
        const aMasterTxnRegistry = aDb.prepare(`
            SELECT MasterGlobalSerialNo, SNCode, ModuleCode FROM UniversalTxnRegistry
            WHERE SourceModule = 'Cashbook' AND RecordID = ?
        `).get(aMasterTxnId);
        assert.deepEqual(aMasterTxnRegistry, {
            MasterGlobalSerialNo: 99,
            SNCode: 'SN-99',
            ModuleCode: 'CB-99'
        });
        const remoteSerialLookup = await lookupBySN('99', 1);
        assert.equal(remoteSerialLookup.RecordID, aMasterTxnId);
        // Cash = 10000 - 1000 (withdrawal) + 500 (deposit) - 300 (master expense) = 9200
        // Bank = 20000 + 1000 (withdrawal) - 500 (deposit) = 20500
        const aCash = aDb.prepare(`SELECT CurrentBalance FROM Accounts WHERE AccountID = ?`).get(cashAcc.AccountID).CurrentBalance;
        const aBank = aDb.prepare(`SELECT CurrentBalance FROM Accounts WHERE AccountID = ?`).get(bankAcc.AccountID).CurrentBalance;
        assert.equal(aCash, 9200);
        assert.equal(aBank, 20500);

        const alreadySyncedInvoice = aDb.prepare(`
            SELECT InvoiceID, GlobalSerialNo, SNCode, ModuleCode FROM Invoices WHERE SyncUUID = 'invoice-e2e-1'
        `).get();
        const incrementalKhata = aDb.prepare(`
            INSERT INTO KhataEntries (CustomerID, EntryDate, EntryType, Amount, InvoiceID, UserID, SyncUUID)
            VALUES (10, '2026-12-07', 'Gave', 0, ?, 1, 'khata-incremental-invoice-mirror')
        `).run(alreadySyncedInvoice.InvoiceID);
        const incrementalSync = await syncAndRefreshSn(
            'KhataEntries',
            'KhataID',
            incrementalKhata.lastInsertRowid,
            { KhataID: incrementalKhata.lastInsertRowid, GlobalSerialNo: null, SNCode: null, ModuleCode: null },
            { timeoutMs: 2000 }
        );
        assert.equal(incrementalSync.ok, true);
        const incrementalMirror = aDb.prepare(`
            SELECT GlobalSerialNo, SNCode, ModuleCode FROM KhataEntries
            WHERE KhataID = ?
        `).get(incrementalKhata.lastInsertRowid);
        assert.deepEqual(incrementalMirror, {
            GlobalSerialNo: alreadySyncedInvoice.GlobalSerialNo,
            SNCode: alreadySyncedInvoice.SNCode,
            ModuleCode: alreadySyncedInvoice.ModuleCode
        });

        const invoice = aDb.prepare(`
            INSERT INTO Invoices (InvoiceNumber, CustomerID, InvoiceDate, TotalAmount, UserID)
            VALUES ('INV-2026-MASTER-9001', 10, '2026-12-07', 0, 1)
        `).run();
        aDb.prepare(`
            INSERT INTO KhataEntries (CustomerID, EntryDate, EntryType, Amount, InvoiceID, UserID)
            VALUES (10, '2026-12-07', 'Gave', 0, ?, 1)
        `).run(invoice.lastInsertRowid);
        aDb.prepare(`
            INSERT INTO Transactions (UserID, TransDate, TransType, Amount, SourceModule, SourceID, SyncUUID)
            VALUES (1, '2026-12-07', 'Income', 0, 'Invoices', ?, 'master-invoice-ledger-mirror')
        `).run(invoice.lastInsertRowid);
        const { registerGlobalTransaction } = require('../database/globalTxnRegistry');
        const invoiceSerial = await registerGlobalTransaction({
            sourceModule: 'Invoices',
            recordId: invoice.lastInsertRowid,
            entityName: 'Master invoice mirror',
            amount: 0,
            transDate: '2026-12-07',
            userId: 1
        });
        const invoiceKhataMirror = aDb.prepare(`
            SELECT GlobalSerialNo, SNCode, ModuleCode FROM KhataEntries WHERE InvoiceID = ?
        `).get(invoice.lastInsertRowid);
        const invoiceTxnMirror = aDb.prepare(`
            SELECT GlobalSerialNo, SNCode, ModuleCode FROM Transactions WHERE SourceID = ?
        `).get(invoice.lastInsertRowid);
        assert.deepEqual(invoiceKhataMirror, {
            GlobalSerialNo: invoiceSerial.globalSerialNo,
            SNCode: invoiceSerial.snCode,
            ModuleCode: invoiceSerial.moduleCode
        });
        assert.deepEqual(invoiceTxnMirror, invoiceKhataMirror);
    });

    await runWithDbPath(masterPath, async () => {
        const mDb = getDb();
        const mService = mDb.prepare(`
            SELECT RecordID, GlobalSerialNo, ModuleCode, DocCode, ModuleCodeSerial, SNCode, SyncStatus
            FROM ServiceRecords WHERE SyncUUID = 'service-e2e-1'
        `).get();
        assert.ok(mService);
        assert.equal(mService.ModuleCode, 'INSURANCE');
        assert.match(mService.DocCode, /^INS-\d+$/);
        assert.equal(mService.ModuleCodeSerial, mService.DocCode);
        assert.match(mService.SNCode, /^SN-\d+$/);
        assert.equal(mService.SyncStatus, 'SYNCED');
        const mServiceRegistry = mDb.prepare(`
            SELECT SourceModule, ModuleCode, SNCode FROM UniversalTxnRegistry
            WHERE SourceModule = 'INSURANCE' AND RecordID = ?
        `).get(mService.RecordID);
        assert.ok(mServiceRegistry);
        assert.equal(mServiceRegistry.ModuleCode, mService.DocCode);
        assert.equal(mServiceRegistry.SNCode, mService.SNCode);
        const mServiceTransactionMirror = mDb.prepare(`
            SELECT GlobalSerialNo, SNCode, ModuleCode FROM Transactions
            WHERE SyncUUID = 'txn-service-mirror-e2e'
        `).get();
        const mServiceKhataMirror = mDb.prepare(`
            SELECT GlobalSerialNo, SNCode, ModuleCode FROM KhataEntries
            WHERE SyncUUID = 'khata-service-mirror-e2e'
        `).get();
        assert.deepEqual(mServiceTransactionMirror, {
            GlobalSerialNo: mService.GlobalSerialNo,
            SNCode: mService.SNCode,
            ModuleCode: mService.ModuleCodeSerial
        });
        assert.deepEqual(mServiceKhataMirror, mServiceTransactionMirror);
        const mCsc = mDb.prepare(`SELECT GlobalSerialNo, SNCode, ModuleCode FROM CSCApplications WHERE SyncUUID = 'csc-independent-khata-e2e'`).get();
        const mCscKhata = mDb.prepare(`SELECT GlobalSerialNo, SNCode, ModuleCode FROM KhataEntries WHERE SyncUUID = 'khata-independent-csc-e2e'`).get();
        assert.notEqual(mCscKhata.SNCode, mCsc.SNCode);
        assert.match(mCscKhata.ModuleCode, /^KH-\d+$/);
        const mCscMirror = mDb.prepare(`SELECT GlobalSerialNo, SNCode, ModuleCode FROM KhataEntries WHERE SyncUUID = 'khata-csc-mirror-e2e'`).get();
        assert.deepEqual(mCscMirror, mCsc);
        const mMirrorTxn = mDb.prepare(`
            SELECT GlobalSerialNo, SNCode, ModuleCode FROM Transactions
            WHERE SyncUUID = 'txn-bc-mirror-e2e'
        `).get();
        const mBcParent = mDb.prepare(`SELECT GlobalSerialNo, SNCode, ModuleCode FROM BCTransactions WHERE SyncUUID = 'bc-e2e-2'`).get();
        assert.deepEqual(mMirrorTxn, mBcParent);
        const mInvoice = mDb.prepare(`SELECT GlobalSerialNo, SNCode, ModuleCode FROM Invoices WHERE SyncUUID = 'invoice-e2e-1'`).get();
        const mInvoiceMirror = mDb.prepare(`SELECT GlobalSerialNo, SNCode, ModuleCode FROM KhataEntries WHERE SyncUUID = 'khata-invoice-mirror-e2e'`).get();
        assert.deepEqual(mInvoiceMirror, mInvoice);

        const deletedBc = mDb.prepare(`SELECT BCID FROM BCTransactions WHERE SyncUUID = 'bc-e2e-2'`).get();
        processMasterExchange({
            agentCode: 'SANJAY',
            pcName: 'Agent-PC',
            rows: {},
            tombstones: [{
                TableName: 'BCTransactions',
                SyncUUID: 'bc-e2e-2',
                UserID: 1,
                AgentCode: 'SANJAY',
                DeletedAt: '2026-12-08 00:00:00'
            }],
            tables: ['BCTransactions']
        }, { ip: '192.168.10.103' });
        const deletedBcRegistry = mDb.prepare(`
            SELECT IsActive FROM UniversalTxnRegistry
            WHERE SourceModule = 'BC' AND RecordID = ?
        `).get(deletedBc.BCID);
        assert.equal(deletedBcRegistry.IsActive, 0);
    });
});

test('Shared Agent invoice numbering uses a permanent AgentCode namespace', async (t) => {
    const express = require('express');
    await initDatabase();
    const db = getDb();
    ensureSync(db);
    db.prepare(`
        UPDATE LanSyncConfig
        SET SyncEnabled = 1, SyncRole = 'AGENT', MasterUrl = '',
            AgentCode = 'AG1', SyncUserID = 1
        WHERE ConfigID = 1
    `).run();
    invalidateSyncConfigCache();

    const customerId = Number(db.prepare(`
        INSERT INTO Customers (UserID, CustomerName, Phone, OpeningBalance, CurrentBalance, IsActive)
        VALUES (1, 'Invoice Number Test', '9000000123', 0, 0, 1)
    `).run().lastInsertRowid);

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = { UserID: 1, ActualUserID: 1, Role: 'SuperAdmin' };
        next();
    });
    app.use('/api/invoices', require('../routes/invoices'));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(async () => {
        await new Promise(resolve => server.close(resolve));
        await closePool();
    });

    const baseUrl = `http://127.0.0.1:${server.address().port}/api/invoices`;
    const nextRes = await fetch(`${baseUrl}/next-number?year=2026`);
    const nextBody = await nextRes.json();
    assert.equal(nextRes.status, 200);
    assert.match(nextBody.nextInvoiceNumber, /^INV-2026-AG1-\d{4}$/);
    const requestedSequence = Number(nextBody.nextInvoiceNumber.split('-').pop());
    const legacySuggestedNumber = `INV-2026-${String(requestedSequence).padStart(4, '0')}`;

    const createInvoice = (invoiceNumber = legacySuggestedNumber) => fetch(baseUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            CustomerID: customerId,
            InvoiceNumber: invoiceNumber,
            InvoiceDate: '2026-12-10',
            Items: [{ ItemName: 'Test item', Quantity: 1, UnitPrice: 100 }],
            PaidAmount: 0
        })
    });

    const invalidRes = await createInvoice('INV-2025-0001');
    assert.equal(invalidRes.status, 400);

    const firstRes = await createInvoice();
    const firstBody = await firstRes.json();
    assert.equal(firstRes.status, 200, firstBody.error);
    assert.equal(firstBody.data.InvoiceNumber, nextBody.nextInvoiceNumber);

    const secondRes = await createInvoice();
    const secondBody = await secondRes.json();
    assert.equal(secondRes.status, 200, secondBody.error);
    assert.equal(
        secondBody.data.InvoiceNumber,
        `INV-2026-AG1-${String(requestedSequence + 1).padStart(4, '0')}`
    );
    assert.equal(
        db.prepare(`
            SELECT COUNT(*) AS count FROM Invoices
            WHERE InvoiceNumber IN (?, ?)
        `).get(firstBody.data.InvoiceNumber, secondBody.data.InvoiceNumber).count,
        2
    );
});

test('LAN update bundle supports validated byte-range resume', async (t) => {
    const express = require('express');
    await initDatabase();
    const db = getDb();
    ensureSync(db);
    const previousConfig = db.prepare(`
        SELECT SyncEnabled, SyncRole, MasterUrl, SyncKey, LanUpdateEnabled
        FROM LanSyncConfig WHERE ConfigID = 1
    `).get();
    db.prepare(`
        UPDATE LanSyncConfig
        SET SyncEnabled = 1, SyncRole = 'MASTER', SyncKey = 'range-test-key', LanUpdateEnabled = 1
        WHERE ConfigID = 1
    `).run();
    invalidateSyncConfigCache();

    const app = express();
    app.use((req, res, next) => {
        req.user = { UserID: 1, ActualUserID: 1, Role: 'SuperAdmin' };
        next();
    });
    app.use('/api/sync', require('../routes/sync'));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    t.after(async () => {
        await new Promise((resolve) => server.close(resolve));
        db.prepare(`
            UPDATE LanSyncConfig
            SET SyncEnabled = ?, SyncRole = ?, MasterUrl = ?, SyncKey = ?, LanUpdateEnabled = ?
            WHERE ConfigID = 1
        `).run(
            previousConfig.SyncEnabled,
            previousConfig.SyncRole,
            previousConfig.MasterUrl,
            previousConfig.SyncKey,
            previousConfig.LanUpdateEnabled
        );
        invalidateSyncConfigCache();
        await closePool();
    });

    const url = `http://127.0.0.1:${server.address().port}/api/sync/update-bundle`;
    const headers = { 'X-Sync-Key': 'range-test-key' };
    const fullResponse = await fetch(url, { headers });
    assert.equal(fullResponse.status, 200);
    const etag = fullResponse.headers.get('etag');
    const fullBundle = Buffer.from(await fullResponse.arrayBuffer());
    const offset = Math.floor(fullBundle.length / 2);

    const resumedResponse = await fetch(url, {
        headers: { ...headers, Range: `bytes=${offset}-`, 'If-Range': etag }
    });
    assert.equal(resumedResponse.status, 206);
    assert.equal(resumedResponse.headers.get('content-range'), `bytes ${offset}-${fullBundle.length - 1}/${fullBundle.length}`);
    assert.deepEqual(Buffer.from(await resumedResponse.arrayBuffer()), fullBundle.subarray(offset));

    const staleResponse = await fetch(url, {
        headers: { ...headers, Range: `bytes=${offset}-`, 'If-Range': '"stale-bundle"' }
    });
    assert.equal(staleResponse.status, 200);
    assert.deepEqual(Buffer.from(await staleResponse.arrayBuffer()), fullBundle);
});

test('LAN Agent verification returns the current Staff page permissions', async (t) => {
    const express = require('express');
    const bcrypt = require('bcryptjs');
    await initDatabase();
    const db = getDb();
    ensureSync(db);
    const previousConfig = db.prepare(`
        SELECT SyncEnabled, SyncRole, SyncKey, SyncUserId AS SavedSyncUserId
        FROM LanSyncConfig WHERE ConfigID = 1
    `).get();
    const username = 'staff_permission_agent_test';
    const passwordHash = await bcrypt.hash('agent-test-password', 4);
    const permissions = ['dashboard', 'accounts'];

    db.prepare(`
        INSERT INTO Users (Username, PasswordHash, ShopName, OwnerName, Role, ParentUserID, IsActive, PermissionsJson)
        VALUES (?, ?, 'Main Shop', 'Permission Agent', 'Staff', 1, 1, ?)
    `).run(username, passwordHash, JSON.stringify(permissions));
    db.prepare(`
        UPDATE LanSyncConfig
        SET SyncEnabled = 1, SyncRole = 'MASTER', SyncKey = '928471', SyncUserID = 1
        WHERE ConfigID = 1
    `).run();
    invalidateSyncConfigCache();

    const app = express();
    app.use(express.json());
    app.use('/api/sync', require('../routes/sync'));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    t.after(async () => {
        await new Promise((resolve) => server.close(resolve));
        db.prepare('DELETE FROM Users WHERE Username = ?').run(username);
        db.prepare(`
            UPDATE LanSyncConfig
            SET SyncEnabled = ?, SyncRole = ?, SyncKey = ?, SyncUserID = ?
            WHERE ConfigID = 1
        `).run(
            previousConfig.SyncEnabled,
            previousConfig.SyncRole,
            previousConfig.SyncKey,
            previousConfig.SavedSyncUserId
        );
        invalidateSyncConfigCache();
        await closePool();
    });

    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/sync/verify-agent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: '928471', username, password: 'agent-test-password' })
    });
    const data = await response.json();

    assert.equal(response.status, 200);
    assert.equal(data.user.role, 'Staff');
    assert.equal(data.user.parentUserId, 1);
    assert.deepEqual(data.user.permissions, permissions);
});

test('LAN Agent refreshes stale Staff permissions from the connected Master', async (t) => {
    const express = require('express');
    await initDatabase();
    const db = getDb();
    ensureSync(db);
    const previousConfig = db.prepare(`
        SELECT SyncEnabled, SyncRole, MasterUrl, SyncKey, SyncUserId AS SavedSyncUserId, AgentCode
        FROM LanSyncConfig WHERE ConfigID = 1
    `).get();
    const username = 'staff_permission_refresh_test';
    const stalePermissions = ['dashboard'];
    const latestPermissions = ['dashboard', 'accounts', 'settings'];
    const insert = db.prepare(`
        INSERT INTO Users (Username, PasswordHash, ShopName, OwnerName, Role, ParentUserID, IsActive, PermissionsJson)
        VALUES (?, 'hash', 'Old Shop', 'Old Name', 'Staff', 1, 1, ?)
    `).run(username, JSON.stringify(stalePermissions));
    const staffUserId = Number(insert.lastInsertRowid);

    const masterApp = express();
    masterApp.use(express.json());
    masterApp.post('/api/sync/agent-profile', (req, res) => {
        assert.equal(req.headers['x-sync-key'], 'refresh-test-key');
        assert.equal(req.body.username, username);
        res.json({
            success: true,
            user: {
                username,
                shopName: 'Latest Shop',
                ownerName: 'Latest Name',
                role: 'Staff',
                parentUserId: 1,
                permissions: latestPermissions
            }
        });
    });
    const masterServer = masterApp.listen(0, '127.0.0.1');
    await new Promise((resolve) => masterServer.once('listening', resolve));

    db.prepare(`
        UPDATE LanSyncConfig
        SET SyncEnabled = 1, SyncRole = 'AGENT', MasterUrl = ?, SyncKey = 'refresh-test-key',
            SyncUserId = 1, AgentCode = 'AG1'
        WHERE ConfigID = 1
    `).run(`http://127.0.0.1:${masterServer.address().port}`);
    invalidateSyncConfigCache();

    const agentApp = express();
    agentApp.use(express.json());
    agentApp.use((req, res, next) => {
        req.user = {
            UserID: 1,
            ActualUserID: staffUserId,
            Username: username,
            Role: 'Staff'
        };
        next();
    });
    agentApp.use('/api/sync', require('../routes/sync'));
    const agentServer = agentApp.listen(0, '127.0.0.1');
    await new Promise((resolve) => agentServer.once('listening', resolve));

    t.after(async () => {
        await Promise.all([
            new Promise((resolve) => masterServer.close(resolve)),
            new Promise((resolve) => agentServer.close(resolve))
        ]);
        db.prepare('DELETE FROM Users WHERE UserID = ?').run(staffUserId);
        db.prepare(`
            UPDATE LanSyncConfig
            SET SyncEnabled = ?, SyncRole = ?, MasterUrl = ?, SyncKey = ?, SyncUserId = ?, AgentCode = ?
            WHERE ConfigID = 1
        `).run(
            previousConfig.SyncEnabled,
            previousConfig.SyncRole,
            previousConfig.MasterUrl,
            previousConfig.SyncKey,
            previousConfig.SavedSyncUserId,
            previousConfig.AgentCode
        );
        invalidateSyncConfigCache();
        await closePool();
    });

    const response = await fetch(`http://127.0.0.1:${agentServer.address().port}/api/sync/refresh-agent-profile`, {
        method: 'POST'
    });
    const data = await response.json();

    assert.equal(response.status, 200);
    assert.equal(data.refreshed, true);
    assert.deepEqual(data.user.Permissions, latestPermissions);
    const updatedUser = db.prepare('SELECT PermissionsJson, ShopName, OwnerName FROM Users WHERE UserID = ?').get(staffUserId);
    assert.deepEqual(JSON.parse(updatedUser.PermissionsJson), latestPermissions);
    assert.equal(updatedUser.ShopName, 'Latest Shop');
    assert.equal(updatedUser.OwnerName, 'Latest Name');
});
