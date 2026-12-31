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
const dgram = require('dgram');
const { getDb, readSyncMode, updateSyncModeMeta } = require('../database/db');
const { SYNC_TABLES, ensureSyncSchema, getSyncConfigSync, invalidateSyncConfigCache } = require('../database/syncSchema');
const { isDummyPhone } = require('../database/customerAutoRegister');

const LAN_UDP_DISCOVERY_PORT = 41234;
const LAN_UDP_PING_MSG = 'CMBC_DISCOVER_V1';
const LAN_UDP_REPLY_TYPE = 'CMBC_MASTER_V1';
let udpBeaconSocket = null;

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
    BillPayments: { table: 'BillPayments', pk: 'PaymentID' },
    CSC: { table: 'CSCApplications', pk: 'AppID' },
    Invoices: { table: 'Invoices', pk: 'InvoiceID' },
    BC: { table: 'BCTransactions', pk: 'BCID' },
    UCL: { table: 'UCLUpdates', pk: 'UCLID' },
    Khata: { table: 'KhataEntries', pk: 'KhataID' },
    Bills: { table: 'Bills', pk: 'BillID' },
    PAC: { table: 'PACEntries', pk: 'PACID' }
};

function findSourceParent(db, sourceModule, sourceId, sourceSyncUUID, targetUserId = null) {
    let parent = SOURCE_MODULE_PARENT_MAP[String(sourceModule || '').trim()] || null;
    if (!parent && sourceModule && getExistingTablesSet(db).has('ServiceRecords')) {
        parent = { table: 'ServiceRecords', pk: 'RecordID' };
    }
    if (!parent || !getExistingTablesSet(db).has(parent.table)) return null;

    const cols = new Set(getTableColumns(db, parent.table));
    const selectedSerialCols = ['GlobalSerialNo', 'SNCode', 'ModuleCode', 'DocCode', 'ModuleCodeSerial']
        .filter(col => cols.has(col))
        .map(col => `"${col}"`)
        .join(', ');
    const userSql = targetUserId && cols.has('UserID') ? ' AND "UserID" = ?' : '';
    const params = sourceSyncUUID
        ? [String(sourceSyncUUID), ...(userSql ? [Number(targetUserId)] : [])]
        : [Number(sourceId), ...(userSql ? [Number(targetUserId)] : [])];
    const where = sourceSyncUUID ? '"SyncUUID" = ?' : `"${parent.pk}" = ?`;
    if (!sourceSyncUUID && parent.table === 'ServiceRecords') {
        params.splice(1, 0, String(sourceModule));
        const row = db.prepare(`
            SELECT "${parent.pk}" AS id, "SyncUUID"${selectedSerialCols ? `, ${selectedSerialCols}` : ''}
            FROM "${parent.table}"
            WHERE "${parent.pk}" = ? AND "ModuleCode" = ?${userSql}
            LIMIT 1
        `).get(...params);
        return row ? { ...row, __parentTable: parent.table } : null;
    }
    const row = db.prepare(`
        SELECT "${parent.pk}" AS id, "SyncUUID"${selectedSerialCols ? `, ${selectedSerialCols}` : ''}
        FROM "${parent.table}"
        WHERE ${where}${userSql}
        LIMIT 1
    `).get(...params);
    return row ? { ...row, __parentTable: parent.table } : null;
}

function findParentByTableSyncUUID(db, table, syncUUID, targetUserId = null) {
    const def = SYNC_TABLES.find(item => item.table === table);
    if (!def || !syncUUID || !getExistingTablesSet(db).has(table)) return null;
    const cols = new Set(getTableColumns(db, table));
    const serialCols = ['GlobalSerialNo', 'SNCode', 'ModuleCode', 'DocCode', 'ModuleCodeSerial']
        .filter(col => cols.has(col))
        .map(col => `"${col}"`)
        .join(', ');
    const userSql = targetUserId && cols.has('UserID') ? ' AND "UserID" = ?' : '';
    const params = [String(syncUUID)];
    if (userSql) params.push(Number(targetUserId));
    const row = db.prepare(`
        SELECT "${def.pk}" AS id, "SyncUUID"${serialCols ? `, ${serialCols}` : ''}
        FROM "${table}"
        WHERE "SyncUUID" = ?${userSql}
        LIMIT 1
    `).get(...params);
    return row ? { ...row, __parentTable: table } : null;
}

function getLinkedParentForRow(db, table, row, targetUserId = null) {
    const sourceModule = String(row.SourceModule || '').trim();
    const sourceId = row.SourceID;
    if (sourceModule && sourceId) {
        const parent = findSourceParent(
            db,
            sourceModule,
            sourceId,
            row.__sourceSyncUUID,
            targetUserId
        );
        if (parent) return parent;
    }

    if (table === 'KhataEntries') {
        const linkedParents = [
            ['BCID', 'BCTransactions', 'BCID'],
            ['CSCAppID', 'CSCApplications', 'AppID'],
            ['InvoiceID', 'Invoices', 'InvoiceID'],
            ['PaymentID', 'BillPayments', 'PaymentID']
        ];
        for (const [col, parentTable, parentPk] of linkedParents) {
            const fkUuid = row.__fkSyncUUIDs?.[col];
            const fkValue = row[col];
            if (!fkUuid && !fkValue) continue;
            const cols = new Set(getTableColumns(db, parentTable));
            const userSql = targetUserId && cols.has('UserID') ? ' AND "UserID" = ?' : '';
            const where = fkUuid ? '"SyncUUID" = ?' : `"${parentPk}" = ?`;
            const params = fkUuid ? [String(fkUuid)] : [Number(fkValue)];
            if (userSql) params.push(Number(targetUserId));
            const serialCols = ['GlobalSerialNo', 'SNCode', 'ModuleCode', 'DocCode', 'ModuleCodeSerial']
                .filter(name => cols.has(name))
                .map(name => `"${name}"`)
                .join(', ');
            const parent = db.prepare(`
                SELECT "${parentPk}" AS id, "SyncUUID"${serialCols ? `, ${serialCols}` : ''}
                FROM "${parentTable}"
                WHERE ${where}${userSql}
                LIMIT 1
            `).get(...params);
            if (parent) return { ...parent, __parentTable: parentTable };
        }
    }
    return null;
}

function attachFkSyncUUIDs(db, def, row, existing) {
    const fkMap = {};
    for (const fk of def.fks) {
        const fkVal = row[fk.col];
        if (fkVal !== null && fkVal !== undefined && existing.has(fk.ref)) {
            const refRow = db.prepare(`SELECT "SyncUUID" FROM "${fk.ref}" WHERE "${fk.refPk}" = ?`).get(fkVal);
            if (refRow && refRow.SyncUUID) fkMap[fk.col] = refRow.SyncUUID;
        }
    }
    if ((def.table === 'Transactions' || def.table === 'KhataEntries') && row.SourceModule && row.SourceID) {
        const pRow = findSourceParent(db, row.SourceModule, row.SourceID);
        if (pRow && pRow.SyncUUID) {
            row.__sourceSyncUUID = pRow.SyncUUID;
            row.__sourceTable = pRow.__parentTable || SOURCE_MODULE_PARENT_MAP[row.SourceModule]?.table || 'ServiceRecords';
        }
    }
    row.__fkSyncUUIDs = fkMap;
    if (def.table === 'KhataEntries' && !row.__sourceSyncUUID) {
        const linked = getLinkedParentForRow(db, def.table, { ...row, __fkSyncUUIDs: fkMap });
        if (linked?.SyncUUID) {
            row.__sourceSyncUUID = linked.SyncUUID;
            row.__sourceTable = linked.__parentTable || null;
        }
    }
    return row;
}

function collectLinkedNumberMirrors(db, incomingMap, targetUserId) {
    const incomingByUuid = new Map();
    for (const [table, rows] of Object.entries(incomingMap || {})) {
        if (!Array.isArray(rows)) continue;
        for (const row of rows) {
            if (row?.SyncUUID) incomingByUuid.set(`${table}:${row.SyncUUID}`, row);
        }
    }

    const mirrors = new Map();
    for (const table of ['Transactions', 'KhataEntries']) {
        for (const row of incomingMap?.[table] || []) {
            if (!row?.SyncUUID || !row.__sourceSyncUUID) continue;
            const parentTable = row.__sourceTable
                || SOURCE_MODULE_PARENT_MAP[String(row.SourceModule || '').trim()]?.table
                || 'ServiceRecords';
            const parent = incomingByUuid.get(`${parentTable}:${row.__sourceSyncUUID}`)
                || findParentByTableSyncUUID(db, parentTable, row.__sourceSyncUUID, targetUserId)
                || findSourceParent(db, row.SourceModule, row.SourceID, row.__sourceSyncUUID, targetUserId);
            if (!parent?.SNCode) continue;
            if (table !== 'Transactions' && row.SNCode && parent.SNCode !== row.SNCode) continue;
            mirrors.set(`${table}:${row.SyncUUID}`, {
                table,
                syncUUID: row.SyncUUID,
                parentTable,
                parentSyncUUID: row.__sourceSyncUUID
            });
        }
    }
    return mirrors;
}

function applyLinkedNumberMirrors(db, mirrors, targetUserId) {
    for (const mirror of mirrors.values()) {
        const childDef = SYNC_TABLES.find(def => def.table === mirror.table);
        const parentDef = SYNC_TABLES.find(def => def.table === mirror.parentTable);
        if (!childDef || !parentDef) continue;
        const childCols = new Set(getTableColumns(db, childDef.table));
        const parentCols = new Set(getTableColumns(db, parentDef.table));
        const userSql = childCols.has('UserID') ? ' AND "UserID" = ?' : '';
        const childParams = childCols.has('UserID')
            ? [mirror.syncUUID, Number(targetUserId)]
            : [mirror.syncUUID];
        const child = db.prepare(`
            SELECT "${childDef.pk}" AS id
            FROM "${childDef.table}"
            WHERE "SyncUUID" = ?${userSql}
            LIMIT 1
        `).get(...childParams);
        const parentUserSql = parentCols.has('UserID') ? ' AND "UserID" = ?' : '';
        const parentParams = parentCols.has('UserID')
            ? [mirror.parentSyncUUID, Number(targetUserId)]
            : [mirror.parentSyncUUID];
        const parent = db.prepare(`
            SELECT "GlobalSerialNo", "SNCode",
                   ${mirror.parentTable === 'ServiceRecords'
                       ? 'COALESCE("DocCode", "ModuleCodeSerial") AS "ModuleCode"'
                       : '"ModuleCode"'}
            FROM "${parentDef.table}"
            WHERE "SyncUUID" = ?${parentUserSql}
            LIMIT 1
        `).get(...parentParams);
        if (!child || !parent?.SNCode) continue;

        const sets = [];
        const values = [];
        if (childCols.has('GlobalSerialNo')) { sets.push('"GlobalSerialNo" = ?'); values.push(parent.GlobalSerialNo); }
        if (childCols.has('SNCode')) { sets.push('"SNCode" = ?'); values.push(parent.SNCode); }
        if (childCols.has('ModuleCode')) { sets.push('"ModuleCode" = ?'); values.push(parent.ModuleCode); }
        if (childCols.has('SyncStatus')) { sets.push('"SyncStatus" = ?'); values.push('SYNCED'); }
        values.push(child.id);
        db.prepare(`UPDATE "${childDef.table}" SET ${sets.join(', ')} WHERE "${childDef.pk}" = ?`).run(...values);

        if (mirror.table === 'KhataEntries') {
            db.prepare(`
                UPDATE "UniversalTxnRegistry"
                SET "IsActive" = 0
                WHERE "SourceModule" = 'Khata' AND "RecordID" = ?
            `).run(child.id);
        }
    }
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
            if (def.table === 'OnlineRequests') {
                // OnlineRequests.UpdatedAt may be ISO UTC ('...T...Z') while watermark is local SQLite time.
                sql += ` AND ("UpdatedAt" >= ? OR ("UpdatedAt" LIKE '%T%' AND datetime("UpdatedAt", 'localtime') >= ?) OR "SyncStatus" = 'PENDING_SN')`;
                params.push(since, since);
            } else {
                sql += ` AND ("UpdatedAt" >= ? OR "SyncStatus" = 'PENDING_SN')`;
                params.push(since);
            }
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

function mirrorOfficialRegistryRows(db, incomingMap, targetUserId) {
    const linkedMirrors = collectLinkedNumberMirrors(db, incomingMap, targetUserId);
    const registry = db.prepare(`
        SELECT "GlobalSerialNo", "SourceModule", "RecordID"
        FROM "UniversalTxnRegistry"
        WHERE "SourceModule" = ? AND "RecordID" = ?
        LIMIT 1
    `);
    const registryBySn = db.prepare(`
        SELECT "GlobalSerialNo", "SourceModule", "RecordID"
        FROM "UniversalTxnRegistry"
        WHERE "SNCode" = ?
        LIMIT 1
    `);
    const update = db.prepare(`
        UPDATE "UniversalTxnRegistry"
        SET "MasterGlobalSerialNo" = ?, "SNCode" = ?, "ModuleSerialNo" = ?,
            "ModuleCode" = ?, "EntityName" = ?, "Amount" = ?, "TransDate" = ?,
            "UserID" = ?, "AgentCode" = COALESCE(?, "AgentCode"),
            "SyncStatus" = 'SYNCED', "IsActive" = 1
        WHERE "GlobalSerialNo" = ?
    `);
    const insert = db.prepare(`
        INSERT INTO "UniversalTxnRegistry" (
            "MasterGlobalSerialNo", "SNCode", "SourceModule", "RecordID",
            "ModuleSerialNo", "ModuleCode", "EntityName", "Amount", "TransDate",
            "CreatedAt", "UserID", "IsActive", "AgentCode", "SyncStatus"
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now', 'localtime')), ?, 1, ?, 'SYNCED')
    `);

    for (const def of SYNC_TABLES) {
        const meta = MODULE_PREFIXES[def.table];
        if (!meta) continue;
        const cols = new Set(getTableColumns(db, def.table));
        for (const incoming of incomingMap?.[def.table] || []) {
            if (!incoming?.SyncUUID || linkedMirrors.has(`${def.table}:${incoming.SyncUUID}`)) continue;
            const userSql = cols.has('UserID') ? ' AND "UserID" = ?' : '';
            const params = cols.has('UserID')
                ? [String(incoming.SyncUUID), Number(targetUserId)]
                : [String(incoming.SyncUUID)];
            const row = db.prepare(`
                SELECT *
                FROM "${def.table}"
                WHERE "SyncUUID" = ?${userSql}
                LIMIT 1
            `).get(...params);
            if (!row || !Number(row.GlobalSerialNo) || !row.SNCode || String(row.SNCode).startsWith('PENDING-')) continue;

            const sourceModule = def.table === 'ServiceRecords'
                ? (String(row.ModuleCode || meta.mod).trim() || meta.mod)
                : meta.mod;
            const moduleCode = def.table === 'ServiceRecords'
                ? row.DocCode || row.ModuleCodeSerial
                : row.ModuleCode;
            if (!moduleCode) continue;

            const isInactive = Number(row.IsDeleted || 0) === 1
                || (row.IsActive !== undefined && Number(row.IsActive) === 0)
                || String(row.Status || '').toLowerCase() === 'cancelled';
            const recordId = Number(row[def.pk]);
            if (isInactive) {
                db.prepare(`
                    UPDATE "UniversalTxnRegistry" SET "IsActive" = 0
                    WHERE "SourceModule" = ? AND "RecordID" = ?
                `).run(sourceModule, recordId);
                continue;
            }

            const entityName = String(
                row.CustomerName || row.ApplicantName || row.ConsumerName ||
                row.PartyName || row.ServiceName || row.Description || row.PACCode || ''
            ).slice(0, 150);
            const amount = Number(row.Amount || row.TotalAmount || row.NetAmount || row.WalletDeduction || 0) || 0;
            const transDate = String(
                row.TransDate || row.EntryDate || row.PaymentDate || row.InvoiceDate ||
                row.RecordDate || row.ApplyDate || row.UpdateDate || row.GenerationDate ||
                row.CreatedAt || getNowLocalSql(db)
            );
            const moduleSerial = Number(String(moduleCode).match(/-(\d+)$/)?.[1]) || null;
            const existing = registry.get(sourceModule, recordId);
            const sameSn = registryBySn.get(String(row.SNCode));
            if (sameSn && (sameSn.SourceModule !== sourceModule || Number(sameSn.RecordID) !== recordId)) continue;

            if (existing) {
                update.run(
                    Number(row.GlobalSerialNo), String(row.SNCode), moduleSerial,
                    String(moduleCode), entityName, amount, transDate,
                    Number(targetUserId), row.AgentCode || null, existing.GlobalSerialNo
                );
            } else {
                insert.run(
                    Number(row.GlobalSerialNo), String(row.SNCode), sourceModule, recordId,
                    moduleSerial, String(moduleCode), entityName, amount, transDate,
                    row.CreatedAt || null, Number(targetUserId), row.AgentCode || null
                );
            }
        }
    }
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
        if (table === 'UCLReportRecords' && row.enrolment_no && colsSet.has('enrolment_no')) {
            return db.prepare(`SELECT "ReportID" AS id, "SyncUUID" FROM "UCLReportRecords" WHERE "enrolment_no" = ? LIMIT 1`).get(row.enrolment_no);
        }
        if (table === 'OnlineRequests' && row.CloudReqID && colsSet.has('CloudReqID')) {
            return db.prepare(`SELECT "LocalID" AS id, "SyncUUID" FROM "OnlineRequests" WHERE "CloudReqID" = ? LIMIT 1`).get(row.CloudReqID);
        }
        if (table === 'TxnModules' && row.ModuleCode && colsSet.has('ModuleCode')) {
            return db.prepare(`SELECT "ModuleID" AS id, "SyncUUID" FROM "TxnModules" WHERE "ModuleCode" = ? LIMIT 1`).get(row.ModuleCode);
        }
        if (table === 'CSCServices' && row.ServiceName && colsSet.has('ServiceName')) {
            return db.prepare(`SELECT "ServiceID" AS id, "SyncUUID" FROM "CSCServices" WHERE LOWER(TRIM("ServiceName")) = LOWER(TRIM(?))${uidSql} LIMIT 1`).get(row.ServiceName, ...uidArgs);
        }
    } catch (_) { }
    return null;
}

function allocateOfficialSnOnMaster(db, table, localId, row) {
    const meta = MODULE_PREFIXES[table];
    if (!meta) return null;

    const sourceModule = table === 'ServiceRecords'
        ? (String(row.ModuleCode || meta.mod).trim() || meta.mod)
        : meta.mod;
    let prefix = meta.prefix;
    if (table === 'ServiceRecords') {
        let hasRegisteredPrefix = false;
        const moduleTable = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'TxnModules'`).get();
        if (moduleTable) {
            const module = db.prepare(`
                SELECT "Prefix", "DocPrefix" FROM "TxnModules" WHERE "ModuleCode" = ? LIMIT 1
            `).get(sourceModule);
            const registeredPrefix = String(module?.DocPrefix || module?.Prefix || '').trim();
            if (registeredPrefix) {
                prefix = registeredPrefix;
                hasRegisteredPrefix = true;
            }
        }
        if (sourceModule !== meta.mod && !hasRegisteredPrefix) {
            prefix = sourceModule.replace(/[^A-Za-z0-9]/g, '').substring(0, 4).toUpperCase() || meta.prefix;
        }
    }

    const maxRes = db.prepare('SELECT COALESCE(MAX("ModuleSerialNo"), 0) + 1 AS nextMod FROM "UniversalTxnRegistry" WHERE "SourceModule" = ?').get(sourceModule);
    const nextMod = maxRes?.nextMod || 1;
    const moduleCode = `${prefix}-${nextMod}`;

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
    `).run(sourceModule, localId, nextMod, moduleCode, entityName, amount, String(transDate), row.CreatedAt || null, row.UserID || 1, agentCode);

    const gsn = Number(ins.lastInsertRowid);
    const snCode = `SN-${gsn}`;
    db.prepare('UPDATE "UniversalTxnRegistry" SET "SNCode" = ? WHERE "GlobalSerialNo" = ?').run(snCode, gsn);

    const tblCols = new Set(getTableColumns(db, table));
    const sets = [];
    const vals = [];
    if (tblCols.has('GlobalSerialNo')) { sets.push('"GlobalSerialNo" = ?'); vals.push(gsn); }
    if (tblCols.has('SNCode')) { sets.push('"SNCode" = ?'); vals.push(snCode); }
    if (tblCols.has('ModuleCode') && table !== 'ServiceRecords') { sets.push('"ModuleCode" = ?'); vals.push(moduleCode); }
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
    const linkedMirrors = collectLinkedNumberMirrors(db, incomingMap, targetUserId);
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
            // Permanent lock: never let synced Customers rows re-introduce dummy mobile numbers
            if (def.table === 'Customers' && Object.prototype.hasOwnProperty.call(mapped, 'Phone') && mapped.Phone) {
                if (isDummyPhone(mapped.Phone)) mapped.Phone = null;
            }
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
                        if (refMatch) {
                            mapped[fk.col] = refMatch.id;
                        } else {
                            // Never leak sender's raw local integer FK onto receiver PC
                            mapped[fk.col] = null;
                        }
                    }
                }
            }
            if ((def.table === 'Transactions' || def.table === 'KhataEntries') && row.__sourceSyncUUID) {
                const parentTable = row.__sourceTable
                    || SOURCE_MODULE_PARENT_MAP[String(mapped.SourceModule || '').trim()]?.table
                    || 'ServiceRecords';
                const parentDef = SYNC_TABLES.find(parent => parent.table === parentTable);
                if (parentDef && existing.has(parentTable)) {
                    const pCols = new Set(getTableColumns(db, parentTable));
                    const userSql = pCols.has('UserID') ? ' AND "UserID" = ?' : '';
                    const pParams = pCols.has('UserID')
                        ? [String(row.__sourceSyncUUID), Number(targetUserId)]
                        : [String(row.__sourceSyncUUID)];
                    const pMatch = db.prepare(`
                        SELECT "${parentDef.pk}" AS id
                        FROM "${parentTable}"
                        WHERE "SyncUUID" = ?${userSql}
                        LIMIT 1
                    `).get(...pParams);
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

                if (isMaster
                    && !linkedMirrors.has(`${def.table}:${syncUUID}`)
                    && (mapped.SyncStatus === 'PENDING_SN' || String(mapped.SNCode || '').startsWith('PENDING-'))) {
                    const conf = allocateOfficialSnOnMaster(db, def.table, newId, { ...mapped, SyncUUID: syncUUID });
                    if (conf) confirmedNumbers.push(conf);
                }
            } else {
                const incomingUpd = originalIncomingUpd;
                const localUpd = String(existingRow.UpdatedAt || '');
                const isPendingOnMaster = isMaster && (mapped.SyncStatus === 'PENDING_SN' || String(mapped.SNCode || '').startsWith('PENDING-'));

                if (isPendingOnMaster && existingRow.SyncStatus === 'SYNCED' && !linkedMirrors.has(`${def.table}:${syncUUID}`)) {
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
                        try {
                            db.prepare(`UPDATE "${def.table}" SET ${setSql} WHERE "${def.pk}" = ?`).run(...vals);
                            appliedCount++;
                        } catch (updErr) {
                            console.warn(`⚠️ [LAN Sync] Skipping failed UPDATE on ${def.table}#${existingRow.id}: ${updErr.message}`);
                        }
                    }
                    if (isPendingOnMaster
                        && existingRow.SyncStatus !== 'SYNCED'
                        && !linkedMirrors.has(`${def.table}:${syncUUID}`)) {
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

    applyLinkedNumberMirrors(db, linkedMirrors, targetUserId);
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

    const registrySources = new Map();
    for (const t of valid) {
        const def = defs.get(t.TableName);
        const meta = MODULE_PREFIXES[t.TableName];
        if (!def || !meta) continue;
        const row = db.prepare(`
            SELECT "${def.pk}" AS id${t.TableName === 'ServiceRecords' ? ', "ModuleCode"' : ''}
            FROM "${t.TableName}" WHERE "SyncUUID" = ? LIMIT 1
        `).get(String(t.SyncUUID).trim());
        if (!row) continue;
        const sourceModule = t.TableName === 'ServiceRecords'
            ? String(row.ModuleCode || meta.mod).trim() || meta.mod
            : meta.mod;
        registrySources.set(`${t.TableName}:${String(t.SyncUUID).trim()}`, {
            sourceModule,
            recordId: Number(row.id)
        });
    }

    let deleted = 0;
    const deactivateRegistry = db.prepare(`
        UPDATE "UniversalTxnRegistry" SET "IsActive" = 0
        WHERE "SourceModule" = ? AND "RecordID" = ?
    `);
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
                    if (res.changes) {
                        deleted++;
                        const source = registrySources.get(`${t.TableName}:${uuid}`);
                        if (source) deactivateRegistry.run(source.sourceModule, source.recordId);
                    }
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

function collectStaffProfiles(db) {
    try {
        const hasUsers = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='Users'").get();
        if (!hasUsers) return [];
        const cols = new Set(getTableColumns(db, 'Users'));
        if (!cols.has('PermissionsJson')) return [];
        const rows = db.prepare(`
            SELECT "UserID", "Username", "ShopName", "OwnerName", "Role", "ParentUserID", "IsActive", "PermissionsJson", "UpdatedAt"
            FROM "Users"
            WHERE "UserID" > 1 AND "Role" <> 'SuperAdmin'
            ORDER BY "UserID" ASC
        `).all();
        return rows.map(r => ({
            username: r.Username,
            shopName: r.ShopName || '',
            ownerName: r.OwnerName || r.Username,
            role: r.Role || 'User',
            parentUserId: r.ParentUserID || null,
            isActive: Number(r.IsActive) === 1,
            permissionsJson: r.PermissionsJson === undefined ? null : r.PermissionsJson,
            updatedAt: r.UpdatedAt || null
        }));
    } catch (_) {
        return [];
    }
}

function applyStaffProfilesOnAgent(db, staffProfiles) {
    const result = { permissionUpdates: [], disabledUsers: [], changedCount: 0 };
    if (!Array.isArray(staffProfiles) || !staffProfiles.length) return result;
    try {
        const { clearStaffPermissionCache } = require('../middleware/staffPermissions');
        const { clearAuthTokenCache } = require('../middleware/auth');
        const { resolveStaffPermissions } = require('./pagePermissions');

        const selStmt = db.prepare(`
            SELECT "UserID", "Username", "ShopName", "OwnerName", "Role", "ParentUserID", "IsActive", "PermissionsJson"
            FROM "Users" WHERE LOWER("Username") = LOWER(?) LIMIT 1
        `);
        const updStmt = db.prepare(`
            UPDATE "Users"
            SET "Role" = ?, "ParentUserID" = ?, "PermissionsJson" = ?, "IsActive" = ?,
                "ShopName" = CASE WHEN ? <> '' THEN ? ELSE "ShopName" END,
                "OwnerName" = CASE WHEN ? <> '' THEN ? ELSE "OwnerName" END,
                "ActiveSessionToken" = CASE WHEN ? = 0 THEN NULL ELSE "ActiveSessionToken" END,
                "UpdatedAt" = datetime('now', 'localtime')
            WHERE "UserID" = ?
        `);

        let cacheCleared = false;
        for (const p of staffProfiles) {
            if (!p || !p.username) continue;
            const local = selStmt.get(String(p.username).trim());
            if (!local || Number(local.UserID) === 1 || local.Role === 'SuperAdmin') continue;

            const nextRole = String(p.role || local.Role || 'User');
            if (nextRole === 'SuperAdmin') continue;
            const nextParent = nextRole === 'Staff' ? (p.parentUserId || local.ParentUserID || 1) : null;
            const nextIsActive = p.isActive ? 1 : 0;
            const nextPermJson = nextRole === 'Staff'
                ? (p.permissionsJson === null || p.permissionsJson === undefined ? null : String(p.permissionsJson))
                : null;
            const nextShop = String(p.shopName || '');
            const nextOwner = String(p.ownerName || '');

            const permChanged = (local.PermissionsJson ?? null) !== (nextPermJson ?? null);
            const roleChanged = String(local.Role || '') !== nextRole;
            const statusChanged = Number(local.IsActive) !== nextIsActive;
            const parentChanged = (local.ParentUserID ?? null) !== (nextParent ?? null);
            const metaChanged = (nextShop && local.ShopName !== nextShop) || (nextOwner && local.OwnerName !== nextOwner);

            if (!permChanged && !roleChanged && !statusChanged && !parentChanged && !metaChanged) continue;

            updStmt.run(
                nextRole,
                nextParent,
                nextPermJson,
                nextIsActive,
                nextShop, nextShop,
                nextOwner, nextOwner,
                nextIsActive,
                local.UserID
            );
            clearStaffPermissionCache(local.UserID);
            cacheCleared = true;
            result.changedCount++;

            if (nextIsActive === 0 && statusChanged) {
                result.disabledUsers.push({ userId: Number(local.UserID), username: local.Username, roleChanged: false });
            } else if (roleChanged && local.Role === 'Staff' && nextRole !== 'Staff') {
                result.disabledUsers.push({ userId: Number(local.UserID), username: local.Username, roleChanged: true });
            } else if (permChanged || roleChanged || parentChanged) {
                result.permissionUpdates.push({
                    userId: Number(local.UserID),
                    username: local.Username,
                    role: nextRole,
                    permissions: nextRole === 'Staff' ? resolveStaffPermissions(nextPermJson) : null
                });
            }
        }
        if (cacheCleared) {
            try { clearAuthTokenCache(); } catch (_) { }
        }
    } catch (err) {
        console.warn('⚠️ [LAN Sync] applyStaffProfilesOnAgent warning:', err.message);
    }
    return result;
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
    const forceFullTables = Array.isArray(body?.forceFullTables) && body.forceFullTables.length
        ? body.forceFullTables.filter(t => SYNC_TABLES.some(d => d.table === t && d.table !== 'UniversalTxnRegistry'))
        : [];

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
        // Backfill newly introduced / empty tables (e.g. UCLReportRecords) even when
        // the Agent's LastSyncAt watermark is newer than Master's imported rows.
        if (forceFullTables.length > 0) {
            const fullTablesToFetch = allowedTables
                ? forceFullTables.filter(t => allowedTables.includes(t))
                : forceFullTables;
            if (fullTablesToFetch.length > 0) {
                const fullRows = collectDeltaRows(db, null, masterUserId, false, fullTablesToFetch);
                for (const [tbl, rows] of Object.entries(fullRows)) {
                    if (Array.isArray(rows) && rows.length) serverRows[tbl] = rows;
                }
            }
        }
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
        const staffProfiles = collectStaffProfiles(db);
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
            staffProfiles,
            masterVersion,
            masterPcName: os.hostname() || '',
            lanUpdateEnabled: cfg.lanUpdateEnabled !== false
        };
    });

    const out = tx();

    // If an Agent updated OnlineRequests (status/reply/seen), Master forwards it live to Cloudflare.
    if (Array.isArray(incomingRows.OnlineRequests) && incomingRows.OnlineRequests.length > 0) {
        setImmediate(() => {
            try {
                const portal = require('./customerPortalAgent');
                const pCfg = portal.getPortalConfig();
                if (!pCfg || !pCfg.configured) return;
                for (const row of incomingRows.OnlineRequests) {
                    if (!row || !row.CloudReqID) continue;
                    let lastShopNote = String(row.ShopNote || '').trim();
                    let hasSeenCustomerMsg = false;
                    try {
                        const msgs = JSON.parse(row.MessagesJson || '[]');
                        if (Array.isArray(msgs)) {
                            const shopMsgs = msgs.filter(m => m && m.sender === 'shop' && m.text);
                            if (shopMsgs.length) lastShopNote = String(shopMsgs[shopMsgs.length - 1].text || '').slice(0, 300);
                            hasSeenCustomerMsg = msgs.some(m => m && m.sender === 'customer' && m.seen);
                        }
                    } catch (_) { }
                    if (['New', 'Accepted', 'Completed', 'Rejected'].includes(row.Status)) {
                        const svcs = portal.parseServicesJson(row.ServicesJson, row.ServiceName, row.Status);
                        portal.pushRequestStatusToPortal(pCfg, row.CloudReqID, row.Status, lastShopNote, false, svcs).catch(() => { });
                    }
                    if (hasSeenCustomerMsg || Number(row.IsRead) === 1) {
                        portal.pushRequestSeenToPortal(pCfg, row.CloudReqID).catch(() => { });
                    }
                }
            } catch (_) { }
        });
    }

    return out;
}

function applyConfirmedNumbersOnAgent(db, confirmedNumbers) {
    if (!Array.isArray(confirmedNumbers) || !confirmedNumbers.length) return 0;
    let updated = 0;

    for (const item of confirmedNumbers) {
        const def = SYNC_TABLES.find(d => d.table === item.table);
        if (!def || !item.syncUUID) continue;
        const cols = new Set(getTableColumns(db, def.table));
        const sourceModuleSelect = def.table === 'ServiceRecords' && cols.has('ModuleCode')
            ? ', "ModuleCode" AS "sourceModule"'
            : '';
        const row = db.prepare(`SELECT "${def.pk}" AS id${sourceModuleSelect} FROM "${def.table}" WHERE "SyncUUID" = ? LIMIT 1`).get(item.syncUUID);
        if (!row) continue;

        const sets = [];
        const vals = [];
        if (cols.has('GlobalSerialNo')) { sets.push('"GlobalSerialNo" = ?'); vals.push(item.globalSerialNo); }
        if (cols.has('SNCode')) { sets.push('"SNCode" = ?'); vals.push(item.snCode); }
        if (cols.has('ModuleCode') && def.table !== 'ServiceRecords') { sets.push('"ModuleCode" = ?'); vals.push(item.moduleCode); }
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
            const sourceModule = def.table === 'ServiceRecords'
                ? (String(row.sourceModule || meta.mod).trim() || meta.mod)
                : meta.mod;
            const registryCols = new Set(getTableColumns(db, 'UniversalTxnRegistry'));
            const officialSerialSet = registryCols.has('MasterGlobalSerialNo')
                ? ', "MasterGlobalSerialNo" = ?'
                : '';
            const registryParams = [item.snCode, item.moduleCode];
            if (officialSerialSet) registryParams.push(item.globalSerialNo);
            registryParams.push(sourceModule, row.id);
            db.prepare(`
                UPDATE "UniversalTxnRegistry"
                SET "SNCode" = ?, "ModuleCode" = ?, "SyncStatus" = 'SYNCED'${officialSerialSet}
                WHERE "SourceModule" = ? AND "RecordID" = ?
            `).run(...registryParams);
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

        // Backfill any newly added / empty module tables locally even when Master's
        // existing rows have UpdatedAt older than pullSince.
        const BACKFILL_TABLES = [
            'UCLReportRecords',
            'OnlineRequests',
            'TxnModules',
            'CSCServices',
            'Documents',
            'InvoiceItems',
            'BCCounterSessions',
            'Budgets',
            'RecurringTransactions',
            'AuditLogs'
        ];
        const forceFullTables = [];
        if (pullSince) {
            for (const tbl of BACKFILL_TABLES) {
                try {
                    const existsTbl = db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(tbl);
                    if (!existsTbl || Number(db.prepare(`SELECT COUNT(*) AS cnt FROM "${tbl}"`).get()?.cnt || 0) === 0) {
                        forceFullTables.push(tbl);
                    }
                } catch (_) { }
            }
        }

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
        const allPermissionUpdates = [];
        const allDisabledUsers = [];
        let lastError = null;
        let rediscoveredMasterThisCycle = false;
        let seenMasterVersion = null;
        let seenMasterPcName = null;
        let seenLanUpdateEnabled = false;

        // If previously offline/erroring, probe the saved URL quickly (2s) first so
        // a changed router/Wi-Fi IP triggers instant auto-rediscovery instead of
        // waiting up to 60s on a dead TCP socket.
        if (cfg.lastPeerStatus && !/^ONLINE/i.test(String(cfg.lastPeerStatus))) {
            const okNow = await probePairedMaster(cfg.masterUrl, cfg.syncKey, 2000);
            if (!okNow) {
                rediscoveredMasterThisCycle = true;
                const newMasterUrl = await rediscoverPairedMasterUrl(db, cfg);
                if (newMasterUrl) {
                    cfg.masterUrl = newMasterUrl;
                }
            }
        }

        for (let pIdx = 0; pIdx < plans.length; pIdx++) {
            const plan = plans[pIdx];
            const body = {
                agentCode: cfg.agentCode,
                username: agentUsername,
                pcName: os.hostname() || 'Agent-PC',
                since: pullSince,
                tables: plan.tables,
                forceFullTables,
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
                // Router / Wi-Fi badalne par Master PC ka IP change ho sakta hai:
                // paired SyncKey ke saath current network par Master ko auto-rediscover karke
                // SAME failed plan ko turant retry karein (skip nahi!).
                if (!rediscoveredMasterThisCycle) {
                    rediscoveredMasterThisCycle = true;
                    const newMasterUrl = await rediscoverPairedMasterUrl(db, cfg);
                    if (newMasterUrl) {
                        cfg.masterUrl = newMasterUrl;
                        pIdx--;
                        continue;
                    }
                }
                lastError = err;
                break;
            } finally {
                clearTimeout(timer);
            }

            const contentType = String(resp.headers.get('content-type') || '');
            if (!resp.ok || !contentType.includes('application/json')) {
                // Agar naye router ne purani IP kisi aur device/server ko de di ho (404 / non-JSON),
                // tab bhi auto-rediscover karke retry karein.
                if (!rediscoveredMasterThisCycle && (resp.status === 404 || !contentType.includes('application/json'))) {
                    rediscoveredMasterThisCycle = true;
                    const newMasterUrl = await rediscoverPairedMasterUrl(db, cfg);
                    if (newMasterUrl) {
                        cfg.masterUrl = newMasterUrl;
                        pIdx--;
                        continue;
                    }
                }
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
                    mirrorOfficialRegistryRows(db, payload.serverRows || {}, agentUserId);
                    const deletedCount = applyIncomingTombstones(db, payload.tombstones || [], agentUserId, false);
                    const repairedLinks = repairAgentCrossUserAccountLinks(db, agentUserId);
                    recalculateBalancesAfterSync(db, payload.serverRows || {}, deletedCount, repairedLinks > 0);
                    if (payload.shopProfile) {
                        applyMasterShopProfileOnAgent(db, agentUserId, payload.shopProfile);
                    }
                    const staffSync = Array.isArray(payload.staffProfiles)
                        ? applyStaffProfilesOnAgent(db, payload.staffProfiles)
                        : { permissionUpdates: [], disabledUsers: [], changedCount: 0 };
                    return { confirmedCount, appliedCount, deletedCount, staffSync };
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
            if (res.staffSync) {
                if (Array.isArray(res.staffSync.permissionUpdates)) allPermissionUpdates.push(...res.staffSync.permissionUpdates);
                if (Array.isArray(res.staffSync.disabledUsers)) allDisabledUsers.push(...res.staffSync.disabledUsers);
            }
            // Use the EARLIEST server clock as the next pull watermark. Later
            // plans may have run after a change to an earlier table, so starting
            // from the first timestamp guarantees nothing is skipped.
            if (!pullWatermark && payload.serverNow) pullWatermark = payload.serverNow;
            if (payload.masterVersion) seenMasterVersion = payload.masterVersion;
            if (payload.masterPcName) seenMasterPcName = String(payload.masterPcName).trim();
            if (payload.lanUpdateEnabled !== undefined) seenLanUpdateEnabled = Boolean(payload.lanUpdateEnabled);
        }

        if (lastError) {
            const msg = String(lastError?.message || lastError);
            db.prepare(`UPDATE "LanSyncConfig" SET "LastPeerStatus" = ? WHERE "ConfigID" = 1`).run(`ERROR: ${msg}`);
            invalidateSyncConfigCache();
            return { ok: false, offline: /abort|fetch|network|timeout|failed/i.test(msg), error: msg };
        }

        const summary = `Pulled ${totalApplied}, deleted ${totalDeleted}, confirmed ${totalConfirmed} SNs`;
        const effectivePcName = seenMasterPcName || cfg.masterPcName || '';
        db.prepare(`
            UPDATE "LanSyncConfig"
            SET "LastSyncAt" = ?, "LastPushAt" = ?, "LastPeerStatus" = 'ONLINE', "LastSyncSummary" = ?,
                "MasterPcName" = CASE WHEN ? <> '' THEN ? ELSE "MasterPcName" END
            WHERE "ConfigID" = 1
        `).run(pullWatermark || pullSince || getNowLocalSql(db), pushNow, summary, effectivePcName, effectivePcName);
        if (seenMasterPcName && seenMasterPcName !== cfg.masterPcName) {
            updateSyncModeMeta({ masterUrl: cfg.masterUrl, masterPcName: seenMasterPcName });
        }
        invalidateSyncConfigCache();
        // Keep Agent's public/uploads/documents/ folder automatically mirrored from Master.
        setImmediate(() => {
            try {
                require('./lanDocProxy').syncAllDocFilesFromMaster({ force: totalApplied > 0 }).catch(() => { });
            } catch (_) { }
        });
        if (onSyncApplied && (totalApplied > 0 || totalConfirmed > 0 || totalDeleted > 0 || allPermissionUpdates.length > 0 || allDisabledUsers.length > 0)) {
            try {
                onSyncApplied({
                    appliedCount: totalApplied,
                    confirmedCount: totalConfirmed,
                    deletedCount: totalDeleted,
                    permissionUpdates: allPermissionUpdates,
                    disabledUsers: allDisabledUsers
                });
            } catch (_) { }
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
 * instead of PENDING-*. If a background exchange is already running, wait for
 * it to finish before starting a fresh exchange that includes this new row.
 */
async function syncAgentNowForSn(options = {}) {
    const inFlightWaitMs = Number(options.inFlightWaitMs) > 0 ? Number(options.inFlightWaitMs) : 5000;
    try {
        const db = getDb();
        const cfg = getSyncConfigSync(db);
        if (!cfg.syncEnabled || cfg.syncRole !== 'AGENT' || !cfg.masterUrl) {
            return { ok: false, skipped: true };
        }
        // Master ONLINE hai to official number slip se pehle lene ke liye 3s tak wait.
        // OFFLINE hai to chhota timeout hi rakhein taaki slip/kaam na ruke
        // (PENDING number jayega aur 15s reconciliation me official ho jayega).
        const peerOnline = String(cfg.lastPeerStatus || '').toUpperCase() === 'ONLINE';
        const timeoutMs = Number(options.timeoutMs) > 0
            ? Number(options.timeoutMs)
            : (peerOnline ? 3000 : 1500);
        if (syncSoonTimer) {
            clearTimeout(syncSoonTimer);
            syncSoonTimer = null;
        }
        const waitDeadline = Date.now() + inFlightWaitMs;
        while (syncInFlight && Date.now() < waitDeadline) {
            await new Promise(r => setTimeout(r, 40));
        }
        if (syncInFlight) return { ok: false, skipped: true, reason: 'in_flight_timeout' };
        return await runAgentSyncCycle({ timeoutMs });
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

        const modCode = table === 'ServiceRecords'
            ? row.DocCode || row.ModuleCodeSerial || null
            : row.ModuleCode || row.DocCode || row.ModuleCodeSerial || null;
        if ('GlobalSerialNo' in targetObj || row.GlobalSerialNo != null) targetObj.GlobalSerialNo = row.GlobalSerialNo;
        if ('SNCode' in targetObj || row.SNCode != null) targetObj.SNCode = row.SNCode;
        if ('ModuleCode' in targetObj || modCode != null) targetObj.ModuleCode = modCode;
        if ('SyncStatus' in targetObj || row.SyncStatus != null) targetObj.SyncStatus = row.SyncStatus;
        if ('SerialNo' in targetObj && row.SerialNo != null) targetObj.SerialNo = row.SerialNo;

        if ('globalSerialNo' in targetObj) targetObj.globalSerialNo = row.GlobalSerialNo ?? targetObj.globalSerialNo;
        if ('snCode' in targetObj) targetObj.snCode = row.SNCode ?? targetObj.snCode;
        if ('moduleCode' in targetObj && table !== 'ServiceRecords') targetObj.moduleCode = modCode ?? targetObj.moduleCode;
        if ('moduleSerialCode' in targetObj) targetObj.moduleSerialCode = modCode ?? targetObj.moduleSerialCode;
        if ('serialNo' in targetObj) targetObj.serialNo = (row.SNCode || row.SerialNo) ?? targetObj.serialNo;
    } catch (_) { }
    return syncRes;
}

function getSubnetBroadcast(ip, netmask) {
    const a = String(ip || '').split('.').map(Number);
    const m = String(netmask || '255.255.255.0').split('.').map(Number);
    if (a.length !== 4 || m.length !== 4 || a.some(Number.isNaN) || m.some(Number.isNaN)) return null;
    return a.map((oct, idx) => (oct | (~m[idx] & 255))).join('.');
}

function startUdpBeaconResponder() {
    if (udpBeaconSocket) return;
    try {
        const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        sock.on('error', () => {
            try { sock.close(); } catch (_) { }
            if (udpBeaconSocket === sock) udpBeaconSocket = null;
        });
        sock.on('message', (msg, rinfo) => {
            try {
                if (!msg || String(msg).trim() !== LAN_UDP_PING_MSG) return;
                const db = getDb();
                const cfg = getSyncConfigSync(db);
                if (!cfg.syncEnabled || cfg.syncRole !== 'MASTER') return;
                let shopName = '';
                try {
                    const u = db.prepare('SELECT "ShopName", "OwnerName" FROM "Users" WHERE "UserID" = ? LIMIT 1').get(cfg.syncUserId || 1);
                    shopName = (u && (u.ShopName || u.OwnerName)) ? String(u.ShopName || u.OwnerName) : '';
                } catch (_) { }
                const payload = Buffer.from(JSON.stringify({
                    type: LAN_UDP_REPLY_TYPE,
                    isMaster: true,
                    port: Number(process.env.PORT || 4000),
                    pcName: os.hostname() || 'Main-PC',
                    shopName: shopName || 'Main Shop'
                }));
                sock.send(payload, rinfo.port, rinfo.address, () => { });
            } catch (_) { }
        });
        sock.bind(LAN_UDP_DISCOVERY_PORT, '0.0.0.0', () => {
            try { sock.setBroadcast(true); } catch (_) { }
            if (typeof sock.unref === 'function') sock.unref();
        });
        udpBeaconSocket = sock;
    } catch (_) {
        udpBeaconSocket = null;
    }
}

function startLanSyncBackgroundLoop() {
    startUdpBeaconResponder();
    if (syncTimer) clearInterval(syncTimer);
    // Boot ke turant 2 sec baad sync/reconnect try karein (15s wait na karein).
    const bootTimer = setTimeout(() => {
        try {
            const db = getDb();
            const cfg = getSyncConfigSync(db);
            if (cfg.syncEnabled && cfg.syncRole === 'AGENT' && cfg.masterUrl) {
                runAgentSyncCycle().catch(() => { });
            }
        } catch (_) { }
    }, 2000);
    if (typeof bootTimer.unref === 'function') bootTimer.unref();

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

async function probeMasterBeacon(baseUrl, timeoutMs = 1200) {
    try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), timeoutMs);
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

async function probePairedMaster(baseUrl, syncKey, timeoutMs = 2000) {
    if (!baseUrl || !syncKey) return null;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const r = await fetch(`${baseUrl}/api/sync/ping-paired`, {
            headers: { 'X-Sync-Key': syncKey },
            signal: ctrl.signal
        });
        if (!r.ok) return null;
        const j = await r.json().catch(() => null);
        if (j && j.success && j.isMaster) return j;
    } catch (_) {
    } finally {
        clearTimeout(t);
    }
    return null;
}

function discoverMastersViaUdp(timeoutMs = 700, defaultPort = 4000) {
    return new Promise((resolve) => {
        const foundMap = new Map();
        let sock = null;
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            try { if (sock) sock.close(); } catch (_) { }
            resolve(Array.from(foundMap.values()));
        };
        try {
            sock = dgram.createSocket('udp4');
            sock.on('error', finish);
            sock.on('message', (msg, rinfo) => {
                try {
                    const data = JSON.parse(String(msg));
                    if (!data || data.type !== LAN_UDP_REPLY_TYPE || !data.isMaster) return;
                    const port = Number(data.port) || defaultPort;
                    const url = `http://${rinfo.address}:${port}`;
                    if (!foundMap.has(url)) {
                        foundMap.set(url, {
                            url,
                            shopName: data.shopName || 'Main Server',
                            pcName: data.pcName || rinfo.address
                        });
                    }
                } catch (_) { }
            });
            sock.bind(0, '0.0.0.0', () => {
                try {
                    sock.setBroadcast(true);
                    const ping = Buffer.from(LAN_UDP_PING_MSG);
                    const targets = new Set(['255.255.255.255']);
                    const ifaces = os.networkInterfaces();
                    for (const list of Object.values(ifaces)) {
                        for (const info of (list || [])) {
                            if (!info || info.internal || info.family !== 'IPv4') continue;
                            const bcast = getSubnetBroadcast(info.address, info.netmask);
                            if (bcast) targets.add(bcast);
                        }
                    }
                    for (const tgt of targets) {
                        sock.send(ping, LAN_UDP_DISCOVERY_PORT, tgt, () => { });
                    }
                } catch (_) { }
            });
            const timer = setTimeout(finish, timeoutMs);
            if (typeof timer.unref === 'function') timer.unref();
        } catch (_) {
            finish();
        }
    });
}

async function discoverMastersOnLan(port = 4000, preferredPcName = '') {
    const foundByUrl = new Map();
    const addHit = (hit) => {
        if (hit && hit.url && !foundByUrl.has(hit.url)) {
            foundByUrl.set(hit.url, hit);
        }
    };

    // Layer 1: Saved Master hostname (instant NetBIOS/mDNS resolution across IP/router changes)
    const cleanHost = String(preferredPcName || '').trim().replace(/[^A-Za-z0-9._-]/g, '');
    if (cleanHost) {
        const hostCandidates = [`http://${cleanHost}:${port}`];
        if (!cleanHost.includes('.')) hostCandidates.push(`http://${cleanHost}.local:${port}`);
        const hostHits = await Promise.all(hostCandidates.map(u => probeMasterBeacon(u, 900)));
        for (const h of hostHits) addHit(h);
        if (foundByUrl.size > 0) return Array.from(foundByUrl.values());
    }

    // Layer 2: Instant UDP broadcast beacon (works across any Wi-Fi/router/hotspot subnet)
    const udpHits = await discoverMastersViaUdp(750, port);
    for (const h of udpHits) {
        const verified = await probeMasterBeacon(h.url, 1000);
        addHit(verified || h);
    }
    if (foundByUrl.size > 0) return Array.from(foundByUrl.values());

    // Layer 3: Fallback HTTP subnet scan (for routers/firewalls blocking UDP broadcast)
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

    for (let i = 0; i < candidates.length; i += 25) {
        const batch = candidates.slice(i, i + 25);
        const found = await Promise.all(batch.map(u => probeMasterBeacon(u, 1200)));
        for (const hit of found) addHit(hit);
        if (foundByUrl.size > 0 && preferredPcName) break;
    }
    return Array.from(foundByUrl.values());
}

let lastMasterRediscoveryAt = 0;
let rediscoveryInFlight = null;
async function rediscoverPairedMasterUrl(db, cfg, options = {}) {
    if (rediscoveryInFlight) return await rediscoveryInFlight;
    const now = Date.now();
    const cooldownMs = options.force ? 0 : 8000;
    if (now - lastMasterRediscoveryAt < cooldownMs) return null;
    lastMasterRediscoveryAt = now;

    rediscoveryInFlight = (async () => {
        try {
            let port = 4000;
            try {
                const u = new URL(cfg.masterUrl);
                if (u.port) port = Number(u.port) || 4000;
            } catch (_) { }
            const modeInfo = typeof readSyncMode === 'function' ? readSyncMode() : {};
            const preferredPcName = cfg.masterPcName || modeInfo.masterPcName || '';

            const masters = await discoverMastersOnLan(port, preferredPcName);
            for (const m of masters) {
                if (!m || !m.url) continue;
                const ping = await probePairedMaster(m.url, cfg.syncKey, 2000);
                if (ping) {
                    const pcName = String(ping.pcName || m.pcName || preferredPcName || '').trim();
                    const changed = m.url !== cfg.masterUrl || (pcName && pcName !== cfg.masterPcName);
                    if (changed) {
                        db.prepare(`
                            UPDATE "LanSyncConfig"
                            SET "MasterUrl" = ?, "MasterPcName" = CASE WHEN ? <> '' THEN ? ELSE "MasterPcName" END,
                                "UpdatedAt" = datetime('now', 'localtime')
                            WHERE "ConfigID" = 1
                        `).run(m.url, pcName, pcName);
                        invalidateSyncConfigCache();
                        updateSyncModeMeta({ masterUrl: m.url, ...(pcName ? { masterPcName: pcName } : {}) });
                        console.log(`🔄 [LAN Sync] Master auto-reconnected: ${cfg.masterUrl} -> ${m.url} (${pcName || 'Master'})`);
                    }
                    return m.url;
                }
            }
        } catch (_) { }
        return null;
    })();

    try {
        return await rediscoveryInFlight;
    } finally {
        rediscoveryInFlight = null;
    }
}

async function discoverMasterOnLan(port = 4000, preferredPcName = '') {
    const list = await discoverMastersOnLan(port, preferredPcName);
    return list.length ? list[0].url : null;
}

module.exports = {
    processMasterExchange,
    runAgentSyncCycle,
    getPendingSnCount,
    getPendingSyncCount,
    startLanSyncBackgroundLoop,
    startUdpBeaconResponder,
    discoverMasterOnLan,
    discoverMastersOnLan,
    rediscoverPairedMasterUrl,
    probePairedMaster,
    collectDeltaRows,
    collectTombstones,
    applyIncomingTombstones,
    upsertIncomingRows,
    markRowsPushed,
    markTombstonesSynced,
    readMasterShopProfile,
    applyMasterShopProfileOnAgent,
    collectStaffProfiles,
    applyStaffProfilesOnAgent,
    setSyncAppliedListener,
    triggerAgentSyncSoon,
    syncAgentNowForSn,
    syncAndRefreshSn,
    repairAgentCrossUserAccountLinks,
    recalculateBalancesAfterSync
};
