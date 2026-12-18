'use strict';

// Every kind of download the window starts, against a fake site on a real local port, through the real api.js (fetch,
// Bearer, no Origin) and files.js: task ZIPs and packs, results, chat files, brief files; the site's gates (no password yet,
// two-step sign-in) said in words; the site's addresses the window may name (src/main/shared/rules.js sitePath).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createApi } = require('../src/main/net/api');
const { download, partPath } = require('../src/main/transfers/files');
const { sitePath } = require('../src/main/shared/rules');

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
        seen.push({ path: u.pathname + u.search, auth: req.headers.authorization || '', origin: req.headers.origin, client: req.headers['x-m3d-client'] });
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
            'content-type': 'application/octet-stream', 'content-length': String(body.length - at), 'accept-ranges': 'bytes',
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
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'm3d-dl-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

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

test('a download resumes from the part on disk (Range)', async (t) => {
    const site = await fakeSite(t);
    const api = appFor(site);
    const dir = tmp(t);
    await api.login('a@x.test', 'pw');
    fs.writeFileSync(partPath(dir, 'brief.pdf', '/briefs/b1/file/docs/0?dl=1'), 'brief');
    const file = await download(api, { path: '/briefs/b1/file/docs/0?dl=1', dir, name: 'brief.pdf' });
    assert.equal(fs.readFileSync(file, 'utf8'), 'brief bytes');
    assert.equal(site.seen.at(-1).path, '/briefs/b1/file/docs/0?dl=1');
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
        ['POST', '/chat/api/c/c1/messages/3/translate'], ['POST', '/chat/api/calls/k1/join'], ['POST', '/notices/api/read'],
        ['PUT', '/chat/api/quick-replies'], ['file', '/g/work/tasks/t1/download'], ['file', '/g/work/tasks/t1/package'],
        ['file', '/g/work/tasks/t1/result'], ['file', '/dispatch/projects/p1/tasks/t1/result'],
        ['file', '/dispatch/projects/p1/tasks/t1/result/entry?path=model_3d%2Fa.blend&s=s1&dl=1'], ['file', '/team/review/tasks/t1/package'],
        ['file', `/g/work/download-all.zip?ids=${'p1-T001,'.repeat(500)}`], ['file', '/chat/files/c1/3?download=1'], ['file', '/briefs/b1/file/docs/0?dl=1'],
        ['media', '/g/work/tasks/t1/thumb'], ['media', '/g/work/tasks/t1/preview?v=2'], ['media', '/chat/files/c1/3']
    ];
    for (const [kind, url] of ok) assert.ok(sitePath(kind, url), `${kind} ${url.slice(0, 80)}`);
    assert.equal(sitePath('page', '/g/work/'), '/g/work', 'a trailing slash is dropped');
    const bad = [
        // the rest of the website opens in the browser
        ['page', '/'], ['page', '/admin'], ['page', '/dispatch'], ['page', '/dispatch/projects/p1'], ['page', '/account/password'],
        ['form', '/admin/people/a1/roles'], ['POST', '/reviewer/tasks/t1/decision'], ['file', '/earnings/statements/s1/download'],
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
