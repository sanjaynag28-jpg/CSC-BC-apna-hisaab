const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmbc-lansync-test-'));
process.env.CMBC_DB_PATH = path.join(tmpDir, 'test_lansync.db');
process.env.CMBC_DEFER_DB_INIT = '1';

const { getDb, query, initDatabase, closePool, getBaseDbPath, getReplicaDbPath, getActiveDbPath, switchActiveDb, readSyncMode } = require('../database/db');
const { runWithActor } = require('../utils/requestContext');
const { getSyncConfigSync } = require('../database/syncSchema');
const { ensureSyncSchema } = require('../database/syncSchema');
const { repairAgentCrossUserAccountLinks, recalculateBalancesAfterSync, syncAndRefreshSn } = require('../utils/lanSync');
const { ensureSyncSchema: ensureSync, invalidateSyncConfigCache } = require('../database/syncSchema');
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

test('Actor tracking stamps UpdatedByName on updates/deletes and LanUpdateEnabled toggles cleanly', async (t) => {
    t.after(async () => {
        await closePool();
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { }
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
