const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const versionPath = path.join(root, 'version.json');
const criticalFiles = [
    'server.js',
    'package.json',
    'package-lock.json',
    'database/sqlite_schema.sql',
    'database/db.js'
];

try {
    const versionData = JSON.parse(fs.readFileSync(versionPath, 'utf8'));
    const checksums = {};

    for (const file of criticalFiles) {
        const contents = fs.readFileSync(path.join(root, file));
        checksums[file] = crypto.createHash('sha256').update(contents).digest('hex');
    }

    versionData.checksums = checksums;
    fs.writeFileSync(versionPath, JSON.stringify(versionData, null, 2) + '\n');
    console.log('[PASS] Updated checksums for all critical files.');
} catch (error) {
    console.error('[FAIL] Could not update critical file checksums:', error.message);
    process.exit(1);
}
