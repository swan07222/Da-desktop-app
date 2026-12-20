'use strict';

// Build the installer: node scripts/build.js [https://site.address] [--candidate] [--no-studio] [--studio <folder>]   (or MODEL3D_SITE_URL)
// Ybtianke Studio (Blender, ffmpeg and the add-on) goes in as resources/studio/app, from the Studio build's app folder:
// --studio <folder>, MODEL3D_STUDIO_APP, or studio/dist/<version>/Ybtianke-Offline-Studio/app. --no-studio leaves it out
// (a quick build: the app then says Studio is missing). Studio's own settings, older versions, half-done updates, Python caches
// and any signing key are never shipped.
// The address is written into build/site.json (not in git) so the app connects to that site at once; without one, an
// existing build/site.json is kept, and with none the app asks for the address on first start. The window (React) is
// bundled first (scripts/build-renderer.js). Output: dist/Ybtianke-Setup-<version>.exe, latest.yml, the .blockmap and
// dist/win-unpacked. The release script uses dist/candidate and creates the detached signature before publication.
// Set MODEL3D_CERT_THUMBPRINT for a certificate in the Windows store, or use the file settings below.
// Code signing: set CSC_LINK (the .pfx file, or its base64) and CSC_KEY_PASSWORD (or WIN_CSC_LINK / WIN_CSC_KEY_PASSWORD)
// before building, and the installer and the app are signed (electron-builder reads them); a signing that then fails stops
// the build. Without them the build is unsigned (Windows SmartScreen then warns on first start). Neither the file nor the
// password is ever printed. With a certificate, MODEL3D_PUBLISHER (its subject name, e.g. "Ybtianke Ltd") makes the updater
// accept only installers signed by that name (scripts/builder.js).
// The installer is per user (no administrator rights): build/installer.nsh forces "only for me".
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { cleanSite } = require('../src/main/app/settings');
const { buildRenderer } = require('./build-renderer');
const { builderConfig, builderCommand, certOf, certThere } = require('./builder');

const root = path.join(__dirname, '..');
const file = path.join(root, 'build', 'site.json');
const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; args.splice(i, v && !v.startsWith('--') ? 2 : 1); return v && !v.startsWith('--') ? v : ''; };
const candidate = flag('--candidate') !== null;
const noStudio = flag('--no-studio') !== null;
const studioArg = flag('--studio');
const given = args[0] || process.env.MODEL3D_SITE_URL || '';
// the installed app takes https only (plain http only for a site on this computer: a test build)
const site = cleanSite(given, { http: false });
if (given && !site) {
    console.error('build: not an https address (plain http only for localhost)');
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
    if (noStudio) { console.log('build: --no-studio: Ybtianke Studio is left out'); return []; }
    const pkg = require('../studio/package.json');
    const dir = path.resolve(studioArg || process.env.MODEL3D_STUDIO_APP ||
        path.join(root, 'studio', 'dist', pkg.version, 'Ybtianke-Offline-Studio', 'app'));
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'version.json'), 'utf8'));
    if (manifest.tool !== pkg.version || manifest.bundleRevision !== pkg.bundleRevision ||
        !fs.existsSync(path.join(dir, 'blender', 'blender.exe'))) {
        throw new Error(`Expected Studio ${pkg.version} revision ${pkg.bundleRevision} at ${dir}. Run python studio/build.py.`);
    }
    console.log(`build: Studio ${pkg.version} revision ${pkg.bundleRevision} goes in as resources/studio/app`);
    return [{ from: dir, to: 'studio/app', filter: STUDIO_FILTER }];
}

(async () => {
    const extra = studioResources();
    await buildRenderer();
    console.log('build: window bundled');
    // package.json's build config, with Studio added (a config file of its own: the command line cannot carry the filter)
    const cert = certOf(process.env);
    if (!certThere(cert)) {
        console.error('build: CSC_LINK is set but its certificate file is not there');
        process.exit(1);
    }
    const config = builderConfig(require('../package.json').build, process.env, extra);
    // Local candidate builds leave the last release and its updater files intact.
    if (candidate) config.directories = { ...config.directories, output: 'dist/candidate' };
    console.log(config.forceCodeSigning ? 'build: Windows publisher signing required' : 'build: unsigned Windows candidate');
    if (config.forceCodeSigning && !process.env.MODEL3D_PUBLISHER) console.log('build: no MODEL3D_PUBLISHER: updates are not checked against the signer\'s name');
    const cfg = path.join(root, 'build', 'builder-config.json');
    fs.writeFileSync(cfg, JSON.stringify(config, null, 2));
    const run = builderCommand(root, cfg);
    try {
        execFileSync(run.file, run.args, { cwd: root, stdio: 'inherit' });
    } finally {
        fs.rmSync(cfg, { force: true });
    }
})().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
});
