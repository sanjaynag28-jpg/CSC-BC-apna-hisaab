/**
 * utils/lanSync.js
 * ---------------------------------------------------------------------------
 * Opt-in Master <-> Agent 2-Way LAN Sync Engine
 * - Single-user PCs (SyncEnabled = 0 / SyncRole = 'STANDALONE') do zero work.
 * - Master allocates official sequential SNCode & ModuleCode for Agent PENDING_SN rows.
 * - Foreign keys (CustomerID, AccountID, PartyID, CategoryID) are mapped via SyncUUID.
 * ---------------------------------------------------------------------------
 */

const os = require('os');
const { getDb } = require('../database/db');
const { SYNC_TABLES, ensureSyncSchema, getSyncConfigSync, invalidateSyncConfigCache } = require('../database/syncSchema');

const MODULE_PREFIXES = {
    CSCApplications: { mod: 'CSC', prefix: 'CSC' },
    BCTransactions: { mod: 'BC', prefix: 'BC' },
    Transactions: { mod: 'Cashbook', prefix: 'CB' },
    KhataEntries: { mod: 'Khata', prefix: 'KH' },
    Invoices: { mod: 'Invoices', prefix: 'INV' },
    Bills: { mod: 'Bills', prefix: 'BIL' },
    BillPayments: { mod: 'BillPay', prefix: 'BP' },
    ServiceRecords: { mod: 'Service', prefix: 'SRV' },
    UCLUpdates: { mod: 'UCL', prefix: 'UCL' },
    PACEntries: { mod: 'PAC', prefix: 'PAC' }
};

let syncTimer = null;
let syncInFlight = false;

// Large-dataset safety: one exchange should stay well below the 50 MB JSON body
// limit, so a first/very large sync is split table-by-table. The HTTP timeout
// is generous because a full initial sync can legitimately take a while on Wi-Fi.
const SYNC_HTTP_TIMEOUT_MS = 60000;
const MAX_SINGLE_PAYLOAD_BYTES = 6 * 1024 * 1024;
const MAX_ROWS_PER_TABLE = 100000;
const DELETE_APPLY_PASSES = 3;

function getExistingTablesSet(db) {
    return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name));
}

function getTableColumns(db, table) {
    return db.prepare(`PRAGMA table_info("${table}")`).all().map(c => c.name);
}

function getNowLocalSql(db) {
    return db.prepare("SELECT datetime('now', 'localtime') AS now").get().now;
}

const SOURCE_MODULE_PARENT_MAP = {
    BillPay: { table: 'BillPayments', pk: 'PaymentID' },
    CSC: { table: 'CSCApplications', pk: 'AppID' },
    Invoices: { table: 'Invoices', pk: 'InvoiceID' },
    BC: { table: 'BCTransactions', pk: 'BCID' },
    UCL: { table: 'UCLUpdates', pk: 'UCLID' },
    Khata: { table: 'KhataEntries', pk: 'KhataID' },
    Bills: { table: 'Bills', pk: 'BillID' }
};

function attachFkSyncUUIDs(db, def, row, existing) {
    const fkMap = {};
    for (const fk of def.fks) {
        const fkVal = row[fk.col];
        if (fkVal !== null && fkVal !== undefined && existing.has(fk.ref)) {
            const refRow = db.prepare(`SELECT "SyncUUID" FROM "${fk.ref}" WHERE "${fk.refPk}" = ?`).get(fkVal);
            if (refRow && refRow.SyncUUID) fkMap[fk.col] = refRow.SyncUUID;
        }
    }
    if (def.table === 'Transactions' && row.SourceModule && row.SourceID) {
        const pInfo = SOURCE_MODULE_PARENT_MAP[row.SourceModule];
        if (pInfo && existing.has(pInfo.table)) {
            const pRow = db.prepare(`SELECT "SyncUUID" FROM "${pInfo.table}" WHERE "${pInfo.pk}" = ?`).get(row.SourceID);
            if (pRow && pRow.SyncUUID) row.__sourceSyncUUID = pRow.SyncUUID;
        }
    }
    row.__fkSyncUUIDs = fkMap;
    return row;
}

function collectDeltaRows(db, since, scopeUserId = 1, includePendingOnly = false, allowedTables = null, dirtyOnly = false) {
    const existing = getExistingTablesSet(db);
    const allowed = Array.isArray(allowedTables) && allowedTables.length ? new Set(allowedTables) : null;
    const out = {};

    for (const def of SYNC_TABLES) {
        if (def.table === 'UniversalTxnRegistry') continue;
        if (allowed && !allowed.has(def.table)) continue;
        if (!existing.has(def.table)) continue;

        const colsSet = new Set(getTableColumns(db, def.table));
        let sql = `SELECT * FROM "${def.table}" WHERE "SyncUUID" IS NOT NULL AND "SyncUUID" <> ''`;
        const params = [];
        if (colsSet.has('UserID')) {
            sql += ` AND "UserID" = ?`;
            params.push(scopeUserId);
        }
        if (dirtyOnly) {
            if (colsSet.has('SyncDirty')) sql += ` AND ("SyncDirty" = 1 OR "SyncStatus" = 'PENDING_SN')`;
        } else if (includePendingOnly) {
            sql += ` AND "SyncStatus" = 'PENDING_SN'`;
        } else if (since) {
            // >= avoids losing a row written in the same second as the watermark.
            // Upserts are idempotent, so an overlap is safe.
            sql += ` AND ("UpdatedAt" >= ? OR "SyncStatus" = 'PENDING_SN')`;
            params.push(since);
        }
        sql += ` ORDER BY "${def.pk}" ASC LIMIT ${MAX_ROWS_PER_TABLE}`;

        const rows = db.prepare(sql).all(...params);
        if (!rows.length) continue;

        // Attach FK SyncUUIDs so target PC can map local integer IDs safely
        for (const row of rows) {
            attachFkSyncUUIDs(db, def, row, existing);
        }
        out[def.table] = rows;
    }
    return out;
}

function findNaturalMatch(db, table, row, colsSet, targetUserId) {
    const hasUid = colsSet.has('UserID');
    const uidSql = hasUid ? ' AND "UserID" = ?' : '';
    const uidArgs = hasUid ? [targetUserId] : [];
    try {
        if (table === 'Categories' && row.CategoryName) {
            return db.prepare(`SELECT "CategoryID" AS id, "SyncUUID" FROM "Categories" WHERE LOWER(TRIM("CategoryName")) = LOWER(TRIM(?))${uidSql} LIMIT 1`).get(row.CategoryName, ...uidArgs);
        }
        if (table === 'Accounts' && row.AccountName) {
            return db.prepare(`SELECT "AccountID" AS id, "SyncUUID" FROM "Accounts" WHERE LOWER(TRIM("AccountName")) = LOWER(TRIM(?))${uidSql} LIMIT 1`).get(row.AccountName, ...uidArgs);
        }
        if (table === 'Customers') {
            const aad = String(row.AadhaarNumber || '').replace(/\D/g, '');
            if (aad.length === 12) {
                const m = db.prepare(`SELECT "CustomerID" AS id, "SyncUUID" FROM "Customers" WHERE REPLACE(REPLACE(IFNULL("AadhaarNumber",''),' ',''),'-','') = ? AND "IsActive" = 1${uidSql} LIMIT 1`).get(aad, ...uidArgs);
                if (m) return m;
            }
        }
        if (table === 'Parties' && row.PartyName) {
            return db.prepare(`SELECT "PartyID" AS id, "SyncUUID" FROM "Parties" WHERE LOWER(TRIM("PartyName")) = LOWER(TRIM(?))${uidSql} LIMIT 1`).get(row.PartyName, ...uidArgs);
        }
        if (table === 'PACEntries' && row.PACCode && colsSet.has('PACCode')) {
            return db.prepare(`SELECT "PACID" AS id, "SyncUUID" FROM "PACEntries" WHERE "PACCode" = ? AND "IsDeleted" = 0${uidSql} LIMIT 1`).get(row.PACCode, ...uidArgs);
        }
    } catch (_) { }
    return null;
}

function allocateOfficialSnOnMaster(db, table, localId, row) {
    const meta = MODULE_PREFIXES[table];
    if (!meta) return null;

    const maxRes = db.prepare('SELECT COALESCE(MAX("ModuleSerialNo"), 0) + 1 AS nextMod FROM "UniversalTxnRegistry" WHERE "SourceModule" = ?').get(meta.mod);
    const nextMod = maxRes?.nextMod || 1;
    const moduleCode = `${meta.prefix}-${nextMod}`;

    const entityName = (row.CustomerName || row.ApplicantName || row.ConsumerName || row.PartyName || row.ServiceName || row.Description || row.PACCode || '').toString().slice(0, 150);
    const amount = parseFloat(row.Amount || row.TotalAmount || row.NetAmount || row.WalletDeduction || 0) || 0;
    const transDate = row.TransDate || row.EntryDate || row.PaymentDate || row.CreatedAt || getNowLocalSql(db);
    const agentCode = row.AgentCode || null;

    const ins = db.prepare(`
        INSERT INTO "UniversalTxnRegistry" (
            "SourceModule", "RecordID", "ModuleSerialNo", "ModuleCode",
            "EntityName", "Amount", "TransDate", "CreatedAt", "UserID", "IsActive",
            "AgentCode", "SyncStatus"
        ) VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now', 'localtime')), ?, 1, ?, 'SYNCED')
    `).run(meta.mod, localId, nextMod, moduleCode, entityName, amount, String(transDate), row.CreatedAt || null, row.UserID || 1, agentCode);

    const gsn = Number(ins.lastInsertRowid);
    const snCode = `SN-${gsn}`;
    db.prepare('UPDATE "UniversalTxnRegistry" SET "SNCode" = ? WHERE "GlobalSerialNo" = ?').run(snCode, gsn);

    const tblCols = new Set(getTableColumns(db, table));
    const sets = [];
    const vals = [];
    if (tblCols.has('GlobalSerialNo')) { sets.push('"GlobalSerialNo" = ?'); vals.push(gsn); }
    if (tblCols.has('SNCode')) { sets.push('"SNCode" = ?'); vals.push(snCode); }
    if (tblCols.has('ModuleCode')) { sets.push('"ModuleCode" = ?'); vals.push(moduleCode); }
    if (tblCols.has('DocCode')) { sets.push('"DocCode" = ?'); vals.push(moduleCode); }
    if (tblCols.has('ModuleCodeSerial')) { sets.push('"ModuleCodeSerial" = ?'); vals.push(moduleCode); }
    if (tblCols.has('SerialNo') && table === 'UCLUpdates') { sets.push('"SerialNo" = ?'); vals.push(snCode); }
    if (tblCols.has('SyncStatus')) { sets.push('"SyncStatus" = ?'); vals.push('SYNCED'); }
    if (sets.length > 0) {
        const def = SYNC_TABLES.find(d => d.table === table);
        vals.push(localId);
        db.prepare(`UPDATE "${table}" SET ${sets.join(', ')} WHERE "${def.pk}" = ?`).run(...vals);
    }

    return { table, syncUUID: row.SyncUUID, globalSerialNo: gsn, snCode, moduleCode };
}

function upsertIncomingRows(db, incomingMap, isMaster, targetUserId = 1, stampUpdatedAt = null) {
    const existing = getExistingTablesSet(db);
    const confirmedNumbers = [];
    const rejected = {};
    let appliedCount = 0;

    for (const def of SYNC_TABLES) {
        if (def.table === 'UniversalTxnRegistry') continue;
        const rows = incomingMap?.[def.table];
        if (!Array.isArray(rows) || !rows.length || !existing.has(def.table)) continue;

        const cols = getTableColumns(db, def.table);
        const colsSet = new Set(cols);

        for (const row of rows) {
            const syncUUID = String(row.SyncUUID || '').trim();
            if (!syncUUID) continue;

            // Map foreign keys via SyncUUID
            const mapped = { ...row };
            delete mapped.__fkSyncUUIDs;
            delete mapped.__sourceSyncUUID;
            delete mapped[def.pk];
            if (colsSet.has('UserID')) mapped.UserID = targetUserId;
            if (colsSet.has('SyncDirty')) mapped.SyncDirty = 0;
            const originalIncomingUpd = String(mapped.UpdatedAt || '');
            // Master stamps every applied Agent row with its own clock so all
            // other Agents receive a consistent delta regardless of clock skew.
            if (isMaster && stampUpdatedAt) mapped.UpdatedAt = stampUpdatedAt;

            if (row.__fkSyncUUIDs) {
                for (const fk of def.fks) {
                    const fkUuid = row.__fkSyncUUIDs[fk.col];
                    if (fkUuid && existing.has(fk.ref)) {
                        const refCols = new Set(getTableColumns(db, fk.ref));
                        const refMatch = refCols.has('UserID')
                            ? db.prepare(`SELECT "${fk.refPk}" AS id FROM "${fk.ref}" WHERE "SyncUUID" = ? AND "UserID" = ? LIMIT 1`).get(fkUuid, targetUserId)
                            : db.prepare(`SELECT "${fk.refPk}" AS id FROM "${fk.ref}" WHERE "SyncUUID" = ? LIMIT 1`).get(fkUuid);
                        if (refMatch) mapped[fk.col] = refMatch.id;
                    }
                }
            }
            if (def.table === 'Transactions' && row.__sourceSyncUUID && mapped.SourceModule) {
                const pInfo = SOURCE_MODULE_PARENT_MAP[mapped.SourceModule];
                if (pInfo && existing.has(pInfo.table)) {
                    const pCols = new Set(getTableColumns(db, pInfo.table));
                    const pMatch = pCols.has('UserID')
                        ? db.prepare(`SELECT "${pInfo.pk}" AS id FROM "${pInfo.table}" WHERE "SyncUUID" = ? AND "UserID" = ? LIMIT 1`).get(row.__sourceSyncUUID, targetUserId)
                        : db.prepare(`SELECT "${pInfo.pk}" AS id FROM "${pInfo.table}" WHERE "SyncUUID" = ? LIMIT 1`).get(row.__sourceSyncUUID);
                    if (pMatch) mapped.SourceID = pMatch.id;
                }
            }

            const uidCheckSql = colsSet.has('UserID') ? ' AND "UserID" = ?' : '';
            const uidCheckArgs = colsSet.has('UserID') ? [syncUUID, targetUserId] : [syncUUID];
            let existingRow = db.prepare(`SELECT "${def.pk}" AS id, "UpdatedAt", "SyncStatus" FROM "${def.table}" WHERE "SyncUUID" = ?${uidCheckSql} LIMIT 1`).get(...uidCheckArgs);
            if (!existingRow) {
                const nat = findNaturalMatch(db, def.table, mapped, colsSet, targetUserId);
                if (nat) {
                    existingRow = { id: nat.id, UpdatedAt: null, SyncStatus: 'SYNCED' };
                    // Link natural match with incoming SyncUUID only if local has none
                    if (!nat.SyncUUID) {
                        db.prepare(`UPDATE "${def.table}" SET "SyncUUID" = ? WHERE "${def.pk}" = ?`).run(syncUUID, nat.id);
                    }
                }
            }

            const allowedCols = cols.filter(c => c !== def.pk && Object.prototype.hasOwnProperty.call(mapped, c));
            if (!allowedCols.length) continue;

            if (!existingRow) {
                const colSql = allowedCols.map(c => `"${c}"`).join(', ');
                const phSql = allowedCols.map(() => '?').join(', ');
                const vals = allowedCols.map(c => mapped[c]);
                let res = null;
                try {
                    res = db.prepare(`INSERT INTO "${def.table}" (${colSql}) VALUES (${phSql})`).run(...vals);
                } catch (insErr) {
                    // Handle multi-tenant UNIQUE(SourceModule, SourceID, LineType) collision on Transactions
                    if (def.table === 'Transactions' && /UNIQUE constraint failed/i.test(insErr.message) && colsSet.has('SourceID')) {
                        const sidIdx = allowedCols.indexOf('SourceID');
                        if (sidIdx >= 0) {
                            vals[sidIdx] = (Number(mapped.SourceID || 0) || 0) + (targetUserId * 1000000);
                            try {
                                res = db.prepare(`INSERT INTO "${def.table}" (${colSql}) VALUES (${phSql})`).run(...vals);
                            } catch (_) { continue; }
                        } else {
                            continue;
                        }
                    } else {
                        continue;
                    }
                }
                const newId = Number(res.lastInsertRowid);
                appliedCount++;

                if (isMaster && (mapped.SyncStatus === 'PENDING_SN' || String(mapped.SNCode || '').startsWith('PENDING-'))) {
                    const conf = allocateOfficialSnOnMaster(db, def.table, newId, { ...mapped, SyncUUID: syncUUID });
                    if (conf) confirmedNumbers.push(conf);
                }
            } else {
                const incomingUpd = originalIncomingUpd;
                const localUpd = String(existingRow.UpdatedAt || '');
                const isPendingOnMaster = isMaster && (mapped.SyncStatus === 'PENDING_SN' || String(mapped.SNCode || '').startsWith('PENDING-'));

                if (isPendingOnMaster && existingRow.SyncStatus === 'SYNCED') {
                    // Master already allocated an official SN for this row (e.g. retried Agent push).
                    // Never overwrite Master's SYNCED row with PENDING_SN; echo confirmed SN back to Agent.
                    try {
                        const cur = db.prepare(`SELECT * FROM "${def.table}" WHERE "${def.pk}" = ?`).get(existingRow.id);
                        if (cur) {
                            confirmedNumbers.push({
                                table: def.table,
                                syncUUID,
                                globalSerialNo: cur.GlobalSerialNo || null,
                                snCode: cur.SNCode || null,
                                moduleCode: cur.ModuleCode || null
                            });
                            if (localUpd && (!incomingUpd || localUpd > incomingUpd)) {
                                attachFkSyncUUIDs(db, def, cur, existing);
                                cur.__forceApply = true;
                                (rejected[def.table] = rejected[def.table] || []).push(cur);
                            }
                        }
                    } catch (_) { }
                } else if (row.__forceApply || !localUpd || incomingUpd >= localUpd || isPendingOnMaster) {
                    const updCols = allowedCols.filter(c => c !== 'SyncUUID');
                    if (updCols.length) {
                        const setSql = updCols.map(c => `"${c}" = ?`).join(', ');
                        const vals = updCols.map(c => mapped[c]);
                        vals.push(existingRow.id);
                        db.prepare(`UPDATE "${def.table}" SET ${setSql} WHERE "${def.pk}" = ?`).run(...vals);
                        appliedCount++;
                    }
                    if (isPendingOnMaster && existingRow.SyncStatus !== 'SYNCED') {
                        const conf = allocateOfficialSnOnMaster(db, def.table, existingRow.id, { ...mapped, SyncUUID: syncUUID });
                        if (conf) confirmedNumbers.push(conf);
                    }
                } else {
                    // The Master's copy is newer. Echo it back so the Agent
                    // converges instead of keeping its rejected local version.
                    if (isMaster) {
                        try {
                            const full = db.prepare(`SELECT * FROM "${def.table}" WHERE "${def.pk}" = ?`).get(existingRow.id);
                            if (full) {
                                attachFkSyncUUIDs(db, def, full, existing);
                                full.__forceApply = true;
                                (rejected[def.table] = rejected[def.table] || []).push(full);
                            }
                        } catch (_) { }
                    }
                }
            }
        }
    }

    return { appliedCount, confirmedNumbers, rejected };
}

function collectTombstones(db, since, scopeUserId = null, allowedTables = null, unsyncedOnly = false) {
    try {
        const existing = getExistingTablesSet(db);
        const allowed = Array.isArray(allowedTables) && allowedTables.length ? new Set(allowedTables) : null;
        const where = ['"TableName" <> ?'];
        const params = ['UniversalTxnRegistry'];

        if (unsyncedOnly) {
            where.push('"SyncedAt" IS NULL');
        } else if (since) {
            where.push('"DeletedAt" >= ?');
            params.push(since);
        }
        if (scopeUserId !== null && scopeUserId !== undefined) {
            where.push('("UserID" = ? OR "UserID" IS NULL)');
            params.push(Number(scopeUserId) || 1);
        }
        if (allowed) {
            const names = [...allowed].filter(t => existing.has(t));
            if (!names.length) return [];
            where.push(`"TableName" IN (${names.map(() => '?').join(',')})`);
            params.push(...names);
        }

        const sql = `SELECT "TombstoneID", "TableName", "SyncUUID", "UserID", "AgentCode", "DeletedAt" FROM "SyncTombstones"`
            + (where.length ? ' WHERE ' + where.join(' AND ') : '')
            + ` ORDER BY "TombstoneID" ASC LIMIT ${MAX_ROWS_PER_TABLE}`;
        return db.prepare(sql).all(...params);
    } catch (_) {
        return [];
    }
}

function applyIncomingTombstones(db, tombstones, targetUserId = 1, isMaster = false) {
    const list = Array.isArray(tombstones)
        ? tombstones.filter(t => t && t.TableName && t.SyncUUID)
        : [];
    if (!list.length) return 0;

    const existing = getExistingTablesSet(db);
    const defs = new Map(SYNC_TABLES.map(d => [d.table, d]));
    const valid = list.filter(t => t.TableName !== 'UniversalTxnRegistry' && existing.has(t.TableName) && defs.has(t.TableName));
    if (!valid.length) return 0;

    let deleted = 0;
    // Suppress the AFTER DELETE trigger while replaying peer deletions, otherwise
    // the two PCs would keep echoing the same tombstone forever.
    let prevSuppress = 0;
    try {
        prevSuppress = Number(db.prepare('SELECT "Suppress" FROM "SyncApplyGuard" WHERE "GuardID" = 1').get()?.Suppress || 0);
    } catch (_) { }
    db.prepare('UPDATE "SyncApplyGuard" SET "Suppress" = 1 WHERE "GuardID" = 1').run();
    try {
        let pending = valid.slice();
        for (let pass = 0; pass < DELETE_APPLY_PASSES && pending.length; pass++) {
            const retry = [];
            for (const t of pending) {
                const uuid = String(t.SyncUUID).trim();
                if (!uuid) continue;
                try {
                    const res = db.prepare(`DELETE FROM "${t.TableName}" WHERE "SyncUUID" = ?`).run(uuid);
                    if (res.changes) deleted++;
                } catch (_) {
                    // Most likely a foreign-key child still exists; retry after siblings.
                    retry.push(t);
                }
            }
            pending = retry;
        }

        // The Master is the hub: remember peer deletions so every other Agent
        // also receives them on its next pull.
        if (isMaster) {
            const now = getNowLocalSql(db);
            const ins = db.prepare(`
                INSERT OR IGNORE INTO "SyncTombstones" ("TableName", "SyncUUID", "UserID", "AgentCode", "DeletedAt")
                VALUES (?, ?, ?, ?, ?)
            `);
            for (const t of valid) {
                try { ins.run(t.TableName, String(t.SyncUUID).trim(), targetUserId, t.AgentCode || null, now); } catch (_) { }
            }
        }
    } finally {
        db.prepare('UPDATE "SyncApplyGuard" SET "Suppress" = ? WHERE "GuardID" = 1').run(prevSuppress ? 1 : 0);
    }
    return deleted;
}

function repairAgentCrossUserAccountLinks(db, agentUserId) {
    const uid = Number(agentUserId || 0);
    if (!uid || uid <= 1) return 0;
    let fixed = 0;
    try {
        const userAccs = db.prepare('SELECT "AccountID", "AccountType", "AccountName" FROM "Accounts" WHERE "UserID" = ? ORDER BY "IsActive" DESC, "AccountID" ASC').all(uid);
        if (!userAccs.length) return 0;
        const cashAcc = userAccs.find(a => /cash/i.test(a.AccountType || '') || /cash|galla/i.test(a.AccountName || '')) || userAccs[0];
        const bankAcc = userAccs.find(a => /bank|portal|wallet/i.test(a.AccountType || '') && a.AccountID !== cashAcc.AccountID) || userAccs[0];

        const targets = [
            { table: 'BCTransactions', col: 'CashAccountID', targetId: cashAcc.AccountID },
            { table: 'BCTransactions', col: 'PortalAccountID', targetId: bankAcc.AccountID },
            { table: 'Transactions', col: 'AccountID', targetId: cashAcc.AccountID },
            { table: 'Transactions', col: 'ToAccountID', targetId: bankAcc.AccountID },
            { table: 'BillPayments', col: 'CashAccountID', targetId: cashAcc.AccountID },
            { table: 'BillPayments', col: 'WalletAccountID', targetId: bankAcc.AccountID },
            { table: 'CSCApplications', col: 'AccountID', targetId: cashAcc.AccountID },
            { table: 'ServiceRecords', col: 'CashAccountID', targetId: cashAcc.AccountID },
            { table: 'ServiceRecords', col: 'AccountID', targetId: bankAcc.AccountID }
        ];

        for (const t of targets) {
            try {
                const info = db.prepare(`
                    UPDATE "${t.table}"
                    SET "${t.col}" = ?
                    WHERE "UserID" = ?
                      AND "${t.col}" IS NOT NULL
                      AND "${t.col}" NOT IN (SELECT "AccountID" FROM "Accounts" WHERE "UserID" = ?)
                `).run(t.targetId, uid, uid);
                fixed += Number(info.changes || 0);
            } catch (_) { }
        }
    } catch (_) { }
    return fixed;
}

function recalculateBalancesAfterSync(db, incomingRows, deletedCount = 0, forceAll = false) {
    const ledgerTouched = Boolean(
        forceAll ||
        deletedCount > 0 ||
        (incomingRows && (
            (incomingRows.Transactions && incomingRows.Transactions.length) ||
            (incomingRows.BCTransactions && incomingRows.BCTransactions.length) ||
            (incomingRows.KhataEntries && incomingRows.KhataEntries.length) ||
            (incomingRows.BillPayments && incomingRows.BillPayments.length) ||
            (incomingRows.Invoices && incomingRows.Invoices.length)
        ))
    );
    if (!ledgerTouched) return;
    try {
        const accs = db.prepare('SELECT "AccountID", "UserID", "OpeningBalance" FROM "Accounts"').all();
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
            const bal = Math.round((opening + Number(ledgerRow?.NetLedger || 0) + Number(bcCashRow?.NetBCCash || 0) + Number(bcPortalRow?.NetBCPortal || 0)) * 100) / 100;
            updAcc.run(bal, accId);
        }

        const custs = db.prepare('SELECT "CustomerID", "OpeningBalance" FROM "Customers"').all();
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
            const bal = Math.round((hasOpening ? (g - got) : (opening + g - got)) * 100) / 100;
            const bType = bal > 0 ? 'ToReceive' : (bal < 0 ? 'ToPay' : 'Settled');
            updCust.run(bal, bType, cid);
        }

        const parties = db.prepare('SELECT "PartyID", "OpeningBalance" FROM "Parties"').all();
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
            const pBal = Math.round((opening + Number(pRow?.NetBalance || 0)) * 100) / 100;
            updParty.run(pBal, pid);
        }
    } catch (_) { }
}

function readMasterShopProfile(db, masterUserId = 1) {
    try {
        const uid = Number(masterUserId || 1);
        const settingsMap = {};
        try {
            const rows = db.prepare('SELECT "SettingKey", "SettingValue" FROM "SystemSettings" WHERE IFNULL("UserID", 1) = ?').all(uid);
            for (const r of rows) {
                if (r && r.SettingKey) settingsMap[r.SettingKey] = r.SettingValue ?? '';
            }
        } catch (_) { }

        let shopName = null;
        let mobileNumber = null;
        try {
            const u = db.prepare('SELECT "ShopName", "MobileNumber", "SettingsJson" FROM "Users" WHERE "UserID" = ? LIMIT 1').get(uid);
            if (u) {
                if (u.SettingsJson) {
                    try {
                        const parsed = JSON.parse(u.SettingsJson);
                        if (parsed && typeof parsed === 'object') Object.assign(settingsMap, parsed);
                    } catch (_) { }
                }
                if (u.ShopName) {
                    shopName = u.ShopName;
                    settingsMap.ShopName = u.ShopName;
                }
                if (u.MobileNumber) {
                    mobileNumber = u.MobileNumber;
                    settingsMap.ShopPhone = u.MobileNumber;
                }
            }
        } catch (_) { }

        return { shopName, mobileNumber, settingsMap };
    } catch (_) {
        return null;
    }
}

function applyMasterShopProfileOnAgent(db, agentUserId, profile) {
    if (!profile || !profile.settingsMap) return;
    try {
        const targetIds = [Number(agentUserId || 1)];
        const map = profile.settingsMap || {};
        const shopName = profile.shopName || map.ShopName || null;
        const mobileNumber = profile.mobileNumber || map.ShopPhone || null;

        const updStmt = db.prepare('UPDATE "SystemSettings" SET "SettingValue" = ?, "UpdatedAt" = datetime(\'now\', \'localtime\') WHERE IFNULL("UserID", 1) = ? AND "SettingKey" = ?');
        const insStmt = db.prepare('INSERT INTO "SystemSettings" ("SettingKey", "SettingValue", "SettingGroup", "UserID", "UpdatedAt") VALUES (?, ?, \'Shop\', ?, datetime(\'now\', \'localtime\'))');

        for (const uid of targetIds) {
            try {
                const u = db.prepare('SELECT "SettingsJson" FROM "Users" WHERE "UserID" = ? LIMIT 1').get(uid);
                if (u) {
                    let curJson = {};
                    if (u.SettingsJson) {
                        try { curJson = JSON.parse(u.SettingsJson) || {}; } catch (_) { curJson = {}; }
                    }
                    const merged = { ...curJson, ...map };
                    db.prepare(`
                        UPDATE "Users"
                        SET "ShopName" = COALESCE(?, "ShopName"),
                            "MobileNumber" = COALESCE(?, "MobileNumber"),
                            "SettingsJson" = ?,
                            "UpdatedAt" = datetime('now', 'localtime')
                        WHERE "UserID" = ?
                    `).run(shopName, mobileNumber, JSON.stringify(merged), uid);
                }
            } catch (_) { }

            for (const [k, v] of Object.entries(map)) {
                if (!k) continue;
                const valStr = v === undefined || v === null ? '' : String(v);
                const info = updStmt.run(valStr, uid, k);
                if (!info.changes) {
                    insStmt.run(k, valStr, uid);
                }
            }
        }
    } catch (_) { }
}

function processMasterExchange(body, meta = {}) {
    const db = getDb();
    ensureSyncSchema(db);
    const cfg = getSyncConfigSync(db);
    const masterUserId = cfg.syncUserId || 1;
    const serverNow = getNowLocalSql(db);
    const since = body?.since || null;
    const incomingRows = body?.rows || {};
    const incomingTombstones = body?.tombstones || [];
    const allowedTables = Array.isArray(body?.tables) && body.tables.length
        ? body.tables.filter(t => SYNC_TABLES.some(d => d.table === t && d.table !== 'UniversalTxnRegistry'))
        : null;

    const tx = db.transaction(() => {
        let prevSuppress = 0;
        try {
            prevSuppress = Number(db.prepare('SELECT "Suppress" FROM "SyncApplyGuard" WHERE "GuardID" = 1').get()?.Suppress || 0);
        } catch (_) { }
        db.prepare('UPDATE "SyncApplyGuard" SET "Suppress" = 1 WHERE "GuardID" = 1').run();
        let appliedCount = 0;
        let confirmedNumbers = [];
        let deletedCount = 0;
        let rejectedRows = {};
        try {
            const up = upsertIncomingRows(db, incomingRows, true, masterUserId, serverNow);
            appliedCount = up.appliedCount;
            confirmedNumbers = up.confirmedNumbers;
            rejectedRows = up.rejected || {};
            deletedCount = applyIncomingTombstones(db, incomingTombstones, masterUserId, true);
            recalculateBalancesAfterSync(db, incomingRows, deletedCount);
        } finally {
            db.prepare('UPDATE "SyncApplyGuard" SET "Suppress" = ? WHERE "GuardID" = 1').run(prevSuppress ? 1 : 0);
        }
        const serverRows = collectDeltaRows(db, since, masterUserId, false, allowedTables);
        // Rows the Master rejected (its copy is newer) must still travel back so
        // the Agent overwrites its stale local edit instead of diverging.
        for (const [tbl, rows] of Object.entries(rejectedRows)) {
            if (!Array.isArray(rows) || !rows.length) continue;
            if (allowedTables && !allowedTables.includes(tbl)) continue;
            const list = serverRows[tbl] || (serverRows[tbl] = []);
            const seen = new Set(list.map(r => r.SyncUUID));
            for (const r of rows) {
                if (r && r.SyncUUID && !seen.has(r.SyncUUID)) { list.push(r); seen.add(r.SyncUUID); }
            }
        }
        const serverTombstones = collectTombstones(db, since, null, allowedTables);
        db.prepare(`UPDATE "LanSyncConfig" SET "LastSyncAt" = ?, "LastPeerStatus" = 'ONLINE', "LastSyncSummary" = ? WHERE "ConfigID" = 1`)
            .run(serverNow, `Synced ${appliedCount} incoming, deleted ${deletedCount}, issued ${confirmedNumbers.length} SNs`);
        invalidateSyncConfigCache();

        const agentCode = String(body?.agentCode || '').trim().toUpperCase();
        const username = String(body?.username || '').trim();
        const pcName = String(body?.pcName || '').trim() || 'Agent-PC';
        const lastIp = String(meta.ip || '').replace(/^::ffff:/, '');
        const peerKey = `${pcName}::${agentCode || username || lastIp}`;
        if (agentCode || username || pcName) {
            let entryCount = 0;
            try {
                if (agentCode) {
                    const r = db.prepare(`SELECT COUNT(*) AS cnt FROM "UniversalTxnRegistry" WHERE "AgentCode" = ? AND "IsActive" = 1`).get(agentCode);
                    entryCount = r?.cnt || 0;
                }
            } catch (_) { }
            try {
                db.prepare(`
                    INSERT INTO "LanSyncPeers" ("PeerKey", "AgentCode", "Username", "PcName", "LastIp", "EntryCount", "LastSyncAt", "UpdatedAt")
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT("PeerKey") DO UPDATE SET
                        "AgentCode" = excluded."AgentCode",
                        "Username" = excluded."Username",
                        "PcName" = excluded."PcName",
                        "LastIp" = excluded."LastIp",
                        "EntryCount" = excluded."EntryCount",
                        "LastSyncAt" = excluded."LastSyncAt",
                        "UpdatedAt" = excluded."UpdatedAt"
                `).run(peerKey, agentCode, username, pcName, lastIp, entryCount, serverNow, serverNow);
            } catch (_) { }
        }

        const shopProfile = readMasterShopProfile(db, masterUserId);
        let masterVersion = null;
        try {
            const vJson = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '..', 'version.json'), 'utf8'));
            masterVersion = vJson.version || null;
        } catch (_) { }
        return {
            serverNow,
            appliedCount,
            deletedCount,
            confirmedNumbers,
            serverRows,
            tombstones: serverTombstones,
            shopProfile,
            masterVersion,
            lanUpdateEnabled: cfg.lanUpdateEnabled !== false
        };
    });

    return tx();
}

function applyConfirmedNumbersOnAgent(db, confirmedNumbers) {
    if (!Array.isArray(confirmedNumbers) || !confirmedNumbers.length) return 0;
    let updated = 0;

    for (const item of confirmedNumbers) {
        const def = SYNC_TABLES.find(d => d.table === item.table);
        if (!def || !item.syncUUID) continue;
        const row = db.prepare(`SELECT "${def.pk}" AS id FROM "${def.table}" WHERE "SyncUUID" = ? LIMIT 1`).get(item.syncUUID);
        if (!row) continue;

        const cols = new Set(getTableColumns(db, def.table));
        const sets = [];
        const vals = [];
        if (cols.has('GlobalSerialNo')) { sets.push('"GlobalSerialNo" = ?'); vals.push(item.globalSerialNo); }
        if (cols.has('SNCode')) { sets.push('"SNCode" = ?'); vals.push(item.snCode); }
        if (cols.has('ModuleCode')) { sets.push('"ModuleCode" = ?'); vals.push(item.moduleCode); }
        if (cols.has('DocCode')) { sets.push('"DocCode" = ?'); vals.push(item.moduleCode); }
        if (cols.has('ModuleCodeSerial')) { sets.push('"ModuleCodeSerial" = ?'); vals.push(item.moduleCode); }
        if (cols.has('SerialNo') && def.table === 'UCLUpdates') { sets.push('"SerialNo" = ?'); vals.push(item.snCode); }
        if (cols.has('SyncStatus')) { sets.push('"SyncStatus" = ?'); vals.push('SYNCED'); }
        if (sets.length) {
            vals.push(row.id);
            db.prepare(`UPDATE "${def.table}" SET ${sets.join(', ')} WHERE "${def.pk}" = ?`).run(...vals);
            updated++;
        }

        const meta = MODULE_PREFIXES[def.table];
        if (meta) {
            try {
                db.prepare(`
                    UPDATE "UniversalTxnRegistry"
                    SET "SNCode" = ?, "ModuleCode" = ?, "SyncStatus" = 'SYNCED'
                    WHERE "SourceModule" = ? AND "RecordID" = ?
                `).run(item.snCode, item.moduleCode, meta.mod, row.id);
            } catch (_) { }
        }
    }
    return updated;
}

// Clear the dirty flag only for the exact row versions that the Master accepted.
// If the row was edited again while the HTTP request was in flight its UpdatedAt
// changed, so it stays dirty and is pushed again next cycle.
function markRowsPushed(db, sentMap) {
    if (!sentMap) return 0;
    let cleared = 0;
    let prev = 0;
    try {
        prev = Number(db.prepare('SELECT "Suppress" FROM "SyncApplyGuard" WHERE "GuardID" = 1').get()?.Suppress || 0);
    } catch (_) { }
    db.prepare('UPDATE "SyncApplyGuard" SET "Suppress" = 1 WHERE "GuardID" = 1').run();
    try {
        for (const [table, rows] of Object.entries(sentMap)) {
            if (!Array.isArray(rows) || !rows.length) continue;
            if (!SYNC_TABLES.some(d => d.table === table)) continue;
            try {
                const stmt = db.prepare(`UPDATE "${table}" SET "SyncDirty" = 0 WHERE "SyncUUID" = ? AND IFNULL("UpdatedAt", '') = ?`);
                for (const r of rows) {
                    if (!r || !r.SyncUUID) continue;
                    cleared += stmt.run(String(r.SyncUUID), String(r.UpdatedAt || '')).changes;
                }
            } catch (_) { }
        }
    } finally {
        db.prepare('UPDATE "SyncApplyGuard" SET "Suppress" = ? WHERE "GuardID" = 1').run(prev ? 1 : 0);
    }
    return cleared;
}

function markTombstonesSynced(db, tombstones) {
    if (!Array.isArray(tombstones) || !tombstones.length) return 0;
    let n = 0;
    try {
        const now = getNowLocalSql(db);
        const stmt = db.prepare(`UPDATE "SyncTombstones" SET "SyncedAt" = ? WHERE "TableName" = ? AND "SyncUUID" = ? AND "SyncedAt" IS NULL`);
        for (const t of tombstones) {
            if (!t || !t.TableName || !t.SyncUUID) continue;
            n += stmt.run(now, t.TableName, String(t.SyncUUID)).changes;
        }
    } catch (_) { }
    return n;
}

async function runAgentSyncCycle(options = {}) {
    if (syncInFlight) return { ok: false, skipped: true, reason: 'already_running' };
    const httpTimeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : SYNC_HTTP_TIMEOUT_MS;
    const db = getDb();
    ensureSyncSchema(db);
    const cfg = getSyncConfigSync(db);

    if (!cfg.syncEnabled || cfg.syncRole !== 'AGENT' || !cfg.masterUrl) {
        return { ok: false, skipped: true, reason: 'not_agent' };
    }

    syncInFlight = true;
    try {
        const agentUserId = cfg.syncUserId || 1;
        let agentUsername = '';
        try {
            const u = db.prepare('SELECT "Username" FROM "Users" WHERE "UserID" = ? LIMIT 1').get(agentUserId);
            agentUsername = u?.Username || '';
        } catch (_) { }

        // Push is driven by the per-row SyncDirty flag, not by a wall-clock
        // watermark, so a wrong/skewed system clock can never skip local edits.
        const pullSince = cfg.lastSyncAt || null;
        const pushNow = getNowLocalSql(db);
        const localRows = collectDeltaRows(db, null, agentUserId, false, null, true);
        const localTombstones = collectTombstones(db, null, agentUserId, null, true);

        const approxBytes = Buffer.byteLength(JSON.stringify({ rows: localRows, tombstones: localTombstones }));
        const mustChunk = !pullSince || approxBytes > MAX_SINGLE_PAYLOAD_BYTES;
        const plans = mustChunk
            ? SYNC_TABLES
                .filter(def => def.table !== 'UniversalTxnRegistry')
                .map(def => ({
                    tables: [def.table],
                    rows: localRows[def.table] ? { [def.table]: localRows[def.table] } : {},
                    tombstones: localTombstones.filter(t => t.TableName === def.table)
                }))
            : [{ tables: null, rows: localRows, tombstones: localTombstones }];

        let pullWatermark = null;
        let totalApplied = 0;
        let totalConfirmed = 0;
        let totalDeleted = 0;
        let lastError = null;
        let seenMasterVersion = null;
        let seenLanUpdateEnabled = false;

        for (const plan of plans) {
            const body = {
                agentCode: cfg.agentCode,
                username: agentUsername,
                pcName: os.hostname() || 'Agent-PC',
                since: pullSince,
                tables: plan.tables,
                rows: plan.rows,
                tombstones: plan.tombstones
            };

            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), httpTimeoutMs);
            let resp = null;
            try {
                resp = await fetch(`${cfg.masterUrl}/api/sync/exchange`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'X-Sync-Key': cfg.syncKey || ''
                    },
                    body: JSON.stringify(body),
                    signal: ctrl.signal
                });
            } catch (err) {
                lastError = err;
                break;
            } finally {
                clearTimeout(timer);
            }

            if (!resp.ok) {
                const errJson = await resp.json().catch(() => ({}));
                lastError = new Error(errJson.error || `HTTP ${resp.status}`);
                break;
            }

            const payload = await resp.json();
            const applyTx = db.transaction(() => {
                let prev = 0;
                try { prev = Number(db.prepare('SELECT "Suppress" FROM "SyncApplyGuard" WHERE "GuardID" = 1').get()?.Suppress || 0); } catch (_) { }
                db.prepare('UPDATE "SyncApplyGuard" SET "Suppress" = 1 WHERE "GuardID" = 1').run();
                try {
                    const confirmedCount = applyConfirmedNumbersOnAgent(db, payload.confirmedNumbers || []);
                    const { appliedCount } = upsertIncomingRows(db, payload.serverRows || {}, false, agentUserId);
                    const deletedCount = applyIncomingTombstones(db, payload.tombstones || [], agentUserId, false);
                    const repairedLinks = repairAgentCrossUserAccountLinks(db, agentUserId);
                    recalculateBalancesAfterSync(db, payload.serverRows || {}, deletedCount, repairedLinks > 0);
                    if (payload.shopProfile) {
                        applyMasterShopProfileOnAgent(db, agentUserId, payload.shopProfile);
                    }
                    return { confirmedCount, appliedCount, deletedCount };
                } finally {
                    db.prepare('UPDATE "SyncApplyGuard" SET "Suppress" = ? WHERE "GuardID" = 1').run(prev ? 1 : 0);
                }
            });
            const res = applyTx();
            // Master accepted this batch: clear dirty only for the exact versions
            // we sent, so a mid-sync edit stays dirty and is retried.
            markRowsPushed(db, plan.rows);
            markTombstonesSynced(db, plan.tombstones);
            totalApplied += res.appliedCount;
            totalConfirmed += res.confirmedCount;
            totalDeleted += res.deletedCount;
            // Use the EARLIEST server clock as the next pull watermark. Later
            // plans may have run after a change to an earlier table, so starting
            // from the first timestamp guarantees nothing is skipped.
            if (!pullWatermark && payload.serverNow) pullWatermark = payload.serverNow;
            if (payload.masterVersion) seenMasterVersion = payload.masterVersion;
            if (payload.lanUpdateEnabled !== undefined) seenLanUpdateEnabled = Boolean(payload.lanUpdateEnabled);
        }

        if (lastError) {
            const msg = String(lastError?.message || lastError);
            db.prepare(`UPDATE "LanSyncConfig" SET "LastPeerStatus" = ? WHERE "ConfigID" = 1`).run(`ERROR: ${msg}`);
            invalidateSyncConfigCache();
            return { ok: false, offline: /abort|fetch|network|timeout|failed/i.test(msg), error: msg };
        }

        const summary = `Pulled ${totalApplied}, deleted ${totalDeleted}, confirmed ${totalConfirmed} SNs`;
        db.prepare(`
            UPDATE "LanSyncConfig"
            SET "LastSyncAt" = ?, "LastPushAt" = ?, "LastPeerStatus" = 'ONLINE', "LastSyncSummary" = ?
            WHERE "ConfigID" = 1
        `).run(pullWatermark || pullSince || getNowLocalSql(db), pushNow, summary);
        invalidateSyncConfigCache();
        if (onSyncApplied && (totalApplied > 0 || totalConfirmed > 0 || totalDeleted > 0)) {
            try { onSyncApplied({ appliedCount: totalApplied, confirmedCount: totalConfirmed, deletedCount: totalDeleted }); } catch (_) { }
        }
        if (cfg.lanUpdateEnabled !== false && seenLanUpdateEnabled && seenMasterVersion) {
            try {
                const autoUpdater = require('./autoUpdater');
                const localInfo = autoUpdater.getLocalVersionInfo();
                if (autoUpdater.isUpdateAvailable(localInfo.version, seenMasterVersion)) {
                    setImmediate(() => {
                        autoUpdater.runSilentAutoUpdate({ stageOnly: true, restartOnUpdate: false }).catch(() => { });
                    });
                }
            } catch (_) { }
        }
        return { ok: true, appliedCount: totalApplied, confirmedCount: totalConfirmed, deletedCount: totalDeleted };
    } catch (err) {
        try {
            db.prepare(`UPDATE "LanSyncConfig" SET "LastPeerStatus" = 'OFFLINE' WHERE "ConfigID" = 1`).run();
            invalidateSyncConfigCache();
        } catch (_) { }
        return { ok: false, offline: true, error: String(err?.message || err) };
    } finally {
        syncInFlight = false;
    }
}

function getPendingSnCount(db) {
    try {
        const r = db.prepare(`SELECT COUNT(*) AS cnt FROM "UniversalTxnRegistry" WHERE "SyncStatus" = 'PENDING_SN'`).get();
        return r?.cnt || 0;
    } catch (_) {
        return 0;
    }
}

// Total local work still waiting to reach the Master (Agent view).
// IMPORTANT: this must mirror exactly what runAgentSyncCycle() will push:
// - only tables in SYNC_TABLES that have a SyncDirty column (UniversalTxnRegistry is
//   never pushed on its own and would otherwise show thousands of false pending rows)
// - only rows with a SyncUUID (rows without one cannot be matched on the Master)
// - only the configured sync user's rows (that is the scope collectDeltaRows uses)
// A row waiting for an official serial number is already included in the dirty
// count, so it must not be added twice.
function getPendingSyncCount(db, cfgOverride = null) {
    let dirty = 0;
    let tombstones = 0;
    let pendingSn = 0;

    try {
        const cfg = cfgOverride || getSyncConfigSync(db);
        const scopeUserId = Number(cfg?.syncUserId || 1);

        for (const def of SYNC_TABLES) {
            if (def.table === 'UniversalTxnRegistry') continue;
            try {
                const cols = db.prepare(`PRAGMA table_info("${def.table}")`).all().map(c => String(c.name).toLowerCase());
                if (!cols.includes('syncdirty')) continue;

                const where = [
                    `"SyncUUID" IS NOT NULL`,
                    `"SyncUUID" <> ''`,
                    `("SyncDirty" = 1 OR "SyncStatus" = 'PENDING_SN')`
                ];
                const params = [];
                if (cols.includes('userid')) {
                    where.push(`"UserID" = ?`);
                    params.push(scopeUserId);
                }
                const whereSql = where.join(' AND ');

                const r = db.prepare(`SELECT COUNT(*) AS cnt FROM "${def.table}" WHERE ${whereSql}`).get(...params);
                dirty += Number(r?.cnt || 0);

                if (cols.includes('syncstatus')) {
                    const snWhere = where.filter(w => !w.includes('PENDING_SN'));
                    snWhere.push(`"SyncStatus" = 'PENDING_SN'`);
                    const snParams = params.slice();
                    const sn = db.prepare(`SELECT COUNT(*) AS cnt FROM "${def.table}" WHERE ${snWhere.join(' AND ')}`).get(...snParams);
                    pendingSn += Number(sn?.cnt || 0);
                }
            } catch (_) { }
        }

        try {
            const t = db.prepare(`
                SELECT COUNT(*) AS cnt FROM "SyncTombstones"
                WHERE "SyncedAt" IS NULL
                  AND ("UserID" = ? OR "UserID" IS NULL)
            `).get(scopeUserId);
            tombstones = Number(t?.cnt || 0);
        } catch (_) { }
    } catch (_) { }

    return { dirty, tombstones, pendingSn, total: dirty + tombstones };
}

let onSyncApplied = null;
let syncSoonTimer = null;

function setSyncAppliedListener(fn) {
    onSyncApplied = typeof fn === 'function' ? fn : null;
}

function triggerAgentSyncSoon(delayMs = 400) {
    try {
        const db = getDb();
        const cfg = getSyncConfigSync(db);
        if (!cfg.syncEnabled || cfg.syncRole !== 'AGENT' || !cfg.masterUrl) return;
        if (syncSoonTimer) clearTimeout(syncSoonTimer);
        syncSoonTimer = setTimeout(() => {
            syncSoonTimer = null;
            runAgentSyncCycle().catch(() => { });
        }, Math.max(100, Number(delayMs) || 400));
        if (typeof syncSoonTimer.unref === 'function') syncSoonTimer.unref();
    } catch (_) { }
}

/**
 * Fast inline sync called right after an Agent transaction commits so the
 * HTTP response (and immediate Customer Slip) gets the Master's official SNCode
 * instead of PENDING-*, falling back cleanly within timeoutMs if Master is offline.
 */
async function syncAgentNowForSn(options = {}) {
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 1500;
    try {
        const db = getDb();
        const cfg = getSyncConfigSync(db);
        if (!cfg.syncEnabled || cfg.syncRole !== 'AGENT' || !cfg.masterUrl) {
            return { ok: false, skipped: true };
        }
        if (syncSoonTimer) {
            clearTimeout(syncSoonTimer);
            syncSoonTimer = null;
        }
        const deadline = Date.now() + timeoutMs;
        while (syncInFlight && Date.now() < deadline) {
            await new Promise(r => setTimeout(r, 40));
        }
        if (syncInFlight) return { ok: false, skipped: true, reason: 'in_flight_timeout' };
        const remaining = Math.max(400, deadline - Date.now());
        return await runAgentSyncCycle({ timeoutMs: remaining });
    } catch (err) {
        return { ok: false, offline: true, error: String(err?.message || err) };
    }
}

async function syncAndRefreshSn(table, pkCol, pkVal, targetObj, options = {}) {
    const syncRes = await syncAgentNowForSn(options);
    if (!table || !pkCol || !pkVal || !targetObj || typeof targetObj !== 'object') {
        return syncRes;
    }
    try {
        const db = getDb();
        const cols = new Set(getTableColumns(db, table));
        const selectCols = [];
        for (const c of ['GlobalSerialNo', 'SNCode', 'ModuleCode', 'DocCode', 'ModuleCodeSerial', 'SerialNo', 'SyncStatus']) {
            if (cols.has(c)) selectCols.push(`"${c}"`);
        }
        if (!selectCols.length) return syncRes;
        const row = db.prepare(`SELECT ${selectCols.join(', ')} FROM "${table}" WHERE "${pkCol}" = ? LIMIT 1`).get(pkVal);
        if (!row) return syncRes;

        const modCode = row.ModuleCode || row.DocCode || row.ModuleCodeSerial || null;
        if ('GlobalSerialNo' in targetObj || row.GlobalSerialNo != null) targetObj.GlobalSerialNo = row.GlobalSerialNo;
        if ('SNCode' in targetObj || row.SNCode != null) targetObj.SNCode = row.SNCode;
        if ('ModuleCode' in targetObj || modCode != null) targetObj.ModuleCode = modCode;
        if ('SyncStatus' in targetObj || row.SyncStatus != null) targetObj.SyncStatus = row.SyncStatus;
        if ('SerialNo' in targetObj && row.SerialNo != null) targetObj.SerialNo = row.SerialNo;

        if ('globalSerialNo' in targetObj) targetObj.globalSerialNo = row.GlobalSerialNo ?? targetObj.globalSerialNo;
        if ('snCode' in targetObj) targetObj.snCode = row.SNCode ?? targetObj.snCode;
        if ('moduleCode' in targetObj) targetObj.moduleCode = modCode ?? targetObj.moduleCode;
        if ('serialNo' in targetObj) targetObj.serialNo = (row.SNCode || row.SerialNo) ?? targetObj.serialNo;
    } catch (_) { }
    return syncRes;
}

function startLanSyncBackgroundLoop() {
    if (syncTimer) clearInterval(syncTimer);
    syncTimer = setInterval(() => {
        try {
            const db = getDb();
            const cfg = getSyncConfigSync(db);
            if (cfg.syncEnabled && cfg.syncRole === 'AGENT' && cfg.masterUrl) {
                runAgentSyncCycle().catch(() => { });
            }
        } catch (_) { }
    }, 15000);
    if (typeof syncTimer.unref === 'function') syncTimer.unref();
}

async function probeMasterBeacon(baseUrl) {
    try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 650);
        const r = await fetch(`${baseUrl}/api/sync/beacon`, { signal: ctrl.signal });
        clearTimeout(t);
        if (!r.ok) return null;
        const j = await r.json().catch(() => null);
        if (j && j.success && j.isMaster) {
            return {
                url: baseUrl,
                shopName: j.shopName || 'Main Server',
                pcName: j.pcName || baseUrl.replace(/^https?:\/\//, '')
            };
        }
    } catch (_) { }
    return null;
}

async function discoverMastersOnLan(port = 4000) {
    const ifaces = os.networkInterfaces();
    const localIps = new Set();
    const prefixes = new Set();

    for (const list of Object.values(ifaces)) {
        for (const info of (list || [])) {
            if (!info || info.internal || info.family !== 'IPv4') continue;
            localIps.add(info.address);
            const parts = info.address.split('.');
            if (parts.length === 4) prefixes.add(`${parts[0]}.${parts[1]}.${parts[2]}`);
        }
    }

    const candidates = [];
    for (const pfx of prefixes) {
        for (let i = 1; i <= 254; i++) {
            const ip = `${pfx}.${i}`;
            if (!localIps.has(ip)) candidates.push(`http://${ip}:${port}`);
        }
    }

    const masters = [];
    for (let i = 0; i < candidates.length; i += 45) {
        const batch = candidates.slice(i, i + 45);
        const found = await Promise.all(batch.map(probeMasterBeacon));
        for (const hit of found) {
            if (hit) masters.push(hit);
        }
    }
    return masters;
}

async function discoverMasterOnLan(port = 4000) {
    const list = await discoverMastersOnLan(port);
    return list.length ? list[0].url : null;
}

module.exports = {
    processMasterExchange,
    runAgentSyncCycle,
    getPendingSnCount,
    getPendingSyncCount,
    startLanSyncBackgroundLoop,
    discoverMasterOnLan,
    discoverMastersOnLan,
    collectDeltaRows,
    collectTombstones,
    applyIncomingTombstones,
    upsertIncomingRows,
    markRowsPushed,
    markTombstonesSynced,
    readMasterShopProfile,
    applyMasterShopProfileOnAgent,
    setSyncAppliedListener,
    triggerAgentSyncSoon,
    syncAgentNowForSn,
    syncAndRefreshSn,
    repairAgentCrossUserAccountLinks,
    recalculateBalancesAfterSync
};
