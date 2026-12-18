'use strict';

// The live socket (src/main/net/live.js) with a fake WebSocket, and app:// (src/main/app/protocol.js): its path checks
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { createLive } = require('../src/main/net/live');
const { createProtocol } = require('../src/main/app/protocol');

const tick = () => new Promise((r) => setImmediate(r));

function fakeSockets() {
    const made = [];
    class FakeSocket extends EventEmitter {
        constructor(url, opts) { super(); this.url = url; this.opts = opts; this.readyState = 0; this.sent = []; made.push(this); }
        send(s) { this.sent.push(s); }
        close() { this.readyState = 3; this.emit('close', 1000); }
        terminate() { this.close(); }
        open() { this.readyState = 1; this.emit('open'); }
    }
    return { FakeSocket, made };
}

test('live socket: signed-in token on wss, events passed on, a refused token refreshed, a late close of an old socket ignored', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { FakeSocket, made } = fakeSockets();
    let token = 'A1';
    let refreshes = 0;
    const events = [];
    const states = [];
    const live = createLive({
        site: () => 'https://site.test',
        api: { signedIn: () => true, accessToken: () => token, clientHeaders: () => ({ 'X-Client': 'app' }), refresh: async () => { refreshes += 1; token = 'A2'; return true; } },
        onEvent: (e, d) => events.push([e, d]), onState: (v) => states.push(v), WebSocket: FakeSocket
    });
    live.start();
    await tick();
    assert.equal(made.length, 1);
    assert.equal(made[0].url, 'wss://site.test/live/ws');
    assert.equal(made[0].opts.headers.Authorization, 'Bearer A1');
    made[0].open();
    assert.equal(live.online(), true);
    made[0].emit('message', Buffer.from(JSON.stringify({ event: 'chat', data: { id: 'c1' } })), false);
    made[0].emit('message', Buffer.from('not json'), false);
    made[0].emit('message', Buffer.from('x'), true);
    assert.deepEqual(events, [['open', {}], ['chat', { id: 'c1' }]]);
    assert.equal(live.send('typing', { id: 'c1' }), true);
    // the token refused: refreshed, then a new socket with the new token
    made[0].emit('unexpected-response', { destroy() {} }, { statusCode: 401, destroy() {} });
    assert.equal(live.online(), false);
    t.mock.timers.tick(30_000);
    await tick(); await tick();
    assert.equal(refreshes, 1);
    assert.equal(made.length, 2);
    assert.equal(made[1].opts.headers.Authorization, 'Bearer A2');
    made[1].open();
    made[0].emit('close', 1006);    // the old one closing late
    assert.equal(live.online(), true, 'the new socket stays online');
    live.stop();
    assert.equal(live.online(), false);
    assert.equal(live.send('typing', {}), false);
    t.mock.timers.tick(120_000);
    await tick();
    assert.equal(made.length, 2, 'stopped: no new socket');
    assert.deepEqual(states, [true, false, true, false]);
});

test('live socket: signed out, nothing is opened', async () => {
    const { FakeSocket, made } = fakeSockets();
    const live = createLive({ site: () => 'https://site.test', api: { signedIn: () => false, accessToken: () => '', clientHeaders: () => ({}), refresh: async () => false }, onEvent() {}, WebSocket: FakeSocket });
    live.start();
    await tick();
    assert.equal(made.length, 0);
});

test('app:// serves only the window\'s own files: no way out of its folder, site media only signed in, calls only to the named server', async () => {
    let asked = 0;
    const p = createProtocol({ api: { account: () => null, accessToken: () => '', authed: async () => { asked += 1; return new Response('x', { status: 200, headers: { 'content-type': 'image/png' } }); } }, win: null });
    const get = (u) => p.serveUi(new Request(u));
    for (const bad of ['app://m3d/..%2f..%2fpackage.json', 'app://m3d/%2e%2e/%2e%2e/main/index.js', 'app://m3d/..%5c..%5cpackage.json', 'app://m3d/c/..%2f..%2f..%2fpackage.json', 'app://m3d/%E0%A4%A']) {
        const r = await get(bad);
        assert.equal(r.status, 404, bad);
    }
    // the window's own files (only once the window is built: npm run build:renderer)
    if (require('fs').existsSync(require('path').join(__dirname, '..', 'src', 'renderer', 'dist', 'index.html'))) {
        const index = await get('app://m3d/');
        assert.equal(index.status, 200);
        assert.match(index.headers.get('content-security-policy'), /default-src 'none'/);
        assert.equal(index.headers.get('x-content-type-options'), 'nosniff');
        // a site page is the window again (index.html)
        assert.equal((await get('app://m3d/chat')).headers.get('content-type'), 'text/html; charset=utf-8');
    }
    // a site picture while signed out: not fetched
    const media = await get('app://m3d/uploads/x.png');
    assert.equal(media.status, 404);
    assert.equal(asked, 0);
    assert.equal(p.mayLoad('https://media.test/x'), false);
    p.allowMedia('wss://media.test/rtc');
    assert.equal(p.mayLoad('https://media.test/x'), true);
    assert.equal(p.mayLoad('http://media.test/x'), false);
    p.forgetMedia();
    assert.equal(p.mayLoad('wss://media.test/rtc'), false);
    assert.equal(p.isAppWindow({}), false);
});
