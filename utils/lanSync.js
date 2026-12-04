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

function getExistingTablesSet(db) {
    return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name));
}

function getTableColumns(db, table) {
    return db.prepare(`PRAGMA table_info("${table}")`).all().map(c => c.name);
}

function getNowLocalSql(db) {
    return db.prepare("SELECT datetime('now', 'localtime') AS now").get().now;
}

function collectDeltaRows(db, since, scopeUserId = 1, includePendingOnly = false) {
    const existing = getExistingTablesSet(db);
    const out = {};

    for (const def of SYNC_TABLES) {
        if (def.table === 'UniversalTxnRegistry') continue;
        if (!existing.has(def.table)) continue;

        const colsSet = new Set(getTableColumns(db, def.table));
        let sql = `SELECT * FROM "${def.table}" WHERE "SyncUUID" IS NOT NULL AND "SyncUUID" <> ''`;
        const params = [];
        if (colsSet.has('UserID')) {
            sql += ` AND "UserID" = ?`;
            params.push(scopeUserId);
        }
        if (includePendingOnly) {
            sql += ` AND "SyncStatus" = 'PENDING_SN'`;
        } else if (since) {
            sql += ` AND ("UpdatedAt" > ? OR "SyncStatus" = 'PENDING_SN')`;
            params.push(since);
        }
        sql += ` ORDER BY "${def.pk}" ASC LIMIT 50000`;

        const rows = db.prepare(sql).all(...params);
        if (!rows.length) continue;

        // Attach FK SyncUUIDs so target PC can map local integer IDs safely
        for (const row of rows) {
            const fkMap = {};
            for (const fk of def.fks) {
                const fkVal = row[fk.col];
                if (fkVal !== null && fkVal !== undefined && existing.has(fk.ref)) {
                    const refRow = db.prepare(`SELECT "SyncUUID" FROM "${fk.ref}" WHERE "${fk.refPk}" = ?`).get(fkVal);
                    if (refRow && refRow.SyncUUID) fkMap[fk.col] = refRow.SyncUUID;
                }
            }
            row.__fkSyncUUIDs = fkMap;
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

function upsertIncomingRows(db, incomingMap, isMaster, targetUserId = 1) {
    const existing = getExistingTablesSet(db);
    const confirmedNumbers = [];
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
            delete mapped[def.pk];
            if (colsSet.has('UserID')) mapped.UserID = targetUserId;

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
                const incomingUpd = String(mapped.UpdatedAt || '');
                const localUpd = String(existingRow.UpdatedAt || '');
                const isPendingOnMaster = isMaster && (mapped.SyncStatus === 'PENDING_SN' || String(mapped.SNCode || '').startsWith('PENDING-'));

                if (!localUpd || incomingUpd > localUpd || isPendingOnMaster) {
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
                }
            }
        }
    }

    return { appliedCount, confirmedNumbers };
}

function processMasterExchange(body, meta = {}) {
    const db = getDb();
    ensureSyncSchema(db);
    const cfg = getSyncConfigSync(db);
    const masterUserId = cfg.syncUserId || 1;
    const serverNow = getNowLocalSql(db);
    const since = body?.since || null;
    const incomingRows = body?.rows || {};

    const tx = db.transaction(() => {
        const { appliedCount, confirmedNumbers } = upsertIncomingRows(db, incomingRows, true, masterUserId);
        const serverRows = collectDeltaRows(db, since, masterUserId, false);
        db.prepare(`UPDATE "LanSyncConfig" SET "LastSyncAt" = ?, "LastPeerStatus" = 'ONLINE', "LastSyncSummary" = ? WHERE "ConfigID" = 1`)
            .run(serverNow, `Synced ${appliedCount} incoming, issued ${confirmedNumbers.length} SNs`);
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

        return { serverNow, appliedCount, confirmedNumbers, serverRows };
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

async function runAgentSyncCycle() {
    if (syncInFlight) return { ok: false, skipped: true, reason: 'already_running' };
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
        const localRows = collectDeltaRows(db, cfg.lastSyncAt, agentUserId, false);
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 7000);

        const resp = await fetch(`${cfg.masterUrl}/api/sync/exchange`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Sync-Key': cfg.syncKey || ''
            },
            body: JSON.stringify({
                agentCode: cfg.agentCode,
                username: agentUsername,
                pcName: os.hostname() || 'Agent-PC',
                since: cfg.lastSyncAt,
                rows: localRows
            }),
            signal: ctrl.signal
        });
        clearTimeout(timer);

        if (!resp.ok) {
            const errJson = await resp.json().catch(() => ({}));
            const msg = errJson.error || `HTTP ${resp.status}`;
            db.prepare(`UPDATE "LanSyncConfig" SET "LastPeerStatus" = ? WHERE "ConfigID" = 1`).run(`ERROR: ${msg}`);
            invalidateSyncConfigCache();
            return { ok: false, error: msg };
        }

        const payload = await resp.json();
        const applyTx = db.transaction(() => {
            const confirmedCount = applyConfirmedNumbersOnAgent(db, payload.confirmedNumbers || []);
            const { appliedCount } = upsertIncomingRows(db, payload.serverRows || {}, false, agentUserId);
            const summary = `Pulled ${appliedCount}, confirmed ${confirmedCount} SNs`;
            db.prepare(`UPDATE "LanSyncConfig" SET "LastSyncAt" = ?, "LastPeerStatus" = 'ONLINE', "LastSyncSummary" = ? WHERE "ConfigID" = 1`)
                .run(payload.serverNow || getNowLocalSql(db), summary);
            invalidateSyncConfigCache();
            return { confirmedCount, appliedCount };
        });

        const res = applyTx();
        return { ok: true, ...res };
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
    }, 45000);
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
    startLanSyncBackgroundLoop,
    discoverMasterOnLan,
    discoverMastersOnLan
};
