'use strict';

// Teams, trial clips, the first steps and Projects: the addresses the window may use, the app's own screens, where a step
// and a chat card lead, a member's removal while they upload, and the form of a project post.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { load, win, elements, hooks, wait, SRC } = require('./window-kit');
const { sitePath } = require('../backend/shared/rules');

test('the window may ask for the new endpoints, and for nothing near them', () => {
    const get = ['/api/v1/teams?q=a%20b', '/api/v1/teams/mine', '/api/v1/teams/requests', '/api/v1/teams/t1', '/api/v1/teams/t1/members/a1/claims',
        '/api/v1/trials/mine', '/api/v1/trials/team', '/api/v1/onboarding', '/api/v1/hall', '/api/v1/hall/h_0123456789abcdef'];
    const post = ['/api/v1/teams/t1/invites', '/api/v1/teams/t1/invites/k_1/cancel', '/api/v1/teams/invites/t1/accept', '/api/v1/teams/invites/t1/decline',
        '/api/v1/teams/t1/requests', '/api/v1/teams/t1/requests/r_1/accept', '/api/v1/teams/t1/requests/r_1/cancel', '/api/v1/teams/t1/members/a1/remove',
        '/api/v1/teams/t1/members/a1/release', '/api/v1/teams/t1/members/a1/reviewer', '/api/v1/trials/release', '/api/v1/trials/withdraw', '/api/v1/trials/end',
        '/api/v1/hall', '/api/v1/hall/h_1', '/api/v1/hall/h_1/close', '/api/v1/hall/h_1/delete', '/api/v1/hall/h_1/answer', '/chat/api/find'];
    for (const u of get) assert.ok(sitePath('GET', u), u);
    for (const u of post) assert.ok(sitePath('POST', u), u);
    assert.ok(sitePath('file', '/api/v1/hall/h_1/files/ab12'));
    // creating teams and uploading trial clips are not the app's
    for (const u of ['/api/v1/teams', '/api/v1/teams/t1', '/api/v1/trials/levels/l2', '/api/v1/trials/fail']) assert.equal(sitePath('POST', u), '', u);
});

test('the new screens are the app\'s own pages, one project post too', async (t) => {
    win(t);
    global.location = new URL('app://m3d/desk/hall');
    t.after(() => { delete global.location; });
    const r = await load('app/router.ts', { 'shared/lib/downloads.ts': 'export const startDownload = () => {};', 'app/net.ts': 'export const encode = async () => undefined;' });
    for (const p of ['/desk/teams', '/desk/trials', '/desk/start', '/desk/hall', '/desk/hall/new', '/desk/hall/h_0123456789abcdef', '/desk/hall/h_1/edit']) assert.ok(r.isAppPage(p), p);
    assert.equal(r.isAppPage('/desk/hall/../x'), false);
    const post = r.deskPage('/desk/hall/h_1/edit');
    assert.equal(post.page, 'desk-hall');
    assert.deepEqual(post.props, { sub: 'h_1/edit' });
    assert.equal(r.deskPage('/desk/teams').page, 'desk-teams');
});

test('a first step opens the app\'s screen for it, else the website', async (t) => {
    win(t);
    const stubs = { 'features/shell/Shell.tsx': 'export const Shell = null;', 'features/session/session.ts': 'export const account = () => null; export const worksInGroup = () => true;',
        'app/router.ts': 'export const go = () => {}; export const openOutside = () => {}; export const wasQuiet = () => false; export const isAppPage = (p) => p === "/documents" || p === "/work" || /^\\/[^/]+\\/work$/.test(p);',
        'shared/lib/downloads.ts': 'export const startDownload = () => {};' };
    const { stepTarget } = await load('features/hub/ChecklistPage.tsx', stubs);
    const of = (key, href, group = true) => stepTarget({ key, href }, group);
    assert.deepEqual(of('team', '/start?stay=1'), { kind: 'app', to: '/desk/teams' });
    assert.deepEqual(of('trialDownload', '/g/work'), { kind: 'app', to: '/desk/trials' });
    assert.deepEqual(of('tool', '/work/tasker-kit.zip'), { kind: 'file', to: '/work/tasker-kit.zip' });
    assert.deepEqual(of('guide', '/documents?production=p1'), { kind: 'app', to: '/documents?production=p1' });
    assert.deepEqual(of('claim', '/g/work'), { kind: 'app', to: '/g/work' });
    assert.deepEqual(of('claim', '/g/work', false), { kind: 'site', to: '/g/work' });
    assert.deepEqual(of('guide', '/policy'), { kind: 'site', to: '/policy' });
});

test('a chat card is answered where it belongs, and shows buttons only to who may answer', async (t) => {
    const { fix } = win(t);
    const posted = [];
    fix.post = async (url) => { posted.push(url); return { ok: true, message: 'done' }; };
    fix.getJson = async () => ({});
    const draw = hooks(t);
    const { ChatCard, cardPath } = await load('features/hub/cards.tsx');
    const card = { type: 'request', teamId: 't1', id: 'r_1', team: 'A', state: 'open', canAnswer: true, canCancel: false, note: 'hello' };
    assert.equal(cardPath(card, 'accept'), '/api/v1/teams/t1/requests/r_1/accept');
    assert.equal(cardPath({ ...card, type: 'invite' }, 'decline'), '/api/v1/teams/invites/t1/decline');
    let done = 0;
    const buttons = (c) => elements(draw(() => ChatCard({ card: c, onDone: () => { done += 1; } })), (e) => e.type === 'button');
    assert.equal(buttons({ ...card, canAnswer: false, state: 'accepted' }).length, 0);
    const [accept] = buttons(card);
    accept.props.onClick();
    await wait(20);
    assert.deepEqual(posted, ['/api/v1/teams/t1/requests/r_1/accept']);
    assert.equal(done, 1);
    assert.equal(buttons({ type: 'hall', id: 'h_1', state: 'deleted' }).length, 0);
});

test('a member who is uploading is removed only after a second yes', async (t) => {
    const { fix } = win(t);
    const posted = [];
    let asked = 0;
    fix.confirm = async () => { asked += 1; return true; };
    const stubs = {
        'shared/lib/api.ts': `export class ApiError extends Error { constructor(m, s, data) { super(m); this.data = data; } }
            export const getJson = async () => ({});
            export const post = async (url, body) => { const r = await globalThis.__fix.post(url, body); if (r.refuse) throw new ApiError("no", 409, { error: r.refuse }); return r; };`,
        'features/shell/Shell.tsx': 'export const Shell = null;'
    };
    fix.post = async (url, body) => { posted.push(body || {}); return body?.discard ? { ok: true, message: 'removed' } : { refuse: 'uploading' }; };
    const { removeMember } = await load('features/hub/TeamsPage.tsx', stubs);
    assert.equal(await removeMember('t1', 'a1', 'Li'), true);
    assert.equal(asked, 2);
    assert.deepEqual(posted, [{}, { discard: 1 }]);
});

test('a project post is sent as a form with its files and the ones to take off', async (t) => {
    win(t);
    const { postBody } = await load('features/hub/HallPage.tsx', { 'features/shell/Shell.tsx': 'export const Shell = null;', 'features/chat/directChat.ts': 'export const directChat = async () => "c";', 'shared/lib/downloads.ts': 'export const startDownload = () => {};' });
    const body = postBody({ title: 'A', kind: '3d' }, [new File(['x'], 'a.pdf')], ['f1', 'f2']);
    assert.deepEqual(body.getAll('remove'), ['f1', 'f2']);
    assert.equal(body.get('title'), 'A');
    assert.equal(body.getAll('files')[0].name, 'a.pdf');
});

test('a refused answer shows the post as it is now, also after an earlier answer went through; a post not mine to edit is only shown', async (t) => {
    const { fix } = win(t);
    const post = { id: 'h_1', title: 'A', kind: '3d', status: 'open', expired: false, replyBy: '2027-01-01', budget: '', full: true, requirements: 'x', canAnswer: true, canEdit: false, myAnswer: null };
    let now = post;
    fix.getJson = async () => ({ post: now });
    fix.post = async () => {
        if (now.status === 'closed') throw new Error('closed');
        return { ok: true, post: { ...post, myAnswer: { answer: 'can', note: '' } } };
    };
    const draw = hooks(t);
    const { HallPage } = await load('features/hub/HallPage.tsx', { 'features/shell/Shell.tsx': 'export const Shell = null;', 'features/chat/directChat.ts': 'export const directChat = async () => "c";', 'shared/lib/downloads.ts': 'export const startDownload = () => {};' });
    const page = HallPage({ sub: 'h_1/edit' });
    const screen = async () => { draw(() => page.type(page.props)); await wait(20); return draw(() => page.type(page.props)); };
    const answers = (tree) => elements(tree, (x) => x.type === 'button' && 'aria-pressed' in x.props);
    let tree = await screen();
    assert.equal(tree.props.title, 'A', 'the post, not an empty list');
    assert.equal(answers(tree).length, 3);
    answers(tree)[0].props.onClick();
    await wait(20);
    tree = await screen();
    assert.equal(answers(tree)[0].props['aria-pressed'], true);
    now = { ...post, status: 'closed', canAnswer: false };
    answers(tree)[0].props.onClick();
    await wait(20);
    assert.equal(answers(await screen()).length, 0);
});

test('every word of the new screens is there in both languages', () => {
    // (TypeScript holds EN to ZH's keys; here: the English half has no Chinese left in it)
    const en = fs.readFileSync(path.join(SRC, 'features', 'hub', 'words.en.ts'), 'utf8');
    assert.match(en, /export const EN/);
    assert.doesNotMatch(en.replace(/^\s*\/\/.*$/gm, ''), /[一-鿿]/);
});
