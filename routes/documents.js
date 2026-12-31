// ============================================================================
// DOCUMENTS ROUTES — Customer/Shop ke sabhi prakar ke documents (files)
// Upload, View, Print, Download, Rename, Delete — sab kuch live DB se linked
// Data-safety: delete par file recycle folder me jati hai (0 data loss)
// Multi-Tenant: har dukan ka document storage isolated by UserID
// ============================================================================
const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { query } = require('../database/db');
const { logAudit } = require('../utils/auditLogger');
const { ensureDocFileAvailable } = require('../utils/lanDocProxy');

// ---------------------------------------------------------------------------
// Uploads directory (project ke andar hi — portable)
// ---------------------------------------------------------------------------
const UPLOAD_DIR = path.join(__dirname, '..', 'public', 'uploads', 'documents');
const RECYCLE_DIR = path.join(UPLOAD_DIR, '_recycle');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
if (!fs.existsSync(RECYCLE_DIR)) fs.mkdirSync(RECYCLE_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// Multer storage config — unique filename, original name DB me save hoga
// ---------------------------------------------------------------------------
const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    filename: (req, file, cb) => {
        const safeExt = path.extname(file.originalname).toLowerCase().replace(/[^a-z0-9.]/g, '').substring(0, 15);
        const unique = `DOC_${Date.now()}_${Math.round(Math.random() * 1e6)}`;
        cb(null, unique + safeExt);
    }
});

const ALLOWED_MIMES = new Set([
    'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/bmp',
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'text/plain', 'text/csv'
]);

// Allowed file extensions
const ALLOWED_EXTENSIONS = new Set([
    '.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp',
    '.pdf', '.txt', '.csv',
    '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx'
]);

// Path traversal guard & safe disk path resolver
function getResolvedDocPath(filePath, fileName) {
    if (!filePath && !fileName) return null;

    // Check by fileName inside UPLOAD_DIR
    const base = fileName ? path.basename(fileName) : (filePath ? path.basename(filePath) : null);
    if (base) {
        const candidate = path.join(UPLOAD_DIR, base);
        const resolved = path.resolve(candidate);
        const root = path.resolve(UPLOAD_DIR);
        if (resolved.startsWith(root + path.sep) && fs.existsSync(resolved)) {
            return resolved;
        }
    }

    // Check if filePath is already absolute
    if (filePath && path.isAbsolute(filePath)) {
        const resolved = path.resolve(filePath);
        const root = path.resolve(UPLOAD_DIR);
        if ((resolved === root || resolved.startsWith(root + path.sep)) && fs.existsSync(resolved)) {
            return resolved;
        }
    }

    // Check relative to public directory (e.g. '/uploads/documents/...' or 'uploads/documents/...')
    if (filePath) {
        const cleanRel = filePath.replace(/^[/\\]+/, '');
        const candidate = path.resolve(path.join(__dirname, '..', 'public', cleanRel));
        const pubRoot = path.resolve(path.join(__dirname, '..', 'public'));
        if (candidate.startsWith(pubRoot + path.sep) && fs.existsSync(candidate)) {
            return candidate;
        }
    }

    // Fallback: candidate path inside UPLOAD_DIR even if file doesn't exist yet (for move/delete checks)
    if (base) {
        const candidate = path.resolve(path.join(UPLOAD_DIR, base));
        const root = path.resolve(UPLOAD_DIR);
        if (candidate.startsWith(root + path.sep)) {
            return candidate;
        }
    }

    return null;
}

function isInsideUploadDir(filePath, fileName) {
    if (!filePath && !fileName) return false;
    const resolved = getResolvedDocPath(filePath, fileName);
    return Boolean(resolved);
}

// Google Drive / external link wali documents
function isExternalUrl(filePath) {
    if (!filePath || typeof filePath !== 'string') return false;
    return /^https?:\/\//i.test(filePath.trim());
}

const upload = multer({
    storage,
    limits: { fileSize: 25 * 1024 * 1024, files: 15 }, // 25MB per file, max 15
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname || '').toLowerCase();
        if (!ALLOWED_EXTENSIONS.has(ext)) {
            return cb(new Error(`File type allowed nahi hai: ${ext || 'unknown'}`));
        }
        if (!ALLOWED_MIMES.has(file.mimetype)) {
            return cb(new Error(`File type allowed nahi hai: ${file.mimetype}`));
        }
        cb(null, true);
    }
});

// ---------------------------------------------------------------------------
// Table setup
// ---------------------------------------------------------------------------
async function ensureDocumentsTable() {
    try {
        await query(`
            CREATE TABLE IF NOT EXISTS Documents (
                DocumentID INTEGER PRIMARY KEY AUTOINCREMENT,
                UserID INTEGER NOT NULL DEFAULT 1,
                CustomerID INTEGER NULL,
                FileName TEXT NOT NULL,
                OriginalName TEXT NOT NULL,
                FileType TEXT,
                FileSize INTEGER DEFAULT 0,
                FilePath TEXT NOT NULL,
                UploadedBy TEXT DEFAULT 'shop',
                Description TEXT NULL,
                IsArchived INTEGER DEFAULT 0,
                CreatedAt TEXT DEFAULT (datetime('now', 'localtime')),
                UpdatedAt TEXT DEFAULT (datetime('now', 'localtime')),
                EntityType TEXT NULL,
                EntityID INTEGER NULL
            )
        `);
    } catch (err) {
        console.error('⚠️ Documents table setup notice:', err.message);
    }
}
ensureDocumentsTable();

// Helper to derive normalized document category SQL expression (supports extensions & MIME types)
function docCategoryCaseSql(alias = 'd') {
    const col = alias ? `${alias}.FileType` : 'FileType';
    const nameCol = alias ? `${alias}.OriginalName` : 'OriginalName';
    return `CASE
        WHEN LOWER(IFNULL(${col}, '')) IN ('.jpg','.jpeg','.png','.gif','.webp','.bmp','.svg')
          OR LOWER(IFNULL(${col}, '')) LIKE 'image/%'
          OR LOWER(IFNULL(${nameCol}, '')) LIKE '%.jpg'
          OR LOWER(IFNULL(${nameCol}, '')) LIKE '%.jpeg'
          OR LOWER(IFNULL(${nameCol}, '')) LIKE '%.png'
          OR LOWER(IFNULL(${nameCol}, '')) LIKE '%.gif'
          OR LOWER(IFNULL(${nameCol}, '')) LIKE '%.webp' THEN 'image'
        WHEN LOWER(IFNULL(${col}, '')) IN ('.pdf', 'application/pdf')
          OR LOWER(IFNULL(${nameCol}, '')) LIKE '%.pdf' THEN 'pdf'
        WHEN LOWER(IFNULL(${col}, '')) IN ('.doc','.docx','.txt','.rtf','.csv')
          OR LOWER(IFNULL(${col}, '')) LIKE '%word%'
          OR LOWER(IFNULL(${col}, '')) LIKE 'text/%' THEN 'document'
        WHEN LOWER(IFNULL(${col}, '')) IN ('.xls','.xlsx')
          OR LOWER(IFNULL(${col}, '')) LIKE '%excel%'
          OR LOWER(IFNULL(${col}, '')) LIKE '%spreadsheet%' THEN 'excel'
        WHEN LOWER(IFNULL(${col}, '')) IN ('.ppt','.pptx')
          OR LOWER(IFNULL(${col}, '')) LIKE '%powerpoint%'
          OR LOWER(IFNULL(${col}, '')) LIKE '%presentation%' THEN 'presentation'
        ELSE 'other'
    END`;
}

// Helper to standardize EntityType casing and values across all uploads and modules
function normalizeEntityType(rawType, customerId = null) {
    if (!rawType) return customerId ? 'Customer' : 'Shop';
    const lower = String(rawType).trim().toLowerCase();
    switch (lower) {
        case 'customer': return 'Customer';
        case 'csc': return 'CSC';
        case 'billpay':
        case 'billpayment': return 'BillPay';
        case 'invoice':
        case 'invoices': return 'Invoice';
        case 'khata': return 'Khata';
        case 'transaction':
        case 'bc': return 'BC';
        case 'shop': return 'Shop';
        default: return String(rawType).trim();
    }
}

// ===========================================================================
// POST /api/documents/upload — file upload (single/multiple, entity/customer linked)
// ===========================================================================
router.post('/upload', upload.array('files', 15), async (req, res) => {
    try {
        const userId = req.user.UserID;
        if (!req.files || req.files.length === 0) {
            return res.status(400).json({ success: false, error: 'Koi file select nahi hui' });
        }

        let customerId = req.body.CustomerID ? parseInt(req.body.CustomerID) : null;
        let entityType = normalizeEntityType(req.body.EntityType || req.body.entityType, customerId);
        let entityId = (req.body.EntityID || req.body.entityId) ? parseInt(req.body.EntityID || req.body.entityId) : (entityType === 'Customer' ? customerId : null);
        const uploadedBy = (req.body.UploadedBy || 'shop').trim().substring(0, 50);
        const description = (req.body.Description || '').trim().substring(0, 500) || null;

        // Auto-resolve CustomerID from Entity if not directly provided
        if (!customerId && entityId) {
            try {
                if (entityType === 'CSC') {
                    const cscR = await query('SELECT CustomerID FROM CSCApplications WHERE AppID = @id AND UserID = @userId', { id: entityId, userId });
                    if (cscR.recordset.length && cscR.recordset[0].CustomerID) customerId = cscR.recordset[0].CustomerID;
                } else if (entityType === 'Invoice') {
                    const invR = await query('SELECT CustomerID FROM Invoices WHERE InvoiceID = @id AND UserID = @userId', { id: entityId, userId });
                    if (invR.recordset.length && invR.recordset[0].CustomerID) customerId = invR.recordset[0].CustomerID;
                } else if (entityType === 'Khata') {
                    const khR = await query('SELECT CustomerID FROM KhataEntries WHERE KhataID = @id AND UserID = @userId', { id: entityId, userId });
                    if (khR.recordset.length && khR.recordset[0].CustomerID) customerId = khR.recordset[0].CustomerID;
                } else if (entityType === 'BillPay') {
                    const bpR = await query('SELECT CustomerID FROM BillPayments WHERE PaymentID = @id AND UserID = @userId', { id: entityId, userId });
                    if (bpR.recordset.length && bpR.recordset[0].CustomerID) customerId = bpR.recordset[0].CustomerID;
                } else if (entityType === 'BC') {
                    const txR = await query('SELECT CustomerID, PartyID FROM Transactions WHERE TransactionID = @id AND UserID = @userId', { id: entityId, userId });
                    if (txR.recordset.length) customerId = txR.recordset[0].CustomerID || txR.recordset[0].PartyID || null;
                }
            } catch (resolveErr) {
                console.warn('Auto-resolve customerId warning:', resolveErr.message);
            }
        }

        // Parse custom names if provided for renaming
        let customNamesList = [];
        if (req.body.customNames) {
            try {
                if (typeof req.body.customNames === 'string') {
                    customNamesList = JSON.parse(req.body.customNames);
                } else if (Array.isArray(req.body.customNames)) {
                    customNamesList = req.body.customNames;
                }
            } catch (e) {
                if (typeof req.body.customNames === 'string') {
                    customNamesList = [req.body.customNames];
                }
            }
        }

        // Customer link validation (if customerId specified)
        if (customerId) {
            const custCheck = await query('SELECT CustomerID FROM Customers WHERE CustomerID = @id AND UserID = @userId', { id: customerId, userId });
            if (!custCheck.recordset.length) {
                console.warn(`Customer #${customerId} not found for document link; saving as general doc`);
                customerId = null;
            }
        }

        const savedDocs = [];
        for (let i = 0; i < req.files.length; i++) {
            const f = req.files[i];
            const ext = path.extname(f.originalname).toLowerCase();

            let customName = null;
            if (Array.isArray(customNamesList) && customNamesList[i]) {
                customName = String(customNamesList[i]).trim();
            }

            let displayName = customName || f.originalname;
            if (customName && path.extname(displayName).toLowerCase() !== ext) {
                displayName = displayName + ext;
            }

            const result = await query(`
                INSERT INTO Documents (UserID, CustomerID, FileName, OriginalName, FileType, FileSize, FilePath, UploadedBy, Description, EntityType, EntityID)
                VALUES (@userId, @custId, @fileName, @origName, @fileType, @fileSize, @filePath, @uploadedBy, @desc, @entityType, @entityId);
                -- Documents par AFTER INSERT/UPDATE trigger hai, isliye OUTPUT nahi
                SELECT CAST(SCOPE_IDENTITY() AS INT) AS DocumentID;
            `, {
                userId,
                custId: customerId,
                fileName: f.filename,
                origName: displayName.substring(0, 255),
                fileType: ext.substring(0, 100),
                fileSize: f.size,
                filePath: f.path,
                uploadedBy,
                desc: description,
                entityType: entityType ? entityType.substring(0, 50) : null,
                entityId: entityId || null
            });

            const docId = result.recordset[0].DocumentID;
            savedDocs.push({
                DocumentID: docId,
                OriginalName: displayName,
                FileName: f.filename,
                EntityType: entityType,
                EntityID: entityId,
                CustomerID: customerId,
                FileSize: f.size
            });

            await logAudit({
                action: 'CREATE',
                module: 'Document Vault',
                tableName: 'Documents',
                recordId: docId,
                entityName: displayName,
                description: `Document Upload Kiya Gaya: "${displayName}" (${(f.size / 1024).toFixed(1)} KB)`,
                newData: { DocumentID: docId, FileName: f.filename, OriginalName: displayName, FileSize: f.size, CustomerID: customerId, EntityType: entityType, EntityID: entityId },
                details: `Document "${displayName}" uploaded for [${entityType || 'shop'}: #${entityId || customerId || '-'}] by ${uploadedBy}`
            });
        }

        const linkLabel = entityType ? `${entityType.toUpperCase()} #${entityId || ''}` : (customerId ? `Customer #${customerId}` : 'General');
        res.json({
            success: true,
            data: savedDocs,
            message: `${req.files.length} document(s) upload ho gaye (${linkLabel})`
        });
    } catch (err) {
        if (req.files) { for (const f of req.files) { try { fs.unlinkSync(f.path); } catch (e) { } } }
        console.error('Document upload error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// ===========================================================================
// GET /api/documents/by-entity/:entityType/:entityId — documents linked to entity
// ===========================================================================
router.get('/by-entity/:entityType/:entityId', async (req, res) => {
    try {
        const userId = req.user.UserID;
        const rawType = req.params.entityType;
        const entityType = normalizeEntityType(rawType);
        const entityId = parseInt(req.params.entityId);

        let whereClause = `(d.EntityType = @entityType OR (d.EntityType = 'BillPayment' AND @entityType = 'BillPay') OR (d.EntityType = 'csc' AND @entityType = 'CSC') OR (d.EntityType = 'customer' AND @entityType = 'Customer')) AND d.EntityID = @entityId AND d.IsArchived = 0 AND d.UserID = @userId`;
        const params = { entityType, entityId, userId };

        if (entityType === 'Customer') {
            whereClause = `((d.EntityType IN ('Customer', 'customer') AND d.EntityID = @entityId) OR (d.CustomerID = @entityId AND (d.EntityType IS NULL OR d.EntityType IN ('Customer', 'customer')))) AND d.IsArchived = 0 AND d.UserID = @userId`;
        }

        const result = await query(`
            SELECT d.*,
                   c.CustomerName,
                   CAST(CASE WHEN d.FilePath LIKE 'http://%' OR d.FilePath LIKE 'https://%' THEN 1 ELSE 0 END AS BIT) as IsExternal,
                   ${docCategoryCaseSql('d')} AS Category
            FROM Documents d
            LEFT JOIN Customers c ON c.CustomerID = d.CustomerID AND c.UserID = @userId
            WHERE ${whereClause}
            ORDER BY d.CreatedAt DESC
        `, params);

        res.json({ success: true, data: result.recordset });
    } catch (err) {
        console.error('Error fetching documents by entity:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// ===========================================================================
// GET /api/documents/customer/:customerId — Universal Customer Documents
// ===========================================================================
router.get('/customer/:customerId', async (req, res) => {
    try {
        const userId = req.user.UserID;
        const custId = parseInt(req.params.customerId);
        if (!custId || isNaN(custId)) {
            return res.status(400).json({ success: false, error: 'Valid Customer ID zaroori hai' });
        }

        const custRes = await query(`
            SELECT CustomerID, CustomerName, Phone, AadhaarNumber, DateOfBirth, Address, CurrentBalance 
            FROM Customers 
            WHERE CustomerID = @custId AND UserID = @userId
        `, { custId, userId });

        if (!custRes.recordset.length) {
            return res.status(404).json({ success: false, error: 'Customer nahi mila' });
        }
        const customer = custRes.recordset[0];

        const docsRes = await query(`
            SELECT d.*,
                   COALESCE(c.CustomerName, @custName) as CustomerName,
                   CAST(CASE WHEN d.FilePath LIKE 'http://%' OR d.FilePath LIKE 'https://%' THEN 1 ELSE 0 END AS BIT) as IsExternal,
                   ${docCategoryCaseSql('d')} AS Category,
                   CASE
                    WHEN LOWER(IFNULL(d.EntityType, '')) = 'csc' THEN 'CSC Aavedan #' || CAST(d.EntityID AS TEXT)
                    WHEN LOWER(IFNULL(d.EntityType, '')) = 'invoice' THEN 'Bill / Invoice #' || CAST(d.EntityID AS TEXT)
                    WHEN LOWER(IFNULL(d.EntityType, '')) = 'khata' THEN 'Khata Parchi #' || CAST(d.EntityID AS TEXT)
                    WHEN LOWER(IFNULL(d.EntityType, '')) IN ('bc', 'transaction') THEN 'BC Banking Txn #' || CAST(d.EntityID AS TEXT)
                    WHEN LOWER(IFNULL(d.EntityType, '')) IN ('billpay', 'billpayment') THEN 'Bill Payment #' || CAST(d.EntityID AS TEXT)
                    WHEN LOWER(IFNULL(d.EntityType, '')) = 'ucl' THEN 'Aadhaar UCL #' || CAST(d.EntityID AS TEXT)
                    ELSE 'Customer Profile'
                   END AS SourceLabel
            FROM Documents d
            LEFT JOIN Customers c ON c.CustomerID = COALESCE(d.CustomerID, @custId) AND c.UserID = @userId
            WHERE d.IsArchived = 0 AND d.UserID = @userId
              AND (
                  d.CustomerID = @custId
                  OR (d.EntityType IN ('Customer', 'customer') AND d.EntityID = @custId)
                  OR (d.EntityType IN ('CSC', 'csc') AND d.EntityID IN (SELECT csc.AppID FROM CSCApplications csc WHERE csc.CustomerID = @custId AND csc.UserID = @userId))
                  OR (d.EntityType IN ('Invoice', 'invoice') AND d.EntityID IN (SELECT inv.InvoiceID FROM Invoices inv WHERE inv.CustomerID = @custId AND inv.UserID = @userId))
                  OR (d.EntityType IN ('Khata', 'khata') AND d.EntityID IN (SELECT ke.KhataID FROM KhataEntries ke WHERE ke.CustomerID = @custId AND ke.UserID = @userId))
                  OR (d.EntityType IN ('BillPay', 'BillPayment', 'billpay') AND d.EntityID IN (SELECT bp.PaymentID FROM BillPayments bp WHERE bp.CustomerID = @custId AND bp.UserID = @userId))
                  OR (d.EntityType IN ('transaction', 'bc', 'BC') AND (
                      d.EntityID IN (SELECT tx.TransactionID FROM Transactions tx WHERE tx.PartyID = @custId AND tx.UserID = @userId)
                      OR d.EntityID IN (SELECT bc.BCID FROM BCTransactions bc WHERE bc.CustomerID = @custId AND bc.UserID = @userId)
                  ))
              )
            ORDER BY d.CreatedAt DESC
        `, { custId, userId, custName: customer.CustomerName });

        res.json({
            success: true,
            customer,
            count: docsRes.recordset.length,
            data: docsRes.recordset
        });
    } catch (err) {
        console.error('Error fetching universal customer documents:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// GET /api/documents — list
router.get('/', async (req, res) => {
    try {
        const userId = req.user.UserID;
        const { customerId, search, type } = req.query;
        const whereClauses = ['d.IsArchived = 0', 'd.UserID = @userId'];
        const params = { userId };

        if (customerId && customerId !== 'all') {
            if (String(customerId) === 'shop' || String(customerId) === '0') {
                whereClauses.push('d.CustomerID IS NULL');
            } else {
                whereClauses.push('d.CustomerID = @custId');
                params.custId = parseInt(customerId);
            }
        }
        if (search && search.trim() !== '') {
            whereClauses.push('(d.OriginalName LIKE @search OR d.Description LIKE @search)');
            params.search = `%${search.trim()}%`;
        }
        if (type && type !== 'all') {
            const types = type.split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
            if (types.length > 0) {
                whereClauses.push(`d.FileType IN (${types.map((t, i) => `@type${i}`).join(',')})`);
                types.forEach((t, i) => { params[`type${i}`] = t; });
            }
        }

        const result = await query(`
            SELECT d.*, c.CustomerName,
                   CAST(CASE WHEN d.FilePath LIKE 'http://%' OR d.FilePath LIKE 'https://%' THEN 1 ELSE 0 END AS BIT) as IsExternal,
                   ${docCategoryCaseSql('d')} AS Category
            FROM Documents d
            LEFT JOIN Customers c ON c.CustomerID = d.CustomerID AND c.UserID = @userId
            WHERE ${whereClauses.join(' AND ')}
            ORDER BY d.CreatedAt DESC
        `, params);

        res.json({ success: true, data: result.recordset });
    } catch (err) {
        console.error('Document list error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// GET /api/documents/stats — counts for badges & category breakdown
router.get('/stats', async (req, res) => {
    try {
        const userId = req.user.UserID;
        const catExpr = docCategoryCaseSql('d');
        const result = await query(`
            SELECT COUNT(*) as TotalDocs,
                   ISNULL(SUM(d.FileSize), 0) as TotalSize,
                   SUM(CASE WHEN d.CustomerID IS NOT NULL THEN 1 ELSE 0 END) as CustomerDocs,
                   SUM(CASE WHEN d.CustomerID IS NULL THEN 1 ELSE 0 END) as ShopDocs,
                   SUM(CASE WHEN (${catExpr}) = 'image' THEN 1 ELSE 0 END) as ImageDocs,
                   SUM(CASE WHEN (${catExpr}) = 'pdf' THEN 1 ELSE 0 END) as PdfDocs,
                   SUM(CASE WHEN (${catExpr}) = 'document' THEN 1 ELSE 0 END) as DocDocs,
                   SUM(CASE WHEN (${catExpr}) = 'excel' THEN 1 ELSE 0 END) as ExcelDocs,
                   SUM(CASE WHEN (${catExpr}) IN ('presentation', 'other') THEN 1 ELSE 0 END) as OtherDocs
            FROM Documents d WHERE d.IsArchived = 0 AND d.UserID = @userId
        `, { userId });
        res.json({ success: true, data: result.recordset[0] });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// GET /api/documents/:id/view — browser preview
router.get('/:id/view', async (req, res) => {
    try {
        const userId = req.user.UserID;
        const result = await query('SELECT * FROM Documents WHERE DocumentID = @id AND UserID = @userId', { id: parseInt(req.params.id), userId });
        if (!result.recordset.length) return res.status(404).json({ success: false, error: 'Document nahi mila' });

        const doc = result.recordset[0];
        if (isExternalUrl(doc.FilePath)) {
            res.setHeader('Cache-Control', 'no-store');
            return res.redirect(302, doc.FilePath.trim());
        }
        let diskPath = getResolvedDocPath(doc.FilePath, doc.FileName);
        if (!diskPath || !fs.existsSync(diskPath)) {
            diskPath = await ensureDocFileAvailable(doc.FileName, doc.FilePath);
        }
        if (!diskPath || !fs.existsSync(diskPath)) {
            return res.status(410).json({ success: false, error: 'File local PC par nahi hai aur Master PC abhi offline/unreachable hai' });
        }
        const rawFt = (doc.FileType || '').toLowerCase();
        const nameExt = path.extname(doc.OriginalName || doc.FileName || '').toLowerCase();
        const inlineTypes = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.svg', '.pdf', '.txt'];
        const isInline = inlineTypes.includes(rawFt) || inlineTypes.includes(nameExt) || rawFt.startsWith('image/') || rawFt === 'application/pdf' || rawFt === 'text/plain';
        const disp = isInline ? 'inline' : 'attachment';
        res.setHeader('Content-Disposition', `${disp}; filename="${encodeURIComponent(doc.OriginalName)}"`);
        res.setHeader('Cache-Control', 'no-store');
        res.sendFile(diskPath);
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// GET /api/documents/:id/download — file download
router.get('/:id/download', async (req, res) => {
    try {
        const userId = req.user.UserID;
        const result = await query('SELECT * FROM Documents WHERE DocumentID = @id AND UserID = @userId', { id: parseInt(req.params.id), userId });
        if (!result.recordset.length) return res.status(404).json({ success: false, error: 'Document nahi mila' });

        const doc = result.recordset[0];
        if (isExternalUrl(doc.FilePath)) {
            res.setHeader('Cache-Control', 'no-store');
            return res.redirect(302, doc.FilePath.trim());
        }
        let diskPath = getResolvedDocPath(doc.FilePath, doc.FileName);
        if (!diskPath || !fs.existsSync(diskPath)) {
            diskPath = await ensureDocFileAvailable(doc.FileName, doc.FilePath);
        }
        if (!diskPath || !fs.existsSync(diskPath)) {
            return res.status(410).json({ success: false, error: 'File local PC par nahi hai aur Master PC abhi offline/unreachable hai' });
        }
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(doc.OriginalName)}"`);
        res.setHeader('Cache-Control', 'no-store');
        res.sendFile(diskPath);
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// PUT /api/documents/:id/rename
router.put('/:id/rename', async (req, res) => {
    try {
        const userId = req.user.UserID;
        const docId = parseInt(req.params.id);
        let newName = (req.body.newName || '').trim();
        if (!newName) return res.status(400).json({ success: false, error: 'Naya naam khali nahi ho sakta' });
        newName = newName.substring(0, 255);

        const result = await query('SELECT * FROM Documents WHERE DocumentID = @id AND UserID = @userId', { id: docId, userId });
        if (!result.recordset.length) return res.status(404).json({ success: false, error: 'Document nahi mila' });

        const doc = result.recordset[0];
        const oldExt = path.extname(doc.OriginalName).toLowerCase();
        if (oldExt && path.extname(newName).toLowerCase() !== oldExt) newName += oldExt;

        await query(`
            UPDATE Documents SET OriginalName = @newName, UpdatedAt = GETDATE() WHERE DocumentID = @id AND UserID = @userId
        `, { newName, id: docId, userId });

        res.json({ success: true, message: `Rename ho gaya: "${doc.OriginalName}" → "${newName}"` });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// PUT /api/documents/:id/description
router.put('/:id/description', async (req, res) => {
    try {
        const userId = req.user.UserID;
        const docId = parseInt(req.params.id);
        const desc = (req.body.description || '').trim().substring(0, 500) || null;
        const result = await query(
            'UPDATE Documents SET Description = @desc, UpdatedAt = GETDATE() WHERE DocumentID = @id AND UserID = @userId',
            { desc, id: docId, userId }
        );
        if (!result.rowsAffected || !result.rowsAffected[0]) return res.status(404).json({ success: false, error: 'Document nahi mila' });
        res.json({ success: true, message: 'Description update ho gaya' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// DELETE /api/documents/:id
router.delete('/:id', async (req, res) => {
    try {
        const userId = req.user.UserID;
        const docId = parseInt(req.params.id);
        const result = await query('SELECT * FROM Documents WHERE DocumentID = @id AND UserID = @userId', { id: docId, userId });
        if (!result.recordset.length) return res.status(404).json({ success: false, error: 'Document nahi mila' });

        const doc = result.recordset[0];

        if (!isExternalUrl(doc.FilePath)) {
            const diskPath = getResolvedDocPath(doc.FilePath, doc.FileName);
            if (diskPath && fs.existsSync(diskPath)) {
                const recName = `${Date.now()}_${doc.FileName || path.basename(diskPath)}`;
                try {
                    fs.renameSync(diskPath, path.join(RECYCLE_DIR, recName));
                } catch (moveErr) {
                    try {
                        fs.copyFileSync(diskPath, path.join(RECYCLE_DIR, recName));
                        fs.unlinkSync(diskPath);
                    } catch (_) { }
                }
            }
        }

        await query(`
            UPDATE Documents SET IsArchived = 1, UpdatedAt = GETDATE() WHERE DocumentID = @id AND UserID = @userId
        `, { id: docId, userId });

        await logAudit({
            action: 'DELETE',
            module: 'Document Vault',
            tableName: 'Documents',
            recordId: docId,
            entityName: doc.OriginalName,
            description: `Document Delete (Archived): "${doc.OriginalName}"`,
            oldData: doc,
            details: `Document ID #${docId} ("${doc.OriginalName}") recycle bin me move kiya gaya.`
        });

        res.json({ success: true, message: `"${doc.OriginalName}" delete ho gaya (recycle bin me surakshit hai)` });
    } catch (err) {
        console.error('Document delete error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

module.exports = router;
