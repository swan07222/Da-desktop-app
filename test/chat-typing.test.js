'use strict';

// Typing hints go up the live connection; when it has just closed, the same signal goes as a request

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const load = Module._load;
Module._load = function (name, ...rest) { return name === 'electron' ? { desktopCapturer: {} } : load.call(this, name, ...rest); };
const handlers = require('../src/main/handlers/chat');
Module._load = load;
const { createCalls } = require('../src/main/net/upload');
const { ApiError } = require('../src/main/net/response');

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

const recording = { bytes: Uint8Array.of(26, 69, 223, 163), name: 'voice.webm', type: 'audio/webm', voice: 1930 };

test('a lost voice acknowledgement retries once with identical multipart bytes and message id', async () => {
    const session = new AbortController();
    const calls = createCalls();
    const attempts = [];
    const h = handlers({
        calls, need: assert.ok, send() {},
        api: { sessionSignal: () => session.signal, async call(method, url, body, opts) {
            assert.equal(method, 'POST');
            assert.equal(url, '/chat/api/c/c1/messages');
            assert.equal(opts.timeoutMs, 60_000);
            const bytes = await new Response(body()).bytes();
            attempts.push(bytes);
            const f = await new Response(bytes, { headers: opts.headers }).formData();
            assert.equal(f.get('cid'), 'voice-id');
            assert.equal(f.get('voice'), '1930');
            assert.equal(f.get('replyTo'), '7');
            assert.equal(f.get('file').type, 'audio/webm');
            assert.deepEqual(await f.get('file').bytes(), recording.bytes);
            if (attempts.length === 1) throw new ApiError(0, 'network');
            return { message: { seq: 8 } };
        } }
    });
    const answer = await h['chat.sendData']('c1', 'voice-id', { ...recording, replyTo: 7 });
    assert.equal(answer.message.seq, 8);
    assert.equal(attempts.length, 2);
    assert.deepEqual(attempts[0], attempts[1]);
    assert.equal(calls.size(), 0);
});

test('voice retries stop on sign-out, cancellation, server refusal or a missing deduplication key', async () => {
    for (const reason of ['sign-out', 'cancel', 'refused', 'short-id', 'offline']) {
        const session = new AbortController();
        const calls = createCalls();
        let count = 0;
        const h = handlers({
            calls, need: assert.ok, send() {},
            api: { sessionSignal: () => session.signal, async call() {
                count++;
                if (reason === 'sign-out') session.abort();
                if (reason === 'cancel') calls.cancel('voice-id');
                if (reason === 'refused') throw new ApiError(429, 'rate-limited');
                throw new ApiError(0, 'network');
            } }
        });
        await assert.rejects(h['chat.sendData']('c1', reason === 'short-id' ? 'id' : 'voice-id', recording), ApiError);
        assert.equal(count, reason === 'offline' ? 2 : 1, reason);
        assert.equal(calls.size(), 0);
    }
});

test('chat uploads reject invalid duration, media type and reply metadata before posting', async () => {
    const h = handlers({ need: assert.ok, api: { sessionSignal: () => new AbortController().signal } });
    for (const invalid of [{ voice: 0 }, { voice: 300001 }, { voice: '1000' }, { type: 'image/png' }, { replyTo: -1 }, { replyTo: 1.5 }]) {
        await assert.rejects(h['chat.sendData']('c1', 'voice-id', { ...recording, ...invalid }), { status: 400 });
    }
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
