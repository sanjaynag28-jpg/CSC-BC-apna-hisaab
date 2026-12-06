const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmbc-lansync-test-'));
process.env.CMBC_DB_PATH = path.join(tmpDir, 'test_lansync.db');
process.env.CMBC_DEFER_DB_INIT = '1';

const { getDb, initDatabase, closePool } = require('../database/db');
const { ensureSyncSchema } = require('../database/syncSchema');
const { repairAgentCrossUserAccountLinks, recalculateBalancesAfterSync } = require('../utils/lanSync');
const { runConsistencyPass } = require('../utils/consistencyEngine');

test('LAN sync cross-user AccountID repair & consistency engine keep balances isolated and accurate', async (t) => {
    await initDatabase();
    const db = getDb();
    ensureSyncSchema(db);

    t.after(async () => {
        await closePool();
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { }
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
