'use strict';

// Sign-in, network, updates, Studio's set-up and the release: the problems found in the review of 2026-12-26, on the real modules

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile, spawn } = require('child_process');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const os = require('os');
const path = require('path');
const tls = require('tls');
const { promisify } = require('util');
const { withFakes } = require('./kit');

const ROOT = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yb-shell-'));
test.after(() => fs.promises.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
/** What has to happen, however busy the PC is: the time only ends a test that would never */
const until = async (ok, ms = 60_000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 5)); assert.ok(ok(), 'in time'); };
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

// ---------- Network (6) ----------

/** A certificate of its own (no key is kept in this repository), good from..to (days from now) for these names and 127.0.0.1 */
function certificate(names, from = -1, to = 30) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const der = (tag, ...parts) => {
        const body = Buffer.concat(parts.map((p) => Buffer.from(p)));
        const size = body.length < 128 ? [body.length] : body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 255];
        return Buffer.concat([Buffer.from([tag, ...size]), body]);
    };
    const oid = (...bytes) => der(6, bytes);
    const seq = (...parts) => der(0x30, ...parts);
    const time = (days) => der(0x18, Buffer.from(`${new Date(Date.now() + days * 864e5).toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z`));
    const name = seq(der(0x31, seq(oid(0x55, 4, 3), der(0x0c, Buffer.from(names[0])))));
    const ecdsa = seq(oid(0x2a, 0x86, 0x48, 0xce, 0x3d, 4, 3, 2));
    const alt = seq(...names.map((n) => der(0x82, Buffer.from(n))), der(0x87, [127, 0, 0, 1]));
    const extensions = der(0xa3, seq(
        seq(oid(0x55, 0x1d, 0x13), der(1, [255]), der(4, seq(der(1, [255])))),
        seq(oid(0x55, 0x1d, 0x11), der(4, alt))
    ));
    const tbs = seq(der(0xa0, der(2, [2])), der(2, [1, ...crypto.randomBytes(8)]), ecdsa, name, seq(time(from), time(to)), name, publicKey.export({ type: 'spki', format: 'der' }), extensions);
    const cert = seq(tbs, ecdsa, der(3, [0], crypto.sign('sha256', tbs, privateKey)));
    return { cert: `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').replace(/(.{64})/g, '$1\n')}\n-----END CERTIFICATE-----\n`, key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}

const GOOD = certificate(['site.test', 'localhost']);
const OLD = certificate(['localhost'], -30, -1);
// Windows' own list, with a company's certificate in it: read once, when the first connection is made
const own = tls.getCACertificates;
tls.getCACertificates = (type) => (type === 'system' ? [GOOD.cert, OLD.cert] : own(type));

/** Listening on this computer; closed with everything on it after the test */
async function listening(t, server) {
    const sockets = new Set();
    server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    t.after(() => { for (const s of sockets) s.destroy(); server.close(); });
    return server.address().port;
}
/** A port of this computer where nothing listens */
const closedPort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
/** A site that says what reached it; every answer ends its connection, so the next request makes one of its own */
const site = (t, keys = GOOD) => listening(t, https.createServer(keys, async (req, res) => {
    const u = new URL(req.url, 'https://x');
    res.setHeader('connection', 'close');
    if (u.pathname === '/moved') { res.writeHead(302, { location: '/there' }); res.end(); return; }
    if (u.pathname === '/slow') { res.writeHead(200, { 'content-type': 'text/plain' }); res.write('part'); return; }
    if (req.headers.range) { res.writeHead(206, { 'content-range': 'bytes 3-5/10' }); res.end('345'); return; }
    const parts = [];
    for await (const part of req) parts.push(part.length);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, method: req.method, cookie: req.headers.cookie || '', bytes: parts.reduce((a, b) => a + b, 0), encoding: req.headers['transfer-encoding'] || '' }));
}));
/** An HTTP proxy that knows where site.test is (this computer does not); answer: what it says to every request instead */
async function proxy(t, port, answer = '') {
    const seen = [];
    const server = http.createServer((_req, res) => { res.writeHead(500); res.end(); });
    server.on('connect', (req, socket) => {
        seen.push(req.url);
        socket.on('error', () => {});
        if (answer) { socket.end(answer); return; }
        const up = net.connect(port, '127.0.0.1', () => { socket.write('HTTP/1.1 200 Connection established\r\nX-Via: test\r\n\r\n'); up.pipe(socket); socket.pipe(up); });
        up.on('error', () => socket.destroy());
    });
    return { port: await listening(t, server), seen };
}
/** A SOCKS 5 proxy, the few bytes of it that matter */
async function socksProxy(t, port) {
    const seen = [];
    const server = net.createServer((socket) => {
        socket.on('error', () => {});
        socket.once('data', () => {
            socket.write(Buffer.from([5, 0]));
            socket.once('data', (b) => {
                seen.push(`${b.subarray(5, 5 + b[4])}:${b.readUInt16BE(5 + b[4])}`);
                const up = net.connect(port, '127.0.0.1', () => { socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 80])); up.pipe(socket); socket.pipe(up); });
                up.on('error', () => socket.destroy());
            });
        });
    });
    return { port: await listening(t, server), seen };
}
const { createNet, routesOf } = require('../backend/net/connect');
const { createApi } = require('../backend/net/api');
const { createCalls, createGrants } = require('../backend/net/upload');
const { whyOf } = require('../backend/net/why');
const { need, said, str } = require('../backend/shared/helpers');
const { compareVersions } = require('../backend/shared/rules');
const { createBusy } = require('../backend/app/busy');
const { selfCheck, PREFIX } = require('../backend/app/selfcheck');
const { cleanSite, createSettings, languageOf } = require('../backend/app/settings');
const { createProgramCheck } = require('../backend/studio/programcheck');
const { createSetupWatch } = require('../backend/studio/setupwatch');
const { checkStudioUpdate, updateStudioFromSite } = require('../backend/studio/siteupdate');
const { createStudio } = require('../backend/studio/studio');
const { keepCandidate, refusal } = require('../scripts/candidates');
const { selfCheck: startCheck } = require('../scripts/self-check');
const store = (v = null) => ({ load: () => v, save: (x) => { v = x; }, clear: () => { v = null; } });
const ACCOUNT = { id: 'a1', name: 'A', email: 'a@x.test', status: 'active', roles: [], orgId: 'g', teamId: '', mustSetPassword: false };
/** The app's API client on a real connection */
function client(base, resolveProxy, o = {}) {
    const network = createNet({ resolveProxy });
    return { network, api: createApi({ fetch: network.fetch, site: () => base, version: '1.0.0', store: store({ refresh: 'R', account: ACCOUNT }), ...o }) };
}

test('the certificates Windows trusts are trusted, and a site is reached directly when Windows has no proxy', async (t) => {
    const port = await site(t);
    const { api } = client(`https://localhost:${port}`, async () => 'DIRECT');
    const r = await api.raw('/x', { auth: false });
    assert.equal((await r.json()).cookie, 'm3d_lang=zh');
});

test('Windows\' proxy is used, a changed one without a restart, and uploads in pieces, Range, redirects and a stop work through it', async (t) => {
    const port = await site(t);
    const first = await proxy(t, port);
    const second = await proxy(t, port);
    let answer = `PROXY 127.0.0.1:${first.port}`;
    const { api } = client(`https://site.test:${port}`, async (url) => { assert.match(url, /^https:\/\/site\.test/); return answer; });
    assert.equal((await (await api.raw('/x')).json()).ok, true, 'site.test is known to the proxy only');
    assert.deepEqual(first.seen, [`site.test:${port}`]);

    const pieces = () => new ReadableStream({ async pull(c) { this.n = (this.n || 0) + 1; if (this.n > 4) { c.close(); return; } await new Promise((r) => setTimeout(r, 5)); c.enqueue(new Uint8Array(70_000)); } });
    const up = await (await api.raw('/up', { method: 'POST', body: pieces })).json();
    assert.deepEqual([up.method, up.bytes, up.encoding], ['POST', 280_000, 'chunked']);
    const part = await api.raw('/file', { headers: { Range: 'bytes=3-5' } });
    assert.deepEqual([part.status, await part.text()], [206, '345']);
    const moved = await api.raw('/moved');
    assert.deepEqual([moved.status, moved.headers.get('location')], [302, '/there']);
    const stop = new AbortController();
    const slow = await api.raw('/slow', { signal: stop.signal });
    setTimeout(() => stop.abort(), 20);
    await assert.rejects(slow.text());

    answer = `PROXY 127.0.0.1:${second.port}`;
    assert.equal((await api.raw('/x')).status, 200);
    assert.ok(second.seen.length >= 1);
});

test('a SOCKS proxy works, and a proxy that is gone is no dead end: the site is tried directly', async (t) => {
    const port = await site(t);
    const socks = await socksProxy(t, port);
    const a = client(`https://site.test:${port}`, async () => `SOCKS5 127.0.0.1:${socks.port}`);
    assert.equal((await a.api.raw('/x')).status, 200);
    assert.deepEqual(socks.seen, [`site.test:${port}`]);

    const dead = await closedPort();
    const b = client(`https://localhost:${port}`, async () => `PROXY 127.0.0.1:${dead}`);
    assert.equal((await b.api.raw('/x')).status, 200);
});

test('what keeps the site away is said in words that help: a wrong clock, a proxy that wants a password, a dead proxy; the cause is kept', async (t) => {
    const troubles = [];
    const o = { onTrouble: (e) => troubles.push(e) };
    const old = await site(t, OLD);
    // nothing listens at the site's own address here, so only the proxy can lead there
    const away = `https://localhost:${await closedPort()}`;
    await assert.rejects(client(away, async () => 'DIRECT', o).api.raw('/x'), { status: 0, code: 'network' });
    const via = await proxy(t, old);
    await assert.rejects(client(away, async () => `PROXY 127.0.0.1:${via.port}`, o).api.raw('/x'),
        (e) => e.status === 0 && e.code === 'network' && e.why === 'clock' && /时间/.test(e.zh) && /date or time/.test(e.en) && /CERT_HAS_EXPIRED/.test(String(e.cause.cause.code)));
    const asks = await proxy(t, old, 'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: NTLM\r\nContent-Length: 0\r\n\r\n');
    await assert.rejects(client(away, async () => `PROXY 127.0.0.1:${asks.port}`, o).api.raw('/x'), (e) => e.why === 'proxy-login' && /password/.test(e.en));
    await assert.rejects(client(away, async () => `PROXY 127.0.0.1:${new URL(away).port}`, o).api.raw('/x'), (e) => e.why === 'proxy' && /proxy/.test(e.en));
    assert.deepEqual(troubles.map((e) => e.why), ['offline', 'clock', 'proxy-login', 'proxy']);

    // a certificate nobody here trusts
    const strange = await site(t, certificate(['localhost']));
    await assert.rejects(client(`https://localhost:${strange}`, async () => 'DIRECT').api.raw('/x'), (e) => e.why === 'certificate' && /antivirus/.test(e.en));
    // the updater's own download goes through Electron: its words for the same things
    assert.equal(whyOf(new Error('net::ERR_CERT_DATE_INVALID')), 'clock');
    assert.equal(whyOf(new Error('net::ERR_CERT_AUTHORITY_INVALID')), 'certificate');
    assert.equal(whyOf(new Error('net::ERR_PROXY_CONNECTION_FAILED')), 'proxy');
    assert.equal(whyOf(new Error('net::ERR_INTERNET_DISCONNECTED')), 'offline');
    assert.deepEqual(routesOf('PROXY [::1]:8080; SOCKS s.test;DIRECT').map((r) => [r.type, r.host, r.port]), [['http', '::1', 8080], ['socks4', 's.test', 1080], ['direct', '', 0]]);
});

test('the live socket goes through the proxy too', async (t) => {
    const { WebSocketServer } = require('ws');
    const { createLive } = require('../backend/net/live');
    const server = https.createServer(GOOD);
    const wss = new WebSocketServer({ server, path: '/live/ws' });
    wss.on('connection', (s) => s.send(JSON.stringify({ event: 'chat', data: { id: 'c1' } })));
    const port = await listening(t, server);
    t.after(() => wss.close());
    const via = await proxy(t, port);
    const { api, network } = client(`https://site.test:${port}`, async () => `PROXY 127.0.0.1:${via.port}`);
    const events = [];
    const live = createLive({
        site: () => `https://site.test:${port}`, connect: network.createConnection, onEvent: (e, d) => events.push([e, d.id]),
        api: { signedIn: () => true, accessToken: () => 'A', clientHeaders: api.clientHeaders, refresh: async () => true }
    });
    t.after(() => live.stop());
    live.start();
    await until(() => events.length === 2);
    assert.deepEqual(events, [['open', undefined], ['chat', 'c1']]);
    assert.equal(via.seen.length, 1);
});

// ---------- Helpers for the rest ----------

/** A file of the main process loaded anew, with stand-ins for what it (and the files in `with_`) requires: electron, … */
function loaded(file, fakes, with_ = []) {
    for (const f of [file, ...with_]) delete require.cache[path.join(ROOT, f)];
    return withFakes(fakes, () => require(path.join(ROOT, file)));
}
const later = () => new Promise((r) => { setImmediate(r); });
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => { setTimeout(r, 5); }); };
/** Words of the main process in English, as the app has them */
const EN = require('../backend/app/texts')('en');

// ---------- Signing in, and the password step (7, 13, 14) ----------

const SITE = 'https://s.test';
const TOKENS = [200, { ok: true, accessToken: 'A', refreshToken: 'R2', account: ACCOUNT }];
/** The app's API on a site that is a function: answer(path, init) → [status, body, headers] */
function apiOn(answer, kept = { refresh: 'R', account: ACCOUNT }) {
    const seen = { asked: [], sent: [], ended: [], gates: [], kept: () => kept };
    const api = createApi({
        site: () => SITE, version: '1.1.12', lang: () => 'en',
        store: { load: () => kept, save: (v) => { kept = v; }, clear: () => { kept = null; } },
        onSignedOut: (why) => seen.ended.push(why), onGate: (code) => seen.gates.push(code),
        fetch: async (url, init) => {
            const at = String(url).slice(SITE.length);
            seen.asked.push(`${init.method} ${at}`);
            seen.sent.push(init);
            const [status, body, headers = {}] = answer(at, init);
            const json = body && typeof body === 'object';
            return new Response(status >= 300 && status < 400 ? null : json ? JSON.stringify(body) : body, { status, headers: { 'content-type': json ? 'application/json' : 'text/html', ...headers } });
        }
    });
    return { api, ...seen };
}
/** backend/handlers/site.js on that API */
const pages = (api) => require('../backend/handlers/site')({ api, settings: { site: () => SITE }, checkUnread() {}, allowMedia() {}, startDownload() {}, send() {}, grants: createGrants(), calls: createCalls(), need, str });

test('only the site\'s own "sign in again" ends a kept sign-in; any other answer keeps it and the app opens with it (14)', async () => {
    const answers = {
        'the site in trouble': [502, '<html>Bad gateway</html>'], 'an error of its own': [500, { error: 'server-error' }],
        'a hotel\'s page in between': [200, '<html>Sign in to the Wi-Fi</html>'], 'a redirect to one': [302, '', { location: 'http://hotel.test/login' }],
        'a proxy that says no': [403, '<html>Blocked</html>'], 'an address that is gone': [404, 'Not found']
    };
    for (const [name, answer] of Object.entries(answers)) {
        for (const at of ['/refresh', '/me']) {
            const a = apiOn((p) => (p.endsWith(at) ? answer : TOKENS));
            const out = await a.api.resume();
            assert.deepEqual([out && out.offline, out && out.account.id, Boolean(a.kept()?.refresh), a.ended], [true, 'a1', true, []], `${name} (${at})`);
        }
    }
    for (const status of [400, 401]) {
        const a = apiOn(() => [status, { error: 'signed-out' }]);
        assert.equal(await a.api.resume(), null);
        assert.deepEqual([a.kept(), a.ended], [null, ['ended']], `${status}: over, and it says that the site ended it (13)`);
    }
    // "Sign out" was pressed: nobody has to be told why
    const b = apiOn((p) => (p.endsWith('/logout') ? [200, { ok: true }] : TOKENS));
    await b.api.resume();
    await b.api.logout();
    assert.deepEqual([b.kept(), b.ended], [null, []]);
});

test('a page that leads to "choose a password" is the app\'s own step, never a page for the browser (7)', async () => {
    const a = apiOn((p) => (p.endsWith('/refresh') ? TOKENS : [302, '', { location: '/account/password?next=%2Fg%2Fwork' }]));
    const visit = pages(a.api)['site.visit'];
    await assert.rejects(async () => {
        const out = await visit('/g/work', {});
        assert.fail(`the browser would open ${out.external}`);
    }, (e) => e.code === 'password-needed' && /password/.test(e.en) && /密码/.test(e.zh));
    assert.deepEqual(a.gates, ['password-needed'], 'the window is told once more, whatever asked');
    // the site says it to a form or a call in plain text
    const b = apiOn((p) => (p.endsWith('/refresh') ? TOKENS : [403, 'Set your password first.', { 'content-type': 'text/plain' }]));
    await assert.rejects(b.api.post('/chat/api/c/1/read'), { code: 'password-needed' });
    assert.deepEqual(b.gates, ['password-needed']);
});

test('the password is set on the site\'s own form: the sign-in goes on, a refusal comes in the site\'s words (7)', async () => {
    let answer = () => [303, '', { location: '/account?ok=password' }];
    let set = false;
    const a = apiOn((p, init) => {
        if (p.endsWith('/refresh')) return [200, { ...TOKENS[1], account: { ...ACCOUNT, mustSetPassword: true } }];
        if (p.endsWith('/me')) return [200, { ok: true, account: { ...ACCOUNT, mustSetPassword: !set } }];
        if (init.method === 'POST') return answer();
        return [200, { page: 'account-password', props: { forced: true, askName: true, askCurrent: false, min: 10, email: 'a@x.test' } }];
    });
    const told = [];
    const auth = require('../backend/handlers/auth')({ api: a.api, str, accountChanged: (x) => told.push(x.mustSetPassword), signedOut() {}, studio: {}, transferList: {} });
    await auth['auth.resume']();
    assert.deepEqual(await auth['auth.passwordForm'](), { forced: true, askName: true, askCurrent: false, min: 10, email: 'a@x.test' });

    answer = () => [400, { page: 'account-password', props: { error: 'Use at least 10 characters.' } }];
    await assert.rejects(auth['auth.setPassword']({ password: 'short', confirm: 'short', name: 'Ann' }), { code: 'password-refused', message: 'Use at least 10 characters.' });

    answer = () => { set = true; return [303, '', { location: '/account?ok=password' }]; };
    const account = await auth['auth.setPassword']({ password: 'a long one!', confirm: 'a long one!', name: 'Ann' });
    assert.equal(account.mustSetPassword, false);
    const form = a.sent[a.asked.lastIndexOf('POST /account/password')];
    assert.deepEqual(Object.fromEntries(form.body), { password: 'a long one!', confirm: 'a long one!', name: 'Ann', next: '/account?ok=password' });
    assert.equal(form.headers['X-M3D-Page'], '1');
    assert.deepEqual([Boolean(a.kept().refresh), a.ended, told.at(-1)], [true, [], false], 'still signed in');

    // changed somewhere else meanwhile: that ends this sign-in, and it says so
    answer = () => [303, '', { location: '/login' }];
    await assert.rejects(auth['auth.setPassword']({ password: 'a long one!', confirm: 'a long one!' }), { status: 401 });
    assert.deepEqual(a.ended, ['ended']);
});

// ---------- Updates (8, 9, 11, 12, 15, 17, 20) ----------

const pair = crypto.generateKeyPairSync('ed25519');
const PUB = pair.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
const { releaseMessage } = require('../backend/updates/signature');
const { keepInstaller } = require('../backend/updates/installers');
/** What the site says of a version, signed */
function signed(version, more = {}) {
    const latest = { version, file: `Ybtianke-Setup-${version}.exe`, sha256: crypto.createHash('sha256').update(`installer ${version}`).digest('hex') };
    latest.signature = crypto.sign(null, Buffer.from(releaseMessage({ platform: 'windows', ...latest })), pair.privateKey).toString('base64');
    return { ...latest, ...more };
}
let folders = 0;
/** The updates of an app of this version; electron-updater, the installers' start and the quit are stand-ins (runs, app.quits) */
function updating({ version = '1.1.0', kept = {}, busy = () => '', idle = () => false, countdown = 0, starts = () => true, installers = path.join(tmp, `installers${++folders}`) } = {}) {
    // a folder of its own: the app copies a ready installer aside in the background, and the next one here has the same name
    const folder = fs.mkdtempSync(path.join(tmp, 'app-'));
    const app = Object.assign(new EventEmitter(), { isPackaged: true, getVersion: () => version, getPath: () => folder, quits: 0, quit() { this.quits += 1; } });
    const o = { app, folder, runs: [], told: [], failed: 0, kept, installers, site: { answer: { update: 'offer', latest: signed('1.2.0') } } };
    const updater = Object.assign(new EventEmitter(), {
        asked: 0, setFeedURL() {}, async checkForUpdates() { this.asked += 1; },
        // (what electron-updater does: the installer is started, and the app quits whether it could or not)
        quitAndInstall() { o.runs.push(path.basename(o.file || '')); app.quit(); }
    });
    const spawn = (file) => {
        const child = Object.assign(new EventEmitter(), { unref() {} });
        const ok = starts();
        if (ok) o.runs.push(path.basename(file));
        setImmediate(() => child.emit(ok ? 'spawn' : 'error', new Error('blocked')));
        return child;
    };
    const { createUpdates } = loaded('backend/updates/updates.js', {
        electron: { app, Notification: { isSupported: () => false } }, 'electron-updater': { autoUpdater: updater }, child_process: { ...require('child_process'), spawn }
    }, ['backend/updates/installer-run.js']);
    const u = createUpdates({
        site: () => SITE, release: async () => { if (o.site.answer instanceof Error) throw o.site.answer; return o.site.answer; }, trusted: [PUB],
        texts: () => new Proxy({}, { get: () => () => '' }), icon: () => null, onChange: (s) => o.told.push(s), beforeInstall() {}, installFailed() {}, onFailed: () => { o.failed += 1; },
        busy, idle, countdown, installers, declined: { get: () => kept.declined || '', set: (v) => { kept.declined = v; } },
        memory: { get: (k, or) => (k in kept ? kept[k] : or), set: (k, v) => { kept[k] = v; } }
    });
    /** The download of a version arrives */
    const feed = async (v) => {
        o.file = path.join(folder, `Ybtianke-Setup-${v}.exe`);
        await until(() => { try { fs.writeFileSync(o.file, `installer ${v}`); return true; } catch (_) { return false; } }); // (busy: still being copied)
        updater.emit('update-downloaded', { version: v, downloadedFile: o.file });
        await until(u.ready);
        await settle();
    };
    return Object.assign(o, { u, updater, feed });
}

test('an installer that does not start leaves the app open, and it says why; after two tries it is downloaded once more (8)', async () => {
    let starts = false;
    const a = updating({ starts: () => starts });
    await a.u.check();
    await a.feed('1.2.0');
    assert.equal(a.u.install(), true);
    await until(() => a.failed === 1 && a.u.status().says);
    await settle();
    assert.equal(a.app.quits, 0, 'the app is not closed for an installer that never ran');
    assert.match(a.u.status().says.en, /could not start/);
    assert.match(a.u.status().says.zh, /没能开始安装/);
    assert.deepEqual([a.u.status().state, a.failed, a.updater.asked], ['ready', 1, 1], 'the window comes forward with it');

    a.u.install();
    await until(() => a.updater.asked === 2);
    assert.deepEqual([a.u.status().state, a.updater.asked, fs.existsSync(a.file)], ['downloading', 2, false], 'fetched again');
    await a.feed('1.2.0');
    a.u.install();
    await until(() => a.failed === 3);
    a.u.install();
    await until(() => a.u.status().state === 'error');
    await settle();
    assert.deepEqual([a.u.status().state, a.updater.asked, a.app.quits], ['error', 2, 0], 'not a third time');

    starts = true;
    const b = updating();
    await b.u.check();
    await b.feed('1.2.0');
    b.u.install();
    await until(() => b.app.quits === 1);
    assert.deepEqual(b.runs, ['Ybtianke-Setup-1.2.0.exe']);
});

test('an installer that is gone or was changed since its download is never run: the version is downloaded again (8)', async () => {
    for (const harm of [(f) => fs.rmSync(f), (f) => fs.writeFileSync(f, 'something else')]) {
        const a = updating();
        await a.u.check();
        await a.feed('1.2.0');
        harm(a.file);
        a.u.install();
        // (it is "ready" all the while the file is read again: what comes of that is waited for)
        await until(() => a.updater.asked === 2 || a.runs.length > 0 || a.app.quits > 0);
        await settle();
        assert.deepEqual([a.runs, a.app.quits, a.updater.asked], [[], 0, 2]);
        await a.feed('1.2.0');
        a.u.install();
        await until(() => a.app.quits === 1);
    }
});

test('a download that fails its safety check is gone before the app says so: the one fetched right after it stays (8)', async (t) => {
    const remove = fs.promises.rm;
    t.mock.method(fs.promises, 'rm', async (...a) => { await new Promise((r) => setTimeout(r, 100)); return remove.apply(fs.promises, a); }); // a busy PC
    const a = updating();
    await a.u.check();
    const file = path.join(a.folder, 'Ybtianke-Setup-1.2.0.exe');
    fs.writeFileSync(file, 'something else');
    a.updater.emit('update-downloaded', { version: '1.2.0', downloadedFile: file });
    await until(() => a.u.status().state === 'error');
    await a.feed('1.2.0');
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(fs.existsSync(file), 'the new one is still there');
    a.u.install();
    await until(() => a.app.quits === 1);
    assert.deepEqual([a.runs, a.updater.asked], [['Ybtianke-Setup-1.2.0.exe'], 1]);
});

test('an update whose installer did not put it in is said at the next start, waits for a click then, and is forgotten once it is in or another comes (D12)', async (t) => {
    const kept = {};
    const a = updating({ kept });
    a.site.answer = { update: 'required', latest: signed('1.2.0') };
    await a.u.check();
    await a.feed('1.2.0');
    await until(() => a.app.quits === 1);
    assert.deepEqual([kept.installing.version, kept.installing.from], ['1.2.0', '1.1.0']);

    // the same version starts again: first nothing is said (the installer may be at work), then that it did not go in
    kept.installing.at = Date.now() - 100_000;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const b = updating({ kept });
    b.site.answer = a.site.answer;
    t.mock.timers.tick(79_000);
    assert.equal(b.u.status().missed, '');
    t.mock.timers.tick(2000);
    assert.equal(b.u.status().missed, '1.2.0');
    t.mock.timers.reset();
    await b.u.check();
    await b.feed('1.2.0');
    await b.u.check();
    await settle();
    assert.deepEqual([b.u.status().state, b.u.status().missed, b.runs, b.app.quits], ['ready', '1.2.0', [], 0], 'a required one does not close the app at every start');
    b.app.emit('quit', {}, 0);
    assert.deepEqual(b.runs, [], 'nor when the person quits');
    assert.equal(b.u.install(), true);
    await until(() => b.app.quits === 1);
    assert.equal(kept.installing.version, '1.2.0');

    // the installer said so itself: at once
    process.argv.push('--update-failed');
    t.after(() => { process.argv = process.argv.filter((x) => x !== '--update-failed'); });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const c = updating({ kept });
    t.mock.timers.tick(3000);
    t.mock.timers.reset();
    assert.equal(c.u.status().missed, '1.2.0');
    c.site.answer = { update: 'offer', latest: signed('1.3.0') };
    await c.u.check();
    assert.equal(c.u.status().missed, '', 'another version is on offer');

    kept.installing = { version: '1.2.0', from: '1.1.0', at: 1 };
    const d = updating({ version: '1.2.0', kept });
    await settle();
    assert.deepEqual([d.u.status().missed, kept.installing], ['', null], 'it is in');
    // the installer starts the version that is still there with these words
    assert.match(read('build/installer.nsh'), /"open" "--update-failed"/);
});

test('going back never leads to a version the site took back, also after the one that replaced it (9)', async () => {
    const kept = {};
    const installers = path.join(tmp, 'went-back');
    for (const v of ['1.1.9', '1.2.0']) {
        const file = path.join(tmp, `kept-${v}.exe`);
        fs.writeFileSync(file, `installer ${v}`);
        await keepInstaller(installers, file, v, { platform: 'windows', ...signed(v) });
    }
    // on 1.2.0, and the site takes it back
    const a = updating({ version: '1.2.0', kept, installers });
    a.site.answer = { update: 'offer', downgrade: true, latest: signed('1.1.9') };
    await a.u.check();
    await settle();
    // on the one that came next
    const b = updating({ version: '1.2.1', kept, installers });
    assert.equal(b.u.status().previous, '1.1.9');
    assert.equal(fs.existsSync(path.join(installers, 'Ybtianke-Setup-1.2.0.exe')), false, 'its installer is not kept either');
    assert.deepEqual(await b.u.goBack(), { version: '1.1.9' });
});

test('"Restart now" says what it waits for and goes on when that ends; "Not now" takes it back (11)', async (t) => {
    let busy = 'studio';
    const a = updating({ busy: () => busy });
    await a.u.check();
    await a.feed('1.2.0');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    assert.equal(a.u.install(), false);
    assert.equal(a.u.status().waiting, 'studio');
    busy = 'transfer';
    t.mock.timers.tick(5000);
    assert.equal(a.u.status().waiting, 'transfer', 'the next thing in the way');
    a.u.cancel();
    assert.equal(a.u.status().waiting, '');
    busy = '';
    t.mock.timers.tick(60_000);
    t.mock.timers.reset();
    await settle();
    assert.equal(a.runs.length, 0, 'not now');

    t.mock.timers.enable({ apis: ['setTimeout'] });
    busy = 'call';
    a.u.install();
    busy = '';
    t.mock.timers.tick(5000);
    t.mock.timers.reset();
    await until(() => a.app.quits === 1);
});

test('a required update counts down while the window is in use, and goes in at once when nobody looks (20)', async (t) => {
    let away = false;
    const a = updating({ countdown: 60_000, idle: () => away });
    a.site.answer = { update: 'required', latest: signed('1.2.0') };
    await a.u.check();
    await a.feed('1.2.0');
    assert.deepEqual([a.runs, a.app.quits], [[], 0], 'typed words are not lost');
    const left = a.u.status().restartAt - Date.now();
    assert.ok(left > 55_000 && left <= 60_000, String(left));
    assert.equal(a.u.status().required, true);
    a.u.cancel();
    assert.ok(a.u.status().restartAt, 'a required one cannot be put off');
    assert.equal(a.u.install(), true, 'the person need not wait');
    await until(() => a.app.quits === 1);

    away = true;
    const b = updating({ countdown: 60_000, idle: () => away });
    b.site.answer = { update: 'required', latest: signed('1.2.0') };
    await b.u.check();
    await b.feed('1.2.0');
    await until(() => b.app.quits === 1);
});

test('Settings is told all of it after every check: "Go back" stays, what is new, a step-by-step release, a failed safety check, no connection (12, 17)', async () => {
    const installers = path.join(tmp, 'all-of-it');
    fs.writeFileSync(path.join(tmp, 'kept.exe'), 'installer 1.0.9');
    await keepInstaller(installers, path.join(tmp, 'kept.exe'), '1.0.9', { platform: 'windows', ...signed('1.0.9') });
    const a = updating({ installers });
    a.site.answer = { update: 'offer', latest: signed('1.2.0', { notes: { zh: '新的', en: 'New things' } }) };
    const answer = await a.u.check(true);
    assert.deepEqual([answer.previous, answer.latest.notes.en], ['1.0.9', 'New things']);
    assert.ok(a.told.every((s) => s.previous === '1.0.9'), 'no answer without it');
    // after the update: what was new in the version that runs now
    assert.deepEqual(updating({ version: '1.2.0', kept: a.kept }).u.status().notes, { zh: '新的', en: 'New things' });

    a.site.answer = { update: 'none', latest: signed('1.2.0') };
    assert.equal((await updating({ installers }).u.check(true)).held, false);
    const b = updating();
    b.site.answer = a.site.answer;
    assert.deepEqual([(await b.u.check(true)).state, b.u.status().held], ['none', true], 'there is a newer one, and it is not this PC\'s turn');

    const c = updating();
    await c.u.check(true);
    const bad = path.join(tmp, 'bad.exe');
    fs.writeFileSync(bad, 'not what was signed');
    c.updater.emit('update-downloaded', { version: '1.2.0', downloadedFile: bad });
    await until(() => c.u.status().state === 'error');
    assert.match(c.u.status().says.en, /safety check/);
    c.site.answer = Object.assign(new Error('net::ERR_CERT_DATE_INVALID'), {});
    await c.u.check(true);
    assert.match(c.u.status().says.en, /date or time/, 'words that help, not a code');
});

test('a restart after an error inside the app takes a ready update along, and never installs under the app that starts again (15)', async () => {
    let busy = '';
    let plain = 0;
    const a = updating({ busy: () => busy });
    a.u.restart(() => { plain += 1; });
    assert.equal(plain, 1, 'nothing ready: only started again');

    const b = updating({ busy: () => busy });
    await b.u.check();
    await b.feed('1.2.0');
    b.u.restart(() => { plain += 1; });
    await until(() => b.app.quits === 1);
    assert.deepEqual([plain, b.runs.length], [1, 1], 'the installer starts the app again');

    const c = updating({ busy: () => busy });
    await c.u.check();
    await c.feed('1.2.0');
    busy = 'call';
    c.u.restart(() => { plain += 1; c.u.quitting(); c.app.emit('quit', {}, 0); });
    await settle();
    assert.deepEqual([plain, c.runs.length, c.updater.autoInstallOnAppQuit], [2, 0, false]);
});

test('what an update waits for is named, in the order a person can end it; something held is over when it says so, or after ten minutes (11)', () => {
    let now = 0;
    const on = {};
    const busy = createBusy({ studio: () => on.studio, call: () => on.call, transfer: () => on.transfer, sending: () => on.sending }, { clock: () => now });
    assert.equal(busy.reason(), '');
    Object.assign(on, { sending: true, transfer: true });
    assert.equal(busy.reason(), 'transfer');
    on.studio = true;
    assert.equal(busy.reason(), 'studio');
    for (const k of Object.keys(on)) delete on[k];
    const over = busy.hold('sending');
    const other = busy.hold('sending');
    over();
    assert.equal(busy.reason(), 'sending', 'the other one still is');
    other();
    assert.equal(busy.reason(), '');
    busy.hold();
    now = 10 * 60e3;
    assert.equal(busy.reason(), '', 'forgotten: it keeps no update away for good');
});

test('a copy to a stick keeps updates away for as long as it runs, also past ten minutes, and "Quit" asks first', async () => {
    let now = 0;
    const busy = createBusy({}, { clock: () => now });
    const copy = Promise.withResolvers();
    const other = Promise.withResolvers();
    const first = busy.during('transfer', () => copy.promise);
    const second = busy.during('transfer', () => other.promise);
    now = 3 * 3600e3;
    assert.deepEqual([busy.reason(), busy.doing('transfer')], ['transfer', true]);
    copy.resolve('copied');
    assert.equal(await first, 'copied');
    assert.equal(busy.reason(), 'transfer', 'the other one still is');

    let items;
    let quits = 0;
    let pick = 1;
    const asked = [];
    const { createAppTray } = loaded('backend/app/tray.js', {
        electron: { app: { quit() { quits += 1; } }, dialog: { showMessageBoxSync: (o) => { asked.push(o.message); return pick; } }, nativeImage: { createFromPath: () => null }, Tray: class { setToolTip() {} on() {} } },
        './login': { startAtLogin: () => false, setStartAtLogin() {} }, './traymenu': { createTrayMenu: (o) => { items = o.items; return { open() {} }; } }
    });
    createAppTray({ T: () => EN, APP_DIR: ROOT, transferList: { list: () => [] }, activeAccount: () => true, online: true, unreadNow: () => 0, studioOpen: () => false, busyWith: () => busy.reason(), copying: () => busy.doing('transfer'), show() {}, updates: { ready: () => false, status: () => ({}) } });
    const quit = () => items().find((i) => i.label === EN.quit).click();
    quit();
    assert.deepEqual([asked, quits], [[EN.quitWhileCopying], 0]);
    pick = 0;
    quit();
    assert.equal(quits, 1, 'quit anyway');

    other.reject(new Error('the stick was pulled out'));
    await assert.rejects(second, /pulled out/);
    assert.deepEqual([busy.reason(), busy.doing('transfer')], ['', false], 'a copy that failed is over too');
    quit();
    assert.deepEqual([asked.length, quits], [2, 2]);
});

test('the tray says what a ready update waits for, and brings the window forward when it cannot restart now (11)', () => {
    let items;
    let shown = 0;
    let goes = false;
    const status = { waiting: '' };
    const { createAppTray } = loaded('backend/app/tray.js', {
        electron: { app: { quit() {} }, dialog: {}, nativeImage: { createFromPath: () => null }, Tray: class { setToolTip() {} on() {} } },
        './login': { startAtLogin: () => false, setStartAtLogin() {} }, './traymenu': { createTrayMenu: (o) => { items = o.items; return { open() {} }; } }
    });
    createAppTray({ T: () => EN, APP_DIR: ROOT, transferList: { list: () => [] }, activeAccount: () => true, online: true, unreadNow: () => 0, studioOpen: () => false, busyWith: () => '', show: () => { shown += 1; }, updates: { ready: () => true, status: () => status, install: () => goes } });
    const line = () => items().find((i) => i.label === EN.restartUpdate || Object.values(EN.updateWaits).includes(i.label));
    line().click();
    assert.equal(shown, 1, 'it waits, or could not start: the window says which');
    status.waiting = 'studio';
    assert.equal(line().label, 'Update: waits for Studio');
    goes = true;
    line().click();
    assert.equal(shown, 1);
});

test('the window asks for the restart, takes it back, and is told what has to end before going back a version (11)', async () => {
    const did = [];
    let busy = 'studio';
    const updates = { ready: () => true, install: () => { did.push('install'); return false; }, cancel: () => did.push('cancel'), goBack: async () => ({ busy: 'call' }) };
    const app = loaded('backend/handlers/app.js', { electron: { app: {}, Notification: {}, shell: {} } }, ['backend/app/login.js'])({ updates, busyWith: () => busy, busyNow: () => Boolean(busy), said, need, str, settings: {}, transferList: {} });
    assert.equal(app['app.installUpdate'](), false);
    assert.equal(app['app.installUpdate']('later'), true);
    assert.deepEqual(did, ['install', 'cancel']);
    await assert.rejects(app['app.goBack'](), (e) => /Close Ybtianke Studio first/.test(e.en) && /请先关闭 Ybtianke Studio/.test(e.zh));
    busy = '';
    await assert.rejects(app['app.goBack'](), (e) => /End the call first/.test(e.en), 'it began while the installer was being checked');
});

// ---------- The window's start, crashes and hangs (8, 15, 20) ----------

/** backend/app/window.js with Electron's window and dialogs as stand-ins. questions: what was asked; answer(n): the button pressed */
function windowed(t, { kept = {}, argv = [] } = {}) {
    const own = process.argv;
    process.argv = ['Ybtianke.exe', ...argv];
    t.after(() => { process.argv = own; });
    const questions = [];
    let press;
    class BrowserWindow extends EventEmitter {
        loads = 0;
        shown = 0;
        constructor() {
            super();
            this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, forcefullyCrashRenderer: () => this.webContents.emit('render-process-gone', {}, { reason: 'killed' }) });
        }
        loadURL() { this.loads += 1; }
        show() { this.shown += 1; this.emit('show'); }
        isVisible() { return this.shown > 0; }
        isDestroyed() { return false; }
        isMaximized() { return false; }
        isMinimized() { return false; }
        getBounds() { return {}; }
        removeMenu() {}
        hide() {}
        flashFrame() {}
    }
    const electron = {
        BrowserWindow, shell: {}, nativeTheme: {}, Notification: { isSupported: () => false }, screen: { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }] },
        dialog: { showMessageBox: (_win, o) => new Promise((ok) => { questions.push(o); press = (response) => ok({ response }); }) }
    };
    const { createAppWindow } = loaded('backend/app/window.js', { electron }, ['backend/app/page.js']);
    const ctx = {
        settings: { get: (k, or) => (k in kept ? kept[k] : or), set: (k, v) => { kept[k] = v; } }, icon: () => null, T: () => EN, log: { write() {} }, live: { poke() {} },
        reporter: { report: async () => true }, checkUnread() {}, quitting: false, inCall: true, restarts: 0, restart() { this.restarts += 1; }
    };
    const win = createAppWindow(ctx, { watch() {} });
    return { win, ctx, kept, questions, answer: async (n) => { press(n); await later(); }, crash: () => { win.webContents.emit('render-process-gone', {}, { reason: 'crashed' }); t.mock.timers.tick(1000); } };
}

test('a start by hand always shows the window; only the installer\'s own start after an update in the tray does not (8)', (t) => {
    const hidden = (argv, hiddenAfterUpdate) => {
        const { win, kept } = windowed(t, { argv, kept: { hiddenAfterUpdate } });
        win.emit('ready-to-show');
        assert.equal(kept.hiddenAfterUpdate, false, 'said once');
        return win.shown === 0;
    };
    assert.equal(hidden([], true), false, 'the installer never started the app: the person did');
    assert.equal(hidden(['--updated'], true), true);
    assert.equal(hidden(['--updated'], false), false);
    assert.equal(hidden(['--hidden'], false), true);
});

test('a window that crashed is loaded again three times, then the person is asked; one that hangs can be loaded again (20)', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const a = windowed(t);
    a.win.show();
    for (let i = 0; i < 3; i++) a.crash();
    assert.deepEqual([a.win.loads, a.questions.length, a.ctx.inCall], [4, 0, false]);
    a.crash();
    await later();
    assert.deepEqual([a.win.loads, a.questions.length], [4, 1], 'no endless reloading');
    assert.equal(a.questions[0].message, EN.windowFails);
    await a.answer(1);
    assert.equal(a.win.loads, 5, 'loaded again when they say so');
    for (let i = 0; i < 4; i++) a.crash();
    await later();
    await a.answer(0);
    assert.equal(a.ctx.restarts, 1);
    // far apart they are no row
    const b = windowed(t);
    b.win.show();
    for (let i = 0; i < 6; i++) { b.crash(); t.mock.timers.tick(3 * 60e3); }
    assert.deepEqual([b.win.loads, b.questions.length], [7, 0]);

    const c = windowed(t);
    c.win.show();
    c.win.emit('unresponsive');
    c.win.emit('unresponsive');
    assert.equal(c.questions.length, 1, 'asked once');
    c.win.emit('responsive');
    assert.equal(c.questions[0].signal.aborted, true, 'the question goes when the page answers again');
    await c.answer(1);
    assert.equal(c.win.loads, 1);
    c.win.emit('unresponsive');
    await c.answer(1);
    assert.deepEqual([c.win.loads, c.questions.length], [2, 2], 'loaded again, and that was no crash');
});

test('"Restart" after an error inside the app goes through the updates, not past them (15)', async () => {
    let relaunched = 0;
    let restarted = 0;
    const heard = {};
    const { watchCrashes } = loaded('backend/app/crash.js', { electron: { app: { isReady: () => true, relaunch: () => { relaunched += 1; }, quit() {} }, dialog: { showMessageBox: async () => ({ response: 0 }) } } });
    const on = process.on;
    process.on = (event, f) => { heard[event] = f; return process; };
    try { watchCrashes({ log: { write() {} }, reporter: { report: async () => true }, lang: () => 'en', busy: () => false, quitting() {}, restart: () => { restarted += 1; } }); } finally { process.on = on; }
    heard.uncaughtException(new Error('x'));
    await settle();
    assert.deepEqual([restarted, relaunched], [1, 0]);
    assert.match(read('backend/index.js'), /const plain = \(\) => \{ quitting = true; app\.relaunch\(\); app\.quit\(\); \};\s+if \(updates\) updates\.restart\(plain\); else plain\(\);/);
});

// ---------- Settings (18, 20) ----------

test('the first start speaks Windows\' language, and later ones the language that was chosen (18)', () => {
    const dir = path.join(tmp, 'first');
    fs.mkdirSync(dir);
    const first = createSettings(dir);
    assert.deepEqual([first.fresh, first.restarted], [true, false]);
    first.set('lang', languageOf(['en-GB', 'zh-CN']));
    const next = createSettings(dir);
    assert.deepEqual([next.fresh, next.get('lang', 'zh')], [false, 'en']);
    assert.deepEqual([['zh-Hans-CN', 'en-US'], ['ko-KR', 'zh-CN'], ['zh-TW'], ['de-DE', 'en-GB'], ['ko-KR'], []].map(languageOf), ['zh', 'zh', 'zh', 'en', 'en', 'en']);
    assert.match(read('backend/index.js'), /settings\.fresh\) settings\.set\('lang', languageOf\(app\.getPreferredSystemLanguages\(\)\)\)/);
});

test('settings that could not be read begin again, and the sign-in screen can say so once (20)', () => {
    const dir = path.join(tmp, 'broken');
    fs.mkdirSync(dir);
    createSettings(dir).set('lang', 'en');
    fs.writeFileSync(path.join(dir, 'desktop.sqlite'), 'this is no database, and it is long enough to be looked at'.repeat(40));
    const again = createSettings(dir);
    assert.deepEqual([again.restarted, again.fresh], [true, true]);
    assert.equal(createSettings(dir).restarted, false);
    const ctx = { settings: again, api: { signedIn: () => false }, live: { online: () => false }, transferList: { limit: () => 0 }, lang: () => 'en', notifyOn: () => true, activeAccount: () => false, unreadNow: () => 0, APP_DIR: ROOT };
    const app = loaded('backend/handlers/app.js', { electron: { app: { getVersion: () => '1.1.12', isPackaged: false, getLoginItemSettings: () => ({}) }, Notification: {}, shell: {} } }, ['backend/app/login.js'])(ctx);
    assert.equal(app['app.info']().restarted, true);
});

test('an app that was made for one site stays with it (20)', async () => {
    const dir = path.join(tmp, 'made-for');
    fs.mkdirSync(path.join(dir, 'build'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'build', 'site.json'), JSON.stringify({ siteUrl: 'https://own.test' }));
    const other = `https://127.0.0.1:${await closedPort()}`;
    const asked = [];
    let set = '';
    const make = (APP_DIR) => loaded('backend/handlers/settings.js', { electron: { nativeTheme: {}, app: {} } }, ['backend/app/login.js'])({
        api: { clientHeaders: () => ({}), logout: async () => {} }, settings: { clean: (v) => cleanSite(v, { http: false }), site: () => 'https://own.test', setSite: (v) => { set = v; } }, need, str, said, signedOut() {}, studio: {}, APP_DIR,
        fetch: async (url) => { asked.push(url); return Response.json({ ok: true }); }
    });
    await assert.rejects(make(dir)['app.setSite'](other), (e) => e.status === 403 && /cannot be changed/.test(e.en) && /不能更改/.test(e.zh));
    assert.deepEqual([asked, set], [[], ''], 'the other address is not even asked');
    await make(path.join(tmp, 'no-such'))['app.setSite'](other);
    assert.equal(set, other, 'one with no address of its own takes it');
});

// ---------- Studio's set-up and its updates (3, 4, 5) ----------

let studios = 0;
/** Documents\Ybtianke Studio and the installed program beside it, both in the test's own folder; Studio's Python stands in (it cannot run) */
function studioHere(version = '0.8.6') {
    const base = path.join(tmp, `studio${++studios}`);
    const source = path.join(base, 'program', 'resources', 'studio', 'app');
    const root = path.join(base, 'Ybtianke Studio');
    const put = (file, text = 'x') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
    const exe = path.join(base, 'program', 'Ybtianke Studio.exe');
    const last = path.join(base, 'program', 'Uninstall Ybtianke Studio.exe');
    const pins = { bundleRevision: 1, blender: '4.2', ffmpeg: '7' };
    const o = {
        root, exe, version: () => { try { return JSON.parse(fs.readFileSync(path.join(root, 'app', 'version.json'), 'utf8')).tool; } catch (_) { return ''; } },
        /** Its installer runs; half: it has not come to its last file yet */
        program(tool = version, half = false) {
            put(path.join(source, 'version.json'), JSON.stringify({ tool, ...pins }));
            for (const f of ['blender/blender.exe', 'ffmpeg/ffmpeg.exe', 'studio.py', 'addon/model3d_studio/__init__.py']) put(path.join(source, f));
            put(exe);
            if (!half) put(last);
        },
        /** What the folder has already */
        folder(tool, stay = null) {
            put(path.join(root, 'app', 'version.json'), JSON.stringify({ tool, ...pins }));
            for (const f of ['blender/blender.exe', 'studio.py', 'addon/model3d_studio/__init__.py']) put(path.join(root, 'app', f));
            if (stay) put(path.join(root, 'app', 'settings', 'stay.json'), JSON.stringify(stay));
        }
    };
    o.studio = createStudio({ root, source, exe, program: () => fs.existsSync(exe), whole: () => fs.existsSync(last), run: async () => { throw new Error('no Python here'); } });
    return o;
}

test('Studio is found whenever it is installed while the app runs, once its installer is done; a set-up that failed is tried again (3)', async () => {
    const s = studioHere();
    let changed = 0;
    let open = false;
    const watch = createSetupWatch({ studio: s.studio, windowOpen: async () => open, onChange: () => { changed += 1; } });
    await watch.look();
    assert.deepEqual([s.studio.state().installed, s.version()], [false, '']);
    s.program('0.8.6', true);
    await watch.look();
    assert.equal(s.version(), '', 'half a program is not copied');
    s.program();
    open = true;
    await watch.look();
    assert.equal(s.version(), '', 'its own window sets the folder up');
    open = false;
    changed = 0;
    await watch.look();
    assert.deepEqual([s.version(), s.studio.state().installed, changed], ['0.8.6', true, 1], 'whatever the time: nobody starts the app again for it');
    await watch.look();
    assert.equal(changed, 1, 'nothing new: nothing said');

    // one that cannot be put in says why, and is tried again when what was in the way is over
    let blender = true;
    let fails = Object.assign(new Error('x'), { zh: '请关闭', en: 'Close it' });
    const w = createSetupWatch({ studio: { mark: () => 'm', setupDue: () => true, running: () => blender, setup: async () => { if (fails) throw fails; } } });
    await w.look();
    assert.deepEqual(w.error(), { zh: '请关闭', en: 'Close it' });
    fails = null;
    blender = false;
    await w.look();
    assert.equal(w.error(), null);

    // what Windows says is put into words, and it is tried again a minute later (a file another program held is free by then)
    let time = 0;
    let tries = 0;
    fails = Object.assign(new Error("EBUSY: resource busy or locked, copyfile 'C:\\a' -> 'C:\\b'"), { code: 'EBUSY' });
    const v = createSetupWatch({ studio: { mark: () => 'm', setupDue: () => true, running: () => false, setup: async () => { tries += 1; if (fails) throw fails; } }, clock: () => time });
    await v.look();
    assert.match(v.error().en, /could not be set up \(EBUSY\)/);
    assert.doesNotMatch(JSON.stringify(v.error()), /copyfile/);
    time = 30_000;
    await v.look();
    assert.equal(tries, 1, 'not every five seconds');
    fails = null;
    time = 61_000;
    await v.look();
    assert.deepEqual([tries, v.error()], [2, null]);
    assert.match(read('backend/index.js'), /setInterval\(\(\) => \{ lookAtStudio\(\); lookForSetup\(\); \}, 5000\);/);
});

test('the version somebody went back from in Studio is not put in again: not at start, not before "Download to Studio"; a newer one is (5)', async () => {
    const stay = { not: { tool: '0.8.6', bundleRevision: 1 } };
    const s = studioHere();
    s.folder('0.8.5', stay);
    s.program('0.8.6');
    await s.studio.setup();
    assert.equal(s.version(), '0.8.5');
    assert.equal(s.studio.setupDue(), false);
    const next = studioHere();
    next.folder('0.8.5', stay);
    next.program('0.8.7');
    assert.equal(next.studio.setupDue(), true);
    // (both ways in are studio.setup(): the watch at start, and the task's files on their way to Studio)
    assert.match(read('backend/work/tostudio.js'), /await studio\.setup\(\)/);
});

test('Studio\'s update is asked for where Studio is published, and its own program installs it; this app never runs its installer (4)', async () => {
    const asked = [];
    const did = [];
    const api = { get: async (url) => { asked.push(url); return { ok: true, latest: { version: '0.8.9', size: 5, url: '/app/download/ybstudio/x.exe' }, update: 'offer' }; } };
    const studio = (version, bundledVersion = '') => ({ state: () => ({ version, bundledVersion }), openProgram: async () => { did.push('opened'); return true; }, studioPy: async () => did.push('studioPy') });
    const more = { studioRoot: tmp, need, transferStart: () => did.push('download') };
    assert.deepEqual(await checkStudioUpdate(api, studio('0.8.6')), { current: '0.8.6', latest: { version: '0.8.9', size: 5 }, available: true });
    assert.match(asked[0], /platform=ybstudio&version=0\.8\.6$/);
    assert.deepEqual(await updateStudioFromSite({ api, studio: studio('0.8.6'), ...more }), { updated: false, version: '0.8.9', opened: true });
    assert.deepEqual(did, ['opened']);
    assert.deepEqual(await updateStudioFromSite({ api, studio: studio('0.8.4'), ...more }), { updated: false, version: '0.8.9', page: '/app' }, 'too old to update itself: by hand');
    assert.deepEqual(await updateStudioFromSite({ api, studio: studio('0.8.5', '0.8.9'), ...more }), { updated: false, current: '0.8.9' }, 'the program is new already');
    assert.deepEqual(did, ['opened']);
});

test('Studio\'s own window is seen by its process: known a moment later, asked anew before an update goes in (1, 11)', async () => {
    let now = 0;
    let runs = true;
    const asked = [];
    const check = createProgramCheck({ list: async (name) => { asked.push(name); return runs; }, every: 1000, clock: () => now });
    assert.equal(check.open(), false);
    await later();
    assert.equal(check.open(), true);
    assert.deepEqual(asked, ['Ybtianke Studio.exe'], 'not at every look');
    runs = null;
    assert.equal(await check.sure(), true, 'Windows did not say: as before');
    runs = false;
    assert.equal(await check.sure(), false);
});

// ---------- The release: the packaged program, the versions built, CI (2, 21) ----------

test('the packaged program can be started once as a check: in folders of its own, shown to nobody, with an answer (2)', async (t) => {
    const paths = {};
    const out = { exit: [], said: '' };
    const app = { setPath: (k, v) => { paths[k] = v; }, getVersion: () => '1.1.12', exit: (code) => out.exit.push(code) };
    assert.equal(selfCheck(app, ['Ybtianke.exe']), null, 'nothing for a normal start');
    assert.deepEqual(paths, {});
    const heard = ['uncaughtException', 'unhandledRejection'].map((e) => [e, process.listeners(e)]);
    t.after(() => { for (const [e, before] of heard) for (const f of process.listeners(e)) if (!before.includes(f)) process.off(e, f); });
    for (const stream of ['stdout', 'stderr']) {
        const write = process[stream].write;
        // (the test runner speaks to its parent through the same stream)
        t.mock.method(process[stream], 'write', function (x, ...more) { if (typeof x !== 'string' || !/^(\{"ok"|self-check: )/.test(x)) return write.call(this, x, ...more); out.said += x; return true; });
    }
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const check = selfCheck(app, ['Ybtianke.exe', '--self-check']);
    const own = path.join(os.tmpdir(), `${PREFIX}${process.pid}`);
    t.after(() => fs.rmSync(own, { recursive: true, force: true }));
    assert.deepEqual(paths, { userData: path.join(own, 'profile'), sessionData: path.join(own, 'profile'), documents: path.join(own, 'documents'), downloads: path.join(own, 'downloads') });
    const wc = Object.assign(new EventEmitter(), { looks: [null, { version: '1.1.12', words: 400 }], executeJavaScript: async () => wc.looks.shift() });
    check.watch({ webContents: wc });
    wc.emit('did-finish-load');
    await later();
    t.mock.timers.tick(250);
    await later();
    assert.deepEqual([out.exit, out.said.trim()], [[0], '{"ok":true,"version":"1.1.12"}']);
    wc.emit('render-process-gone', {}, { reason: 'crashed' });
    assert.deepEqual(out.exit, [0], 'one answer');
    out.said = '';
    selfCheck(app, ['Ybtianke.exe', '--self-check']).watch({ webContents: wc });
    wc.emit('preload-error', {}, 'C:\\x\\preload.js', new Error('gone'));
    assert.deepEqual([out.exit, out.said.trim()], [[0, 1], 'self-check: preload preload.js: gone']);
    // before anything else of the app is loaded, and without the lock of an app that is open
    const index = read('backend/index.js');
    assert.ok(index.indexOf('.selfCheck(app)') < index.indexOf('require(\'./app/settings\')'));
    assert.match(index, /if \(!check && !app\.requestSingleInstanceLock\(\)\)/);
});

test('the release waits for the program\'s own answer, for a limited time, and says what was wrong (2)', async () => {
    const script = (name, text) => { const f = path.join(tmp, `${name}.js`); fs.writeFileSync(f, text); return [f]; };
    // the app's own limits are for a person who waits; here only the two limits that are looked at are short, and a busy PC changes nothing
    const LONG = { most: 300_000, quit: 300_000, words: 60_000 };
    const run = (name, text, o = {}) => startCheck(process.execPath, { args: script(name, text), ...LONG, ...o });
    const YES = 'process.stdout.write(\'{"ok":true,"version":"1.1.12"}\\n\');';
    const all = await Promise.all([
        run('good', `if (!process.argv.includes('--self-check')) process.exit(3); ${YES}`),
        run('slow-to-end', `${YES} setInterval(() => {}, 1000);`, { quit: 300 }),
        run('bad', 'process.stderr.write("self-check: preload preload.js: gone\\n"); process.exitCode = 1;'),
        run('silent', 'setInterval(() => {}, 1000);', { most: 1500 }),
        run('dies', 'process.exitCode = 7;'),
        startCheck(path.join(tmp, 'no-such-program.exe'))
    ]);
    assert.deepEqual(all.map((r) => [r.ok, r.version, r.slow]), [[true, '1.1.12', false], [true, '1.1.12', true], [false, '', false], [false, '', false], [false, '', false], [false, '', false]]);
    assert.deepEqual([all[2].why, all[3].why], ['preload preload.js: gone', 'no answer within 1.5 s']);
    assert.match(all[4].why, /exit code 7/);
    assert.match(all[5].why, /did not start/);
});

test('a version is built once: one built before, or a newer one, stops the release; the build before moves to a folder of its own (2)', () => {
    const dist = path.join(tmp, 'dist');
    const put = (...files) => { for (const f of files) { fs.mkdirSync(path.dirname(path.join(dist, f)), { recursive: true }); fs.writeFileSync(path.join(dist, f), 'x'); } };
    assert.deepEqual([refusal(dist, '1.1.12'), keepCandidate(dist)], ['', ''], 'nothing built yet');
    put('Ybtianke-Setup-1.1.6.exe', 'candidate/Ybtianke-Setup-1.1.11.exe', 'candidate/Ybtianke-Setup-1.1.11.exe.sig', 'candidate/win-unpacked/Ybtianke.exe', 'release-1.1.9/Ybtianke-Setup-1.1.9.exe');
    assert.match(refusal(dist, '1.1.11'), /1\.1\.11 was built before: .*candidate/);
    assert.match(refusal(dist, '1.1.9'), /was built before/);
    assert.match(refusal(dist, '1.1.10'), /newer than 1\.1\.10/);
    assert.equal(refusal(dist, '1.1.12'), '');
    assert.equal(path.basename(keepCandidate(dist)), 'release-1.1.11');
    assert.ok(fs.existsSync(path.join(dist, 'release-1.1.11', 'win-unpacked', 'Ybtianke.exe')));
    assert.equal(fs.existsSync(path.join(dist, 'candidate')), false);
    assert.match(refusal(dist, '1.1.11'), /was built before/, 'wherever it is now');
    put('candidate/Ybtianke-Setup-1.1.12.exe');
    assert.equal(path.basename(keepCandidate(dist)), 'candidate-1.1.12', 'never signed: no release');
    put('candidate/Ybtianke-Setup-1.1.12.exe');
    assert.equal(path.basename(keepCandidate(dist)), 'candidate-1.1.12-2');

    // the version here is newer than the one people have (1.1.11), and the script asks all this in the right order
    const version = require('../package.json').version;
    const lock = require('../package-lock.json');
    assert.ok(compareVersions(version, '1.1.11') > 0, version);
    assert.deepEqual([lock.version, lock.packages[''].version], [version, version]);
    const script = read('scripts/release.ps1');
    const at = ['candidates.js check', 'candidates.js keep', 'build.js $Site --candidate', 'self-check.js', 'sign-release.js'].map((x) => script.indexOf(x));
    assert.ok(at.every((x, i) => x > 0 && (i === 0 || x > at[i - 1])), String(at));
});

test('CI packages the app and starts it, with nothing secret and nothing published (21)', () => {
    const text = read('.github/workflows/check.yml');
    const jobs = require('js-yaml').load(text).jobs;
    const job = Object.values(jobs).find((j) => j.steps.some((s) => /scripts\/build\.js/.test(s.run || '')));
    assert.ok(job, 'a job that builds the installer');
    assert.match(job['runs-on'], /windows/);
    const run = job.steps.map((s) => s.run || '').join('\n');
    assert.match(run, /self-check\.js dist\/win-unpacked\/Ybtianke\.exe/);
    assert.match(run, /smoke\.js --no-build/);
    assert.doesNotMatch(text, /secrets\.|sign-release|--publish always|release\.ps1/);
    for (const [, ref] of text.matchAll(/uses: \S+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/, 'fixed, not a name that can move');
});

// ---------- The installer closes Ybtianke and nothing else (1) ----------

/** The installer's own compiler, there once the app was packaged on this PC (CI packages the app in a job of its own); null without it */
function makensis() {
    const cache = path.join(process.env.LOCALAPPDATA || '', 'electron-builder', 'Cache', 'nsis');
    let names = [];
    try { names = fs.readdirSync(cache).sort().reverse(); } catch (_) { return null; }
    const dir = names.find((n) => fs.existsSync(path.join(cache, n, 'makensis.exe')));
    const plugins = names.map((n) => path.join(cache, n, 'plugins', 'x86-unicode')).find((d) => fs.existsSync(path.join(d, 'StdUtils.dll')));
    return dir && plugins ? { dir: path.join(cache, dir), plugins } : null;
}
/** What the builder gives build/installer.nsh, and a setup program that has only its check: `where` (a function or the section) */
const NSIS = (script) => `Unicode true
!define VERSION "9.9.9"
!define APP_DESCRIPTION "check"
!define APP_ID "check"
!define APP_FILENAME "YbCheck"
!define APP_EXECUTABLE_FILENAME "Ybtianke-check.exe"
!define UNINSTALL_FILENAME "Uninstall YbCheck.exe"
!define INSTALL_REGISTRY_KEY "Software\\none"
!define APP_INSTALLER_STORE_FILE "yb-check-updater\\installer.exe"
!include LogicLib.nsh
!include FileFunc.nsh
!include WinMessages.nsh
!addincludedir "${path.join(ROOT, 'node_modules', 'app-builder-lib', 'templates', 'nsis', 'include')}"
!include StdUtils.nsh
!macro _isUpdated _a _b _t _f
  \${StdUtils.TestParameter} $R9 "updated"
  StrCmp "$R9" "true" \`\${_t}\` \`\${_f}\`
!macroend
!define isUpdated \`"" isUpdated ""\`
!macro _isForceRun _a _b _t _f
  \${StdUtils.TestParameter} $R9 "force-run"
  StrCmp "$R9" "true" \`\${_t}\` \`\${_f}\`
!macroend
!define isForceRun \`"" isForceRun ""\`
!include "${script}"
OutFile "\${OUT}"
RequestExecutionLevel user
SilentInstall silent
InstallDir "$EXEDIR\\none"
Page instfiles
LangString appRunning 1033 "running"
LangString appClosing 1033 "closing"
LangString appCannotBeClosed 1033 "cannot be closed"
!insertmacro customHeader
!ifdef BUILD_UNINSTALLER
Section
  WriteUninstaller "\${UNOUT}"
SectionEnd
Function un.onInit
  SetSilent silent
  !insertmacro customCheckAppRunning
FunctionEnd
!ifdef REMOVE
\${REMOVE}
!endif
Section "un.x"
!ifdef REMOVE
  !insertmacro customRemoveFiles
!endif
SectionEnd
!else
Section
  \${GetParameters} $0
  \${GetOptions} $0 "/LATE=" $1
  \${if} $1 != ""
    ; the System plug-in's file is there and is no good yet, as while a virus scanner reads what was just unpacked
    InitPluginsDir
    FileOpen $2 "$PLUGINSDIR\\System.dll" w
    FileClose $2
    Exec '"$1" /T=700 /F=$PLUGINSDIR\\System.dll'
  \${endIf}
  !insertmacro customCheckAppRunning
SectionEnd
!endif
`;
/** Stands for a running program: ends by itself after /T=<ms> and says so; /F=<file>: removes that file then; /H=<file>: keeps it open meanwhile, and writes /O=<file> once it has it */
const RUNS = `Unicode true
!include LogicLib.nsh
!include FileFunc.nsh
Name "check app"
OutFile "\${OUT}"
RequestExecutionLevel user
SilentInstall silent
Section
  \${GetParameters} $0
  \${GetOptions} $0 "/T=" $1
  \${GetOptions} $0 "/F=" $3
  \${GetOptions} $0 "/H=" $4
  \${GetOptions} $0 "/O=" $6
  \${if} $4 != ""
    FileOpen $5 "$4" r
    \${if} $5 != ""
    \${andIf} $6 != ""
      FileOpen $2 "$6" w
      FileClose $2
    \${endIf}
  \${endIf}
  Sleep $1
  \${if} $3 != ""
    Delete "$3"
  \${endIf}
  FileOpen $2 "$EXEPATH.ended" w
  FileClose $2
SectionEnd
`;

/** Compiles these NSIS sources in a folder: (source, name, defines) → the program's file */
const compiler = (tools, dir) => async (source, name, defs = []) => {
    const nsi = path.join(dir, `${name}.nsi`);
    const out = path.join(dir, `${name}.exe`);
    fs.writeFileSync(nsi, `\ufeff${source}`);
    const args = ['-V2', '-WX', `-DOUT=${out}`, ...defs.map((d) => `-D${d}`), `-X!addplugindir /x86-unicode "${tools.plugins}"`, nsi];
    await promisify(execFile)(path.join(tools.dir, 'makensis.exe'), args, { env: { ...process.env, NSISDIR: tools.dir }, windowsHide: true });
    return out;
};

test('the installer and the uninstaller end only Ybtianke in its own folder; Ybtianke Studio beside it goes on; an update lets the app end by itself (1)', async (t) => {
    const text = read('build/installer.nsh');
    assert.equal((text.match(/^!macro customCheckAppRunning$/gm) || []).length, 1, 'the builder\'s own check ends every program whose path begins with the folder\'s');
    const tools = makensis();
    if (!tools) { t.skip('no makensis on this PC'); return; }
    const dir = path.join(tmp, 'nsis');
    fs.mkdirSync(dir);
    const said = path.join(dir, 'said.txt');
    // Windows' registry is neither read nor written here: the folder of the version there now is given, and what is written goes to a file
    const there = path.join(dir, 'P1', 'YbCheck');
    const script = path.join(dir, 'installer.nsh');
    fs.writeFileSync(script, text.replace(/ReadRegStr (\$\w+) SHELL_CONTEXT "\$\{INSTALL_REGISTRY_KEY\}" InstallLocation/g, (_m, v) => `StrCpy ${v} "${there}"`)
        .replace(/WriteRegStr SHELL_CONTEXT "\$\{INSTALL_REGISTRY_KEY\}" InstallLocation ("[^"\r\n]*")/g, (_m, v) => [`FileOpen $R1 "${said}" w`, `FileWriteUTF16LE $R1 ${v}`, 'FileClose $R1'].join('\r\n')));
    const compile = compiler(tools, dir);
    const un = path.join(dir, 'un.exe');
    const [app, setup, maker] = await Promise.all([compile(RUNS, 'app'), compile(NSIS(script), 'install'), compile(NSIS(script), 'make-un', ['BUILD_UNINSTALLER', `UNOUT=${un}`])]);
    // (a folder of their own for what they unpack: two such programs that start at the same instant can get the same name in Temp)
    const temp = path.join(dir, 'temp');
    fs.mkdirSync(temp);
    const env = { ...process.env, TEMP: temp, TMP: temp };
    const run = (exe, args) => new Promise((resolve, reject) => { spawn(exe, args, { windowsVerbatimArguments: true, stdio: 'ignore', env }).once('error', reject).once('exit', resolve); });
    await run(maker, ['/S']);

    const mine = [];
    const ended = (c) => c.exitCode !== null || c.signalCode !== null;
    t.after(() => Promise.all(mine.filter((c) => !ended(c)).map((c) => new Promise((r) => { c.once('exit', r); c.kill(); }))));
    let stages = 0;
    /** Copies of the small program running from these files, each for its time; → which of them still run, asked later */
    async function stage(programs) {
        const base = path.join(dir, `P${++stages}`);
        const started = Object.entries(programs).map(([name, ms]) => {
            const file = path.join(base, name);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.copyFileSync(app, file);
            const child = spawn(file, [`/T=${ms}`], { stdio: 'ignore', env });
            mine.push(child);
            return [name, child];
        });
        await new Promise((r) => { setTimeout(r, 400); });
        return { base, running: () => started.filter(([, c]) => !ended(c)).map(([name]) => name) };
    }
    const APP = 'YbCheck/Ybtianke-check.exe';
    const STUDIO = ['YbCheck Studio/Ybtianke Studio.exe', 'YbCheck Studio/Ybtianke-check.exe', 'Elsewhere/Ybtianke-check.exe'];
    const beside = Object.fromEntries(STUDIO.map((f) => [f, 60_000]));

    // by hand, into another folder: the copy that is there now is closed, under its name of before too
    let s = await stage({ [APP]: 60_000, 'YbCheck/Model3D.exe': 60_000, ...beside });
    assert.equal(await run(setup, ['/S', `/D=${path.join(s.base, 'New place')}`]), 0);
    assert.deepEqual(s.running(), STUDIO);
    assert.equal(fs.readFileSync(said, 'utf16le'), `${there}\\.`, 'the uninstaller of a version before then finds no program to end');

    s = await stage({ [APP]: 1500, ...beside });
    assert.equal(await run(setup, ['/S --updated', `/D=${path.join(s.base, 'YbCheck')}`]), 0);
    assert.deepEqual(s.running(), STUDIO);
    assert.ok(fs.existsSync(path.join(s.base, `${APP}.ended`)), 'the app was ending: it was not cut off');

    s = await stage({ [APP]: 60_000, ...beside });
    assert.equal(await run(un, ['/S', `_?=${path.join(s.base, 'YbCheck')}`]), 0);
    assert.deepEqual(s.running(), STUDIO);

    s = await stage({ [APP]: 60_000, ...beside });
    assert.equal(await run(setup, [`/S /LATE=${app}`, `/D=${path.join(s.base, 'YbCheck')}`]), 0, 'its plug-in cannot be used in the first moments: it waits, and does not crash');
    assert.deepEqual(s.running(), STUDIO);
});

test('an uninstall takes all files or none: with one in use the program keeps its uninstaller and the exit code says so; "Start with Windows" and the setup programs kept go with a real uninstall only (D1, D2, D8)', async (t) => {
    const text = read('build/installer.nsh');
    const leave = text.slice(text.indexOf('Function ybExistingLeave'));
    assert.ok(leave.indexOf('Delete "$ybDir\\$ybUninst"') > leave.indexOf('${ifNot} ${FileExists} "$ybDir\\$ybExe"'), 'the uninstaller goes only once the program is gone');
    const tools = makensis();
    if (!tools) { t.skip('no makensis on this PC'); return; }
    const dir = path.join(tmp, 'nsis-remove');
    const temp = path.join(dir, 'temp');
    fs.mkdirSync(temp, { recursive: true });
    const gone = path.join(dir, 'gone.txt');
    const script = path.join(dir, 'installer.nsh');
    // Windows' registry is not touched: a value that would be deleted is noted in a file
    // (nor are this PC's own folders: AppData is a folder of the test)
    const [roaming, local] = [path.join(dir, 'roaming'), path.join(dir, 'local')];
    fs.writeFileSync(script, text.replace(/\$LOCALAPPDATA/g, () => local).replace(/\$APPDATA/g, () => roaming).replace(/DeleteRegValue HKCU ("[^"]*") ("[^"]*")/g, (_m, key, name) => [`FileOpen $R1 "${gone}" a`, 'FileSeek $R1 0 END', `FileWriteUTF16LE $R1 ${key}`, `FileWriteUTF16LE $R1 ${name}`, 'FileClose $R1'].join('\r\n')));
    const builder = read('node_modules/app-builder-lib/templates/nsis/uninstaller.nsh').replace(/\r\n/g, '\n');
    const theirs = ['un.atomicRMDir', 'un.restoreFiles'].map((n) => builder.match(new RegExp(`^Function ${n.replace('.', '\\.')}$[\\s\\S]*?^FunctionEnd$`, 'm'))[0]).join('\n');
    const compile = compiler(tools, dir);
    const un = path.join(dir, 'un.exe');
    const [app, maker] = await Promise.all([compile(RUNS, 'app'), compile(NSIS(script).replace('${REMOVE}', theirs), 'make-un', ['BUILD_UNINSTALLER', 'REMOVE', `UNOUT=${un}`])]);
    const env = { ...process.env, TEMP: temp, TMP: temp };
    const run = (exe, args) => new Promise((resolve, reject) => { spawn(exe, args, { windowsVerbatimArguments: true, stdio: 'ignore', env }).once('error', reject).once('exit', resolve); });
    await run(maker, ['/S']);
    const files = ['Uninstall YbCheck.exe', 'Ybtianke-check.exe', 'ffmpeg.dll', 'resources/app.asar', 'resources/deep/x.node'];
    const put = (name) => {
        const base = path.join(dir, name, 'YbCheck');
        for (const f of files) { fs.mkdirSync(path.dirname(path.join(base, f)), { recursive: true }); fs.writeFileSync(path.join(base, f), f); }
        return base;
    };
    const setups = [path.join(roaming, 'Ybtianke', 'installers', 'Ybtianke-Setup-1.1.1.exe'), path.join(roaming, 'Ybtianke', 'installers', 'Ybtianke-Setup-1.1.1.exe.release.json'),
        ...['installer.exe', 'current.blockmap', path.join('pending', 'x.exe')].map((f) => path.join(local, 'yb-check-updater', f))];
    const session = path.join(roaming, 'Ybtianke', 'session.bin');
    for (const f of [...setups, session]) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); }
    const setupsThere = () => setups.filter((f) => fs.existsSync(f)).length;
    const there = (base) => files.filter((f) => fs.existsSync(path.join(base, f)));

    /** A program that has this file open for so long; → once it has it (it says so: a look at the file from here could be what keeps it from opening it) */
    const hold = async (file, ms, says) => {
        const child = spawn(app, [`/T=${ms}`, `/H=${file}`, `/O=${says}`], { windowsVerbatimArguments: true, stdio: 'ignore', env });
        const over = new Promise((r) => { child.once('exit', r); });
        t.after(() => { child.kill(); return over; });
        await until(() => fs.existsSync(says));
        assert.throws(() => fs.renameSync(file, `${file}.x`), 'held: it cannot be renamed');
        return { child, over };
    };
    const kept = put('held');
    const { child: holds, over } = await hold(path.join(kept, 'resources', 'app.asar'), 60_000, path.join(dir, 'holds.txt'));
    assert.equal(await run(un, ['/S', `_?=${kept}`]), 2);
    assert.deepEqual([there(kept), fs.existsSync(gone), setupsThere()], [files, false, setups.length]);
    holds.kill();
    await over;
    assert.equal(await run(un, ['/S', `_?=${kept}`]), 0, 'and it can be tried again');
    assert.equal(fs.existsSync(kept), false);
    const noted = fs.readFileSync(gone, 'utf16le');
    assert.match(noted, /CurrentVersion\\Runcheck/);
    assert.match(noted, /StartupApproved\\Runcheck/);
    assert.deepEqual([setupsThere(), fs.existsSync(path.dirname(setups[0])), fs.existsSync(path.join(local, 'yb-check-updater')), fs.existsSync(session)], [0, false, false, true], 'the sign-in stays');

    // closed a moment ago: it does not run any more, and Windows still holds its file
    const closed = put('closed');
    const { over: free } = await hold(path.join(closed, 'Ybtianke-check.exe'), 4000, path.join(dir, 'lets.txt'));
    assert.equal(await run(un, ['/S', `_?=${closed}`]), 0, 'it waits for the file');
    assert.equal(fs.existsSync(closed), false);
    await free;

    fs.rmSync(gone);
    fs.mkdirSync(path.dirname(setups[0]), { recursive: true });
    fs.writeFileSync(setups[0], 'x');
    const updated = put('updated');
    assert.equal(await run(un, ['/S --updated', `_?=${updated}`]), 0);
    assert.deepEqual([fs.existsSync(updated), fs.existsSync(gone), setupsThere()], [false, false, 1], 'an update leaves the choice as it is, and the version to go back to');
});
