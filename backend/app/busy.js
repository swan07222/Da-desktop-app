// @ts-check
'use strict';

// What is going on that closing the app would break, by name, so every screen can say what an update waits for:
// 'studio' (Blender, or the window of Ybtianke Studio), 'call', 'transfer' (a download, an upload or a copy to or from a stick), 'sending' (a message or
// a file on its way). No Electron here, so it can be tested.

/** In the order they are said: what the person has to end by hand first */
const REASONS = ['studio', 'call', 'transfer', 'sending'];
/** Something held longer than this was forgotten: it must not keep updates away for good */
const HOLD_MS = 10 * 60e3;

/** asks: one () => boolean for each reason */
function createBusy(asks, { clock = Date.now } = {}) {
    /** What said "wait for me" (hold) and has not ended */
    const held = new Map();
    /** Work that is running (during): it ends by itself, however long it takes */
    const running = new Map();
    const holds = (why) => running.has(why) || [...held.values()].some((h) => h.why === why && clock() - h.at < HOLD_MS);
    return {
        /** The first thing going on, '' when nothing is */
        reason: () => REASONS.find((why) => holds(why) || Boolean(asks[why] && asks[why]())) || '',
        /**
         * Something began that must not be cut off and that nothing else here can see (a message being tried again, say): an
         * update and "Quit" wait for it. → call the answer when it is over
         */
        hold(why = 'sending') {
            const key = Symbol(why);
            held.set(key, { why, at: clock() });
            return () => { held.delete(key); };
        },
        /**
         * The same for one piece of work, from its start until it is done or fails, with no limit: a copy to a slow stick can take hours
         * @template T
         * @param {string} why
         * @param {() => Promise<T>} work
         */
        async during(why, work) {
            running.set(why, (running.get(why) || 0) + 1);
            try { return await work(); } finally {
                const left = running.get(why) - 1;
                if (left) running.set(why, left); else running.delete(why);
            }
        },
        /** Is such work running now? */
        doing: (why) => running.has(why)
    };
}

module.exports = { createBusy, REASONS, HOLD_MS };
