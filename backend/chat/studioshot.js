// @ts-check
'use strict';

// "Send Studio screenshot": which window is Studio's. By Blender's process id (its main window handle, asked of Windows),
// else only a window titled exactly as Blender titles its own ("Blender", "<file> - Blender 5.3"); never any window that
// merely has "blender" in its name (a browser tab on the Blender manual). No Electron here, for tests.

const { execFile } = require('child_process');
const crypto = require('crypto');

/** Blender's own window titles: "Blender", "Blender 5.3", "[*]<file> - Blender 5.3[.1]" (Blender adds the version) */
const BLENDER_TITLE = /^(?:\*?\s*\S.* - )?Blender(?: \d+\.\d+(?:\.\d+)?)?(?: \[[^\]]*\])?$/;

/** The source of the window with handle hwnd (desktopCapturer ids are "window:<hwnd>:<n>"), else by Blender's exact title */
function studioWindow(sources, hwnd = '') {
    const list = (Array.isArray(sources) ? sources : []).filter((x) => x && x.thumbnail && !x.thumbnail.isEmpty());
    if (hwnd) {
        const own = list.find((x) => String(x.id || '').split(':')[1] === String(hwnd));
        if (own) return own;
    }
    const titled = list.filter((x) => BLENDER_TITLE.test(String(x.name || '').trim()));
    return titled.length === 1 ? titled[0] : null; // two Blenders: not guessed
}

/** The main window handle of a process, as a decimal string ('' when it has none or Windows did not say) */
function windowOf(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 0 || process.platform !== 'win32') return Promise.resolve('');
    return new Promise((resolve) => {
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid}).MainWindowHandle`], { windowsHide: true, timeout: 8000 }, (err, out) => {
            const h = String(out || '').trim();
            resolve(!err && /^[1-9]\d*$/.test(h) ? h : '');
        });
    });
}

const SHOT_KEEP_MS = 10 * 60_000;

/** A preview is single-use and belongs to both a conversation and a sign-in. */
function createPreviews() {
    const shots = new Map();
    let owner;
    function drop(id) {
        clearTimeout(shots.get(id)?.timer);
        shots.delete(id);
    }
    function clear() {
        for (const id of shots.keys()) drop(id);
        owner = undefined;
    }
    return {
        keep(session, id, { png, name }) {
            session.throwIfAborted();
            if (session !== owner) {
                owner?.removeEventListener('abort', clear);
                clear();
                owner = session;
                session.addEventListener('abort', clear, { once: true });
            }
            drop(id);
            const token = crypto.randomBytes(12).toString('hex');
            const timer = setTimeout(() => drop(id), SHOT_KEEP_MS);
            timer.unref();
            shots.set(id, { token, png, name, timer, expires: Date.now() + SHOT_KEEP_MS });
            return token;
        },
        take(session, id, token) {
            const shot = shots.get(id);
            if (!shot || owner !== session || shot.token !== token) return null;
            drop(id);
            return Date.now() > shot.expires ? null : { png: shot.png, name: shot.name };
        }
    };
}

module.exports = { studioWindow, windowOf, BLENDER_TITLE, createPreviews };
