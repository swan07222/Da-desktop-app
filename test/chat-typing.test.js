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
