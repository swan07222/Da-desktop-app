'use strict';

// The packaged app's package.json has no "build" section (electron-builder strips it): no source may read it at runtime.
// The taskbar ID in backend/index.js is a constant that must stay package.json's build.appId.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = ['backend', 'frontend'].map((d) => path.join(ROOT, d));
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return d.name === 'node_modules' || d.name === 'dist' ? [] : files(p);
    return /\.(c|m)?(js|ts|tsx)$/.test(d.name) ? [p] : [];
});

test('no source reads package.json\'s build section at runtime', () => {
    const bad = [];
    for (const f of SRC.flatMap(files)) {
        const text = fs.readFileSync(f, 'utf8');
        // require('…package.json').build, a package.json import kept in a name and then .build, or ['build']
        if (/package\.json['"]\s*\)\s*(\.\s*build\b|\[\s*['"]build['"]\s*\])/.test(text)) bad.push(path.relative(ROOT, f));
        const names = [...text.matchAll(/(?:const|let|var|import)\s+\{?\s*([A-Za-z_$][\w$]*)\s*\}?\s*(?:=\s*require\(\s*|from\s+)['"][^'"]*package\.json['"]/g)].map((m) => m[1]);
        for (const n of names) if (new RegExp(`\\b${n}\\s*(\\.\\s*build\\b|\\[\\s*['"]build['"])`).test(text)) bad.push(path.relative(ROOT, f));
        if (/\{\s*build\b[^}]*\}\s*=\s*require\(\s*['"][^'"]*package\.json/.test(text)) bad.push(path.relative(ROOT, f));
    }
    assert.deepEqual(bad, []);
});

test('the taskbar ID is package.json\'s build.appId; a development run has another', () => {
    const { APP_USER_MODEL_ID, DEV_APP_USER_MODEL_ID, appUserModelId } = require('../backend/app/appid');
    assert.equal(APP_USER_MODEL_ID, require('../package.json').build.appId);
    assert.equal(appUserModelId(true), APP_USER_MODEL_ID, 'the installed app: the installer\'s ID');
    assert.equal(appUserModelId(false), DEV_APP_USER_MODEL_ID);
    assert.notEqual(appUserModelId(false), appUserModelId(true), 'a development run never carries the installed app\'s ID');
    const index = fs.readFileSync(path.join(ROOT, 'backend', 'index.js'), 'utf8');
    assert.match(index, /APP_USER_MODEL_ID = appUserModelId\(app\.isPackaged\)/);
    assert.match(index, /setAppUserModelId\(APP_USER_MODEL_ID\)/);
    assert.match(index, /window: \{ id: APP_USER_MODEL_ID/, 'Studio gets the same ID (MODEL3D_APP_ID)');
});

test('build config: the fuses are set; signing settings only with a certificate; electron-builder without a shell', () => {
    const { builderConfig, builderCommand } = require('../scripts/builder');
    const base = require('../package.json').build;
    const f = base.electronFuses;
    assert.equal(f.runAsNode, false);
    assert.equal(f.enableNodeOptionsEnvironmentVariable, false);
    assert.equal(f.enableNodeCliInspectArguments, false);
    assert.equal(f.onlyLoadAppFromAsar, true);
    assert.equal(f.enableEmbeddedAsarIntegrityValidation, true);
    const unsigned = builderConfig(base, { MODEL3D_PUBLISHER: 'Model3D Ltd' }, []);
    assert.equal(unsigned.forceCodeSigning, false);
    assert.equal(unsigned.win.signtoolOptions, undefined, 'no certificate: no publisher check (it would refuse every update)');
    const signed = builderConfig(base, { CSC_LINK: 'C:/cert.pfx', MODEL3D_PUBLISHER: 'Model3D Ltd' }, [{ from: 'a', to: 'b' }]);
    assert.equal(signed.forceCodeSigning, true);
    assert.deepEqual(signed.win.signtoolOptions.publisherName, ['Model3D Ltd']);
    assert.equal(signed.win.target, base.win.target, 'the rest of win kept');
    assert.deepEqual(signed.extraResources, [{ from: 'a', to: 'b' }]);
    assert.equal(base.win.signtoolOptions, undefined, 'package.json itself untouched');
    const run = builderCommand('/r', '/r/cfg.json');
    assert.equal(run.file, process.execPath);
    assert.match(run.args[0], /electron-builder[\\/]cli\.js$/);
    assert.ok(require('fs').existsSync(path.join(__dirname, '..', 'node_modules', 'electron-builder', 'cli.js')));
});

test('the source package.json is the full one: scripts, dev tools and the build config (not the packaged app\'s stripped copy)', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    for (const s of ['test', 'start', 'dist', 'typecheck']) assert.ok(pkg.scripts && pkg.scripts[s], `scripts.${s}`);
    assert.ok(pkg.devDependencies && pkg.devDependencies.electron && pkg.devDependencies['electron-builder'], 'devDependencies');
    assert.equal(pkg.build && pkg.build.appId, 'cn.model3d.desktop');
    assert.equal(pkg.build.nsis && pkg.build.nsis.shortcutName, 'Ybtianke');
    assert.deepEqual(pkg.build.electronLanguages, ['zh-CN', 'en-US'], 'only the languages the window has');
});

test('Windows store signing selects an explicit certificate and rejects ambiguous settings', () => {
    const { builderConfig } = require('../scripts/builder');
    const base = require('../package.json').build;
    const env = { MODEL3D_CERT_THUMBPRINT: 'ab '.repeat(20), MODEL3D_PUBLISHER: 'Test Publisher' };
    const config = builderConfig(base, env);
    assert.equal(config.forceCodeSigning, true);
    assert.equal(config.win.signtoolOptions.certificateSha1, 'AB'.repeat(20));
    assert.deepEqual(config.win.signtoolOptions.publisherName, ['Test Publisher']);
    assert.throws(() => builderConfig(base, { ...env, CSC_LINK: 'file.pfx' }), /not both/);
    assert.throws(() => builderConfig(base, { MODEL3D_CERT_THUMBPRINT: 'invalid' }), /thumbprint/);
});
