'use strict';

// Online for the others while somebody is at the PC (backend/app/presence.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createPresence, IDLE_MS } = require('../backend/app/presence');

function setup() {
    const sent = [];
    const link = { up: true };
    const power = Object.assign(new EventEmitter(), {
        state: 'active', asked: 0,
        getSystemIdleState(seconds) { this.asked = seconds; return this.state; }
    });
    let look = () => {};
    const p = createPresence({
        send: (type, data) => { if (!link.up) return false; sent.push(`${type}:${data.away}`); return true; },
        setTimer: (f) => { look = f; return 1; }
    });
    p.follow(power);
    return { p, sent, power, link, later: () => look() };
}

test('presence: an idle PC is away, and somebody back at it is online again', () => {
    const { sent, power, later } = setup();
    later();
    assert.deepEqual(sent, [], 'a new connection already counts as here');
    assert.equal(power.asked, IDLE_MS / 1000);
    power.state = 'idle';
    later();
    later();
    power.state = 'active';
    later();
    assert.deepEqual(sent, ['presence:true', 'presence:false']);
});

test('presence: locking the PC says so at once', () => {
    const { sent, power } = setup();
    power.state = 'locked';
    power.emit('lock-screen');
    power.state = 'active';
    power.emit('unlock-screen');
    assert.deepEqual(sent, ['presence:true', 'presence:false']);
});

test('presence: the window behind another, minimised or in the tray stays online', () => {
    const { p, sent } = setup();
    const page = Object.assign(new EventEmitter(), { send: () => {} });
    const win = Object.assign(new EventEmitter(), { webContents: page, isVisible: () => false, isMinimized: () => true, isDestroyed: () => false });
    p.watch(win);
    for (const ev of ['blur', 'minimize', 'hide']) win.emit(ev);
    assert.deepEqual(sent, []);
});

test('presence: a new connection is told again when nobody is there, and what did not go is sent later', () => {
    const { p, sent, power, link, later } = setup();
    power.state = 'idle';
    link.up = false;
    later();
    assert.deepEqual(sent, []);
    link.up = true;
    p.opened();
    p.opened();
    assert.deepEqual(sent, ['presence:true', 'presence:true']);
});
