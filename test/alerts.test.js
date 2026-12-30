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
const { createAlerts } = require('../backend/app/alerts');
Module._load = load;
const { keepNote, keptNotes } = require('../backend/app/notes');

const flush = () => new Promise((r) => setImmediate(r));
const chat = (id, seq, from = 'other') => ({ id, title: id, unread: 1, last: { seq, from, text: 'hi' } });

test('notifications are kept until closed or clicked', () => {
    const before = keptNotes();
    const a = keepNote(new FakeNote({}));
    const b = keepNote(new FakeNote({}));
    assert.equal(keptNotes(), before + 2);
    a.emit('click');
    b.emit('close');
    assert.equal(keptNotes(), before);
});

test('chat bursts notify once per conversation even when the badge refreshed first', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const before = shown.length;
    const asked = [];
    const conversations = [chat('c1', 5), chat('c2', 7), chat('old', 2)];
    const account = { id: 'a1', status: 'active' };
    const ctx = {
        api: {
            account: () => account,
            get: async (p) => {
                asked.push(p);
                if (p === '/chat/api/unread') return { total: 3 };
                if (p === '/chat/api/conversations') return { total: 3, conversations };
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
    al.liveEvent('chat', { id: 'c2' });
    await al.checkUnread();
    t.mock.timers.tick(700);
    await flush();
    assert.equal(asked.filter((p) => p.startsWith('/chat/api/c/c1/messages')).length, 1, 'one fetch of the messages for five changes');
    assert.equal(asked.filter((p) => p === '/chat/api/conversations').length, 1);
    assert.deepEqual(shown.slice(before).map(n => n.o.title), ['c1', 'c2']);
    al.liveEvent('chat', { id: 'c1' });
    al.liveEvent('chat', { id: 'c2', change: 'react', seq: 7 });
    t.mock.timers.tick(700);
    await flush();
    assert.equal(shown.length, before + 2, 'receipts and reactions do not repeat banners');
    al.resetAlerts();
    al.liveEvent('chat', { id: 'c1' });
    t.mock.timers.tick(700);
    await flush();
    assert.equal(shown.length, before + 3, 'a new session can notify at the same sequence');
});

test('only the conversation being read suppresses banners, including during fallback polling', () => {
    const before = shown.length;
    let focused = true, minimized = false, visible = true, enabled = true;
    const opened = [];
    const alerts = createAlerts({
        api: { account: () => ({ id: 'me', status: 'active' }) },
        win: { isDestroyed: () => false, isVisible: () => visible, isFocused: () => focused, isMinimized: () => minimized, setOverlayIcon() {}, flashFrame() {} },
        notifyOn: () => enabled, icon: () => null, show() {},
        send(event, data) { if (event === 'open') opened.push(data); }
    });
    const poll = (...conversations) => alerts.observeChats('me', { conversations });
    alerts.setViewing({ screen: 'chats', id: 'c1' });
    poll(chat('c1', 1), chat('c2', 1));
    assert.equal(shown.length, before, 'no backlog at startup');
    poll(chat('c1', 2), chat('c2', 2));
    assert.deepEqual(shown.slice(before).map(n => n.o.title), ['c2']);
    shown[before].emit('click');
    assert.deepEqual(opened, [{ screen: 'chats', id: 'c2' }]);
    focused = false;
    poll(chat('c1', 2), chat('c2', 1));
    assert.equal(shown.length, before + 1, 'losing focus does not replay old messages');
    poll(chat('c1', 3));
    minimized = true;
    poll(chat('c1', 4));
    visible = false;
    poll(chat('c1', 5));
    assert.equal(shown.length, before + 4, 'behind, minimized and in tray');
    enabled = false;
    poll(chat('c1', 6));
    enabled = true;
    poll(chat('c1', 6), chat('c2', 3, 'me'), { ...chat('c3', 1), unread: 0 });
    assert.equal(shown.length, before + 4, 'muted, self and read messages stay silent');
    alerts.resetAlerts();
    shown.at(-1).emit('click');
    assert.equal(opened.length, 1, 'old banners cannot open a chat after signing out');
});

test('lost live events are recovered on badge refresh and reconnect, never after sign-out', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const before = shown.length;
    const delayed = Promise.withResolvers();
    let seq = 1;
    const alerts = createAlerts({
        api: {
            account: () => ({ id: 'me', status: 'active' }),
            get: async p => {
                if (p === '/chat/api/unread') return { total: seq };
                if (seq === 4) return delayed.promise;
                return { total: 2, conversations: [chat('c1', seq)] };
            }
        },
        send() {}, win: null, notifyOn: () => true, icon: () => null,
        chatCache: { putList() {} }, settings: { get: (_k, f) => f }
    });
    alerts.observeChats('me', { total: 1, conversations: [chat('c1', seq)] });
    seq = 2;
    await alerts.checkUnread();
    t.mock.timers.tick(500);
    await flush();
    assert.equal(shown.length, before + 1);
    seq = 3;
    alerts.liveEvent('open', {});
    t.mock.timers.tick(500);
    await flush();
    assert.equal(shown.length, before + 2, 'reconnect with the same total');
    seq = 4;
    alerts.liveEvent('open', {});
    t.mock.timers.tick(500);
    alerts.resetAlerts();
    delayed.resolve({ total: 4, conversations: [chat('c1', seq)] });
    await flush();
    assert.equal(shown.length, before + 2);
    assert.equal(alerts.unreadNow(), 0);
});

test('a message arriving during a slow list request gets a fresh snapshot', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const before = shown.length;
    const first = Promise.withResolvers();
    let requests = 0;
    const alerts = createAlerts({
        api: {
            account: () => ({ id: 'me', status: 'active' }),
            get: async p => {
                if (p !== '/chat/api/conversations') return { messages: [] };
                return ++requests === 1 ? first.promise : { conversations: [chat('c1', 2)] };
            }
        },
        send() {}, win: null, notifyOn: () => true, icon: () => null,
        chatCache: { putList() {}, putMessages() {}, messages: () => [] }, settings: { get: (_k, f) => f }
    });
    alerts.observeChats('me', { conversations: [chat('c1', 1)] });
    alerts.liveEvent('open', {});
    t.mock.timers.tick(500);
    alerts.liveEvent('chat', { id: 'c1' });
    t.mock.timers.tick(500);
    assert.equal(requests, 1);
    first.resolve({ conversations: [chat('c1', 1)] });
    await flush();
    t.mock.timers.tick(500);
    await flush();
    assert.equal(requests, 2);
    assert.equal(shown.length, before + 1);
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

test('out of a group: its messages are not asked for, a late answer is not kept, its copy goes; back in, it works again', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const asked = [], removed = [], kept = [], sent = [];
    let answer = Promise.withResolvers();
    const al = createAlerts({
        api: { account: () => ({ id: 'me', status: 'active' }), get: (p) => { asked.push(p); return p.includes('/messages') ? answer.promise : Promise.resolve({ conversations: [] }); } },
        settings: { get: (_k, f) => f }, teamNow: { event() {} }, notifyOn: () => false, icon: () => null, win: null,
        chatCache: { putList() {}, messages: () => [], putMessages: (_a, id) => kept.push(id), remove: async (a, id) => { removed.push([a, id]); } },
        send: (event, data) => sent.push([event, data])
    });
    const messagesAsked = () => asked.filter((p) => p.includes('/messages')).length;
    al.liveEvent('chat', { id: 'g1' });
    al.liveEvent('chat', { id: 'g1', gone: true });
    t.mock.timers.tick(700);
    await flush();
    assert.equal(messagesAsked(), 0);
    assert.deepEqual(removed, [['me', 'g1']]);
    assert.ok(asked.includes('/chat/api/conversations'), 'the list is read again');
    al.liveEvent('chat', { id: 'g1' });
    t.mock.timers.tick(700);
    await flush();
    assert.equal(messagesAsked(), 1, 'back in the group');
    al.liveEvent('chat', { id: 'g1', gone: true });
    answer.resolve({ messages: [{ seq: 1 }] });
    await flush();
    assert.deepEqual(kept, []);
    assert.equal(sent.some(([e]) => e === 'chat-messages'), false);
    assert.doesNotThrow(() => { al.liveEvent('chat', { id: '../x', gone: true }); al.liveEvent('chat', { id: 'nobody', gone: true }); });
});

test('a notice is told with the window in front too, once, and its click opens the page it is about; an announcement opens the announcements', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const before = shown.length;
    const opened = [];
    const feed = { items: [{ id: 'n1', text: 'Shot returned', projectTitle: 'Film', url: '/g/work?tab=fix', read: false }] };
    let front = true;
    const alerts = createAlerts({
        api: { account: () => ({ id: 'me', status: 'active' }), get: async p => (p === '/notices/api/pending' ? { list: [{ id: 'a1', title: 'New rule' }] } : feed) },
        win: { isDestroyed: () => false, isVisible: () => true, isFocused: () => front, isMinimized: () => false, setOverlayIcon() {}, flashFrame() {} },
        notifyOn: () => true, icon: () => null, show() {}, T: () => ({ newNotice: 'Notice' }), str: (v, n) => String(v).slice(0, n),
        send(event, data) { if (event === 'open') opened.push(data); }
    });
    const event = async data => { alerts.liveEvent('notice', data); t.mock.timers.tick(700); await flush(); };
    await event({});
    await event({});
    assert.deepEqual(shown.slice(before).map(n => n.o.body), ['Shot returned · Film'], 'once');
    shown.at(-1).emit('click');
    await event({ announcement: 'a1' });
    assert.equal(shown.length, before + 1, 'an announcement comes up in the window in front by itself');
    front = false;
    await event({ announcement: 'a1' });
    assert.equal(shown.at(-1).o.body, 'New rule');
    shown.at(-1).emit('click');
    assert.deepEqual(opened, [{ screen: 'page', url: '/g/work?tab=fix' }, { screen: 'page', url: '/notices' }]);
    alerts.resetAlerts();
});
