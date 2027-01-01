'use strict';

// Every kind of download the window starts, against a fake site on a real local port, through the real api.js (fetch,
// Bearer, no Origin) and files.js: task ZIPs and packs, results, chat files, brief files; the site's gates (no password yet,
// two-step sign-in) said in words; the site's addresses the window may name (backend/shared/rules.js sitePath).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createApi } = require('../backend/net/api');
const { ApiError } = require('../backend/net/response');
const { download, partPath } = require('../backend/transfers/files');
const { sitePath } = require('../backend/shared/rules');
const { markFromInternet } = require('../backend/shared/fsutil');
const { tmp } = require('./kit');

const ACCOUNT = { id: 'a1', status: 'active', roles: ['tasker_online'], orgId: 'g' };

/** A fake site: answers like the website does for these addresses, only to Bearer T1 */
function fakeSite(t, { gate = '' } = {}) {
    const seen = [];
    const files = {
        '/g/work/tasks/t1/download': ['p1_t001-1.zip', 'starter zip bytes'],
        '/g/work/tasks/t2/package': ['p1_t002-1.zip', 'client pack bytes'],
        '/g/work/tasks/t3/result': ['p1_t003-1.zip', 'uploaded result bytes'],
        '/dispatch/projects/p1/tasks/t3/result': ['p1_t003-1.zip', 'uploaded result bytes'],
        '/chat/files/c1/7': ['notes 中文.txt', 'chat file bytes'],
        '/briefs/b1/file/docs/0': ['brief.pdf', 'brief bytes'],
        '/dispatch/briefs/b1/file/docs/0': ['brief.pdf', 'brief bytes']
    };
    const server = http.createServer((req, res) => {
        const u = new URL(req.url, 'http://x');
        seen.push({ range: req.headers.range, ifRange: req.headers['if-range'], path: u.pathname + u.search, auth: req.headers.authorization || '', origin: req.headers.origin, client: req.headers['x-m3d-client'] });
        const send = (status, body, headers = {}) => { res.writeHead(status, headers); res.end(body); };
        if (req.method === 'POST' && u.pathname === '/api/v1/auth/login') return send(200, JSON.stringify({ ok: true, accessToken: 'T1', refreshToken: 'R1', account: ACCOUNT }), { 'content-type': 'application/json' });
        if (req.headers.authorization !== 'Bearer T1') return send(302, '', { location: `/login?next=${encodeURIComponent(u.pathname)}` });
        if (gate === 'password') return send(302, '', { location: `/account/password?next=${encodeURIComponent(u.pathname)}` });
        if (gate === 'two-step') return send(302, '', { location: '/account?twofactor=required#twostep' });
        if (u.pathname === '/g/work/tasks/t2/can-download.json') return send(404, JSON.stringify({ ok: false, gone: false, error: '服务器上找不到原片' }), { 'content-type': 'application/json' });
        if (u.pathname === '/g/work/tasks/t9/download') return send(409, JSON.stringify({ ok: false, error: '已由 w1 领取' }), { 'content-type': 'application/json' });
        const f = files[u.pathname];
        if (!f) return send(404, 'Not found', { 'content-type': 'text/plain' });
        if (u.pathname.startsWith('/chat/files/') && u.searchParams.get('download') !== '1') return send(200, f[1], { 'content-type': 'image/png' });
        const body = Buffer.from(f[1]);
        const range = /^bytes=(\d+)-$/.exec(req.headers.range || '');
        const at = range ? Number(range[1]) : 0;
        send(range ? 206 : 200, body.subarray(at), {
            'content-type': 'application/octet-stream', 'content-length': String(body.length - at), 'accept-ranges': 'bytes', etag: '"brief-1"',
            ...(range ? { 'content-range': `bytes ${at}-${body.length - 1}/${body.length}` } : {}),
            'content-disposition': `attachment; filename="${encodeURIComponent(f[0]).replace(/%/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f[0])}`
        });
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
        t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
        resolve({ base: `http://127.0.0.1:${server.address().port}`, seen });
    }));
}

function appFor(site) {
    let kept = null;
    const store = { load: () => kept, save: (v) => { kept = v; }, clear: () => { kept = null; } };
    return createApi({ site: () => site.base, version: '1.2.3', store });
}

test('every download kind, signed in with Bearer and the desktop header, no Origin; the site\'s file name is kept', async (t) => {
    const site = await fakeSite(t);
    const api = appFor(site);
    const dir = tmp(t);
    await api.login('a@x.test', 'pw');
    const kinds = [
        ['task ZIP (work.download)', '/g/work/tasks/t1/download', 'p1_t001-1.zip', 'starter zip bytes'],
        ['client pack (work.toStudio)', '/g/work/tasks/t2/package', 'p1_t002-1.zip', 'client pack bytes'],
        ['result (owner)', '/g/work/tasks/t3/result', 'p1_t003-1.zip', 'uploaded result bytes'],
        ['result (dispatch)', '/dispatch/projects/p1/tasks/t3/result', 'p1_t003-1 (1).zip', 'uploaded result bytes'],
        ['chat file (chat.download)', '/chat/files/c1/7?download=1', 'notes 中文.txt', 'chat file bytes'],
        ['brief file (briefs.file)', '/briefs/b1/file/docs/0?dl=1', 'brief.pdf', 'brief bytes']
    ];
    for (const [what, url, name, bytes] of kinds) {
        const p = sitePath('file', url);
        assert.equal(p, url, `${what}: an address the window may name`);
        const file = await download(api, { path: p, dir });
        assert.equal(path.basename(file), name, what);
        assert.equal(fs.readFileSync(file, 'utf8'), bytes, what);
    }
    const sent = site.seen.filter((s) => s.path !== '/api/v1/auth/login');
    assert.ok(sent.every((s) => s.auth === 'Bearer T1' && s.client === 'desktop/1.2.3' && s.origin === undefined));
    assert.equal(fs.readdirSync(dir).some((n) => n.endsWith('.part')), false, 'no part file left');
});

test('two downloads of one name that end at the same moment both stay, each under its own name', async (t) => {
    const site = await fakeSite(t);
    const api = appFor(site);
    const dir = tmp(t);
    await api.login('a@x.test', 'pw');
    // both have looked for a free name before either file gets it; then one gets it just after the other
    const { rename } = fs.promises;
    const both = Promise.withResolvers();
    let asked = 0;
    let before = both.promise;
    t.mock.method(fs.promises, 'rename', (from, to) => {
        asked += 1;
        if (asked === 2) both.resolve();
        before = before.then(() => rename(from, to));
        return before;
    });
    const files = await Promise.all([['/g/work/tasks/t1/download', 'Same.zip'], ['/g/work/tasks/t2/package', 'same.zip']].map(([path_, name]) => download(api, { path: path_, dir, name })));
    assert.deepEqual(files.map((f) => fs.readFileSync(f, 'utf8')), ['starter zip bytes', 'client pack bytes']);
    assert.deepEqual(fs.readdirSync(dir).length, 2);
});

test('a download resumes from the part on disk (Range)', async (t) => {
    const site = await fakeSite(t);
    const api = appFor(site);
    const dir = tmp(t);
    await api.login('a@x.test', 'pw');
    const part = partPath(dir, 'brief.pdf', JSON.stringify([api.downloadScope(), '/briefs/b1/file/docs/0?dl=1']));
    fs.writeFileSync(part, 'brief');
    fs.writeFileSync(part + '.json', JSON.stringify({ etag: '"brief-1"', total: 11 }));
    const file = await download(api, { path: '/briefs/b1/file/docs/0?dl=1', dir, name: 'brief.pdf' });
    assert.equal(fs.readFileSync(file, 'utf8'), 'brief bytes');
    assert.equal(site.seen.at(-1).range, 'bytes=5-');
    assert.equal(site.seen.at(-1).ifRange, '"brief-1"');
    assert.equal(site.seen.at(-1).path, '/briefs/b1/file/docs/0?dl=1');
});

/** The mark Windows keeps on a file from the internet ('' when it has none) */
const markOf = (file) => { try { return fs.readFileSync(`${file}:Zone.Identifier`, 'utf8'); } catch (_) { return ''; } };
/** Does this folder's drive keep such marks? (NTFS does; FAT32, exFAT and many network shares do not, nor does any other system) */
function keepsMarks(dir) {
    if (process.platform !== 'win32') return false;
    const probe = path.join(dir, 'probe.txt');
    try { fs.writeFileSync(probe, ''); fs.writeFileSync(`${probe}:Zone.Identifier`, 'x'); return true; } catch (_) { return false; } finally { fs.rmSync(probe, { force: true }); }
}

test('a downloaded file is marked as one from the internet (Windows, zone 3); what goes into Studio\'s folders is not', async (t) => {
    const site = await fakeSite(t);
    const api = appFor(site);
    const dir = tmp(t);
    await api.login('a@x.test', 'pw');
    const marked = [];
    const brief = await download(api, { path: '/briefs/b1/file/docs/0?dl=1', dir, markFile: async (f) => { marked.push(path.basename(f)); return markFromInternet(f); } });
    assert.deepEqual(marked, ['brief.pdf'], 'marked once it has its name');
    // (tostudio.js and studio/review.js ask with mark: false)
    const shot = await download(api, { path: '/g/work/tasks/t2/package', dir, mark: false, markFile: async (f) => { marked.push(path.basename(f)); return true; } });
    assert.deepEqual(marked, ['brief.pdf'], 'not asked for a shot that goes into Studio');
    assert.equal(await markFromInternet(brief, 'linux'), false, 'only Windows has the mark');
    if (!keepsMarks(dir)) return t.diagnostic('this folder\'s drive keeps no Zone.Identifier: the mark itself was not read');
    assert.equal(markOf(brief), '[ZoneTransfer]\r\nZoneId=3\r\n');
    assert.equal(fs.readFileSync(brief, 'utf8'), 'brief bytes', 'the file itself is as it came');
    assert.equal(markOf(shot), '');
    // a chat file, asked for as the window does: marked without a word from the caller
    const chat = await download(api, { path: '/chat/files/c1/7?download=1', dir });
    assert.match(markOf(chat), /^\[ZoneTransfer\]\r\nZoneId=3\r\n$/);
});

test('a drive that cannot keep the mark still gets the download', async (t) => {
    const site = await fakeSite(t);
    const api = appFor(site);
    const dir = tmp(t);
    await api.login('a@x.test', 'pw');
    for (const markFile of [async () => { throw Object.assign(new Error('no streams here'), { code: 'EINVAL' }); }, () => { throw new Error('at once'); }]) {
        const file = await download(api, { path: '/briefs/b1/file/docs/0?dl=1', dir, markFile });
        assert.equal(fs.readFileSync(file, 'utf8'), 'brief bytes');
    }
    // the real one, on a file that is not there: false, never thrown
    assert.equal(await markFromInternet(path.join(dir, 'no such folder', 'x.pdf')), false);
    assert.equal(fs.readdirSync(dir).some((n) => n.endsWith('.part') || n.endsWith('.json')), false, 'no part file left');
});

test('refusals come back in the site\'s words; the password and two-step gates say what to do', async (t) => {
    const site = await fakeSite(t);
    const api = appFor(site);
    const dir = tmp(t);
    await api.login('a@x.test', 'pw');
    await assert.rejects(download(api, { path: '/g/work/tasks/t9/download', dir }), (e) => e.status === 409 && /w1/.test(e.message));
    await assert.rejects(api.get('/g/work/tasks/t2/can-download.json'), (e) => e.status === 404 && e.data.gone === false, 'a shot with only a pack: not gone');

    for (const [gate, code, page] of [['password', 'password-needed', '/account/password'], ['two-step', 'two-factor-needed', '/account?twofactor=required']]) {
        const gated = await fakeSite(t, { gate });
        const a = appFor(gated);
        await a.login('a@x.test', 'pw');
        await assert.rejects(download(a, { path: '/g/work/tasks/t1/download', dir }), (e) => e.status === 403 && e.code === code && e.zh && e.en && e.data.page === page, gate);
        await assert.rejects(a.page('/g/work'), (e) => e.code === code, `${gate}: a page`);
        await assert.rejects(a.get('/chat/api/unread'), (e) => e.code === code, `${gate}: a call`);
    }
});

test('signed out, no download leaves the computer', async (t) => {
    const site = await fakeSite(t);
    const api = appFor(site);
    await assert.rejects(download(api, { path: '/g/work/tasks/t1/download', dir: tmp(t) }), (e) => e.code === 'offline-mode');
    assert.equal(site.seen.length, 0);
});

test('site addresses: what the app\'s screens use (messages, tasks, Studio, meetings, team now); nothing else, never a path trick', () => {
    const ok = [
        ['page', '/g/work'], ['page', '/g/work/fix'], ['page', '/g/work/completed'], ['page', '/g/work/tasks/p1-T001'], ['page', '/chat'],
        ['page', '/chat/c/c1'], ['page', '/notices'], ['page', '/briefs/b1'], ['page', '/meet'], ['form', '/g/work/claim'],
        ['form', '/g/work/tasks/t1/appeal?tab=fix'], ['GET', '/g/work/live.json?tab=todo'], ['GET', '/g/work/tasks/t1/row?tab=fix'],
        ['GET', '/chat/api/c/c1/messages?before=9'], ['GET', '/chat/api/c/c1/messages/4'], ['GET', '/chat/api/search?q=a%20b'],
        ['GET', '/api/v1/app/now'], ['GET', '/meet/api/rooms'], ['POST', '/chat/api/c/c1/messages'], ['POST', '/chat/api/c/c1/typing'],
        ['POST', '/chat/api/c/c1/messages/3/translate'], ['POST', '/chat/api/calls/k1/join'], ['GET', '/notices/api/pending'],
        ['PUT', '/chat/api/quick-replies'], ['file', '/g/work/tasks/t1/download'], ['file', '/g/work/tasks/t1/package'],
        ['file', '/g/work/tasks/t1/result'], ['file', '/dispatch/projects/p1/tasks/t1/result'],
        ['file', '/dispatch/projects/p1/tasks/t1/result/entry?path=model_3d%2Fa.blend&s=s1&dl=1'], ['file', '/team/review/tasks/t1/package'],
        ['file', `/g/work/download-all.zip?ids=${'p1-T001,'.repeat(500)}`], ['file', '/chat/files/c1/3?download=1'], ['file', '/briefs/b1/file/docs/0?dl=1'],
        ['media', '/g/work/tasks/t1/thumb'], ['media', '/g/work/tasks/t1/preview?v=2'], ['media', '/chat/files/c1/3'], ['file', '/earnings/statements/s1/download']
    ];
    for (const [kind, url] of ok) assert.ok(sitePath(kind, url), `${kind} ${url.slice(0, 80)}`);
    assert.equal(sitePath('page', '/g/work/'), '/g/work', 'a trailing slash is dropped');
    const bad = [
        // the rest of the website opens in the browser
        ['page', '/'], ['page', '/admin'], ['page', '/dispatch'], ['page', '/dispatch/projects/p1'], ['page', '/account/password'],
        ['form', '/admin/people/a1/roles'], ['POST', '/reviewer/tasks/t1/decision'], ['GET', '/notices/api?limit=30'], ['POST', '/notices/api/read'],
        ['GET', '/g/work/tasks/t1/rowx'], ['media', '/g/work'],
        // tricks
        ['page', 'https://evil.test/'], ['page', '//evil.test/x'], ['page', '/\\evil.test'], ['page', 'g/work'], ['page', ''], ['page', '/g/../chat'],
        ['page', '/g/./work'], ['page', '/g/%2e%2e/chat'], ['page', '/g%2fwork'], ['page', '/g%5cwork'], ['page', '/g%00/work'], ['page', '/g work'],
        ['page', '/g\nwork'], ['page', '/g//work'], ['page', '/中/work'], ['file', `/g/work/tasks/t1/download?${'a'.repeat(20_001)}`],
        ['page', '/login'], ['form', '/logout'], ['POST', '/api/v1/auth/refresh'], ['GET', '/api/v1/auth/me'], ['GET', '/live/ws'],
        ['DELETE', '/chat/api/quick-replies'], ['other', '/g/work'], ['page', null], ['page', 5]
    ];
    for (const [kind, url] of bad) assert.equal(sitePath(kind, url), '', `${kind} ${String(url).slice(0, 80)}`);
});

test('large transfer survives disconnection in both directions, then switches accounts', { timeout: 30000 }, async (t) => {
    const crypto = require('crypto');
    const { uploadResult } = require('../backend/transfers/files');
    const dir = tmp(t);
    const total = 32 * 1024 * 1024;
    const block = crypto.randomBytes(1024 * 1024);
    const full = crypto.createHash('sha256');
    for (let i = 0; i < 32; i++) full.update(block);
    const digest = full.digest('hex');
    const uploaded = crypto.createHash('sha256');
    let received = 0, dropped = false, offset = 0, attempts = 0, account = '';
    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, 'http://localhost');
        const json = (data) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = Buffer.concat(chunks);
        if (url.pathname.endsWith('/login')) {
            account = JSON.parse(body).email;
            return json({ account: { id: account }, accessToken: account, refreshToken: account });
        }
        if (req.headers.authorization !== 'Bearer ' + account) { res.writeHead(403); res.end(); return; }
        if (url.pathname.endsWith('/logout')) return json({ ok: true });
        if (url.pathname.endsWith('/me')) return json({ account: { id: account } });
        if (url.pathname.endsWith('/uploads')) return json({ id: 'batch', chunk: block.length, received });
        if (url.pathname.endsWith('/pack')) {
            const start = Number(url.searchParams.get('offset'));
            if (start !== received) { res.writeHead(409, { 'content-type': 'application/json' }); res.end(JSON.stringify({ received })); return; }
            if (crypto.createHash('sha256').update(body).digest('hex') !== req.headers['x-piece-sha256']) {
                res.writeHead(422); res.end(); return;
            }
            uploaded.update(body);
            received += body.length;
            if (!dropped && received >= 2 * block.length) { dropped = true; req.socket.destroy(); return; }
            return json({ received });
        }
        if (url.pathname.endsWith('/finish')) return json({ ok: true, state: 'done' });
        offset = Number(/bytes=(\d+)-/.exec(req.headers.range || '')?.[1] || 0);
        res.writeHead(offset ? 206 : 200, {
            'content-length': total - offset, 'x-content-sha256': digest,
            ...(offset ? { 'content-range': `bytes ${offset}-${total - 1}/${total}` } : {})
        });
        if (!attempts++) {
            res.write(block, () => setTimeout(() => res.destroy(), 30));
            return;
        }
        for (let at = offset; at < total; at += block.length - at % block.length) res.write(block.subarray(at % block.length));
        res.end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const api = appFor({ base: 'http://127.0.0.1:' + server.address().port });
    await api.login('first', 'local');
    const wait = async () => {};
    const file = await download(api, { dir, path: '/shot', name: 'large.zip', wait });
    assert.ok(offset > 0);
    assert.equal(fs.statSync(file).size, total);
    const result = await uploadResult(api, { file, org: 'g', taskId: 't', wait });
    assert.equal(result.ok, true);
    assert.ok(dropped);
    assert.equal(received, total);
    assert.equal(uploaded.digest('hex'), digest);
    const scope = api.downloadScope();
    await api.logout();
    await api.login('second', 'local');
    assert.notEqual(api.downloadScope(), scope);
    assert.equal((await api.me()).id, 'second');
});

test('a hard process exit leaves a resumable file for the same account and site', { timeout: 20000 }, async t => {
    const { spawn } = require('child_process');
    const dir = tmp(t);
    const payload = Buffer.alloc(1024 * 1024, 17);
    const headers = { etag: '"restart-1"', 'content-length': String(payload.length) };
    const server = http.createServer((req, res) => {
        res.writeHead(200, headers);
        res.write(payload.subarray(0, 65536));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const site = 'http://127.0.0.1:' + server.address().port;
    const code = `
        const { download } = require('./backend/transfers/files');
        const api = { downloadScope: () => 'owner', authed: (url, opts) => fetch(process.argv[1] + url, opts) };
        download(api, { dir: process.argv[2], name: 'shot.zip', path: '/shot' }).catch(() => process.exit(2));
    `;
    const child = spawn(process.execPath, ['-e', code, site, dir], { cwd: path.resolve(__dirname, '..'), windowsHide: true });
    t.after(() => { if (child.exitCode === null && !child.killed) child.kill(); });
    const exit = new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });
    const part = partPath(dir, 'shot.zip', JSON.stringify(['owner', '/shot']));
    const deadline = Date.now() + 12000;
    while ((fs.statSync(part, { throwIfNoEntry: false })?.size || 0) < 65536 && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(fs.statSync(part).size, 65536);
    child.kill('SIGKILL');
    await exit;
    const api = {
        downloadScope: () => 'owner',
        authed: async (_, opts) => {
            assert.equal(opts.headers.Range, 'bytes=65536-');
            assert.equal(opts.headers['If-Range'], headers.etag);
            return new Response(payload.subarray(65536), { status: 206, headers: {
                etag: headers.etag, 'content-range': 'bytes 65536-1048575/1048576'
            } });
        }
    };
    const file = await download(api, { path: '/shot', dir, name: 'shot.zip' });
    assert.deepEqual(fs.readFileSync(file), payload);
});

test('a paused download stays paused after a restart and can finish through the transfer controls', { timeout: 20000 }, async t => {
    const { createTransferFlow } = require('../backend/transfers/transferflow');
    const handlers = require('../backend/handlers/transfer');
    const { need } = require('../backend/shared/helpers');
    const dir = tmp(t);
    const data = {};
    const settings = { site: () => 'https://example.test', get: (key, fallback) => data[key] ?? fallback,
        set: (key, value) => { data[key] = structuredClone(value); } };
    let requests = 0;
    const urlPath = '/g/work/tasks/t1/download';
    const api = {
        account: () => ACCOUNT, downloadScope: () => 'scope',
        get: async (address) => { assert.equal(address, '/g/work/tasks/t1/row'); return { claim: 'mine', state: 'todo' }; },
        authed: async (_, { signal, headers }) => {
            requests++;
            if (requests === 1) {
                const body = new ReadableStream({
                    start(c) {
                        c.enqueue(Buffer.from('first'));
                        signal.addEventListener('abort', () => c.error(signal.reason), { once: true });
                    }
                });
                return new Response(body, { headers: { etag: '"one"', 'content-length': '11' } });
            }
            assert.equal(headers.Range, 'bytes=5-');
            return new Response('second', { status: 206, headers: { etag: '"one"', 'content-range': 'bytes 5-10/11' } });
        }
    };
    const until = async predicate => {
        const deadline = Date.now() + 5000;
        while (!predicate() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
        assert.ok(predicate());
    };
    const create = () => {
        const ctx = { api, settings, need, T: () => ({}), send() {}, refreshTray() {} };
        const flow = createTransferFlow(ctx, { powerSaveBlocker: { start: () => 1, stop() {} }, Notification: { isSupported: () => false } });
        return { ...flow, ...handlers({ ...ctx, ...flow }) };
    };
    const first = create();
    const { id } = first.runDownload({ urlPath, dir, name: 'shot.zip' });
    const part = partPath(dir, 'shot.zip', JSON.stringify(['scope', urlPath]));
    await until(() => fs.statSync(part, { throwIfNoEntry: false })?.size === 5);
    assert.ok(first['transfer.pause'](id, true));
    await until(() => first.transferList.running() === 0);
    first.stopForSignOut();
    const second = create();
    second.resumePending();
    const [restored] = second['transfer.list']();
    assert.equal(restored.paused, true);
    assert.equal(requests, 1);
    assert.ok(second['transfer.pause'](restored.id, false));
    await until(() => second['transfer.list']()[0].state === 'done');
    assert.equal(fs.readFileSync(path.join(dir, 'shot.zip'), 'utf8'), 'firstsecond');
    assert.deepEqual(data.pendingDownloads, {});
    assert.equal(second['transfer.history']()[0].state, 'done');
});

test('a download that goes on by itself never takes a shot again that is no longer this person\'s', async (t) => {
    const { createTransferFlow } = require('../backend/transfers/transferflow');
    const until = async (is) => {
        const deadline = Date.now() + 5000;
        while (!is() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
        assert.ok(is());
    };
    const run = (row, urlPath = '/g/work/tasks/t1/download', paused = false) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retake-'));
        t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
        const asked = [];
        const data = { pendingDownloads: { k: { urlPath, dir, name: 'shot.zip', account: ACCOUNT.id, site: 'https://s.test', at: Date.now(), paused } } };
        const api = {
            account: () => ACCOUNT, downloadScope: () => 'scope',
            get: async (address) => { asked.push(address); return typeof row === 'function' ? row() : row; },
            authed: async (address) => { asked.push(address); return new Response('whole', { headers: { etag: '"one"', 'content-length': '5' } }); }
        };
        const part = partPath(dir, 'shot.zip', JSON.stringify(['scope', urlPath]));
        fs.writeFileSync(part, 'who');
        const settings = { site: () => 'https://s.test', get: (key, d) => data[key] ?? d, set: (key, value) => { data[key] = structuredClone(value); } };
        const flow = createTransferFlow({ api, settings, T: () => ({}), send() {}, refreshTray() {}, notifyOn: () => false, lang: () => 'en' },
            { powerSaveBlocker: { start: () => 1, stop() {} }, Notification: { isSupported: () => false } });
        flow.resumePending();
        return { flow, asked, data, part, now: () => flow.transferList.list()[0] };
    };

    for (const claim of ['none', 'other']) {
        for (const address of ['download', 'package']) {
            const a = run({ claim, state: 'todo' }, `/g/work/tasks/t1/${address}`);
            await until(() => a.now().state === 'failed');
            assert.deepEqual(a.asked, ['/g/work/tasks/t1/row'], 'the file is never asked for: that would take the shot');
            assert.match(a.now().hint.en, /no longer yours/);
            assert.deepEqual(a.data.pendingDownloads, {}, 'not tried again at the next sign-in');
            await until(() => !fs.existsSync(a.part));
            // "Retry" on it does not take the shot either
            await a.flow.transferList.retry(a.now().id);
            await until(() => a.asked.length === 2 && a.flow.transferList.list().every((x) => x.state === 'failed'));
            assert.ok(a.asked.every((x) => x.endsWith('/row')));
        }
    }

    // kept paused over the restart, then set going by the person
    const paused = run({ claim: 'none', state: 'todo' }, undefined, true);
    assert.equal(paused.now().paused, true);
    assert.deepEqual(paused.asked, []);
    paused.flow.pauseTransfer(paused.now().id, false);
    await until(() => paused.now().state === 'failed');
    assert.deepEqual(paused.asked, ['/g/work/tasks/t1/row']);

    for (const row of [{ claim: 'mine', state: 'fix' }, { claim: 'none', state: 'approved' }]) {
        const b = run(row);
        await until(() => b.now().state === 'done');
        assert.equal(b.asked[1], '/g/work/tasks/t1/download');
    }
    // the site cannot be asked: kept for the next sign-in
    const away = run(() => { throw new ApiError(0, 'no-site'); });
    await until(() => away.now().state === 'failed');
    assert.equal(Object.keys(away.data.pendingDownloads).length, 1);
    assert.ok(fs.existsSync(away.part));
    // any other file takes nothing, so nothing is asked first
    const chat = run(() => assert.fail('no shot to ask about'), '/chat/files/c1/7');
    await until(() => chat.now().state === 'done');
});
