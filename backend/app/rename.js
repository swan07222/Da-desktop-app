// @ts-check
'use strict';

// The app was called Model3D up to 1.1.4: its program file was Model3D.exe in Programs\Model3D and its data was in
// %APPDATA%\Model3D. From 1.1.5 it is Ybtianke everywhere a person sees it. On the first start under the new name the old data
// folder (sign-in, settings, kept installers, logs) moves to the new one, so nobody is signed out or loses a setting, and
// "Start with Windows" moves with the program file. Kept apart from Electron so it can be tested.

const fs = require('fs');
const path = require('path');
const { DATABASE } = require('./database');

const OLD_NAME = 'Model3D';

/**
 * Move <appData>\Model3D into userData (<appData>\Ybtianke). When the new folder is already there (Electron may make it before
 * this runs), each entry it lacks is moved in. → 'moved' (something moved), 'none' (nothing to move), or 'old' (could not move:
 * keep using the old folder, the caller sets userData to it)
 */
function moveOldData(appData, userData) {
    const old = path.join(appData, OLD_NAME);
    if (path.resolve(old).toLowerCase() === path.resolve(userData).toLowerCase()) return 'none';
    if (!isDir(old)) return 'none';
    if (!fs.existsSync(userData)) {
        try { fs.renameSync(old, userData); return 'moved'; } catch (_) { return 'old'; }
    }
    let moved = false;
    let left = false;
    for (const name of fs.readdirSync(old)) {
        const to = path.join(userData, name);
        if (fs.existsSync(to)) { left = true; continue; }
        try { fs.renameSync(path.join(old, name), to); moved = true; } catch (_) { left = true; }
    }
    // the sign-in must not be split between the two folders: when the settings stayed behind, the old folder stays in use
    if (!fs.existsSync(path.join(userData, DATABASE)) && (fs.existsSync(path.join(old, DATABASE)) ||
        (!fs.existsSync(path.join(userData, 'settings.json')) && fs.existsSync(path.join(old, 'settings.json'))))) return 'old';
    if (!left) { try { fs.rmdirSync(old); } catch (_) { /* not empty after all: left as it is */ } }
    return moved ? 'moved' : 'none';
}

/**
 * Documents\Model3D Studio → Documents\Ybtianke Studio (shots, handed-in ZIPs, Studio itself). Studio finds its folder from
 * where it runs, so only the folder's name changes. Windows does not rename a folder while a file in it is open (Studio
 * running, a shot open elsewhere): then the old folder stays in use, and the move is tried again at the next start.
 * move: false (a development run): nothing is renamed, the old folder is used while it is the only one. → the folder to use
 */
function studioFolder(documents, { move = true } = {}) {
    const now = path.join(documents, 'Ybtianke Studio');
    const old = path.join(documents, `${OLD_NAME} Studio`);
    if (fs.existsSync(now) || !isDir(old)) return now;
    if (!move) return old;
    try { fs.renameSync(old, now); return now; } catch (_) { return old; }
}

/** The program file of the old name, where the installer put it (Start with Windows pointed at it) */
const oldExe = (localAppData) => path.join(localAppData, 'Programs', OLD_NAME, `${OLD_NAME}.exe`);

function isDir(p) {
    try { return fs.statSync(p).isDirectory(); } catch (_) { return false; }
}

module.exports = { moveOldData, studioFolder, oldExe, OLD_NAME };
