// @ts-check
'use strict';

const { pct } = require('../shared/shots');
const { failed } = require('../shared/helpers');
const { isStopped } = require('./files');

/**
 * A download as a transfer the window shows (progress, Stop; an update waits for it): a review's files, a Studio update.
 * work(signal, onProgress) → the file; extra: what the window is told it is; signal: the caller's own stop
 */
/** @param {Function} transferStart @param {string} name @param {(signal: AbortSignal, onProgress: (received: number, total: number) => void) => Promise<string>} work
 *  @param {Record<string, unknown>} extra @param {AbortSignal} [signal] */
async function trackTransfer(transferStart, name, work, extra, signal) {
    const t = transferStart('down', name, extra);
    try {
        await t.turn();
        const file = await work(signal ? AbortSignal.any([t.signal, signal]) : t.signal, (received, total) => t.update({ received, total, pct: pct(received, total), state: 'running' }));
        t.update({ state: 'done', pct: 100, path: file });
        return file;
    } catch (err) {
        t.update({ state: isStopped(err) ? 'stopped' : 'failed', ...failed(err) });
        throw err;
    } finally {
        t.done();
    }
}

module.exports = { trackTransfer };
