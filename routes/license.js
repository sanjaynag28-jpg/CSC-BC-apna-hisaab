const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const lm = require('../utils/licenseManager');

const LOCAL_CONFIG_PATH = path.join(__dirname, '..', 'config', 'licenses.json');

/**
 * U+FFFD (replacement character) kabhi bhi valid Hindi/Devanagari text ka part
 * nahi hota. Agar ye config me chala jaye to UI me "????" jaisa toota text
 * dikhta hai. Save se pehle poori payload validate karte hain taaki corrupt
 * encoding kabhi disk par na pahunche.
 */
function findReplacementChar(value, keyPath = '') {
    if (typeof value === 'string') {
        return value.includes('\uFFFD') ? (keyPath || '(root)') : null;
    }
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
            const hit = findReplacementChar(value[i], `${keyPath}[${i}]`);
            if (hit) return hit;
        }
        return null;
    }
    if (value && typeof value === 'object') {
        for (const key of Object.keys(value)) {
            const hit = findReplacementChar(value[key], keyPath ? `${keyPath}.${key}` : key);
            if (hit) return hit;
        }
    }
    return null;
}

function isStrictLoopback(req) {
    if (req.headers['x-forwarded-for'] || req.headers['forwarded'] || req.headers['cf-ray'] || req.headers['cf-connecting-ip']) {
        return false;
    }
    const remoteAddr = String((req.socket && req.socket.remoteAddress) || req.ip || '').replace(/^::ffff:/, '');
    return remoteAddr === '127.0.0.1' || remoteAddr === '::1';
}

function isAuthorizedAdmin(req) {
    const userRole = req.user?.Role;
    const userId = req.user?.UserID;
    return isStrictLoopback(req) || userRole === 'SuperAdmin' || userRole === 'Admin' || userId === 1;
}

function isDeveloperMasterAdmin(req) {
    if (String(process.env.LICENSE_MASTER_ADMIN || '').trim().toLowerCase() !== 'true') {
        return false;
    }
    return isAuthorizedAdmin(req);
}

// GET /api/license/status - Get current license state
router.get('/status', async (req, res) => {
    try {
        const status = lm.getLicenseStatus();
        res.json({ success: true, license: status, isDeveloperMaster: isDeveloperMasterAdmin(req) });
    } catch (err) {
        console.error('[LicenseRoute] Error getting status:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// GET /api/license/hardware-id - Get local machine Hardware ID
router.get('/hardware-id', (req, res) => {
    try {
        const hwId = lm.getHardwareId();
        res.json({ success: true, hardwareId: hwId });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/license/activate - Activate a license key
router.post('/activate', async (req, res) => {
    try {
        const { licenseKey, shopName, ownerName, mobileNumber } = req.body || {};
        if (!licenseKey || !licenseKey.trim()) {
            return res.status(400).json({ success: false, error: 'कृपया लाइसेंस की दर्ज करें।' });
        }

        const result = await lm.activateKey(licenseKey, {
            shopName: shopName || req.user?.ShopName,
            ownerName: ownerName || req.user?.Username,
            mobileNumber: mobileNumber || req.user?.MobileNumber
        });

        if (!result.success) {
            return res.status(400).json(result);
        }

        res.json(result);
    } catch (err) {
        console.error('[LicenseRoute] Error activating key:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// POST /api/license/sync - Trigger on-demand sync with GitHub
router.post('/sync', async (req, res) => {
    try {
        const updated = await lm.syncWithCloud();
        res.json({ success: true, message: 'क्लाउड सिंक संपन्न हुआ', status: updated });
    } catch (err) {
        console.error('[LicenseRoute] Error syncing:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// GET /api/license/admin/cloud-config - Read config/licenses.json
router.get('/admin/cloud-config', (req, res) => {
    if (!isDeveloperMasterAdmin(req)) {
        return res.status(403).json({ success: false, error: 'अनुमति नहीं है (Master Developer PC Only)' });
    }
    try {
        if (!fs.existsSync(LOCAL_CONFIG_PATH)) {
            return res.status(404).json({ success: false, error: 'licenses.json file not found' });
        }
        const raw = fs.readFileSync(LOCAL_CONFIG_PATH, 'utf8').replace(/^\uFEFF/, '');
        const data = JSON.parse(raw);
        res.json({ success: true, config: data });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// Serialize admin config pushes so two quick clicks cannot race on the git index.
let configPushChain = Promise.resolve();

function enqueueConfigPush() {
    const run = () => new Promise((resolve) => {
        const repoDir = path.join(__dirname, '..');
        // - Commit ONLY config/licenses.json (never unrelated staged files).
        // - If the file content is unchanged, skip the commit instead of failing.
        // - Always push both branches; an up-to-date push is a harmless no-op.
        const cmd = [
            'git add -- config/licenses.json',
            'git diff --cached --quiet -- config/licenses.json || git commit -m "chore(license): update cloud licenses config via admin control panel" -- config/licenses.json',
            'git push origin sqlite',
            'git push origin sqlite:main'
        ].join(' && ');

        exec(cmd, { cwd: repoDir, timeout: 60000, windowsHide: true }, (err, stdout, stderr) => {
            if (err) {
                console.error('[AdminLicenseControl] Push error:', err.message, String(stderr || '').trim());
                return resolve({
                    ok: false,
                    error: String(stderr || '').trim() || err.message || 'git push failed'
                });
            }
            console.log('[AdminLicenseControl] Successfully pushed updated licenses to GitHub!');
            resolve({ ok: true, stdout: String(stdout || '').trim() });
        });
    });

    const next = configPushChain.then(run, run);
    configPushChain = next.then(() => { }, () => { });
    return next;
}

// POST /api/license/admin/cloud-config - Save config/licenses.json & Auto-Push to GitHub
router.post('/admin/cloud-config', async (req, res) => {
    if (!isDeveloperMasterAdmin(req)) {
        return res.status(403).json({ success: false, error: 'अनुमति नहीं है (Master Developer PC Only)' });
    }
    const { universalKeys, blacklistedHardwareIds, announcement, adminContact } = req.body || {};
    if (!universalKeys || typeof universalKeys !== 'object' || Array.isArray(universalKeys)) {
        return res.status(400).json({ success: false, error: 'Invalid universalKeys object' });
    }

    try {
        let existingConfig = {};
        try {
            if (fs.existsSync(LOCAL_CONFIG_PATH)) {
                const raw = fs.readFileSync(LOCAL_CONFIG_PATH, 'utf8').replace(/^\uFEFF/, '');
                existingConfig = JSON.parse(raw) || {};
            }
        } catch (_) {}

        // Merge with the existing file so fields/keys this panel does not know
        // about are never silently dropped.
        const newConfig = {
            ...existingConfig,
            version: existingConfig.version || 1,
            updatedAt: new Date().toISOString(),
            adminContact: adminContact || existingConfig.adminContact || {
                whatsapp: "919616928635",
                name: "Sanjay Nag",
                supportHours: "10:00 AM - 8:00 PM"
            },
            announcement: {
                ...(existingConfig.announcement || {}),
                ...(announcement && typeof announcement === 'object' ? announcement : {})
            },
            universalKeys: {
                ...(existingConfig.universalKeys || {}),
                ...universalKeys
            },
            blacklistedHardwareIds: Array.isArray(blacklistedHardwareIds)
                ? blacklistedHardwareIds
                : (Array.isArray(existingConfig.blacklistedHardwareIds) ? existingConfig.blacklistedHardwareIds : [])
        };

        const badTextPath = findReplacementChar(newConfig);
        if (badTextPath) {
            return res.status(400).json({
                success: false,
                error: `Text encoding issue detected in "${badTextPath}". Kripya is field ka text dobara type karke save karein (broken \uFFFD character save nahi hoga).`
            });
        }

        fs.writeFileSync(LOCAL_CONFIG_PATH, JSON.stringify(newConfig, null, 2), 'utf8');

        const pushResult = await enqueueConfigPush();
        if (!pushResult.ok) {
            return res.json({
                success: true,
                localSaved: true,
                pushedToGitHub: false,
                warning: 'स्थानीय रूप से सुरक्षित हुआ, किंतु GitHub पर पुश विफल: ' + pushResult.error,
                config: newConfig
            });
        }

        return res.json({
            success: true,
            localSaved: true,
            pushedToGitHub: true,
            message: 'बधाई! GitHub पर सफलतापूर्वक सेव और लाइव पुश हो गया!',
            config: newConfig
        });
    } catch (e) {
        console.error('[AdminLicenseControl] Save error:', e);
        return res.status(500).json({ success: false, error: e.message });
    }
});

// POST /api/license/admin/launch-wizard - Launch native desktop PowerShell WPF wizard on host PC
router.post('/admin/launch-wizard', (req, res) => {
    if (!isDeveloperMasterAdmin(req)) {
        return res.status(403).json({ success: false, error: 'अनुमति नहीं है (Master Developer PC Only)' });
    }
    const projectDir = path.join(__dirname, '..');
    const psScript = path.join(projectDir, 'scripts', 'license_control_wizard.ps1');

    // `start` gives PowerShell its own console, which the WPF window needs.
    // Respond immediately and do not wait for the wizard to close, otherwise
    // the HTTP request would hang until the admin closes the window.
    const cmd = `start "" powershell.exe -STA -NoProfile -ExecutionPolicy Bypass -File "${psScript}"`;
    exec(cmd, { cwd: projectDir, windowsHide: true }, (err) => {
        if (err) {
            console.error('[AdminLicenseControl] Wizard launch error:', err.message);
        }
    });

    res.json({ success: true, message: 'डेस्कटॉप मास्टर लाइसेंस विजार्ड आपकी स्क्रीन पर खुल रहा है...' });
});

module.exports = router;
module.exports.findReplacementChar = findReplacementChar;
