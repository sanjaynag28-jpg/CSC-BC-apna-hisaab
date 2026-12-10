const fs = require('fs');
const http = require('http');
const path = require('path');
const { execFileSync } = require('child_process');
const autoUpdater = require('../utils/autoUpdater');

const sourceRoot = path.resolve(__dirname, '..');
const targetRoot = path.resolve(process.argv[2] || path.join(sourceRoot, '..', 'Cash-Management-SQLite'));
const requestedVersion = String(process.argv[3] || '1.0.154').trim();
let progressQueue = Promise.resolve();
let progressWarningShown = false;

function readJson(filePath) {
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
}

function writeJson(filePath, value) {
    fs.writeFileSync(filePath, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function getMasterPort() {
    const configuredPort = Number(process.env.PORT);
    if (Number.isInteger(configuredPort) && configuredPort > 0 && configuredPort <= 65535) return configuredPort;
    try {
        const envText = fs.readFileSync(path.join(targetRoot, '.env'), 'utf8');
        const match = envText.match(/^\s*PORT\s*=\s*["']?(\d+)/mi);
        const port = match ? Number(match[1]) : 0;
        if (Number.isInteger(port) && port > 0 && port <= 65535) return port;
    } catch (_) { }
    return 4000;
}

function sendProgressToMaster(progress) {
    const payload = JSON.stringify(progress);
    return new Promise((resolve, reject) => {
        const request = http.request({
            hostname: '127.0.0.1',
            port: getMasterPort(),
            path: '/api/system/local-stage-progress',
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload)
            },
            timeout: 3000
        }, (response) => {
            let responseBody = '';
            response.setEncoding('utf8');
            response.on('data', (chunk) => { responseBody = (responseBody + chunk).slice(-1000); });
            response.once('end', () => {
                if (response.statusCode >= 200 && response.statusCode < 300) return resolve();
                reject(new Error(`Master progress endpoint returned HTTP ${response.statusCode}: ${responseBody}`));
            });
        });
        request.once('timeout', () => request.destroy(new Error('Master progress endpoint timed out.')));
        request.once('error', reject);
        request.end(payload);
    });
}

async function main() {
    if (!/^\d+\.\d+\.\d+$/.test(requestedVersion)) {
        throw new Error('Version must use numeric major.minor.patch format, for example 1.0.154.');
    }
    if (sourceRoot.toLowerCase() === targetRoot.toLowerCase()) {
        throw new Error('Development source and active Master folder must be different.');
    }

    const sourceManifestPath = path.join(sourceRoot, 'version.json');
    const targetManifestPath = path.join(targetRoot, 'version.json');
    const sourcePackagePath = path.join(sourceRoot, 'package.json');
    const sourceLockPath = path.join(sourceRoot, 'package-lock.json');
    const targetManifest = readJson(targetManifestPath);
    if (autoUpdater.compareVersions(requestedVersion, targetManifest.version) <= 0) {
        throw new Error(`Requested v${requestedVersion} must be newer than Master v${targetManifest.version}.`);
    }

    const sourceManifest = readJson(sourceManifestPath);
    const packageJson = readJson(sourcePackagePath);
    const lock = readJson(sourceLockPath);
    if (!lock.packages || !lock.packages['']) {
        throw new Error('Dev package-lock.json is missing root package metadata.');
    }

    const previousProgressHandler = autoUpdater.state.onProgress;
    const previousBackgroundStaging = autoUpdater.state.backgroundStaging;
    autoUpdater.state.currentVersion = targetManifest.version;
    autoUpdater.state.latestVersion = requestedVersion;
    autoUpdater.state.releaseNotes = sourceManifest.notes || '';
    autoUpdater.state.backgroundStaging = true;
    autoUpdater.state.onProgress = (progress) => {
        const payload = {
            latestVersion: requestedVersion,
            currentVersion: targetManifest.version,
            releaseNotes: sourceManifest.notes || '',
            stage: progress.stage,
            percent: progress.percent,
            message: progress.message
        };
        progressQueue = progressQueue.then(() => sendProgressToMaster(payload)).catch((error) => {
            if (!progressWarningShown) {
                console.warn(`[WARN] Live progress could not reach Master: ${error.message}`);
                progressWarningShown = true;
            }
        });
    };

    try {
        autoUpdater.state.onProgress({
            stage: 'manifest',
            percent: 5,
            message: `Local v${requestedVersion} package taiyar karne ki shuruaat...`
        });

        packageJson.version = requestedVersion;
        lock.version = requestedVersion;
        lock.packages[''].version = requestedVersion;
        sourceManifest.version = requestedVersion;
        sourceManifest.notes = `Local development build v${requestedVersion}; staged only on this Master PC.`;
        writeJson(sourcePackagePath, packageJson);
        writeJson(sourceLockPath, lock);
        writeJson(sourceManifestPath, sourceManifest);

        execFileSync(process.execPath, [path.join(sourceRoot, 'tools', 'update_checksums.js')], {
            cwd: sourceRoot,
            stdio: 'inherit',
            windowsHide: true
        });

        const result = await autoUpdater.stageLocalDevelopmentUpdate(sourceRoot, targetRoot, requestedVersion);
        await progressQueue;
        console.log(`[PASS] Local update v${result.version} is staged on the Master PC.`);
        console.log('[INFO] Open the Master app and use Update Now or Later after the banner appears.');
        console.log('[INFO] No GitHub push or LAN agent release was performed.');
    } catch (error) {
        if (autoUpdater.state.onProgress) {
            autoUpdater.state.onProgress({
                stage: 'error',
                percent: 0,
                message: `Local update staging fail hua: ${error.message}`
            });
            await progressQueue;
        }
        throw error;
    } finally {
        autoUpdater.state.onProgress = previousProgressHandler;
        autoUpdater.state.backgroundStaging = previousBackgroundStaging;
    }
}

main().catch((error) => {
    console.error('[FAIL] Could not stage local development update:', error.message);
    process.exitCode = 1;
});
