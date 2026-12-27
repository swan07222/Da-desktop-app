// @ts-check
'use strict';

// Online, as the chat shows it to others (a yellow dot on the face): only while this window is in front, like the website's
// tabs (frontend/app/src/core/live.ts) and the phone app (closes its connection in the background). Hidden (closed to the
// tray) or minimised: away at once; left for another window: away after a minute; back in front: online again at once.
// The site counts a person online while one of their connections is not away (backend core/lib/live.js 'presence').
// The window is told as well when it is hidden or minimised (event 'window-shown'): its page cannot see it (it is not throttled,
// so document.hidden stays false) and would go on asking the site for lists nobody looks at.

const AWAY_MS = 60e3;

/**
 * send(type, data): up the live connection, true when it went. Kept apart from Electron so it can be tested
 * (test/presence.test.js); watch(win) follows a BrowserWindow.
 */
function createPresence({ send, awayMs = AWAY_MS, setTimer = setTimeout, clearTimer = clearTimeout }) {
    let shown = true;
    let focused = true;
    let left = false; // focus elsewhere for awayMs
    let timer = null;
    /** what the site was told last (a new connection starts "in front") */
    let told = false;
    function update() {
        const away = !shown || (!focused && left);
        if (away === told) return;
        if (send('presence', { away })) told = away;
    }
    return {
        /** A new live connection: it counts as in front until told otherwise */
        opened() { told = false; update(); },
        /** @param {{ visible?: boolean, focus?: boolean }} state */
        set({ visible, focus }) {
            if (typeof visible === 'boolean') shown = visible;
            if (typeof focus === 'boolean' && focus !== focused) {
                focused = focus;
                clearTimer(timer);
                timer = null;
                left = false;
                if (!focus) timer = setTimer(() => { left = true; update(); }, awayMs);
            }
            update();
        },
        watch(win) {
            const look = () => ({ visible: win.isVisible() && !win.isMinimized() });
            const tell = (on) => { if (!win.isDestroyed()) win.webContents.send('m3d:event', 'window-shown', { shown: on }); };
            for (const ev of ['show', 'restore']) win.on(ev, () => { this.set(look()); tell(look().visible); });
            for (const ev of ['hide', 'minimize']) win.on(ev, () => { this.set({ visible: false }); tell(false); });
            // a page that starts (or starts again) in a hidden window
            win.webContents.on('did-finish-load', () => tell(look().visible));
            win.on('focus', () => this.set({ ...look(), focus: true }));
            win.on('blur', () => this.set({ focus: false }));
            this.set({ ...look(), focus: win.isFocused() });
        },
        away: () => told
    };
}

module.exports = { createPresence, AWAY_MS };
