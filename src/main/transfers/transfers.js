'use strict';

// Downloads and uploads as the window sees them ('transfer' events): at most two move at once (the rest wait their turn,
// state 'queued'; a waiting upload goes before waiting downloads, so handing in work is not held up behind big downloads),
// each with its progress, speed (bytes a second, smoothed) and time left, and the PC is kept awake while any
// of them runs. Kept apart from Electron so it can be tested with a stub clock.

const crypto = require('crypto');

const MAX_RUNNING = 2;
const ACTIVE = new Set(['queued', 'running', 'retry']);
/** Only these can be tried again (a stopped one was stopped by the person, a finished one is there) */
const FAILED = new Set(['failed', 'error']);

/**
 * send(info): tell the window; onBusy(busy): something runs (keep the PC awake) or nothing does; clock: for tests
 */
function createTransfers({ send = () => {}, onBusy = () => {}, onChange = () => {}, clock = Date.now, max = MAX_RUNNING } = {}) {
    const all = new Map(); // id → { info, ctrl, rate }
    const waiting = []; // { kind, go } of transfers waiting for a turn, in the order they came
    let running = 0;
    let busy = false;

    function lookBusy() {
        const now = [...all.values()].some((t) => ACTIVE.has(t.info.state));
        if (now !== busy) { busy = now; onBusy(now); }
    }

    function update(id, patch) {
        const t = all.get(id);
        if (!t) return;
        if (typeof patch.received === 'number' && t.info.state !== 'queued') {
            const at = clock();
            if (t.rate.at && at > t.rate.at && patch.received >= t.rate.got) {
                const now = ((patch.received - t.rate.got) * 1000) / (at - t.rate.at);
                // smoothed, so the number does not jump about
                t.rate.speed = t.rate.speed ? t.rate.speed * 0.7 + now * 0.3 : now;
            }
            if (!t.rate.at || at - t.rate.at >= 500 || patch.received < t.rate.got) { t.rate.at = at; t.rate.got = patch.received; }
            const total = patch.total || t.info.total || 0;
            patch.speed = Math.round(t.rate.speed || 0);
            patch.secondsLeft = t.rate.speed > 0 && total > patch.received ? Math.ceil((total - patch.received) / t.rate.speed) : null;
        }
        Object.assign(t.info, patch);
        if (!ACTIVE.has(t.info.state)) { t.info.speed = 0; t.info.secondsLeft = null; }
        send({ ...t.info });
        lookBusy();
        onChange();
    }

    /**
     * A new transfer: { id, info, signal, update, turn, done } — turn() waits until fewer than two run; done() frees the place.
     * again(): starts the same transfer afresh (the way it was started, its checks included) and answers { id } of the new
     * one; kept here only, never sent to the window (the window sees canRetry)
     */
    function start(kind, name, extra = {}, { again = null } = {}) {
        const id = crypto.randomBytes(6).toString('hex');
        const info = { id, kind, name, pct: 0, received: 0, total: 0, speed: 0, secondsLeft: null, state: 'queued', text: '', at: clock(), ...extra, canRetry: typeof again === 'function' };
        const ctrl = new AbortController();
        const t = { info, ctrl, rate: { at: 0, got: 0, speed: 0 }, holds: false, again: typeof again === 'function' ? again : null, retrying: false };
        all.set(id, t);
        send({ ...info });
        lookBusy();
        const out = {
            id, info, signal: ctrl.signal,
            update: (patch) => update(id, patch),
            /** Wait for a place (at most two run at once); rejects when stopped while waiting */
            turn: () => new Promise((resolve, reject) => {
                const go = () => {
                    if (ctrl.signal.aborted) return reject(Object.assign(new Error('stopped'), { stopped: true }));
                    running++;
                    t.holds = true;
                    update(id, { state: 'running' });
                    resolve();
                };
                if (running < max) go();
                else {
                    waiting.push({ kind, go });
                    ctrl.signal.addEventListener('abort', () => {
                        const i = waiting.findIndex((w) => w.go === go);
                        if (i >= 0) { waiting.splice(i, 1); reject(Object.assign(new Error('stopped'), { stopped: true })); }
                    }, { once: true });
                }
            }),
            /** The transfer ended (done, failed or stopped): the next one waiting starts */
            done: () => {
                if (!t.holds) return;
                t.holds = false;
                running--;
                // the first waiting upload, else the first waiting download (one running is never stopped for it)
                const up = waiting.findIndex((w) => w.kind === 'up');
                const next = waiting.splice(up >= 0 ? up : 0, 1)[0];
                if (next) next.go();
            }
        };
        return out;
    }

    return {
        start,
        get: (id) => all.get(String(id)),
        list: () => [...all.values()].map((t) => ({ ...t.info })),
        cancel(id) { const t = all.get(String(id)); if (t) t.ctrl.abort(); return Boolean(t); },
        cancelAll() { for (const t of all.values()) t.ctrl.abort(); },
        /**
         * Try a failed transfer again: started afresh the way it was first started (waiting its turn like any other), and
         * the failed one taken off the list once the new one is on its way. Answers { id } of the new one, or null when
         * this one cannot be tried again (not failed, not known, no way to start it again, or already being tried again).
         * A check that says no this time (again() throws) leaves the failed one as it was
         */
        async retry(id) {
            const t = all.get(String(id));
            if (!t || !t.again || t.retrying || !FAILED.has(t.info.state)) return null;
            t.retrying = true;
            try {
                const out = await t.again();
                all.delete(String(id));
                onChange();
                return out;
            } finally { t.retrying = false; }
        },
        clear() {
            for (const [id, t] of all) if (!ACTIVE.has(t.info.state)) all.delete(id);
            return true;
        },
        /** Anything queued or moving (an update waits; quitting asks) */
        busy: () => [...all.values()].some((t) => ACTIVE.has(t.info.state)),
        values: () => all.values(),
        running: () => running
    };
}

module.exports = { createTransfers, MAX_RUNNING };
