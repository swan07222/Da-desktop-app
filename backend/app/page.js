// @ts-check
'use strict';

// The window's page is loaded again when it crashed, but not for ever: after a few crashes in a row the person is asked, and a
// page that hangs can be loaded again by hand (Windows alone would only offer to end the whole app, with its transfers)

const { dialog } = require('electron');

const PAGE = 'app://m3d/index.html';
/** So many crashes within FEW_MS are put right without a word; one more, and loading it again does not help */
const QUIET = 3;
const FEW_MS = 5 * 60e3;

/** win: the app's window; ctx: what index.js shares */
function keepPage(win, ctx) {
    const { T, reporter } = ctx;
    const wc = win.webContents;
    /** When it crashed, the last few */
    let crashes = /** @type {number[]} */ ([]);
    /** The person ended a page that hung: not a crash */
    let ended = false;
    let asking = false;
    const load = () => { if (!win.isDestroyed()) win.loadURL(PAGE); };

    // whatever call the page was in is over with it (an update may restart the app again)
    wc.on('did-start-navigation', (d) => { if (d && d.isMainFrame && !d.isSameDocument) ctx.inCall = false; });
    wc.on('render-process-gone', (_e, d) => {
        ctx.inCall = false;
        if (ended) { ended = false; load(); return; }
        reporter.report('window', { message: `window gone: ${d && d.reason}` }).catch(() => {});
        if (!d || d.reason === 'clean-exit' || ctx.quitting || win.isDestroyed()) return;
        crashes = [...crashes.filter((at) => Date.now() - at < FEW_MS), Date.now()];
        if (crashes.length <= QUIET) { setTimeout(load, 1000); return; }
        // in the tray nobody is asked: when they open the window
        if (win.isVisible()) askRestart(); else win.once('show', askRestart);
    });
    async function askRestart() {
        if (asking || win.isDestroyed()) return;
        asking = true;
        const { response } = await dialog.showMessageBox(win, {
            type: 'warning', title: 'Ybtianke', buttons: [T().restart, T().openAgain], defaultId: 0, cancelId: 1, noLink: true,
            message: T().windowFails, detail: T().windowFailsBody
        }).catch(() => ({ response: 1 }));
        asking = false;
        crashes = [];
        if (response === 0) ctx.restart(); else load();
    }

    /** The question on a page that hangs, taken away when it answers again */
    let hung = /** @type {AbortController | null} */ (null);
    win.on('responsive', () => { hung?.abort(); hung = null; });
    win.on('unresponsive', async () => {
        if (hung || ctx.quitting || win.isDestroyed()) return;
        const mine = hung = new AbortController();
        const { response } = await dialog.showMessageBox(win, {
            type: 'warning', title: 'Ybtianke', buttons: [T().wait, T().loadAgain], defaultId: 0, cancelId: 0, noLink: true,
            message: T().windowHangs, detail: T().windowHangsBody, signal: mine.signal
        }).catch(() => ({ response: 0 }));
        if (hung === mine) hung = null;
        if (response !== 1 || mine.signal.aborted || win.isDestroyed()) return;
        ended = true;
        wc.forcefullyCrashRenderer(); // (its end loads the page again)
    });
    load();
}

module.exports = { keepPage, QUIET, FEW_MS };
