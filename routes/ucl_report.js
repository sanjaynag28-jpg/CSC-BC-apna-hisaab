/**
 * routes/ucl_report.js
 * ---------------------------------------------------------------------------
 * Aadhaar UCL Rejection & Enrolment Report Router
 * Stored inside the main cash_management.db (table: UCLReportRecords)
 * so LAN Sync, backups, and Agent PCs all stay automatically in sync.
 *
 * One-time safe migration: if legacy database/data/ucl_report.db exists,
 * its records and import_logs are copied automatically via INSERT OR IGNORE.
 * ---------------------------------------------------------------------------
 */

'use strict';

const express = require('express');
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const { getDb } = require('../database/db');

const router = express.Router();

const LEGACY_DB_PATH = path.join(__dirname, '..', 'database', 'data', 'ucl_report.db');

let _initializedDb = null;
let _stmts = null;

function ensureUclReportTables(db) {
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
    `);

    // Ensure LAN Sync metadata columns exist when running standalone or before syncSchema re-runs
    try {
        const { ensureSyncSchema } = require('../database/syncSchema');
        ensureSyncSchema(db);
    } catch (_) { }
}

function migrateLegacyUclReportDb(db) {
    if (!fs.existsSync(LEGACY_DB_PATH)) return;
    let legacyDb = null;
    try {
        const curCount = db.prepare('SELECT COUNT(*) AS cnt FROM "UCLReportRecords"').get().cnt;
        legacyDb = new Database(LEGACY_DB_PATH, { readonly: true });
        const hasRecordsTbl = legacyDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='records'").get();
        if (!hasRecordsTbl) return;

        const legacyCount = legacyDb.prepare('SELECT COUNT(*) AS cnt FROM records').get().cnt;
        if (legacyCount === 0 || curCount >= legacyCount) return;

        const legacyRows = legacyDb.prepare('SELECT * FROM records').all();
        const ins = db.prepare(`
            INSERT OR IGNORE INTO "UCLReportRecords" (
                enrolment_no, slno, date_iso, time_str, date_time_key, appointment_id, type,
                mandatory_bio, is_nri, tin_no, operator_id, introducer, proof, resident_name,
                status, gst_amount, new_amount, update_amount, total_amount,
                processing_state, reject_reason, packet_skipped, foreign_resident, source_file, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        let migrated = 0;
        const tx = db.transaction((rows) => {
            for (const r of rows) {
                if (!r || !r.enrolment_no) continue;
                const info = ins.run(
                    r.enrolment_no, r.slno || 0, r.date_iso || '', r.time_str || '', r.date_time_key || '',
                    r.appointment_id || '', r.type || '', r.mandatory_bio || '', r.is_nri || '', r.tin_no || '',
                    r.operator_id || '', r.introducer || '', r.proof || '', r.resident_name || '',
                    r.status || '', r.gst_amount || 0, r.new_amount || 0, r.update_amount || 0, r.total_amount || 0,
                    r.processing_state || '', r.reject_reason || '', r.packet_skipped || '', r.foreign_resident || '',
                    r.source_file || '', r.updated_at || new Date().toISOString()
                );
                if (info && info.changes > 0) migrated++;
            }
        });
        tx(legacyRows);

        const hasLogsTbl = legacyDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='import_logs'").get();
        if (hasLogsTbl) {
            const curLogCount = db.prepare('SELECT COUNT(*) AS cnt FROM "UCLReportImportLogs"').get().cnt;
            if (curLogCount === 0) {
                const logs = legacyDb.prepare('SELECT * FROM import_logs').all();
                const logIns = db.prepare(`
                    INSERT INTO "UCLReportImportLogs" (file_name, added_count, updated_count, skipped_count, imported_at)
                    VALUES (?, ?, ?, ?, ?)
                `);
                for (const l of logs) {
                    logIns.run(l.file_name || '', l.added_count || 0, l.updated_count || 0, l.skipped_count || 0, l.imported_at || '');
                }
            }
        }

        if (migrated > 0) {
            console.log(`✅ [UCL Report] Migrated ${migrated} records from legacy ucl_report.db into main cash_management.db`);
        }
    } catch (err) {
        console.warn('⚠️ [UCL Report] Legacy migration skipped:', err.message);
    } finally {
        if (legacyDb) {
            try { legacyDb.close(); } catch (_) { }
        }
    }
}

function getUclReportDb() {
    const db = getDb();
    if (_initializedDb === db && _stmts) return db;

    ensureUclReportTables(db);
    migrateLegacyUclReportDb(db);

    const cols = new Set(db.prepare('PRAGMA table_info("UCLReportRecords")').all().map(c => c.name));
    const hasSyncUpdatedAt = cols.has('UpdatedAt');
    const hasSyncDirty = cols.has('SyncDirty');

    _stmts = {
        selectById: db.prepare('SELECT * FROM "UCLReportRecords" WHERE "enrolment_no" = ?'),
        selectAll: db.prepare('SELECT * FROM "UCLReportRecords" ORDER BY "slno" DESC, "date_time_key" DESC'),
        countAll: db.prepare('SELECT COUNT(*) AS cnt FROM "UCLReportRecords"'),
        insertStmt: db.prepare(`
            INSERT INTO "UCLReportRecords" (
                enrolment_no, slno, date_iso, time_str, date_time_key, appointment_id, type,
                mandatory_bio, is_nri, tin_no, operator_id, introducer, proof, resident_name,
                status, gst_amount, new_amount, update_amount, total_amount,
                processing_state, reject_reason, packet_skipped, foreign_resident, source_file, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `),
        updateStmt: db.prepare(`
            UPDATE "UCLReportRecords" SET
                slno = ?, date_iso = ?, time_str = ?, date_time_key = ?, appointment_id = ?, type = ?,
                mandatory_bio = ?, is_nri = ?, tin_no = ?, operator_id = ?, introducer = ?, proof = ?, resident_name = ?,
                status = ?, gst_amount = ?, new_amount = ?, update_amount = ?, total_amount = ?,
                processing_state = ?, reject_reason = ?, packet_skipped = ?, foreign_resident = ?, source_file = ?, updated_at = ?
                ${hasSyncUpdatedAt ? ', "UpdatedAt" = datetime(\'now\', \'localtime\'), "SyncStatus" = \'SYNCED\'' : ''}
                ${hasSyncDirty ? ', "SyncDirty" = 1' : ''}
            WHERE enrolment_no = ?
        `),
        logStmt: db.prepare(`
            INSERT INTO "UCLReportImportLogs" (file_name, added_count, updated_count, skipped_count, imported_at)
            VALUES (?, ?, ?, ?, ?)
        `)
    };
    _initializedDb = db;
    return db;
}

function rowToRecord(row) {
    return {
        slno: row.slno,
        enrolmentNo: row.enrolment_no,
        dateIso: row.date_iso,
        timeStr: row.time_str,
        dateTimeKey: row.date_time_key,
        appointmentId: row.appointment_id,
        type: row.type,
        mandatoryBio: row.mandatory_bio,
        isNri: row.is_nri,
        tinNo: row.tin_no,
        operatorId: row.operator_id,
        introducer: row.introducer,
        proof: row.proof,
        residentName: row.resident_name,
        status: row.status,
        gstAmount: row.gst_amount,
        newAmount: row.new_amount,
        updateAmount: row.update_amount,
        totalAmount: row.total_amount,
        processingState: row.processing_state,
        rejectReason: row.reject_reason,
        packetSkipped: row.packet_skipped,
        foreignResident: row.foreign_resident,
        sourceFile: row.source_file
    };
}

function upsertRecords(records, fileName = 'manual') {
    const db = getUclReportDb();
    let added = 0;
    let updated = 0;
    let skipped = 0;
    const now = new Date().toISOString();

    const runTx = db.transaction((items) => {
        for (const rec of items) {
            if (!rec || !rec.enrolmentNo) continue;
            const existingRow = _stmts.selectById.get(rec.enrolmentNo);
            if (!existingRow) {
                _stmts.insertStmt.run(
                    rec.enrolmentNo, rec.slno || 0, rec.dateIso || '', rec.timeStr || '', rec.dateTimeKey || '',
                    rec.appointmentId || '', rec.type || '', rec.mandatoryBio || '', rec.isNri || '', rec.tinNo || '',
                    rec.operatorId || '', rec.introducer || '', rec.proof || '', rec.residentName || '',
                    rec.status || '', rec.gstAmount || 0, rec.newAmount || 0, rec.updateAmount || 0, rec.totalAmount || 0,
                    rec.processingState || '', rec.rejectReason || '', rec.packetSkipped || '', rec.foreignResident || '',
                    rec.sourceFile || fileName, now
                );
                added++;
            } else {
                const oldRec = rowToRecord(existingRow);
                let changed = false;
                const merged = { ...oldRec };

                const strFields = [
                    'appointmentId', 'type', 'mandatoryBio', 'isNri', 'tinNo',
                    'operatorId', 'introducer', 'proof', 'residentName',
                    'processingState', 'rejectReason', 'packetSkipped', 'foreignResident'
                ];
                for (const f of strFields) {
                    if (rec[f] && rec[f] !== merged[f]) {
                        merged[f] = rec[f];
                        changed = true;
                    }
                }

                if (rec.status && rec.status !== merged.status) {
                    if (!(merged.status !== 'InProcess' && rec.status === 'InProcess')) {
                        merged.status = rec.status;
                        changed = true;
                    }
                }

                for (const nf of ['gstAmount', 'newAmount', 'updateAmount', 'totalAmount']) {
                    if ((rec[nf] || 0) > 0 && rec[nf] !== merged[nf]) {
                        merged[nf] = rec[nf];
                        changed = true;
                    }
                }

                if (changed) {
                    _stmts.updateStmt.run(
                        merged.slno || 0, merged.dateIso || '', merged.timeStr || '', merged.dateTimeKey || '',
                        merged.appointmentId || '', merged.type || '', merged.mandatoryBio || '', merged.isNri || '', merged.tinNo || '',
                        merged.operatorId || '', merged.introducer || '', merged.proof || '', merged.residentName || '',
                        merged.status || '', merged.gstAmount || 0, merged.newAmount || 0, merged.updateAmount || 0, merged.totalAmount || 0,
                        merged.processingState || '', merged.rejectReason || '', merged.packetSkipped || '', merged.foreignResident || '',
                        rec.sourceFile || merged.sourceFile || fileName, now,
                        merged.enrolmentNo
                    );
                    updated++;
                } else {
                    skipped++;
                }
            }
        }
        _stmts.logStmt.run(fileName, added, updated, skipped, now);
    });

    runTx(Array.isArray(records) ? records : []);
    const total = _stmts.countAll.get().cnt;
    return { added, updated, skipped, total };
}

router.get('/records', (req, res) => {
    try {
        getUclReportDb();
        const rows = _stmts.selectAll.all();
        res.json({ records: rows.map(rowToRecord) });
    } catch (err) {
        console.error('[UCL Report Records Error]:', err);
        res.status(500).json({ error: err.message });
    }
});

router.post('/import', (req, res) => {
    try {
        const payload = req.body || {};
        const result = upsertRecords(payload.records || [], payload.fileName || 'upload');
        res.json(result);
    } catch (err) {
        console.error('[UCL Report Import Error]:', err);
        res.status(400).json({ error: err.message });
    }
});

router.post('/clear', (req, res) => {
    res.status(403).json({
        ok: false,
        error: 'Clear Saved Data is disabled to protect saved UCL records.'
    });
});

module.exports = router;
module.exports.getUclReportDb = getUclReportDb;
