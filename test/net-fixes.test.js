'use strict';

// The sign-in, the files and the settings when things go wrong half-way: the site in trouble at start, a download stopped at its
// very end, a list cleared, a check that refuses an upload later, a sign-out in the middle of a write
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const crypto = require('crypto');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { createApi, ApiError } = require('../backend/net/api');
const { openStream } = require('../backend/net/stream');
const { createGrants } = require('../backend/net/upload');
const { createSessionStore } = require('../backend/net/session-store');
const { createSettings } = require('../backend/app/settings');
const { createDrafts, MAX_DRAFTS } = require('../backend/app/drafts');
const { createProtocol } = require('../backend/app/protocol');
const { withDatabase } = require('../backend/app/database');
const { download, partOf } = require('../backend/transfers/files');
const { createTransferFlow } = require('../backend/transfers/transferflow');

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'm3d-net-')); t.after(() => fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })); return d; };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const until = async (ok) => { for (let i = 0; i < 400 && !ok(); i++) await tick(5); assert.ok(ok()); };
const safe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s).reverse(), decryptString: (b) => Buffer.from(b).reverse().toString() };
const ACCOUNT = { id: 'a1', status: 'active' };
const keptStore = () => { let v = { refresh: 'R', account: ACCOUNT }; return { load: () => v, save: (x) => { v = x; }, clear: () => { v = null; } }; };
const electron = { powerSaveBlocker: { start: () => 1, stop() {} }, Notification: { isSupported: () => false } };

test('at start the site in trouble (408, 429, 5xx) opens the app with the kept sign-in, as offline does; a refusal does not', async () => {
    for (const status of [408, 429, 500, 502, 503]) {
        const api = createApi({ fetch: async () => new Response('<html>busy', { status }), site: () => 'https://s.test', version: '1', store: keptStore() });
        assert.deepEqual(await api.resume(), { account: ACCOUNT, offline: true }, String(status));
        assert.equal(api.signedIn(), true);
    }
    const refused = createApi({ fetch: async () => new Response('{}', { status: 401 }), site: () => 'https://s.test', version: '1', store: keptStore() });
    assert.equal(await refused.resume(), null);
});

test('messages and files on their way count as sending; other calls do not', async () => {
    const waiting = [];
    const api = createApi({ fetch: () => new Promise((r) => waiting.push(r)), site: () => 'https://s.test', version: '1', store: keptStore() });
    api.refresh = async () => true;
    const answer = () => new Response('{"ok":true,"accessToken":"T","refreshToken":"R2"}', { headers: { 'content-type': 'application/json' } });
    const login = api.login('a', 'b');
    await until(() => waiting.length === 1);
    waiting.shift()(answer());
    await login;
    const all = [
        api.get('/x'), api.post('/chat/api/c/c1/read'),
        api.post('/chat/api/c/c1/messages', { text: 'hi' }),
        api.form('/briefs/b1/sample', new FormData()),
        api.call('POST', '/x', () => new Blob(['x']).stream())
    ];
    await until(() => waiting.length === 5);
    assert.equal(api.sending(), 3);
    for (const r of waiting) r(answer());
    await Promise.all(all);
    assert.equal(api.sending(), 0);
});

test('a picture or video may take as long as it needs, but not stop coming: nor the answer never begin', async () => {
    let options;
    const slow = (gap, n) => ({ authed: async (_, o) => {
        options = o;
        let i = 0;
        return new Response(new ReadableStream({ async pull(c) { if (i++ >= n) return c.close(); await tick(gap); c.enqueue(new Uint8Array(10)); } }), { headers: { 'content-type': 'video/mp4' } });
    } });
    const r = await openStream(slow(20, 10), '/v', { headerMs: 50, idleMs: 100 });
    assert.equal((await r.arrayBuffer()).byteLength, 100, '200 ms in all, over both limits');
    assert.equal(options.timeoutMs, 0);
    assert.equal(options.signal.aborted, false);
    // paused: nothing is asked for, so no clock runs
    const paused = (await openStream(slow(1, 3), '/v', { idleMs: 30 })).body.getReader();
    await paused.read();
    await tick(80);
    assert.equal((await paused.read()).done, false);
    await assert.rejects((await openStream(slow(200, 2), '/v', { idleMs: 30 })).arrayBuffer(), { code: 'network' });
    const never = { authed: (_, o) => new Promise((_r, no) => o.signal.addEventListener('abort', () => no(o.signal.reason))) };
    await assert.rejects(openStream(never, '/v', { headerMs: 20 }), { name: 'TimeoutError' });
    // what the window shows goes this way
    const p = createProtocol({ api: { ...slow(1, 1), account: () => ACCOUNT, accessToken: () => 'T' }, win: null });
    assert.equal((await p.serveUi(new Request('app://m3d/chat/files/c1/7'))).status, 200);
    assert.equal(options.timeoutMs, 0);
});

/** A stored file with a date and its hash, Range with If-Range */
function stored(data) {
    const s = { ranges: [], stamp: 'Mon, 01 Dec 2025 00:00:00 GMT', data };
    s.authed = async (_, { headers }) => {
        s.ranges.push(headers.Range);
        const h = { 'last-modified': s.stamp, 'x-content-sha256': crypto.createHash('sha256').update(s.data).digest('hex') };
        const from = headers.Range && headers['If-Range'] === s.stamp ? Number(/\d+/.exec(headers.Range)[0]) : 0;
        if (from >= s.data.length) return new Response(null, { status: 416 });
        return new Response(s.data.subarray(from), from
            ? { status: 206, headers: { ...h, 'content-range': `bytes ${from}-${s.data.length - 1}/${s.data.length}`, 'content-length': String(s.data.length - from) } }
            : { headers: { ...h, 'content-length': String(s.data.length) } });
    };
    return s;
}

test('a download stopped while it was being checked asks for its last byte only, and starts again when the site has another file', async (t) => {
    for (const changed of [false, true]) {
        const dir = tmp(t);
        const site = stored(crypto.randomBytes(4 * 1024 * 1024));
        const c = new AbortController();
        await assert.rejects(download(site, { path: '/f', dir, name: 'a.zip', signal: c.signal, onProgress: (got, total) => { if (got === total) setImmediate(() => c.abort()); } }));
        assert.equal(fs.statSync(partOf(site, '/f', dir, 'a.zip')).size, site.data.length, 'all of it is there');
        if (changed) Object.assign(site, { data: crypto.randomBytes(1000), stamp: 'Tue, 02 Dec 2025 00:00:00 GMT' });
        site.ranges.length = 0;
        const file = await download(site, { path: '/f', dir, name: 'a.zip', wait: async () => {} });
        assert.deepEqual(site.ranges, [`bytes=${4 * 1024 * 1024 - 1}-`]);
        assert.ok(fs.readFileSync(file).equals(site.data));
    }
});

test('a finished file another program holds for a moment is renamed a little later', async (t) => {
    const dir = tmp(t);
    const rename = fsp.rename;
    let tries = 0;
    t.mock.method(fs.promises, 'rename', (...a) => (++tries < 3 ? Promise.reject(Object.assign(new Error('held'), { code: 'EPERM' })) : rename(...a)));
    const waits = [];
    const file = await download(stored(Buffer.from('zip')), { path: '/f', dir, name: 'a.zip', wait: async (ms) => { waits.push(ms); } });
    assert.equal(fs.readFileSync(file, 'utf8'), 'zip');
    assert.deepEqual(waits, [200, 500]);
});

function flowOf(api, data = {}, more = {}) {
    const settings = { site: () => 'https://s.test', get: (k, d) => (k in data ? data[k] : d), set: (k, v) => { data[k] = v; } };
    const sent = [];
    const flow = createTransferFlow({ api: { account: () => ACCOUNT, ...api }, settings, send: (_, x) => sent.push(x), refreshTray() {}, T: () => ({}), icon: () => null, notifyOn: () => false, ...more }, electron, { resultStep: 1 });
    return { flow, sent, data };
}

test('a download cancelled before it ran again after a restart, or cleared from the list after it failed, leaves nothing behind', async (t) => {
    const dir = tmp(t);
    const api = { authed: () => new Promise(() => {}) };
    const urlPath = '/chat/files/c1/7';
    const part = partOf({}, urlPath, dir, 'big.zip');
    const half = () => { fs.writeFileSync(part, 'half'); fs.writeFileSync(`${part}.json`, '{}'); };
    half();
    const pending = () => ({ k: { urlPath, dir, name: 'big.zip', account: 'a1', site: 'https://s.test', at: Date.now(), paused: true } });
    const a = flowOf(api, { pendingDownloads: pending() });
    a.flow.resumePending();
    const [info] = a.flow.transferList.list();
    assert.equal(info.paused, true);
    a.flow.transferList.cancel(info.id);
    await until(() => !fs.existsSync(part) && !fs.existsSync(`${part}.json`));
    assert.deepEqual(a.data.pendingDownloads, {});

    // failed on the network: kept for the next sign-in, until the person clears it
    half();
    const b = flowOf({ authed: async () => { throw new ApiError(0, 'no-site'); } }, { pendingDownloads: { k: { ...pending().k, paused: false } } });
    b.flow.resumePending();
    await until(() => b.flow.transferList.list()[0]?.state === 'failed');
    assert.equal(Object.keys(b.data.pendingDownloads).length, 1);
    b.flow.transferList.clear();
    assert.deepEqual(b.data.pendingDownloads, {});
    await until(() => !fs.existsSync(part));
});

test('the same file into the same folder is one download while it is coming; another file, folder, or one that ended is its own', async (t) => {
    const [dir, other] = [tmp(t), tmp(t)];
    const { flow } = flowOf({ downloadScope: () => 's', authed: (_u, o) => new Promise((_ok, no) => { o.signal.addEventListener('abort', () => no(o.signal.reason), { once: true }); }) });
    t.after(() => flow.transferList.reset());
    const get = (urlPath, to) => flow.runDownload({ urlPath, dir: to, name: 'a.zip' }).id;
    const one = get('/f', dir);
    assert.equal(get('/f', dir), one);
    assert.notEqual(get('/f', other), one);
    const waiting = get('/g', dir);
    assert.equal(flow.transferList.get(waiting).info.state, 'queued');
    assert.equal(get('/g', dir), waiting, 'one that waits its turn counts too');
    flow.transferList.cancel(one);
    await until(() => flow.transferList.get(one).info.state === 'stopped');
    assert.notEqual(get('/f', dir), one);
});

test('uploads: a ZIP and a file for a task say the same as they go: how much was there, a wait, and on again', async (t) => {
    const file = path.join(tmp(t), 'p1_t001-1.zip');
    fs.writeFileSync(file, '1234567890');
    for (const [way, begin] of [['zip', (f) => f.startUpload('g', 't', file)], ['file', (f) => f.startTaskFile('i1', file)]]) {
        t.mock.timers.enable({ apis: ['setTimeout'] });
        let have = 4;
        let dropped = false;
        const { flow, sent } = flowOf({
            sessionSignal: () => new AbortController().signal, call: async (_m, url) => (url.endsWith('/finish') ? { state: 'done', ok: true } : { id: 'u1', received: have, chunk: 3 }),
            authed: async (_u, o) => {
                if (!dropped) { dropped = true; return new Response('', { status: 503 }); }
                have += o.body.length;
                return Response.json({ received: have });
            }
        });
        const { id } = begin(flow);
        const now = () => flow.transferList.get(id).info.state;
        const reach = async (state) => { for (let i = 0; i < 5000 && now() !== state; i++) await new Promise((r) => { setImmediate(r); }); assert.equal(now(), state, way); };
        await reach('retry');
        t.mock.timers.tick(3000);
        await reach('done');
        t.mock.timers.reset();
        const steps = sent.filter((x) => x.id === id).map((x) => [x.state, x.received, x.pct, x.text, Boolean(x.resumed)].join(' ')).filter((x, i, all) => x !== all[i - 1]);
        assert.deepEqual(steps, ['queued 0 0  false', 'running 0 0  false', 'running 4 40  true', 'retry 4 40 3 true', 'running 4 40  true', 'running 7 70  true', 'running 10 99  true', 'done 10 100  true'], way);
    }
});

test('an upload the site refuses in its check becomes a failed transfer, and what came after it is told the result', async (t) => {
    const file = path.join(tmp(t), 'p1_t001-1.zip');
    fs.writeFileSync(file, 'zip');
    const run = (answers) => {
        const asked = [];
        const told = [];
        const f = flowOf({
            call: async (_m, url) => (url.endsWith('/finish') ? { state: 'queued' } : { id: 'up1', received: 3, chunk: 3 }),
            get: async (url) => { asked.push(url); const x = answers.shift(); if (x instanceof Error) throw x; return x; }
        });
        f.flow.startUpload('g', 't1', file, async () => (end) => { told.push(end); });
        return { ...f, asked, told };
    };
    const bad = run([{ state: 'checking' }, new ApiError(502, 'x'), { state: 'done', ok: false, text: 'too dark' }]);
    await until(() => bad.told.length === 1);
    assert.equal(bad.asked.length, 3);
    assert.equal(bad.asked[0], '/g/work/tasks/t1/uploads/up1');
    assert.deepEqual(bad.told, [{ state: 'done', ok: false, text: 'too dark' }]);
    const last = bad.flow.transferList.list()[0];
    assert.equal(last.state, 'failed');
    assert.equal(last.text, 'too dark');
    assert.equal(last.result.waiting, false);

    const good = run([{ state: 'done', ok: true }]);
    await until(() => good.told.length === 1);
    assert.equal(good.flow.transferList.list()[0].state, 'done');
    assert.equal(good.flow.transferList.list()[0].result.waiting, false);
});

test('the site\'s own answers about an upload: "ok: false" while its check waits is no refusal, and one the check refuses is told', async (t) => {
    const file = path.join(tmp(t), 'p1_t001-1.zip');
    fs.writeFileSync(file, 'zip');
    const asked = [];
    let checks = [];
    const json = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });
    // as the site answers (backend/src/modules/review/routes/team-fix-uploads.js, workbench/routes/uploads.js)
    const fetch = async (url, o = {}) => {
        const at = new URL(url).pathname;
        asked.push(`${o.method || 'GET'} ${at}`);
        if (at.endsWith('/refresh')) return json({ ok: true, accessToken: 'T', refreshToken: 'R2', account: ACCOUNT });
        if (at.endsWith('/uploads')) return json({ id: 'up1', received: 0, chunk: 8 });
        if (at.endsWith('/pack')) return json({ received: 3 });
        if (at.endsWith('/finish')) return json({ id: 'up1', name: 'p1_t001-1.zip', state: 'queued', ok: false, text: '' });
        return json(checks.shift());
    };
    const api = createApi({ fetch, site: () => 'https://s.test', version: '1', store: keptStore() });
    const run = async (answers) => {
        checks = answers;
        const told = [];
        const { flow } = flowOf(api);
        flow.startUpload('g', 't1', file, async () => (end) => { told.push(end); }, {}, null, '', '/team/review/tasks/t1');
        await until(() => told.length || flow.transferList.list()[0]?.state === 'failed');
        return { last: flow.transferList.list()[0], told };
    };
    const good = await run([{ id: 'up1', state: 'checking', ok: false, text: '' }, { id: 'up1', state: 'done', ok: true, text: 'Uploaded' }]);
    assert.deepEqual([good.last.state, good.told], ['done', [{ state: 'done', ok: true, text: 'Uploaded' }]]);
    assert.ok(asked.includes('POST /team/review/tasks/t1/uploads/up1/finish'));
    const bad = await run([{ id: 'up1', state: 'failed', ok: false, text: 'too dark' }]);
    assert.deepEqual([bad.last.state, bad.last.text, bad.told.length], ['failed', 'too dark', 1]);
    // any other "ok: false" is still a refusal
    checks = [{ ok: false, message: 'no' }];
    await assert.rejects(api.get('/x'), /no/);
});

test('a failed transfer says no bare code', async (t) => {
    const file = path.join(tmp(t), 'p1_t001-1.zip');
    fs.writeFileSync(file, 'zip');
    for (const [err, text] of [[new ApiError(400), ''], [new ApiError(400, 'bad-answer'), ''], [new ApiError(400, 'x', 'The video is too dark'), 'The video is too dark']]) {
        const { flow } = flowOf({ call: async () => { throw err; } });
        flow.startUpload('g', 't1', file);
        await until(() => flow.transferList.list()[0]?.state === 'failed');
        const end = flow.transferList.list()[0];
        assert.equal(end.text, text);
        assert.equal(Boolean(end.hint.zh && end.hint.en), !text, 'the site\'s reason, or words of the app');
    }
});

test('a broken database does not bring back the settings of long ago, and the old file stays', (t) => {
    const dir = tmp(t);
    const old = path.join(dir, 'settings.json');
    fs.writeFileSync(old, JSON.stringify({ siteUrl: 'https://old.test' }));
    assert.equal(createSettings(dir).site(), 'https://old.test', 'the first import');
    createSettings(dir).setSite('https://new.test');
    fs.writeFileSync(path.join(dir, 'desktop.sqlite'), Buffer.alloc(8192, 7));
    assert.equal(createSettings(dir, { siteUrl: 'https://built.test' }).site(), 'https://built.test');
    assert.ok(fs.existsSync(old));
});

test('the kept sign-in does not come back when the sign-out falls into its write, or the file was held for a moment', async (t) => {
    const dir = tmp(t);
    const file = path.join(dir, 'session.bin');
    const rename = fsp.rename;
    const s = createSessionStore(dir, safe);
    const m = t.mock.method(fsp, 'rename', (...a) => { const p = rename(...a); s.clear(); return p; });
    s.save({ refresh: 'R' });
    await s.flush();
    m.mock.restore();
    assert.equal(fs.existsSync(file), false);

    s.save({ refresh: 'R' });
    await s.flush();
    assert.equal(fs.existsSync(file), true);
    const held = t.mock.method(fs, 'rmSync', () => { throw Object.assign(new Error('held'), { code: 'EBUSY' }); });
    s.clear();
    held.mock.restore();
    await s.flush();
    assert.equal(fs.existsSync(file), false);
});

test('drafts: kept encrypted for one account and site, bounded, written at quit and gone after sign-out', async (t) => {
    const dir = tmp(t);
    createSettings(dir);
    let site = 'https://one.test';
    const open = () => createDrafts(dir, safe, { site: () => site, saveMs: 5 });
    const a = open();
    a.set('A', 'c1', 'half a message');
    a.set('A', 'c2', 'x');
    a.set('A', 'c2', '  ');
    a.set('A', 'c3', 'y'.repeat(9000));
    a.flush();
    const raw = withDatabase(dir, (db) => Buffer.from(db.prepare('SELECT payload FROM chat_drafts').get().payload));
    assert.equal(raw.includes('half a message'), false);
    const kept = await open().list('A');
    assert.deepEqual(Object.keys(kept), ['c1', 'c3']);
    assert.equal(kept.c3.length, 4000);
    assert.deepEqual(await open().list('B'), {});
    site = 'https://two.test';
    assert.deepEqual(await open().list('A'), {});
    site = 'https://one.test';

    // typed before the kept ones were read: the newer text wins, one emptied stays empty
    const b = open();
    b.set('A', 'c1', '');
    b.set('A', 'c4', 'new');
    assert.deepEqual(Object.keys(await b.list('A')), ['c3', 'c4']);
    await tick(40);
    assert.deepEqual(Object.keys(await open().list('A')), ['c3', 'c4']);
    for (let i = 0; i < MAX_DRAFTS + 20; i++) b.set('A', `n${i}`, 'z');
    assert.equal(Object.keys(await b.list('A')).length, MAX_DRAFTS);
    b.clear();
    await tick(40);
    assert.deepEqual(await open().list('A'), {});
});

test('chat.pickFile: gives the file\'s name, size, type and path, which chat.sendData may then send; nothing is sent', async (t) => {
    const load = Module._load;
    Module._load = function (name, ...rest) { return name === 'electron' ? {} : load.call(this, name, ...rest); };
    t.after(() => { Module._load = load; });
    const file = path.join(tmp(t), 'a photo.PNG');
    fs.writeFileSync(file, 'png!');
    const grants = createGrants();
    const empty = path.join(tmp(t), 'empty.txt');
    fs.writeFileSync(empty, '');
    let picked = [file];
    const h = require('../backend/handlers/chat')({
        api: { sessionSignal: () => new AbortController().signal, call: () => assert.fail('sent') }, grants, pickFiles: async () => picked,
        said: (status, code, zh, en) => Object.assign(new ApiError(status, code, en), { zh, en })
    });
    const photo = { path: file, name: 'a photo.PNG', size: 4, type: 'image/png' };
    assert.deepEqual(await h['chat.pickFile'](), { files: [photo] });
    assert.equal(grants.has(file), true);
    picked = [empty, file];
    const some = await h['chat.pickFile']();
    assert.deepEqual([some.files, some.failed.en], [[photo], 'This file is empty.'], 'one that cannot be sent does not stop the others');
    picked = [];
    assert.deepEqual(await h['chat.pickFile'](), { cancelled: true });
    picked = ['\\\\server\\share\\a.png'];
    await assert.rejects(h['chat.pickFile'](), { code: 'not-local' });
});
