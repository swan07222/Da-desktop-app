'use strict';

// The main process's smaller parts: transfers (two at once, speed, time left, the PC kept awake), Team now, the chat copy and
// pins, error reports (off by default, scrubbed), what-to-do hints, kept installers, the status queue while offline, file
// checks after a download, a Chinese user folder, and no log lines that could hold the site address or a token.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { createTransfers } = require('../backend/transfers/transfers');
const { createTeamNow } = require('../backend/team/teamnow');
const { createChatCache, sortConversations } = require('../backend/chat/chatcache');
const { createReporter, scrub } = require('../backend/app/reporter');
const { hintOf } = require('../backend/shared/hints');
const { errorAnswer } = require('../backend/app/guard');
const { keepInstaller, previousInstaller, keptInstallers } = require('../backend/updates/installers');
const { createNowShare } = require('../backend/studio/nowshare');
const { createApi, ApiError } = require('../backend/net/api');
const { download, digestOf, uploadResult } = require('../backend/transfers/files');
const { sitePath } = require('../backend/shared/rules');
const { chatDataForm, CHAT_FILE_MAX } = require('../backend/chat/chatform');
const { createSettings } = require('../backend/app/settings');
const { withDatabase, transaction } = require('../backend/app/database');
const { createStudio } = require('../backend/studio/studio');

const tmp = (t, prefix = 'm3d-parts-') => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const tick = () => new Promise((r) => setImmediate(r));

test('transfers: at most two move at once, the rest wait in order; the PC is kept awake while any runs', async () => {
    const busy = [];
    const tr = createTransfers({ onBusy: (b) => busy.push(b) });
    const a = tr.start('down', 'a');
    const b = tr.start('down', 'b');
    const c = tr.start('up', 'c');
    const started = [];
    for (const [t, n] of [[a, 'a'], [b, 'b'], [c, 'c']]) t.turn().then(() => started.push(n), () => started.push(`${n} stopped`));
    await tick();
    assert.deepEqual(started, ['a', 'b']);
    assert.equal(tr.get(c.id).info.state, 'queued');
    assert.deepEqual(busy, [true]);
    a.update({ state: 'done' });
    a.done();
    await tick();
    assert.deepEqual(started, ['a', 'b', 'c']);
    // one stopped while waiting never starts
    const d = tr.start('down', 'd');
    const e = tr.start('down', 'e');
    let dState = '';
    d.turn().then(() => { dState = 'ran'; }, (err) => { dState = err.stopped ? 'stopped' : 'other'; });
    tr.cancel(d.id);
    await tick();
    assert.equal(dState, 'stopped');
    for (const t of [b, c]) { t.update({ state: 'done' }); t.done(); }
    e.turn();
    await tick();
    e.update({ state: 'done' }); e.done();
    d.update({ state: 'stopped' });
    assert.equal(tr.busy(), false);
    assert.equal(busy.at(-1), false, 'awake no longer needed');
});

test('transfers: a waiting upload goes before waiting downloads; the ones running are never stopped for it', async () => {
    const tr = createTransfers();
    const a = tr.start('down', 'a');
    const b = tr.start('down', 'b');
    const c = tr.start('down', 'c');
    const d = tr.start('down', 'd');
    const u1 = tr.start('up', 'u1');
    const u2 = tr.start('up', 'u2');
    const started = [];
    for (const [t, n] of [[a, 'a'], [b, 'b'], [c, 'c'], [d, 'd'], [u1, 'u1'], [u2, 'u2']]) t.turn().then(() => started.push(n));
    await tick();
    assert.deepEqual(started, ['a', 'b'], 'the two running downloads go on');
    assert.equal(tr.get(u1.id).info.state, 'queued');
    for (const t of [a, b, u1, u2, c]) { t.update({ state: 'done' }); t.done(); await tick(); }
    assert.deepEqual(started, ['a', 'b', 'u1', 'u2', 'c', 'd'], 'uploads first (in their order), then downloads in theirs');
});

test('transfers: speed (bytes a second) and time left', async () => {
    let now = 0;
    const tr = createTransfers({ clock: () => now });
    const t = tr.start('down', 'big');
    await t.turn();
    t.update({ received: 0, total: 10_000_000 });
    now = 1000; t.update({ received: 1_000_000, total: 10_000_000 });
    now = 2000; t.update({ received: 2_000_000, total: 10_000_000 });
    const info = tr.get(t.id).info;
    assert.ok(info.speed > 900_000 && info.speed < 1_100_000, String(info.speed));
    assert.ok(info.secondsLeft >= 7 && info.secondsLeft <= 9, String(info.secondsLeft));
    t.update({ state: 'done' });
    assert.equal(tr.get(t.id).info.speed, 0);
});

test('transfers: a failed one is tried again the way it was started (waiting its turn); the old row goes; others cannot be', async () => {
    const sent = [];
    const tr = createTransfers({ send: (i) => sent.push(i), max: 1 });
    const first = tr.start('down', 'other');
    await first.turn(); // the only place is taken: the retried one has to wait
    let checks = 0;
    let say = '';
    const begin = () => tr.start('up', 'shot.zip', { taskId: 't1' }, {
        again: async () => { checks++; if (say) throw new Error(say); const n = begin(); n.turn().catch(() => {}); return { id: n.id }; }
    });
    const a = begin();
    assert.equal(a.info.canRetry, true, 'the window is told it can be tried again');
    assert.equal(sent.some((i) => 'again' in i), false, 'the way to start it again stays in the main process');
    assert.equal(tr.start('down', 'plain').info.canRetry, false);
    assert.equal(await tr.retry(a.id), null, 'not failed yet: not tried again');
    a.update({ state: 'failed', text: 'gone' });
    // a check that says no this time: the failed one stays as it was
    say = 'not yours';
    await assert.rejects(tr.retry(a.id), /not yours/);
    assert.equal(tr.get(a.id).info.state, 'failed');
    say = '';
    const out = await tr.retry(a.id);
    assert.equal(checks, 2, 'the checks ran each time');
    assert.ok(out && out.id && out.id !== a.id);
    assert.equal(tr.get(a.id), undefined, 'the failed one is off the list');
    assert.equal(tr.get(out.id).info.state, 'queued', 'it waits its turn like any other');
    assert.equal(await tr.retry(a.id), null, 'gone: nothing to try again');
    const s = tr.start('down', 'stopped', {}, { again: () => ({ id: 'x' }) });
    s.update({ state: 'stopped' });
    assert.equal(await tr.retry(s.id), null, 'stopped by the person: not tried again');
    first.update({ state: 'done' }); first.done();
});

test('team now: the site\'s list, changed live; a person who closed Studio stays as "last seen"; a tasker is told no', async () => {
    let list = [{ accountId: 'w1', name: 'W1', studioOpen: true, step: 'work', at: '2026-12-17T10:00:00.000Z' }];
    const seen = [];
    const tn = createTeamNow({ get: async () => ({ ok: true, taskers: list }), onChange: (v) => seen.push(v), clock: () => Date.parse('2026-12-17T10:01:00Z') });
    let v = await tn.fetch();
    assert.equal(v.taskers.length, 1);
    assert.equal(v.fetchedAt, '2026-12-17T10:01:00.000Z');
    tn.event({ accountId: 'w2', name: 'W2', studioOpen: true, step: 'check', checking: true, at: '2026-12-17T10:00:30.000Z' });
    tn.event({ accountId: 'w1', studioOpen: false });
    v = tn.view();
    assert.deepEqual(v.taskers.map((x) => [x.accountId, x.studioOpen]), [['w2', true], ['w1', false]]);
    assert.equal(v.taskers[1].at, '2026-12-17T10:01:00.000Z', 'last seen: when it closed');
    assert.equal(v.taskers[1].name, 'W1');
    list = [];
    v = await tn.fetch();
    assert.deepEqual(v.taskers.map((x) => x.accountId), ['w1'], 'open ones the site no longer lists go; last-seen ones stay');
    const no = createTeamNow({ get: async () => { throw new ApiError(403, 'forbidden'); } });
    assert.equal((await no.fetch()).allowed, false);
    no.event({ accountId: 'w9', studioOpen: true });
    assert.equal(no.view().taskers.length, 0);
});

test('chat copy: encrypted, per account, merged by number, gone at sign-out; pinned first then newest', (t) => {
    const dir = tmp(t);
    const safe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(`enc:${s}`), decryptString: (b) => String(b).slice(4) };
    const c = createChatCache(dir, safe);
    c.putList('a1', { conversations: [{ id: 'c1', last: { at: 10 } }, { id: 'c2', last: { at: 20 } }] });
    c.putMessages('a1', 'c1', { messages: [{ seq: 2, text: 'b' }, { seq: 1, text: 'a' }] });
    c.putMessages('a1', 'c1', { messages: [{ seq: 3, text: 'c' }, { seq: 2, text: 'b2' }] });
    assert.deepEqual(c.messages('a1', 'c1').map((m) => m.text), ['a', 'b2', 'c']);
    assert.deepEqual(c.messages('a2', 'c1'), [], 'another account sees nothing');
    assert.deepEqual(sortConversations(c.list('a2'), []), []);
    const order = sortConversations([{ id: 'c1', last: { at: 10 } }, { id: 'c2', last: { at: '2026-12-17T00:00:00Z' } }, { id: 'c3', last: { at: 30 } }], ['c1']);
    assert.deepEqual(order.map((x) => [x.id, x.pinned]), [['c1', true], ['c2', false], ['c3', false]]);
    c.clear();
    assert.equal(fs.existsSync(path.join(dir, 'chat-cache.bin')), false);
    const plain = createChatCache(dir, { isEncryptionAvailable: () => false });
    plain.putList('a1', { conversations: [{ id: 'c1' }] });
    assert.equal(plain.list('a1').length, 1, 'kept in memory');
});

test('chat copy: a group this person is out of goes from it, also from what is on disk', async (t) => {
    const dir = tmp(t);
    const safe = { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(`enc:${s}`), decryptString: (b) => String(b).slice(4) };
    const first = createChatCache(dir, safe);
    first.putList('a1', { conversations: [{ id: 'g1' }, { id: 'g2' }] });
    for (const id of ['g1', 'g2']) first.putMessages('a1', id, { messages: [{ seq: 1, text: id }] });
    await first.flush();
    const next = createChatCache(dir, safe);
    await next.remove('a1', 'g1');
    await next.remove('a1', 'nobody');
    await next.flush();
    const last = createChatCache(dir, safe);
    await last.ready('a1');
    assert.deepEqual(last.list('a1').map((c) => c.id), ['g2']);
    assert.deepEqual(last.messages('a1', 'g1'), []);
    assert.equal(last.messages('a1', 'g2').length, 1);
});

test('error reports: off by default, only signed in, scrubbed, each once, at most 10 a hour', async () => {
    const posted = [];
    let on = false;
    const r = createReporter({ on: () => on, signedIn: () => true, post: async (b) => posted.push(b), version: '1.0.0', os: 'Windows', home: 'C:\\Users\\张三' });
    assert.equal(await r.report('main', new Error('x')), false);
    on = true;
    const err = new Error('GET https://site.example.cn/g/work failed for zs@example.com with Bearer abc.def.ghi at C:\\Users\\张三\\Documents\\x.zip 10.1.2.3:8080');
    assert.equal(await r.report('main', err), true);
    assert.equal(await r.report('main', err), false, 'the same error once');
    const m = posted[0].message;
    for (const bad of ['site.example.cn', 'zs@example.com', 'abc.def.ghi', '张三', '10.1.2.3']) assert.ok(!m.includes(bad), `${bad} in ${m}`);
    assert.match(m, /~\\Documents/);
    for (let i = 0; i < 20; i++) await r.report('main', new Error(`e${i}`));
    assert.equal(posted.length, 10);
    assert.match(scrub('token=0123456789abcdef0123'), /<token>/); // gitleaks:allow synthetic token for redaction
});

test('every error says what to do next', () => {
    for (const e of [new ApiError(0, 'network'), new ApiError(403, 'password-needed'), new ApiError(409, 'http-409'), new ApiError(502, 'http-502'), new Error('boom'), { code: 'ENOSPC' }]) {
        const h = hintOf(e);
        assert.ok(h.zh && h.en, JSON.stringify(e));
    }
    assert.match(hintOf(new ApiError(0, 'network')).en, /cannot be reached.*try again/);
    // the limit the site gave with a refused chat file; Studio is not part of this app's installer
    assert.match(hintOf(new ApiError(413, 'http-413', 'file too large', { max: 20 * 1048576 })).en, /20 MB/);
    assert.match(hintOf(new ApiError(413, 'http-413', 'file too large', { max: 20 * 1048576 })).zh, /20 MB/);
    assert.match(hintOf(new ApiError(409, 'no-studio')).en, /own installer/);
    // the site's own sentence says what to do: no second one that says nearly the same. A bare code gets words
    assert.deepEqual(hintOf(new ApiError(409, 'http-409', 'This claim is no longer valid. Refresh the workbench.')), { zh: '', en: '' });
    assert.deepEqual(hintOf(new ApiError(409, 'http-409', '该镜头的领取已失效，请刷新作业台')), { zh: '', en: '' });
    assert.match(hintOf(new ApiError(409, 'http-409', 'bad method')).en, /Refresh/);
});

test('what failed is said once, in the reader\'s language, and never as a code or in a system\'s words', () => {
    const { failed, errorText, said } = require('../backend/shared/helpers');
    const { PieceError } = require('../backend/transfers/pieces');
    const { noStudio, noShot } = require('../backend/studio/errors');
    const { stopped } = require('../backend/net/response');
    const windows = (code, what) => Object.assign(new Error(`${code}: ${what}, rename 'C:\\Users\\x'`), { code });
    /** @type {Array<[any, RegExp]>} */
    const mine = [
        [new ApiError(507, 'disk-full', 'Not enough free space for the download'), /disk is full/], [windows('ENOSPC', 'no space left on device'), /disk is full/],
        // this PC could not write: the site has nothing to do with it
        [new ApiError(500, 'file-write', 'Could not write a.zip.part: EPERM'), /could not be saved/], [windows('EBUSY', 'resource busy or locked'), /in use by another program/],
        [new ApiError(422, 'bad-checksum', 'The file did not arrive whole'), /Download it again/], [new ApiError(409, 'file-changed', 'The ZIP changed. Check it again before uploading.'), /Check the shot again/],
        [new ApiError(400, 'not-zip', 'notes.txt'), /not a ZIP/], [new ApiError(422, 'not-a-shot'), /not a shot pack/], [new ApiError(401, 'signed-out'), /Sign in again/],
        [new ApiError(502, 'http-502'), /site has a problem/], [new ApiError(502, 'bad-answer', 'Invalid JSON response'), /site has a problem/], [new PieceError(507), /site has a problem/],
        [new ApiError(0, 'network', 'connection lost'), /cannot be reached/], [new PieceError(0), /cannot be reached/], [new ApiError(0, 'network', 'timeout'), /too slow/],
        [stopped(new TypeError('fetch failed')), /cannot be reached/], [stopped(new DOMException('The operation timed out', 'TimeoutError')), /too slow/],
        [stopped(Object.assign(new TypeError('fetch failed'), { cause: { code: 'CERT_HAS_EXPIRED' } })), /date or time on this PC/],
        [new ApiError(404, 'http-404', 'File not found'), /no longer there/], [new TypeError('Cannot read properties of undefined (reading \'x\')'), /did not work/], [undefined, /did not work/],
        [noStudio(), /not installed.*download it from the website/], [noShot(), /not in Studio any more/],
        [said(409, 'not-yours', '这个任务已经分给了 Li。', 'This task now belongs to Li.'), /^This task now belongs to Li\.$/]
    ];
    for (const [err, words] of mine) {
        const { text, hint } = failed(err);
        assert.equal(text, '', `${err && err.message}: said by the app alone`);
        assert.match(hint.en, words);
        assert.match(hint.zh, /[\u4e00-\u9fff].*。$/, hint.zh);
        assert.match(hint.en, /^[A-Z].*\.$/, 'a whole sentence');
        for (const x of [hint.en, hint.zh]) assert.doesNotMatch(x, /[A-Z]{5,}|HTTP|http-|fetch|connection lost|JSON|undefined|\.part|C:\\/, x);
        if (/could not be saved|in use/.test(hint.en)) assert.doesNotMatch(hint.en, /\bsite\b/);
        assert.deepEqual([errorText(err, 'en'), errorText(err, 'zh')], [hint.en, hint.zh]);
        // the same from a call: its own words or the ones for its kind, not both
        const { error } = errorAnswer(err);
        assert.equal(Boolean(error.en) !== Boolean(error.hint.en), true, 'one of the two');
        assert.equal(error.en || error.hint.en, hint.en);
    }
    // the site says why itself: that, and nothing after it
    for (const err of [new ApiError(403, 'http-403', 'You are not a member of this group any more'), new PieceError(409, 'This task is approved')]) {
        assert.deepEqual(failed(err), { text: err.message, hint: { zh: '', en: '' }, status: err.status });
        assert.equal(errorText(err, 'zh'), err.message);
    }
});

test('the download folder can be changed; one that takes no files is refused at once, and "Retry" goes into the new one', async (t) => {
    const { createTransferFlow } = require('../backend/transfers/transferflow');
    const { partOf } = require('../backend/transfers/files');
    const [one, two] = [tmp(t), tmp(t)];
    const data = {};
    const notes = [];
    let picked = [one];
    let up = false;
    const Notification = Object.assign(class { constructor(o) { notes.push(o); } on() {} show() {} }, { isSupported: () => true });
    const api = {
        account: () => ({ id: 'A' }), downloadScope: () => 'scope', sessionSignal: () => new AbortController().signal,
        authed: async () => (up ? new Response('whole', { headers: { 'content-length': '5' } }) : new Response('{"error":"no"}', { status: 403, headers: { 'content-type': 'application/json' } }))
    };
    const flow = createTransferFlow({
        api, settings: { site: () => 'https://s.test', get: (k, d) => data[k] ?? d, set: (k, v) => { data[k] = v; } }, send() {}, refreshTray() {},
        T: () => ({ downloadFailed: '下载失败', downloaded: '下载完成' }), lang: () => 'zh', icon: () => null, notifyOn: () => true
    }, {
        app: { getPath: () => one }, powerSaveBlocker: { start: () => 1, stop() {} }, Notification,
        dialog: { showOpenDialog: async () => (picked ? { canceled: false, filePaths: picked } : { canceled: true, filePaths: [] }) }
    });
    t.after(() => flow.transferList.reset());
    const ended = async (id) => { while (['queued', 'running', 'retry'].includes(flow.transferList.get(id).info.state)) await new Promise((r) => setTimeout(r, 5)); return flow.transferList.get(id).info; };
    // the first download asks, later ones do not
    const { id } = await flow.startDownload({ urlPath: '/f', name: 'a.zip', fallbackName: '' });
    assert.equal((await ended(id)).state, 'failed');
    assert.equal(data.downloadDir, one);
    assert.deepEqual(fs.readdirSync(one), [], 'nothing of the try whether files can be saved there');
    assert.match(notes[0].body, /^a\.zip: 你的账号没有这个权限/, 'the notification speaks the app\'s language');
    // changed: not to a folder that takes no files; nothing chosen keeps the old one
    picked = [path.join(one, 'not-there')];
    await assert.rejects(flow.downloadDir(true), (e) => e.code === 'not-writable' && /Choose another/.test(e.en) && Boolean(e.zh));
    picked = null;
    assert.equal(await flow.downloadDir(true), '');
    assert.equal(data.downloadDir, one);
    picked = [two];
    assert.equal(await flow.downloadDir(true), two);
    // tried again: into the new folder, and the half file in the old one goes
    const half = partOf(api, '/f', one, 'a.zip');
    fs.writeFileSync(half, 'wh');
    up = true;
    const next = await flow.transferList.retry(id);
    assert.equal((await ended(next.id)).path, path.join(two, 'a.zip'));
    while (fs.existsSync(half)) await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual([fs.readdirSync(one), fs.readdirSync(two)], [[], ['a.zip']]);
});

test('installers kept for going back: the two newest, and the newest older than this version', async (t) => {
    const dir = tmp(t);
    const src = path.join(dir, 'x.exe');
    fs.writeFileSync(src, 'exe');
    const keep = path.join(dir, 'installers');
    for (const v of ['1.0.1', '1.0.2', '1.0.3']) assert.equal(await keepInstaller(keep, src, v), true);
    assert.deepEqual(keptInstallers(keep).map((x) => x.version), ['1.0.3', '1.0.2']);
    assert.equal(previousInstaller(keep, '1.0.3').version, '1.0.2');
    assert.equal(previousInstaller(keep, '1.0.2'), null);
    assert.equal(await keepInstaller(keep, src, '../evil'), false);
    assert.equal(await keepInstaller(keep, path.join(dir, 'missing.exe'), '1.0.4'), false);
    assert.equal(keptInstallers(keep).length, 2);
    assert.deepEqual(fs.readdirSync(keep).filter((n) => n.endsWith('.part')), [], 'no half copy left');
});

test('status reports while the site cannot be reached: tried again, and only the latest is sent', async () => {
    let t = 0;
    const timers = [];
    const sent = [];
    let up = false;
    const share = createNowShare({
        post: async (b) => { if (!up) throw new ApiError(0, 'network'); sent.push(b); },
        siteOf: () => ({ taskId: 'task-1', code: 'SH1' }), signedIn: () => true, clock: () => t,
        setTimer: (fn, ms) => { const x = { fn, at: t + ms }; timers.push(x); return x; },
        clearTimer: (x) => { const i = timers.indexOf(x); if (i >= 0) timers.splice(i, 1); }
    });
    const pass = async (ms) => {
        const end = t + ms;
        for (;;) {
            timers.sort((a, b) => a.at - b.at);
            const next = timers[0];
            if (!next || next.at > end) break;
            timers.shift();
            t = Math.max(t, next.at);
            next.fn();
            for (let i = 0; i < 5; i++) await tick();
        }
        t = end;
    };
    share.studio(true);
    share.update({ package: 'p1_t001-1', step: 'work', active: false });
    await pass(10);
    share.update({ package: 'p1_t001-1', step: 'check', active: false });
    await pass(10);
    up = true;
    await pass(120_000);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].step, 'check');
});

/** A site serving one file, with or without its SHA-256 */
function fileSite(t, body, headers) {
    const server = http.createServer((req, res) => {
        if (req.url === '/api/v1/auth/login') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, accessToken: 'T', refreshToken: 'R', account: { id: 'a', status: 'active' } })); }
        res.writeHead(200, { 'content-length': String(body.length), 'content-disposition': 'attachment; filename="p1_t001-1.zip"', ...headers });
        res.end(body);
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
        t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
        let kept = null;
        const api = createApi({ site: () => `http://127.0.0.1:${server.address().port}`, version: '1', store: { load: () => kept, save: (v) => { kept = v; }, clear: () => { kept = null; } } });
        resolve(api);
    }));
}

test('after a download: its SHA-256 is checked when the site names it; a file that differs is removed', async (t) => {
    const body = Buffer.from('zip bytes here');
    const sha = crypto.createHash('sha256').update(body).digest();
    const good = await fileSite(t, body, { 'x-content-sha256': sha.toString('hex'), 'x-m3d-version': 's-7' });
    await good.login('a@x.test', 'p');
    const dir = tmp(t);
    const names = [];
    const versions = [];
    const file = await download(good, { path: '/g/work/tasks/t1/download', dir, onName: (n) => names.push(n), onVersion: (v) => versions.push(v) });
    assert.deepEqual(versions, ['s-7'], 'the site\'s X-M3D-Version is handed on');
    assert.equal(fs.readFileSync(file, 'utf8'), 'zip bytes here');
    assert.deepEqual(names, ['p1_t001-1.zip']);
    const bad = await fileSite(t, body, { 'repr-digest': `sha-256=:${Buffer.alloc(32).toString('base64')}:` });
    await bad.login('a@x.test', 'p');
    const dir2 = tmp(t);
    await assert.rejects(download(bad, { path: '/x', dir: dir2 }), (e) => e.code === 'bad-checksum');
    assert.deepEqual(fs.readdirSync(dir2), [], 'nothing left behind');
    assert.equal(digestOf(new Headers({ digest: `SHA-256=${sha.toString('base64')}` })), sha.toString('hex'));
});

test('a Chinese user folder: settings, downloads and Studio\'s list work in it', async (t) => {
    const dir = tmp(t, 'm3d-用户-张三-');
    const s = createSettings(path.join(dir, 'AppData', 'Model3D'));
    s.set('pcName', '工作站一号');
    assert.equal(createSettings(path.join(dir, 'AppData', 'Model3D')).get('pcName'), '工作站一号');
    const api = await fileSite(t, Buffer.from('数据'), {});
    await api.login('a@x.test', 'p');
    const out = path.join(dir, '下载');
    fs.mkdirSync(out);
    const file = await download(api, { path: '/g/work/tasks/t1/download', dir: out });
    assert.equal(fs.readFileSync(file, 'utf8'), '数据');
    const root = path.join(dir, 'Documents', 'Model3D Studio');
    const shot = path.join(root, 'jobs', 'p1_t001-1');
    fs.mkdirSync(path.join(shot, 'target'), { recursive: true });
    fs.mkdirSync(path.join(shot, 'model_3d'), { recursive: true });
    fs.writeFileSync(path.join(shot, 'target', 'original.mp4'), 'v');
    fs.writeFileSync(path.join(shot, 'model_3d', 'p1_t001-1.blend'), 'b');
    const studio = createStudio({ root });
    studio.setSite('p1_t001-1', { taskId: 't1', org: 'g', code: '镜头一', version: 'v3', mode: 'fix' });
    const listed = studio.list().shots;
    assert.equal(listed.length, 1);
    assert.equal(listed[0].status, 'new');
    assert.deepEqual([listed[0].site.code, listed[0].site.version, listed[0].site.mode], ['镜头一', 'v3', 'fix']);
});

test('round 3 site routes: the window may use the new app routes; the reviewer\'s page data stays closed', () => {
    for (const [kind, url] of [['GET', '/api/v1/app/features'], ['GET', '/api/v1/app/scores?weeks=8'], ['GET', '/api/v1/app/day?date=2026-12-17'],
        ['file', '/api/v1/app/day.csv?date=2026-12-17'], ['POST', '/api/v1/app/errors'], ['file', '/reviewer/tasks/p-20261201-abcdef-T001/package'],
        ['file', '/team/review/tasks/t1/package']]) assert.ok(sitePath(kind, url), `${kind} ${url}`);
    for (const [kind, url] of [['page', '/reviewer/tasks/t1'], ['GET', '/reviewer/tasks/t1'], ['GET', '/api/v1/app/day.csv'], ['file', '/reviewer/tasks/t1']]) {
        assert.equal(sitePath(kind, url), '', `${kind} ${url}`);
    }
});

test('an upload sends what Studio\'s last check said (score, outcome, checker, Studio version), and unchecked=1 when confirmed', async (t) => {
    const root = tmp(t);
    const shot = path.join(root, 'jobs', 'p1_t001-1');
    for (const d of ['target', 'model_3d', 'work']) fs.mkdirSync(path.join(shot, d), { recursive: true });
    fs.writeFileSync(path.join(shot, 'target', 'original.mp4'), 'v');
    fs.writeFileSync(path.join(shot, 'model_3d', 'p1_t001-1.blend'), 'b');
    fs.writeFileSync(path.join(shot, 'work', 'state.json'), JSON.stringify({ last: { outcome: 'problems', score: 3.5 } }));
    fs.mkdirSync(path.join(root, 'app'), { recursive: true });
    fs.writeFileSync(path.join(root, 'app', 'version.json'), JSON.stringify({ tool: '1.4.0', qc: '0.9.7' }));
    const studio = createStudio({ root });
    const fields = studio.checkFields('p1_t001-1');
    assert.deepEqual(fields, { studioOutcome: 'failed', studioScore: 3.5, studioChecker: '0.9.7', studioVersion: '1.4.0' });
    assert.deepEqual(studio.checkFields('nope_t1-1'), {});

    const forms = [];
    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
            if (req.url === '/api/v1/auth/login') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, accessToken: 'T', refreshToken: 'R', account: { id: 'a', status: 'active' } })); }
            forms.push(new URLSearchParams(body));
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'stop-here' }));
        });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
    let kept = null;
    const api = createApi({ site: () => `http://127.0.0.1:${server.address().port}`, version: '1', store: { load: () => kept, save: (v) => { kept = v; }, clear: () => { kept = null; } } });
    await api.login('a@x.test', 'p');
    const zip = path.join(root, 'p1_t001-1.zip');
    fs.writeFileSync(zip, 'PK zip');
    await assert.rejects(uploadResult(api, { org: 'g', taskId: 't1', file: zip, fields }));
    await assert.rejects(uploadResult(api, { org: 'g', taskId: 't1', file: zip, fields: { ...fields, studioScore: 5000, studioChecker: 'bad name!', unchecked: true } }));
    assert.deepEqual([forms[0].get('studioScore'), forms[0].get('studioOutcome'), forms[0].get('studioChecker'), forms[0].get('studioVersion'), forms[0].get('unchecked')],
        ['3.5', 'failed', '0.9.7', '1.4.0', null]);
    assert.deepEqual([forms[1].get('studioScore'), forms[1].get('studioChecker'), forms[1].get('unchecked')], [null, null, '1'], 'bad values are left out');
});

test('a pasted image: the same multipart message as a picked file, with text, shots and @mentions; size limits kept', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const { form, name, size } = chatDataForm('c1', { name: '', type: 'image/png', bytes: png, text: 'look @lead', shots: ['t1'], mentions: ['lead', 'lead', 'w2'] });
    assert.match(name, /^pasted-.*\.png$/);
    assert.equal(size, 7);
    assert.equal(form.get('cid'), 'c1');
    assert.equal(form.get('text'), 'look @lead');
    assert.deepEqual(form.getAll('mentions'), ['lead', 'w2']);
    assert.deepEqual(form.getAll('shots'), ['t1']);
    const file = form.get('file');
    assert.equal(file.type, 'image/png');
    assert.deepEqual(new Uint8Array(await file.arrayBuffer()), png);
    // an ArrayBuffer works too; the name the window gave is kept (cleaned)
    assert.equal(chatDataForm('', { name: 'a/b.txt', bytes: png.buffer }).name, 'a_b.txt');
    assert.throws(() => chatDataForm('c1', { bytes: new Uint8Array(0) }), (e) => e.status === 400);
    assert.throws(() => chatDataForm('c1', { bytes: 'text' }), (e) => e.status === 400);
    assert.throws(() => chatDataForm('c1', { bytes: png, mentions: Array.from({ length: 21 }, (_, i) => `a${i}`) }), (e) => e.status === 400);
    assert.throws(() => chatDataForm('c1', { bytes: png, shots: ['../x'] }), (e) => e.status === 400);
    assert.throws(() => chatDataForm('c1', { bytes: new Uint8Array(CHAT_FILE_MAX + 1) }), (e) => e.status === 413 && e.code === 'file-too-large' && Boolean(e.zh));
});

test('the main process writes no log lines (they could hold the site address, a token or a file\'s contents)', () => {
    const dir = path.join(__dirname, '..', 'backend');
    // every file of the main process, in all its folders, and the preload
    const files = fs.readdirSync(dir, { recursive: true }).map((n) => path.join(dir, n))
        .filter((p) => p.endsWith('.js'));
    assert.ok(files.length > 30, 'the main process files were found');
    for (const f of files) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /console\.(log|info|warn|error|debug)\(/, f);
    assert.match(fs.readFileSync(path.join(dir, 'updates', 'updates.js'), 'utf8'), /autoUpdater\.logger = null/);
});

const { createSessionStore } = require('../backend/net/session-store');
/** safeStorage as Electron 45 has it: async calls, and a value sealed with an old key says so */
const asyncSafe = () => ({
    sealed: 0,
    isEncryptionAvailable: () => true,
    encryptString: () => { throw new Error('sync encrypt used'); },
    decryptString: () => { throw new Error('sync decrypt used'); },
    async encryptStringAsync(s) { this.sealed += 1; return Buffer.from(`v2:${s}`); },
    async decryptStringAsync(b) { const t = String(b); return { result: t.slice(3), shouldReEncrypt: t.startsWith('v1:') }; }
});

test('chat copy: read and written the async way, one write when it settles, none after sign-out', async (t) => {
    const dir = tmp(t);
    const safe = asyncSafe();
    fs.writeFileSync(path.join(dir, 'chat-cache.bin'), `v1:${JSON.stringify({ account: 'a1', conversations: [{ id: 'c1' }], messages: { c1: [{ seq: 1, text: 'old' }] } })}`);
    // A slow disk can outlast the test's 20 ms debounce before ready()
    // returns. Advance the clock only after the intended burst of changes.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const c = createChatCache(dir, safe, { saveMs: 20 });
    c.putMessages('a1', 'c1', { messages: [{ seq: 2, text: 'new' }] });
    await c.ready('a1');
    assert.deepEqual(c.messages('a1', 'c1').map((m) => m.text), ['old', 'new'], 'what was kept, merged under what came since');
    assert.deepEqual(c.list('a1').map((x) => x.id), ['c1']);
    c.putMessages('a1', 'c1', { messages: [{ seq: 3, text: 'x' }] });
    c.putMessages('a1', 'c1', { messages: [{ seq: 4, text: 'y' }] });
    const file = path.join(dir, 'chat-cache.bin');
    const rows = () => withDatabase(dir, db => db.prepare('SELECT payload FROM chat_cache ORDER BY slot').all()
        .map(row => Buffer.from(row.payload).toString()));
    assert.equal(safe.sealed, 0);
    t.mock.timers.tick(20);
    await c.flush();
    assert.equal(fs.existsSync(file), false);
    assert.equal(safe.sealed, 2, 'one list and one thread sealed once each for the whole burst');
    const saved = rows();
    assert.equal(saved.length, 2);
    for (const row of saved) assert.match(row, /^v2:/);
    assert.deepEqual(JSON.parse(saved[1].slice(3)).items.map(m => m.seq), [1, 2, 3, 4]);
    const restarted = createChatCache(dir, safe);
    await restarted.ready('a1');
    assert.deepEqual(restarted.messages('a1', 'c1').map(m => m.seq), [1, 2, 3, 4]);
    assert.deepEqual(restarted.list('a1'), [{ id: 'c1' }]);
    c.putMessages('a1', 'c1', { messages: [{ seq: 5, text: 'z' }] });
    c.clear();
    t.mock.timers.tick(80);
    await tick();
    assert.equal(safe.sealed, 2, 'sign-out cancels the pending write');
    assert.deepEqual(rows(), []);
    assert.equal(fs.existsSync(path.join(dir, 'chat-cache.bin')), false, 'a write after sign-out never brings the copy back');
});

test('SQLite chat rows are isolated by site and account, bounded, and only changed threads are sealed again', async t => {
    const dir = tmp(t);
    const safe = asyncSafe();
    const site = () => 'https://one.test';
    const c = createChatCache(dir, safe, { site });
    c.putList('a', { conversations: [{ id: 'c1' }, { id: 'c2' }] });
    c.putMessages('a', 'c1', { messages: Array.from({ length: 120 }, (_, n) => ({ seq: n + 1 })) });
    c.putMessages('a', 'c2', { messages: [{ seq: 1, text: 'hello' }] });
    await c.flush();
    assert.equal(safe.sealed, 3);
    const other = createChatCache(dir, safe, { site: () => 'https://two.test' });
    await other.ready('a');
    assert.deepEqual(other.list('a'), []);
    assert.deepEqual(other.messages('a', 'c2'), []);
    const next = createChatCache(dir, safe, { site });
    await next.ready('b');
    assert.deepEqual(next.list('b'), []);
    await next.ready('a');
    assert.equal(next.messages('a', 'c1').length, 100);
    assert.equal(next.messages('a', 'c1')[0].seq, 21);
    next.putMessages('a', 'c2', { messages: [{ seq: 2, text: 'world' }] });
    await next.flush();
    assert.equal(safe.sealed, 4);
    const restarted = createChatCache(dir, safe, { site });
    restarted.putList('a', { conversations: [] });
    await restarted.ready('a');
    assert.deepEqual(restarted.list('a'), [], 'a fresh empty list wins over the cached list');
    assert.deepEqual(restarted.messages('a', 'c2').map(m => m.text), ['hello', 'world']);
    restarted.clear();
});

test('no SQLite chat persistence without encryption or after sign-out during encryption', async t => {
    const dir = tmp(t);
    const none = createChatCache(dir, { isEncryptionAvailable: () => false });
    none.putMessages('a', 'c', { messages: [{ seq: 1, text: 'private' }] });
    await none.flush();
    assert.deepEqual(fs.readdirSync(dir), []);
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const safe = asyncSafe();
    safe.encryptStringAsync = async () => { started.resolve(); return release.promise; };
    const c = createChatCache(dir, safe);
    c.putList('a', { conversations: [{ id: 'c1' }] });
    const pending = c.flush();
    await started.promise;
    c.clear();
    release.resolve(Buffer.from('sealed'));
    await pending;
    assert.equal(withDatabase(dir, db => db.prepare('SELECT count(*) AS n FROM chat_cache').get().n), 0);
});

test('a busy SQLite database during sign-out is cleared before the next session can read or save chat', async t => {
    const dir = tmp(t);
    const safe = asyncSafe();
    const c = createChatCache(dir, safe);
    c.putList('a', { conversations: [{ id: 'old' }] });
    await c.flush();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    withDatabase(dir, db => transaction(db, () => c.clear()));
    await c.ready('a');
    assert.deepEqual(c.list('a'), []);
    c.putList('a', { conversations: [{ id: 'new' }] });
    t.mock.timers.tick(3000);
    await c.flush();
    const restarted = createChatCache(dir, safe);
    await restarted.ready('a');
    assert.deepEqual(restarted.list('a'), [{ id: 'new' }]);
});

test('session store: read the async way at start, sealed again with a new key, nothing written back after sign-out', async (t) => {
    const dir = tmp(t);
    const safe = asyncSafe();
    fs.writeFileSync(path.join(dir, 'session.bin'), `v1:${JSON.stringify({ refresh: 'R1', account: { id: 'a1' } })}`);
    const s = createSessionStore(dir, safe);
    assert.equal((await s.ready()).refresh, 'R1');
    await s.flush();
    assert.match(fs.readFileSync(path.join(dir, 'session.bin'), 'utf8'), /^v2:/);
    assert.equal(s.load().refresh, 'R1');
    s.save({ refresh: 'R2' });
    s.clear();
    await s.flush();
    assert.equal(fs.existsSync(path.join(dir, 'session.bin')), false);
    assert.equal(s.load(), null);
    const none = createSessionStore(tmp(t), safe);
    assert.equal(await none.ready(), null);
});

test('sign-out discards old retry actions, late progress and queued work', async () => {
    const tr = createTransfers({ max: 1 });
    const failed = tr.start('up', 'private.zip', {}, { again: () => assert.fail('stale retry') });
    failed.update({ state: 'failed' });
    const active = tr.start('down', 'active.zip');
    await active.turn();
    const queued = tr.start('down', 'waiting.zip');
    const waiting = queued.turn();
    tr.reset();
    await assert.rejects(waiting, { stopped: true });
    assert.ok(active.signal.aborted);
    active.update({ state: 'done' });
    assert.deepEqual(tr.list(), []);
    assert.equal(await tr.retry(failed.id), null);
    active.done();
    const next = tr.start('up', 'next.zip');
    await next.turn();
    next.done();
    assert.equal(tr.running(), 0);
});

test('pending transfers survive other sites and accounts and resume only once for their owner', async () => {
    const { createTransferFlow } = require('../backend/transfers/transferflow');
    let account = 'B', site = 'https://one.test';
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pending-'));
    const pending = { task: { account: 'A', dir, name: 'a.zip', urlPath: '/g/work/tasks/t1/download', at: Date.now() } };
    const flow = createTransferFlow({
        settings: { site: () => site, get: () => pending, set: () => {} },
        api: { account: () => ({ id: account }), authed: () => assert.fail('cancelled before dispatch') },
        send() {}, refreshTray() {}
    }, { powerSaveBlocker: { start: () => 1, stop() {} }, Notification: { isSupported: () => false } });
    try {
        flow.resumePending();
        assert.equal(pending.task.site, site);
        account = 'A';
        site = 'https://two.test';
        flow.resumePending();
        assert.equal(flow.transferList.list().length, 0);
        site = 'https://one.test';
        flow.resumePending();
        flow.resumePending();
        assert.equal(flow.transferList.list().length, 1);
        flow.stopForSignOut();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(pending.task.account, 'A');
        assert.deepEqual(flow.transferList.list(), []);
    } finally { fs.rmdirSync(dir); }
});

test('a pending list that is not one (a damaged settings value) never stops a sign-in', () => {
    const { createTransferFlow } = require('../backend/transfers/transferflow');
    for (const kept of ['x', 5, [1], null, true]) {
        const flow = createTransferFlow({
            settings: { site: () => 'https://one.test', get: () => kept, set: () => {} },
            api: { account: () => ({ id: 'A' }) }, send() {}, refreshTray() {}
        }, { powerSaveBlocker: { start: () => 1, stop() {} }, Notification: { isSupported: () => false } });
        assert.doesNotThrow(() => flow.resumePending(), JSON.stringify(kept));
        assert.equal(flow.transferList.list().length, 0);
    }
});

test('pause frees the slot, resume respects the new limit and cancellation ends a paused transfer', async () => {
    const q = createTransfers({ max: 1 });
    const a = q.start('up', 'result.zip');
    let attempts = 0;
    const work = a.run(signal => new Promise((resolve, reject) => {
        attempts++;
        signal.addEventListener('abort', () => reject(new Error('interrupted')), { once: true });
    })).finally(a.done);
    await new Promise(r => setImmediate(r));
    const b = q.start('down', 'shot.zip');
    const turn = b.turn();
    assert.ok(q.pause(a.id, true));
    await turn;
    assert.equal(q.running(), 1);
    assert.ok(a.info.paused);
    assert.ok(q.pause(a.id, false));
    assert.equal(attempts, 1);
    assert.throws(() => q.setLimit(10), RangeError);
    q.setLimit(2);
    await new Promise(r => setImmediate(r));
    assert.equal(attempts, 2);
    q.setLimit(1);
    assert.equal(q.running(), 2);
    assert.ok(q.pause(a.id, true));
    await new Promise(r => setImmediate(r));
    q.cancel(a.id);
    await assert.rejects(work, { stopped: true });
    b.done();
    assert.equal(q.running(), 0);
});

test('history is isolated across accounts, omits file paths and preserves recoverable tasks across restarts', () => {
    const { createHistory } = require('../backend/transfers/history');
    let entries = [], user = 'A';
    const api = { account: () => ({ id: user }), downloadScope: () => 'site/' + user };
    const settings = { get: () => entries, set: (_, v) => { entries = v; } };
    const history = createHistory(settings, api);
    const queue = createTransfers();
    const task = queue.start('up', 'shot.zip', { taskId: 't1', path: 'private/directory' });
    history.record(task.info);
    assert.deepEqual(history.list(queue), []);
    queue.reset();
    user = 'B';
    assert.deepEqual(history.list(queue), []);
    history.clear(queue);
    user = 'A';
    const [old] = createHistory(settings, api).list(queue);
    assert.equal(old.state, 'interrupted');
    assert.equal(old.path, undefined);
    history.record({ ...task.info, id: 'next', state: 'done' });
    assert.deepEqual(history.list(queue).map(x => x.state), ['done']);
});

test('returned shots stay available until publication and recover after a failed unpack', (t) => {
    const { stageReplacement } = require('../backend/studio/repairs');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const pkg = 'p1_t001-1';
    const original = path.join(root, 'jobs', pkg);
    const staged = path.join(root, pkg + '-repair.zip');
    fs.mkdirSync(original, { recursive: true });
    fs.writeFileSync(path.join(original, 'work.blend'), 'local edits');
    assert.throws(() => stageReplacement(root, pkg, staged));
    assert.ok(fs.existsSync(original));
    fs.writeFileSync(staged, 'invalid zip');
    const backup = stageReplacement(root, pkg, staged);
    assert.ok(fs.existsSync(backup.target));
    backup.restore();
    assert.equal(fs.readFileSync(path.join(original, 'work.blend'), 'utf8'), 'local edits');
    assert.ok(!fs.existsSync(backup.target));
    fs.writeFileSync(staged, 'second attempt');
    const next = stageReplacement(root, pkg, staged);
    fs.mkdirSync(original);
    fs.writeFileSync(path.join(original, 'work.blend'), 'new edits');
    next.restore();
    assert.equal(fs.readFileSync(path.join(original, 'work.blend'), 'utf8'), 'new edits');
});

test('restart after a repair swap restores the shot and retains both archives', (t) => {
    const { recoverRepairs, stageReplacement } = require('../backend/studio/repairs');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-crash-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const pkg = 'p1_t001-1';
    const original = path.join(root, 'jobs', pkg);
    const staged = path.join(root, pkg + '-repair.zip');
    fs.mkdirSync(original, { recursive: true });
    fs.writeFileSync(path.join(original, 'work.blend'), 'local edits');
    fs.writeFileSync(staged, 'incoming');
    const active = stageReplacement(root, pkg, staged);
    recoverRepairs(root);
    assert.ok(fs.existsSync(active.target));
    active.restore();
    // A separate process exits between publish and unpack, leaving no live owner.
    fs.writeFileSync(staged, 'replacement');
    const script = 'require(process.argv[1]).stageReplacement(...process.argv.slice(2))';
    require('child_process').execFileSync(process.execPath, ['-e', script, require.resolve('../backend/studio/repairs'), root, pkg, staged]);
    assert.ok(!fs.existsSync(original));
    recoverRepairs(root);
    recoverRepairs(root);
    assert.equal(fs.readFileSync(path.join(original, 'work.blend'), 'utf8'), 'local edits');
    const aside = path.join(root, 'previous-shots');
    assert.deepEqual(fs.readdirSync(aside).map(n => fs.readFileSync(path.join(aside, n), 'utf8')).sort(), ['incoming', 'replacement']);
    fs.writeFileSync(staged, 'successful');
    const next = stageReplacement(root, pkg, staged);
    fs.mkdirSync(original);
    next.commit();
    recoverRepairs(root);
    assert.ok(fs.existsSync(original));
    assert.equal(fs.readdirSync(aside).filter(n => n.endsWith('.pending')).length, 0);
});

test('conversation order preserves ties, pin order and the source objects', () => {
    const list = [{ id: 'a', last: { createdAt: '2026-02-01' } }, { id: 'b', at: 1 },
        { id: 'c', updatedAt: '2026-02-01' }, { id: 'd', at: 'unknown' }];
    const sorted = sortConversations(list, ['d', 'b']);
    assert.deepEqual(sorted.map(c => c.id), ['d', 'b', 'a', 'c']);
    assert.deepEqual(list.map(c => c.id), ['a', 'b', 'c', 'd']);
    assert.ok(list.every(c => !Object.hasOwn(c, 'pinned')));
});

test('report fields scrub quoted secrets, including short values and error locations', async () => {
    let sent;
    const report = createReporter({ on: () => true, signedIn: () => true, post: async data => { sent = data; } });
    await report.report('https://example.test/private', new Error('{"password":"short value","refreshToken":"abc"}'));
    assert.doesNotMatch(JSON.stringify(sent), /example\.test|short value|abc/);
});

test('transfers: a tracked download stopped while waiting its turn reads stopped, not failed', async () => {
    const { trackTransfer } = require('../backend/transfers/track');
    const list = createTransfers({ max: 1 });
    const first = list.start('down', 'first');
    await first.turn();
    const waiting = trackTransfer(list.start, 'second', async () => 'never', { studioUpdate: true });
    const id = list.list()[1].id;
    list.cancel(id);
    await assert.rejects(waiting);
    assert.equal(list.get(id).info.state, 'stopped');
    first.done();
});
