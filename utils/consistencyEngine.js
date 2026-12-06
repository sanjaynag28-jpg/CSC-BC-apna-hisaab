/**
 * utils/consistencyEngine.js
 * ---------------------------------------------------------------------------
 * Lightweight Background Self-Heal & DB Consistency Engine
 * - Fixes missing KhataEntries SourceModule/SourceID
 * - Reconciles any drifted Account, Customer, or Party balances from ledgers
 * - Ensures active UniversalTxnRegistry rows have valid SNCode
 * ---------------------------------------------------------------------------
 */

const { getDb } = require('../database/db');

let timer = null;
let running = false;

function runConsistencyPass() {
    if (running) return { ok: false, skipped: true };
    running = true;
    const stats = { khataFixed: 0, accountsFixed: 0, customersFixed: 0, partiesFixed: 0, snFixed: 0 };

    try {
        const db = getDb();
        if (!db || db.open === false) return { ok: false, skipped: true };
        const runTx = db.transaction(() => {
            // 1. Backfill any KhataEntries missing SourceModule / SourceID
            try {
                const kInfo = db.prepare(`
                    UPDATE "KhataEntries"
                    SET "SourceModule" = 'Khata', "SourceID" = "KhataID"
                    WHERE "SourceModule" IS NULL OR "SourceID" IS NULL
                `).run();
                stats.khataFixed = Number(kInfo.changes || 0);
            } catch (_) { }

            // 2. Ensure non-pending UniversalTxnRegistry rows have SNCode populated
            try {
                const sInfo = db.prepare(`
                    UPDATE "UniversalTxnRegistry"
                    SET "SNCode" = 'SN-' || "GlobalSerialNo"
                    WHERE "IsActive" = 1
                      AND IFNULL("SyncStatus", 'SYNCED') <> 'PENDING_SN'
                      AND ("SNCode" IS NULL OR "SNCode" = '' OR "SNCode" LIKE 'TXN-%')
                `).run();
                stats.snFixed = Number(sInfo.changes || 0);
            } catch (_) { }

            // 2b. On Agent PC, repair any cross-user AccountID links left by older sync versions
            try {
                const { getSyncConfigSync } = require('../database/syncSchema');
                const cfg = getSyncConfigSync(db);
                if (cfg && cfg.syncEnabled && cfg.syncRole === 'AGENT' && Number(cfg.syncUserId) > 1) {
                    const { repairAgentCrossUserAccountLinks } = require('./lanSync');
                    repairAgentCrossUserAccountLinks(db, cfg.syncUserId);
                }
            } catch (_) { }

            // 3. Reconcile drifted Account balances (only update rows with > 0.01 drift)
            try {
                const accs = db.prepare('SELECT "AccountID", "UserID", "OpeningBalance", "CurrentBalance" FROM "Accounts" WHERE "IsActive" = 1').all();
                const updAcc = db.prepare(`UPDATE "Accounts" SET "CurrentBalance" = ?, "UpdatedAt" = datetime('now', 'localtime') WHERE "AccountID" = ?`);
                for (const a of accs) {
                    const accId = a.AccountID;
                    const accUid = Number(a.UserID || 1);
                    const opening = Number(a.OpeningBalance || 0);
                    const ledgerRow = db.prepare(`
                        SELECT
                            IFNULL((SELECT SUM(Amount) FROM Transactions WHERE AccountID = ? AND UserID = ? AND TransType IN ('Income', 'Loan Received', 'Loan Recovery') AND IsDeleted = 0), 0) +
                            IFNULL((SELECT SUM(Amount) FROM Transactions WHERE ToAccountID = ? AND UserID = ? AND TransType = 'Transfer' AND IsDeleted = 0), 0) -
                            IFNULL((SELECT SUM(Amount) FROM Transactions WHERE AccountID = ? AND UserID = ? AND TransType IN ('Expense', 'Loan Given', 'Loan Repay') AND IsDeleted = 0), 0) -
                            IFNULL((SELECT SUM(Amount) FROM Transactions WHERE AccountID = ? AND UserID = ? AND TransType = 'Transfer' AND IsDeleted = 0), 0) AS NetLedger
                    `).get(accId, accUid, accId, accUid, accId, accUid, accId, accUid);
                    const bcCashRow = db.prepare(`
                        SELECT
                            IFNULL((SELECT SUM(CASE
                                WHEN ServiceType IN ('Cash Deposit', 'Money Transfer') THEN Amount
                                WHEN ServiceType = 'Cash Withdrawal' THEN -Amount
                                WHEN ServiceType = 'QR Pay' AND QROperation = 'Cash Given to Customer' THEN -Amount
                                WHEN ServiceType = 'QR Pay' AND QROperation = 'Send - Cash Taken from Customer' THEN Amount
                                ELSE 0 END) FROM BCTransactions WHERE CashAccountID = ? AND UserID = ? AND Status = 'Success'), 0) +
                            IFNULL((SELECT SUM(IFNULL(b.CustomerCharge, 0)) FROM BCTransactions b WHERE b.CashAccountID = ? AND b.UserID = ? AND b.Status = 'Success' AND NOT EXISTS (SELECT 1 FROM KhataEntries k WHERE k.BCID = b.BCID AND k.EntryType = 'Gave')), 0) AS NetBCCash
                    `).get(accId, accUid, accId, accUid);
                    const bcPortalRow = db.prepare(`
                        SELECT
                            IFNULL((SELECT SUM(CASE
                                WHEN ServiceType = 'Cash Withdrawal' THEN Amount
                                WHEN ServiceType = 'QR Pay' AND QROperation IN ('Cash Given to Customer', 'Deposit/Payment') THEN Amount
                                WHEN ServiceType = 'QR Pay' AND QROperation IN ('Send - Cash Taken from Customer', 'Send - Direct Transfer') THEN -Amount
                                WHEN ServiceType IN ('Cash Deposit', 'Money Transfer') THEN -Amount
                                ELSE 0 END) + SUM(IFNULL(CommissionEarned, 0)) FROM BCTransactions WHERE PortalAccountID = ? AND UserID = ? AND Status = 'Success'), 0) AS NetBCPortal
                    `).get(accId, accUid);
                    const expected = Math.round((opening + Number(ledgerRow?.NetLedger || 0) + Number(bcCashRow?.NetBCCash || 0) + Number(bcPortalRow?.NetBCPortal || 0)) * 100) / 100;
                    const current = Number(a.CurrentBalance || 0);
                    if (Math.abs(expected - current) > 0.01) {
                        updAcc.run(expected, accId);
                        stats.accountsFixed++;
                    }
                }
            } catch (_) { }

            // 4. Reconcile drifted Customer balances
            try {
                const custs = db.prepare('SELECT "CustomerID", "OpeningBalance", "CurrentBalance" FROM "Customers" WHERE "IsActive" = 1').all();
                const updCust = db.prepare(`UPDATE "Customers" SET "CurrentBalance" = ?, "BalanceType" = ?, "UpdatedAt" = datetime('now', 'localtime') WHERE "CustomerID" = ?`);
                for (const c of custs) {
                    const cid = c.CustomerID;
                    const opening = Number(c.OpeningBalance || 0);
                    const hasOpeningRow = db.prepare(`SELECT COUNT(*) AS cnt FROM KhataEntries WHERE CustomerID = ? AND ReferenceNo = 'OPENING-BAL'`).get(cid);
                    const hasOpening = (hasOpeningRow?.cnt || 0) > 0;
                    const balRow = db.prepare(`
                        SELECT
                            IFNULL((SELECT SUM(Amount) FROM KhataEntries WHERE CustomerID = ? AND EntryType = 'Gave'), 0) AS TotalGave,
                            IFNULL((SELECT SUM(Amount) FROM KhataEntries WHERE CustomerID = ? AND EntryType = 'Got'), 0) AS TotalGot
                    `).get(cid, cid);
                    const g = Number(balRow?.TotalGave || 0);
                    const got = Number(balRow?.TotalGot || 0);
                    const expected = Math.round((hasOpening ? (g - got) : (opening + g - got)) * 100) / 100;
                    const current = Number(c.CurrentBalance || 0);
                    if (Math.abs(expected - current) > 0.01) {
                        const bType = expected > 0 ? 'ToReceive' : (expected < 0 ? 'ToPay' : 'Settled');
                        updCust.run(expected, bType, cid);
                        stats.customersFixed++;
                    }
                }
            } catch (_) { }

            // 5. Reconcile drifted Party balances
            try {
                const parties = db.prepare('SELECT "PartyID", "OpeningBalance", "CurrentBalance" FROM "Parties" WHERE "IsActive" = 1').all();
                const updParty = db.prepare(`UPDATE "Parties" SET "CurrentBalance" = ?, "UpdatedAt" = datetime('now', 'localtime') WHERE "PartyID" = ?`);
                for (const p of parties) {
                    const pid = p.PartyID;
                    const opening = Number(p.OpeningBalance || 0);
                    const pRow = db.prepare(`
                        SELECT
                            IFNULL((SELECT SUM(Amount) FROM Transactions WHERE PartyID = ? AND TransType = 'Loan Given' AND IsDeleted = 0), 0) -
                            IFNULL((SELECT SUM(Amount) FROM Transactions WHERE PartyID = ? AND TransType = 'Loan Recovery' AND IsDeleted = 0), 0) -
                            IFNULL((SELECT SUM(Amount) FROM Transactions WHERE PartyID = ? AND TransType = 'Loan Received' AND IsDeleted = 0), 0) +
                            IFNULL((SELECT SUM(Amount) FROM Transactions WHERE PartyID = ? AND TransType = 'Loan Repay' AND IsDeleted = 0), 0) AS NetBalance
                    `).get(pid, pid, pid, pid);
                    const expected = Math.round((opening + Number(pRow?.NetBalance || 0)) * 100) / 100;
                    const current = Number(p.CurrentBalance || 0);
                    if (Math.abs(expected - current) > 0.01) {
                        updParty.run(expected, pid);
                        stats.partiesFixed++;
                    }
                }
            } catch (_) { }
        });

        runTx();
        const totalFixed = stats.khataFixed + stats.accountsFixed + stats.customersFixed + stats.partiesFixed + stats.snFixed;
        if (totalFixed > 0) {
            console.log(`🛡️ [ConsistencyEngine] Auto-reconciled: khata=${stats.khataFixed}, accounts=${stats.accountsFixed}, customers=${stats.customersFixed}, parties=${stats.partiesFixed}, sn=${stats.snFixed}`);
        }
        return { ok: true, stats, totalFixed };
    } catch (err) {
        console.warn('⚠️ [ConsistencyEngine] Non-fatal pass error:', err.message);
        return { ok: false, error: err.message };
    } finally {
        running = false;
    }
}

function startConsistencyEngine(intervalMs = 15 * 60 * 1000) {
    if (timer) clearInterval(timer);
    const bootTimer = setTimeout(() => { runConsistencyPass(); }, 15000);
    if (typeof bootTimer.unref === 'function') bootTimer.unref();
    timer = setInterval(() => { runConsistencyPass(); }, Math.max(60000, intervalMs));
    if (typeof timer.unref === 'function') timer.unref();
}

module.exports = {
    runConsistencyPass,
    startConsistencyEngine
};
