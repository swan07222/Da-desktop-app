'use strict';

// The window's side of a task: its one main button, what moves now, the questions before an upload, giving a task up, the row's
// menu, and a refusal in the site's own words (the main process's side: tasks-fixes.test.js)

const test = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { load, win, hooks, elements, wait } = require('./window-kit');

const STUDIO = `export const useStudio = () => globalThis.__fix.studio; export const loadStudio = async () => {};
    export const shotOfTask = (list, id) => list?.shots.find((s) => s.site?.taskId === id) || null;`;
const SESSION = 'export const account = () => ({ id: "me", orgId: "g" });';
const HERE = { installed: true, installing: false, blender: true };
const zip = (sha) => ({ name: 's.zip', size: 5, sha256: sha });
const shot = (o = {}) => ({ package: 'p_1', fix: false, status: 'working', zip: null, handedIn: null, site: { taskId: 't1', org: 'g', code: 'T1', downloadedAt: '', desk: '' }, ...o });
const row = (o = {}) => ({ id: 't1', code: 'T1', pkg: 'p_1', name: 'P · T1', state: 'todo', claim: 'mine', sub: null, size: 10, rejected: '', compare: '', canAppeal: false, canFinalAbandon: false, giveUp: 'group', giveUpFeeMinor: 0, claimDue: null, ...o });

// ---------- What moves now ----------

test('what moves for a task: every screen sees it, and a file for the Downloads folder is not a task\'s step', async (t) => {
    win(t);
    const { follow, movingNow } = await load('shared/lib/moving.ts');
    const up = { id: 'u', kind: 'up', taskId: 't1', state: 'queued', pct: 0 };
    follow(up);
    follow({ id: 'd', kind: 'down', taskId: 't1', studio: true, state: 'running', pct: 40 });
    follow({ id: 'x', kind: 'down', taskId: 't2', state: 'running', pct: 5 });
    follow({ id: 'y', kind: 'down', state: 'running', pct: 5 });
    assert.deepEqual(Object.keys(movingNow()), ['t1']);
    assert.deepEqual([movingNow().t1.up.id, movingNow().t1.down.pct], ['u', 40]);
    follow({ ...up, state: 'running', pct: 70 });
    assert.equal(movingNow().t1.up.pct, 70);
    follow({ ...up, id: 'older', state: 'failed' });
    assert.equal(movingNow().t1.up.pct, 70, 'the end of an earlier one');
    follow({ ...up, state: 'done' });
    assert.equal(movingNow().t1.up, undefined);
    follow({ id: 'd', kind: 'down', taskId: 't1', studio: true, state: 'stopped' });
    assert.deepEqual(movingNow(), {});
});

// ---------- Before an upload ----------

test('before an upload: nobody holds the task any more, or the ZIP was not checked — asked, and only sent on a yes', async (t) => {
    const { fix } = win(t);
    const { sendFromStudio, sendByHand, recoverTransfer } = await load('features/studio/handIn.ts');
    const calls = [];
    const asked = [];
    let answers = [];
    let yes = true;
    fix.call = async (...a) => { calls.push(a); return answers.shift(); };
    fix.confirm = async (text, o) => { asked.push([text, Boolean(o.danger)]); return yes; };
    const take = { ask: 'take', token: 'k1', zh: '半额', en: 'half pay' };

    answers = [{ id: 'a' }];
    assert.equal(await sendFromStudio('t1', 'p_1'), 'a');
    assert.equal(asked.length, 0);
    answers = [take, { id: 'b' }];
    assert.equal(await sendFromStudio('t1', 'p_1'), 'b');
    assert.deepEqual(calls.at(-1), ['work.fromStudio', 't1', 'p_1', { take: true }]);
    assert.match(asked[0][0], /half pay/);
    yes = false;
    calls.length = 0;
    answers = [take, { id: 'never' }];
    assert.equal(await sendFromStudio('t1', 'p_1'), '');
    assert.equal(calls.length, 1);

    // by hand: both questions, one after the other
    yes = true;
    asked.length = calls.length = 0;
    answers = [{ ask: 'unchecked', token: 'k0', zh: '没检查', en: 'not checked' }, take, { id: 'c' }];
    assert.equal(await sendByHand('t1'), 'c');
    assert.deepEqual(calls.map((c) => c[2]), [undefined, { confirm: 'k0' }, { confirm: 'k1' }]);
    assert.deepEqual(asked.map((a) => a[1]), [true, false], 'an unchecked ZIP is a warning');
    answers = [{ cancelled: true }];
    assert.equal(await sendByHand('t1'), '');

    // one that quitting cut off: the same questions, from Settings
    calls.length = 0;
    answers = [{ ...take, taskId: 't1' }, { id: 'd' }];
    assert.equal(await recoverTransfer('old'), 'd');
    assert.deepEqual(calls.at(-1), ['work.upload', 't1', { confirm: 'k1' }]);
    answers = [{ ask: 'take', taskId: 't1', pkg: 'p_1' }, { id: 'e' }];
    assert.equal(await recoverTransfer('old'), 'e');
    assert.deepEqual(calls.at(-1), ['work.fromStudio', 't1', 'p_1', { take: true }]);
});

test('a shot\'s ZIP is offered for upload only when the site does not have it and will take it', async (t) => {
    win(t);
    const { canSend } = await load('features/studio/handIn.ts');
    const ok = shot({ status: 'ready', zip: zip('new') });
    const table = [
        [ok, row(), true], [ok, undefined, true], [null, row(), false], [shot(), row(), false],
        [{ ...ok, zip: { ...ok.zip, verifying: true } }, row(), false], [{ ...ok, handedIn: { at: '', to: 'website' } }, row(), false], [{ ...ok, refused: true }, row(), false],
        [ok, row({ state: 'fix' }), false], [{ ...ok, fix: true }, row({ state: 'fix', sub: { sha: 'old' } }), true], [{ ...ok, fix: true }, row({ state: 'fix', sub: { sha: 'new' } }), false],
        [ok, row({ state: 'review', sub: { sha: 'old' } }), true], [ok, row({ state: 'review', sub: { sha: 'new' } }), false],
        [shot({ ...ok, site: { ...ok.site, desk: 'team' } }), undefined, true], [shot({ ...ok, site: { ...ok.site, desk: 'team' } }), row(), false], [shot({ ...ok, site: { ...ok.site, desk: 'reviewer' } }), undefined, false]
    ];
    table.forEach(([s, r, want], i) => assert.equal(canSend(s, r), want, `case ${i}`));
});

// ---------- The one main button ----------

test('the main button follows the work: take, download, open, upload; returned work always asks the site first', async (t) => {
    const { fix, tell } = win(t, { studio: { state: HERE, list: { shots: [] } } });
    const draw = hooks(t);
    const { useNextStep } = await load('features/studio/StudioButtons.tsx', { 'features/studio/studio.ts': STUDIO, 'features/session/session.ts': SESSION });
    const calls = [];
    fix.call = async (channel, ...a) => { if (channel === 'transfer.list') return []; calls.push([channel, ...a]); return { id: `x${calls.length}` }; };
    let r = row({ claim: 'none' });
    const see = () => draw(() => useNextStep(r));
    const press = async () => { await see().go(); await wait(); return calls.at(-1); };
    const have = (s) => { fix.studio = { state: HERE, list: { shots: s ? [s] : [] } }; };

    assert.equal(see().step, 'take');
    assert.deepEqual(await press(), ['work.toStudio', 't1', 'p_1.zip', 'T1', { take: true }]);
    // its progress, then its end
    tell('transfer', { id: 'x1', kind: 'down', taskId: 't1', studio: true, state: 'running', pct: 30 });
    assert.match(see().busy, /30%/);
    tell('transfer', { id: 'x1', kind: 'down', taskId: 't1', studio: true, state: 'done', pct: 100 });
    assert.equal(see().busy, '');

    r = row();
    assert.equal(see().step, 'get');
    assert.equal((await press())[4], undefined, 'mine already');
    tell('transfer', { id: 'x2', kind: 'down', taskId: 't1', studio: true, state: 'stopped' });
    have(shot());
    assert.equal(see().step, 'open');
    have(shot({ status: 'ready', zip: zip('new') }));
    assert.equal(see().step, 'upload');
    assert.deepEqual(await press(), ['work.fromStudio', 't1', 'p_1']);
    tell('transfer', { id: 'x3', kind: 'up', taskId: 't1', state: 'failed', text: 'no', pct: 3 });
    assert.deepEqual(fix.said.splice(0), ['no'], 'not in Transfers (none was drawn here): said');
    // a free task whose passed ZIP is here: handing it in takes it (asked by the main process)
    r = row({ claim: 'none' });
    assert.equal(see().step, 'upload');
    // returned: the ZIP that came back is not offered again, and opening goes through the site (the reviewer's words come with it)
    r = row({ state: 'fix', sub: { sha: 'new' } });
    have(shot({ status: 'ready', fix: true, zip: zip('new') }));
    assert.equal(see().step, 'get');
    assert.deepEqual(await press(), ['work.toStudio', 't1', 'p_1.zip', 'T1', undefined]);
    tell('transfer', { id: 'x4', kind: 'down', taskId: 't1', studio: true, state: 'done' });
    // refused by the site's checks: to fix, not to send again
    r = row();
    have(shot({ status: 'ready', zip: zip('new'), refused: true }));
    assert.equal(see().step, 'open');
});

test('a menu says that it opens, once, and not that it closes', async (t) => {
    win(t);
    const draw = hooks(t);
    const { Menu } = await load('shared/ui/Menu.tsx', { 'shared/ui/menuKeys.ts': 'export const useMenuKeys = () => {};' });
    let opened = 0;
    const see = () => elements(draw(() => Menu({ label: '⋯', items: [{ label: 'One', onClick() {} }], onOpen: () => { opened += 1; } })), (x) => x.type === 'button');
    see()[0].props.onClick();
    assert.deepEqual([opened, see().length], [1, 2], 'open: the button and its one item');
    see()[0].props.onClick();
    assert.deepEqual([opened, see().length], [1, 1]);
});

test('an action the site refuses: its reason is said, and the row is read again, for it was out of date; without an answer it is not', async (t) => {
    const { fix } = win(t, { studio: { state: HERE, list: { shots: [] } } });
    const { useNextStep } = await load('features/studio/StudioButtons.tsx', { 'features/studio/studio.ts': STUDIO, 'features/session/session.ts': SESSION });
    const { takeBack } = await load('features/tasks/RowMenu.tsx', { 'features/chat/ask.ts': 'export const askAboutShot = () => {};', 'shared/lib/downloads.ts': 'export const startDownload = () => {};' });
    const draw = hooks(t);
    const taken = { status: 409, code: 'http-409', message: 'Li Wei took this shot a minute ago', hint: { zh: '', en: '' } };
    const lost = { status: 0, code: 'network', message: 'network', zh: '连不上网站', en: 'The site cannot be reached' };
    const no = async (e) => { fix.call = async (channel) => { if (channel === 'transfer.list') return []; throw e; }; fix.said.length = 0; };
    let again = 0;
    const take = async () => { await draw(() => useNextStep(row({ claim: 'none' }), () => { again += 1; })).go(); await wait(); };
    await no(taken);
    await take();
    assert.deepEqual([fix.said, again], [[taken.message], 1]);
    await no(lost);
    await take();
    assert.deepEqual([fix.said, again], [[lost.en], 1]);

    const mine = row({ state: 'review', withdraw: 'ok', withdrawId: 's1' });
    const locked = { ...taken, message: 'A reviewer (Lena Lead) has opened T011, so its review can’t be cancelled; ask them in chat' };
    let read = 0;
    await no(locked);
    assert.equal(await takeBack(mine, () => { read += 1; }), false);
    assert.deepEqual([fix.said, read], [[locked.message], 1]);
    await no(lost);
    assert.equal(await takeBack(mine, () => { read += 1; }), false);
    assert.equal(read, 1);
});

test('progress on a button: waiting its turn, paused, and a new copy that waits for Studio to close', async (t) => {
    win(t, { studio: { state: HERE, list: null } });
    const { progressOf } = await load('features/studio/StudioButtons.tsx', { 'features/studio/studio.ts': STUDIO, 'features/session/session.ts': SESSION });
    const say = (o) => progressOf({ kind: 'down', state: 'running', pct: 12, text: '', ...o });
    assert.match(say({}), /12%/);
    assert.match(say({ kind: 'up' }), /^Uploading.* 12%/);
    assert.equal(say({ state: 'queued' }), 'Waiting in line…');
    assert.equal(say({ state: 'queued', paused: true }), 'Paused');
    assert.equal(say({ pct: 100, text: 'Downloaded. It goes in once Studio is closed.' }), 'Close Studio to finish');
});

// ---------- Giving a task up ----------

test('giving a task up: one way, where it goes and what it costs; an older site\'s two ways still work', async (t) => {
    win(t);
    const { giveUpsOf, giveUpText } = await load('features/tasks/rowText.ts');
    assert.deepEqual(giveUpsOf(row()), [{ action: 'release', fee: 0 }]);
    assert.deepEqual(giveUpsOf(row({ giveUp: 'repair', giveUpFeeMinor: 26 })), [{ action: 'abandon', fee: 26 }]);
    assert.deepEqual(giveUpsOf(row({ giveUp: '' })), []);
    const old = row({ state: 'fix', giveUp: undefined, canAbandon: true, abandonFeeMinor: 40, releaseFeeMinor: 13 });
    assert.deepEqual(giveUpsOf(old), [{ action: 'release', fee: 13 }, { action: 'abandon', fee: 40 }]);
    assert.deepEqual(giveUpsOf(row({ giveUp: undefined, claim: 'other' })), []);

    const soon = { claimDue: { halfPayAt: Date.now() + 3600e3 } };
    const text = (g, r = {}) => giveUpText(g, { test: false, clockWaits: null, ...r });
    assert.match(text({ action: 'release', fee: 0 }, soon), /giveUpGroup .*giveUpFree .*releaseHalfAfter/);
    assert.match(text({ action: 'release', fee: 0 }, { claimDue: { halfPayAt: 1 } }), /releaseAlreadyHalf/);
    assert.match(text({ action: 'release', fee: 26 }, soon), /giveUpGroup .*giveUpFee .*0\.26/);
    for (const r of [{ ...soon, clockWaits: 5 }, { ...soon, test: true }, {}]) assert.doesNotMatch(text({ action: 'release', fee: 0 }, r), /releaseHalfAfter|releaseAlreadyHalf/);
    assert.match(text({ action: 'abandon', fee: 26 }, soon), /giveUpRepair .*giveUpFee/);
});

// ---------- The row's menu ----------

test('the row\'s menu: only what this person can do with this shot, and what costs something is asked first', async (t) => {
    const { fix } = win(t);
    const draw = hooks(t);
    const { RowMenu } = await load('features/tasks/RowMenu.tsx', { 'features/chat/ask.ts': 'export const askAboutShot = () => {};', 'shared/lib/downloads.ts': 'export const startDownload = () => {};' });
    const did = [];
    const step = { shot: null, step: 'get', busy: '', missing: '', toStudio: () => did.push('toStudio'), open: () => did.push('open'), upload: () => did.push('upload') };
    const hand = { busy: false, off: false, start: () => did.push('hand') };
    const items = (o = {}) => {
        const r = row(o.r);
        const props = { p: { r, org: 'g', tab: 'todo', gone: false, member: true, onRefresh: () => did.push('refresh'), onReread: (x) => did.push(['reread', x.id]), onDownload: (...a) => did.push(['download', a[1]]), onCompare: () => {} }, base: '/g/work/tasks/t1',
            next: { ...step, ...o.next }, hand, qc: null, own: r.claim === 'mine', free: r.claim === 'none', look: null, fix: null, ...o.p };
        const menu = elements(draw(() => RowMenu(props)), (x) => Array.isArray(x.props?.items))[0];
        menu.props.onOpen();
        return new Map(menu.props.items.filter(Boolean).map((x) => [x.label.replace(/^workbench\.Row\./, ''), x]));
    };
    const has = (m, ...names) => names.map((n) => m.has(n));

    const free = items({ r: { claim: 'none', giveUp: '' } });
    assert.deepEqual(has(free, 'Take it, download later', 'Upload a ZIP by hand…', 'giveUp', 'cancelReview'), [true, true, false, false]);
    free.get('Take it, download later').onClick();
    await wait();
    assert.deepEqual([fix.visited.at(-1)[0], String(fix.visited.at(-1)[1].body)], ['/g/work/tasks/t1/claim?tab=todo', 'action=take']);

    // mine, returned: the way out names its cost, and "no" sends nothing
    const back = items({ r: { state: 'fix', giveUp: 'repair', giveUpFeeMinor: 26, rejected: 'p_1-v2.zip', canAppeal: true, sub: { name: 'p_1.zip', mine: true } } });
    assert.deepEqual(has(back, 'giveUp', 'askForASecondCheck', 'downloadRejectedUpload', 'myLastUpload', 'cancelReview'), [true, true, true, true, false]);
    assert.equal(back.get('giveUp').danger, true);
    const asked = [];
    let yes = false;
    fix.confirm = async (text) => { asked.push(text); return yes; };
    fix.visited.length = 0;
    back.get('giveUp').onClick();
    await wait();
    assert.match(asked[0], /giveUpRepair.*0\.26/);
    assert.equal(fix.visited.length, 0);
    yes = true;
    back.get('giveUp').onClick();
    await wait();
    assert.equal(String(fix.visited[0][1].body), 'action=abandon');

    // waiting for review: taken back through the main process, for this very version; not once a reviewer has it open
    fix.call = async (...a) => { did.push(a); return { ok: true, message: 'back' }; };
    const waits = items({ r: { state: 'review', giveUp: '', withdraw: 'ok', withdrawId: 'v7', sub: { name: 'p_1.zip', mine: true } } });
    assert.deepEqual(has(waits, 'cancelReview', 'Open in Studio', 'Replace the upload with a ZIP…', 'giveUp'), [true, true, true, false]);
    did.length = 0;
    waits.get('cancelReview').onClick();
    await wait();
    assert.deepEqual(did, [['work.withdraw', 't1', 'v7'], 'refresh']);
    assert.equal(fix.said.at(-1), 'back');
    // nobody tells this list when the reviewer opens or leaves it: the row is read again as its menu opens, and only then
    did.length = 0;
    assert.equal(items({ r: { state: 'review', withdraw: 'locked', sub: { mine: true } } }).get('cancelReview').disabled, true);
    assert.deepEqual(did, [['reread', 't1']]);
    items();
    assert.equal(did.length, 1, 'other rows are kept fresh as they are');

    // a ZIP the site refused can be sent again, but only from here
    const refused = items({ next: { shot: { refused: true }, step: 'open' } });
    refused.get('Upload the same ZIP again').onClick();
    assert.equal(did.at(-1), 'upload');
    // someone else's shot: nothing of the owner's
    const other = items({ r: { claim: 'other', giveUp: '', sub: { name: 'x', mine: false } }, p: { hand: null } });
    assert.deepEqual([...other.keys()], ['askAboutThisShot']);
});

// ---------- A refusal in words ----------

test('a refusal is said in the site\'s own words; codes, status lines and pages never are', async (t) => {
    win(t);
    const { errorText } = await load('shared/lib/errorText.ts');
    const said = (status, message, o = {}) => errorText({ status, code: `http-${status}`, message, ...o });
    assert.equal(said(409, 'Li Wei took this shot a minute ago.'), 'Li Wei took this shot a minute ago.');
    assert.equal(said(400, '这个镜头已经有人领取。'), '这个镜头已经有人领取。');
    const plain = said(409, '');
    for (const raw of ['bad method', 'no-access', 'HTTP 409', '<html>x</html>', 'Error: x\n   at f (a.js:1:1)', 'see https://x', 'Forbidden', 'x'.repeat(400)]) assert.equal(said(409, raw), plain, raw);
    assert.notEqual(said(500, 'Something of the site broke here.'), 'Something of the site broke here.', 'the site\'s own trouble is not a reason');
    // as the main process hands it on, with what to do next: that never takes the place of the site's reason. Most of its English
    // sentences have no full stop
    const { errorAnswer } = require('../backend/app/guard');
    const { errorOf } = require('../backend/net/response');
    const { isSentence } = require('../backend/shared/hints');
    const { sentence } = await load('shared/lib/errorText.ts');
    const shown = (status, error) => errorText(errorAnswer(errorOf(status, { ok: false, error })).error);
    const REASONS = [
        [409, 'A reviewer (Lena Lead) has opened T011, so its review can’t be cancelled; ask them in chat'],
        [409, 'T011 already has a review decision or is not in review, so its review can’t be cancelled'],
        [409, 'This claim is no longer valid. Refresh the workbench.'], [403, 'Only the member who took this shot can release it.'],
        [400, 'Write a reason when rejecting, so the group knows what to fix'], [422, 'The ZIP could not be read: it may be damaged'],
        [429, 'Too many "download all" requests. Try again in an hour.'], [409, 'T011 已由检视员 Lena 打开，不能撤回检视；请在聊天里联系检视员']
    ];
    for (const [status, why] of REASONS) assert.equal(shown(status, why), why, why);
    const next = shown(409, '');
    assert.match(next, /Refresh/, 'no reason given: what to do');
    for (const raw of ['conflict', 'already-taken', 'Bad Request', 'Conflict', 'HTTP 409 Conflict here', '<b>It is taken</b>']) assert.equal(shown(409, raw), next, raw);
    assert.match(shown(404, 'Shot not found'), /no longer there/, 'gone: what to do says more');
    for (const x of [...REASONS.map(([, why]) => why), 'Bad Request', 'Unknown group', 'no-access', 'Three small words', 'HTTP 409 Conflict here', 'see https://x now', '', null]) assert.equal(Boolean(sentence(x)), isSentence(x), `both halves agree: ${x}`);
    assert.equal(errorText({ status: 409, message: 'Someone was first here.', en: 'Own words.', zh: '自己的话。' }), 'Own words.');
    // one of them, never both: each says what went wrong and what to do
    assert.equal(errorText({ status: 409, message: 'x', en: 'Own words.', zh: '自己的话。', hint: { en: 'More.', zh: '还有。' } }), 'Own words.');
    const { whyFailed } = await load('shared/lib/errorText.ts');
    assert.equal(whyFailed({ text: 'The video is too dark', hint: { en: '', zh: '' } }), 'The video is too dark');
    assert.equal(whyFailed({ text: '', hint: { en: 'The disk is full.', zh: '磁盘空间不够。' } }), 'The disk is full.');
});

test('the Tasks page opens on Returned only when something there is for this person', async (t) => {
    win(t);
    const { firstTab, returnedToMe } = await load('features/tasks/firstTab.ts');
    const rows = (...claims) => claims.map((claim) => ({ claim }));
    assert.equal(firstTab('todo', 0), 'todo');
    assert.equal(firstTab('todo', 3), 'fix', 'not known yet whose they are');
    assert.equal(firstTab('todo', 3, rows('other', 'mine')), 'fix');
    assert.equal(firstTab('todo', 1, rows('none')), 'fix', 'nobody has it: free to take');
    assert.equal(firstTab('todo', 3, rows('other', 'other', 'other')), 'todo');
    assert.equal(firstTab('review', 3, rows('mine')), 'review', 'the address named a tab');
    assert.deepEqual([returnedToMe(undefined), returnedToMe([]), returnedToMe(rows('other')), returnedToMe(rows('mine'))], [false, false, false, true]);
});

test('a task\'s details: beside the lists; in a small window under its row, never on top of another tab\'s list', async (t) => {
    win(t);
    const { detailsAt } = await load('features/tasks/firstTab.ts');
    const at = (o) => detailsAt({ narrow: true, picked: 't1', named: '', view: 'todo', has: { todo: '', fix: 't1' }, ...o });
    assert.equal(at({ narrow: false }), 'side');
    assert.equal(at({ view: 'fix' }), 'row');
    assert.equal(at(), '', 'To do is in front: its own list, not the returned shot');
    assert.equal(at({ picked: '' }), '');
    assert.equal(at({ named: 't1', has: {} }), 'top', 'a link to a task no list here has');
    assert.equal(at({ named: 't1' }), '', 'its list is there: that tab is opened');
    assert.equal(at({ named: 't0', has: {} }), '', 'looked for something else meanwhile (the search took its row away)');
});

// ---------- The Studio page ----------

test('the Studio page: a returned shot says what came back until Fix has brought it; a repair that was handed in is to fix no more', async (t) => {
    const at = '2026-12-26T10:00:00.000Z';
    const sent = { status: 'ready', zip: zip('a'), handedIn: { at: 'then', to: 'website' } };
    const of = (taskId, o = {}) => ({ taskId, org: 'g', code: taskId, downloadedAt: '', desk: '', ...o });
    const { fix } = win(t, { studio: { state: HERE, list: { zips: [], shots: [
        shot({ package: 'first', ...sent, notes: '', site: of('t1') }),
        shot({ package: 'again', ...sent, fix: true, notes: 'the words of the return before', site: of('t2', { returnedAt: 'before' }) }),
        shot({ package: 'brought', ...sent, fix: true, notes: 'these words', site: of('t3', { returnedAt: at }) }),
        shot({ package: 'repaired', ...sent, fix: true, notes: 'done with', site: of('t4', { returnedAt: at }) }),
        shot({ package: 'leaders', fix: true, notes: 'taken from the review desk', site: of('t1', { desk: 'team' }) }),
        shot({ package: 'others', ...sent, notes: '', site: of('t5') })
    ] } } });
    const back = (id, o = {}) => row({ id, state: 'fix', review: { at, reasons: 'Pose', note: [{ text: '00:00.02' }, { text: ' the foot slides' }], marks: [] }, ...o });
    const asked = [];
    let site = async () => ({ props: { rows: [back('t1'), back('t2'), back('t3'), back('t5', { claim: 'other' })] } });
    fix.call = async (channel, tab) => { if (channel !== 'work.page') return channel === 'transfer.list' ? [] : null; asked.push(tab); return site(); };
    const { StudioPage } = await load('features/studio/StudioPage.tsx', {
        'features/studio/studio.ts': STUDIO, 'features/session/session.ts': SESSION, 'shared/ui/FestivalBanner.tsx': 'export const FestivalBanner = () => null;'
    });
    const draw = hooks(t);
    let signedIn = true;
    const see = () => Object.fromEntries(elements(draw(() => StudioPage({ signedIn })), (e) => e.type === React.Fragment && e.key).map((f) => [f.key, [
        elements(f, (e) => String(e.props?.className).includes('is-fix')).length > 0, elements(f, (e) => typeof e.props?.text === 'string')[0]?.props.text ?? '',
        elements(f, (e) => e.props && 'back' in e.props)[0].props.back?.id ?? ''
    ]]));
    see();
    assert.deepEqual(asked, ['fix']);
    await wait();
    assert.deepEqual(see(), {
        first: [true, 'Pose\n00:00.02 the foot slides', 't1'], again: [true, 'Pose\n00:00.02 the foot slides', 't2'], brought: [true, 'these words', 't3'],
        repaired: [false, '', ''], leaders: [true, 'taken from the review desk', ''], others: [false, '', '']
    });
    // the group's shots changed and the site does not answer: what was known stays
    site = async () => { throw new Error('no answer'); };
    await fix.live();
    assert.equal(see().again[2], 't2');
    // signed out nothing is asked, and only the shot itself speaks
    asked.length = 0;
    signedIn = false;
    see();
    assert.deepEqual([asked.length, see().again], [0, [false, '', '']]);
});

test('another screen starts at its top: the pane beside the rail is what scrolls, and it stays between screens', async (t) => {
    const { fix } = win(t);
    const pane = { at: 0, scrollTo(_x, y) { this.at = y; } };
    Object.assign(document, { querySelector: (q) => (q === '.dk-pane' ? pane : null), querySelectorAll: () => [], body: { classList: [], className: '' } });
    window.scrollTo = () => {};
    globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
    t.after(() => { delete globalThis.requestAnimationFrame; });
    const none = 'export default () => null;';
    const { SiteApp, windowTitle } = await load('app/PageHost.tsx', {
        'features/calls/CallLayer.tsx': 'export const CallLayer = () => null;', 'features/notices/NoticeGate.tsx': 'export const NoticeGate = () => null;',
        'shared/ui/Transfers.tsx': 'export const addTransfer = () => {}; export const resetTransfers = () => {}; export const TransferDock = () => null;',
        'shared/ui/overlay.tsx': 'export const ConfirmHost = () => null; export const ToastHost = () => null; export const toast = () => {};',
        'shared/lib/live.ts': 'export const startLive = () => {}; export const usePicture = () => ({ gone: false, lost() {}, again() {} });', 'features/shell/Shell.tsx': 'export const ShellFrame = ({ children }) => children;',
        'features/session/session.ts': 'export const session = { get: () => ({ kind: "online" }), subscribe: () => () => {} };',
        'app/deskPages.tsx': 'export const DeskSettings = () => null; export const DeskStudio = () => null; export const OnWebsite = () => null;',
        'app/router.ts': `export const hashElement = () => null; export const onBusy = () => () => {}; export const setPage = () => {}; export const wantsRail = () => true;
            export const onPage = (f) => { globalThis.__fix.page = f; return () => {}; };`,
        ...Object.fromEntries(['TeamsPage', 'TrialsPage', 'ChecklistPage', 'HallPage'].map((x) => [`features/hub/${x}.tsx`, `export const ${x} = () => null;`])),
        'features/team/TeamNowPage.tsx': 'export const TeamNow = () => null;', 'features/review/ReviewPage.tsx': 'export const ReviewPage = () => null;',
        ...Object.fromEntries(['chat/ChatPage', 'calls/MeetPage', 'tasks/TasksPage', 'shell/NotFoundPage', 'shell/ErrorPage', 'shell/NoAccessPage', 'session/ConfirmPasswordPage',
            'notices/NoticesPage', 'briefs/BriefsPage', 'briefs/BriefPage', 'guide/GuidePage', 'work/WorkPage', 'work/WorkItemPage', 'work/WorkAgreePage', 'account/PlanPage', 'account/EarningsPage', 'client/ClientPage', 'client/ClientWorkPage'].map((x) => [`features/${x}.tsx`, none]))
    });
    const draw = hooks(t);
    assert.deepEqual(['Chat · Yanbian Tianke', '消息 · 延边天科', 'Settings · Ybtianke', 'A · B', ''].map(windowTitle), ['Chat · Ybtianke', '消息 · Ybtianke', 'Settings · Ybtianke', 'A · B · Ybtianke', 'Ybtianke'], 'one name in the window\'s title (D11)');
    const page = (name) => ({ page: name, title: name, css: [], bodyClass: '', props: {}, shared: { lang: 'en', path: `/${name}`, me: { id: 'me', active: true } } });
    const first = page('desk-team');
    const see = () => draw(() => SiteApp({ first, view: () => null }));
    see();
    const next = async (name, how) => { pane.at = 400; fix.page(page(name), how); await wait(10); see(); return pane.at; };
    assert.equal(await next('desk-settings', { scroll: true }), 0);
    assert.equal(await next('desk-settings', { scroll: false }), 400, 'the same screen with fresh data stays where the person is');
    assert.equal(await next('org-work', { scroll: true }), 0);
});

test('what the site answers to a form of a row is said in a toast, once for each answer', async (t) => {
    const { fix } = win(t);
    const was = ['location', 'history'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
    t.after(() => { for (const [k, d] of was) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; });
    globalThis.location = { href: 'app://app/g/work' };
    globalThis.history = { state: null, replaceState: (_s, _t, u) => { globalThis.location = { href: String(u) }; } };
    const { Flash } = await load('shared/ui/bits.tsx', {
        'app/router.ts': 'export const wasQuiet = () => globalThis.__fix.quiet;', 'shared/lib/hooks.ts': 'export const useShared = () => globalThis.__fix.page;',
        'shared/ui/overlay.tsx': `export const toast = (x) => { if (x) globalThis.__fix.said.push(['note', x]); }; toast.error = (x) => { globalThis.__fix.said.push(['error', x]); };`
    });
    const draw = hooks(t);
    /** One answer of the site (quiet: the page read again by itself) → what was said about it */
    const answer = (props, quiet = false) => {
        Object.assign(fix, { page: {}, quiet });
        fix.said.length = 0;
        assert.equal(draw(() => Flash(props)), null, 'nothing is left at the top of the page, where a row far down the list would not see it');
        return [...fix.said];
    };
    const over = 'This claim is no longer valid.';
    assert.deepEqual(answer({ ok: '', err: '' }), []);
    globalThis.location = { href: 'app://app/g/work?q=pose&err=x#task-t1' };
    assert.deepEqual(answer({ ok: '', err: over }), [['error', over]]);
    assert.equal(globalThis.location.href, 'app://app/g/work?q=pose#task-t1', 'a refresh does not ask for the same words again');
    assert.deepEqual(answer({ ok: '', err: over }), [['error', over]], 'refused a second time: said a second time');
    assert.deepEqual(answer({ ok: '', err: over }, true), []);
    assert.deepEqual(answer({ ok: '', err: '' }, true), []);
    assert.deepEqual(answer({ ok: 'Released T001.', err: '' }), [['note', 'Released T001.']]);
});
