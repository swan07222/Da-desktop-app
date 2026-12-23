'use strict';

// The window's bridge: the preload (sandboxed, so it cannot require channels.js) lists the same channels, every channel has a
// handler in the main process (backend/handlers/*.js, one file per area), and the renderer's types name the same ones.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { CHANNELS, EVENTS } = require('../backend/app/channels');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const listIn = (src, name) => {
    const m = new RegExp(`const ${name}\\s*=\\s*\\[([^\\]]*)\\]`).exec(src);
    assert.ok(m, `${name} list`);
    return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
};

test('the preload lists the same channels and events as the main process', () => {
    const preload = read('backend/preload.js');
    assert.deepEqual(listIn(preload, 'CHANNELS'), CHANNELS);
    assert.deepEqual(listIn(preload, 'EVENTS'), EVENTS);
});

test('every channel has exactly one handler, and no handler is outside the list', () => {
    const dir = path.join(root, 'backend/handlers');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js'));
    assert.ok(files.length > 0, 'handler files');
    const handlers = files.flatMap((f) => [...read(`backend/handlers/${f}`).matchAll(/^ {8}'([a-z]+\.[A-Za-z]+)'\s*:/gm)].map((x) => x[1]));
    assert.equal(new Set(handlers).size, handlers.length, 'a channel answered in two places');
    assert.deepEqual([...handlers].sort(), [...CHANNELS].sort());
    // and index.js registers every one of those files
    const main = read('backend/index.js');
    const listed = /const HANDLERS = \[([^\]]*)\]/.exec(main);
    assert.ok(listed, 'HANDLERS list in index.js');
    assert.deepEqual([...listed[1].matchAll(/'([^']+)'/g)].map((x) => `${x[1]}.js`).sort(), [...files].sort());
    // the real thing: each file's (ctx) => ({ … }) gives the same channels
    const ctx = new Proxy({}, { get: () => () => {} });
    const made = files.flatMap((f) => Object.keys(require(path.join(dir, f))(ctx)));
    assert.deepEqual(made.sort(), [...CHANNELS].sort());
});

test('the renderer\'s types name the same channels and events', () => {
    const ts = read('frontend/src/shared/lib/bridge.ts');
    const union = (name) => {
        const m = new RegExp(`export type ${name} =([^;]+);`).exec(ts);
        return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
    };
    assert.deepEqual(union('Channel').sort(), [...CHANNELS].sort());
    // the events: the keys of EventMap (what each one carries), and EventName is those keys
    const map = /export type EventMap = \{([\s\S]*?)\n\};/.exec(ts);
    assert.ok(map, 'EventMap');
    const keys = [...map[1].matchAll(/^\s{4}(?:'([^']+)'|([A-Za-z]+))\??:/gm)].map((x) => x[1] || x[2]);
    assert.deepEqual(keys.sort(), [...EVENTS].sort());
    assert.match(ts, /export type EventName = keyof EventMap;/);
    // no untyped events: on() gives each callback its event's own data
    assert.doesNotMatch(ts, /cb: \(data: any\)/);
});

test('one list: every name is given once, channels look like area.name and events like kebab-case', () => {
    assert.equal(new Set(CHANNELS).size, CHANNELS.length, 'a channel listed twice');
    assert.equal(new Set(EVENTS).size, EVENTS.length, 'an event listed twice');
    for (const c of CHANNELS) assert.match(c, /^[a-z]+\.[A-Za-z]+$/, c);
    for (const e of EVENTS) assert.match(e, /^[a-z]+(-[a-z]+)*$/, e);
    // the channels the upload layer needs, and the event its progress comes in
    assert.ok(CHANNELS.includes('site.cancel'));
    assert.ok(EVENTS.includes('upload'));
});

test('the preload grants file paths only from real drop, paste and file-input events, and never takes one from the page', () => {
    const preload = read('backend/preload.js');
    assert.match(preload, /webUtils\.getPathForFile/);
    for (const ev of ['drop', 'paste', 'change']) {
        const at = preload.indexOf(`addEventListener('${ev}', (e) => {`);
        assert.ok(at > 0, ev);
        assert.match(preload.slice(at, preload.indexOf('}, true);', at)), /e\.isTrusted/, ev);
    }
    assert.match(preload, /ipcRenderer\.send\('m3d:grant'/);
    // the page gets pathOf (reads a path), never a way to grant one
    const exposed = /exposeInMainWorld\('m3d', \{([\s\S]*)\}\);/.exec(preload)[1];
    assert.doesNotMatch(exposed, /grant/);
    // and the main process listens only to the app's own window for it
    assert.match(read('backend/index.js'), /ipcMain\.on\('m3d:grant', \(e, paths\) => \{\s*if \(!fromAppWindow\(e, win\)/);
});

test('the window is locked down: sandbox, context isolation, no node, strict CSP', () => {
    // the window's own flags are in app/window.js, its permissions and what it may load in index.js
    const main = read('backend/app/window.js') + read('backend/index.js');
    // the app:// address, the content policy and what the window may load live in protocol.js
    const proto = read('backend/app/protocol.js');
    assert.match(main, /sandbox:\s*true/);
    assert.match(main, /contextIsolation:\s*true/);
    assert.match(main, /nodeIntegration:\s*false/);
    const html = read('frontend/index.html');
    assert.match(html, /default-src 'none'/);
    // calls reach the media server the site names (LiveKit, wss:/https:); nothing else: the main process's mayLoad lets only
    // those hosts through, and the page and the main process carry the same policy
    assert.match(html, /connect-src wss: https:;/);
    assert.doesNotMatch(html, /connect-src[^;]*(\*|http:|ws:)/);
    assert.doesNotMatch(html, /unsafe-(inline|eval)/);
    const meta = /content="([^"]+)"/.exec(html)[1];
    const header = /const CSP = "([^"]+)"/.exec(proto)[1];
    assert.equal(header.replace(/; frame-ancestors 'none'$/, ''), meta);
    assert.match(proto, /function mayLoad/);
    assert.match(main, /onBeforeRequest\(\(details, done\) => done\(\{ cancel: !ctx\.mayLoad\(details\.url\) \}\)\)/);
    // media (microphone, screen) only for the app's own window
    assert.match(main, /setPermissionRequestHandler/);
    assert.match(main, /setPermissionCheckHandler/);
});
