// @ts-check
'use strict';

// Reviewing one upload inside the app (review.open, review.lock, review.decide): the website's own review page as data, its lock
// and its decision, on both desks: /reviewer (the project's reviewers and admins) and /team/review (team leaders and team
// reviewers). The window names a desk and a shot, never an address: every address is built here. Who may decide what is the
// website's rule; its answers are passed on in its own words.
// The site holds a shot for whoever opened it until 20 minutes pass without a sign of life. The app lets go sooner: when the
// screen is left, at sign-out, when the window is closed, and before the app quits.
// Kept apart from Electron so it can be tested with a stub API (test/review-fixes.test.js).

const { ApiError } = require('../net/api');
const { validId } = require('../shared/rules');
const { need, said } = require('../shared/helpers');
const { whoMade } = require('./reviewlist');

const DESKS = { reviewer: '/reviewer', team: '/team/review' };
const MAX_NOTE = 2000;
const MAX_MARKS = 12;
const MAX_MARK_NOTE = 300;
// a marked picture as the site takes it: at most 4 MB, and a whole decision of 16 MB (text here: base64 is a third longer)
const MAX_PICTURE = Math.ceil(4 * 1024 * 1024 / 3) * 4 + 100;
const MAX_PICTURES = 15 * 1024 * 1024;
/** A JPEG or PNG as a data URL, by its first bytes too */
const PICTURE = /^data:image\/(?:jpeg;base64,\/9j\/|png;base64,iVBORw0KGgo)[A-Za-z0-9+/]+={0,2}$/;
/** A problem type as the site names it (redline, camera …) */
const REASON = /^[a-z][a-z0-9-]{0,39}$/;
const STAMP = /^[A-Za-z0-9]{1,100}$/;
/** The next shot's address on the site: a general task's (/work/review/…) is not one the app can open */
const NEXT = /^\/(reviewer|team\/review)\/tasks\/([^/?#]+)/;

const text = (v, n = 300) => (typeof v === 'string' ? v.slice(0, n) : '');
const num = (v) => (Number.isFinite(v) ? v : 0);
const list = (v) => (Array.isArray(v) ? v : []);
const lines = (v) => list(v).filter((x) => typeof x === 'string' && x.trim()).map((x) => x.slice(0, 2000));
/** A note as the site cut it: words, and times that jump the video */
const parts = (v) => list(v).map((x) => ({ text: text(x && x.text, 4000), ...(x && Number.isFinite(x.sec) ? { sec: x.sec } : {}) }));
const marksOf = (v) => list(v).filter((m) => m && validId(m.id)).map((m) => ({ id: m.id, t: num(m.t), note: text(m.note) }));

const baseOf = (desk, taskId) => {
    need(typeof desk === 'string' && Object.hasOwn(DESKS, desk) && validId(taskId));
    return `${DESKS[desk]}/tasks/${encodeURIComponent(taskId)}`;
};

function nextOf(url) {
    const m = NEXT.exec(String(url || ''));
    if (!m) return null;
    let taskId = '';
    try { taskId = decodeURIComponent(m[2]); } catch (_) { return null; }
    return validId(taskId) ? { desk: m[1] === 'reviewer' ? 'reviewer' : 'team', taskId } : null;
}

/** The site's page data, as the window's screen needs it (frontend/src/features/review/types.ts) */
function shotOf(p, desk, taskId, base) {
    const r = p.review && typeof p.review === 'object' ? p.review : null;
    const a = p.appeal && typeof p.appeal === 'object' ? p.appeal : null;
    const h = p.history && typeof p.history === 'object' ? p.history : {};
    const s = p.scores && typeof p.scores === 'object' ? p.scores : {};
    return {
        desk, taskId, website: base, url: `${base}/package`,
        shot: text(p.shot), code: text(p.code, 100), project: text(p.project), worker: whoMade(text(p.worker)), fixedBy: text(p.fixedBy),
        revision: num(p.revision), at: text(p.at, 40), test: Boolean(p.test), fps: num(p.fps),
        submission: p.submission, stamp: text(p.stamp, 100),
        compare: p.hasCompare ? `${base}/compare?s=${encodeURIComponent(p.submission)}` : '',
        source: p.hasSource ? `${base}/source` : '',
        marksUrl: `${base}/marks`,
        lock: Boolean(p.lock), canLock: Boolean(p.canLock), canTake: Boolean(p.canTake),
        locked: Boolean(p.locked), viewOnly: Boolean(p.viewOnly), own: Boolean(p.own), overruled: Boolean(p.overruled),
        canFix: Boolean(p.canFix), paid: Boolean(p.paid), notAttempt: Boolean(p.notAttempt), thirdReturn: Boolean(p.thirdReturn), returns: num(p.returns),
        checks: { warnings: lines(p.checks && p.checks.warnings), unverified: lines(p.checks && p.checks.unverified) },
        // the site's own check and Studio's on the tasker's PC; differ: they do not say the same
        scores: {
            differ: Boolean(s.differ),
            site: s.site && Number.isFinite(s.site.score) ? s.site.score : null,
            studio: s.studio && Number.isFinite(s.studio.score) ? s.studio.score : null,
            unchecked: Boolean(s.studio && s.studio.unchecked)
        },
        review: r ? {
            status: text(r.status, 30), by: text(r.by), at: text(r.at, 40), clientRepair: Boolean(r.clientRepair),
            note: text(r.note, MAX_NOTE), types: text(r.types), parts: parts(r.parts), marks: marksOf(r.marks)
        } : null,
        appeal: a ? { at: text(a.at, 40), reason: parts(a.reason), firstIsMe: Boolean(a.firstIsMe), firstReasons: text(a.firstReasons), firstNote: parts(a.firstNote) } : null,
        // null: a second check, which keeps the first decision's problem types
        reasons: p.reasons && typeof p.reasons === 'object' ? {
            list: list(p.reasons.list).filter((x) => x && REASON.test(String(x.key))).map((x) => ({ key: String(x.key), text: text(x.text, 100) || String(x.key) })),
            picked: list(p.reasons.picked).filter((k) => REASON.test(String(k))).map(String)
        } : null,
        clientNotes: lines(p.clientNotes),
        history: { assignedAt: text(h.assignedAt, 40), marksUrl: `${base}/marks`, revisions: list(h.revisions) },
        next: nextOf(p.nextUrl), left: num(p.pendingLeft)
    };
}

/** A refusal the site worded (in the person's language already): shown as it is, not as "something changed" */
function inSiteWords(e) {
    if (e instanceof ApiError && Number(e.status) >= 400 && Number(e.status) < 500 && e.status !== 401 && !e.zh
        && e.data && typeof e.data.error === 'string' && e.message !== e.code) {
        e.zh = e.message;
        e.en = e.message;
    }
    return e;
}

/** What the window sends with a decision, checked: → the site's form of it */
function decisionOf(input) {
    const b = input && typeof input === 'object' ? input : {};
    need(b.status === 'approved' || b.status === 'rejected');
    need(b.note === undefined || typeof b.note === 'string');
    const note = String(b.note || '').trim();
    need(note.length <= MAX_NOTE);
    const reasons = b.reasons === undefined ? [] : b.reasons;
    need(Array.isArray(reasons) && reasons.length <= 30 && reasons.every((k) => typeof k === 'string' && REASON.test(k)));
    need(validId(b.submission) && typeof b.stamp === 'string' && STAMP.test(b.stamp));
    const marks = b.marks === undefined ? [] : b.marks;
    need(Array.isArray(marks) && marks.length <= MAX_MARKS);
    let size = 0;
    for (const m of marks) {
        need(m && typeof m === 'object' && typeof m.image === 'string');
        size += m.image.length;
        if (m.image.length > MAX_PICTURE || size > MAX_PICTURES) {
            throw said(413, 'marks-too-big', '标记图加起来太大了。请删掉一两张再试。', 'The marked pictures are too large together. Remove one or two, then try again.');
        }
        need(PICTURE.test(m.image) && Number.isFinite(m.t) && m.t >= 0 && m.t < 86_400);
        need(m.note === undefined || (typeof m.note === 'string' && m.note.length <= MAX_MARK_NOTE));
    }
    const back = b.status === 'rejected';
    return {
        status: b.status, note, reasons: back ? [...new Set(reasons)] : [], submission: b.submission, reviewStamp: b.stamp,
        marks: marks.map((m) => ({ image: m.image, t: Math.round(m.t * 100) / 100, note: String(m.note || '').trim() })),
        notAttempt: back && b.notAttempt === true
    };
}

/**
 * api: backend/net/api.js; window(): the app's window (null: none); app: Electron's; leaveMs: how long signing out and quitting
 * wait for the shot to be let go
 * @param {{ api: any, window?: () => any, app?: any, leaveMs?: number }} options
 */
function createReviewDesk({ api, window = () => null, app = null, leaveMs = 2000 }) {
    // the shot the site holds for this person because of this app ('' : none), and its calls one after another: letting go must
    // never overtake a hold that is still on its way, or the shot stays taken after the screen is left
    let held = '';
    let last = Promise.resolve();
    const inTurn = (work) => {
        const run = last.then(work);
        last = run.then(() => {}, () => {});
        return run;
    };

    const letGo = async (base = '') => {
        if (!held || (base && base !== held)) return;
        const was = held;
        held = '';
        // no answer: the site lets go by itself after 20 minutes
        try { await api.post(`${was}/lock`, { release: true }, { timeoutMs: 8000 }); } catch (_) { /* as above */ }
    };
    /** Let go of the shot being reviewed, if any (signing out and quitting wait for this, but never long) */
    function leave() {
        let timer;
        const late = new Promise((done) => { timer = setTimeout(done, leaveMs); });
        return Promise.race([inTurn(() => letGo()), late]).finally(() => clearTimeout(timer));
    }

    /** Hidden to the tray, or gone: nobody looks at the shot there */
    const away = () => { const win = window(); return Boolean(win && (win.isDestroyed() || !win.isVisible())); };
    let watched = null;
    function watch() {
        const win = window();
        if (!win || win === watched) return;
        if (!watched) app?.on('will-quit', atQuit);
        watched = win;
        const gone = () => { void leave(); };
        win.on('hide', gone);
        win.webContents.on('render-process-gone', gone);
        win.webContents.on('did-start-navigation', (d) => { if (d && d.isMainFrame && !d.isSameDocument) gone(); });
    }
    /** Quitting with a shot open: the windows are closed already, and the app ends a moment later (once: never held up twice) */
    let ending = false;
    function atQuit(e) {
        if (!held || ending) return;
        ending = true;
        e.preventDefault();
        void leave().then(() => app.quit());
    }

    /** One upload with everything the screen shows; 404 'gone' in plain words when it is not on this desk any more */
    async function open(desk, taskId) {
        const base = baseOf(desk, taskId);
        let page = null;
        try {
            page = await api.page(base);
        } catch (e) {
            if (!(e instanceof ApiError) || e.status !== 404) throw e;
        }
        const p = page && page.props;
        if (!p || !validId(p.submission)) {
            throw said(404, 'gone', '这个镜头已经不在这里等待检视：可能被移走、收回或删除了。', 'This shot is no longer here for review. It may have been moved, withdrawn or removed.');
        }
        return shotOf(p, desk, taskId, base);
    }

    /**
     * Hold the shot (also: say that the person is still there) → { mine, by, away? }; by: who else is reviewing it.
     * { take: true } takes it over from them; { release: true } lets it go. 409: a newer version is up; 404: it left the desk
     */
    async function lock(desk, taskId, input) {
        const base = baseOf(desk, taskId);
        const q = input && typeof input === 'object' ? input : {};
        if (q.release === true) {
            await inTurn(() => letGo(base));
            return { mine: false, by: '' };
        }
        need(validId(q.submission));
        return inTurn(async () => {
            if (away()) return { mine: false, by: '', away: true };
            watch();
            if (held && held !== base) await letGo();
            // before the answer: one that gets lost may have taken it all the same
            held = base;
            const r = await api.post(`${base}/lock`, { submission: q.submission, ...(q.take === true ? { take: true } : {}) }, { timeoutMs: 15_000 });
            const mine = Boolean(r && r.mine);
            if (!mine && held === base) held = '';
            return { mine, by: mine ? '' : text(r && r.by, 100) };
        });
    }

    /** Approve or return → { message } in the site's words. The site lets go of the shot with it */
    async function decide(desk, taskId, input) {
        const base = baseOf(desk, taskId);
        const body = decisionOf(input);
        return inTurn(async () => {
            let r;
            try {
                r = await api.post(`${base}/decision`, body, { timeoutMs: 120_000 });
            } catch (e) {
                if (e instanceof ApiError && e.status === 0 && e.code === 'network') {
                    e.zh = '网络中断，结论可能没有保存。请再试一次。';
                    e.en = 'The connection broke, so your decision may not be saved. Please try again.';
                }
                throw inSiteWords(e);
            }
            if (held === base) held = '';
            return { message: text(r && r.message, 500) };
        });
    }

    return { open, lock, decide, leave };
}

module.exports = { createReviewDesk };
