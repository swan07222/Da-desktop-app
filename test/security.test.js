'use strict';

// The window's safety settings stay as they are: a change here must be deliberate (and this test changed with it)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('the standalone release signer rejects unsigned installers before reading the update key', (t) => {
    const { spawnSync } = require('node:child_process');
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'yb publisher test '));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const setup = path.join(dir, 'Ybtianke-Setup-9.9.9.exe');
    fs.writeFileSync(setup, 'unsigned test installer');
    const result = spawnSync(process.execPath, [path.join(root, 'scripts/sign-release.js'), setup,
        '--version', '9.9.9', '--key', path.join(dir, 'absent.pem')], { encoding: 'utf8', windowsHide: true });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, process.platform === 'win32' ? /trusted Authenticode signature/ : /Windows is required/);
    assert.doesNotMatch(result.stderr, /absent\.pem/);
    assert.equal(fs.existsSync(setup + '.sig'), false);
});

test('--unsigned skips only the certificate check: the update key must still be one the app trusts', (t) => {
    const { spawnSync } = require('node:child_process');
    const crypto = require('node:crypto');
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'yb unsigned '));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const setup = path.join(dir, 'Ybtianke-Setup-9.9.9.exe');
    const key = path.join(dir, 'other.pem');
    for (const f of [setup, setup + '.blockmap', path.join(dir, 'latest.yml')]) fs.writeFileSync(f, 'x');
    fs.writeFileSync(key, crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }));
    const result = spawnSync(process.execPath, [path.join(root, 'scripts/sign-release.js'), setup,
        '--version', '9.9.9', '--key', key, '--unsigned'], { encoding: 'utf8', windowsHide: true });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /not one the app trusts/);
    assert.equal(fs.existsSync(setup + '.sig'), false);
});

test('publisher verification requires a trusted pair and honors the configured thumbprint', { skip: process.platform !== 'win32' }, (t) => {
    const { spawnSync } = require('node:child_process');
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'yb publisher pair '));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const setup = path.join(dir, 'Ybtianke-Setup-9.9.9.exe');
    const app = path.join(dir, 'win-unpacked', 'Ybtianke.exe');
    fs.mkdirSync(path.dirname(app));
    // Use a signed Node distribution as the fixture. No release key or certificate is needed.
    fs.copyFileSync(process.execPath, setup);
    fs.copyFileSync(process.execPath, app);
    const check = (thumbprint = '') => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive',
        '-File', path.join(root, 'scripts/verify-publisher.ps1'), '-Installer', setup], {
        env: { ...process.env, MODEL3D_CERT_THUMBPRINT: thumbprint }, encoding: 'utf8', windowsHide: true
    });
    const valid = check();
    if (valid.status && valid.stderr.includes('(NotSigned)')) return t.skip('The local Node binary is unsigned');
    assert.equal(valid.status, 0, valid.stderr);
    const wrong = check('0'.repeat(40));
    assert.notEqual(wrong.status, 0);
    assert.match(wrong.stderr, /certificate does not match/);
    fs.writeFileSync(app, 'unsigned application');
    const unsigned = check();
    assert.notEqual(unsigned.status, 0);
    assert.match(unsigned.stderr, /trusted Authenticode signature/);
});

test('every window: sandboxed, no Node, isolated, no webview', () => {
    // the window's own file, and index.js (what holds for every web contents, and the permissions)
    const main = read('backend/app/window.js') + read('backend/index.js');
    for (const flag of ['contextIsolation: true', 'sandbox: true', 'nodeIntegration: false', 'webSecurity: true', 'webviewTag: false', 'navigateOnDragDrop: false']) {
        assert.ok(main.includes(flag), flag);
    }
    assert.ok(!/nodeIntegration:\s*true|contextIsolation:\s*false|sandbox:\s*false|webSecurity:\s*false|allowRunningInsecureContent:\s*true/.test(main));
    const tray = read('backend/app/traymenu.js');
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
    const csp = /Content-Security-Policy" content="([^"]+)"/.exec(read('frontend/index.html'))[1];
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'self'(;|$)/);
    assert.match(csp, /object-src 'none'/);
    assert.ok(!/unsafe-inline|unsafe-eval/.test(csp.replace(/style-src[^;]*/, '')), 'no inline or eval scripts');
});
