// @ts-check
'use strict';

// The window asks: transfer.* (the downloads and uploads list)

const { validId } = require('../shared/rules');
const { NAME_RE } = require('../shared/shots');

module.exports = (ctx) => {
    const { transferList, forgetPending, need } = ctx;
    return {
        'transfer.history': (clear = false) => {
            if (clear === true) ctx.transferHistory.clear(transferList);
            return ctx.transferHistory.list(transferList);
        },
        'transfer.recover': async (id) => {
            const row = ctx.transferHistory.list(transferList).find(x => x.id === id);
            need(row && row.state === 'interrupted' && validId(row.taskId));
            if (row.kind === 'down') return ctx.toStudio(row.taskId, row.name, '', { open: false });
            const group = ctx.org();
            // (a question about it comes back as { ask }: the window goes on with work.fromStudio or work.upload)
            if (row.pkg && NAME_RE.test(row.pkg)) return { ...await ctx.uploadFromStudio(group, row.taskId, row.pkg), taskId: row.taskId, pkg: row.pkg };
            // A picked file needs a new user selection. Never trust a path from settings.
            return { ...await ctx.uploadByHand(group, row.taskId), taskId: row.taskId };
        },
        'transfer.pause': (id, paused) => {
            need(typeof id === 'string' && typeof paused === 'boolean');
            return ctx.pauseTransfer(id, paused);
        },
        'transfer.limit': (value) => {
            need(Number.isInteger(value) && value >= 1 && value <= 4);
            ctx.settings.set('transferLimit', value);
            return transferList.setLimit(value);
        },
        'transfer.list': () => transferList.list(),
        'transfer.cancel': (id) => {
            const t = transferList.get(id);
            if (t && t.info.pendingKey) forgetPending(t.info.pendingKey);
            return transferList.cancel(id);
        },
        /** Take ended transfers off the list: this one, or all of them */
        'transfer.clear': (id) => transferList.clear(typeof id === 'string' ? id : ''),
        /** Try a failed transfer again, started afresh the same way (an upload's checks run again): { id } of the new one, or null */
        'transfer.retry': (id) => {
            need(typeof id === 'string' && /^[0-9a-f]{12}$/.test(id));
            return transferList.retry(id);
        }
    };
};
