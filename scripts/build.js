'use strict';

// Build the installer: node scripts/build.js [https://site.address] [--no-studio] [--studio <folder>]   (or MODEL3D_SITE_URL)
// Model3D Studio (Blender, ffmpeg and the add-on) goes in as resources/studio/app, from the Studio build's app folder:
// --studio <folder>, MODEL3D_STUDIO_APP, or studio/dist/Model3D-Offline-Studio/app. --no-studio leaves it out
// (a quick build: the app then says Studio is missing). Studio's own settings, older versions, half-done updates, Python caches
// and any signing key are never shipped.
// The address is written into build/site.json (not in git) so the app connects to that site at once; without one, an
// existing build/site.json is kept, and with none the app asks for the address on first start. The window (React) is
// bundled first (scripts/build-renderer.js). Output: dist/Model3D-Setup-<version>.exe, latest.yml, the .blockmap and
// dist/win-unpacked. Publish them on the site with:
//   node backend/scripts/app-release.js windows Model3D-Setup-<version>.exe --version <version> --also latest.yml --also Model3D-Setup-<version>.exe.blockmap
// Code signing: set CSC_LINK (the .pfx file, or its base64) and CSC_KEY_PASSWORD (or WIN_CSC_LINK / WIN_CSC_KEY_PASSWORD)
// before building, and the installer and the app are signed (electron-builder reads them); a signing that then fails stops
// the build. Without them the build is unsigned (Windows SmartScreen then warns on first start). Neither the file nor the
// password is ever printed.
// The installer is per user (no administrator rights): build/installer.nsh forces "only for me".
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { cleanSite } = require('../src/main/app/settings');
const { buildRenderer } = require('./build-renderer');

const root = path.join(__dirname, '..');
const file = path.join(root, 'build', 'site.json');
const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; args.splice(i, v && !v.startsWith('--') ? 2 : 1); return v && !v.startsWith('--') ? v : ''; };
const noStudio = flag('--no-studio') !== null;
const studioArg = flag('--studio');
const given = args[0] || process.env.MODEL3D_SITE_URL || '';
const site = cleanSite(given);
if (given && !site) {
    console.error('build: not an http(s) address');
    process.exit(1);
}
if (site) fs.writeFileSync(file, JSON.stringify({ siteUrl: site }));
else if (!fs.existsSync(file)) fs.writeFileSync(file, '{}');
let built = '';
try { built = cleanSite(JSON.parse(fs.readFileSync(file, 'utf8')).siteUrl || ''); } catch (_) { built = ''; }
// the address itself is not printed (build logs get shared)
console.log(built ? 'build: the site address is built in (build/site.json)' : 'build: no site address: the app asks on first start');

/** What of Studio's app folder is left out of the installer */
const STUDIO_FILTER = ['**/*', '!settings{,/**}', '!previous{,/**}', '!.update-*{,/**}', '!**/__pycache__{,/**}', '!**/*.pyc', '!**/*.secret', '!**/signing{,/**}'];

function studioResources() {
    if (noStudio) { console.log('build: --no-studio: Model3D Studio is left out'); return []; }
    const dir = path.resolve(studioArg || process.env.MODEL3D_STUDIO_APP || path.join(root, 'studio', 'dist', 'Model3D-Offline-Studio', 'app'));
    let version = '';
    try { version = JSON.parse(fs.readFileSync(path.join(dir, 'version.json'), 'utf8')).tool || ''; } catch (_) { version = ''; }
    if (!version || !fs.existsSync(path.join(dir, 'blender'))) {
        console.error(`build: no Studio build at ${dir} (build it with python studio/build.py, or pass --no-studio)`);
        process.exit(1);
    }
    console.log(`build: Model3D Studio ${version} goes in as resources/studio/app`);
    return [{ from: dir, to: 'studio/app', filter: STUDIO_FILTER }];
}

(async () => {
    const extra = studioResources();
    await buildRenderer();
    console.log('build: window bundled');
    // package.json's build config, with Studio added (a config file of its own: the command line cannot carry the filter)
    const config = { ...require('../package.json').build, extraResources: extra };
    const cert = process.env.WIN_CSC_LINK || process.env.CSC_LINK || '';
    if (cert && !/^[A-Za-z0-9+/=\s]{200,}$/.test(cert) && !/^https:/.test(cert) && !fs.existsSync(cert.replace(/^file:\/\//, ''))) {
        console.error('build: CSC_LINK is set but its certificate file is not there');
        process.exit(1);
    }
    config.forceCodeSigning = Boolean(cert);
    console.log(cert ? 'build: signing with the certificate from CSC_LINK' : 'build: no CSC_LINK: the installer is not signed');
    const cfg = path.join(root, 'build', 'builder-config.json');
    fs.writeFileSync(cfg, JSON.stringify(config, null, 2));
    const bin = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder');
    try {
        execFileSync(bin, ['--publish', 'never', '--config', cfg], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
    } finally {
        fs.rmSync(cfg, { force: true });
    }
})().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
});
