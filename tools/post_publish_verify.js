const fs = require('fs');
const crypto = require('crypto');
const { execSync } = require('child_process');
const path = require('path');

const root = path.resolve(__dirname, '..');
const criticalFiles = [
    'server.js',
    'package.json',
    'package-lock.json',
    'database/sqlite_schema.sql',
    'database/db.js'
];

console.log('====================================================');
console.log('   PRE-PUBLISH UPDATE VERIFICATION');
console.log('   CSC & BC Apna Hisaab - SQLite Edition');
console.log('====================================================\n');

// Step 1: npm package installation verification
console.log('Step 1: npm Package Installation Verification');
console.log('----------------------------------------------');

try {
    execSync('npm ls --depth=0', { cwd: root, stdio: 'pipe' });
    console.log('[PASS] All npm packages verified installed');
} catch (error) {
    console.error('[WARN] npm packages are missing or broken; running npm install...');
    try {
        execSync('npm install', { cwd: root, stdio: 'inherit' });
        console.log('[PASS] npm install completed successfully');
    } catch (installError) {
        console.error('[FAIL] npm install failed. Resolve the dependency errors before publishing.');
        process.exit(1);
    }
}

// Step 2: Critical file checksum verification
console.log('\nStep 2: Critical File Checksum Verification');
console.log('-------------------------------------------');

let versionData;
try {
    versionData = JSON.parse(fs.readFileSync(path.join(root, 'version.json'), 'utf8'));
} catch (error) {
    console.error('[FAIL] Could not read or parse version.json:', error.message);
    process.exit(1);
}

let allChecksumsPassed = true;
for (const file of criticalFiles) {
    let currentHash;
    try {
        const rawBuf = fs.readFileSync(path.join(root, file));
        // GitHub ZIP exports LF line endings; normalize CRLF -> LF so local verify matches GitHub ZIPs
        const lfBuf = Buffer.from(rawBuf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
        currentHash = crypto.createHash('sha256').update(lfBuf).digest('hex');
    } catch (error) {
        console.error('[FAIL] Could not read critical file ' + file + ': ' + error.message);
        allChecksumsPassed = false;
        continue;
    }

    const expectedHash = versionData.checksums && versionData.checksums[file];
    if (!expectedHash || currentHash !== expectedHash) {
        console.error('[FAIL] Checksum mismatch for ' + file);
        console.error('  Expected: ' + (expectedHash || '(missing checksum)'));
        console.error('  Got:      ' + currentHash);
        allChecksumsPassed = false;
    } else {
        console.log('[PASS] ' + file + ' checksum verified');
    }
}

if (!allChecksumsPassed) {
    console.error('\n[FAIL] Some checksums failed - update may be corrupted');
    process.exit(1);
} else {
    console.log('[PASS] All critical file checksums verified - update is intact');
}

// Step 3: Database invariants verification
console.log('\nStep 3: Database Invariants Check');
console.log('--------------------------------------------');

try {
    execSync('npm run verify', { cwd: root, stdio: 'inherit' });
    console.log('[PASS] All database invariants verified');
} catch (error) {
    console.error('[FAIL] Database invariants verification failed.');
    process.exit(1);
}

console.log('\n====================================================');
console.log('   ALL PRE-PUBLISH CHECKS PASSED');
console.log('====================================================\n');