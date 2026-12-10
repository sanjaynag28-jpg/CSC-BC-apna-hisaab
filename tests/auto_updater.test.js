const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const autoUpdater = require('../utils/autoUpdater');
const { createZipFromFolder } = require('../utils/zip');

test('periodic updater is exported and update status is JSON serializable', (t) => {
    assert.equal(typeof autoUpdater.startPeriodicCheck, 'function');
    assert.equal(typeof autoUpdater.stopPeriodicCheck, 'function');

    autoUpdater.startPeriodicCheck(60_000);
    t.after(() => autoUpdater.stopPeriodicCheck());

    const status = autoUpdater.getUpdateStatus();
    assert.equal(status.periodicCheckActive, true);
    assert.equal('periodicTimer' in status, false);
    assert.ok(autoUpdater.compareVersions(status.latestVersion, status.currentVersion) >= 0);
    assert.doesNotThrow(() => JSON.stringify(status));
});

test('missing declared npm dependencies are detected for repair', () => {
    const missing = autoUpdater.findMissingDependencies(
        { express: '^5.0.0', sharp: '^0.35.0' },
        (name) => {
            if (name === 'sharp') throw new Error('module missing');
            return name;
        }
    );

    assert.deepEqual(missing, ['sharp']);
});

test('missing staff page permissions module is detected as a broken update', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmbc-update-files-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    assert.ok(autoUpdater.findBrokenFiles(dir).includes('utils/pagePermissions.js'));
});

test('interrupted ZIP downloads resume from the saved byte offset', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmbc-resume-download-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const sourceDir = path.join(dir, 'source');
    fs.mkdirSync(sourceDir);
    fs.writeFileSync(path.join(sourceDir, 'payload.bin'), crypto.randomBytes(20000));
    const archive = createZipFromFolder(sourceDir);
    const etag = '"resume-test-etag"';
    const requests = [];
    let firstRequest = true;
    const server = http.createServer((req, res) => {
        requests.push({ range: req.headers.range || '', ifRange: req.headers['if-range'] || '' });
        res.setHeader('ETag', etag);
        res.setHeader('Accept-Ranges', 'bytes');

        const range = String(req.headers.range || '').match(/^bytes=(\d+)-$/);
        if (range && req.headers['if-range'] === etag) {
            const start = Number(range[1]);
            res.writeHead(206, {
                'Content-Range': `bytes ${start}-${archive.length - 1}/${archive.length}`,
                'Content-Length': archive.length - start
            });
            return res.end(archive.subarray(start));
        }

        res.writeHead(200, { 'Content-Length': archive.length });
        if (firstRequest) {
            firstRequest = false;
            return res.end(archive.subarray(0, Math.floor(archive.length / 2)));
        }
        return res.end(archive);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));

    const destPath = path.join(dir, 'release.zip');
    const url = `http://127.0.0.1:${server.address().port}/release.zip`;
    await assert.rejects(autoUpdater.downloadFile(url, destPath, 1500));
    assert.equal(autoUpdater.verifyZipFile(destPath), false);
    await autoUpdater.downloadFile(url, destPath, 5000);

    assert.match(requests[1].range, /^bytes=[1-9]\d*-$/);
    assert.equal(requests[1].ifRange, etag);
    assert.equal(autoUpdater.verifyZipFile(destPath), true);
    assert.deepEqual(fs.readFileSync(destPath), archive);
});

test('Windows dependency installation runs npm.cmd through the command interpreter', () => {
    assert.deepEqual(
        autoUpdater.npmInstallCommand('win32', 'C:\\Windows\\System32\\cmd.exe'),
        {
            command: 'C:\\Windows\\System32\\cmd.exe',
            args: ['/d', '/c', 'npm.cmd install --omit=dev --no-audit --no-fund']
        }
    );
});

test('compareVersions compares numeric segments instead of strings', () => {
    assert.equal(autoUpdater.compareVersions('1.0.74', '1.0.73'), 1);
    assert.equal(autoUpdater.compareVersions('1.0.73', '1.0.73'), 0);
    assert.equal(autoUpdater.compareVersions('v1.0.73', '1.0.73'), 0);
    assert.equal(autoUpdater.compareVersions('1.0.9', '1.0.10'), -1);
    assert.equal(autoUpdater.compareVersions('2.0.0', '1.99.99'), 1);
    assert.equal(autoUpdater.compareVersions('', '0.0.0'), 0);
});

test('isUpdateAvailable never offers the same or an older release', () => {
    assert.equal(autoUpdater.isUpdateAvailable('1.0.73', '1.0.74'), true);
    assert.equal(autoUpdater.isUpdateAvailable('1.0.73', '1.0.73'), false);
    assert.equal(autoUpdater.isUpdateAvailable('1.0.73', '1.0.72'), false);
});

test('update manifests from another branch are rejected', () => {
    assert.equal(autoUpdater.isRemoteInfoForBranch({ version: '1.0.74', branch: 'sqlite' }), true);
    assert.equal(autoUpdater.isRemoteInfoForBranch({ version: '1.0.74' }), true);
    assert.equal(autoUpdater.isRemoteInfoForBranch({ version: '1.0.74', branch: 'main' }), false);
    assert.equal(autoUpdater.isRemoteInfoForBranch(null), false);
    assert.equal(autoUpdater.isRemoteInfoForBranch({ branch: 'sqlite' }), false);
});

test('AUTO_UPDATE_DISABLED is respected even during critical boot retries', async (t) => {
    const previous = process.env.AUTO_UPDATE_DISABLED;
    process.env.AUTO_UPDATE_DISABLED = 'true';
    t.after(() => {
        if (previous === undefined) delete process.env.AUTO_UPDATE_DISABLED;
        else process.env.AUTO_UPDATE_DISABLED = previous;
    });

    const result = await autoUpdater.runSilentAutoUpdate({ forceCritical: true, isCli: true });
    assert.equal(result.skipped, true);
    assert.equal(result.updated, false);
    assert.match(String(result.reason), /AUTO_UPDATE_DISABLED/);
});

test('user data and license config are protected from ZIP updates', () => {
    assert.equal(autoUpdater.isProtectedPath('config/licenses.json'), true);
    assert.equal(autoUpdater.isProtectedPath('.env'), true);
    assert.equal(autoUpdater.isProtectedPath('database/data/cash_management.db'), true);
    assert.equal(autoUpdater.isProtectedPath('public/uploads/customer.jpg'), true);
    assert.equal(autoUpdater.isProtectedPath('routes/auth.js'), false);
    assert.equal(autoUpdater.isProtectedPath('.env.example'), false);
});

test('downloaded archive must match the SQLite branch and target version', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmbc-update-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const writeManifest = (manifest) => {
        fs.writeFileSync(path.join(dir, 'version.json'), JSON.stringify(manifest));
    };

    writeManifest({ version: '1.0.75', branch: 'sqlite' });
    assert.equal(autoUpdater.validateArchiveVersion(dir, '1.0.75').ok, true);
    assert.equal(autoUpdater.validateArchiveVersion(dir, '1.0.74').ok, false);
    assert.equal(autoUpdater.validateArchiveVersion(dir, '1.0.76').ok, false);

    writeManifest({ version: '1.0.75', branch: 'main' });
    assert.equal(autoUpdater.validateArchiveVersion(dir, '1.0.74').ok, false);

    fs.rmSync(path.join(dir, 'version.json'));
    assert.equal(autoUpdater.validateArchiveVersion(dir, '1.0.74').ok, false);
});

test('downloaded archive critical checksums reject changed files', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmbc-update-checksums-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const files = [
        'server.js',
        'package.json',
        'package-lock.json',
        'database/sqlite_schema.sql',
        'database/db.js'
    ];
    const checksums = {};

    for (const [index, file] of files.entries()) {
        const filePath = path.join(dir, file);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        const contents = `verified-${index}`;
        fs.writeFileSync(filePath, contents);
        checksums[file] = crypto.createHash('sha256').update(contents).digest('hex');
    }
    fs.writeFileSync(path.join(dir, 'version.json'), JSON.stringify({ checksums }));

    assert.deepEqual(autoUpdater.validateArchiveChecksums(dir), { ok: true });

    fs.writeFileSync(path.join(dir, 'database', 'db.js'), 'tampered');
    const result = autoUpdater.validateArchiveChecksums(dir);
    assert.equal(result.ok, false);
    assert.match(result.reason, /checksum mismatch for database\/db\.js/);
});

test('local development staging refuses a version that is not newer than the Master', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmbc-local-update-stage-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const source = path.join(dir, 'dev');
    const target = path.join(dir, 'master');
    fs.mkdirSync(source);
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(source, 'version.json'), JSON.stringify({ version: '1.0.151', branch: 'sqlite' }));
    fs.writeFileSync(path.join(target, 'version.json'), JSON.stringify({ version: '1.0.151', branch: 'sqlite' }));

    await assert.rejects(
        autoUpdater.stageLocalDevelopmentUpdate(source, target, '1.0.151'),
        /must be newer than Master/
    );
    assert.equal(fs.existsSync(path.join(target, 'logs')), false);
});

test('locked dependency graph can be reused across a release-version-only change', () => {
    const makeLock = (version) => ({
        packages: {
            '': { version, dependencies: { express: '^5.2.1' } },
            'node_modules/express': { version: '5.2.1', resolved: 'https://registry.npmjs.org/express/-/express-5.2.1.tgz' }
        }
    });
    assert.equal(autoUpdater.sameLockedDependencyGraph(makeLock('1.0.151'), makeLock('1.0.152')), true);

    const changedDependency = makeLock('1.0.152');
    changedDependency.packages['node_modules/express'].version = '5.2.2';
    assert.equal(autoUpdater.sameLockedDependencyGraph(makeLock('1.0.151'), changedDependency), false);
    assert.equal(autoUpdater.shouldReuseLockedDependencies(makeLock('1.0.152'), makeLock('1.0.151')), true);
    assert.equal(autoUpdater.shouldReuseLockedDependencies(makeLock('1.0.152'), changedDependency), false);
    assert.equal(autoUpdater.shouldReuseLockedDependencies(makeLock('1.0.152'), makeLock('1.0.151'), ['sharp']), false);
});

test('standalone relaunch waits before spawning server.js with the current Node binary', () => {
    const relaunch = autoUpdater.buildStandaloneRelaunch();
    assert.equal(relaunch.command, process.execPath);
    assert.equal(relaunch.args[0], '-e');
    assert.match(relaunch.args[1], /server\.js/);
    assert.match(relaunch.args[1], /2000/);
    assert.equal(relaunch.options.detached, true);
    assert.equal(relaunch.options.windowsHide, true);
});

test('startup apply gate never interrupts a same-boot supervisor restart', () => {
    const base = { pendingVersion: '1.1.0', currentVersion: '1.0.158' };

    assert.deepEqual(
        autoUpdater.decideStartupApply({ ...base, heartbeatAgeMs: 5000, sameBoot: true }),
        { apply: false, reason: 'recent-server-restart' }
    );
    // Heartbeat hi na mile to safe default: apply nahi (crash-restart ho sakta hai).
    assert.deepEqual(
        autoUpdater.decideStartupApply({ ...base, heartbeatAgeMs: null, sameBoot: null }),
        { apply: false, reason: 'no-heartbeat-hold' }
    );
    // Asli PC restart (naya Windows boot) par apply.
    assert.deepEqual(
        autoUpdater.decideStartupApply({ ...base, heartbeatAgeMs: 2000, sameBoot: false }),
        { apply: true, reason: 'pc-restart-new-boot' }
    );
    // App band rakhne ke baad lambi der se start (same boot) par apply.
    assert.deepEqual(
        autoUpdater.decideStartupApply({ ...base, heartbeatAgeMs: 60000, sameBoot: true }),
        { apply: true, reason: 'cold-start-heartbeat-stale' }
    );
    // User ne khud "Abhi Update" dabaya to recent crash-restart par bhi apply.
    assert.deepEqual(
        autoUpdater.decideStartupApply({ ...base, heartbeatAgeMs: 1000, sameBoot: true, authorizedVersion: '1.1.0' }),
        { apply: true, reason: 'user-authorized' }
    );
    assert.deepEqual(
        autoUpdater.decideStartupApply({ pendingVersion: '1.0.158', currentVersion: '1.0.158', heartbeatAgeMs: 1000, sameBoot: false }),
        { apply: false, reason: 'no-newer-pending-update' }
    );
});

test('server heartbeat round-trips boot epoch and age for the startup gate', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmbc-heartbeat-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'heartbeat.json');

    assert.equal(autoUpdater.readServerHeartbeat(file), null);
    assert.equal(autoUpdater.touchServerHeartbeat(file), true);
    const heartbeat = autoUpdater.readServerHeartbeat(file);
    assert.ok(heartbeat, 'heartbeat file should be readable after a touch');
    assert.ok(heartbeat.ageMs >= 0 && heartbeat.ageMs < 5000);
    assert.equal(heartbeat.sameBoot, true);
});

test('defer and authorize records persist across a restart', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmbc-update-flags-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const deferredFile = path.join(dir, 'deferred-update.json');
    const authorizedFile = path.join(dir, 'apply-authorized.json');

    assert.equal(autoUpdater.readDeferredUpdate(deferredFile), null);
    assert.equal(autoUpdater.deferStagedUpdate('1.1.0', deferredFile), true);
    assert.equal(autoUpdater.readDeferredUpdate(deferredFile).version, '1.1.0');
    autoUpdater.clearDeferredUpdate(deferredFile);
    assert.equal(autoUpdater.readDeferredUpdate(deferredFile), null);

    assert.equal(autoUpdater.readAuthorizedApply(authorizedFile), null);
    assert.equal(autoUpdater.authorizeStagedApply('1.1.0', authorizedFile), true);
    assert.equal(autoUpdater.readAuthorizedApply(authorizedFile), '1.1.0');
    autoUpdater.clearAuthorizedApply(authorizedFile);
    assert.equal(autoUpdater.readAuthorizedApply(authorizedFile), null);
});

test('agent replica mode marker is detected before the database is opened', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmbc-sync-mode-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    assert.equal(autoUpdater.isAgentReplicaMode(dir), false);
    const dataDir = path.join(dir, 'database', 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const modePath = path.join(dataDir, '.sync_mode.json');

    fs.writeFileSync(modePath, JSON.stringify({ activeMode: 'SHARED_MASTER' }));
    assert.equal(autoUpdater.isAgentReplicaMode(dir), true);

    fs.writeFileSync(modePath, JSON.stringify({ activeMode: 'OWN_PC' }));
    assert.equal(autoUpdater.isAgentReplicaMode(dir), false);

    fs.writeFileSync(modePath, 'not-json');
    assert.equal(autoUpdater.isAgentReplicaMode(dir), false);
});
