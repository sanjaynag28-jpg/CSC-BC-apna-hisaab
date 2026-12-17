/**
 * routes/ucl_report.js
 * ---------------------------------------------------------------------------
 * Aadhaar UCL Rejection & Enrolment Report Router (merged from D:\data recject)
 * Uses a dedicated SQLite DB at database/data/ucl_report.db so main
 * cash_management.db accounting tables remain 100% isolated.
 * ---------------------------------------------------------------------------
 */

'use strict';

const express = require('express');
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const router = express.Router();

const DATA_DIR = path.join(__dirname, '..', 'database', 'data');
if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
}
const DB_PATH = path.join(DATA_DIR, 'ucl_report.db');

let _db = null;
let _stmts = null;

function getUclReportDb() {
    if (_db) return _db;
    const db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.exec(`
        CREATE TABLE IF NOT EXISTS records (
            enrolment_no TEXT PRIMARY KEY,
            slno INTEGER,
            date_iso TEXT,
            time_str TEXT,
            date_time_key TEXT,
            appointment_id TEXT,
            type TEXT,
            mandatory_bio TEXT,
            is_nri TEXT,
            tin_no TEXT,
            operator_id TEXT,
            introducer TEXT,
            proof TEXT,
            resident_name TEXT,
            status TEXT,
            gst_amount REAL DEFAULT 0,
            new_amount REAL DEFAULT 0,
            update_amount REAL DEFAULT 0,
            total_amount REAL DEFAULT 0,
            processing_state TEXT,
            reject_reason TEXT,
            packet_skipped TEXT,
            foreign_resident TEXT,
            source_file TEXT,
            updated_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_records_status ON records(status);
        CREATE INDEX IF NOT EXISTS idx_records_date ON records(date_iso);
        CREATE INDEX IF NOT EXISTS idx_records_operator ON records(operator_id);

        CREATE TABLE IF NOT EXISTS import_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            file_name TEXT,
            added_count INTEGER,
            updated_count INTEGER,
            skipped_count INTEGER,
            imported_at TEXT
        );
    `);
    _db = db;
    _stmts = {
        selectById: db.prepare('SELECT * FROM records WHERE enrolment_no = ?'),
        selectAll: db.prepare('SELECT * FROM records ORDER BY slno DESC, date_time_key DESC'),
        countAll: db.prepare('SELECT COUNT(*) AS cnt FROM records'),
        insertStmt: db.prepare(`
            INSERT INTO records (
                enrolment_no, slno, date_iso, time_str, date_time_key, appointment_id, type,
                mandatory_bio, is_nri, tin_no, operator_id, introducer, proof, resident_name,
                status, gst_amount, new_amount, update_amount, total_amount,
                processing_state, reject_reason, packet_skipped, foreign_resident, source_file, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `),
        updateStmt: db.prepare(`
            UPDATE records SET
                slno = ?, date_iso = ?, time_str = ?, date_time_key = ?, appointment_id = ?, type = ?,
                mandatory_bio = ?, is_nri = ?, tin_no = ?, operator_id = ?, introducer = ?, proof = ?, resident_name = ?,
                status = ?, gst_amount = ?, new_amount = ?, update_amount = ?, total_amount = ?,
                processing_state = ?, reject_reason = ?, packet_skipped = ?, foreign_resident = ?, source_file = ?, updated_at = ?
            WHERE enrolment_no = ?
        `),
        logStmt: db.prepare(`
            INSERT INTO import_logs (file_name, added_count, updated_count, skipped_count, imported_at)
            VALUES (?, ?, ?, ?, ?)
        `)
    };
    return _db;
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
    try {
        const db = getUclReportDb();
        db.exec('DELETE FROM records; DELETE FROM import_logs;');
        res.json({ ok: true });
    } catch (err) {
        console.error('[UCL Report Clear Error]:', err);
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;
