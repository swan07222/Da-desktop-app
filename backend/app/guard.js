'use strict';

// The IPC gate of the window's calls (backend/index.js): only the app's own window, on its own pages, is answered; and the
// answer shape of a call that failed. No Electron here, so both can be tested.

const { ApiError } = require('../net/api');
const { PieceError } = require('../transfers/pieces');
const { hintOf } = require('../shared/hints');

/** Is this call from the app's window and its own page (app://m3d/), not a frame or another web contents? */
function fromAppWindow(e, win) {
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return false;
    if (!e || e.sender !== win.webContents) return false;
    const frame = e.senderFrame;
    if (!frame || !String(frame.url || '').startsWith('app://m3d/')) return false;
    // a sub-frame of the window (an iframe) never speaks for it
    if (frame.parent) return false;
    return true;
}

const FORBIDDEN = { ok: false, error: { status: 403, code: 'forbidden', message: 'forbidden' } };

/** The window's answer for an error: { ok: false, error: { status, code, message, … } } */
function errorAnswer(err) {
    const status = err instanceof ApiError || err instanceof PieceError ? err.status : 500;
    const code = err instanceof ApiError ? err.code : 'error';
    const words = err && typeof err.zh === 'string' && typeof err.en === 'string' ? { zh: err.zh, en: err.en } : {};
    return {
        ok: false,
        error: {
            status, code, message: String((err && err.message) || 'error').slice(0, 1000), retryAfter: err && err.retryAfter, ...words, hint: hintOf(err),
            // (a password is chosen in the app's own step, never in the browser)
            ...(err && err.data && typeof err.data.page === 'string' && code !== 'password-needed' ? { page: err.data.page } : {}),
            // refused until a project's guide is read: which one
            ...(err && err.data && typeof err.data.guide === 'string' ? { guide: err.data.guide } : {})
        }
    };
}

/**
 * The handler of one channel, as ipcMain.handle takes it: the gate, then fn; window(): the app's window; onError(name, err,
 * answer): to set the offline banner and report
 */
function guarded(name, fn, window, onError = (_name, _err, _answer) => {}) {
    return async (e, ...args) => {
        if (!fromAppWindow(e, window())) return FORBIDDEN;
        try {
            const value = await fn(...args);
            return { ok: true, value: value === undefined ? null : value };
        } catch (err) {
            const answer = errorAnswer(err);
            try { onError(name, err, answer); } catch (_) { /* only a signal */ }
            return answer;
        }
    };
}

module.exports = { fromAppWindow, errorAnswer, guarded, FORBIDDEN };
