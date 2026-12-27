'use strict';

// The life of an update with electron-updater's own BaseUpdater (only the app around it and the installer's launch stand in):
// when a downloaded version may install by itself, and when it must not
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const CURRENT = '1.1.0';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3d-update-'));
test.after(() => fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })); // (a copy kept for going back may still be written)

const app = Object.assign(new EventEmitter(), { isPackaged: true, getVersion: () => CURRENT, getPath: () => dir, quit() {} });
const notes = [];
class Notification extends EventEmitter {
    static isSupported() { return true; }
    constructor(o) { super(); notes.push(o.body); }
    show() {}
}
let updater;
let launched = null; // the program "Restart now" or goBack() started
const runs = [];
const fakes = {
    electron: { app, Notification, autoUpdater: new EventEmitter() },
    'electron-updater': { get autoUpdater() { return updater; } },
    child_process: { ...require('child_process'), spawn: (file) => { launched = file; if (spawnEvent === 'spawn') runs.push(path.basename(file)); const c = new EventEmitter(); c.unref = () => {}; setImmediate(() => c.emit(spawnEvent, new Error('x'))); return c; } }
};
let spawnEvent = 'spawn';
const { BaseUpdater } = require('electron-updater/out/BaseUpdater');
const load = Module._load;
Module._load = function (name, ...rest) { return Object.hasOwn(fakes, name) ? fakes[name] : load.call(this, name, ...rest); };
test.after(() => { Module._load = load; });

const { releaseMessage } = require('../backend/updates/signature');
const { keepInstaller } = require('../backend/updates/installers');
const pair = crypto.generateKeyPairSync('ed25519');
const PUB = pair.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
const until = async (ok) => { for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(ok()); };
const settle = () => new Promise((r) => setTimeout(r, 40));

function release(version) {
    const latest = { version, file: `Ybtianke-Setup-${version}.exe`, sha256: crypto.createHash('sha256').update(`installer ${version}`).digest('hex') };
    latest.signature = crypto.sign(null, Buffer.from(releaseMessage({ platform: 'windows', ...latest })), pair.privateKey).toString('base64');
    return latest;
}

/** An app of version CURRENT: site.answer is what the site says; feed() plays what BaseUpdater does when a download ends */
function make({ kept = {}, busy = () => false, idle = () => false, installers = path.join(dir, 'none') } = {}) {
    app.removeAllListeners();
    notes.length = 0;
    runs.length = 0;
    class Updater extends BaseUpdater {
        installs = [];
        asked = 0;
        constructor() {
            super(undefined, { version: CURRENT, name: 'x', isPackaged: true, userDataPath: dir, baseCachePath: dir, whenReady: async () => {}, quit() {}, onQuit: (h) => app.once('quit', (_, code) => h(code)) });
        }
        setFeedURL() {}
        async checkForUpdates() { this.asked++; }
        doInstall(o) { this.installs.push([path.basename(this.installerPath), o.isForceRunAfter]); return true; }
    }
    updater = new Updater();
    delete require.cache[require.resolve('../backend/updates/updates')];
    const { createUpdates } = require('../backend/updates/updates');
    const site = { answer: { update: 'offer', latest: release('1.2.0') } };
    const u = createUpdates({
        site: () => 'https://s.test', release: async () => { if (site.answer instanceof Error) throw site.answer; return site.answer; },
        trusted: [PUB], texts: () => ({ updateReady: 'r', updateReadyBody: () => 'by itself', updateReadyAskBody: () => 'ask', updateRequired: 'q', updateRequiredBody: () => 'required' }),
        icon: () => null, onChange() {}, beforeInstall() {}, busy, idle, installers,
        declined: { get: () => kept.declined || '', set: (v) => { kept.declined = v; } }
    });
    // a folder of its own: the app copies a ready installer aside in the background, and the next one here has the same name
    const own = fs.mkdtempSync(path.join(dir, 'app-'));
    const feed = (version, body = `installer ${version}`) => {
        const file = path.join(own, `Ybtianke-Setup-${version}.exe`);
        fs.writeFileSync(file, body);
        updater.downloadedUpdateHelper = { file, downloadedFileInfo: { isAdminRightsRequired: false } };
        // BaseUpdater.executeDownload's done()
        updater.dispatchUpdateDownloaded({ version, downloadedFile: file });
        updater.addQuitHandler();
    };
    const quit = (code = 0) => { u.quitting(); app.emit('quit', {}, code); };
    return { u, site, feed, quit, kept };
}

test('a checked update installs when the app quits: one run, the app not started again', async () => {
    const a = make();
    await a.u.check();
    a.feed('1.2.0');
    await until(a.u.ready);
    a.quit();
    app.emit('quit', {}, 0);
    assert.deepEqual(updater.installs, [['Ybtianke-Setup-1.2.0.exe', false]]);
    assert.deepEqual(notes, ['by itself']);
});

test('nothing installs at quit while busy, after an error exit, or when the download failed its check', async () => {
    let busy = true;
    const a = make({ busy: () => busy });
    await a.u.check();
    a.feed('1.2.0');
    await until(a.u.ready);
    a.quit();
    assert.equal(updater.installs.length, 0, 'busy');
    busy = false;
    a.quit(1);
    assert.equal(updater.installs.length, 0, 'exit code 1');

    const b = make();
    await b.u.check();
    b.feed('1.2.0', 'something else');
    await until(() => b.u.status().state === 'error');
    b.quit();
    assert.equal(updater.installs.length, 0, 'unsafe');
});

test('after "Restart now" the quit starts no second installer', async () => {
    const a = make();
    await a.u.check();
    a.feed('1.2.0');
    await until(a.u.ready);
    assert.equal(a.u.install(), true);
    await until(() => runs.length === 1);
    a.quit();
    assert.deepEqual(runs, ['Ybtianke-Setup-1.2.0.exe']);
    assert.equal(updater.installs.length, 0);
});

test('a downloaded version the site takes back is not installed; a newer one is fetched instead', async () => {
    const a = make();
    await a.u.check();
    a.feed('1.2.0');
    await until(a.u.ready);
    a.site.answer = { update: 'none', latest: release(CURRENT) };
    assert.equal((await a.u.check()).state, 'none');
    assert.equal(a.u.install(), false);
    a.quit();
    assert.equal(updater.installs.length, 0);

    const b = make();
    await b.u.check();
    b.feed('1.2.0');
    await until(b.u.ready);
    b.site.answer = { update: 'required', latest: release('1.2.1') };
    await b.u.check();
    await settle();
    assert.equal(runs.length, 0, 'not the old one, though an update is required');
    assert.equal(updater.asked, 2, 'the newer one is asked for');
    b.feed('1.2.1');
    await until(() => runs.length === 1);
    assert.equal(runs[0], 'Ybtianke-Setup-1.2.1.exe');
});

test('a version taken back while it is being checked is not kept ready', async () => {
    const a = make();
    await a.u.check();
    a.feed('1.2.0');
    a.site.answer = { update: 'none', latest: release(CURRENT) };
    await a.u.check();
    await settle();
    assert.equal(a.u.ready(), false);
});

test('a site that cannot be asked does not throw a good download away', async () => {
    const a = make();
    await a.u.check();
    a.feed('1.2.0');
    await until(a.u.ready);
    a.site.answer = new Error('HTTP 502');
    assert.equal((await a.u.check()).state, 'ready');
    a.quit();
    assert.equal(updater.installs.length, 1);
});

test('an older version (the site took this one back) waits for a click', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const a = make({ idle: () => true });
    a.site.answer = { update: 'offer', downgrade: true, latest: release('1.0.9') };
    await a.u.check();
    a.feed('1.0.9');
    await until(a.u.ready);
    assert.deepEqual(notes, ['ask']);
    t.mock.timers.tick(60_000);
    await settle();
    a.quit();
    assert.equal(updater.installs.length + runs.length, 0, 'neither while away nor at quit');
    assert.equal(a.u.install(), true);
    await until(() => runs.length === 1);
});

test('going back remembers the version: not fetched again by itself, only when asked for or required', async () => {
    const installers = path.join(dir, 'installers');
    const file = path.join(dir, 'old.exe');
    fs.writeFileSync(file, 'installer 1.0.9');
    await keepInstaller(installers, file, '1.0.9', { platform: 'windows', ...release('1.0.9') });
    const kept = {};
    spawnEvent = 'error';
    assert.deepEqual(await make({ kept, installers }).u.goBack(), { failed: true });
    assert.equal(kept.declined, '', 'the installer did not start: nothing was declined');
    spawnEvent = 'spawn';
    assert.deepEqual(await make({ kept, installers }).u.goBack(), { version: '1.0.9' });
    assert.match(launched, /1\.0\.9\.exe$/);
    assert.equal(kept.declined, CURRENT);

    // the app that runs then: the version gone back from is the one the site offers
    kept.declined = '1.2.0';
    const a = make({ kept });
    const st = await a.u.check();
    assert.equal(st.state, 'available');
    assert.equal(st.latest.declined, true);
    assert.equal(updater.asked, 0);
    a.site.answer = { update: 'offer', latest: release('1.2.1') };
    await a.u.check();
    assert.equal(updater.asked, 1, 'a later version comes as usual');
    a.site.answer = { update: 'required', latest: release('1.2.0') };
    await a.u.check();
    assert.equal(updater.asked, 2, 'required: whatever was declined');
    a.site.answer = { update: 'offer', latest: release('1.2.0') };
    await a.u.check(true);
    assert.equal(updater.asked, 3, 'asked for');
    a.feed('1.2.0');
    await until(a.u.ready);
    a.quit();
    assert.equal(updater.installs.length, 1);
});
