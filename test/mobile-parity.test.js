'use strict';

// What the phone app had and this app did not (2026-12-27): the announcements, briefs and guide screens, the deadline clocks, the
// late mark, and the site's last pages without a connection. (Deleting for everyone, several files at once and sending again:
// chat-fixes.test.js.)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { load, win, wait, hooks, elements } = require('./window-kit');
const { sitePath } = require('../backend/shared/rules');
const { createCopies, MAX_COPIES } = require('../backend/app/copies');
const { ApiError } = require('../backend/net/response');

const MIN = 60_000;
const SAFE = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s).map((b) => b ^ 90), decryptString: (b) => Buffer.from(b.map((x) => x ^ 90)).toString() };
const tmp = (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3d-parity-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
};

test('the site\'s addresses of the new screens are let through, their editing is not', () => {
    for (const [method, url] of [
        ['page', '/notices?q=rule'], ['page', '/briefs'], ['page', '/briefs/b1'], ['page', '/documents?production=p1'], ['GET', '/g1/work/api/v1/deadlines'],
        ['form', '/notices/n1/ack'], ['POST', '/notices/n1/ack.json'], ['form', '/briefs/b1/feedback'], ['form', '/documents/guide/read'], ['form', '/documents/d1/read'],
        ['file', '/notices/n1/file/0'], ['file', '/documents/d1/file?v=2'], ['POST', '/chat/api/c/c1/messages/7/delete']
    ]) assert.ok(sitePath(method, url), `${method} ${url}`);
    for (const [method, url] of [['form', '/documents'], ['form', '/documents/guide'], ['form', '/documents/d1/delete'], ['form', '/notices'], ['form', '/briefs/b1/close']]) assert.ok(!sitePath(method, url), `${method} ${url}`);
});

test('copies: the last answer of each address, for that account and site only; sealed on disk, gone at sign-out', async (t) => {
    const dir = tmp(t);
    let site = 'https://a.test';
    let now = 1;
    const make = () => createCopies(dir, SAFE, { site: () => site, now: () => now++, onError: (e) => { throw e; } });
    const c = make();
    await c.put('li', '/g/work', { page: 'secret words 1' });
    await c.put('li', '/g/work', { page: 'secret words 2' });
    assert.deepEqual(await make().get('li', '/g/work'), { page: 'secret words 2' }, 'also after a restart');
    assert.equal(await c.get('wang', '/g/work'), null);
    site = 'https://b.test';
    assert.equal(await c.get('li', '/g/work'), null);
    site = 'https://a.test';
    for (const f of fs.readdirSync(dir)) assert.ok(!fs.readFileSync(path.join(dir, f)).includes('secret words'), f);
    for (let i = 0; i < MAX_COPIES; i++) await c.put('li', `/p/${i}`, i);
    assert.deepEqual([await c.get('li', '/g/work'), await c.get('li', '/p/0')], [null, 0], 'the oldest make room');
    // one still being written at the sign-out does not come back after it
    const late = c.put('li', '/late', 1);
    c.clear();
    await late;
    assert.deepEqual([await c.get('li', '/late'), await c.get('li', '/p/0')], [null, null]);
});

test('site.visit: without the site, a page that is kept is shown as it was last seen; a refusal and other pages are not', async (t) => {
    const kept = new Map();
    const from = [];
    let answer;
    const session = new AbortController();
    const api = {
        account: () => ({ id: 'li' }), sessionSignal: () => session.signal, gate() {},
        authed: async (at, o) => { from.push(o.headers['X-M3D-From']); if (answer instanceof Error) throw answer; return Response.json(answer(at), { status: 200 }); }
    };
    const calls = { start: () => ({ signal: undefined, end() {} }), stop() {} };
    const need = (ok) => { if (!ok) throw new ApiError(400, 'bad'); };
    const h = require('../backend/handlers/site')({
        api, calls, need, str: String, grants: {}, settings: { site: () => 'https://a.test' }, send() {}, checkUnread() {}, allowMedia() {}, startDownload() {},
        copies: { put: async (who, at, body) => { kept.set(`${who} ${at}`, body); }, get: async (who, at) => kept.get(`${who} ${at}`) ?? null }
    });
    answer = (at) => ({ page: at.startsWith('/g/work') ? 'org-work' : 'chat', props: { at }, shared: {} });
    await h['site.visit']('/g/work');
    await h['site.visit']('/g/work?q=T001');
    await h['site.visit']('/chat');
    assert.deepEqual([...kept.keys()], ['li /g/work']);
    await h['site.visit']('/chat', { from: '/g/work' });
    assert.deepEqual(from, ['/g/work', '/g/work?q=T001', '/chat', '/g/work'], 'always where it is opened from: the site then leaves the role shown as it is');
    answer = new ApiError(0, 'network', 'offline');
    assert.deepEqual((await h['site.visit']('/g/work')).page.props, { at: '/g/work' });
    await assert.rejects(h['site.visit']('/chat'), { code: 'network' });
    answer = new ApiError(403, 'no-access');
    await assert.rejects(h['site.visit']('/g/work'), { code: 'no-access' });
    answer = new ApiError(429, 'busy');
    await assert.rejects(h['site.visit']('/g/work'), { status: 429 });
});

test('deadlines: the nearest within half an hour, in any group; what is past or further away says nothing', async (t) => {
    win(t);
    const { nextReminder } = await load('features/tasks/deadlines.ts');
    const now = 1_000_000_000;
    const mine = (o) => ({ open: 1, max: 5, fixes: 0, fixAt: null, halfPayAt: null, releaseAt: null, ...o });
    assert.equal(nextReminder({ g: null, h: mine({ releaseAt: now + 31 * MIN, fixAt: now - 1 }) }, now), null);
    assert.deepEqual(nextReminder({ g: mine({ halfPayAt: now + 20 * MIN }), h: mine({ releaseAt: now + 10 * MIN }) }, now), { org: 'h', kind: 'releaseAt', at: now + 10 * MIN });
});

test('a shot past its time is late by the clock too, not only when the site said so', async (t) => {
    win(t);
    const { isLate } = await load('features/tasks/rowText.ts');
    const now = Date.now();
    const at = (late, halfPayAt) => isLate({ late, claimDue: halfPayAt === null ? null : { halfPayAt } }, now);
    assert.deepEqual([at(true, now + MIN), at(false, now - 1), at(false, now + MIN), at(true, null)], [true, true, false, false]);
});

const text = (node) => (Array.isArray(node) ? node.map(text).join(' ') : node && typeof node === 'object' ? text(node.props?.children) : node === true || node === false || node == null ? '' : String(node));
const PARTS = { 'features/shell/Shell.tsx': 'export const Shell = "shell";', 'shared/ui/form.tsx': 'export const Form = "form"; export const Submit = "button";' };

test('announcements: one to confirm has its button, one withdrawn has none', async (t) => {
    win(t);
    Object.assign(globalThis, { location: { hash: '' }, HTMLDetailsElement: class {} });
    t.after(() => { delete globalThis.location; delete globalThis.HTMLDetailsElement; });
    const { default: Page } = await load('features/notices/NoticesPage.tsx', { ...PARTS, 'app/router.ts': 'export const reload = () => {}; export const wasQuiet = () => false; export const go = () => {};' });
    const row = { id: 'n1', title: 'Rule', body: 'Read', at: '2026-12-01T00:00:00Z', by: 'Li', audience: 'all', teams: [], files: [], withdrawn: false, canAck: true, ackedAt: '', corrected: '' };
    const tree = hooks(t)(() => Page({ rows: [row, { ...row, id: 'n2', withdrawn: true }, { ...row, id: 'n3', canAck: false, ackedAt: row.at }], q: '', openCount: 1, ok: '', error: '' }));
    assert.deepEqual(elements(tree, (x) => x.type === 'form' && x.props.className === 'nb-ack').map((x) => x.props.action), ['/notices/n1/ack']);
    assert.deepEqual(elements(tree, (x) => x.type === 'details').map((x) => x.props.id), ['n-n1', 'n-n2', 'n-n3']);
});

test('guide: its text, the confirmation it asks for with the version read, and the documents by kind', async (t) => {
    win(t);
    const { default: Page } = await load('features/guide/GuidePage.tsx', PARTS);
    const doc = { id: 'd1', title: 'Naming', kind: 'rules', mustRead: true, readAt: '', follow: null, versions: [{ version: 2, name: 'b.pdf', size: 9, note: '', at: '' }, { version: 1, name: 'a.pdf', size: 9, note: '', at: '' }] };
    const draw = hooks(t);
    const props = {
        production: { id: 'p1', title: 'Film' }, error: '', ok: '', docs: [doc], terms: null, about: { type: '', startOn: '', dueOn: '' }, whiteModel: false,
        guide: { text: 'Do this', at: 'v7', tutorials: [] }, guideAsks: { read: false, asked: true }, videos: [], news: []
    };
    const forms = (tree) => elements(tree, (x) => x.type === 'form').map((x) => [x.props.action, ...elements(x, (y) => y.type === 'input').map((y) => y.props.value)]);
    assert.deepEqual(forms(draw(() => Page(props))), [['/documents/guide/read', 'p1', 'v7']]);
    assert.deepEqual(forms(draw(() => Page({ ...props, guideAsks: { read: true, asked: true } }))), []);
    assert.match(text(draw(() => Page({ ...props, docs: [], guide: { text: '', at: '', tutorials: [] }, guideAsks: null }))), /page\.documents\.notWritten/);
});

test('a brief\'s sample: refused when it is too large, else sent from disk with how far it is, and it can be stopped', async (t) => {
    const load0 = require('module')._load;
    require('module')._load = function (name, ...rest) { return name === 'electron' ? {} : load0.call(this, name, ...rest); };
    t.after(() => { require('module')._load = load0; });
    const file = path.join(tmp(t), 'team.zip');
    fs.writeFileSync(file, 'x'.repeat(3000));
    const told = [];
    let form = null;
    const run = new AbortController();
    const h = require('../backend/handlers/briefs')({
        api: { sessionSignal: () => new AbortController().signal, form: async (p, body, o) => { form = { p, body, o }; const sent = await new Response(typeof body === 'function' ? body() : body).text(); form.sent = sent; return { ok: true }; } },
        send: (e, d) => told.push([e, d]), pickFile: async () => file, startDownload() {}, str: (s, n) => String(s || '').slice(0, n),
        need: (ok) => { if (!ok) throw new ApiError(400, 'bad'); }, calls: { start: () => ({ signal: run.signal, end() {} }) }
    });
    await assert.rejects(h['briefs.sample']('b1', '', 0.001), { code: 'file-too-large' });
    assert.deepEqual(told, []);
    assert.deepEqual(await h['briefs.sample']('b1', 'our plan', 10), { ok: true });
    assert.equal(form.p, '/briefs/b1/sample');
    assert.match(form.sent, /name="note"[\s\S]*our plan[\s\S]*filename="team\.zip"/);
    assert.deepEqual(told[0], ['brief-sample', { id: 'b1', name: 'team.zip', size: 3000 }]);
    const last = told.at(-1)[1];
    assert.deepEqual([last.id, last.loaded], ['brief-b1', last.total]);
    run.abort();
    assert.equal(form.o.signal.aborted, true);
    await wait();
});
