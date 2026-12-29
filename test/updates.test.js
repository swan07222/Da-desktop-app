'use strict';

// A ready update never restarts the app while something is busy (Studio open, a transfer, a call): it waits
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const { EventEmitter } = require('events');
const os = require('os');
const path = require('path');

const updater = new EventEmitter();
// the installers started: what each was started with, whether it can start (starts), and whether the app quit for it
let runs = [];
let starts = true;
let quits = 0;
const fakes = {
    electron: { app: { getVersion: () => '1.0.0', getPath: () => os.tmpdir(), quit() { quits += 1; }, on() {} }, Notification: { isSupported: () => false } },
    'electron-updater': { autoUpdater: updater },
    child_process: {
        ...require('child_process'),
        spawn: (file, args) => {
            runs.push([path.basename(file), args]);
            const child = Object.assign(new EventEmitter(), { unref() {} });
            setImmediate(() => child.emit(starts ? 'spawn' : 'error', new Error('blocked')));
            return child;
        }
    }
};
const load = Module._load;
Module._load = function (name, ...rest) { return name in fakes ? fakes[name] : load.call(this, name, ...rest); };
const { createUpdates } = require('../backend/updates/updates');
Module._load = load;

const crypto = require('crypto');
const fs = require('fs');
const { releaseMessage } = require('../backend/updates/signature');
const { keepInstaller } = require('../backend/updates/installers');

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5)); };
// one app at a time: the one of the test before would refuse this test's download, and delete it
test.beforeEach(() => updater.removeAllListeners());
const until = async (ok) => { for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(ok()); };

// a test key pair, and a downloaded "installer" with a release the site would answer, signed by it
const pair = crypto.generateKeyPairSync('ed25519');
const PUB = pair.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
function signedRelease(version, { body = `installer ${version}`, sign = true } = {}) {
    const file = path.join(os.tmpdir(), `m3d-test-Setup-${version}-${process.pid}.exe`);
    fs.writeFileSync(file, body);
    const latest = { version, file: `Model3D-Setup-${version}.exe`, sha256: crypto.createHash('sha256').update(`installer ${version}`).digest('hex') };
    if (sign) latest.signature = crypto.sign(null, Buffer.from(releaseMessage({ platform: 'windows', ...latest })), pair.privateKey).toString('base64');
    return { file, out: { update: 'offer', latest } };
}

test('a ready update waits while busy (a call), installs once free, and an installer that cannot start lets the app go on', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    let busy = 'call';
    let leaving = 0;
    const r = signedRelease('1.0.1');
    const u = createUpdates({
        site: () => 'https://platform.test', release: async () => r.out, trusted: [PUB], texts: () => ({ updateReady: '', updateReadyBody: () => '' }), icon: () => null,
        onChange() {}, beforeInstall: () => { leaving += 1; }, busy: () => busy, idle: () => true,
        installers: path.join(os.tmpdir(), 'm3d-test-installers')
    });
    await u.check(true);
    t.mock.timers.reset();
    updater.emit('update-downloaded', { version: '1.0.1', downloadedFile: r.file });
    await settle();
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    assert.equal(u.ready(), true);
    assert.equal(u.install(), false, 'busy: not now');
    assert.equal(u.status().waiting, 'call', 'it says what for');
    t.mock.timers.tick(60_000);   // still in the call
    assert.equal(runs.length, 0);

    busy = '';
    starts = false;
    t.mock.timers.tick(5000);     // the call ended: what was asked for goes on by itself
    t.mock.timers.reset();
    await until(() => runs.length === 1);
    assert.deepEqual(runs[0][1], ['--updated', '/S', '--force-run'], 'silent, no installer pages, and the app started again');
    await until(() => u.status().says);
    assert.match(u.status().says.en, /could not start/);
    assert.deepEqual([quits, leaving], [0, 0], 'the app stays');

    starts = true;
    assert.equal(u.install(), true, 'asked for again');
    await until(() => quits === 1);
    assert.equal(leaving, 1);
});

test('going back runs the kept installer of the version before silently, the app started again after it', () => {
    const { GO_BACK_ARGS } = require('../backend/updates/installer-run');
    assert.deepEqual(GO_BACK_ARGS, ['/S', '--force-run']);
});

test('one installer run per process: no second install, and none at quit, once it has started', async () => {
    runs = [];
    quits = 0;
    const r = signedRelease('1.0.2');
    const u = createUpdates({
        site: () => 'https://platform.test', release: async () => r.out, trusted: [PUB], texts: () => ({ updateReady: '', updateReadyBody: () => '' }), icon: () => null,
        onChange() {}, beforeInstall() {}, busy: () => false, idle: () => false, installers: path.join(os.tmpdir(), 'm3d-test-installers')
    });
    await u.check(true);
    updater.emit('update-downloaded', { version: '1.0.2', downloadedFile: r.file });
    await settle();
    assert.equal(u.install(), true);
    assert.equal(updater.autoInstallOnAppQuit, false, 'the quit does not start a second installer');
    assert.equal(u.install(), true);
    u.quitting();
    assert.equal(updater.autoInstallOnAppQuit, false);
    await until(() => quits === 1);
    assert.equal(runs.length, 1);
});

test('an unsigned, wrongly signed or changed download is never installed, not even at quit', async () => {
    const cases = [
        ['unsigned', signedRelease('1.0.3', { sign: false })],
        ['changed file', signedRelease('1.0.4', { body: 'something else' })],
        ['other key', (() => { const r = signedRelease('1.0.5'); r.out.latest.signature = crypto.sign(null, Buffer.from('x'), crypto.generateKeyPairSync('ed25519').privateKey).toString('base64'); return r; })()]
    ];
    runs = [];
    for (const [name, r] of cases) {
        const states = [];
        const u = createUpdates({
            site: () => 'https://platform.test', release: async () => r.out, trusted: [PUB], texts: () => ({}), icon: () => null,
            onChange: (st) => states.push(st.state), beforeInstall() {}, busy: () => false, idle: () => true, installers: path.join(os.tmpdir(), 'm3d-test-installers')
        });
        await u.check(true);
        assert.equal(updater.autoInstallOnAppQuit, false, `${name}: nothing installs at quit before the check`);
        updater.emit('update-downloaded', { version: r.out.latest.version, downloadedFile: r.file });
        await settle();
        assert.equal(u.ready(), false, name);
        assert.equal(u.install(), false, name);
        u.quitting();
        assert.equal(updater.autoInstallOnAppQuit, false, name);
        assert.equal(states.at(-1), 'error', name);
        assert.match(u.status().says.en, /safety check/, `${name}: it says so`);
        assert.equal(fs.existsSync(r.file), false, `${name}: the refused download is deleted`);
        assert.equal(runs.length, 0);
    }
});

test('an installed app that cannot ask the site downloads nothing it could not check', async (t) => {
    let asked = 0;
    updater.setFeedURL = () => {};
    updater.checkForUpdates = async () => { asked += 1; };
    fakes.electron.app.isPackaged = true;
    t.after(() => { delete fakes.electron.app.isPackaged; delete updater.setFeedURL; delete updater.checkForUpdates; });
    let answer = () => { throw new Error('HTTP 502'); };
    const u = createUpdates({
        site: () => 'https://platform.test', release: async () => answer(), trusted: [PUB], texts: () => ({}), icon: () => null,
        onChange() {}, beforeInstall() {}, installers: path.join(os.tmpdir(), 'm3d-test-installers')
    });
    assert.equal((await u.check(true)).state, 'error');
    assert.equal(u.status().error, 'HTTP 502');
    assert.equal(asked, 0);
    answer = () => signedRelease('1.0.7').out;
    await u.check(true);
    assert.equal(asked, 1);
});

test('a version the site pulled may go back to the one before', async () => {
    const r = signedRelease('1.0.6');
    const u = createUpdates({
        site: () => 'https://platform.test', release: async () => ({ ...r.out, downgrade: true }), trusted: [PUB], texts: () => ({}), icon: () => null,
        onChange() {}, beforeInstall() {}, installers: path.join(os.tmpdir(), 'm3d-test-installers')
    });
    await u.check(true);
    assert.equal(updater.allowDowngrade, true);
    assert.equal(u.status().latest.downgrade, true);
});

test('going back offers and runs only a kept installer that still matches its signed release', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3d-test-goback-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const logged = [];
    const make = () => createUpdates({
        site: () => '', release: async () => null, trusted: [PUB], texts: () => ({}), icon: () => null,
        onChange() {}, beforeInstall() {}, log: (e) => logged.push(e.message), installers: dir
    });
    const r = signedRelease('0.9.0');
    const release = { platform: 'windows', ...r.out.latest };
    const kept = path.join(dir, 'Ybtianke-Setup-0.9.0.exe');

    assert.equal(await keepInstaller(dir, r.file, '0.9.0'), true);
    assert.equal(make().status().previous, null, 'no release kept: not offered');
    assert.equal(await make().goBack(), null);

    await keepInstaller(dir, r.file, '0.9.0', { ...release, signature: 'AAAA' });
    assert.equal(make().status().previous, null, 'a bad signature: not offered');

    await keepInstaller(dir, r.file, '0.9.0', release);
    assert.equal(make().status().previous, '0.9.0');
    fs.writeFileSync(kept, 'something else');
    assert.deepEqual(await make().goBack(), { unsafe: true }, 'changed on disk: never run');
    assert.match(logged.at(-1), /refused: sha256/);
});
