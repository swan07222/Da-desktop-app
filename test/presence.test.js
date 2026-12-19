'use strict';

// Online for the others only while the window is in front (src/main/app/presence.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPresence } = require('../src/main/app/presence');

function setup(up = true) {
    const sent = [];
    let fire = null;
    const p = createPresence({
        send: (type, data) => { if (!up) return false; sent.push(`${type}:${data.away}`); return true; },
        setTimer: (f) => { fire = f; return 1; }, clearTimer: () => { fire = null; }
    });
    return { p, sent, later: () => { const f = fire; fire = null; if (f) f(); } };
}

test('presence: hidden or minimised is away at once, back in front is online', () => {
    const { p, sent } = setup();
    p.set({ visible: true, focus: true });
    assert.deepEqual(sent, [], 'a new connection is already "in front"');
    p.set({ visible: false });
    p.set({ visible: true });
    assert.deepEqual(sent, ['presence:true', 'presence:false']);
});

test('presence: another window in front is away only after a while, and focus brings it back', () => {
    const { p, sent, later } = setup();
    p.set({ focus: false });
    assert.deepEqual(sent, []);
    later();
    assert.deepEqual(sent, ['presence:true']);
    p.set({ focus: true });
    assert.deepEqual(sent, ['presence:true', 'presence:false']);
    p.set({ focus: false });
    p.set({ focus: true });
    later();
    assert.deepEqual(sent, ['presence:true', 'presence:false'], 'a short look elsewhere says nothing');
});

test('presence: a new connection is told again what the window is', () => {
    const { p, sent } = setup();
    p.set({ visible: false });
    p.opened();
    assert.deepEqual(sent, ['presence:true', 'presence:true']);
});
