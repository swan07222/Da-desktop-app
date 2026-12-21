// @ts-check
'use strict';

// The app's installers kept for going back a version (backend/updates/updates.js): <userData>/installers/Ybtianke-Setup-x.y.z.exe, the
// KEEP newest. No Electron here, so it can be tested.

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
/** Keep a downloaded installer (and only the KEEP newest): copied in the background (100+ MB never holds up the app), as a
 * .part file first so a half copy is never taken for an installer. Never rejects */
async function keepInstaller(dir, file, version) {
    if (!file || !/^\d+\.\d+\.\d+$/.test(String(version))) return false;
    const to = path.join(dir, `Ybtianke-Setup-${version}.exe`);
    try {
        await fs.promises.mkdir(dir, { recursive: true });
        await fs.promises.copyFile(file, `${to}.part`);
        await fs.promises.rename(`${to}.part`, to);
        for (const old of keptInstallers(dir).slice(KEEP)) await fs.promises.rm(old.file, { force: true });
        return true;
    } catch (_) {
        await fs.promises.rm(`${to}.part`, { force: true }).catch(() => {});
        return false; // going back is then by hand
    }
}
/** The newest kept installer older than this version, or null */
function previousInstaller(dir, current) {
    return keptInstallers(dir).find((x) => compareVersions(x.version, current) < 0) || null;
}


module.exports = { keptInstallers, keepInstaller, previousInstaller, KEEP };
