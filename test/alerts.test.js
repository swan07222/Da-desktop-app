'use strict';

// Notifications kept until closed; a busy chat fetched once it settles; the unread count starts again after sign-out
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const { EventEmitter } = require('events');

const shown = [];
class FakeNote extends EventEmitter {
    constructor(o) { super(); this.o = o; }
    show() { shown.push(this); }
    static isSupported() { return true; }
}
const fakes = { electron: { app: { setBadgeCount() {} }, Notification: FakeNote, nativeImage: { createFromBitmap: () => ({}) } } };
const load = Module._load;
Module._load = function (name, ...rest) { return name in fakes ? fakes[name] : load.call(this, name, ...rest); };
const { createAlerts } = require('../src/main/app/alerts');
Module._load = load;
const { keepNote, keptNotes } = require('../src/main/app/notes');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('notifications are kept until closed or clicked', () => {
    const before = keptNotes();
    const a = keepNote(new FakeNote({}));
    const b = keepNote(new FakeNote({}));
    assert.equal(keptNotes(), before + 2);
    a.emit('click');
    b.emit('close');
    assert.equal(keptNotes(), before);
});

test('a chat changing fast is fetched once it settles; the unread count starts again after sign-out', async () => {
    const asked = [];
    let unread = 1;
    const account = { id: 'a1', status: 'active' };
    const ctx = {
        api: {
            account: () => account,
            get: async (p) => {
                asked.push(p);
                if (p === '/chat/api/unread') return { total: unread };
                if (p === '/chat/api/conversations') return { conversations: [{ id: 'c1', unread: 1, title: 'T', last: { text: 'hi' } }] };
                return { messages: [] };
            }
        },
        settings: { get: (_k, f) => f },
        teamNow: { event() {} },
        chatCache: { putList() {}, putMessages() {}, messages: () => [] },
        send() {}, T: () => ({ newMessage: 'new', file: 'file', unread: (n) => String(n) }), icon: () => null, notifyOn: () => true, win: null
    };
    const al = createAlerts(ctx);
    for (let i = 0; i < 5; i++) al.liveEvent('chat', { id: 'c1' });
    await wait(700);
    assert.equal(asked.filter((p) => p.startsWith('/chat/api/c/c1/messages')).length, 1, 'one fetch of the messages for five changes');
    const told = shown.length;
    assert.ok(told >= 1, 'a new message told');
    al.setUnread(0);      // signed out
    unread = 1;
    await al.checkUnread({ tell: 'c1' });
    await wait(20);
    assert.equal(shown.length, told + 1, 'the same count after a sign-out is new again');
});

test('sign-out clears queued chat work and invalidates an outstanding badge request', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const reply = Promise.withResolvers();
    let calls = 0;
    const alerts = createAlerts({
        api: { account: () => ({ id: 'a', status: 'active' }), get() { calls++; return reply.promise; } },
        send() {}, win: null
    });
    const check = alerts.checkUnread();
    alerts.liveEvent('chat', { id: 'a' });
    alerts.resetAlerts();
    reply.resolve({ total: 7 });
    await check;
    t.mock.timers.tick(1000);
    assert.equal(calls, 1);
    assert.equal(alerts.unreadNow(), 0);
});
