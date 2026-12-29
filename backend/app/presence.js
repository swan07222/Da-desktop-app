// @ts-check
'use strict';

// Online, as the chat shows it to others (a green dot on the face): signed in here and at the PC. The app is meant to stay
// open beside Studio and Blender, so a window that is behind another, minimised or closed to the tray still counts. Away: the
// PC is locked, or nobody has touched mouse or keyboard for IDLE_MS. (The website counts its tab only while it is in front.)
// The site counts a person online while one of their connections is not away (backend core/lib/live.js 'presence').
// The window is told as well when it is hidden or minimised (event 'window-shown'): its page cannot see it (it is not throttled,
// so document.hidden stays false) and would go on asking the site for lists nobody looks at.

const IDLE_MS = 5 * 60e3;
const LOOK_MS = 15e3;

/**
 * send(type, data): up the live connection, true when it went. away(): nobody is at the PC now. Kept apart from Electron so it
 * can be tested (test/presence.test.js); follow(powerMonitor) looks now and then, watch(win) follows a BrowserWindow.
 */
function createPresence({ send, away = () => false, setTimer = setInterval }) {
    /** what the site was told last (a new connection starts as here) */
    let told = false;
    function check() {
        const now = away();
        if (now === told) return;
        if (send('presence', { away: now })) told = now;
    }
    return {
        check,
        /** A new live connection: it counts as here until told otherwise */
        opened() { told = false; check(); },
        /** @param {{ getSystemIdleState: (seconds: number) => string, on: Function }} power Electron's powerMonitor */
        follow(power) {
            away = () => ['idle', 'locked'].includes(power.getSystemIdleState(IDLE_MS / 1000));
            // no event says that somebody is back at an idle PC: looked at now and then
            const timer = setTimer(check, LOOK_MS);
            timer?.unref?.();
            for (const ev of ['lock-screen', 'unlock-screen', 'resume']) power.on(ev, check);
        },
        watch(win) {
            const shown = () => win.isVisible() && !win.isMinimized();
            const tell = (on) => { if (!win.isDestroyed()) win.webContents.send('m3d:event', 'window-shown', { shown: on }); };
            // 'maximize': a maximised window that comes back from being minimised says only this on Windows, not 'restore'
            for (const ev of ['show', 'restore', 'maximize']) win.on(ev, () => tell(shown()));
            for (const ev of ['hide', 'minimize']) win.on(ev, () => tell(false));
            // a page that starts (or starts again) in a hidden window
            win.webContents.on('did-finish-load', () => tell(shown()));
        },
        away: () => told
    };
}

module.exports = { createPresence, IDLE_MS };
