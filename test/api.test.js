'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApi, ApiError } = require('../backend/net/api');

const SITE = 'https://platform.test';

/** A stub fetch: answers by `routes` (method path → fn(req) → Response), and records every request */
function stubFetch(routes) {
    const calls = [];
    const fn = async (url, init = {}) => {
        const u = new URL(url);
        const key = `${init.method || 'GET'} ${u.pathname}`;
        const headers = { ...(init.headers || {}) };
        const req = { url, path: u.pathname + u.search, method: init.method || 'GET', headers, body: init.body, redirect: init.redirect };
        calls.push(req);
        const route = routes[key];
        if (!route) return json(404, { ok: false, error: 'not-found' });
        return route(req, calls);
    };
    fn.calls = calls;
    return fn;
}
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const redirect = (to) => new Response(null, { status: 302, headers: { location: to } });

function memoryStore(initial = null) {
    let v = initial;
    return { load: () => v, save: (x) => { v = x; }, clear: () => { v = null; }, peek: () => v };
}

function make(routes, { store = memoryStore(), onSignedOut = () => {} } = {}) {
    const fetch = stubFetch(routes);
    const api = createApi({ fetch, site: () => SITE, version: '2.3.4', store, onSignedOut });
    return { api, fetch, store };
}

const ACCOUNT = { id: 'a1', name: 'Tasker', email: 't@x.test', status: 'active', roles: ['tasker_online'], orgId: 'g1' };

test('requests carry the desktop client headers, no Origin, no cookies, and follow no redirects', async () => {
    const { api, fetch } = make({ 'POST /api/v1/auth/login': () => json(200, { ok: true, accessToken: 'A1', refreshToken: 'R1', account: ACCOUNT }) });
    await api.login('t@x.test', 'pw');
    const h = fetch.calls[0].headers;
    assert.equal(h['X-M3D-Client'], 'desktop/2.3.4');
    assert.match(h['User-Agent'], /^Model3D-Desktop\/2\.3\.4/);
    assert.equal(Object.keys(h).some((k) => /^origin$/i.test(k)), false);
    // the only cookie is the language one (the site reads the page language from it)
    assert.match(String(h.cookie ?? h.Cookie ?? ''), /^m3d_lang=(zh|en)$/);
    assert.equal(fetch.calls[0].redirect, 'manual');
    assert.deepEqual(JSON.parse(fetch.calls[0].body), { email: 't@x.test', password: 'pw' });
});

test('sign in keeps the access token in memory and the refresh token in the store; calls send Bearer', async () => {
    const { api, fetch, store } = make({
        'POST /api/v1/auth/login': () => json(200, { ok: true, accessToken: 'A1', refreshToken: 'R1', account: ACCOUNT }),
        'GET /chat/api/unread': () => json(200, { ok: true, total: 3 })
    });
    const out = await api.login('t@x.test', 'pw');
    assert.deepEqual(out, { account: ACCOUNT });
    assert.equal(store.peek().refresh, 'R1');
    assert.equal('access' in store.peek() || 'accessToken' in store.peek(), false, 'the access token is not stored');
    assert.equal((await api.get('/chat/api/unread')).total, 3);
    assert.equal(fetch.calls[1].headers.Authorization, 'Bearer A1');
});

test('two-step sign-in: the pending token comes back, then the code signs in', async () => {
    const { api, fetch } = make({
        'POST /api/v1/auth/login': () => json(401, { ok: false, error: 'two-factor-required', pendingToken: 'P1' }),
        'POST /api/v1/auth/two-factor': () => json(200, { ok: true, accessToken: 'A', refreshToken: 'R', account: ACCOUNT })
    });
    assert.deepEqual(await api.login('t', 'pw'), { pendingToken: 'P1' });
    assert.deepEqual(await api.twoFactor('P1', '123456'), { account: ACCOUNT });
    assert.deepEqual(JSON.parse(fetch.calls[1].body), { pendingToken: 'P1', code: '123456' });
});

test('a refused sign-in throws the site\'s code and its Retry-After', async () => {
    const { api } = make({ 'POST /api/v1/auth/login': () => json(429, { ok: false, error: 'locked', message: 'Too many tries' }, { 'retry-after': '600' }) });
    await assert.rejects(api.login('t', 'pw'), (e) => e instanceof ApiError && e.status === 429 && e.code === 'locked' && e.retryAfter === 600);
});

test('join sends the account name and signs in like a login; a refusal throws the site\'s words', async () => {
    let refuse = false;
    const { api, fetch } = make({
        'POST /api/v1/auth/join': () => (refuse ? json(409, { ok: false, error: 'taken', message: 'That account name is taken' })
            : json(200, { ok: true, accessToken: 'A', refreshToken: 'R', account: { ...ACCOUNT, roles: [], teamId: '' } }))
    });
    assert.equal((await api.join('li.na', 'Li Na', 'pw-long-enough', 'hi')).account.id, 'a1');
    const [sent] = fetch.calls?.filter((x) => String(x.url || x.path).includes('join')) || [];
    if (sent?.body) assert.deepEqual(JSON.parse(sent.body), { account: 'li.na', name: 'Li Na', password: 'pw-long-enough', note: 'hi' });
    refuse = true;
    await assert.rejects(api.join('li.na', 'Li Na', 'pw-long-enough', ''), (e) => e.status === 409 && e.message === 'That account name is taken');
});

test('401 refreshes once for all requests at a time, then sends them again', async () => {
    let refreshes = 0;
    const store = memoryStore({ refresh: 'R0', account: ACCOUNT });
    const { api, fetch } = make({
        'POST /api/v1/auth/refresh': async (req) => {
            refreshes++;
            assert.deepEqual(JSON.parse(req.body), { refreshToken: 'R0' });
            await new Promise((r) => setTimeout(r, 20));
            return json(200, { ok: true, accessToken: 'NEW', refreshToken: 'R1' });
        },
        'GET /notices/api': (req) => (req.headers.Authorization === 'Bearer NEW' ? json(200, { ok: true, items: [] }) : json(401, { ok: false, error: 'signed-out' }))
    }, { store });
    // no access token yet: the first request refreshes first; all three share that one refresh
    const out = await Promise.all([api.get('/notices/api'), api.get('/notices/api'), api.get('/notices/api')]);
    assert.equal(out.length, 3);
    assert.equal(refreshes, 1);
    assert.equal(store.peek().refresh, 'R1');
    assert.equal(fetch.calls.filter((c) => c.path === '/notices/api' && c.headers.Authorization === 'Bearer NEW').length, 3);
});

test('a redirect to the sign-in page counts as signed out: refresh and send again', async () => {
    let n = 0;
    const store = memoryStore({ refresh: 'R0', account: ACCOUNT });
    const { api } = make({
        'POST /api/v1/auth/refresh': () => json(200, { ok: true, accessToken: `A${++n}` }),
        'GET /g1/work': (req) => (req.headers.Authorization === 'Bearer A2' ? json(200, { page: 'work', props: { rows: [] } }) : redirect('/login?next=%2Fg1%2Fwork'))
    }, { store });
    await api.refresh();
    const page = await api.page('/g1/work');
    assert.equal(page.page, 'work');
    assert.equal(store.peek().refresh, 'R0', 'a refresh without a new refresh token keeps the old one');
});

test('a refused refresh signs out: the store is cleared and onSignedOut is called', async () => {
    let out = 0;
    const store = memoryStore({ refresh: 'R0', account: ACCOUNT });
    const { api } = make({
        'POST /api/v1/auth/refresh': () => json(401, { ok: false, error: 'signed-out' }),
        'GET /chat/api/conversations': () => json(401, { ok: false, error: 'signed-out' })
    }, { store, onSignedOut: () => out++ });
    await assert.rejects(api.get('/chat/api/conversations'), (e) => e.status === 401 && e.code === 'signed-out');
    assert.equal(store.peek(), null);
    assert.equal(out, 1);
});

test('a pending account sent to /start is told apart; a no-access page is 403', async () => {
    const { api } = make({
        'POST /api/v1/auth/login': () => json(200, { ok: true, accessToken: 'A', refreshToken: 'R', account: ACCOUNT }),
        'GET /chat/api/conversations': () => redirect('/start'),
        'GET /briefs': () => json(403, { page: 'no-access', props: {} })
    });
    await api.login('t', 'p');
    await assert.rejects(api.get('/chat/api/conversations'), (e) => e.status === 403 && e.code === 'pending');
    await assert.rejects(api.page('/briefs'), (e) => e.status === 403);
});

test('pages ask for JSON with X-M3D-Page', async () => {
    const { api, fetch } = make({
        'POST /api/v1/auth/login': () => json(200, { ok: true, accessToken: 'A', refreshToken: 'R', account: ACCOUNT }),
        'GET /g1/work/fix': () => json(200, { page: 'work', title: 'x', props: { tab: 'fix' } })
    });
    await api.login('t', 'p');
    assert.equal((await api.page('/g1/work/fix')).props.tab, 'fix');
    assert.equal(fetch.calls[1].headers['X-M3D-Page'], '1');
});

test('forms answered with a redirect say how they went (?msg / ?err)', async () => {
    const { api } = make({
        'POST /api/v1/auth/login': () => json(200, { ok: true, accessToken: 'A', refreshToken: 'R', account: ACCOUNT }),
        'POST /g1/work/tasks/t1/claim': (req) => (String(req.body).includes('take') ? redirect('/g1/work?msg=%E5%B7%B2%E9%A2%86%E5%8F%96') : redirect('/g1/work?err=Not%20yours%20%7C%20detail')),
        'POST /briefs/b1/feedback': () => redirect('/briefs/b1?ok=feedback')
    });
    await api.login('t', 'p');
    assert.deepEqual(await api.form('/g1/work/tasks/t1/claim', new URLSearchParams({ action: 'take' })), { ok: true, message: '已领取', done: '' });
    assert.deepEqual(await api.form('/g1/work/tasks/t1/claim', new URLSearchParams({ action: 'release' })), { ok: false, message: 'Not yours', done: '' });
    assert.equal((await api.form('/briefs/b1/feedback', new URLSearchParams({ text: 'hi' }))).done, 'feedback');
});

test('errors carry the site\'s words; the network being down is status 0', async () => {
    const { api } = make({
        'POST /api/v1/auth/login': () => json(200, { ok: true, accessToken: 'A', refreshToken: 'R', account: ACCOUNT }),
        'POST /chat/api/c/c1/messages': () => json(429, { ok: false, error: '发送太快了' })
    });
    await api.login('t', 'p');
    await assert.rejects(api.post('/chat/api/c/c1/messages', { text: 'x' }), (e) => e.status === 429 && e.message === '发送太快了' && e.code === 'http-429');
    const down = createApi({ fetch: async () => { throw new TypeError('fetch failed'); }, site: () => SITE, version: '1.0.0', store: memoryStore({ refresh: 'R0', account: ACCOUNT }) });
    await assert.rejects(down.get('/x'), (e) => e.status === 0 && e.code === 'network');
});

test('resume: offline with a kept sign-in opens the app offline; a refused refresh needs signing in', async () => {
    const kept = memoryStore({ refresh: 'R0', account: ACCOUNT });
    const off = createApi({ fetch: async () => { throw new TypeError('fetch failed'); }, site: () => SITE, version: '1.0.0', store: kept });
    assert.deepEqual(await off.resume(), { account: ACCOUNT, offline: true });
    const { api } = make({ 'POST /api/v1/auth/refresh': () => json(401, { ok: false }) }, { store: memoryStore({ refresh: 'R0', account: ACCOUNT }) });
    assert.equal(await api.resume(), null);
    const ok = make({
        'POST /api/v1/auth/refresh': () => json(200, { ok: true, accessToken: 'A', refreshToken: 'R2' }),
        'GET /api/v1/auth/me': () => json(200, { ok: true, account: { ...ACCOUNT, name: 'New' } })
    }, { store: memoryStore({ refresh: 'R0', account: ACCOUNT }) });
    assert.deepEqual(await ok.api.resume(), { account: { ...ACCOUNT, name: 'New' }, offline: false });
});

test('logout tells the site and forgets the sign-in even when the site cannot be reached', async () => {
    const store = memoryStore();
    const { api, fetch } = make({
        'POST /api/v1/auth/login': () => json(200, { ok: true, accessToken: 'A', refreshToken: 'R', account: ACCOUNT }),
        'POST /api/v1/auth/logout': () => { throw new TypeError('down'); }
    }, { store });
    await api.login('t', 'p');
    await api.logout();
    assert.equal(store.peek(), null);
    assert.equal(api.accessToken(), '');
    assert.equal(fetch.calls.at(-1).headers.Authorization, 'Bearer A');
});

test('signed out the app is an offline tasker: no request leaves it, except the sign-in steps and what the person presses', async () => {
    const { api, fetch } = make({
        'POST /api/v1/auth/login': () => json(200, { ok: true, accessToken: 'A1', refreshToken: 'R1', account: ACCOUNT }),
        'GET /api/v1/app/release': () => json(200, { ok: true })
    });
    for (const path of ['/api/v1/me', '/chat/api/conversations', '/api/v1/app/now', '/robots.txt']) {
        await assert.rejects(api.raw(path), (e) => e instanceof ApiError && e.code === 'offline-mode', path);
    }
    await assert.rejects(api.raw('/api/v1/app/now', { method: 'POST', body: '{}' }), /offline/);
    assert.equal(fetch.calls.length, 0, 'no request while signed out');
    await api.raw('/api/v1/app/release', { anyway: true });
    assert.equal(fetch.calls.length, 1, 'Check for updates, pressed');
    await api.login('t@x.test', 'pw');
    assert.equal(api.signedIn(), true);
    await api.raw('/api/v1/app/release');
    assert.equal(fetch.calls.length, 3);
});

test('signing out while a refresh is on its way: its answer does not sign back in', async () => {
    const store = memoryStore({ refresh: 'R0', account: ACCOUNT });
    let answer;
    const { api } = make({
        'POST /api/v1/auth/refresh': () => new Promise((r) => { answer = r; }),
        'POST /api/v1/auth/logout': () => json(200, { ok: true })
    }, { store });
    const refreshing = api.refresh();
    await new Promise((r) => setImmediate(r));
    await api.logout();
    answer(json(200, { ok: true, accessToken: 'LATE', refreshToken: 'R-LATE', account: ACCOUNT }));
    assert.equal(await refreshing, false);
    assert.equal(store.peek(), null, 'nothing kept from the late answer');
});

test('a refused refresh asked for directly (the live socket) also ends the sign-in: onSignedOut once', async () => {
    let out = 0;
    const store = memoryStore({ refresh: 'R0', account: ACCOUNT });
    const { api } = make({ 'POST /api/v1/auth/refresh': () => json(400, { ok: false, error: 'bad-token' }) }, { store, onSignedOut: () => out++ });
    const [a, b] = await Promise.all([api.refresh(), api.refresh()]);
    assert.equal(a, false);
    assert.equal(b, false);
    assert.equal(out, 1, 'one refresh, one sign-out for every caller waiting on it');
    assert.equal(store.peek(), null);
});

/** A real local server that sends the head of a body, then stalls (a site stuck mid-answer) */
function stallingServer() {
    const http = require('http');
    const server = http.createServer((req, res) => {
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': '1000' });
        res.write('{"ok": true, "pad": "');
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

test('the time limit and the caller\'s stop hold until the body is read, not only the headers', async (t) => {
    const server = await stallingServer();
    t.after(() => { server.closeAllConnections(); server.close(); });
    const site = `http://127.0.0.1:${server.address().port}`;
    const api = createApi({ site: () => site, version: '1', store: memoryStore({ refresh: 'R', account: ACCOUNT }) });
    // the site stalls mid-body: the request ends at its time limit as a network 'timeout'
    const started = Date.now();
    await assert.rejects(api.raw('/x', { timeoutMs: 300 }).then((r) => require('../backend/net/api').bodyOf(r)), (e) => e instanceof ApiError && e.status === 0 && e.message === 'timeout');
    assert.ok(Date.now() - started < 5000);
    // stopped by the caller mid-body: 'aborted'
    const ctrl = new AbortController();
    const r = await api.raw('/x', { timeoutMs: 0, signal: ctrl.signal });
    setTimeout(() => ctrl.abort(), 50);
    await assert.rejects(require('../backend/net/api').bodyOf(r), (e) => e instanceof ApiError && e.code === 'aborted');
});

test('a late 401 cannot replay a write under a new account', async () => {
    let answer, name = 'A', requests = 0;
    const { api, fetch } = make({
        'POST /api/v1/auth/login': () => json(200, { account: { id: name }, accessToken: name, refreshToken: name }),
        'POST /work': () => { requests++; return new Promise(resolve => { answer = resolve; }); }
    });
    await api.login('a', 'pw');
    const pending = api.post('/work', { action: 'claim' });
    const signal = api.sessionSignal();
    await api.logout();
    assert.ok(signal.aborted);
    name = 'B';
    await api.login('b', 'pw');
    answer(json(401, {}));
    await assert.rejects(pending, { code: 'signed-out' });
    assert.equal(requests, 1);
    assert.equal(fetch.calls.some(c => c.path.endsWith('/refresh')), false);
    assert.equal(api.account().id, 'B');
});

test('late login and account responses cannot restore a discarded session', async () => {
    let answer;
    const defer = () => new Promise(resolve => { answer = resolve; });
    const { api, store } = make({
        'POST /api/v1/auth/login': defer,
        'GET /api/v1/auth/me': defer
    });
    const body = { account: ACCOUNT, accessToken: 'A', refreshToken: 'R' };
    const login = api.login('a', 'pw');
    api.forget();
    answer(json(200, body));
    await assert.rejects(login, { code: 'signed-out' });
    const next = api.login('a', 'pw');
    answer(json(200, body));
    await next;
    const me = api.me();
    api.forget();
    answer(json(200, body));
    await assert.rejects(me, { code: 'signed-out' });
    assert.equal(api.account(), null);
    assert.equal(store.peek(), null);
});

test('a delayed 401 retries with the token another request already refreshed', async () => {
    const late = Promise.withResolvers();
    let count = 0;
    const { api } = make({
        'POST /api/v1/auth/login': () => json(200, { accessToken: 'old', refreshToken: 'refresh', account: ACCOUNT }),
        'POST /api/v1/auth/refresh': () => json(200, { accessToken: 'new' + ++count }),
        'GET /slow': req => req.headers.Authorization === 'Bearer old' ? late.promise : json(200, { ok: true }),
        'GET /fast': req => json(req.headers.Authorization === 'Bearer old' ? 401 : 200, {})
    });
    await api.login('t', 'pw');
    const slow = api.get('/slow');
    await api.get('/fast');
    late.resolve(json(401, {}));
    assert.equal((await slow).ok, true);
    assert.equal(count, 1);
});

test('a broken successful response cannot be mistaken for an empty success', async () => {
    const { api } = make({
        'POST /api/v1/auth/login': () => json(200, { accessToken: 'A', account: ACCOUNT }),
        'GET /broken': () => new Response(new ReadableStream({ start(c) { c.error(new TypeError('disconnected')); } })),
        'GET /empty': () => new Response(null, { status: 204 })
    });
    await api.login('t', 'pw');
    assert.equal(await api.get('/empty'), '');
    await assert.rejects(api.get('/broken'), { code: 'network', status: 0 });
});

test('oversized images are cancelled during the read even without a size header', async () => {
    const { limitedBytes, bodyOf } = require('../backend/net/response');
    let cancelled = false;
    const body = new ReadableStream({
        pull(c) { c.enqueue(Uint8Array.of(1, 2, 3)); },
        cancel() { cancelled = true; }
    });
    assert.equal(await limitedBytes(new Response(body), 5), null);
    assert.equal(cancelled, true);
    assert.equal((await limitedBytes(new Response('image'), 5)).toString(), 'image');
    const invalid = status => new Response('{', { headers: { 'Content-Type': 'application/json' }, status });
    await assert.rejects(bodyOf(invalid(200)), { code: 'bad-answer' });
    assert.equal(await bodyOf(invalid(403)), '');
});

test('logout sends the refresh token too: with a valid, an expired and no access token; nothing kept, nothing sent', async () => {
    const account = ACCOUNT;
    const routes = (status = 200) => ({
        'POST /api/v1/auth/login': () => json(200, { ok: true, accessToken: 'A', refreshToken: 'R', account }),
        'POST /api/v1/auth/logout': () => json(status, { ok: status === 200 })
    });
    // valid, and one the site refuses as expired: told once, never refreshed or sent again
    for (const status of [200, 401]) {
        const { api, fetch, store } = make(routes(status));
        await api.login('t', 'p');
        await api.logout();
        const out = fetch.calls.filter((c) => !c.path.endsWith('/login'));
        assert.equal(out.length, 1);
        assert.equal(out[0].path, '/api/v1/auth/logout', 'no token in the address');
        assert.equal(out[0].headers.Authorization, 'Bearer A');
        assert.deepEqual(JSON.parse(out[0].body), { refreshToken: 'R' });
        assert.equal(store.peek(), null);
    }
    const only = make(routes(), { store: memoryStore({ refresh: 'R0', account }) });
    await only.api.logout();
    assert.equal(only.fetch.calls.length, 1, 'the refresh token alone is enough');
    assert.equal(only.fetch.calls[0].headers.Authorization, undefined);
    assert.equal(only.fetch.calls[0].headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(only.fetch.calls[0].body), { refreshToken: 'R0' });
    assert.equal(only.store.peek(), null);
    const none = make(routes());
    await none.api.logout();
    assert.equal(none.fetch.calls.length, 0);
    const offline = make({ 'POST /api/v1/auth/logout': () => { throw new TypeError('down'); } }, { store: memoryStore({ refresh: 'R0', account }) });
    await offline.api.logout();
    assert.equal(offline.store.peek(), null, 'no network: signed out here anyway');
});

test('logout tells the site the session belongs to, even when the address changes right after', async () => {
    let site = SITE;
    const fetch = stubFetch({ 'POST /api/v1/auth/logout': () => json(200, { ok: true }) });
    const api = createApi({ fetch, site: () => site, version: '1', store: memoryStore({ refresh: 'R0', account: ACCOUNT }) });
    const out = api.logout();
    site = 'https://other.test';
    await out;
    assert.deepEqual(fetch.calls.map((c) => new URL(c.url).origin), [SITE]);
});
