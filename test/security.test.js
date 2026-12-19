'use strict';

// The window's safety settings stay as they are: a change here must be deliberate (and this test changed with it)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('every window: sandboxed, no Node, isolated, no webview', () => {
    const main = read('src/main/index.js');
    for (const flag of ['contextIsolation: true', 'sandbox: true', 'nodeIntegration: false', 'webSecurity: true', 'webviewTag: false', 'navigateOnDragDrop: false']) {
        assert.ok(main.includes(flag), flag);
    }
    assert.ok(!/nodeIntegration:\s*true|contextIsolation:\s*false|sandbox:\s*false|webSecurity:\s*false|allowRunningInsecureContent:\s*true/.test(main));
    const tray = read('src/main/app/traymenu.js');
    for (const flag of ['sandbox: true', 'contextIsolation: true', 'nodeIntegration: false', 'javascript: false']) assert.ok(tray.includes(flag), `tray: ${flag}`);
    // navigation away, new windows and webviews refused; permissions only the media of the app's own window
    assert.match(main, /will-navigate', \(e, url\) => \{ if \(!url\.startsWith\('app:\/\/m3d\/'\)\) e\.preventDefault\(\)/);
    assert.match(main, /web-contents-created[\s\S]{0,200}will-attach-webview[\s\S]{0,200}setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/);
    assert.match(main, /setPermissionRequestHandler\(\(wc, p, done\) => done\(MEDIA_ASKS\.includes\(p\) && ctx\.isAppWindow\(wc\)\)\)/);
});

test('Electron fuses: no run-as-Node, no NODE_OPTIONS or --inspect, the app only from its checked asar', () => {
    const fuses = JSON.parse(read('package.json')).build.electronFuses;
    assert.deepEqual(fuses, {
        runAsNode: false, enableCookieEncryption: true, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false,
        enableEmbeddedAsarIntegrityValidation: true, onlyLoadAppFromAsar: true, grantFileProtocolExtraPrivileges: false
    });
});

test('the window\'s content policy: its own scripts only, nothing inline, no plugins', () => {
    const csp = /Content-Security-Policy" content="([^"]+)"/.exec(read('src/renderer/index.html'))[1];
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'self'(;|$)/);
    assert.match(csp, /object-src 'none'/);
    assert.ok(!/unsafe-inline|unsafe-eval/.test(csp.replace(/style-src[^;]*/, '')), 'no inline or eval scripts');
});
