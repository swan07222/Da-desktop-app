'use strict';

// Typing hints go up the live connection; when it has just closed, the same signal goes as a request

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const load = Module._load;
Module._load = function (name, ...rest) { return name === 'electron' ? { desktopCapturer: {} } : load.call(this, name, ...rest); };
const handlers = require('../src/main/handlers/chat');
Module._load = load;

function setup(socketUp) {
    const posts = [];
    const sent = [];
    const ctx = {
        api: { post: async (url, body) => { posts.push([url, body]); return { ok: true }; } },
        live: { send: (type, data) => { sent.push([type, data]); return socketUp; } },
        need: (ok) => { if (!ok) throw new Error('bad'); }
    };
    return { h: handlers(ctx), posts, sent };
}

test('typing goes up the live connection when it is open', async () => {
    const { h, posts, sent } = setup(true);
    assert.equal(await h['chat.typing']('c_abc123', true), true);
    assert.deepEqual(sent, [['chat.typing', { id: 'c_abc123', on: true }]]);
    assert.equal(posts.length, 0);
});

test('typing is sent as a request when the connection just closed', async () => {
    const { h, posts } = setup(false);
    assert.equal(await h['chat.typing']('c_abc123', false), true);
    assert.deepEqual(posts, [['/chat/api/c/c_abc123/typing', { on: '0' }]]);
});

test('a file picker that outlives its chat session never sends to the next account', async () => {
    const session = new AbortController();
    const h = handlers({
        api: { sessionSignal: () => session.signal },
        need: assert.ok,
        pickFile: async () => { session.abort(); return __filename; },
        send: () => assert.fail('file belongs to an expired session')
    });
    assert.deepEqual(await h['chat.sendFile']('c1', 'cid'), { cancelled: true });
});

test('screenshot previews expire, are single-use and cannot cross sign-ins', t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const previews = require('../src/main/chat/studioshot').createPreviews();
    const account = new AbortController();
    const image = { name: 'photo', png: Buffer.from('png') };
    const save = () => previews.keep(account.signal, 'c1', image);
    const old = save(), token = save();
    assert.equal(previews.take(account.signal, 'c1', old), null);
    assert.equal(previews.take(new AbortController().signal, 'c1', token), null);
    assert.deepEqual(previews.take(account.signal, 'c1', token), image);
    assert.equal(previews.take(account.signal, 'c1', token), null);
    const stale = save();
    t.mock.timers.tick(600_001);
    assert.equal(previews.take(account.signal, 'c1', stale), null);
    const last = save();
    account.abort();
    assert.equal(previews.take(account.signal, 'c1', last), null);
});
