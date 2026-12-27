// @ts-check
'use strict';

// The app's installers kept for going back a version (backend/updates/updates.js): <userData>/installers/Ybtianke-Setup-x.y.z.exe, the
// KEEP newest, each with the signed release it came with beside it (<installer>.release.json). No Electron here, so it can be tested.

const fs = require('fs');
const path = require('path');
const { compareVersions } = require('../shared/rules');

const KEEP = 2;
// Ybtianke-Setup from 1.1.5; Model3D-Setup before (the app's name then)
const INSTALLER_RE = /^(?:Ybtianke|Model3D)-Setup-(\d+\.\d+\.\d+)\.exe$/;

/** The installers kept, newest first: [{ version, file }] */
function keptInstallers(dir) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (_) { names = []; }
    return names.map((n) => INSTALLER_RE.exec(n)).filter((m) => m !== null).map((m) => ({ version: m[1], file: path.join(dir, m[0]) }))
        .sort((a, b) => compareVersions(b.version, a.version));
}
const releaseFile = (installer) => `${installer}.release.json`;
/** The signed release kept with an installer, or null (none: kept by an app before this was done, or unreadable) */
function keptRelease(installer) {
    try { return JSON.parse(fs.readFileSync(releaseFile(installer), 'utf8')); } catch (_) { return null; }
}
/** Keep a downloaded installer and its release (and only the KEEP newest): copied in the background (100+ MB never holds up the app), as a
 * .part file first so a half copy is never taken for an installer. Never rejects */
async function keepInstaller(dir, file, version, release = null) {
    if (!file || !/^\d+\.\d+\.\d+$/.test(String(version))) return false;
    const to = path.join(dir, `Ybtianke-Setup-${version}.exe`);
    try {
        await fs.promises.mkdir(dir, { recursive: true });
        await fs.promises.copyFile(file, `${to}.part`);
        // written before the installer takes its name, so a whole installer is never there without it
        if (release) await fs.promises.writeFile(releaseFile(to), JSON.stringify(release));
        await fs.promises.rename(`${to}.part`, to);
        for (const old of keptInstallers(dir).slice(KEEP)) {
            await fs.promises.rm(old.file, { force: true });
            await fs.promises.rm(releaseFile(old.file), { force: true });
        }
        return true;
    } catch (_) {
        await fs.promises.rm(`${to}.part`, { force: true }).catch(() => {});
        return false; // going back is then by hand
    }
}
/** The newest kept installer older than this version, or null; not: versions never to go back to */
function previousInstaller(dir, current, not = []) {
    return keptInstallers(dir).find((x) => compareVersions(x.version, current) < 0 && !not.includes(x.version)) || null;
}
/** The installers kept of one version go (a version the site took back) */
async function dropInstaller(dir, version) {
    for (const x of keptInstallers(dir).filter((k) => k.version === version)) {
        await fs.promises.rm(x.file, { force: true });
        await fs.promises.rm(releaseFile(x.file), { force: true });
    }
}

module.exports = { keptInstallers, keepInstaller, previousInstaller, keptRelease, dropInstaller, KEEP };
