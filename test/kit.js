'use strict';

// Small things the tests share: a folder of their own, waiting, Electron's safeStorage, and the app's own modules with
// stand-ins for what they require. (Not a test itself: *.test.js files use it; window-kit.js is the same for the window.)

const assert = require('node:assert/strict');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

/** A folder of this test only, gone after it */
function tmp(t, prefix = 'm3d-test-') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
    return dir;
}

const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
/** Waits until ok() says yes: a test that waits too long fails, with what it waited for */
const until = async (ok, what = '') => { for (let i = 0; i < 400 && !ok(); i++) await wait(5); assert.ok(ok(), what || String(ok)); };
/** Asks until there is an answer, and gives it */
async function answerOf(ask, ms = 8000) {
    const end = Date.now() + ms;
    for (;;) {
        const v = await ask();
        if (v) return v;
        if (Date.now() > end) assert.fail('waited too long');
        await wait(20);
    }
}

/** Electron's safeStorage: what it keeps can be read by nobody who looks at the file, and by it again */
const safe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s).reverse(), decryptString: (b) => Buffer.from(b).reverse().toString() };

/** What run() answers; what is required meanwhile gets the stand-ins of fakes: { electron: … } */
function withFakes(fakes, run) {
    const load = Module._load;
    Module._load = function (name, ...rest) { return Object.hasOwn(fakes, name) ? fakes[name] : load.call(this, name, ...rest); };
    try { return run(); } finally { Module._load = load; }
}

/** The handlers of one file of backend/handlers, loaded anew with a stand-in for Electron */
function handlers(file, ctx, electron = { dialog: {}, shell: {} }) {
    const p = require.resolve(file);
    delete require.cache[p];
    return withFakes({ electron }, () => require(p)(ctx));
}

module.exports = { tmp, wait, until, answerOf, safe, withFakes, handlers };
