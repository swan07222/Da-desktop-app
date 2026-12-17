'use strict';

// The window's bridge: the preload (sandboxed, so it cannot require channels.js) lists the same channels, every channel has a
// handler in the main process, and the renderer's types name the same ones.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { CHANNELS, EVENTS } = require('../src/main/channels');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const listIn = (src, name) => {
    const m = new RegExp(`const ${name}\\s*=\\s*\\[([^\\]]*)\\]`).exec(src);
    assert.ok(m, `${name} list`);
    return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
};

test('the preload lists the same channels and events as the main process', () => {
    const preload = read('src/preload.js');
    assert.deepEqual(listIn(preload, 'CHANNELS'), CHANNELS);
    assert.deepEqual(listIn(preload, 'EVENTS'), EVENTS);
});

test('every channel has a handler, and no handler is outside the list', () => {
    const main = read('src/main/index.js');
    const handlers = [...main.matchAll(/^ {8}'([a-z]+\.[A-Za-z]+)'\s*:/gm)].map((x) => x[1]);
    assert.deepEqual([...handlers].sort(), [...CHANNELS].sort());
});

test('the renderer\'s types name the same channels and events', () => {
    // the window's source moved from src/renderer/src to src/renderer/app (the window agent's rewrite, 2026-12-17)
    const ts = read(fs.existsSync(path.join(root, 'src/renderer/app/bridge.ts')) ? 'src/renderer/app/bridge.ts' : 'src/renderer/src/bridge.ts');
    const union = (name) => {
        const m = new RegExp(`export type ${name} =([^;]+);`).exec(ts);
        return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
    };
    assert.deepEqual(union('Channel').sort(), [...CHANNELS].sort());
    assert.deepEqual(union('EventName').sort(), [...EVENTS].sort());
});

test('the window is locked down: sandbox, context isolation, no node, strict CSP', () => {
    const main = read('src/main/index.js');
    assert.match(main, /sandbox:\s*true/);
    assert.match(main, /contextIsolation:\s*true/);
    assert.match(main, /nodeIntegration:\s*false/);
    const html = read('src/renderer/index.html');
    assert.match(html, /default-src 'none'/);
    // calls reach the media server the site names (LiveKit, wss:/https:); nothing else: the main process's mayLoad lets only
    // those hosts through, and the page and the main process carry the same policy
    assert.match(html, /connect-src wss: https:;/);
    assert.doesNotMatch(html, /connect-src[^;]*(\*|http:|ws:)/);
    assert.doesNotMatch(html, /unsafe-(inline|eval)/);
    const meta = /content="([^"]+)"/.exec(html)[1];
    const header = /const CSP = "([^"]+)"/.exec(main)[1];
    assert.equal(header.replace(/; frame-ancestors 'none'$/, ''), meta);
    assert.match(main, /function mayLoad/);
    // media (microphone, screen) only for the app's own window
    assert.match(main, /setPermissionRequestHandler/);
    assert.match(main, /setPermissionCheckHandler/);
});
