'use strict';

// A general project's tasks, my plan and pay, and a client's projects in the app (2026-12-27): their addresses, the files sent for a
// task, the menu's places, handing in, and what the pages work out themselves.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { load, win, wait } = require('./window-kit');
const { sitePath } = require('../backend/shared/rules');
const { uploadTaskFile, fileKey } = require('../backend/transfers/files');
const { ApiError } = require('../backend/net/response');

const tmp = (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3d-pages-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
};
const until = async (ok) => { for (let i = 0; i < 400 && !ok(); i++) await wait(5); assert.ok(ok(), 'in time'); };

test('the site\'s addresses of these pages are let through; giving out, reviewing, paying and settings are not', () => {
    for (const [kind, url] of [
        ['page', '/work?production=p1&view=mine'], ['page', '/work/items/i1'], ['page', '/plan'], ['page', '/earnings'], ['page', '/client'], ['page', '/client/projects/p1'],
        ['page', '/client/work?production=p1'], ['page', '/chat/help?about=x'], ['form', '/work/next'], ['form', '/work/agree'], ['form', '/work/items/i1/claim'],
        ['form', '/client/projects/p1/decision'], ['form', '/client/work/accept-all'], ['form', '/client/work/i1/decide'], ['GET', '/work/jobs/j1'], ['POST', '/work/items/i1/submit'],
        ['file', '/earnings/statements/s1/download'], ['file', '/client/projects/p1/delivery/unfinished'], ['file', '/client/work/delivery.zip?production=p1'],
        ['media', '/work/items/i1/file/v2/0?open=1'], ['media', '/client/projects/p1/shots/s1/preview?version=v']
    ]) assert.ok(sitePath(kind, url), `${kind} ${url}`);
    for (const [kind, url] of [
        ['page', '/work/new'], ['page', '/work/settings'], ['page', '/work/items/i1/../../admin'], ['form', '/work/items/i1/review'], ['form', '/work/items/i1/assign'],
        ['form', '/earnings/statements/s1/pay'], ['form', '/client'], ['POST', '/work/uploads'], ['PUT', '/work/uploads/u1']
    ]) assert.equal(sitePath(kind, url), '', `${kind} ${url}`);
});

/** A site that takes a file in pieces: a.have is what it has, a.fail answers in place of a piece */
function uploadSite(have = 0, chunk = 4) {
    const a = { have: Buffer.alloc(have, 'x'), begun: [], fail: null };
    a.api = {
        account: () => ({ id: 'A' }), sessionSignal: () => new AbortController().signal,
        call: async (_m, url, body) => { assert.equal(url, '/work/uploads'); a.begun.push(body); return { id: 'up1', received: a.have.length, chunk }; },
        authed: async (url, o) => {
            const at = Number(/^\/work\/uploads\/up1\?offset=(\d+)$/.exec(url)[1]);
            const no = await a.fail?.(at, o);
            if (no) return no;
            assert.equal(at, a.have.length);
            a.have = Buffer.concat([a.have, Buffer.from(o.body)]);
            return Response.json({ received: a.have.length });
        }
    };
    return a;
}

test('a file for a task goes up in pieces, on from what the site has, and answers the id it is handed in by', async (t) => {
    const file = path.join(tmp(t), 'A1 车.png');
    fs.writeFileSync(file, 'xxxx567890');
    const site = uploadSite(4);
    const seen = [];
    assert.equal(await uploadTaskFile(site.api, { into: 'i1', file, on: { start: (...a) => seen.push(a) } }), 'up1');
    assert.equal(site.have.toString(), 'xxxx567890');
    assert.deepEqual(seen, [[4, 10]]);
    const { modified, ...said } = site.begun[0];
    assert.deepEqual(said, { into: 'i1', name: 'A1 车.png', size: 10 });
    assert.equal(modified, Math.floor(fs.statSync(file).mtimeMs));
    assert.match(fileKey(file), /^[0-9a-f]{16}$/);
    // an answer that is no upload is refused, not put into an address
    await assert.rejects(uploadTaskFile({ call: async () => ({ id: '../x' }) }, { into: 'i1', file }), { code: 'bad-answer' });
});

test('the same file is sent once at a time; stopped and picked again it starts anew, and says its id at the end', async (t) => {
    const { createTransferFlow } = require('../backend/transfers/transferflow');
    const file = path.join(tmp(t), 'a.png');
    fs.writeFileSync(file, '12345678');
    const site = uploadSite();
    const flow = createTransferFlow({
        api: site.api, settings: { site: () => 'https://s.test', get: (_k, d) => d, set() {} }, send() {}, refreshTray() {}, T: () => ({ uploadFailed: 'no' }), lang: () => 'en', icon: () => null, notifyOn: () => false
    }, { app: { getPath: () => '' }, powerSaveBlocker: { start: () => 1, stop() {} }, Notification: { isSupported: () => false }, dialog: {} });
    t.after(() => flow.transferList.reset());
    const info = (id) => flow.transferList.get(id).info;
    // held at its first piece until it is stopped
    site.fail = (_at, o) => new Promise((_ok, no) => { o.signal.addEventListener('abort', () => no(o.signal.reason), { once: true }); });
    const one = flow.startTaskFile('i1', file);
    assert.equal(flow.startTaskFile('i1', file).id, one.id);
    const other = flow.startTaskFile('i2', file);
    assert.notEqual(other.id, one.id, 'for another task it is another upload');
    await until(() => info(one.id).state === 'running');
    flow.transferList.cancel(one.id);
    flow.transferList.cancel(other.id);
    site.fail = null;
    const again = flow.startTaskFile('i1', file);
    assert.notEqual(again.id, one.id);
    await until(() => info(again.id).state === 'done');
    assert.deepEqual([info(again.id).uploadId, info(again.id).into, info(again.id).fileKey, site.have.toString()], ['up1', 'i1', fileKey(file), '12345678']);
});

test('places: groups, general projects, a client\'s pages, plan and pay out of the menu; a client\'s page is no work group', async (t) => {
    win(t);
    const { readPlaces, groupOf, projectOf, isProjectPath } = await load('features/shell/places.ts');
    const item = (href, badge) => ({ key: href, name: href, href, ...(badge ? { badge } : {}) });
    // a worker's menu on a general project's page, as the site sends it: their group's shots are there as a project only
    const nav = [
        { key: 'tp:p1', name: 'Car parts', href: '/work?production=p1', items: [item('/work?production=p1', 3), item('/documents?production=p1')], projects: [
            { id: 's1', name: 'North Shore', href: '/g1/work?production=s1', badge: 5 }, { id: 'p1', name: 'Car parts', href: '/work?production=p1', badge: 3 }, { id: 's2', name: 'Coast', href: '/g1/work?production=s2' }] },
        { key: 'me', name: 'Me', href: '/plan', items: [item('/plan'), item('/earnings')] },
        { key: 'c', name: 'Client', href: '/client', items: [item('/client/work?production=p9')] }
    ];
    const p = readPlaces(nav);
    assert.deepEqual(p.groups, [{ id: 'g1', name: 'North Shore, Coast', href: '/g1/work', badge: 5 }]);
    assert.deepEqual(p.projects, [{ id: 'p1', name: 'Car parts', href: '/work?production=p1', badge: 3 }]);
    // who runs the site: the groups by their own names, a general project's overview leads to its tasks here
    const staff = readPlaces([
        { key: 'pr:s1', name: 'North Shore', href: '/dispatch/productions/s1', items: [], projects: [{ id: 's1', name: 'North Shore', href: '/dispatch/productions/s1' }, { id: 'p1', name: 'Car parts', href: '/work/project?production=p1' }] },
        { key: 'org:g1', name: 'Pier Studio', href: '/g1/work?production=', items: [item('/g1/work?production='), item('/g1/offline')] }
    ]);
    assert.deepEqual([staff.groups, staff.projects], [[{ id: 'g1', name: 'Pier Studio', href: '/g1/work' }], [{ id: 'p1', name: 'Car parts', href: '/work?production=p1' }]]);
    assert.deepEqual([p.client, p.plan, p.pay], [true, true, true]);
    assert.deepEqual([groupOf('/client/work?production=p'), groupOf('/g1/work?tab=x'), groupOf('/work')], ['', 'g1', '']);
    assert.deepEqual([projectOf('/work'), projectOf('/work/items/i?production=p')], ['', '']);
    assert.deepEqual(['/work?production=p', '/work/items/i1', '/client/work', '/g1/work', '/work/new'].map(isProjectPath), [true, true, false, false, false]);
});

const FORM = { 'app/router.ts': 'export const reload = async () => { globalThis.__fix.reloads = (globalThis.__fix.reloads || 0) + 1; return null; }; export const visit = async () => null; export const wasQuiet = () => false; export const go = () => {}; export const openOutside = () => {};' };
const place = (t, pathname) => { const had = Object.getOwnPropertyDescriptor(globalThis, 'location'); Object.defineProperty(globalThis, 'location', { configurable: true, value: { pathname } }); t.after(() => { if (had) Object.defineProperty(globalThis, 'location', had); else delete globalThis.location; }); };

test('files on the way: a row each, in place of the one before; one taken off stays off; handed in or signed out, all go', async (t) => {
    const asked = [];
    const React = require('react');
    t.mock.method(React, 'useSyncExternalStore', (_s, get) => get());
    const { fix, tell } = win(t, { call: async (...a) => { asked.push(a); return null; } });
    const u = await load('features/work/uploads.ts', FORM);
    const up = (o) => tell('transfer', { id: 't1', kind: 'up', name: 'a.png', pct: 10, received: 1, total: 10, state: 'running', text: '', at: 1, into: 'i1', fileKey: 'k1', ...o });
    const list = (into = 'i1') => u.useUploads(into);
    up({});
    tell('transfer', { id: 'zz', kind: 'down', name: 'other', state: 'running' });
    assert.deepEqual([list().sent.length, list().busy, list('i2').sent.length], [1, true, 0]);
    up({ state: 'failed', text: 'No room' });
    assert.equal(list().failed, true);
    up({ id: 't2', state: 'done', pct: 100, uploadId: 'up1' });
    assert.deepEqual([list().sent.length, list().ids, list().busy, list().failed], [1, ['up1'], false, false]);
    up({ id: 't3', fileKey: 'k2' });
    u.removeFile(list().sent[1]);
    up({ id: 't3', fileKey: 'k2', pct: 50 });
    assert.equal(list().sent.length, 1);
    assert.ok(asked.some((a) => a[0] === 'transfer.cancel' && a[1] === 't3'));
    u.clearFiles('i1');
    assert.deepEqual([list().sent, asked.at(-1)], [[], ['transfer.clear', 't2']]);
    up({ id: 't4', fileKey: 'k4' });
    tell('signed-out');
    assert.equal(list().sent.length, 0);
    assert.match(u.refuses({ name: 'a.PNG', size: 5 }, { types: ['png'], maxMB: 1 }), /^$/);
    assert.match(u.refuses({ name: 'a.txt', size: 5 }, { types: ['png'] }), /wrongType/);
    assert.match(u.refuses({ name: 'a.png', size: 2e6 }, { maxMB: 1 }), /tooBig/);
    assert.match(u.refuses({ name: 'a.png', size: 0 }, {}), /empty/);
    assert.deepEqual(fix.said, []);
});

test('handing in: the answer is said and the files go; a refusal shows its reasons; a lost answer is looked up, not sent twice', async (t) => {
    const React = require('react');
    t.mock.method(React, 'useSyncExternalStore', (_s, get) => get());
    place(t, '/work/items/i1');
    let answer;
    let shown = [];
    const posts = [];
    const asked = [];
    const { fix, tell } = win(t, { post: async (url, body) => { posts.push([url, String(body)]); return answer(); }, call: async (...a) => { asked.push(a); return a[0] === 'site.visit' ? { page: { props: { versions: shown } } } : null; } });
    const u = await load('features/work/handin.ts', { ...FORM, 'features/shell/Shell.tsx': 'export const Shell = () => null;', 'shared/ui/bits.tsx': 'export const cx = () => ""; export const Flash = null;' });
    const task = { id: 'i1', code: 'A1', version: 1 };
    let done = 0;
    const send = (step, o = task) => u.handIn(o, step, new URLSearchParams({ note: 'hi' }), ['up1', 'up2'], () => { done++; });
    answer = () => ({ ok: true, url: '', errors: [], warnings: ['Small'] });
    await send('check');
    assert.deepEqual([posts[0], u.useHandIn('i1').found, done], [['/work/items/i1/check', 'note=hi&uploads=up1&uploads=up2'], { ok: true, errors: [], warnings: ['Small'] }, 0]);
    // no answer, and the site has nothing newer: it is said, and what was typed stays
    answer = () => { throw new Error('gone'); };
    shown = [{ version: 1 }];
    await send('submit');
    assert.deepEqual([u.useHandIn('i1').found.ok, u.useHandIn('i1').step, done], [false, '', 0]);
    // no answer, but the version is there
    shown = [{ version: 2 }];
    tell('transfer', { id: 't', name: 'a', state: 'done', uploadId: 'up1', into: 'i1', fileKey: 'k', pct: 100 });
    await send('submit');
    assert.deepEqual([done, fix.said.at(-1), fix.reloads, posts.length], [1, 'work.said.handedIn', 1, 3]);
    assert.ok(asked.some((a) => a[0] === 'transfer.clear' && a[1] === 't'), 'its files are off the list');
    // signed out while the site was at it: nothing is said to the next person
    let go;
    answer = () => new Promise((r) => { go = r; });
    const late = send('submit');
    await wait();
    tell('signed-out');
    go({ ok: true, url: '', errors: [], warnings: [] });
    await late;
    assert.deepEqual([done, fix.said.length], [1, 1]);
});

test('pay and plan: why a line pays less, in the site\'s order; a day takes a whole number up to 999 or nothing', async (t) => {
    win(t);
    const stub = { ...FORM, 'features/shell/Shell.tsx': 'export const Shell = () => null;', 'shared/ui/form.tsx': 'export const Form = null; export const Submit = null;' };
    const { whyPay } = await load('features/account/EarningsPage.tsx', stub);
    const work = { kind: 'work', late: false, returned: false, fees: null };
    assert.deepEqual(whyPay(work), []);
    const [half, fee] = whyPay({ ...work, late: true, returned: true, fees: { count: 2, minor: 150 } });
    assert.match(half, /halfPay.*lateSubmission.*repeatedReturns/);
    assert.match(fee, /inspectionFeeDeducted.*1\.50/);
    assert.deepEqual(whyPay({ ...work, kind: 'bonus' }), ['ui.settlement.bonus']);
    const { okNumber } = await load('features/account/PlanPage.tsx', stub);
    assert.deepEqual(['', '0', ' 12 ', '999', '1000', '-1', '1.5', '1e2'].map(okNumber), [true, true, true, true, false, false, false, false]);
    const { timeOk } = await load('features/client/ChangeRequest.tsx', stub);
    assert.deepEqual([timeOk(''), timeOk('3'), timeOk('3.25', { duration: 5 }), timeOk('6', { duration: 5 }), timeOk('1:20', { duration: null })], [true, false, true, false, false]);
});

test('a form the site turns away to a page the app does not have says why here; without a reason the browser opens it', async (t) => {
    const opened = [];
    place(t, '/work');
    globalThis.location.origin = 'null'; // (as in the app: app:// has no origin)
    globalThis.location.href = 'app://m3d/work?production=p1';
    globalThis.location.search = '?production=p1';
    globalThis.location.hash = '';
    let to = 'https://s.test/start?stay=1&err=There+is+nothing+to+take';
    win(t, { call: async (c, url) => { if (c === 'site.visit') return { external: to }; opened.push([c, url]); return null; } });
    const { visit, isAppPage } = await load('app/router.ts', { 'app/net.ts': 'export const encode = async (b) => ({ form: [...b] });' });
    await assert.rejects(visit('/work/next', { method: 'POST', body: new URLSearchParams() }), { message: 'There is nothing to take' });
    assert.deepEqual(opened, []);
    for (const p of ['/work', '/work/items/i1', '/plan', '/earnings', '/client', '/client/projects/p1', '/client/work', '/chat/help']) assert.ok(isAppPage(p), p);
    for (const p of ['/work/settings', '/work/manage', '/earnings/all', '/client/projects']) assert.ok(!isAppPage(p), p);
    to = 'https://s.test/start';
    await visit('/work/next', { method: 'POST', body: new URLSearchParams() });
    assert.equal(opened.length, 1);
});

test('"Question about this amount": its words are in the box of the conversation it opened, once, and never over what is written there', async (t) => {
    win(t);
    place(t, '/chat/c/help1');
    const had = globalThis.history;
    globalThis.history = { state: null, replaceState: (_s, _t, u) => { globalThis.location.search = u.split('?')[1] ? `?${u.split('?')[1]}` : ''; } };
    t.after(() => { globalThis.history = had; });
    const d = await load('features/chat/store.ts');
    globalThis.location.search = '?about=About+my+pay&x=1';
    await d.openConv('help1').catch(() => {});
    assert.deepEqual([d.chatState().drafts.help1.text, globalThis.location.search], ['About my pay', '?x=1']);
    globalThis.location.search = '?about=Another';
    await d.openConv('help1').catch(() => {});
    assert.deepEqual([d.chatState().drafts.help1.text, globalThis.location.search], ['About my pay', '']);
});
