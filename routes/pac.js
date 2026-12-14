/**
 * routes/pac.js
 * ---------------------------------------------------------------------------
 * CSC Aadhaar PAC (Packet Authentication Code) Management Router
 * 
 * Features:
 * - PAC Code Stock Management (Available, Used, Expired)
 * - Wallet Deduction Tracking (₹50 per PAC)
 * - Linkage with UCL Updates and Resident/EID Packets
 * ---------------------------------------------------------------------------
 */

const express = require('express');
const router = express.Router();
const { query } = require('../database/db');
const { logAudit } = require('../utils/auditLogger');
const { escapeLike } = require('../utils/helpers');

// ============================================================================
// 1. GET /api/pac - List PAC Codes & KPI Stats
// ============================================================================
router.get('/', async (req, res) => {
    try {
        const userId = req.user.UserID;
        const { search, status, startDate, endDate } = req.query;

        let whereClause = 'WHERE IsDeleted = 0 AND UserID = @userId';
        const params = { userId };

        if (status && status !== 'all') {
            whereClause += ' AND Status = @status';
            params.status = status;
        }

        if (startDate && /^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
            whereClause += ' AND CAST(GenerationDate AS DATE) >= @startDate';
            params.startDate = startDate;
        }
        if (endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
            whereClause += ' AND CAST(GenerationDate AS DATE) <= @endDate';
            params.endDate = endDate;
        }

        if (search && search.trim()) {
            params.search = `%${escapeLike(search.trim())}%`;
            whereClause += ` AND (
                PACCode LIKE @search ESCAPE '\\' OR
                OperatorID LIKE @search ESCAPE '\\' OR
                UsedForCustomerName LIKE @search ESCAPE '\\' OR
                UsedForSID LIKE @search ESCAPE '\\' OR
                Notes LIKE @search ESCAPE '\\'
            )`;
        }

        // KPI Counts (including Today & This Month report breakdown)
        const now = new Date();
        const pad2 = n => String(n).padStart(2, '0');
        const todayStr = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
        const monthStartStr = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-01`;
        const kpiRes = await query(`
            SELECT
                SUM(CASE WHEN Status = 'Available' THEN 1 ELSE 0 END) AS AvailableCount,
                SUM(CASE WHEN Status = 'Hold' THEN 1 ELSE 0 END) AS HoldCount,
                COUNT(*) AS TotalCount,
                SUM(CASE WHEN Status = 'Used' THEN 1 ELSE 0 END) AS UsedCount,
                ISNULL(SUM(CASE WHEN Status = 'Used' THEN WalletDeduction ELSE 0 END), 0) AS WalletSpent,
                ISNULL(SUM(WalletDeduction), 0) AS TotalWalletDeducted,
                SUM(CASE WHEN CAST(GenerationDate AS DATE) = @todayStr THEN 1 ELSE 0 END) AS TodayGenerated,
                SUM(CASE WHEN Status = 'Used' AND CAST(ISNULL(UsedDate, ISNULL(UpdatedAt, GenerationDate)) AS DATE) = @todayStr THEN 1 ELSE 0 END) AS TodayUsed,
                SUM(CASE WHEN CAST(GenerationDate AS DATE) >= @monthStartStr THEN 1 ELSE 0 END) AS MonthGenerated,
                SUM(CASE WHEN Status = 'Used' AND CAST(ISNULL(UsedDate, ISNULL(UpdatedAt, GenerationDate)) AS DATE) >= @monthStartStr THEN 1 ELSE 0 END) AS MonthUsed
            FROM PACEntries
            WHERE IsDeleted = 0 AND UserID = @userId
        `, { userId, todayStr, monthStartStr });
        const kpi = kpiRes.recordset[0] || {};

        const listRes = await query(`
            SELECT *
            FROM PACEntries
            ${whereClause}
            ORDER BY Status ASC, GenerationDate DESC, PACID DESC
        `, params);

        res.json({
            success: true,
            data: listRes.recordset,
            stats: {
                available: kpi.AvailableCount || 0,
                hold: kpi.HoldCount || 0,
                total: kpi.TotalCount || 0,
                used: kpi.UsedCount || 0,
                walletSpent: parseFloat(kpi.WalletSpent || 0),
                totalWalletDeducted: parseFloat(kpi.TotalWalletDeducted || 0),
                todayGenerated: kpi.TodayGenerated || 0,
                todayUsed: kpi.TodayUsed || 0,
                monthGenerated: kpi.MonthGenerated || 0,
                monthUsed: kpi.MonthUsed || 0
            }
        });
    } catch (err) {
        console.error('[PAC List Error]:', err);
        res.status(500).json({ success: false, error: 'PAC codes load nahi ho sake: ' + err.message });
    }
});

// ============================================================================
// 2. POST /api/pac - Add New PAC Code(s)
// ============================================================================
router.post('/', async (req, res) => {
    try {
        const userId = req.user.UserID;
        const body = req.body;

        const pacCode = (body.pacCode || body.PACCode || '').trim();
        if (!pacCode) {
            return res.status(400).json({ success: false, error: 'PAC Code enter karein' });
        }

        const operatorId = (body.operatorId || body.OperatorID || '').trim();
        const walletDeduction = parseFloat(body.walletDeduction ?? body.WalletDeduction ?? 50.00);
        if (!Number.isFinite(walletDeduction) || walletDeduction < 0) {
            return res.status(400).json({ success: false, error: 'Wallet deduction 0 ya usse zyada valid number hona chahiye' });
        }
        const expiryDate = body.expiryDate || body.ExpiryDate || null;
        const notes = body.notes || body.Notes || null;

        // Check duplicate
        const dupRes = await query(`
            SELECT PACID FROM PACEntries 
            WHERE PACCode = @pacCode AND UserID = @userId AND IsDeleted = 0
        `, { pacCode, userId });

        if (dupRes.recordset?.length) {
            return res.status(400).json({ success: false, error: `PAC Code '${pacCode}' pehle se darz hai` });
        }

        const insertRes = await query(`
            INSERT INTO PACEntries (
                UserID, PACCode, OperatorID, WalletDeduction, GenerationDate,
                ExpiryDate, Status, Notes, IsActive, IsDeleted, CreatedAt, UpdatedAt
            ) VALUES (
                @userId, @pacCode, @operatorId, @walletDeduction, GETDATE(),
                @expiryDate, 'Available', @notes, 1, 0, GETDATE(), GETDATE()
            );
            SELECT SCOPE_IDENTITY() AS PACID;
        `, {
            userId,
            pacCode,
            operatorId: operatorId || null,
            walletDeduction,
            expiryDate: expiryDate || null,
            notes: notes || null
        });

        const pacId = insertRes.recordset[0].PACID;

        await logAudit({
            userId,
            action: 'CREATE',
            module: 'PAC',
            tableName: 'PACEntries',
            recordId: pacId,
            entityName: pacCode,
            amount: walletDeduction,
            description: `PAC Code ${pacCode} darz ho gaya!`,
            newData: { pacCode, walletDeduction }
        });

        res.json({
            success: true,
            data: { pacId, pacCode },
            message: `PAC Code ${pacCode} darz ho gaya!`
        });
    } catch (err) {
        console.error('[PAC Add Error]:', err);
        res.status(500).json({ success: false, error: 'PAC code save nahi ho saka: ' + err.message });
    }
});

// ============================================================================
// 2B. POST /api/pac/bulk - Bulk Extract & Add PAC Codes
// ============================================================================
router.post('/bulk', async (req, res) => {
    try {
        const userId = req.user.UserID;
        const { rawText, pacCodes, walletDeduction } = req.body || {};
        const ded = parseFloat(walletDeduction ?? 75.00);
        if (!Number.isFinite(ded) || ded < 0) {
            return res.status(400).json({ success: false, error: 'Wallet deduction valid hona chahiye' });
        }
        let codes = Array.isArray(pacCodes) ? pacCodes : [];
        if (rawText) {
            const matches = String(rawText).match(/\b\d{8}\b/g) || [];
            codes = codes.concat(matches);
        }
        const unique = [...new Set(codes.map(c => String(c).trim()).filter(Boolean))];
        if (!unique.length) {
            return res.status(400).json({ success: false, error: 'Koi valid 8-digit PAC code nahi mila' });
        }
        let savedCount = 0;
        let skippedCount = 0;
        for (const code of unique) {
            const dup = await query(`SELECT PACID FROM PACEntries WHERE PACCode = @code AND UserID = @userId AND IsDeleted = 0`, { code, userId });
            if (dup.recordset?.length) {
                skippedCount++;
                continue;
            }
            await query(`
                INSERT INTO PACEntries (UserID, PACCode, WalletDeduction, GenerationDate, Status, Notes, IsActive, IsDeleted, CreatedAt, UpdatedAt)
                VALUES (@userId, @code, @ded, GETDATE(), 'Available', 'Bulk Added', 1, 0, GETDATE(), GETDATE())
            `, { userId, code, ded });
            savedCount++;
        }
        res.json({ success: true, savedCount, skippedCount, message: `${savedCount} PAC add hue (${skippedCount} duplicate skip)` });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// ============================================================================
// 2C. DELETE /api/pac/old-used - Delete Used PACs from previous months
// ============================================================================
router.delete('/old-used', async (req, res) => {
    try {
        const userId = req.user.UserID;
        const now = new Date();
        const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
        const delRes = await query(`
            UPDATE PACEntries
            SET IsDeleted = 1, UpdatedAt = GETDATE()
            WHERE UserID = @userId AND IsDeleted = 0 AND Status = 'Used'
              AND CAST(ISNULL(UsedDate, ISNULL(UpdatedAt, GenerationDate)) AS DATE) < @monthStart
        `, { userId, monthStart });
        const affected = delRes.rowsAffected?.[0] || 0;
        res.json({ success: true, deletedCount: affected, message: `${affected} purane Used PAC delete kiye gaye` });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// ============================================================================
// 2D. POST /api/pac/bulk-status - Bulk Update Status (Used / Available / Hold)
// ============================================================================
router.post('/bulk-status', async (req, res) => {
    try {
        const userId = req.user.UserID;
        const { ids, status, usedForCustomerName } = req.body || {};
        const allowedStatuses = new Set(['Available', 'Used', 'Hold']);
        if (!allowedStatuses.has(status)) {
            return res.status(400).json({ success: false, error: 'Valid status chunein (Available, Used, Hold)' });
        }
        const validIds = [...new Set((Array.isArray(ids) ? ids : []).map(x => parseInt(x, 10)).filter(n => Number.isInteger(n) && n > 0))];
        if (!validIds.length) {
            return res.status(400).json({ success: false, error: 'Kam se kam 1 PAC select karein' });
        }

        let updatedCount = 0;
        const CHUNK = 200;
        for (let i = 0; i < validIds.length; i += CHUNK) {
            const slice = validIds.slice(i, i + CHUNK);
            const params = {
                userId,
                status,
                usedForCustomerName: usedForCustomerName || (status === 'Used' ? 'Bulk Marked Used' : null)
            };
            const ph = slice.map((id, idx) => {
                params[`id${idx}`] = id;
                return `@id${idx}`;
            });
            const updRes = await query(`
                UPDATE PACEntries
                SET Status = @status,
                    UsedForCustomerName = CASE WHEN @status = 'Available' THEN NULL ELSE COALESCE(UsedForCustomerName, @usedForCustomerName) END,
                    UsedForSID = CASE WHEN @status = 'Available' THEN NULL ELSE UsedForSID END,
                    UsedDate = CASE WHEN @status = 'Used' THEN COALESCE(UsedDate, GETDATE()) WHEN @status = 'Available' THEN NULL ELSE UsedDate END,
                    UpdatedAt = GETDATE()
                WHERE UserID = @userId AND IsDeleted = 0 AND PACID IN (${ph.join(',')})
            `, params);
            updatedCount += updRes.rowsAffected?.[0] || 0;
        }

        res.json({
            success: true,
            updatedCount,
            message: `${updatedCount} PAC(s) ko '${status}' mark kiya gaya`
        });
    } catch (err) {
        console.error('[PAC Bulk Status Error]:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// ============================================================================
// 2E. POST /api/pac/bulk-delete - Bulk Soft Delete PAC Codes
// ============================================================================
router.post('/bulk-delete', async (req, res) => {
    try {
        const userId = req.user.UserID;
        const { ids } = req.body || {};
        const validIds = [...new Set((Array.isArray(ids) ? ids : []).map(x => parseInt(x, 10)).filter(n => Number.isInteger(n) && n > 0))];
        if (!validIds.length) {
            return res.status(400).json({ success: false, error: 'Delete karne ke liye kam se kam 1 PAC select karein' });
        }

        let deletedCount = 0;
        const CHUNK = 200;
        for (let i = 0; i < validIds.length; i += CHUNK) {
            const slice = validIds.slice(i, i + CHUNK);
            const params = { userId };
            const ph = slice.map((id, idx) => {
                params[`id${idx}`] = id;
                return `@id${idx}`;
            });
            const delRes = await query(`
                UPDATE PACEntries
                SET IsDeleted = 1, UpdatedAt = GETDATE()
                WHERE UserID = @userId AND IsDeleted = 0 AND PACID IN (${ph.join(',')})
            `, params);
            deletedCount += delRes.rowsAffected?.[0] || 0;
        }

        res.json({
            success: true,
            deletedCount,
            message: `${deletedCount} PAC(s) delete kiye gaye`
        });
    } catch (err) {
        console.error('[PAC Bulk Delete Error]:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// ============================================================================
// 3. PUT /api/pac/:id - Update PAC Status / Details
// ============================================================================
router.put('/:id', async (req, res) => {
    try {
        const userId = req.user.UserID;
        const id = parseInt(req.params.id, 10);
        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({ success: false, error: 'Invalid PAC ID' });
        }
        const { status, notes, usedForCustomerName, usedForSID } = req.body;

        const updRes = await query(`
            UPDATE PACEntries
            SET Status = ISNULL(@status, Status),
                Notes = ISNULL(@notes, Notes),
                UsedForCustomerName = CASE WHEN @status = 'Available' THEN NULL ELSE ISNULL(@usedForCustomerName, UsedForCustomerName) END,
                UsedForSID = CASE WHEN @status = 'Available' THEN NULL ELSE ISNULL(@usedForSID, UsedForSID) END,
                UsedDate = CASE WHEN @status = 'Used' THEN GETDATE() WHEN @status = 'Available' THEN NULL ELSE UsedDate END,
                UpdatedAt = GETDATE()
            WHERE PACID = @id AND UserID = @userId AND IsDeleted = 0
        `, {
            id,
            userId,
            status: status || null,
            notes: notes || null,
            usedForCustomerName: usedForCustomerName || null,
            usedForSID: usedForSID || null
        });

        if (!updRes.rowsAffected?.[0]) {
            return res.status(404).json({ success: false, error: 'PAC code nahi mila' });
        }
        res.json({ success: true, message: 'PAC code update ho gaya' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// ============================================================================
// 4. DELETE /api/pac/:id - Soft Delete PAC Code
// ============================================================================
router.delete('/:id', async (req, res) => {
    try {
        const userId = req.user.UserID;
        const id = parseInt(req.params.id, 10);
        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({ success: false, error: 'Invalid PAC ID' });
        }

        const delRes = await query(`
            UPDATE PACEntries
            SET IsDeleted = 1, UpdatedAt = GETDATE()
            WHERE PACID = @id AND UserID = @userId AND IsDeleted = 0
        `, { id, userId });

        if (!delRes.rowsAffected?.[0]) {
            return res.status(404).json({ success: false, error: 'PAC code nahi mila' });
        }
        res.json({ success: true, message: 'PAC code hata diya gaya' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;
