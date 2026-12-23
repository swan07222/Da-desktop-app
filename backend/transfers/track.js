// @ts-check
'use strict';

const { pct } = require('../shared/shots');
const { failed } = require('../shared/helpers');
const { Stopped } = require('./files');

/**
 * A download as a transfer the window shows (progress, Stop; an update waits for it): a review's files.
 * work(signal, onProgress) → the file; signal: the caller's own stop
 */
async function trackTransfer(transferStart, name, work, signal) {
    const t = transferStart('down', name, { review: true });
    try {
        await t.turn();
        const file = await work(signal ? AbortSignal.any([t.signal, signal]) : t.signal, (received, total) => t.update({ received, total, pct: pct(received, total), state: 'running' }));
        t.update({ state: 'done', pct: 100, path: file });
        return file;
    } catch (err) {
        t.update({ state: err instanceof Stopped || (err && err.stopped) ? 'stopped' : 'failed', ...failed(err) });
        throw err;
    } finally {
        t.done();
    }
}

module.exports = { trackTransfer };
