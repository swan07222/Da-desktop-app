'use strict';

// Reviewing an upload inside the app: the main process's part (backend/team/decide.js, reviewlist.js, the media addresses) against
// a stub site, and the window's (frontend/src/features/review): who may decide what, what is written and kept, the hold on the
// shot, the next shot, and what the list and the decision show.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createElement } = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { ApiError } = require('../backend/net/api');
const { createReviewDesk } = require('../backend/team/decide');
const { reviewList } = require('../backend/team/reviewlist');
const { sitePath } = require('../backend/shared/rules');
const { load, win, hooks, wait } = require('./window-kit');

/** The site's page of one upload (website backend/src/app/pages/reviewer-task.js) */
const PAGE = {
    team: false, base: '/elsewhere', id: 't1', shot: 'Film · SH030', code: 'SH030', submission: 's1', stamp: 'ab12', fps: 24, file: 'a.zip', worker: 'Tom', org: 'G', revision: 2,
    fixedBy: '', at: '2026-12-01T00:00:00Z', test: false, project: 'Film', sec: 3, hasCompare: true, hasSource: true, packageUrl: 'https://evil.test/x',
    scores: { site: { score: 4.5 }, studio: { score: 3.1 }, differ: true }, queueUrl: '/reviewer', nextUrl: '/reviewer/tasks/t2?queue=pending', pendingLeft: 3,
    lock: true, canLock: true, canTake: false, locked: false, viewOnly: false, own: false, overruled: false, canFix: false, paid: false, notAttempt: false, returns: 1, repairUrl: '', thirdReturn: false,
    checks: { warnings: ['2 frames short'], unverified: [] }, review: null, appeal: null,
    reasons: { list: [{ key: 'redline', text: 'Red line' }, { key: 'camera', text: 'Camera' }, { key: '<b>', text: 'x' }], picked: [] }, clientNotes: [], history: { assignedAt: '', revisions: [], marksUrl: '/elsewhere' }
};
const JPEG = `data:image/jpeg;base64,/9j/${'A'.repeat(40)}`;
/** A decision as the window sends it */
const RETURN = { status: 'rejected', note: ' 00:01.02 the arm ', reasons: ['camera', 'camera'], submission: 's1', stamp: 'ab12', notAttempt: true, marks: [{ image: JPEG, t: 1.0249, note: ' arm ' }] };

/** The review desk with a stub site. asked: what the site was asked, in order; answer(what, body): what it says to a lock or a decision */
function desk({ page = { props: PAGE }, answer = () => ({ ok: true, mine: true, by: '' }), ...o } = {}) {
    const asked = [];
    const sent = [];
    const give = async (x) => { const r = await x; if (r instanceof Error) throw r; return r; };
    const api = {
        page: (p) => { asked.push(`page ${p}`); return give(page); },
        post: (p, body) => {
            const [, id, what] = /\/tasks\/([^/]+)\/(\w+)$/.exec(p);
            const name = `${what === 'decision' ? 'decide' : body.release ? 'let go' : body.take ? 'take' : 'hold'} ${id}`;
            asked.push(name);
            sent.push({ path: p, body });
            return give(answer(name, body));
        }
    };
    return { asked, sent, api, ...createReviewDesk({ api, ...o }) };
}
/** Electron's window and app, as far as the desk listens to them */
function electron() {
    const w = Object.assign(new EventEmitter(), { webContents: new EventEmitter(), shown: true, isDestroyed: () => false, isVisible: () => w.shown });
    return { w, app: Object.assign(new EventEmitter(), { quits: 0, quit() { this.quits += 1; } }) };
}

// ---------- The main process: one upload ----------

test('review.open: the site\'s page as the screen needs it, with every address made here; one that left the desk says so', async () => {
    const d = desk();
    const p = await d.open('reviewer', 't1');
    assert.deepEqual(d.asked, ['page /reviewer/tasks/t1']);
    assert.deepEqual([p.website, p.url, p.compare, p.source, p.marksUrl, p.history.marksUrl],
        ['/reviewer/tasks/t1', '/reviewer/tasks/t1/package', '/reviewer/tasks/t1/compare?s=s1', '/reviewer/tasks/t1/source', '/reviewer/tasks/t1/marks', '/reviewer/tasks/t1/marks']);
    for (const media of [p.compare, p.source, `${p.marksUrl}/m1`]) assert.equal(sitePath('media', media), media, 'the window may show it');
    assert.doesNotMatch(JSON.stringify(p), /elsewhere|evil/);
    assert.deepEqual([p.code, p.submission, p.stamp, p.revision, p.fps, p.lock, p.left], ['SH030', 's1', 'ab12', 2, 24, true, 3]);
    assert.deepEqual(p.scores, { differ: true, site: 4.5, studio: 3.1, unchecked: false });
    assert.deepEqual(p.reasons.list.map((r) => r.key), ['redline', 'camera'], 'only plain keys');
    assert.deepEqual(p.next, { desk: 'reviewer', taskId: 't2' });
    // the team's desk, without a video; the next piece is a general task, which only the website can show
    const team = await desk({ page: { props: { ...PAGE, hasCompare: false, hasSource: false, nextUrl: '/work/review/w9?queue=pending' } } }).open('team', 't1');
    assert.deepEqual([team.website, team.compare, team.source, team.next], ['/team/review/tasks/t1', '', '', null]);

    for (const page of [new ApiError(404, 'moved'), { props: {} }, null]) {
        await assert.rejects(desk({ page }).open('reviewer', 't1'), (e) => e.status === 404 && e.code === 'gone' && Boolean(e.zh && e.en));
    }
    await assert.rejects(desk({ page: new ApiError(0, 'network') }).open('reviewer', 't1'), (e) => e.status === 0 && !e.zh, 'offline is not "gone"');
    const none = desk();
    for (const [where, id] of [['admin', 't1'], ['constructor', 't1'], ['/reviewer', 't1'], [['reviewer'], 't1'], ['reviewer', '../t1'], ['reviewer', 't1/lock'], ['reviewer', '']]) {
        await assert.rejects(none.open(where, id), (e) => e.status === 400, `${where} ${id}`);
        await assert.rejects(none.lock(where, id, { submission: 's1' }), (e) => e.status === 400);
        await assert.rejects(none.decide(where, id, RETURN), (e) => e.status === 400);
    }
    assert.deepEqual(none.asked, [], 'nothing is asked of the site');
});

test('review.lock: one after another, so letting go never overtakes a hold on its way; another shot lets go of the first', async () => {
    let open = 0;
    const d = desk({ answer: async (what) => {
        open += 1;
        await wait(5);
        assert.equal(open, 1, `${what}: the one before it is answered`);
        open -= 1;
        return { ok: true, mine: true, by: '' };
    } });
    const held = d.lock('reviewer', 't1', { submission: 's1' });
    await Promise.all([held, d.lock('reviewer', 't1', { release: true }), d.lock('reviewer', 't2', { submission: 's2' }), d.lock('team', 't3', { submission: 's3', take: true })]);
    assert.deepEqual(await held, { mine: true, by: '' });
    assert.deepEqual(d.asked, ['hold t1', 'let go t1', 'hold t2', 'let go t2', 'take t3']);
    assert.deepEqual(d.sent.map((x) => x.body).slice(-1), [{ submission: 's3', take: true }]);
    assert.equal(d.sent.at(-1).path, '/team/review/tasks/t3/lock');
    // the screen of an earlier shot goes away last: the one that is open now stays held
    await d.lock('reviewer', 't2', { release: true });
    assert.equal(d.asked.length, 5);

    const other = desk({ answer: () => ({ ok: true, mine: false, by: 'Lena' }) });
    assert.deepEqual(await other.lock('reviewer', 't1', { submission: 's1' }), { mine: false, by: 'Lena' });
    await other.lock('reviewer', 't1', { release: true });
    assert.deepEqual(other.asked, ['hold t1'], 'somebody else\'s: nothing to let go');
    // a newer version, or gone: the screen says so; the hold may have been there before
    for (const status of [409, 404]) await assert.rejects(desk({ answer: () => new ApiError(status, 'x') }).lock('reviewer', 't1', { submission: 's1' }), (e) => e.status === status);
    await assert.rejects(desk().lock('reviewer', 't1', {}), (e) => e.status === 400);
});

test('the shot is let go when the window is hidden, loads again or crashes, and nothing takes it while hidden', async () => {
    const { w } = electron();
    const d = desk({ window: () => w });
    const hold = () => d.lock('reviewer', 't1', { submission: 's1' });
    const after = async (event) => { d.asked.length = 0; event(); await wait(); return d.asked; };
    await hold();
    assert.deepEqual(await after(() => w.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })), [], 'another screen of the app');
    assert.deepEqual(await after(() => w.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })), ['let go t1']);
    await hold();
    assert.deepEqual(await after(() => w.webContents.emit('render-process-gone')), ['let go t1']);
    await hold();
    assert.deepEqual(await after(() => { w.shown = false; w.emit('hide'); }), ['let go t1']);
    assert.deepEqual(await hold(), { mine: false, by: '', away: true });
    assert.deepEqual(d.asked, ['let go t1'], 'in the tray nobody looks at it');
    w.shown = true;
    assert.deepEqual(await hold(), { mine: true, by: '' });
});

test('quitting with a shot open lets go of it first, once, and never waits long', { timeout: 5000 }, async () => {
    // silent: what the site does not answer (letting go; a decision sent just before)
    for (const [silent, asked] of [['', ['hold t1', 'let go t1']], ['let go t1', ['hold t1', 'let go t1']], ['decide t1', ['hold t1', 'decide t1']]]) {
        const { w, app } = electron();
        const d = desk({ window: () => w, app, leaveMs: 20, answer: (what) => (what === silent ? new Promise(() => {}) : { ok: true, mine: true, by: '' }) });
        let held = 0;
        const quit = () => app.emit('will-quit', { preventDefault() { held += 1; } });
        await d.lock('reviewer', 't1', { submission: 's1' });
        if (silent === 'decide t1') void d.decide('reviewer', 't1', RETURN);
        quit();
        assert.deepEqual([held, app.quits], [1, 0], 'the app waits');
        await wait(40);
        assert.deepEqual(d.asked, asked);
        assert.equal(app.quits, 1);
        quit();
        assert.equal(held, 1, 'and ends now');
    }
    const { w, app } = electron();
    const d = desk({ window: () => w, app });
    await d.lock('reviewer', 't1', { submission: 's1' });
    await d.lock('reviewer', 't1', { release: true });
    app.emit('will-quit', { preventDefault() { assert.fail('nothing is held'); } });
});

test('signing out lets go of the shot while the sign-in still counts, and goes on without an answer', { timeout: 5000 }, async () => {
    const said = [];
    const ctx = {
        need: () => {}, str: String, transferList: { list: () => [] }, studio: { list: () => ({ shots: [] }) }, signedOut: () => said.push('signed out'),
        api: { post: async (p, body) => { said.push(`${p} ${JSON.stringify(body)}`); return { mine: true }; }, logout: async () => { said.push('logout'); } }
    };
    const h = { ...require('../backend/handlers/team')(ctx), ...require('../backend/handlers/auth')(ctx) };
    await h['review.lock']('reviewer', 't1', { submission: 's1' });
    await h['auth.logout']();
    assert.deepEqual(said, ['/reviewer/tasks/t1/lock {"submission":"s1"}', '/reviewer/tasks/t1/lock {"release":true}', 'logout', 'signed out']);
    const slow = desk({ leaveMs: 10, answer: () => new Promise(() => {}) });
    void slow.lock('reviewer', 't1', { submission: 's1' });
    await slow.leave();
});

test('an update and "Quit" wait for a decision on its way, also for one that is refused', async () => {
    const said = [];
    let answer = async () => ({ message: 'Saved' });
    const ctx = { need: () => {}, hold: (why) => { said.push(why); return () => said.push('over'); }, api: { post: async () => { said.push('sent'); return answer(); } } };
    const h = require('../backend/handlers/team')(ctx);
    assert.deepEqual(await h['review.decide']('reviewer', 't1', RETURN), { message: 'Saved' });
    answer = async () => { throw new ApiError(409, 'error'); };
    await assert.rejects(h['review.decide']('reviewer', 't1', RETURN), (e) => e.status === 409);
    assert.deepEqual(said, ['sending', 'sent', 'over', 'sending', 'sent', 'over']);
});

test('review.decide: the site\'s form of the decision, and its own words back; what makes no sense is not sent', async () => {
    const d = desk({ answer: (what) => (what.startsWith('decide') ? { ok: true, message: 'Returned: SH030', ms: 'x' } : { ok: true, mine: true }) });
    await d.lock('reviewer', 't1', { submission: 's1' });
    assert.deepEqual(await d.decide('reviewer', 't1', RETURN), { message: 'Returned: SH030' });
    assert.equal(d.sent[1].path, '/reviewer/tasks/t1/decision');
    assert.deepEqual(d.sent[1].body, { status: 'rejected', note: '00:01.02 the arm', reasons: ['camera'], submission: 's1', reviewStamp: 'ab12', marks: [{ image: JPEG, t: 1.02, note: 'arm' }], notAttempt: true });
    await d.lock('reviewer', 't1', { release: true });
    assert.deepEqual(d.asked, ['hold t1', 'decide t1'], 'the site let go of it with the decision');
    // an approval carries no problem types and no half pay
    await d.decide('team', 't1', { ...RETURN, status: 'approved' });
    assert.deepEqual([d.sent.at(-1).path, d.sent.at(-1).body.reasons, d.sent.at(-1).body.notAttempt], ['/team/review/tasks/t1/decision', [], false]);

    const none = desk();
    const bad = [{ status: 'clear' }, { note: 5 }, { note: 'x'.repeat(2001) }, { reasons: 'camera' }, { reasons: ['<b>'] }, { reasons: Array(31).fill('a') }, { submission: '../s' }, { stamp: '' }, { stamp: 'a b' },
        { marks: {} }, { marks: Array(13).fill(RETURN.marks[0]) }, ...[
            { image: 'https://evil.test/a.jpg' }, { image: 'data:image/svg+xml;base64,PHN2Zz4=' }, { image: `data:image/jpeg;base64,${'A'.repeat(40)}` }, { image: `${JPEG}"` }, { t: -1 }, { t: Infinity }, { t: '1' }, { note: 'x'.repeat(301) }
        ].map((m) => ({ marks: [{ ...RETURN.marks[0], ...m }] })), { marks: [null] }];
    for (const o of bad) await assert.rejects(none.decide('reviewer', 't1', { ...RETURN, ...o }), (e) => e.status === 400, JSON.stringify(o).slice(0, 80));
    await assert.rejects(none.decide('reviewer', 't1', null), (e) => e.status === 400);
    const big = { ...RETURN.marks[0], image: `data:image/jpeg;base64,/9j/${'A'.repeat(4 * 1024 * 1024)}` };
    await assert.rejects(none.decide('reviewer', 't1', { ...RETURN, marks: Array(4).fill(big) }), (e) => e.code === 'marks-too-big' && Boolean(e.zh && e.en));
    assert.deepEqual(none.asked, []);
});

test('a refused decision says why in the site\'s own words, and a broken connection that it may not be saved', async () => {
    const refused = Object.assign(new ApiError(409, 'error', '结论已被他人更改'), { data: { ok: false, error: '结论已被他人更改' } });
    await assert.rejects(desk({ answer: () => refused }).decide('reviewer', 't1', RETURN), (e) => e.status === 409 && e.zh === '结论已被他人更改' && e.en === e.zh);
    await assert.rejects(desk({ answer: () => new ApiError(0, 'network') }).decide('reviewer', 't1', RETURN), (e) => e.status === 0 && /没有保存/.test(e.zh) && /not be saved/.test(e.en));
    await assert.rejects(desk({ answer: () => new ApiError(500, 'error', 'error') }).decide('reviewer', 't1', RETURN), (e) => e.status === 500 && !e.zh);
});

test('review.list: general tasks with their website page, second checks, and how many more there are', async () => {
    const items = [
        { id: 't1', code: 'SH030', state: 'pending', canReview: true, appeal: true, waitsOther: true },
        { id: 'w9', kind: 'work', href: '/work/review/w9', code: 'POSTER', state: 'pending', zip: false },
        { id: 'w8', kind: 'work', href: 'https://evil.test/', code: 'X', state: 'pending', zip: false }
    ];
    const api = { signedIn: () => true, page: async (p) => ({ props: p.startsWith('/reviewer') ? { items, paged: { total: 40 } } : { items: [{ id: 't5', state: 'pending', busyBy: 'Lena' }], paged: { total: 1 } } }) };
    const r = await reviewList(api);
    assert.equal(r.more, 37);
    assert.deepEqual(r.items.map((x) => [x.taskId, x.website, x.general, x.appeal, x.waitsOther, x.busyBy]), [
        ['t1', '/reviewer/tasks/t1', false, true, true, ''], ['w9', '/work/review/w9', true, false, false, ''], ['w8', '/reviewer', true, false, false, ''], ['t5', '/team/review/tasks/t5', false, false, false, 'Lena']
    ]);
});

test('the app\'s own address shows a review desk\'s videos and marks, and nothing else of it', () => {
    for (const p of ['/reviewer/tasks/t1/compare?s=s1', '/reviewer/tasks/t1/source', '/team/review/tasks/p-1-SH030/marks/0a1b2c']) assert.equal(sitePath('media', p), p);
    for (const p of ['/reviewer/tasks/t1/package', '/reviewer/tasks/t1', '/team/review/tasks/t1/lock', '/reviewer/tasks/../admin/source', '/admin/tasks/t1/source']) assert.equal(sitePath('media', p), '', p);
});

// ---------- The window: the rules ----------

/** An upload as the main process gives it; o: what is different */
const upload = (o = {}) => ({
    desk: 'reviewer', taskId: 't1', website: '/reviewer/tasks/t1', url: '/reviewer/tasks/t1/package', shot: 'Film · SH030', code: 'SH030', project: 'Film', worker: 'Tom', fixedBy: '', revision: 2, at: '', test: false, fps: 24,
    submission: 's1', stamp: 'a1', compare: '/reviewer/tasks/t1/compare?s=s1', source: '', marksUrl: '/reviewer/tasks/t1/marks', lock: true, canLock: true, canTake: false, locked: false, viewOnly: false, own: false, overruled: false,
    canFix: false, paid: false, notAttempt: false, thirdReturn: false, returns: 0, checks: { warnings: [], unverified: [] }, scores: { differ: false, site: 4, studio: 4, unchecked: false }, review: null, appeal: null,
    reasons: { list: [{ key: 'redline', text: 'Red line' }, { key: 'camera', text: 'Camera' }], picked: [] }, clientNotes: [], history: { assignedAt: '', marksUrl: '', revisions: [] }, next: null, left: 0, ...o
});
const decided = (status, o = {}) => ({ status, by: 'Lena', at: '', clientRepair: false, note: 'old note', types: 'Camera', parts: [{ text: 'old note' }], marks: [], ...o });
const APPEAL = { at: '', reason: [{ text: 'not so' }], firstIsMe: false, firstReasons: 'Camera', firstNote: [] };
const MARK = { image: JPEG, t: 1.02, note: 'arm' };

test('who may decide: the reason why not, a decided one only through "Change decision", and an address that names the shot', async () => {
    const r = await load('features/review/rules.ts');
    const why = (o, changing) => r.closedWhy(upload(o), changing);
    assert.equal(why({}), '');
    assert.equal(why({ review: decided('rejected'), appeal: APPEAL }), '', 'a second check is open to others');
    for (const [o, want] of [
        [{ locked: true, review: decided('approved') }, 'locked'], [{ viewOnly: true }, 'viewOnly'], [{ own: true }, 'own'], [{ overruled: true, review: decided('rejected') }, 'overruled'],
        [{ review: decided('rejected'), appeal: { ...APPEAL, firstIsMe: true } }, 'firstIsMe'], [{ review: decided('rejected', { clientRepair: true }) }, 'clientRepair']
    ]) { assert.equal(why(o), want); assert.equal(why(o, true), want, 'and it cannot be changed'); }
    for (const status of ['approved', 'rejected']) { assert.equal(why({ review: decided(status) }), 'decided'); assert.equal(why({ review: decided(status) }, true), ''); }

    assert.deepEqual(r.shotAt(new URL(r.shotHref({ desk: 'team', taskId: 'p-1:SH_030' }), 'http://x').search), { desk: 'team', taskId: 'p-1:SH_030' });
    for (const bad of ['', '?desk=team', '?desk=admin&shot=t1', '?desk=team&shot=..%2Fx']) assert.equal(r.shotAt(bad), null, bad);
});

test('what a return needs, what is asked before approving, and whose pay is halved', async () => {
    const r = await load('features/review/rules.ts');
    const none = { note: ' ', reasons: [], marks: [] };
    assert.deepEqual(r.missing(upload(), none), ['reasons', 'note']);
    assert.deepEqual(r.missing(upload(), { note: 'x', reasons: ['camera'] }), []);
    assert.deepEqual(r.missing(upload({ reasons: null, appeal: APPEAL }), none), ['note'], 'a second check keeps the problem types');
    assert.equal(r.doubts(upload(), none), null);
    assert.deepEqual(r.doubts(upload({ checks: { warnings: ['a', 'b'], unverified: ['c'] } }), { reasons: ['redline', 'camera'], marks: [MARK] }), { redline: true, types: ['Camera'], marks: 1, warnings: 2 });
    assert.equal(r.doubts(upload({ checks: { warnings: [], unverified: ['c'] } }), none), null, 'a check that did not run is no doubt');
    assert.equal(r.asksThird(upload({ thirdReturn: true })), true);
    assert.equal(r.asksThird(upload({ thirdReturn: true, appeal: APPEAL })), false);
    assert.deepEqual([{}, { desk: 'team' }, { appeal: APPEAL }, { review: decided('approved') }, { review: decided('rejected') }].map((o) => r.canBeNoAttempt(upload(o))), [true, false, false, false, true]);
    assert.deepEqual(r.firstDraft(upload({ review: decided('rejected'), notAttempt: true, reasons: { list: [], picked: ['camera'] } })), { note: 'old note', reasons: ['camera'], notAttempt: true, marks: [] });
    assert.equal(r.firstDraft(upload({ review: decided('rejected'), appeal: APPEAL, reasons: null })).note, '', 'a second check has its own words');
});

test('the next shot: the site\'s, when it is still free, else the first free one, of the same desk first', async () => {
    const { nextShot } = await load('features/review/rules.ts');
    const row = (taskId, o = {}) => ({ taskId, desk: 'reviewer', state: 'pending', canReview: true, waitsOther: false, busyBy: '', general: false, ...o });
    const at = (taskId, desk = 'reviewer') => ({ desk, taskId });
    const items = [row('t0', { desk: 'team' }), row('w1', { general: true }), row('t1'), row('t2', { busyBy: 'Lena' }), row('t3'), row('t4')];
    const next = (site, o = {}) => nextShot(site, { items, more: 0, ...o }, at('t1'));
    assert.deepEqual(next(at('t4')), at('t4'));
    assert.deepEqual(next(at('t2')), at('t3'), 'somebody opened it meanwhile');
    assert.deepEqual(next(at('gone')), at('t3'), 'decided meanwhile');
    assert.deepEqual(next(at('far'), { more: 9 }), at('far'), 'beyond the rows that are listed');
    assert.deepEqual(next(null), at('t3'), 'the site\'s next was a general task');
    assert.deepEqual(next(at('t1')), at('t3'), 'never the same one again');
    assert.deepEqual(next(null, { items: [row('t0', { desk: 'team' }), row('t1')] }), at('t0', 'team'));
    assert.equal(next(null, { items: [row('t1'), row('t5', { state: 'approved' }), row('t6', { canReview: false }), row('t7', { waitsOther: true })] }), null);
});

test('times: written so that they jump back to the same frame, at every frame rate', async () => {
    const r = await load('features/review/rules.ts');
    assert.deepEqual([0, 1.02, 61.5, 600.004].map(r.clock), ['00:00.00', '00:01.02', '01:01.50', '10:00.00']);
    assert.deepEqual(r.timesIn('00:01.02 arm\nand 01:01.50, not 1:2'), [1.02, 61.5]);
    assert.equal(r.withMark('look', { t: 1.02, note: 'arm' }), 'look\n00:01.02 arm');
    assert.equal(r.withMark('00:01.02 arm', { t: 1.02, note: 'leg' }), '00:01.02 arm', 'once');
    assert.equal(r.withMark('x'.repeat(1999), { t: 1, note: 'arm' }).length, 2000);
    for (const fps of [23.976, 24, 25, 29.97, 30, 50]) {
        let t = 0;
        for (let frame = 0; frame < 200; frame += 1) {
            assert.equal(r.frameAt(t, fps), frame);
            const [back] = r.timesIn(r.clock(r.markTime(t, fps)));
            assert.equal(r.frameAt(back, fps), frame, `frame ${frame} at ${fps}`);
            t = r.stepFrame(t, 1, fps, 100);
        }
        assert.equal(r.frameAt(r.stepFrame(t, -3, fps, 100), fps), 197);
        assert.equal(r.frameAt(r.stepFrame(0, -1, fps, 100), fps), 0);
        const last = r.stepFrame(3.9, 99, fps, 4);
        assert.ok(last < 4 && last > 4 - 1.01 / fps, 'the last frame, not past it');
    }
});

// ---------- The window: what is written is kept ----------

/** A browser database with one table, as far as drafts.ts uses it */
function database() {
    const rows = new Map();
    const answer = (result) => { const r = { result }; queueMicrotask(() => r.onsuccess?.()); return r; };
    const table = {
        put: (row) => answer(void rows.set(row.key, structuredClone(row))), get: (k) => answer(rows.get(k)), getAll: () => answer([...rows.values()]),
        delete: (k) => answer(void rows.delete(k)), clear: () => answer(void rows.clear())
    };
    const open = () => { const r = { result: { createObjectStore() {}, transaction: () => ({ objectStore: () => table, commit() {} }) } }; queueMicrotask(() => { r.onupgradeneeded?.(); r.onsuccess?.(); }); return r; };
    return { rows, open };
}

test('a draft stays with its shot, version and person: after leaving the screen, and after the window or the app was closed', async (t) => {
    const db = database();
    globalThis.indexedDB = db;
    t.after(() => { delete globalThis.indexedDB; });
    const p = upload();
    const draft = { note: 'the arm', reasons: ['camera'], notAttempt: true, marks: [MARK] };
    let d = await load('features/review/drafts.ts');
    assert.equal(await d.openDraft('me', p), null);
    d.saveDraft(d.draftKey('me', p), draft);
    assert.deepEqual(await d.openDraft('me', p), draft);
    d = await load('features/review/drafts.ts'); // the app started again
    const back = await d.openDraft('me', p);
    assert.deepEqual(back, draft, 'words and pictures');
    for (const [who, o] of [['someone', {}], ['me', { submission: 's2' }], ['me', { stamp: 'a2' }], ['me', { desk: 'team' }]]) assert.equal(await d.openDraft(who, upload(o)), null, JSON.stringify([who, o]));
    // the pictures are not written again with every letter
    const puts = [];
    const { set } = db.rows;
    db.rows.set = (k, v) => { puts.push(k.split('#')[1]); return set.call(db.rows, k, v); };
    d.saveDraft(d.draftKey('me', p), { ...back, note: 'the arm!' });
    await wait();
    assert.deepEqual(puts, ['words']);
    d.dropDraft(d.draftKey('me', p)); // decided
    await wait();
    assert.equal(db.rows.size, 0);
    assert.equal(await d.openDraft('me', p), null);
    // signed out: nothing of it is left on this PC
    d.saveDraft(d.draftKey('me', p), draft);
    d.forgetDrafts();
    await wait();
    assert.equal(db.rows.size, 0);
    // one from last month is thrown away
    db.rows.set('old#words', { key: 'old#words', at: Date.now() - 8 * 24 * 3600e3 });
    d = await load('features/review/drafts.ts');
    await d.openDraft('me', p);
    await wait();
    assert.equal(db.rows.size, 0);
});

test('a newer version while the screen is open: the note goes along, the marks of the old video do not', async () => {
    const d = await load('features/review/drafts.ts');
    const p = upload();
    const draft = { note: 'the arm', reasons: ['camera'], notAttempt: true, marks: [MARK] };
    d.saveDraft(d.draftKey('me', p), draft);
    d.carryDraft('me', p, draft);
    assert.deepEqual(await d.openDraft('me', upload({ submission: 's2' })), { note: 'the arm', reasons: [], notAttempt: false, marks: [] });
    assert.equal(await d.openDraft('me', p), null, 'the old version has none any more');
    // somebody decided the same version meanwhile: all of it still fits
    d.carryDraft('me', p, draft);
    assert.deepEqual(await d.openDraft('me', upload({ stamp: 'a2', review: decided('rejected') })), draft);
});

// ---------- The window: the hold on the shot ----------

test('the shot is held while the screen is used, a warning comes before it is lost, and it is let go when the screen is left', async (t) => {
    const { fix } = win(t);
    const heard = new EventTarget();
    for (const x of [globalThis.document, globalThis.window]) for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent']) x[k] = (...a) => heard[k](...a);
    t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1e12 });
    const { useLock } = await load('features/review/useLock.ts');
    const calls = [];
    let answer = () => ({ mine: true, by: '' });
    fix.call = async (channel, desk, id, x) => { calls.push(x.release ? 'let go' : x.take ? 'take' : `hold ${x.submission}`); const r = answer(); if (r instanceof Error) throw r; return r; };
    const draw = hooks(t);
    let playing = false;
    const p = upload({ canTake: true });
    const render = async (on = true) => { draw(() => useLock({ p, on, playing: () => playing })); await wait(); return draw(() => useLock({ p, on, playing: () => playing })); };
    const pass = async (min) => { for (let i = 0; i < min; i += 1) { t.mock.timers.tick(60_000); await wait(); } return render(); };
    const since = async (f) => { calls.length = 0; const s = await f(); return [s.lapse, calls.length]; };

    let s = await render();
    assert.deepEqual([calls, s.by, s.lapse], [['hold s1'], '', '']);
    playing = true;
    assert.deepEqual(await since(() => pass(30)), ['', 30], 'a playing video keeps it');
    playing = false;
    assert.deepEqual(await since(() => pass(14)), ['', 0], 'idle: not asked for any more');
    assert.deepEqual(await since(() => pass(2)), ['soon', 0]);
    assert.deepEqual(await since(() => pass(5)), ['gone', 0]);
    assert.deepEqual(await since(async () => { heard.dispatchEvent(new Event('keydown')); await wait(); return render(); }), ['', 1], 'the first key takes it again');
    // somebody took it over; taken back
    answer = () => ({ mine: false, by: 'Lena' });
    heard.dispatchEvent(new Event('focus'));
    s = await render();
    assert.deepEqual([s.by, s.taken], ['Lena', true]);
    answer = () => ({ mine: true, by: '' });
    calls.length = 0;
    s.take();
    s = await render();
    assert.deepEqual([calls, s.by, s.taken], [['take'], '', false]);
    // hidden to the tray: let go there; the first sign of life afterwards holds it again
    answer = () => ({ mine: false, by: '', away: true });
    heard.dispatchEvent(new Event('focus'));
    assert.equal((await render()).by, '');
    answer = () => ({ mine: true, by: '' });
    calls.length = 0;
    heard.dispatchEvent(new Event('pointermove'));
    await wait();
    heard.dispatchEvent(new Event('pointermove'));
    await wait();
    assert.deepEqual(calls, ['hold s1'], 'once');
    // refused: a newer version, or gone; offline says nothing and asks again
    for (const [status, key, want] of [[0, 'newer', false], [409, 'newer', true], [404, 'left', true]]) {
        answer = () => Object.assign(new Error('x'), { status });
        heard.dispatchEvent(new Event('focus'));
        assert.equal((await render())[key], want, String(status));
    }
    calls.length = 0;
    await render(false);
    assert.deepEqual(calls, ['let go']);
    t.mock.timers.tick(120_000);
    heard.dispatchEvent(new Event('pointermove'));
    assert.deepEqual(calls, ['let go'], 'and not asked for again');
});

// ---------- The window: what the screens show ----------

const SHOWN = {
    'features/shell/Shell.tsx': 'export const Shell = ({ children }) => children;',
    'features/session/session.ts': 'export const account = () => ({ id: "me" });',
    'features/chat/ask.ts': 'export const askAboutShot = () => {};',
    'features/studio/StudioButtons.tsx': 'export const useStudioCopy = (x) => ({ busy: "", missing: "", go: () => {}, x });',
    'shared/ui/Menu.tsx': `import { jsx } from 'react/jsx-runtime'; export const Menu = ({ items }) => items.filter(Boolean).map((x) => jsx('i', { children: x.label }, x.label));`,
    'shared/ui/overlay.tsx': `export const confirm = () => {}; export const toast = () => {}; toast.error = () => {}; export const Modal = () => null; export const MarkImage = ({ children }) => children;`
};
const text = (html) => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

test('the list: one main button a row, "Fix in Studio" only where a fix can be handed in, and who reviews it now', async (t) => {
    win(t);
    globalThis.location = { search: '' };
    t.after(() => { delete globalThis.location; });
    // one bundle, so that the page reads the list this test fills
    const m = await load('features/review/ReviewPage.tsx', { ...SHOWN, 'features/review/review.ts': `export const useReviewList = () => globalThis.__fix.list; export const reviewList = { get: () => globalThis.__fix.list }; export const loadReview = async () => {};` });
    const row = (taskId, o = {}) => ({ taskId, code: taskId, name: '', project: 'Film', worker: 'Tom', org: '', state: 'pending', revision: 1, at: '', desk: 'reviewer', file: true, canReview: true, busyBy: '', url: '', website: '', general: false, appeal: false, waitsOther: false, ...o });
    globalThis.__fix.list = { allowed: true, status: 'all', error: '', loadedAt: 1, more: 7, items: [
        row('A'), row('B', { desk: 'team', busyBy: 'Lena' }), row('C', { desk: 'team', state: 'approved' }), row('D', { desk: 'team', state: 'rejected' }), row('E', { appeal: true, waitsOther: true, canReview: false }), row('F', { general: true, file: false }), row('G', { canReview: false, file: false })
    ] };
    const html = renderToStaticMarkup(createElement(m.ReviewPage));
    const rows = html.split('<tr').slice(2).map((r) => `<tr${r}`);
    const main = rows.map((r) => [...r.matchAll(/<button[^>]*class="btn( btn-primary)?"[^>]*>(?:<span[^>]*><\/span>)?([^<]*)/g)].map((x) => x[2] + (x[1] ? '!' : '')));
    assert.deepEqual(main, [['Review!'], ['View'], ['View'], ['View'], ['View'], ['Open on website!'], ['View']]);
    assert.deepEqual(rows.map((r) => /Fix in Studio/.test(r)), [false, true, false, true, false, false, false], 'the team\'s desk, waiting or returned');
    assert.deepEqual(rows.map((r) => /Review in Studio/.test(r)), [true, true, true, true, true, false, false], 'only with a file');
    assert.match(text(rows[1]), /Lena/);
    assert.match(text(rows[4]), /Second check/);
    assert.deepEqual(rows.map((r) => /tabindex="0"/i.test(r.slice(0, r.indexOf('>')))), [true, true, true, true, true, false, true], 'Enter opens the row; a general task is not opened here');
    assert.match(text(html), /7/);
});

test('the decision: why somebody can only look, what a return and an approval mean here, and what to know first', async (t) => {
    win(t);
    const { Decision } = await load('features/review/Decision.tsx', SHOWN);
    const draft = { note: '', reasons: [], notAttempt: false, marks: [] };
    const show = (o = {}, props = {}) => renderToStaticMarkup(createElement(Decision, { p: upload(o), draft, onChange() {}, changing: false, onChanging() {}, off: false, saving: false, failure: null, time: () => 0, onJump() {}, onRemoveMark() {}, onDecide() {}, onAgain() {}, ...props }));
    const buttons = (html) => [...html.matchAll(/<button[^>]*class="btn(?: btn-(?:danger|primary))?"([^>]*)>([^<]*)/g)].map((x) => x[2] + (/disabled/.test(x[1]) ? ' (off)' : ''));
    assert.deepEqual(buttons(show()), ['Return for fixes', 'Approve']);
    assert.deepEqual(buttons(show({}, { off: true })), ['Return for fixes (off)', 'Approve (off)'], 'somebody else is reviewing it');
    assert.match(show(), /tasker is paid/);
    assert.match(show({ desk: 'team' }), /on to the project review/);
    assert.match(show(), /Not a real attempt/);
    assert.match(show(), /half pay/);
    assert.doesNotMatch(show({ desk: 'team' }), /Not a real attempt/);
    assert.match(show({ thirdReturn: true }), /half|halved/);
    // only looking: the reason, no form
    for (const o of [{ own: true }, { viewOnly: true }, { locked: true, review: decided('approved') }, { overruled: true, review: decided('rejected') }, { review: decided('rejected', { clientRepair: true }) }]) {
        assert.deepEqual(buttons(show(o)), [], JSON.stringify(o));
        assert.match(show(o), /rv-why/);
    }
    // decided: as it stands, and changed only through its own button; an approval can only be taken back
    assert.deepEqual(buttons(show({ review: decided('rejected') })), ['Change decision']);
    assert.match(show({ review: decided('rejected') }), /old note/);
    assert.deepEqual(buttons(show({ review: decided('rejected') }, { changing: true })), ['Return for fixes', 'Approve']);
    assert.deepEqual(buttons(show({ review: decided('approved'), paid: true }, { changing: true })), ['Take back the approval']);
    // earlier marks stay with a changed decision until new ones replace them: they are shown
    const before = { review: decided('rejected', { marks: [{ id: 'm1', t: 1, note: '' }] }) };
    assert.match(show(before, { changing: true }), /marks\/m1/);
    assert.doesNotMatch(show(before, { changing: true, draft: { ...draft, marks: [MARK] } }), /marks\/m1/);
    // a second check: what the tasker says, what was decided first with its marks, and no problem types to pick
    const second = show({ ...before, appeal: APPEAL, reasons: null });
    for (const x of [/not so/, /Lena/, /marks\/m1/, /Keep it returned/]) assert.match(second, x);
    assert.doesNotMatch(second, /<legend>/);
    // both scores when they differ, and always that Studio did not check it; the check's notes and the client's
    assert.match(show({ scores: { differ: true, site: 3.4, studio: 4.8, unchecked: false } }), /3\.4[\s\S]*4\.8/);
    assert.doesNotMatch(show(), /4\.8|do not agree|without a check/);
    const unchecked = show({ scores: { differ: false, site: 3.4, studio: null, unchecked: true } });
    assert.match(unchecked, /without a check in Studio[\s\S]*3\.4[\s\S]*Not checked/);
    assert.doesNotMatch(unchecked, /do not agree/);
    assert.doesNotMatch(show({ scores: { differ: false, site: null, studio: null, unchecked: true } }), /Website check|Passed/, 'nothing is said of a site check that may not have run');
    assert.match(show({ checks: { warnings: ['2 frames short'], unverified: ['camera path'] }, clientNotes: ['slower'] }), /slower[\s\S]*2 frames short[\s\S]*camera path/);
});
