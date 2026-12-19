// @ts-check
'use strict';

// The window asks: transfer.* (the downloads and uploads list)

module.exports = (ctx) => {
    const { transferList, forgetPending, need } = ctx;
    return {
        'transfer.list': () => transferList.list(),
        'transfer.cancel': (id) => {
            const t = transferList.get(id);
            if (t && t.info.pendingKey) forgetPending(t.info.pendingKey);
            return transferList.cancel(id);
        },
        'transfer.clear': () => transferList.clear(),
        /** Try a failed transfer again, started afresh the same way (an upload's checks run again): { id } of the new one, or null */
        'transfer.retry': (id) => {
            need(typeof id === 'string' && /^[0-9a-f]{12}$/.test(id));
            return transferList.retry(id);
        }
    };
};
