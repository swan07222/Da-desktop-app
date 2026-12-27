// @ts-check
'use strict';

// A call that rings while the window is not in front: the taskbar flashes, and a Windows notification stays with Answer and
// Decline on it. The window says when a call begins to ring (call.ring) and when that is over (call.ringEnd); the button the
// person pressed goes to the window ('call-action'), which does what its own two buttons do.

const { Notification } = require('electron');
const { keepNote } = require('./notes');

/** Taken away after this long at the latest (the window takes it away itself; this is for a window that crashed) */
const RING_MS = 90e3;

function createRing(ctx) {
    /** The call ringing now @type {{ id: string, note: any, stop: () => void } | null} */
    let now = null;

    /** The ringing is over (answered, declined, or the other side gave up). id: only if it is that call's */
    function end(id = '') {
        if (!now || (id && id !== now.id)) return false;
        const { note, stop } = now;
        now = null;
        stop();
        try { note.close(); } catch (err) { ctx.log?.write('notification', err); }
        return true;
    }

    /** true when the notification is shown (not while the person has the window in front: its own card rings there) */
    function ring(id, title, body) {
        const win = ctx.win && !ctx.win.isDestroyed() ? ctx.win : null;
        if (win && win.isVisible() && win.isFocused() && !win.isMinimized()) return false;
        if (win) win.flashFrame(true);
        if (!ctx.notifyOn() || !Notification.isSupported()) return false;
        end();
        const t = ctx.T();
        const note = keepNote(new Notification({
            title, body, icon: ctx.icon(), timeoutType: 'never',
            actions: [{ type: 'button', text: t.answer }, { type: 'button', text: t.decline }]
        }));
        const over = () => { end(id); };
        const timer = setTimeout(over, RING_MS);
        if (timer.unref) timer.unref();
        // signed out meanwhile: nothing of that account stays on the screen
        const session = ctx.api.sessionSignal();
        session.addEventListener('abort', over);
        const mine = { id, note, stop: () => { clearTimeout(timer); session.removeEventListener('abort', over); } };
        now = mine;
        // its buttons and a click count only while it is this call that rings
        const press = (action) => {
            if (now !== mine) return;
            if (action !== 'decline') ctx.show();
            if (action) ctx.send('call-action', { id, action });
            end(id);
        };
        note.on('action', (details) => press(details.actionIndex === 0 ? 'answer' : details.actionIndex === 1 ? 'decline' : ''));
        note.on('click', () => press(''));
        note.on('failed', (_event, error) => ctx.log?.write('notification', error));
        note.show();
        return true;
    }

    return { ring, end };
}

module.exports = { createRing, RING_MS };
