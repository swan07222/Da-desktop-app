// @ts-check
'use strict';

// What is going on that closing the app would break, by name, so every screen can say what an update waits for:
// 'studio' (Blender, or the window of Ybtianke Studio), 'call', 'transfer' (a download or an upload), 'sending' (a message or
// a file on its way). No Electron here, so it can be tested.

/** In the order they are said: what the person has to end by hand first */
const REASONS = ['studio', 'call', 'transfer', 'sending'];
/** Something held longer than this was forgotten: it must not keep updates away for good */
const HOLD_MS = 10 * 60e3;

/** asks: one () => boolean for each reason */
function createBusy(asks, { clock = Date.now } = {}) {
    /** What said "wait for me" (hold) and has not ended */
    const held = new Map();
    const holds = (why) => [...held.values()].some((h) => h.why === why && clock() - h.at < HOLD_MS);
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
        }
    };
}

module.exports = { createBusy, REASONS, HOLD_MS };
