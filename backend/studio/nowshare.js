'use strict';

// The tasker's live task situation, shared with their team leader and the admins while they are signed in (MERGE.md "Live
// status"): Studio writes app/settings/now.json; this sends POST /api/v1/app/now
//   { taskId, code, step, checking, score, outcome, active, studioOpen }   (score only once a check has given one: the site takes no null there)
// when it changes and at most once a minute (also once a minute while the tasker is working, so the site keeps showing it),
// and { studioOpen: false } when Studio closes. The shot's task comes from jobs/<package>/work/site.json; a local shot (from a
// USB stick) is sent without its name. Nothing is sent while signed out. A 404 (the site has no such route yet) is ignored.
// Kept apart from Electron so it can be tested with a stub clock and post.

const EVERY_MS = 60_000;

/**
 * What is sent for a now.json (null: Studio is not open)
 * @returns {Record<string, any>}
 */
function bodyOf(now, site, studioOpen) {
    if (!studioOpen) return { studioOpen: false };
    const n = now || {};
    return {
        taskId: site && typeof site.taskId === 'string' ? site.taskId : null,
        code: site && typeof site.code === 'string' && site.code ? site.code : null,
        step: n.step || 'choose',
        checking: n.checking === true,
        ...(n.check && typeof n.check.score === 'number' ? { score: n.check.score } : {}),
        outcome: n.check && typeof n.check.outcome === 'string' ? n.check.outcome : null,
        active: n.active === true,
        studioOpen: true
    };
}

const sameBody = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * post(body): the API call (rejects with { status }); siteOf(package) → site.json or null; signedIn() → boolean;
 * onSent(body): what the site has now (the window shows it); clock / setTimer / clearTimer for tests
 */
function createNowShare({ post, siteOf, signedIn, onSent = (_status) => {}, clock = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, every = EVERY_MS }) {
    let now = null;
    let open = false;
    let sent = null;
    let sentAt = -Infinity;
    let timer = null;
    let busy = false;
    let missing = false;

    const current = () => bodyOf(now, now && now.package ? siteOf(now.package) : null, open);

    function schedule() {
        if (timer || !signedIn()) return;
        const body = current();
        const changed = !sameBody(body, sent);
        // a heartbeat while working; nothing more while idle or closed (the site lets it go after 5 minutes)
        const beat = body.studioOpen && body.active;
        if (!changed && !beat) return;
        const wait = Math.max(0, sentAt + every - clock());
        timer = setTimer(() => { timer = null; void flush(); }, wait);
    }

    async function flush() {
        if (busy || !signedIn()) return;
        const body = current();
        if (sameBody(body, sent) && !(body.studioOpen && body.active)) return;
        busy = true;
        sentAt = clock();
        try {
            await post(body);
            missing = false;
            sent = body;
            onSent(body);
        } catch (err) {
            // 404: the site does not take it yet (quietly); offline or refused: tried again with the next change or beat
            if (err && err.status === 404) { missing = true; sent = body; }
        } finally {
            busy = false;
        }
        schedule();
    }

    return {
        /** A new now.json (null when it is gone or unreadable) */
        update(value) { now = value; schedule(); },
        /** Studio started or closed */
        studio(isOpen) { open = Boolean(isOpen); schedule(); },
        /** Signed in: start from scratch; signed out: stop (nothing more is sent) */
        reset() { clearTimer(timer); timer = null; sent = null; sentAt = -Infinity; missing = false; schedule(); },
        stop() { clearTimer(timer); timer = null; },
        /** What the team leader can see now (the last thing the site took), and whether the site takes it at all */
        shared: () => ({ body: sent, missing, pending: current() }),
        current
    };
}

module.exports = { createNowShare, bodyOf, EVERY_MS };
