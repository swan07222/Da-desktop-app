'use strict';

// A ready update never restarts the app while something is busy (Studio open, a transfer, a call): it waits
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const { EventEmitter } = require('events');
const os = require('os');
const path = require('path');

const updater = Object.assign(new EventEmitter(), { installs: 0, quitAndInstall() { this.installs += 1; } });
const fakes = {
    electron: { app: { getVersion: () => '1.0.0', getPath: () => os.tmpdir(), quit() {} }, Notification: { isSupported: () => false } },
    'electron-updater': { autoUpdater: updater }
};
const load = Module._load;
Module._load = function (name, ...rest) { return name in fakes ? fakes[name] : load.call(this, name, ...rest); };
const { createUpdates } = require('../src/main/updates/updates');
Module._load = load;

const tick = () => new Promise((r) => setImmediate(r));

test('a ready update waits while busy (a call), installs once free, and a failed install lets the app go on', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    let busy = true;
    let failed = 0;
    const u = createUpdates({
        site: () => 'https://platform.test', release: async () => ({}), texts: () => ({ updateReady: '', updateReadyBody: () => '' }), icon: () => null,
        onChange() {}, beforeInstall() {}, installFailed: () => { failed += 1; }, busy: () => busy, idle: () => true,
        installers: path.join(os.tmpdir(), 'm3d-test-installers')
    });
    updater.emit('update-downloaded', { version: '1.0.1', downloadedFile: path.join(os.tmpdir(), 'none.exe') });
    assert.equal(u.ready(), true);
    assert.equal(u.install(), false, 'busy: not now');
    assert.equal(u.status().waiting, true);
    t.mock.timers.tick(60_000);   // the automatic try while away: still busy
    await tick();
    assert.equal(updater.installs, 0);

    busy = false;
    assert.equal(u.install(), true);
    await tick();
    assert.equal(updater.installs, 1);
    updater.emit('error', new Error('could not run the installer'));
    assert.equal(failed, 1, 'the app is told the install did not happen');
});
