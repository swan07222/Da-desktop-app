'use strict';

// Chat, calls, team and notices after the review of 2026-12-25: what the copy on this PC, the notifications and the window do
// when a message is recalled, does not go out, was missed, or a call rings. The real modules; only Electron, the bridge, the
// site's answers and the words are stand-ins. (CHAT_FIXES_ROOT: another copy of the app, to see these fail on older code.)

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const { tmp, wait, until, safe, withFakes } = require('./kit');

const ROOT = process.env.CHAT_FIXES_ROOT || path.join(__dirname, '..');

// ---------- the main process

const shown = [];
class FakeNote extends EventEmitter {
    constructor(o) { super(); this.o = o; }
    show() { shown.push(this); }
    close() { this.closed = true; this.emit('close', {}); }
    static isSupported() { return true; }
}
const electron = {
    app: { setBadgeCount() {}, getVersion: () => '1', isPackaged: false }, Notification: FakeNote, desktopCapturer: { getSources: async () => [] },
    nativeImage: { createFromBitmap: () => ({}), createEmpty: () => ({}) }, shell: {}, dialog: {}, BrowserWindow: class {}, screen: {}
};
/** One of the app's own modules, with a stand-in for Electron */
function main(file) {
    return withFakes({ electron }, () => require(path.join(ROOT, 'backend', file)));
}
const { ApiError } = main('net/response.js');
const words = main('app/texts.js');

/** The alerts with the real chat copy; site(path) answers a request (or throws), sent: what the window was told */
function alerts(t, site, o = {}) {
    shown.length = 0;
    const dir = tmp(t);
    const account = { id: 'a1', status: 'active' };
    const chatCache = { dir, ...main('chat/chatcache.js').createChatCache(dir, safe, { saveMs: 5 }) };
    const asked = [];
    const sent = [];
    const session = new AbortController();
    const ctx = {
        api: { account: () => account, sessionSignal: () => session.signal, get: async (p) => { asked.push(p); return site(p); } },
        settings: { get: (_k, f) => f }, teamNow: { event() {} }, chatCache, send: (name, data) => sent.push({ name, data }),
        lang: () => 'zh', T: () => words(ctx.lang()), icon: () => null, notifyOn: () => true, win: null, show() {}, log: { write: (...a) => sent.push({ name: 'log', data: a }) }, ...o
    };
    const al = main('app/alerts.js').createAlerts(ctx);
    ctx.viewing = al.setViewing;
    t.after(() => { al.resetAlerts(); return chatCache.flush(); });
    return { al, chatCache, asked, sent, ctx, told: (name) => sent.filter((x) => x.name === name).map((x) => x.data) };
}
const at = (min) => new Date(Date.UTC(2026, 11, 25, 10, 0) + min * 60e3).toISOString();
const msg = (seq, text, o = {}) => ({ seq, from: 'other', text, at: at(seq), ...o });
const conv = (id, seq, o = {}) => ({ id, type: 'direct', title: `T-${id}`, unread: 1, seq, last: { seq, from: 'other', text: `m${seq}`, at: at(seq) }, ...o });

test('a recalled, edited or marked message is read again: the copy on this PC and the window get what it says now', async (t) => {
    let tries = 0;
    const { al, chatCache, asked, told } = alerts(t, (p) => {
        if (p === '/chat/api/c/c1/messages/2') { tries += 1; return { ok: true, message: msg(2, '', { recalled: true }) }; }
        if (p === '/chat/api/c/c1/messages/9') throw new ApiError(404, 'not-found');
        return { conversations: [], messages: [] };
    });
    chatCache.putMessages('a1', 'c1', { messages: [msg(1, 'one'), msg(2, 'a secret'), msg(3, 'three')] });
    al.liveEvent('chat', { id: 'c1', seq: 2, change: 'recall' });
    al.liveEvent('chat', { id: 'c1', seq: 2, change: 'react' });
    al.liveEvent('chat', { id: 'c1', seq: 9, change: 'react' });
    await until(() => told('chat-messages').length);
    assert.equal(tries, 1, 'two changes of one message are one request');
    assert.deepEqual(told('chat-messages').map((x) => [x.id, x.changed, x.messages.map((m) => [m.seq, m.recalled])]), [['c1', true, [[2, true]]]]);
    assert.deepEqual(chatCache.messages('a1', 'c1').map((m) => m.text), ['one', '', 'three']);
    assert.ok(!asked.some((p) => p.includes('?after=')), 'newer ones are not asked for');
    // one it does not have would stand apart from the rest
    chatCache.renewMessages('a1', 'c1', [msg(9, 'far away')]);
    assert.equal(chatCache.messages('a1', 'c1').length, 3);
});

test('a message deleted for everyone leaves the copy on this PC, the quotes of it and its notification; a late answer does not bring it back', async (t) => {
    const list = { conversations: [conv('c1', 2)] };
    const { al, chatCache, asked } = alerts(t, (p) => (p === '/chat/api/conversations' ? list : { messages: [] }));
    al.observeChats('a1', { conversations: [] });
    al.observeChats('a1', list);
    assert.equal(shown.length, 1);
    chatCache.putList('a1', list);
    const reply = { seq: 2, from: 'other', fromName: 'Bo', text: 'a secret', file: '' };
    const all = [msg(1, 'one'), msg(2, 'a secret'), msg(3, 'answer', { reply }), msg(4, 'also secret')];
    chatCache.putMessages('a1', 'c1', { messages: all });
    al.liveEvent('chat', { id: 'c1', seq: 2, change: 'edit' });
    al.liveEvent('chat', { id: 'c1', seq: 2, change: 'delete' });
    assert.ok(shown[0].closed, 'its words are not left on the screen');
    const kept = () => JSON.stringify([chatCache.list('a1'), chatCache.messages('a1', 'c1')]);
    assert.doesNotMatch(kept(), /a secret|m2/);
    chatCache.putMessages('a1', 'c1', { messages: all });
    chatCache.renewMessages('a1', 'c1', [all[1]]);
    assert.doesNotMatch(kept(), /a secret/);
    assert.deepEqual(chatCache.messages('a1', 'c1').map((m) => m.seq), [1, 2, 3, 4], 'the numbers have no gap');
    // while this PC was away: the list names it, also for messages still to be read from disk
    await chatCache.flush();
    const next = main('chat/chatcache.js').createChatCache(chatCache.dir, safe, { saveMs: 5 });
    next.putList('a1', { conversations: [conv('c1', 4, { deleted: [2, 4] })] });
    await next.ready('a1');
    assert.deepEqual(next.messages('a1', 'c1').map((m) => m.text), ['one', '', 'answer', '']);
    await next.flush();
    await wait(350);
    assert.ok(!asked.includes('/chat/api/c/c1/messages/2'), 'there is nothing to read again');
});

test('what happened while the connection was away is caught up, in the copy and in the window, without asking for every chat', async (t) => {
    const { al, chatCache, asked, told, ctx } = alerts(t, (p) => {
        if (p === '/chat/api/conversations') return { conversations: [conv('new', 101), conv('near', 95), conv('old', 5), conv('open', 3), conv('more', 9)] };
        if (p === '/chat/api/c/new/messages?before=101') return { messages: [msg(99, 'kept'), msg(100, '', { recalled: true })] };
        if (p === '/chat/api/c/new/messages?after=100') return { messages: [msg(101, 'came meanwhile')] };
        if (p === '/chat/api/c/near/messages?before=96') return { messages: [msg(95, 'edited', { edited: true })] };
        if (p === '/chat/api/c/open/messages?before=4') return { messages: [msg(3, 'three', { reactions: { a: ['x'] } })] };
        if (p === '/chat/api/c/more/messages?after=8') return { messages: [msg(9, 'nine')] };
        throw new ApiError(500, 'error');
    });
    const put = (id, ...list) => chatCache.putMessages('a1', id, { messages: list });
    put('new', msg(99, 'kept'), msg(100, 'a secret'));
    put('near', msg(95, 'befor'));
    put('old', msg(5, 'five'));
    put('open', msg(3, 'three'));
    put('more', msg(8, 'eight'));
    ctx.viewing({ screen: 'chats', id: 'open' });
    al.liveEvent('open', {});
    await until(() => chatCache.messages('a1', 'more').length === 2);
    assert.deepEqual(chatCache.messages('a1', 'new').map((m) => m.text), ['kept', '', 'came meanwhile']);
    assert.deepEqual(chatCache.messages('a1', 'near').map((m) => m.text), ['edited']);
    assert.ok(chatCache.messages('a1', 'open')[0].reactions, 'the chat on the screen, however old');
    assert.equal(asked.filter((p) => p.includes('/c/old/')).length, 0, 'nothing can have changed there');
    assert.equal(asked[1], '/chat/api/c/open/messages?before=4', 'the one on the screen first');
    assert.deepEqual(told('chat-messages').map((x) => `${x.id} ${x.changed ? 'changed' : `after ${x.after}`}`), ['open changed', 'new changed', 'new after 100', 'near changed', 'more after 8']);
    // the next list is only a list
    const n = asked.length;
    al.liveEvent('chat', { id: 'c9' });
    await until(() => asked.length >= n + 2);
    await wait(30);
    assert.equal(asked.length, n + 2);
});

test('a notification is in the language of the window, says a voice message is one, and who wrote in a group', async (t) => {
    const list = [];
    const { al, ctx } = alerts(t, () => ({}));
    al.observeChats('a1', { conversations: [] });
    const body = (last, o = {}) => {
        shown.length = 0;
        const seq = (list.length ? list.at(-1) : 0) + 1;
        list.push(seq);
        al.observeChats('a1', { conversations: [{ id: 'c1', type: 'direct', title: 'Li', unread: 1, ...o, last: { seq, from: 'x', text: '', file: '', ...last } }] });
        return shown[0]?.o.body;
    };
    const notice = '客户要求修改\n请看第三镜\nThe client asked for changes\n请看第三镜';
    assert.equal(body({ text: notice, system: 'changes', fromName: '系统通知' }, { type: 'project' }), '客户要求修改 请看第三镜');
    assert.equal(body({ file: 'voice-20261225-101010.webm', voice: true }), '语音消息');
    assert.equal(body({}), '镜头');
    ctx.lang = () => 'en';
    assert.equal(body({ text: notice, system: 'changes', fromName: 'System' }, { type: 'project' }), 'The client asked for changes 请看第三镜');
    assert.equal(body({ text: '交付完成\nDelivered', system: 'delivery' }), 'Delivered');
    assert.equal(body({ file: 'voice-1.webm', voice: true, fromName: 'Wang' }, { type: 'group' }), 'Wang: Voice message');
    assert.equal(body({ file: 'plan.pdf', fromName: 'Wang' }, { type: 'direct' }), '[File] plan.pdf');
    assert.equal(body({ text: 'hi', fromName: 'Wang' }, { type: 'project' }), 'Wang: hi');
});

test('who mentioned me is said by name (the site sends only their id), also in a group that was made a moment ago', async (t) => {
    let down = false;
    const { al, chatCache, told } = alerts(t, () => {
        if (down) throw new ApiError(503, 'down');
        return { conversations: [conv('c2', 1, { type: 'group', members: [{ id: 'p2', name: 'Wang' }] })], messages: [] };
    });
    chatCache.putList('a1', { conversations: [conv('c1', 1, { type: 'group', members: [{ id: 'p1', name: 'Li' }] })] });
    al.liveEvent('chat.mention', { id: 'c1', seq: 2, from: 'p1' });
    assert.deepEqual(told('chat-mention'), [{ id: 'c1', seq: 2, from: 'p1', fromName: 'Li' }], 'at once');
    al.liveEvent('chat.mention', { id: 'c2', seq: 1, from: 'p2' });
    await until(() => told('chat-mention').length === 2);
    assert.deepEqual(told('chat-mention')[1], { id: 'c2', seq: 1, from: 'p2', fromName: 'Wang' }, 'with the list that brings the new group');
    // the list does not come: it is told all the same, without the name
    down = true;
    al.liveEvent('chat.mention', { id: 'c3', seq: 4, from: 'p3' });
    await until(() => told('chat-mention').length === 3);
    assert.deepEqual(told('chat-mention')[2], { id: 'c3', seq: 4, from: 'p3', fromName: '' });
});

test('many chats at once (after sleep, or in one list) are one notification; two that just came are two', async (t) => {
    let list = [];
    const opened = [];
    const { al, told, ctx } = alerts(t, (p) => (p === '/chat/api/conversations' ? { conversations: list } : { messages: [] }), { show: () => opened.push('show') });
    ctx.lang = () => 'en';
    al.observeChats('a1', { conversations: [] });
    list = Array.from({ length: 25 }, (_, i) => conv(`c${i}`, 4));
    al.liveEvent('open', {});
    await until(() => told('chat-list').length === 1);
    assert.deepEqual(shown.map((n) => n.o.title), ['New messages in 25 chats']);
    assert.match(shown[0].o.body, /^T-c0, T-c1, /);
    shown[0].emit('click');
    assert.deepEqual([opened, told('open')], [['show'], [{ screen: 'chats', id: '' }]]);
    // away again, two chats: still one; and nothing is said twice
    shown.length = 0;
    list = list.map((c, i) => (i < 2 ? conv(c.id, 5) : c));
    al.liveEvent('open', {});
    await until(() => told('chat-list').length === 2);
    assert.deepEqual(shown.map((n) => n.o.title), ['New messages in 2 chats']);
    shown.length = 0;
    al.observeChats('a1', { conversations: list.map((c, i) => (i < 2 ? conv(c.id, 6) : c)) });
    assert.deepEqual(shown.map((n) => n.o.title), ['T-c0', 'T-c1'], 'two that just came');
    shown.length = 0;
    al.observeChats('a1', { conversations: list.map((c, i) => (i < 3 ? conv(c.id, 7) : c)) });
    assert.deepEqual(shown.map((n) => n.o.title), ['New messages in 3 chats']);
});

/** The handlers of the chat with the real copy and drafts; site(method, path, body) answers */
function handlers(t, site, o = {}) {
    shown.length = 0;
    const dir = tmp(t);
    const session = new AbortController();
    const sent = [];
    const flashed = [];
    const win = { front: false, isDestroyed: () => false, isVisible: () => true, isFocused: () => win.front, isMinimized: () => false, flashFrame: (v) => flashed.push(v) };
    const call = async (method, p, body) => site(method, p, body);
    const ctx = {
        api: { account: () => ({ id: 'a1', status: 'active' }), sessionSignal: () => session.signal, get: (p) => call('GET', p), post: (p, b) => call('POST', p, b), call },
        settings: { get: (_k, f) => f, set() {} }, live: { send: () => false }, pins: () => [], checkUnread() {}, pickFile: async () => '', startDownload: async () => null,
        chatCache: main('chat/chatcache.js').createChatCache(dir, safe, { saveMs: 5 }), drafts: main('app/drafts.js').createDrafts(dir, safe, { saveMs: 5 }),
        need: (ok, why = 'bad request') => { if (!ok) throw new ApiError(400, 'bad-request', why); }, str: (v, n) => (typeof v === 'string' ? v.slice(0, n) : ''),
        said: (status, code, zh, en) => Object.assign(new ApiError(status, code, zh), { zh, en }), grants: { grant() {}, has: () => true }, calls: { start: () => ({ signal: undefined, end() {} }) },
        hold: () => () => {}, send: (name, data) => sent.push([name, data]), observeChats() {}, T: () => words('en'), icon: () => null, notifyOn: () => true, show: () => sent.push(['show']), win, ...o
    };
    t.after(async () => { await ctx.chatCache.flush(); ctx.drafts.flush(); });
    return { h: main('handlers/chat.js')(ctx), ctx, sent, flashed, win, session, dir };
}

test('a read mark says how far the person has seen; without it everything is read, as before', async (t) => {
    const posts = [];
    const { h } = handlers(t, (method, p, body) => { posts.push([method, p, body]); return { ok: true }; });
    await h['chat.read']('c1', 41);
    await h['chat.read']('c1');
    assert.deepEqual(posts, [['POST', '/chat/api/c/c1/read', { readThroughSeq: 41 }], ['POST', '/chat/api/c/c1/read', {}]]);
    for (const bad of [0, -1, 1.5, '7', null]) assert.throws(() => h['chat.read']('c1', bad), { code: 'bad-request' }, String(bad));
});

test('the chats kept on this PC are shown while the site is in trouble too; what it refuses stays refused', async (t) => {
    let status = 200;
    const { h } = handlers(t, (_m, p) => {
        if (status !== 200) throw new ApiError(status, status ? 'error' : 'network');
        return p.endsWith('/messages') ? { messages: [msg(1, 'kept')] } : { conversations: [conv('c1', 1)] };
    });
    await h['chat.list']();
    await h['chat.messages']('c1');
    for (status of [0, 429, 502, 503]) {
        const list = await h['chat.list']();
        assert.deepEqual([list.cached, list.conversations.map((c) => c.id)], [true, ['c1']], String(status));
        assert.deepEqual((await h['chat.messages']('c1')).messages.map((m) => m.text), ['kept'], String(status));
    }
    for (status of [403, 404]) await assert.rejects(h['chat.messages']('c1'), { status });
});

test('a call that rings while the window is away: a notification that stays, with Answer and Decline that do it', async (t) => {
    const { h, sent, flashed, win, session } = handlers(t, () => ({}));
    assert.equal(h['call.ring']('k1', 'Li Wei', 'is calling'), true);
    const { o } = shown[0];
    assert.deepEqual([o.title, o.body, o.timeoutType, o.actions], ['Li Wei', 'is calling', 'never', [{ type: 'button', text: 'Answer' }, { type: 'button', text: 'Decline' }]]);
    assert.deepEqual(flashed, [true]);
    // as Electron sends it: { actionIndex, selectionIndex } on the event
    shown[0].emit('action', { actionIndex: 1, selectionIndex: -1 });
    assert.deepEqual(sent, [['call-action', { id: 'k1', action: 'decline' }]], 'declined without the window coming up');
    assert.equal(shown[0].closed, true);
    shown[0].emit('action', { actionIndex: 0, selectionIndex: -1 });
    assert.equal(sent.length, 1, 'once');
    sent.length = 0;
    h['call.ring']('k2', 'Li Wei', '');
    shown[1].emit('action', { actionIndex: 0, selectionIndex: -1 });
    assert.deepEqual(sent, [['show'], ['call-action', { id: 'k2', action: 'answer' }]]);
    // a click only brings the window, where the call still rings
    sent.length = 0;
    h['call.ring']('k3', 'Li Wei', '');
    shown[2].emit('click', {});
    assert.deepEqual(sent, [['show']]);
    // over: gone; another call's end leaves it
    h['call.ring']('k4', 'Li Wei', '');
    assert.equal(h['call.ringEnd']('k3'), false);
    assert.equal(shown[3].closed, undefined);
    assert.equal(h['call.ringEnd']('k4'), true);
    assert.equal(shown[3].closed, true);
    h['call.ring']('k5', 'Li Wei', '');
    session.abort();
    assert.equal(shown[4].closed, true, 'signed out');
    win.front = true;
    assert.equal(h['call.ring']('k6', 'Li Wei', ''), false, 'the window is in front: it rings there');
    assert.equal(shown.length, 5);
});

test('drafts and unsent messages: sealed, back at the next start, gone at sign-out; what older versions left in plain words goes', async (t) => {
    const dir = tmp(t);
    const old = path.join(dir, 'Session Storage');
    fs.mkdirSync(old);
    fs.writeFileSync(path.join(old, '000003.log'), 'm3d.chat.draft.a1.c1 a private word');
    const { createDrafts } = main('app/drafts.js');
    const errors = [];
    const make = () => createDrafts(dir, safe, { saveMs: 5, onError: (e) => errors.push(e) });
    const first = make();
    assert.equal(fs.existsSync(old), false);
    first.set('a1', 'c1', 'half a sentence');
    const unsent = [{ cid: 'cid-00001', conv: 'c2', text: 'did not go', at: at(1) }];
    first.setUnsent('a1', [...unsent, { cid: 'cid-00002', conv: 'c2', text: 'x'.repeat(30_000), at: at(1) }]);
    first.flush();
    assert.deepEqual(fs.readdirSync(dir).filter((f) => /half a sentence|did not go/.test(fs.readFileSync(path.join(dir, f), 'latin1'))), [], 'never in plain words');
    const second = make();
    assert.deepEqual([await second.list('a1'), await second.unsent('a1')], [{ c1: 'half a sentence' }, unsent]);
    // a draft saved before the window told about its unsent messages leaves them
    second.set('a1', 'c3', 'more');
    second.flush();
    assert.deepEqual(await make().unsent('a1'), unsent);
    assert.deepEqual(await make().unsent('a2'), [], 'another account');
    second.setUnsent('a1', []);
    second.flush();
    assert.deepEqual([await make().unsent('a1'), await make().list('a1')], [[], { c1: 'half a sentence', c3: 'more' }]);
    second.clear();
    assert.deepEqual(await make().list('a1'), {});
    assert.deepEqual(errors, []);
});

test('the window is told when it is hidden, minimised and shown again (its page cannot see it)', () => {
    const { createPresence } = main('app/presence.js');
    const told = [];
    const page = new EventEmitter();
    page.send = (_c, name, data) => told.push(`${name} ${data.shown}`);
    const win = Object.assign(new EventEmitter(), { visible: true, small: false, webContents: page, isVisible() { return this.visible; }, isMinimized() { return this.small; }, isFocused: () => true, isDestroyed: () => false });
    createPresence({ send: () => true }).watch(win);
    win.visible = false;
    win.emit('hide');
    page.emit('did-finish-load');
    win.visible = true;
    win.emit('show');
    win.small = true;
    win.emit('minimize');
    win.small = false;
    win.emit('restore');
    assert.deepEqual(told, ['window-shown false', 'window-shown false', 'window-shown true', 'window-shown false', 'window-shown true']);
});

// ---------- the window

const { bundle } = require('./window-kit');
const React = require('react');
const SRC = path.join(ROOT, 'frontend', 'src');
const STUBS = {
    'shared/i18n/i18n.ts': 'export const getLang = () => globalThis.__chat.lang; export const t = (k, v) => v ? k + " " + JSON.stringify(v) : k; export const setLang = () => {}; export const loadLocale = async () => {};',
    'shared/lib/bridge.ts': `export const call = (...a) => globalThis.__chat.call(...a); export const pathOf = () => ''; export const isUnknownChannel = () => false; export const isBridgeError = (e) => Boolean(e && typeof e === 'object' && 'status' in e);
        export const on = (e, f) => { const all = globalThis.__chat.heard; (all[e] ??= new Set()).add(f); return () => all[e].delete(f); };`,
    'shared/lib/api.ts': `import { createStore } from './store'; export const misses = createStore(0); export class ApiError extends Error {} export const getJson = (...a) => globalThis.__chat.getJson(...a);
        export const post = (...a) => globalThis.__chat.post(...a); export const postJson = post;`,
    'shared/ui/overlay.tsx': `export const confirm = async (...a) => { globalThis.__chat.questions.push(a); return globalThis.__chat.yes; }; export const toast = (x) => { globalThis.__chat.said.push(x); }; toast.error = toast;
        export const Dialog = ({ children }) => children; export const Modal = Dialog; export const Menu = ({ children }) => children(() => {});`,
    'app/router.ts': `export const chatIdOf = () => null; export const chatPath = (id) => '/chat/c/' + id; export const go = async (to, o) => { globalThis.__chat.went.push(o?.away ? to + ' (away)' : to); };
        export const openOutside = () => {}; export const setShared = () => {}; export const wasQuiet = () => false; export const isAppPage = () => true; export const visit = async (to) => { globalThis.__chat.went.push(to); return null; };`,
    'features/calls/liveKitRoom.ts': 'export const liveKit = async () => globalThis.__chat.room();'
};

/** One module of the window with all it needs, or several that share it; real: modules that get no stand-in; stubs: more stand-ins */
function load(entry, real = [], stubs = {}) {
    const all = { ...STUBS, ...stubs };
    const from = typeof entry === 'string' ? { entryPoints: [path.join(SRC, entry)] } : { stdin: { contents: entry.map((f) => `export * from './${f}';`).join(''), resolveDir: SRC, loader: 'ts' } };
    return bundle(from, (rel) => (rel !== entry && !real.includes(rel) ? all[rel] : ''), SRC);
}

/** The globals of one window: its storage and page, what the main process and the site answer, and what it was told and said (o.globals: more of them) */
function win(t, o = {}) {
    const box = (kept = {}) => Object.defineProperties(kept, Object.fromEntries(Object.entries({
        getItem: (k) => kept[k] ?? null, setItem: (k, v) => { kept[k] = String(v); }, removeItem: (k) => { delete kept[k]; }
    }).map(([k, value]) => [k, { value }])));
    const page = { hidden: false, front: true, hasFocus: () => page.front, addEventListener() {}, removeEventListener() {}, getElementById: () => null, body: {} };
    const w = {
        lang: 'en', heard: {}, said: [], went: [], questions: [], yes: true, page, session: box(o.session), call: async () => null, getJson: async () => ({}), post: async () => ({}),
        tell: (event, data) => { for (const f of [...w.heard[event] || []]) f(data); }
    };
    const on = (event, f) => { (w.heard[event] ??= new Set()).add(f); return () => w.heard[event].delete(f); };
    const values = {
        __chat: w, sessionStorage: w.session, localStorage: box(), document: page, location: { pathname: '/chat', search: '', href: 'app://m3d/chat' }, history: { state: null, pushState() {}, replaceState() {} },
        window: { scrollY: 0, scrollTo() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, m3d: { invoke: (...a) => w.call(...a), on } }, ResizeObserver: class { observe() {} disconnect() {} }, ...o.globals
    };
    for (const [k, value] of Object.entries(values)) {
        const had = Object.getOwnPropertyDescriptor(globalThis, k);
        Object.defineProperty(globalThis, k, { configurable: true, writable: true, value });
        t.after(() => { if (had) Object.defineProperty(globalThis, k, had); else delete globalThis[k]; });
    }
    return w;
}

/** What a toast or a line says, however deep its words are */
const wordsIn = (x) => (Array.isArray(x) ? x.map(wordsIn).join('') : x && typeof x === 'object' ? wordsIn(x.props?.children) : x === false || x == null ? '' : String(x));

/** The chat of the window with chats of n messages on the site: 60 a page, 500 after one, as the site answers */
async function chats(t, n = { k: 5 }, o = {}) {
    const w = win(t, o);
    const all = Object.fromEntries(Object.entries(n).map(([id, c]) => [id, Array.from({ length: c }, (_, i) => ({ seq: i + 1, from: 'you', text: `m${i + 1}`, at: at(i + 1) }))]));
    const site = { all, unread: {}, asked: [], fail: null, copy: null, unsent: [], drafts: {}, more: {} };
    const view = (id) => ({ id, title: `T-${id}`, type: 'direct', members: [], typing: [], seq: all[id].length, unread: site.unread[id] || 0, last: null });
    w.call = async (channel, id, q, ...rest) => {
        site.asked.push([channel, id, q, ...rest]);
        if (site.more[channel]) return site.more[channel](id, q, ...rest);
        if (channel === 'chat.unsent') return site.unsent;
        if (channel === 'chat.drafts') return site.drafts;
        if (site.copy && channel === 'chat.list') return { cached: true, conversations: Object.keys(all).map(view) };
        if (site.copy && channel === 'chat.messages' && !q) return { cached: true, messages: site.copy[id] || [] };
        if (/^chat\.(list|messages|send|sendData|read)$/.test(channel) && site.fail) throw site.fail;
        if (channel === 'chat.list') return { conversations: Object.keys(all).map(view) };
        if (channel === 'chat.read') { site.unread[id] = 0; return true; }
        if (channel === 'chat.send') { all[id].push({ seq: all[id].length + 1, from: 'me', text: q, at: at(all[id].length + 1) }); return { message: all[id].at(-1) }; }
        if (channel !== 'chat.messages') return true;
        const messages = q?.after ? all[id].filter((m) => m.seq > q.after).slice(0, 500) : (q?.before ? all[id].filter((m) => m.seq < q.before) : all[id]).slice(-60);
        return { conversation: view(id), messages, hasMore: !q?.after && messages[0]?.seq > 1 };
    };
    const chat = await load(o.also ? ['features/chat/store.ts', ...o.also] : 'features/chat/store.ts');
    chat.start('me');
    chat.hookDrafts();
    await chat.loadList();
    await wait();
    const seqs = (id = 'k') => (chat.chatState().msgs[id] || []).map((m) => m.seq);
    const push = (id, m) => { all[id].push(m); w.tell('chat-messages', { id, messages: [m], after: m.seq - 1 }); };
    const calls = (channel) => site.asked.filter((a) => a[0] === channel).map((a) => a.slice(1).filter((x) => x !== undefined));
    return { ...w, w, chat, site, seqs, push, calls, state: () => chat.chatState() };
}
const down = { status: 0, code: 'network', message: 'x', zh: '连不上网站。', en: 'No connection to the site.', hint: { zh: '', en: '' } };

test('chat: a message is read when its end of the chat is on the screen of the window in front, up to the newest one shown', async (t) => {
    const { chat, site, push, calls, page, tell } = await chats(t, { k: 1000 });
    const more = async () => { site.unread.k = (site.unread.k || 0) + 1; const seq = site.all.k.length + 1; push('k', { seq, from: 'you', text: 'new' }); await chat.loadList(); chat.markRead('k'); };
    // at an old search result: 271 newer ones were never on the screen
    site.unread.k = 3;
    await chat.loadList();
    await chat.openConv('k', 200);
    chat.sayAtEnd?.(true);
    chat.markRead('k');
    assert.deepEqual(calls('chat.read'), [], 'newer ones are not loaded');
    await chat.openConv('k');
    chat.sayAtEnd?.(false);
    await more();
    assert.deepEqual(calls('chat.read'), [], 'scrolled up');
    chat.sayAtEnd(true);
    page.front = false;
    await more();
    assert.deepEqual(calls('chat.read'), [], 'another window is in front');
    page.front = true;
    tell('window-shown', { shown: false });
    await more();
    assert.deepEqual(calls('chat.read'), [], 'in the tray');
    tell('window-shown', { shown: true });
    chat.markRead('k');
    await wait();
    assert.deepEqual(calls('chat.read'), [['k', 1003]]);
    // the list knows of one that is not here yet
    site.all.k.push({ seq: 1004, from: 'you', text: 'x' });
    site.unread.k = 1;
    await chat.loadList();
    chat.markRead('k');
    assert.equal(calls('chat.read').length, 1);
});

test('chat: the first unread message is found, also when it is not loaded', async (t) => {
    const { chat, site } = await chats(t, { k: 1000 });
    site.all.k[997].from = 'me';
    site.unread.k = 4;
    await chat.loadList();
    await chat.openConv('k');
    assert.equal(chat.firstUnread('k'), 996, '996, 997, 999 and 1000: one\'s own is not counted');
    site.unread.k = 300;
    await chat.loadList();
    assert.equal(chat.firstUnread('k'), 701);
    await chat.openConv('k', chat.firstUnread('k'));
    assert.ok(chat.chatState().msgs.k.some((m) => m.seq === 701));
});

test('chat: every search result is shown, near or far, new or old, and the list moves once', async (t) => {
    const { chat, state, seqs } = await chats(t, { k: 1000 });
    const whole = () => assert.deepEqual(seqs(), seqs().map((_, i) => seqs()[0] + i), 'none missing between');
    await chat.openConv('k', 500);
    const { toEnd, opened } = state();
    for (const seq of [505, 100, 990, 440, 500]) {
        await chat.openConv('k', seq);
        assert.ok(seqs().includes(seq), `message ${seq} is there`);
        assert.equal(state().focus.seq, seq);
        whole();
    }
    assert.deepEqual([state().toEnd, state().opened], [toEnd, opened], 'the list is not sent to its end, the keyboard stays');
    chat.focusShown(state().focus.n);
    assert.equal(state().focus, null, 'shown once');
    // one that is gone: said, and what is shown stays
    const at = seqs();
    await chat.openConv('k', 5000);
    assert.deepEqual([seqs().includes(at[0]), state().focus], [true, null]);
    assert.match(String(chat && globalThis.__chat.said.at(-1)), /notThere/);
});

test('chat: a message that did not go stays with the reason, its words and Retry, whatever went wrong', async (t) => {
    const { chat, site, state, calls } = await chats(t);
    await chat.openConv('k');
    const zip = { path: 'C:\\shot.zip', name: 'shot.zip', size: 20, type: 'application/zip' };
    for (const [e, words, noFile] of [
        [{ status: 404, code: 'no-file', message: 'x', hint: { zh: 'h', en: 'h' } }, /fileCannotBeRead/, true],
        [{ status: 403, code: 'not-granted', message: 'x', hint: { zh: 'h', en: 'h' } }, /fileCannotBeRead/, true],
        [{ status: 403, code: 'not-allowed', message: 'not allowed', hint: { zh: 'h', en: 'h' } }, /youAreNotAllowedTo/, false],
        [down, /noConnection/, false]
    ]) {
        site.more['chat.sendData'] = () => { throw e; };
        chat.send('k', 'about the file', zip);
        await wait();
        const p = state().pending[0];
        assert.deepEqual([p?.failed, p?.text, p?.noFile], [true, 'about the file', noFile], e.code);
        assert.match(p.why, words);
        // changed: the words come before what is in the box, without a file nobody can read
        chat.setDraft('k', { text: 'typed since', file: null });
        chat.editPending(p);
        assert.deepEqual([state().pending.length, state().drafts.k.text, state().drafts.k.file], [0, 'about the file\ntyped since', noFile ? null : zip]);
        chat.setDraft('k', { text: '', file: null });
    }
    // stopped while it uploads: the words go back too, and it is not "not sent"
    const slow = Promise.withResolvers();
    site.more['chat.sendData'] = () => slow.promise;
    chat.setDraft('k', { text: 'typed since' });
    chat.send('k', 'about the file', zip, [], 'cid-stop-1', [], { reply: { seq: 2, text: 'q', file: '' } });
    chat.cancelPending(state().pending[0]);
    slow.reject({ status: 0, code: 'aborted' });
    await wait();
    assert.deepEqual([state().pending.length, state().drafts.k.text, state().replying.k?.seq, calls('site.cancel')], [0, 'about the file\ntyped since', 2, [['cid-stop-1']]]);
});

test('chat: a failure in a chat that is not on the screen says which chat, and opens it', async (t) => {
    const { chat, site, w, state } = await chats(t, { k: 5, other: 3 });
    await chat.openConv('k');
    site.fail = down;
    chat.send('k', 'hello', null);
    await wait();
    assert.equal(w.said.length, 0, 'on the screen: said in the chat');
    chat.discardPending(state().pending[0]);
    chat.send('k', 'hello', null);
    site.fail = null;
    await chat.openConv('other');
    // (it had not been answered yet when the other chat was opened)
    site.more['chat.send'] = () => { throw down; };
    chat.send('k', 'hello again', null);
    await wait();
    assert.match(wordsIn(w.said.at(-1)), /notSentTo .*T-k.*noConnection/);
    const button = [].concat(w.said.at(-1).props.children).at(-1);
    button.props.onClick();
    assert.deepEqual(w.went, ['/chat/c/k']);
    // the same with the chat screen open: it goes there without asking the site
    const opened = [];
    chat.chatShown((id) => opened.push(id));
    button.props.onClick();
    assert.deepEqual([opened, w.went.length], [['k'], 1]);
});

test('chat: words on their way when the app is closed are kept, come back as not sent, and go when they did arrive', async (t) => {
    const { chat, site, calls } = await chats(t);
    await chat.openConv('k');
    site.more['chat.send'] = () => new Promise(() => {});
    chat.send('k', 'last words', null, [], 'cid-last-1');
    const kept = calls('chat.saveUnsent').at(-1)[0];
    assert.deepEqual(kept.map((m) => [m.cid, m.conv, m.text, m.after, m.why]), [['cid-last-1', 'k', 'last words', 5, undefined]], 'at once, before any answer');
    // the next start
    const next = await chats(t, { k: 5, far: 2 });
    next.site.unsent = [...kept, { cid: 'cid-old-1', conv: 'far', at: '', text: 'never went', shots: [], after: 2, why: 'No connection.' }];
    // it goes again by itself, and there is still no answer: it stays, marked
    next.site.more['chat.send'] = (id, text, cid) => { next.site.again = [id, text, cid]; throw down; };
    next.tell('signed-out');
    next.chat.start('me');
    await until(() => next.state().msgs.far && next.site.again);
    await wait();
    assert.deepEqual(next.site.again, ['k', 'last words', 'cid-last-1'], 'as the same message; the refused one waits for a press');
    assert.deepEqual(next.state().pending.map((p) => [p.text, p.failed, p.why]), [['last words', true, next.state().pending[0].why], ['never went', true, 'No connection.']]);
    assert.equal(next.chat.waitingIn(next.state(), 'k'), 'unsent', 'marked in the list');
    // one of them had arrived: it is shown once, as sent
    next.push('k', { seq: 6, from: 'me', text: 'last words' });
    assert.deepEqual(next.state().pending.map((p) => p.text), ['never went']);
    assert.deepEqual(next.calls('chat.saveUnsent').at(-1)[0].map((m) => m.text), ['never went']);
    // Retry sends it as the same message
    next.site.more['chat.send'] = (id, text, cid) => { next.site.sent = [id, text, cid]; return { message: { seq: 3, from: 'me', text } }; };
    next.chat.retry(next.state().pending[0]);
    await wait(20);
    assert.deepEqual([next.site.sent, next.state().pending.length, next.calls('chat.saveUnsent').at(-1)[0]], [['far', 'never went', 'cid-old-1'], 0, []]);
});

test('chat: the list marks a chat with a draft or an unsent message; signing out counts them', async (t) => {
    const { chat, site, state } = await chats(t, { k: 5, d: 2 });
    site.drafts = { d: 'half a message' };
    chat.chatState();
    globalThis.__chat.tell('signed-out');
    chat.start('me');
    await wait();
    assert.deepEqual(['k', 'd'].map((id) => chat.waitingIn(state(), id)), ['', 'draft'], 'also before the chat is opened');
    await chat.openConv('k');
    site.fail = down;
    chat.send('k', 'hello', null);
    await wait();
    assert.deepEqual(['k', 'd'].map((id) => chat.waitingIn(state(), id)), ['unsent', 'draft']);
    assert.equal(await chat.unsentWords(), 2);
});

test('chat: drafts are not in the session storage, and what older versions left there goes', async (t) => {
    const { chat, session, tell } = await chats(t, { k: 5 }, { session: { 'm3d.chat.draft.me.k': 'plain words', other: 'stays' } });
    assert.deepEqual(Object.keys(session), ['other'], 'at start');
    chat.setDraft('k', { text: 'private words' });
    await wait();
    assert.deepEqual(Object.keys(session), ['other']);
    session.setItem('m3d.chat.draft.me.k', 'plain words');
    tell('signed-out');
    assert.deepEqual(Object.keys(session), ['other'], 'at sign-out');
});

test('chat: the copy of this PC is shown as one, and the site\'s messages take its place when it is back', async (t) => {
    const { chat, site, state, calls } = await chats(t, { k: 80 });
    site.copy = { k: site.all.k.slice(60).map((m) => (m.seq === 79 ? { ...m, text: 'recalled since' } : m)) };
    await chat.openConv('k');
    assert.deepEqual([state().cached.k, state().msgs.k.length], [true, 20]);
    site.unread.k = 2;
    await chat.loadList();
    chat.sayAtEnd(true);
    chat.markRead('k');
    assert.deepEqual(calls('chat.read'), []);
    site.copy = null;
    const { toEnd, opened } = state();
    await chat.poll();
    assert.deepEqual([state().cached.k, state().msgs.k.length, state().msgs.k.find((m) => m.seq === 79).text], [false, 60, 'm79']);
    assert.deepEqual([state().toEnd, state().opened], [toEnd, opened], 'the reader stays where they are');
});

test('chat: a recall or an edit elsewhere changes the open chat, also while that message is being edited here', async (t) => {
    const { chat, state, tell, seqs } = await chats(t);
    await chat.openConv('k');
    chat.setDraft('k', { text: 'my draft' });
    chat.startEdit('k', state().msgs.k[2]);
    tell('chat-messages', { id: 'k', changed: true, messages: [{ seq: 3, from: 'you', text: '', recalled: true }, { seq: 900, from: 'you', text: 'far' }] });
    assert.deepEqual([state().msgs.k[2].recalled, seqs(), state().editing, state().drafts.k.text], [true, [1, 2, 3, 4, 5], null, 'my draft']);
    // recalled while it was being answered: nothing is answered any more (another message's change leaves it)
    chat.startReply('k', state().msgs.k[3]);
    tell('chat-messages', { id: 'k', changed: true, messages: [{ seq: 5, from: 'you', text: '', recalled: true }] });
    assert.equal(state().replying.k.seq, 4);
    tell('chat-messages', { id: 'k', changed: true, messages: [{ seq: 4, from: 'you', text: '', recalled: true }] });
    assert.equal(state().replying.k, undefined);
});

test('chat: a message deleted for everyone leaves the open chat with the answers to it, what was being written about it, and what waits', async (t) => {
    const { chat, site, state, tell, seqs } = await chats(t);
    site.all.k[3].reply = { seq: 2, from: 'you', fromName: 'Li', text: 'm2', file: '' };
    await chat.openConv('k');
    const gone = () => state().msgs.k.filter((m) => m.deleted).map((m) => m.seq);
    chat.startReply('k', state().msgs.k[1]);
    tell('live', { event: 'chat', data: { id: 'k', seq: 2, change: 'delete' } });
    assert.deepEqual([gone(), state().replying.k, state().msgs.k[3].reply.gone], [[2], undefined, true]);
    assert.doesNotMatch(JSON.stringify(state().msgs), /"m2"/);
    chat.setDraft('k', { text: 'my draft' });
    chat.startEdit('k', state().msgs.k[2]);
    // told by the list after a time without a connection
    tell('chat-list', { conversations: [{ ...state().convs[0], deleted: [2, 3] }] });
    assert.deepEqual([gone(), state().editing, state().drafts.k.text], [[2, 3], null, 'my draft']);
    const { msgs } = state();
    tell('chat-list', { conversations: [{ ...state().convs[0], deleted: [2, 3] }] });
    assert.equal(state().msgs, msgs, 'the same list again draws nothing');
    // an older answer does not bring it back
    tell('chat-messages', { id: 'k', changed: true, messages: [site.all.k[1]] });
    tell('chat-messages', { id: 'k', messages: site.all.k, after: 0 });
    assert.deepEqual([gone(), seqs()], [[2, 3], [1, 2, 3, 4, 5]]);
    tell('window-shown', { shown: false }); // the draft is saved now
});

test('chat: heard of before the chat was loaded, it is not shown when the answer comes; a refused deletion changes nothing', async (t) => {
    const { chat, w, state, tell } = await chats(t);
    tell('live', { event: 'chat', data: { id: 'k', seq: 2, change: 'delete' } });
    await chat.openConv('k');
    assert.ok(state().msgs.k[1].deleted);
    const asked = [];
    w.post = async (to) => { asked.push(to); if (to.includes('/5/')) throw { status: 403, message: 'You cannot delete this message' }; return {}; };
    await chat.deleteMsg('k', 5);
    assert.deepEqual([state().notice, state().msgs.k[4].deleted], ['You cannot delete this message', undefined]);
    await chat.deleteMsg('k', 4);
    assert.ok(state().msgs.k[3].deleted);
    assert.deepEqual(asked, ['/chat/api/c/k/messages/5/delete', '/chat/api/c/k/messages/4/delete']);
});

test('chat: "Delete for everyone" is there where the site allows it, also on somebody else\'s message and a notice; a recalled one is not shown at all', async (t) => {
    const { chat, site, w, questions } = await chats(t, { k: 5 }, { also: ['features/chat/Messages.tsx', 'shared/lib/hooks.ts'] });
    const k = site.all.k;
    Object.assign(k[0], { recalled: true, text: '', mayDelete: true });
    Object.assign(k[1], { from: 'system', system: { kind: 'call' }, mayDelete: true });
    k[2].mayDelete = true;
    k[4].reply = { seq: 3, fromName: 'Li', text: 'm3' };
    await chat.openConv('k');
    const ui = drawn(t, chat, 'Messages', { id: 'k', me: 'me', title: 'T' });
    const row = (seq) => ui.all((x) => x.props?.['data-seq'] === seq);
    const offered = async (seq) => {
        ui.press(ui.all((x) => x.type === 'button' && x.props['aria-haspopup'] === 'menu', row(seq))[0]);
        await ui.later();
        const all = buttons(ui, row(seq));
        const forAll = all.filter((x) => /deleteForAll/.test(x)).length;
        if (seq !== 2) assert.equal(all.filter((x) => /deleteForMe/.test(x)).length, forAll ? 0 : 1, 'a delete that only this computer sees is not offered beside it');
        return forAll;
    };
    assert.deepEqual([row(1).length, await offered(2), await offered(4), await offered(3)], [0, 1, 0, 1]);
    const asked = [];
    w.post = async (to) => { asked.push(to); return {}; };
    ui.press('chat.Messages.deleteForAll');
    await ui.later();
    assert.equal(questions.at(-1)[0], 'chat.Messages.deleteForAllQ');
    assert.deepEqual(asked, ['/chat/api/c/k/messages/3/delete']);
    assert.deepEqual([row(3).length, row(4).length], [0, 1], 'nothing says that it was there');
    assert.match(ui.words(ui.all('.ch-quote')[0]), /chat\.Messages\.messageDeleted/);
});

test('chat: when all that is loaded was deleted, what was said before it is fetched', async (t) => {
    const { chat, site, seqs } = await chats(t, { k: 70 }, { also: ['features/chat/Messages.tsx', 'shared/lib/hooks.ts'] });
    site.all.k.slice(10).forEach((m) => Object.assign(m, { text: '', recalled: true, deleted: true }));
    await chat.openConv('k');
    const ui = drawn(t, chat, 'Messages', { id: 'k', me: 'me', title: 'T' });
    await ui.later();
    assert.equal(seqs()[0], 1);
    assert.deepEqual(ui.all((x) => x.props?.['data-seq'] > 0).length, 10);
    assert.equal(ui.all('.ch-hello').length, 0);
});

test('chat: "someone mentioned you" goes when the message was read, here or on another device', async (t) => {
    const { chat, site, state } = await chats(t, { k: 5 });
    site.unread.k = 1;
    await chat.loadList();
    chat.mentioned('k', 5);
    await chat.loadList();
    assert.ok(state().mentions.k);
    site.unread.k = 0;
    await chat.loadList();
    assert.deepEqual(state().mentions, {}, 'read on the phone');
    chat.mentioned('k', 5);
    assert.deepEqual(state().mentions, {}, 'told after it was read');
    // the list that comes first does not have the message yet
    chat.mentioned('k', 6);
    await chat.loadList();
    assert.ok(state().mentions.k);
});

test('chat: a screenshot that did not go stays with Retry, which sends the same picture', async (t) => {
    const { chat, site, state } = await chats(t);
    await chat.openConv('k');
    const sent = [];
    site.more['chat.studioShot'] = (id, cid, o) => { sent.push([id, cid, o]); if (sent.length === 1) throw down; return { message: { seq: 6, from: 'me', text: '', file: { name: 'studio.png', size: 1, image: true } } }; };
    const shot = { token: 'tok', preview: 'data:image/jpeg;base64,xx', name: 'studio.png', size: 10 };
    chat.sendStudioShot('k', shot);
    chat.sendStudioShot('k', shot);
    await wait();
    assert.deepEqual([state().pending.length, state().pending[0].failed, state().pending[0].studio], [1, true, shot]);
    chat.retry(state().pending[0]);
    await wait(20);
    assert.deepEqual([sent[1], state().pending.length, state().msgs.k.at(-1).seq], [sent[0], 0, 6]);
    assert.deepEqual(sent[0][2], { token: 'tok' });
});

test('a screenshot that did not reach the site is still the one Retry sends, also when another was looked at meanwhile', async (t) => {
    let fail = true;
    const sizes = [];
    const picture = (n) => ({ isEmpty: () => false, toPNG: () => Buffer.alloc(n), getSize: () => ({ width: 10 }), toJPEG: () => Buffer.alloc(1) });
    let n = 10;
    const { h, session } = handlers(t, () => { if (fail) throw new ApiError(0, 'network'); return { message: { seq: 1 } }; }, {
        send: (name, data) => { if (name === 'chat-file') sizes.push(data.size); }
    });
    electron.desktopCapturer.getSources = async () => [{ id: 'window:1:0', name: 'Blender', thumbnail: picture(n++) }];
    t.after(() => { electron.desktopCapturer.getSources = async () => []; });
    const first = await h['chat.studioShot']('c1', '', { preview: true });
    await assert.rejects(h['chat.studioShot']('c1', 'cid-shot-1', { token: first.token }), { code: 'network' });
    const second = await h['chat.studioShot']('c1', '', { preview: true });
    fail = false;
    await h['chat.studioShot']('c1', 'cid-shot-1', { token: first.token });
    await assert.rejects(h['chat.studioShot']('c1', 'cid-shot-1', { token: first.token }), { code: 'shot-gone' });
    await h['chat.studioShot']('c1', 'cid-shot-2', { token: second.token });
    assert.deepEqual(sizes, [10, 10, 11]);
    session.abort();
});

test('chat: a press meant for Send does not start a recording', (t) => {
    t.mock.timers.enable({ apis: ['Date'] });
    return load('features/chat/voices.ts').then(({ micPress }) => {
        const mic = micPress();
        assert.equal(mic.isMeant(1), true);
        assert.equal(mic.isMeant(2), false, 'the second press of a double click');
        mic.sent();
        t.mock.timers.tick(300);
        assert.equal(mic.isMeant(1), false);
        // a key held down
        for (let i = 0; i < 20; i++) { t.mock.timers.tick(100); assert.equal(mic.isMeant(0), false); }
        t.mock.timers.tick(701);
        assert.equal(mic.isMeant(1), true);
    });
});

// ---------- the window's screens

/**
 * A screen without a browser: a component with everything in it, React's hooks played here, plain elements for its refs, its
 * effects run after drawing. now() draws again when something changed; all('.class' | 'tag'), words(), named(words), press(words)
 */
let stage = null; // whose turn it is: a test can have more than one screen
function screen(t, make) {
    const live = new Map();
    const given = new Map();
    const nodes = new Map();
    const focused = [];
    let part, seen, refs, effects, tree, changed = true;
    const slot = (first) => (part.slots[part.at] ??= first()) && part.slots[part.at++];
    const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
    const effect = (run, deps) => { const s = slot(() => ({})); if (!same(s.deps, deps)) effects.push(() => { s.end?.(); s.end = run(); s.deps = deps; }); };
    const made = (first, deps) => { const s = slot(() => ({})); if (!same(s.deps, deps)) Object.assign(s, { v: first(), deps }); return s.v; };
    const play = {
        useState(first) {
            const s = slot(() => ({ v: typeof first === 'function' ? first() : first }));
            return [s.v, s.set ??= (next) => { const v = typeof next === 'function' ? next(s.v) : next; if (!Object.is(v, s.v)) { s.v = v; changed = true; } }];
        },
        useRef: (v) => slot(() => ({ current: v })), useMemo: made, useCallback: (f, deps) => made(() => f, deps), useEffect: effect, useLayoutEffect: effect,
        useSyncExternalStore(sub, get) { const s = slot(() => ({})); s.end ??= sub(() => { changed = true; }); return get(); },
        useContext: (c) => (given.has(c) ? given.get(c) : c._currentValue)
    };
    for (const name of Object.keys(play)) t.mock.method(React, name, (...a) => stage[name](...a));
    const box = (el) => ({
        style: {}, scrollTop: 0, scrollHeight: 0, clientHeight: 0, value: el.props.value || '', focus: () => focused.push(el.props.className || el.type), select() {}, contains: () => false, closest: () => null,
        querySelector: () => null, querySelectorAll: () => [], getBoundingClientRect: () => ({ top: 0, bottom: 0 }), addEventListener() {}, removeEventListener() {}, scrollIntoView() {}, setSelectionRange() {}
    });
    const grow = (node, key) => {
        if (node === null || node === undefined || typeof node === 'boolean') return [];
        if (typeof node !== 'object') return [String(node)];
        if (Array.isArray(node)) return node.flatMap((x, i) => grow(x, `${key}.${x?.key ?? i}`));
        const { props } = node;
        const type = node.type?.$$typeof === Symbol.for('react.memo') ? node.type.type : node.type;
        if (type === React.Fragment) return grow(props.children, `${key}f`);
        if (typeof type === 'string') {
            const el = { type, props, kids: grow(props.children, `${key}/${type}`) };
            if (props.ref) refs.push([key, el]);
            return [el];
        }
        if (typeof type !== 'function') { // a context's provider
            const had = [given.has(type), given.get(type)];
            given.set(type, props.value);
            const out = grow(props.children, `${key}c`);
            if (had[0]) given.set(type, had[1]); else given.delete(type);
            return out;
        }
        const id = `${key}:${type.name}`;
        if (live.get(id)?.type !== type) live.set(id, { type, slots: [] });
        seen.add(id);
        const outer = part;
        part = live.get(id);
        part.at = 0;
        const out = type.prototype?.isReactComponent ? new type(props).render() : type(props);
        part = outer;
        return grow(out, id);
    };
    const leave = (id) => { for (const s of live.get(id).slots) if (typeof s?.end === 'function') s.end(); live.delete(id); };
    const text = (x = tree) => (Array.isArray(x) ? x.map(text).join('') : typeof x === 'string' ? x : text(x.kids));
    const ui = {
        focused,
        now() {
            stage = play;
            for (let n = 0; changed && n < 50; n++) {
                [changed, seen, refs, effects] = [false, new Set(), [], []];
                tree = grow(make(), '');
                for (const [key, el] of refs) {
                    const had = nodes.get(key);
                    if (!had) nodes.set(key, box(el));
                    if (typeof el.props.ref !== 'function') el.props.ref.current = nodes.get(key); else if (!had) el.props.ref(nodes.get(key));
                }
                for (const id of live.keys()) if (!seen.has(id)) leave(id);
                for (const run of effects) run();
            }
            return ui;
        },
        /** After what was asked meanwhile was answered */
        async later(ms = 10) { await wait(ms); return ui.now(); },
        all(what, from = tree, out = []) {
            for (const x of from) {
                if (typeof x === 'string') continue;
                if (typeof what === 'function' ? what(x) : what[0] === '.' ? String(x.props.className || '').split(' ').includes(what.slice(1)) : x.type === what) out.push(x);
                ui.all(what, x.kids, out);
            }
            return out;
        },
        words: text,
        /** Gone from the page (what goes on when a part goes needs the window: call it before the test ends) */
        close() { for (const id of [...live.keys()]) leave(id); },
        named: (name) => ui.all((x) => (x.type === 'button' || x.type === 'a') && (x.props['aria-label'] ?? text(x)) === name)[0],
        /** clicks: which click of a double click it is */
        press(name, clicks = 1) {
            const el = typeof name === 'string' ? ui.named(name) : name;
            assert.ok(el, `no button "${name}" in: ${text()}`);
            el.props.onClick({ preventDefault() {}, stopPropagation() {}, currentTarget: {}, target: {}, detail: clicks });
            return ui.now();
        }
    };
    t.after(ui.close);
    return ui.now();
}
const h = React.createElement;
/** A signed-in person, as every page of the site has them */
const PAGE = { lang: 'en', path: '/chat', testSite: false, nav: [], navGroup: '', navHit: false, chatUnread: 0, me: { id: 'me', name: 'Me', initials: 'M', photo: '', email: '', roles: [], active: true } };
const person = (id, state = 'joined', o = {}) => ({ id, name: `N-${id}`, initials: id[0], photo: '', state, lang: 'zh', ...o });

/** The calls of the window: list, what the site says of them; asked, what was sent there; room, the media server's room */
async function callLayer(t, list) {
    const w = win(t);
    const asked = [];
    const mic = [];
    const heard = {};
    const local = { identity: 'me', isMicrophoneEnabled: false, setMicrophoneEnabled: async (on) => { mic.push(on); local.isMicrophoneEnabled = on; } };
    const room = { localParticipant: local, remoteParticipants: new Map(), on: (e, f) => { (heard[e] ??= []).push(f); }, emit: (e, ...a) => { for (const f of heard[e] || []) f(...a); }, connect: async () => {}, disconnect: async () => {} };
    const E = Object.fromEntries(['TrackSubscribed', 'TrackUnsubscribed', 'TrackMuted', 'TrackUnmuted', 'ActiveSpeakersChanged', 'DataReceived', 'Disconnected', 'ParticipantConnected'].map((x) => [x, x]));
    w.room = () => ({ room, events: E });
    w.site = { enabled: true, calls: list };
    w.getJson = async (url) => { asked.push(url); if (url !== '/chat/api/calls') return { messages: [] }; if (w.site instanceof Error) throw w.site; return w.site; };
    w.post = async (url) => {
        asked.push(url);
        const id = /calls\/([^/]+)\/join$/.exec(url)?.[1];
        if (!id) return {};
        w.site = { ...w.site, calls: w.site.calls.map((c) => (c.id === id ? { ...c, me: 'joined' } : c)) };
        return { ok: true, call: w.site.calls.find((c) => c.id === id), url: '', token: '' };
    };
    w.call = async (...a) => { asked.push(a); return {}; };
    const app = await load(['features/calls/CallLayer.tsx', 'features/calls/callStore.ts', 'shared/lib/hooks.ts', 'shared/lib/live.ts']);
    const ui = screen(t, () => h(app.SharedContext.Provider, { value: PAGE }, h(app.CallLayer)));
    await ui.later();
    return { ...w, w, app, ui, asked, mic, room, local, told: (channel) => asked.filter((a) => a[0] === channel).map((a) => a.slice(1)) };
}
const RINGS = { id: 'k1', me: 'ringing', startedBy: 'li', conversationId: 'c1', people: [person('li'), person('me', 'ringing')], room: null };

test('calls: a ringing call is said and never takes the keyboard; both buttons carry words, and the notification does the same', async (t) => {
    const { ui, tell, told, asked } = await callLayer(t, [RINGS]);
    assert.deepEqual(ui.focused, [], 'the keyboard stays where the person is');
    assert.deepEqual(ui.all((x) => x.props.role === 'alert').map((x) => ui.words(x)), ['N-licalls.incoming']);
    assert.deepEqual(ui.all('button').map((x) => ui.words(x)), ['calls.answer', 'calls.decline'], 'words that are seen, not only read out');
    assert.deepEqual(told('call.ring'), [['k1', 'N-li', 'calls.incoming']]);
    tell('call-action', { id: 'another', action: 'answer' });
    assert.ok(!asked.includes('/chat/api/calls/another/join') && !asked.includes('/chat/api/calls/k1/join'));
    tell('call-action', { id: 'k1', action: 'answer' });
    await ui.later();
    assert.ok(asked.includes('/chat/api/calls/k1/join'));
    assert.deepEqual([ui.all('.call-ring').length, told('call.ringEnd')], [0, [['k1']]], 'answered: the notification goes with the card');
});

test('calls: "Decline" on the notification, and the end of the ringing', async (t) => {
    const { ui, tell, told, asked } = await callLayer(t, [RINGS]);
    tell('call-action', { id: 'k1', action: 'decline' });
    await ui.later();
    assert.deepEqual([asked.includes('/chat/api/calls/k1/decline'), ui.all('.call-ring').length, told('call.ringEnd')], [true, 0, [['k1']]]);
});

test('calls: the call bar starts folded, over the screen the person works in', async (t) => {
    const { app, ui } = await callLayer(t, [{ ...RINGS, me: '' }]);
    await app.calls().join('k1');
    await ui.later();
    assert.deepEqual([ui.all('.call-dock').length, ui.all('.call-panel').length], [1, 0]);
    ui.press(ui.all('.call-bar-main')[0]);
    assert.equal(ui.all('.call-panel').length, 1);
});

test('calls: the microphone button says what the microphone does: muted by the host, it shows it, and the first press turns it on', async (t) => {
    const { app, ui, mic, local, room, said } = await callLayer(t, [{ ...RINGS, me: '' }]);
    await app.calls().join('k1');
    await ui.later();
    assert.deepEqual([mic, ui.named('calls.mute')?.props['aria-pressed']], [[true], false]);
    local.isMicrophoneEnabled = false;
    room.emit('TrackMuted', {}, { identity: 'li' });
    room.emit('TrackMuted', {}, local);
    ui.now();
    assert.equal(ui.named('calls.unmute')?.props['aria-pressed'], true, 'off, as it is');
    assert.deepEqual(said, ['calls.error.muted'], 'and the person is told, once');
    ui.press('calls.unmute');
    await ui.later();
    assert.deepEqual([mic, ui.named('calls.mute')?.props['aria-pressed']], [[true, true], false], 'one press');
});

test('calls: in a meeting each person\'s microphone is shown as it is; muting someone is a button of its own', async (t) => {
    const meeting = { ...RINGS, me: '', people: [person('li'), person('wu'), person('me')], room: { code: 'r', title: 'Weekly', host: 'me', hosts: ['me'], amHost: true, waiting: [] } };
    const { app, ui, room } = await callLayer(t, [meeting]);
    room.remoteParticipants.set('li', { identity: 'li', isMicrophoneEnabled: true });
    room.remoteParticipants.set('wu', { identity: 'wu', isMicrophoneEnabled: false });
    await app.calls().join('k1');
    await ui.later();
    if (!ui.all('.call-panel').length) ui.press(ui.all('.call-bar-main')[0]);
    const rows = ui.all('.call-person').map((x) => [ui.all((y) => y.props.role === 'img', [x]).map((y) => y.props['aria-label']).join(), ui.all('button', [x]).map((y) => ui.words(y)).join()]);
    assert.deepEqual(rows, [['calls.meet.micOn', 'calls.meet.muteThem,calls.meet.remove'], ['calls.meet.micOff', 'calls.meet.remove'], ['calls.meet.micOn', '']]);
});

test('calls: with the live connection away a call is still noticed, also in the tray; connected, nothing is asked', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const { app, ui, tell, asked, w } = await callLayer(t, []);
    app.startLive();
    const lists = () => asked.filter((x) => x === '/chat/api/calls').length;
    const n = lists();
    tell('window-shown', { shown: false });
    w.site = { enabled: true, calls: [RINGS] };
    t.mock.timers.tick(20_000);
    await ui.later();
    assert.deepEqual([lists(), ui.all('.call-ring').length], [n + 1, 1]);
    tell('live-state', true);
    await ui.later();
    const now = lists();
    t.mock.timers.tick(120_000);
    await wait(5);
    assert.equal(lists(), now);
});

test('calls: signed out, the next person sees none of the calls, also when an answer comes late', async (t) => {
    const { app, tell, w } = await callLayer(t, [RINGS]);
    assert.deepEqual([app.calls().get().enabled, app.calls().get().calls.length], [true, 1]);
    let answer;
    w.getJson = () => new Promise((r) => { answer = r; });
    void app.calls().refresh();
    tell('signed-out', {});
    answer({ enabled: true, calls: [RINGS] });
    await wait(5);
    assert.deepEqual([app.calls().get().enabled, app.calls().get().loaded, app.calls().get().calls], [false, false, []]);
});

/** A part of the window as a signed-in person has it: app, the bundle with the part and SharedContext; what, the part's name in it */
const drawn = (t, app, what, props = {}, page = PAGE) => screen(t, () => h(app.SharedContext.Provider, { value: page }, h(app[what], props)));
const buttons = (ui, inside) => ui.all((x) => x.type === 'button', inside).map((x) => x.props['aria-label'] ?? ui.words(x));

test('chat: the quote of a reply shows the message it answers, also one that is not loaded; two buttons lead on from there', async (t) => {
    const { chat, site, seqs } = await chats(t, { k: 1000 }, { also: ['features/chat/Messages.tsx', 'shared/lib/hooks.ts'] });
    site.all.k[999].reply = { seq: 3, fromName: 'Li', text: 'the third' };
    await chat.openConv('k');
    const ui = drawn(t, chat, 'Messages', { id: 'k', me: 'me', title: 'T' });
    assert.ok(!seqs().includes(3));
    ui.press(ui.all('.ch-quote')[0]);
    await ui.later();
    assert.deepEqual([seqs().includes(3), ui.all('.is-hit').map((x) => x.props['data-seq'])], [true, [3]]);
    assert.deepEqual(buttons(ui, ui.all('.ch-gap')), ['chat.Messages.loadNewerMessages', 'chat.Messages.latestMessages'], 'newer ones are missing here');
    ui.press('chat.Messages.latestMessages');
    await ui.later();
    assert.deepEqual([seqs().at(-1), ui.all('.ch-gap').length], [1000, 0]);
});

test('chat: a recalled message is not to be read in the replies to it either', async (t) => {
    const { chat, site, tell } = await chats(t, { k: 5 }, { also: ['features/chat/Messages.tsx', 'shared/lib/hooks.ts'] });
    site.all.k[4].reply = { seq: 3, fromName: 'Li', text: 'the third' };
    await chat.openConv('k');
    const ui = drawn(t, chat, 'Messages', { id: 'k', me: 'me', title: 'T' });
    const quote = () => ui.words(ui.all('.ch-quote')[0]);
    assert.match(quote(), /Li.*the third/);
    tell('chat-messages', { id: 'k', changed: true, messages: [{ ...site.all.k[2], text: '', recalled: true }] });
    await ui.later();
    assert.match(quote(), /Li.*chat\.Messages\.messageDeleted/);
    assert.doesNotMatch(quote(), /the third/);
});

test('chat: the list shows what waits in a chat in its own words, not the last message; a new message counts more', async (t) => {
    const { chat, site } = await chats(t, { a: 1, b: 1, c: 1, d: 1, e: 1 }, { also: ['features/chat/ChatList.tsx', 'shared/lib/hooks.ts'] });
    const last = { seq: 1, from: 'you', at: at(1), text: 'the last one', file: '' };
    site.more['chat.list'] = () => ({ conversations: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, title: `T-${id}`, type: 'direct', members: [], typing: [], seq: 1, unread: id === 'e' ? 2 : 0, last })) });
    await chat.loadList();
    chat.setDraft('a', { text: 'half a\nmessage' });
    chat.setDraft('b', { file: { path: 'x', name: 'picture.png', size: 1, type: 'image/png' } });
    chat.holdVoice('c', { name: 'voice-1.webm' }, 2000);
    chat.setDraft('e', { text: 'begun before' });
    site.fail = down;
    chat.send('d', 'did not go', null, []);
    await wait();
    const ui = drawn(t, chat, 'ChatList', { me: 'me', search: { current: null }, onOpen() {}, onHide() {} });
    await ui.later();
    const line = (id) => ui.words(ui.all('.ch-item-bottom', ui.all((x) => x.props['data-chat'] === id))[0]).replace(/\s+/g, ' ').trim();
    assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map(line), [
        'chat.ChatList.drafthalf a', 'chat.ChatList.draftpicture.png', 'chat.ChatList.draftchat.Messages.voiceMessage', 'chat.ChatList.notSentdid not go', 'chat.ChatList.draftthe last one2'
    ]);
});

test('chat: the list says what a person is, and nothing of the kind of a group', async (t) => {
    const { chat, site, w } = await chats(t, { a: 1 }, { also: ['features/chat/ChatList.tsx', 'shared/lib/hooks.ts'] });
    const members = [{ id: 'me', name: 'Me' }, { id: 'p1', name: 'Li' }];
    w.getJson = async () => ({ ownTeam: '', people: [{ id: 'p1', name: 'Li', initials: 'L', photo: '', roles: 'Tasker', group: '', groups: [] }] });
    site.more['chat.list'] = () => ({ conversations: ['direct', 'group'].map((type) => ({ id: type, title: type, type, members, typing: [], seq: 1, unread: 0, last: { seq: 1, from: 'p1', at: at(1), text: 'hi', file: '' } })) });
    await chat.loadList();
    const ui = drawn(t, chat, 'ChatList', { me: 'me', search: { current: null }, onOpen() {}, onHide() {} });
    await ui.later();
    await ui.later();
    const said = (id) => /Tasker/.test(ui.words(ui.all((x) => x.props['data-chat'] === id)[0]));
    assert.deepEqual([said('direct'), said('group')], [true, false]);
});

const team = (key, name, lead) => ({ key, name, kind: 'team', ...(lead ? { lead } : {}) });
const human = (id, name, ...groups) => ({ id, name, initials: name[0], photo: '', roles: 'Tasker', group: '', groups });

/** The chat list with one chat (with Li) and the people of the site; type(words) into its field */
async function searching(t, people) {
    const c = await chats(t, { a: 1 }, { also: ['features/chat/ChatList.tsx', 'features/chat/people.ts', 'shared/lib/hooks.ts'] });
    const asks = [];
    c.w.list = people;
    c.w.getJson = async (url) => { asks.push(url); if (!c.w.list) throw down; return { ownTeam: 't1', people: c.w.list }; };
    c.site.more['chat.list'] = () => ({ conversations: [{ id: 'a', title: 'Li', type: 'direct', members: [{ id: 'me', name: 'Me' }, { id: 'li', name: 'Li' }], typing: [], seq: 1, unread: 0, last: null }] });
    await c.chat.loadList();
    const opened = [];
    const ui = drawn(t, c.chat, 'ChatList', { me: 'me', search: { current: null }, onOpen: (id) => opened.push(id), onHide() {} });
    await ui.later();
    const field = () => ui.all('input')[0].props;
    const type = async (value) => { field().onFocus(); field().onChange({ target: { value } }); await ui.later(); await ui.later(); };
    return { ...c, ui, asks, opened, field, type, found: () => ui.all('.ch-person').map((x) => ui.words(ui.all('b', [x]))), rows: () => ui.all('.ch-list-row').map((x) => x.props['data-chat']) };
}

test('chat: the field finds people and teams, also with no chat yet, each once; a press opens the chat with that person', async (t) => {
    const { w, ui, asks, opened, field, type, found, rows } = await searching(t, [
        human('li', 'Li', team('t2', 'Blue Whales')), human('ann', 'Ann', team('t2', 'Blue Whales')), human('zoe', 'Zoe', team('t2', 'Blue Whales', true)), human('lily', 'Lily', team('t1', 'Red Foxes')), human('solo', 'Solo Lin')
    ]);
    assert.equal(field().placeholder, 'chat.dialogs.searchTeamsOrNames');
    assert.deepEqual([rows(), found()], [['a'], []], 'nothing typed: the chats');
    await type('  LI ');
    assert.deepEqual([rows(), found()], [['a'], ['Lily', 'Solo Lin']], 'Li only as the chat there is; the own team first');
    await type('whales');
    assert.deepEqual([rows(), found()], [[], ['Zoe', 'Ann', 'Li']], 'a team with everybody in it, the leader first');
    const posts = [];
    w.post = async (url, body) => { if (url === '/chat/api/find') return { ok: true, id: '' }; posts.push([url, body]); return { id: 'new-1' }; };
    ui.press(ui.all('.ch-person')[1]);
    await ui.later();
    await ui.later();
    assert.deepEqual([posts, opened, field().value], [[['/chat/api/direct', { with: 'ann' }]], ['new-1'], '']);
    await type('nobody');
    await wait(450);
    await ui.later();
    assert.match(ui.words(ui.all('.ch-list-none')), /noOneMatchesThatName/);
    assert.ok(asks.every((u) => u === '/chat/api/people'), 'no search through messages');
});

test('chat: someone who joined after the list of people was read is found, once a minute is over; an account name is asked of the site', async (t) => {
    const { w, ui, asks, type, found } = await searching(t, [human('ann', 'Ann', team('t1', 'Red Foxes'))]);
    assert.equal(asks.length, 1);
    w.list = [...w.list, human('new', 'Newcomer', team('t1', 'Red Foxes'))];
    await type('newc');
    assert.deepEqual([asks.length, found()], [1, []], 'within the minute');
    const now = Date.now();
    t.mock.method(Date, 'now', () => now + 61_000);
    await type('newc');
    assert.deepEqual([asks.length, found()], [2, ['Newcomer']]);
    const posts = [];
    w.post = async (url, body) => { posts.push([url, body]); return { ok: true, id: body.account === 'lena88' ? 'len' : '' }; };
    await type('le');
    await type('lena88');
    await wait(450);
    await ui.later();
    assert.deepEqual([posts, found()], [[['/chat/api/find', { account: 'lena88' }]], ['lena88']]);
});

test('chat: people that did not load are said so in the field\'s list, with a way to try again', async (t) => {
    const { w, ui, type, found } = await searching(t, null);
    await type('ann');
    const retry = () => ui.all('button', ui.all('.ch-notice'));
    assert.equal(retry().length, 1);
    w.list = [human('ann', 'Ann', team('t1', 'Red Foxes'))];
    ui.press(retry()[0]);
    await ui.later();
    await ui.later();
    assert.deepEqual([retry().length, found()], [0, ['Ann']]);
});

test('chat: who manages a team invites the person of a direct chat from its menu; what the site says is said, also a refusal', async (t) => {
    const w = win(t);
    w.getJson = async (url) => { assert.equal(url, '/api/v1/teams/mine'); return { manages: [{ id: 't1', name: 'Red Foxes', pending: 0 }, { id: 't2', name: 'Blue', pending: 0 }] }; };
    const posts = [];
    w.post = async (url, body) => { posts.push([url, body]); return { ok: true, message: 'Invited.' }; };
    const app = await load(['features/chat/InviteItems.tsx', 'shared/lib/hooks.ts', 'shared/lib/api.ts']);
    let closed = 0;
    const ui = drawn(t, app, 'InviteItems', { accountId: 'ann', close: () => { closed += 1; } });
    await ui.later();
    const items = () => ui.all('button');
    assert.deepEqual(items().map((x) => ui.words([x])), ['Invite to Red Foxes', 'Invite to Blue']);
    ui.press(items()[1]);
    await wait();
    assert.deepEqual([posts, closed, w.said], [[['/api/v1/teams/t2/invites', { accountId: 'ann' }]], 1, ['Invited.']]);
    w.post = async () => { throw Object.assign(new app.ApiError('x'), { data: { error: 'full', message: 'The team is full.' } }); };
    ui.press(items()[0]);
    await wait();
    assert.equal(w.said.at(-1), 'The team is full.');
});

const PACK = {
    v: 'a1', moving: ['1f602', '1f44b'], groups: [{ zh: '表情', en: 'Smileys', icons: [['😂', '笑哭', 'joy'], ['🪑', '椅子', 'chair']] }, { zh: '人物', en: 'People', icons: [['👋', '挥手', 'wave']] }],
    gifs: [{ id: 'drawn-hello', zh: '你好', en: 'Hello' }, { id: '1f44b', zh: '挥手', en: 'Waving hand' }]
};
/** The message box of chat k, with the site's set of icons; place: the real cursor of the box */
async function picking(t, pack = PACK) {
    const c = await chats(t, { k: 5 }, { also: ['features/chat/Composer.tsx', 'features/chat/art.ts', 'shared/lib/hooks.ts'], globals: { requestAnimationFrame: (f) => f() } });
    c.w.pack = pack;
    const asks = [];
    c.w.getJson = async (url) => { if (url !== '/static/chat-art/pack.json') return {}; asks.push(url); if (!c.w.pack) throw down; return c.w.pack; };
    await c.chat.openConv('k');
    const ui = drawn(t, c.chat, 'Composer', { id: 'k', title: 'T' });
    const smile = () => ui.all('button').find((x) => x.props['aria-label'] === 'chat.ChatPicker.title');
    ui.press(smile());
    await ui.later();
    await ui.later();
    return { ...c, ui, asks, smile, tab: (name) => ui.all('.ch-picker-tab').find((x) => ui.words([x]) === name), grid: () => ui.all('button', ui.all('.ch-picker-grid')), open: () => ui.all('.ch-picker').length === 1 };
}

test('chat: the picker puts an icon where the cursor is and stays open; the last ones come first the next time', async (t) => {
    const { chat, ui, asks, smile, tab, grid, open, state } = await picking(t);
    assert.equal(tab('chat.ChatPicker.recent'), undefined);
    assert.deepEqual(grid().map((x) => [ui.words([x]), x.props.title]), [['😂', 'joy'], ['🪑', 'chair']]);
    chat.setDraft('k', { text: 'so nice' });
    ui.now();
    const box = ui.all('textarea')[0].props.ref.current;
    Object.assign(box, { value: 'so nice', selectionStart: 3, selectionEnd: 3 });
    ui.press(grid()[0]);
    assert.deepEqual([state().drafts.k.text, open(), chat.recentIcons()], ['so 😂nice', true, ['😂']]);
    ui.press(smile());
    assert.equal(open(), false);
    ui.press(smile());
    await ui.later();
    assert.deepEqual([ui.words([tab('chat.ChatPicker.recent')]), grid().length, asks.length], ['chat.ChatPicker.recent', 1, 1], 'read once');
    ui.press(tab('People'));
    assert.deepEqual(grid().map((x) => ui.words([x])), ['👋']);
});

test('chat: a GIF of the picker is sent at once with the reply being written; what is typed stays; on its way it is the picture itself', async (t) => {
    const { chat, site, ui, tab, grid, open, state } = await picking(t);
    chat.setDraft('k', { text: 'half a sentence' });
    chat.startReply('k', site.all.k[1]);
    await ui.later();
    ui.press(tab('GIF'));
    assert.deepEqual(ui.all('img', ui.all('.ch-picker-grid')).map((x) => x.props.src), ['/static/chat-art/g/drawn-hello.gif?v=a1', '/static/chat-art/e/1f44b.webp?v=a1']);
    const asked = [];
    const sent = [];
    let done;
    site.more['chat.gif'] = async (src) => { asked.push(src); return new Uint8Array([71, 73, 70]); };
    site.more['chat.sendData'] = (id, cid, o) => { sent.push([id, o]); return new Promise((r) => { done = () => r({ message: { seq: 6, from: 'me', text: '', at: at(6) } }); }); };
    ui.press(grid()[1]);
    await until(() => sent.length);
    const [[id, o]] = sent;
    assert.deepEqual([asked, id, o.name, o.type, o.text, o.replyTo, [...o.bytes]], [['/static/chat-art/g/1f44b.gif?v=a1'], 'k', 'Waving hand.gif', 'image/gif', '', 2, [71, 73, 70]]);
    assert.deepEqual([state().pending[0].gif, state().drafts.k.text, state().replying.k, open()], [true, 'half a sentence', undefined, false]);
    done();
    await until(() => !state().pending.length);
    // one that does not come: said, and nothing is sent
    ui.press(ui.all('button').find((x) => x.props['aria-label'] === 'chat.ChatPicker.title'));
    ui.press(tab('GIF'));
    site.more['chat.gif'] = async () => { throw down; };
    ui.press(grid()[0]);
    await ui.later();
    assert.deepEqual([sent.length, state().pending.length], [1, 0]);
});

test('chat: no list of icons from the site: the app\'s own few are there, and "Try again" brings the rest; an edited message takes no GIF', async (t) => {
    const { chat, w, ui, site, tab, grid } = await picking(t, null);
    const own = require('../frontend/src/features/chat/emoji.json');
    assert.deepEqual(grid().map((x) => ui.words([x])), own[0].icons);
    ui.press(tab('GIF'));
    assert.equal(grid().length, 0);
    assert.match(ui.words(ui.all('.ch-picker-note')), /chat\.ChatPicker\.failed/);
    w.pack = PACK;
    ui.press(ui.all('button', ui.all('.ch-picker-note'))[0]);
    await ui.later();
    await ui.later();
    assert.deepEqual([grid().length, ui.all('.ch-picker-note').length], [2, 0]);
    chat.startEdit('k', site.all.k[4]);
    await ui.later();
    assert.equal(tab('GIF'), undefined);
    assert.deepEqual(grid().map((x) => ui.words([x])), ['😂', '🪑'], 'the icons in place of the GIFs');
});

test('chat: one icon or one GIF alone is large without a bubble, also on its way; with words, several, a reply or a forward it is an ordinary message', async (t) => {
    const w = win(t);
    w.getJson = async () => PACK;
    const app = await load(['features/chat/Bubble.tsx', 'features/chat/art.ts', 'shared/lib/hooks.ts']);
    await app.loadArt();
    const none = () => {};
    const show = (msg, sending) => {
        const item = { key: '1', from: 'me', at: new Date(at(1)), ...(sending ? { sending: { key: 1, conv: 'k', shots: [], text: '', file: null, progress: 0, failed: false, cid: 'c', ...sending } } : { msg: { seq: 1, from: 'me', at: at(1), text: '', file: null, ...msg } }) };
        return drawn(t, app, 'Bubble', { conv: 'k', item, mine: true, read: true, codes: {}, shots: {}, canChange: false, menu: false, hit: false, answersGone: false, onMenu: none, onImage: none, onPhoto: none, onHide: none, onJump: none, onForward: none });
    };
    const bare = (...a) => show(...a).all('.is-bare').length === 1;
    const src = (ui) => ui.all('img').map((x) => x.props.src);
    const gif = { name: 'Party popper.gif', size: 9, image: true };
    assert.deepEqual([bare({ text: '😂' }), src(show({ text: '😂' }))], [true, ['/static/chat-art/e/1f602.webp?v=a1']]);
    const chair = show({ text: '🪑' });
    assert.deepEqual([src(chair), chair.words(chair.all('.ch-big'))], [[], '🪑'], 'no moving one: the icon itself');
    assert.deepEqual([bare({ file: gif }), bare(null, { text: '😂' }), bare(null, { file: new File(['x'], gif.name), gif: true })], [true, true, true]);
    const going = show(null, { file: new File(['x'], gif.name), gif: true });
    assert.deepEqual([src(going).length, /^blob:/.test(src(going)[0]), going.all('.ch-file').length], [1, true, 0]);
    const reply = { seq: 1, from: 'li', fromName: 'Li', text: 'x', file: '' };
    for (const m of [{ text: '😂 ok' }, { text: '😂😂' }, { text: 'look', file: gif }, { file: { ...gif, name: 'photo.jpg' } }, { text: '😂', reply }, { file: gif, reply }, { text: '😂', forwarded: { fromName: 'Li' } }]) assert.equal(bare(m), false, JSON.stringify(m));
    // less motion asked for in Windows
    globalThis.matchMedia = () => ({ matches: true });
    t.after(() => { delete globalThis.matchMedia; });
    const still = show({ text: '😂' });
    assert.deepEqual([src(still), still.words(still.all('.ch-big'))], [[], '😂']);
});

test('chat: the list says "GIF" for one, not the name of its file', async (t) => {
    const { chat, site } = await chats(t, { a: 1, b: 1 }, { also: ['features/chat/ChatList.tsx', 'shared/lib/hooks.ts'] });
    const file = { a: 'Party popper.gif', b: 'plan.pdf' };
    site.more['chat.list'] = () => ({ conversations: ['a', 'b'].map((id) => ({ id, title: id, type: 'direct', members: [], typing: [], seq: 1, unread: 0, last: { seq: 1, from: 'you', at: at(1), text: '', file: file[id] } })) });
    await chat.loadList();
    const ui = drawn(t, chat, 'ChatList', { me: 'me', search: { current: null }, onOpen() {}, onHide() {} });
    await ui.later();
    assert.deepEqual(ui.all('.ch-preview').map((x) => ui.words([x])), ['GIF', 'plan.pdf']);
});

test('chat: a name picked after "@" is in the box before the next letter is typed, with the keyboard behind it', async (t) => {
    const { chat, state, site, calls } = await chats(t, { k: 5 }, { also: ['features/chat/Composer.tsx', 'shared/lib/hooks.ts'], globals: { requestAnimationFrame: () => assert.fail('a letter typed meanwhile would stand before the name') } });
    site.more['chat.list'] = () => ({ conversations: [{ id: 'k', title: 'K', type: 'group', members: [{ id: 'p1', name: 'Li Wei' }], typing: [], seq: 5, unread: 0, last: null }] });
    await chat.openConv('k');
    await chat.loadList();
    const ui = drawn(t, chat, 'Composer', { id: 'k', title: 'T' });
    const el = { value: 'see @Li', selectionStart: 7, style: {}, scrollHeight: 0 };
    ui.all('textarea')[0].props.onChange({ target: el, currentTarget: el });
    ui.now();
    const pick = ui.all('.dk-at-list')[0];
    assert.match(ui.words(pick), /@Li Wei/);
    ui.focused.length = 0;
    ui.all('textarea')[0].props.ref.current.value = 'see @Li';
    ui.all((x) => x.props.role === 'option')[0].props.onMouseDown({ preventDefault() {} });
    assert.deepEqual([state().drafts.k.text, ui.focused.length], ['see @Li Wei ', 1]);
    ui.close();
    await until(() => calls('chat.saveDraft').length, 'the draft is kept');
});

/** The message box of chat k, a group of these people. key(name): a key pressed in it → was it taken from the box?; type(text, at): text with the cursor there */
async function groupBox(t, names, o = {}) {
    const m = await chats(t, { k: 5 }, { also: ['features/chat/Composer.tsx', 'shared/lib/hooks.ts'], ...o });
    m.site.more['chat.list'] = () => ({ conversations: [{ id: 'k', title: 'K', type: 'group', members: names.map((name, i) => ({ id: `p${i + 1}`, name })), typing: [], seq: 5, unread: 0, last: null }] });
    await m.chat.openConv('k');
    await m.chat.loadList();
    const ui = drawn(t, m.chat, 'Composer', { id: 'k', title: 'T' });
    const area = () => ui.all('textarea')[0];
    const type = (value, cursor = value.length) => {
        const el = Object.assign(area().props.ref.current, { value, selectionStart: cursor });
        area().props.onChange({ target: el, currentTarget: el });
        ui.now();
    };
    const submitted = [];
    const key = (name, more = {}) => {
        let taken = false;
        area().props.onKeyDown({ key: name, preventDefault: () => { taken = true; }, nativeEvent: { isComposing: false }, currentTarget: { form: { requestSubmit: () => submitted.push(name) } }, ...more });
        ui.now();
        return taken;
    };
    const offered = () => ui.all('.dk-at-list').flatMap((l) => ui.all('li', [l])).map((x) => (x.props['aria-selected'] ? '>' : '') + ui.words([x]));
    const send = async () => { ui.all('form')[0].props.onSubmit({ preventDefault() {} }); await ui.later(); };
    return { ...m, ui, area, type, key, offered, send, submitted, text: () => m.state().drafts.k?.text || '' };
}

test('chat: "@" and a few letters offer the people of the chat: six at most, whatever the case, only at the start of a word', async (t) => {
    const { ui, area, type, offered } = await groupBox(t, ['Li Wei', 'Lin', 'Wang', 'Ali', 'Olivia', 'Eli', 'Julia', 'Emil', 'Zoe']);
    type('hi @');
    assert.equal(offered().length, 6);
    type('hi @LI');
    assert.deepEqual(offered(), ['>@Li Wei', '@Lin', '@Ali', '@Olivia', '@Eli', '@Julia']);
    const [list] = ui.all('.dk-at-list');
    assert.deepEqual([list.props.id, list.props.role, area().props['aria-expanded'], area().props['aria-controls'], area().props['aria-activedescendant']], ['chatAt-k', 'listbox', true, 'chatAt-k', 'chatAt-k-0']);
    for (const text of ['me@li', 'hi @li x', 'hi @nobody', 'hi', `@${'l'.repeat(21)}`]) {
        type(text);
        assert.deepEqual([offered(), area().props['aria-expanded'], area().props['aria-controls'], area().props['aria-activedescendant']], [[], false, undefined, undefined], text);
    }
    type('@zo and more', 3);
    assert.deepEqual(offered(), ['>@Zoe'], 'what stands before the cursor counts');
});

test('chat: the keys of the @ list: up and down choose, Enter and Tab take, Escape closes; while a word is composed Enter is the keyboard\'s', async (t) => {
    const { type, key, offered, text, submitted } = await groupBox(t, ['Li Wei', 'Lin', 'Ali']);
    type('@li ok', 3);
    assert.equal(key('ArrowUp'), true);
    assert.deepEqual(offered(), ['>@Li Wei', '@Lin', '@Ali'], 'the first stays the first');
    for (let i = 0; i < 4; i++) assert.equal(key('ArrowDown'), true);
    assert.deepEqual(offered(), ['@Li Wei', '@Lin', '>@Ali'], 'and the last the last');
    key('ArrowUp');
    assert.equal(key('Enter', { nativeEvent: { isComposing: true } }), false);
    assert.equal(offered().length, 3);
    assert.equal(key('Enter'), true);
    assert.deepEqual([text(), offered(), submitted], ['@Lin  ok', [], []], 'in the place of what was typed, and nothing is sent');
    type('@al');
    assert.equal(key('Tab'), true);
    assert.equal(text(), '@Ali ');
    type('@li');
    key('ArrowDown');
    type('@l');
    assert.deepEqual(offered(), ['>@Li Wei', '@Lin', '@Ali'], 'typed on: from the first again');
    assert.equal(key('Escape'), true);
    assert.deepEqual([offered(), text()], [[], '@l']);
    assert.equal(key('Escape'), false, 'then nothing is left to close');
    assert.deepEqual([key('Tab'), key('Enter', { shiftKey: true }), key('Enter')], [false, false, true]);
    assert.deepEqual(submitted, ['Enter']);
});

test('chat: the @ list closes a moment after the box loses the keyboard', async (t) => {
    const { ui, area, type, offered } = await groupBox(t, ['Li Wei']);
    type('@li');
    area().props.onBlur({});
    await ui.later(60);
    assert.equal(offered().length, 1, 'a click on a name comes first');
    await ui.later(150);
    assert.deepEqual(offered(), []);
});

test('chat: who is told of a mention: the whole name only, whatever stands behind it, twenty at most', async (t) => {
    const names = ['Li', 'Lin', 'A. (B)', '王伟', '', ...Array.from({ length: 25 }, (_, i) => `N${i}x`)];
    const { type, send, calls } = await groupBox(t, names);
    const told = async (value) => { type(value); await send(); return calls('chat.send').at(-1)[3] || []; };
    assert.deepEqual(await told('@Lin, look'), ['p2'], '"@Li" is not in "@Lin"');
    assert.deepEqual(await told('@Li：@王伟）and @A. (B)'), ['p1', 'p3', 'p4']);
    assert.deepEqual(await told('@Lina @li @Lix'), []);
    assert.equal((await told(names.slice(5).map((n) => `@${n}`).join(' '))).length, 20);
});

test('chat: Escape takes back one thing at a time: the picker, the change of a message, the reply', async (t) => {
    const { chat, ui, key } = await groupBox(t, ['Li'], { globals: { requestAnimationFrame: (f) => f() } });
    const now = () => [ui.all('.ch-picker').length, ui.all('.ch-editing').length, ui.all('.ch-replying').length];
    const m5 = { seq: 5, from: 'me', text: 'mine', at: at(5) };
    for (const [begin, shown] of [[() => chat.startEdit('k', m5), [0, 1, 0]], [() => chat.startReply('k', m5), [0, 0, 1]]]) {
        begin();
        ui.now();
        ui.press('chat.ChatPicker.title');
        assert.deepEqual(now(), [1, ...shown.slice(1)]);
        assert.equal(key('Escape'), true);
        assert.deepEqual(now(), shown, 'the picker first');
        assert.equal(key('Escape'), true);
        assert.deepEqual(now(), [0, 0, 0]);
    }
    assert.equal(key('Escape'), false);
});

test('chat: files waiting to be sent: a picture is shown small, each can be taken out, pasted ones join; not while a message is changed', async (t) => {
    const { chat, ui, area, state } = await groupBox(t, ['Li']);
    const png = new File(['x'], 'a.png', { type: 'image/png' });
    let taken = 0;
    const paste = (files) => { area().props.onPaste({ clipboardData: { files }, preventDefault: () => { taken += 1; } }); return ui.now(); };
    paste([]);
    assert.equal(taken, 0, 'words are pasted as ever');
    paste([png, new File(['y'], 'b.txt', { type: 'text/plain' })]);
    await ui.later();
    const rows = () => ui.all('.ch-attach-draft').map((x) => [ui.words([x]), ui.all('img', [x]).length]);
    assert.deepEqual([taken, rows()], [1, [['a.png', 1], ['b.txt', 0]]]);
    assert.match(ui.all('.ch-attach-thumb')[0].props.src, /^blob:/);
    assert.deepEqual(buttons(ui).slice(-1), ['chat.Composer.send'], 'a file alone can be sent');
    ui.focused.length = 0;
    const out = ui.all('button', ui.all('.ch-attach-draft'));
    assert.equal(out[0].props['aria-label'], 'chat.Composer.removeAttachment');
    ui.press(out[0]);
    assert.deepEqual([rows(), ui.focused], [[['b.txt', 0]], ['ch-attach']], 'the keyboard goes to the paper clip');
    chat.startEdit('k', { seq: 5, from: 'me', text: 'mine', at: at(5) });
    ui.now();
    assert.equal(ui.all('.ch-files-draft').length, 0);
    paste([png]);
    assert.deepEqual([taken, state().editing.conv], [1, 'k']);
});

test('chat: a shot\'s code typed offers the shot; attached it stands above the box, and can be taken off', async (t) => {
    const { chat, w, ui, type } = await groupBox(t, ['Li']);
    const asked = [];
    const shot = (code) => ({ id: `s-${code}`, code, label: 'to do', status: 'todo', projectTitle: 'Film' });
    w.getJson = async (url) => { asked.push(decodeURIComponent(url)); const codes = /codes=([^&]*)/.exec(decodeURIComponent(url))?.[1].split(',') || []; return { shots: codes.filter((c) => c !== 'T009').map(shot) }; };
    type('see T001 T002 T009 T003 T004');
    await ui.later(200);
    const offers = () => ui.all('.ch-offer').map((x) => [/^＋ chat\.Composer\.attachShot \{"code":"(\w+)"\}$/.exec(ui.words([x]))?.[1], x.props.disabled]);
    assert.equal(asked.length, 1, asked.join());
    assert.deepEqual(offers().map((x) => x[0]), ['T001', 'T002', 'T003'], 'three at most, only shots there are');
    ui.press(ui.all('.ch-offer')[0]);
    assert.deepEqual(offers().map((x) => x[0]), ['T002', 'T003', 'T004']);
    const [chip] = ui.all('.ch-shot-chip');
    assert.deepEqual([ui.words([chip]), chip.props.className, chip.props.title], ['T001', 'ch-shot-chip is-attached is-todo', 'Film · to do']);
    for (let i = 10; i < 14; i++) chat.attachShot('k', shot(`T0${i}`));
    ui.now();
    assert.deepEqual(offers().map((x) => x[1]), [true, true, true], 'five are as many as go');
    ui.press('chat.Composer.removeShot {"code":"T001"}');
    assert.deepEqual([ui.all('.ch-shot-chip').length, offers()[0]], [4, ['T001', false]]);
});

test('chat: a message that did not go says why under its words, with the ways on: try again, change it, drop it', async (t) => {
    const { chat, site } = await chats(t, { k: 5 }, { also: ['features/chat/Messages.tsx', 'shared/lib/hooks.ts'] });
    await chat.openConv('k');
    const ui = drawn(t, chat, 'Messages', { id: 'k', me: 'me', title: 'T' });
    site.fail = down;
    chat.send('k', 'my words', null, []);
    await ui.later();
    const left = ui.all('.ch-unsent');
    assert.deepEqual(ui.all((x) => x.props.role === 'alert', left).map((x) => ui.words(x)), ['chat.Messages.notSentWhy {"why":"chat.store.noConnection"}']);
    assert.deepEqual(buttons(ui, left), ['common.tryAgain', 'chat.Messages.edit', 'chat.Messages.discard']);
    site.fail = null;
    ui.press('common.tryAgain');
    await ui.later();
    assert.deepEqual([ui.all('.ch-unsent').length, site.all.k.at(-1).text], [0, 'my words']);
});

test('chat: the info of a Help chat only lists who is in it: no new name, no one invited, no leaving', async (t) => {
    const { chat } = await chats(t, { k: 1 }, { also: ['features/chat/dialogs.tsx', 'shared/lib/hooks.ts'] });
    const info = (help) => {
        const conv = { id: 'k', title: 'Help', type: 'group', owner: 'you', help, members: [{ id: 'you', name: 'Li' }, { id: 'me', name: 'Me' }] };
        const ui = drawn(t, chat, 'GroupInfoDialog', { conv, me: 'me', onClose() {}, onInvite() {}, onLeft() {} });
        return [ui.all('.ch-person').length, ui.all('input').length, buttons(ui)];
    };
    assert.deepEqual(info(true), [2, 0, ['common.close']]);
    assert.deepEqual(info(false), [2, 1, ['common.close', 'chat.dialogs.rename', 'chat.dialogs.leaveGroup', 'chat.dialogs.invitePeople']]);
});

/** The message box of chat k with a microphone: sound(n) is n seconds of it */
async function voiceBox(t) {
    let now = Date.UTC(2026, 11, 25, 10);
    t.mock.method(Date, 'now', () => now);
    t.mock.timers.enable({ apis: ['setInterval'] });
    const mic = { recorder: null, on: 0 };
    class Recorder {
        static isTypeSupported() { return true; }
        constructor() { this.state = 'inactive'; mic.recorder = this; }
        start() { this.state = 'recording'; }
        stop() { this.state = 'inactive'; this.onstop(); }
    }
    const track = { stop() { mic.on -= 1; } };
    const m = await chats(t, { k: 5 }, {
        also: ['features/chat/Composer.tsx', 'shared/lib/hooks.ts'],
        globals: { MediaRecorder: Recorder, navigator: { mediaDevices: { getUserMedia: async () => { mic.on += 1; return { getTracks: () => [track] }; } } }, requestAnimationFrame: (f) => f() }
    });
    await m.chat.openConv('k');
    const ui = drawn(t, m.chat, 'Composer', { id: 'k', title: 'T' });
    const sound = (sec) => {
        for (let i = 0; i < sec; i++) { mic.recorder.ondataavailable?.({ data: new Blob([new Uint8Array(400)]) }); now += 1000; t.mock.timers.tick(1000); if (mic.recorder.state === 'inactive') break; }
        return ui.now();
    };
    const voices = () => m.calls('chat.sendData').map(([id, , o]) => [id, Math.round(o.voice / 1000)]);
    return { ...m, ui, mic, sound, voices, pass: (ms) => { now += ms; } };
}

test('chat: a double click on Send sends once and records nothing; the keyboard stays in the box', async (t) => {
    const { chat, ui, mic, calls, pass } = await voiceBox(t);
    chat.setDraft('k', { text: 'hello' });
    ui.now();
    assert.deepEqual(buttons(ui).slice(-1), ['chat.Composer.send']);
    ui.all('form')[0].props.onSubmit({ preventDefault() {} });
    ui.now();
    assert.deepEqual(buttons(ui).slice(-1), ['chat.Composer.recordVoice'], 'the microphone stands where Send was');
    ui.focused.length = 0;
    pass(120);
    ui.press('chat.Composer.recordVoice', 2);
    await ui.later();
    assert.deepEqual([mic.recorder, calls('chat.send').length, ui.focused.length], [null, 1, 1]);
    pass(1000);
    ui.press('chat.Composer.recordVoice');
    await ui.later();
    assert.equal(mic.recorder?.state, 'recording', 'a moment later it is meant');
});

test('chat: a recording of 5 minutes stops and waits, to be sent or dropped; it is never sent by itself', async (t) => {
    const { ui, mic, sound, voices } = await voiceBox(t);
    ui.press('chat.Composer.recordVoice');
    await ui.later();
    sound(400);
    await ui.later();
    assert.deepEqual([mic.recorder.state, mic.on, voices()], ['inactive', 0, []], 'stopped, the microphone off, nothing sent');
    assert.match(ui.words(), /chat\.Composer\.voiceFull/);
    assert.deepEqual(buttons(ui, ui.all('.ch-held')).slice(-2), ['chat.Messages.discard', 'chat.Composer.sendVoice']);
    ui.press('chat.Composer.sendVoice');
    await ui.later();
    assert.deepEqual([voices(), ui.all('.ch-held').length], [[['k', 300]], 0]);
});

test('chat: while it records a bar takes the place of the box, its keyboard on "cancel"; cancelled, the box is back', async (t) => {
    const { ui, mic, sound, voices } = await voiceBox(t);
    ui.focused.length = 0;
    ui.press('chat.Composer.recordVoice');
    await ui.later();
    assert.deepEqual([ui.all('textarea').length, ui.all('.ch-hint').length, ui.focused], [0, 0, ['ch-attach']]);
    assert.deepEqual(buttons(ui, ui.all('.ch-recording')), ['chat.Composer.cancelVoice', 'chat.Composer.sendVoice']);
    sound(3);
    assert.equal(ui.words(ui.all('.ch-rec-time')), '0:03');
    ui.focused.length = 0;
    ui.press('chat.Composer.cancelVoice');
    await ui.later();
    assert.deepEqual([mic.on, voices(), ui.all('.ch-recording').length, ui.all('.ch-held').length, ui.all('textarea').length, ui.focused], [0, [], 0, 0, 1, ['textarea']]);
});

test('chat: a recording that ends because the microphone was pulled out is kept too, and can be dropped', async (t) => {
    const { ui, mic, sound, voices } = await voiceBox(t);
    ui.press('chat.Composer.recordVoice');
    await ui.later();
    sound(20);
    mic.recorder.stop(); // (as the browser does when the last track ends)
    ui.now();
    assert.match(ui.words(), /chat\.Composer\.voiceKept/);
    ui.press('chat.Messages.discard');
    assert.deepEqual([voices(), ui.all('.ch-held').length, ui.all('textarea').length], [[], 0, 1]);
});

test('nothing is asked for in the background while the window is in the tray; once it is seen again, once', async (t) => {
    const { tell } = win(t);
    const live = await load('shared/lib/live.ts');
    t.mock.timers.enable({ apis: ['setInterval'] });
    t.mock.method(Math, 'random', () => 0);
    live.startLive();
    const asked = [];
    const took = () => asked.splice(0).join(' ');
    const Asks = () => { live.usePoll(() => asked.push('poll'), 1000); live.usePoll(() => asked.push('ring'), 1000, true); live.useLiveSoon('chat', () => asked.push('news')); return null; };
    screen(t, () => h(Asks));
    t.mock.timers.tick(1000);
    await wait();
    assert.equal(took(), 'poll ring');
    tell('window-shown', { shown: false });
    for (let i = 0; i < 5; i++) { t.mock.timers.tick(1000); await wait(); }
    tell('live', { event: 'chat', data: {} });
    tell('live', { event: 'chat', data: {} });
    await wait(350);
    assert.equal(took(), 'ring ring ring ring ring', 'only what must be noticed there');
    tell('window-shown', { shown: true });
    await wait();
    assert.deepEqual(took().split(' ').sort(), ['news', 'poll', 'ring']);
});

const LI = { id: 'li', name: 'Li Na', email: 'li@x.test', status: 'active', roles: ['artist'], orgId: 'g', mustSetPassword: false };

/** The rail of someone signed in; main: what the main process answers */
async function rail(t, who = LI, main = {}) {
    const w = win(t);
    const asked = [];
    w.call = async (channel, ...a) => { asked.push([channel, ...a]); const x = main[channel]; return (typeof x === 'function' ? x(...a) : x) ?? null; };
    const app = await load(['features/shell/Shell.tsx', 'features/shell/views.ts', 'features/shell/rights.ts', 'features/chat/store.ts', 'features/notices/waiting.tsx', 'features/session/session.ts', 'shared/lib/hooks.ts', 'shared/lib/live.ts', 'shared/lib/api.ts', 'shared/ui/bits.tsx']);
    app.startLive();
    app.session.set({ kind: 'online', account: who });
    let shared = PAGE;
    const ui = screen(t, () => h(app.SharedContext.Provider, { value: shared }, h(app.ShellFrame)));
    await ui.later();
    await ui.later();
    /** another page of the site is opened: what it says of the menu */
    const page = async (next) => { shared = { ...PAGE, ...next }; app.misses.set(1 - app.misses.get()); await ui.later(); };
    const items = () => ui.all('.dk-rail-item').filter((x) => x.type === 'a').map((x) => [x.props.title, ui.words(ui.all('.n-badge', [x]))].filter(Boolean).join(' '));
    return { ...w, w, app, ui, asked, items, page };
}

test('the rail of an offline tasker: Tasks says that it is on the website, and only a press opens the browser; no Notices and no search; announcements to confirm are said on top (D3)', async (t) => {
    const { app, ui, items } = await rail(t, { ...LI, roles: ['tasker_offline'] });
    const web = () => ui.all('.dk-rail-item').filter((x) => x.type === 'a' && x.props.href === '/g/offline');
    assert.equal(web().length, 1);
    assert.match(ui.words(web()), /↗/);
    assert.ok(!items().includes('Tasks'), 'nothing that looks like a screen of the app');
    app.waitingNotices.set(2);
    ui.now();
    assert.deepEqual([items().filter((x) => /^Notices/.test(x)), ui.all((x) => x.props['aria-keyshortcuts'])], [[], []]);
    assert.match(ui.words(ui.all('.nb-strip')), /ui\.NoticeGate\.waiting/);
});

test('the badge: one element for every count that waits, "99+" above 99, nothing for none', async () => {
    const { Badge } = await load('shared/ui/bits.tsx');
    const said = (n) => { const el = Badge({ n }); return el && [el.type, el.props.className, wordsIn(el)]; };
    assert.deepEqual([said(0), said(1), said(99), said(100)], [null, ['span', 'n-badge', '1'], ['span', 'n-badge', '99'], ['span', 'n-badge', '99+']]);
});

test('New group is a button of the rail, for everybody, and opens the making of a group over the screen shown', async (t) => {
    const { ui, went } = await rail(t);
    const button = ui.all('.dk-rail-item').find((x) => x.type === 'button');
    assert.match(ui.words([button]), /chat\.dialogs\.newGroup/);
    ui.press(button);
    await ui.later();
    assert.equal(ui.all('input').filter((x) => x.props.placeholder === 'chat.dialogs.groupNameHint').length, 1);
    assert.deepEqual(went, [], 'no other page');
});

const BOSS = { ...LI, id: 'boss', roles: ['superadmin', 'leader', 'review'] };
const VIEWS = ['admin', 'review', 'leader'].map((key) => ({ key, name: key, waiting: 0, on: key === 'admin' }));
const LISTS = { 'auth.canBriefs': true, 'meet.available': true, 'team.now': { allowed: true, taskers: [] } };

test('a role chosen in the switcher has its buttons at once and keeps them on every page; Briefs is there in each role that has it', async (t) => {
    const said = (on) => ({ nav: [{ key: 'd', label: 'D', href: '/dispatch', match: [], items: [] }], views: VIEWS.map((v) => ({ ...v, on: v.key === on })) });
    let answer;
    const { app, items, asked, page, ui } = await rail(t, BOSS, { ...LISTS, 'site.visit': () => new Promise((r) => { answer = () => r({ page: { page: 'chat', props: {}, shared: said('leader') } }); }) });
    const has = (name) => items().includes(name);
    const lists = () => ['Ybtianke Studio', 'desk.briefs'].map(has);
    await page(said('admin'));
    assert.deepEqual(lists(), [false, true], 'an admin');
    const done = app.switchView('leader');
    await ui.later();
    assert.deepEqual(lists(), [true, true], 'a leader, before the site answered');
    answer();
    await done;
    // a page the site shows under another role says so: the role chosen stays, and nothing is told to the site
    for (const on of ['admin', 'leader', 'review']) { await page(said(on)); assert.deepEqual([lists(), app.savedView('boss')], [[true, true], 'leader'], on); }
    assert.deepEqual(asked.filter(([c]) => c === 'app.setView').map(([, v]) => v), ['admin', 'leader']);
    void app.switchView('review');
    await ui.later();
    assert.deepEqual(lists(), [true, false], 'a reviewer');
});

test('a role the site does not switch to is the one before again, and it is said', async (t) => {
    const { app, items, page, ui, said } = await rail(t, BOSS, { ...LISTS, 'site.visit': () => { throw down; } });
    await page({ nav: [{ key: 'd', label: 'D', href: '/dispatch', match: [], items: [] }], views: VIEWS });
    await app.switchView('leader');
    await ui.later();
    assert.deepEqual([app.savedView('boss'), items().includes('Ybtianke Studio'), said.length], ['admin', false, 1]);
});

test('Briefs stays in the rail when the site does not answer once, and is asked again', async (t) => {
    let fail = false;
    let n = 0;
    const main = { ...LISTS, 'auth.canBriefs': () => { n += 1; if (fail) throw down; return true; } };
    const { app, ui, items } = await rail(t, { ...LI, roles: ['leader'] }, main);
    const briefs = () => items().includes('desk.briefs');
    assert.ok(briefs());
    fail = true;
    app.askRightsAgain(); // the account's roles were read again
    await ui.later();
    await ui.later();
    assert.deepEqual([n, briefs()], [2, true]);
    app.askRightsAgain();
    await ui.later();
    assert.deepEqual([n, briefs()], [3, true]);
});

test('the rail: a message that names me marks its chat up to that message, so reading it elsewhere takes the mark away', async (t) => {
    const { app, tell } = await rail(t);
    tell('chat-mention', { id: 'c1', seq: 7, fromName: 'Li' });
    assert.deepEqual(app.chatState().mentions, { c1: 7 });
});

test('announcements: each waits for this person\'s own confirmation, with its files; one that did not reach the site stays', async (t) => {
    const w = win(t);
    const item = { id: 'a1', title: 'New rule', body: 'Read it', at: at(1), by: 'Li', files: [{ n: 0, name: 'rule.pdf', size: 2048, type: 'application/pdf' }], corrected: at(2) };
    const posts = [];
    w.getJson = async () => ({ list: [item, { ...item, id: 'a2', title: 'Second', files: [] }], waiting: 2 });
    w.post = async (url) => { posts.push(url); if (posts.length === 1) throw down; return { list: [{ ...item, id: 'a2', title: 'Second', files: [] }], waiting: 1 }; };
    const app = await load(['features/notices/NoticeGate.tsx', 'features/notices/waiting.tsx', 'shared/lib/hooks.ts']);
    const ui = drawn(t, app, 'NoticeGate');
    await ui.later();
    assert.match(ui.words(), /New rule.*ui\.NoticeGate\.corrected.*rule\.pdf/s);
    // how many wait is a line in the flow of the screens (the rail's pane), not a box over them (D5)
    assert.equal(app.waitingNotices.get(), 2);
    assert.equal(ui.all('.nb-banner').length, 0);
    assert.match(drawn(t, app, 'NoticeStrip', { path: '/chat' }).words(), /ui\.NoticeGate\.waiting \{"n":2\}/);
    assert.equal(drawn(t, app, 'NoticeStrip', { path: '/notices?q=a' }).words(), '', 'not over the list itself');
    ui.press('ui.NoticeGate.readIt');
    await ui.later();
    assert.match(ui.words(), /New rule.*ui\.NoticeGate\.notSaved/s);
    ui.press('ui.NoticeGate.readIt');
    await ui.later();
    assert.deepEqual(posts, ['/notices/a1/ack.json', '/notices/a1/ack.json']);
    assert.match(ui.words(), /Second/);
    assert.doesNotMatch(ui.words(), /New rule|notSaved/);
});

test('an announcement put off with "Later" is shown to the next person who signs in here', async (t) => {
    const w = win(t);
    w.getJson = async () => ({ ack: [{ id: 'a1', title: 'New rule', body: 'Read it', at: at(1), by: 'Li' }], once: [], waiting: 0 });
    const app = await load(['features/notices/NoticeGate.tsx', 'shared/lib/hooks.ts']);
    const ui = drawn(t, app, 'NoticeGate');
    await ui.later();
    assert.match(ui.words(), /New rule/);
    ui.press('ui.NoticeGate.later');
    assert.doesNotMatch(ui.words(), /New rule/);
    w.tell('signed-out', {});
    const next = drawn(t, app, 'NoticeGate');
    await next.later();
    assert.match(next.words(), /New rule/);
});

test('signing out: the question says how many messages and drafts go, also when the chats were not opened', async (t) => {
    const w = win(t);
    w.yes = false;
    const kept = { 'chat.unsent': [{ cid: 'a', conv: 'k', text: 'one', at: at(1) }], 'chat.drafts': { k: 'begun', c2: '  ' }, 'auth.logoutCheck': { notUploaded: [], transfers: 0 } };
    w.call = async (channel) => kept[channel] ?? null;
    const app = await load('features/session/session.ts');
    const ask = async () => { await app.signOutAsk(); return w.questions.pop(); };
    const [text, how] = await ask();
    assert.match(text, /^2 messages or drafts were not sent\. Signing out deletes them\.\n\nSign out\?/);
    assert.equal(how.danger, true);
    kept['chat.unsent'] = []; kept['chat.drafts'] = {};
    const [plain, quiet] = await ask();
    assert.match(plain, /^Sign out\?/);
    assert.equal(quiet.danger, false);
});

test('an update and "Quit" wait while a message, a file or a screenshot is on its way', async (t) => {
    let going = 0;
    const seen = [];
    let answer = () => ({ message: {} });
    const { h, dir } = handlers(t, () => { seen.push(going); return answer(); }, {
        hold: (why) => { assert.equal(why, 'sending'); going += 1; return () => { going -= 1; }; }
    });
    const took = () => seen.splice(0);
    await h['chat.send']('c1', 'hello', 'cid-1');
    assert.deepEqual([took(), going], [[1], 0]);
    answer = () => { throw new ApiError(503, 'error', 'x'); };
    await assert.rejects(h['chat.send']('c1', 'hello', 'cid-2'), { status: 503 });
    assert.deepEqual([took(), going], [[1], 0], 'over, whatever came of it');
    answer = () => ({ message: {} });
    const file = path.join(dir, 'a.txt');
    fs.writeFileSync(file, 'x');
    await h['chat.sendData']('c1', 'cid-4', { path: file });
    assert.deepEqual([took()[0] > 0, going], [true, 0]);
    await h['chat.sendData']('c1', 'cid-5', { name: 'v.webm', type: 'audio/webm', bytes: new Uint8Array(4), voice: 1000 });
    assert.deepEqual([took()[0] > 0, going], [true, 0]);
});

test('Team now: who closed Studio is last, plainly "Studio closed", whatever the last check said', async (t) => {
    const w = win(t);
    const now = Date.now();
    const one = (accountId, name, o) => ({ accountId, name, teamId: 'g', studioOpen: true, taskId: `t-${accountId}`, code: `T-${accountId}`, step: 'work', checking: false, score: null, outcome: '', active: true, at: new Date(now).toISOString(), ...o });
    w.call = async (channel) => (channel === 'team.now' ? { allowed: true, taskers: [
        one('a', 'Closed after a bad check', { studioOpen: false, active: false, outcome: 'problems', score: 4, step: 'check' }),
        one('b', 'At work', {}), one('c', 'Checking', { checking: true, step: 'check' }), one('d', 'Bad check', { outcome: 'problems', score: 5, step: 'check' })
    ] } : null);
    w.saved = [];
    const app = await load(['features/team/TeamNowPage.tsx', 'shared/lib/hooks.ts'], [], {
        'features/shell/Shell.tsx': 'export const Shell = ({ children }) => children;', 'features/team/TeamDay.tsx': 'export const TeamDay = () => null;',
        'features/studio/StudioButtons.tsx': 'export const StudioButton = () => null; export const showError = () => {};', 'shared/lib/saveText.ts': 'export const saveText = (...a) => globalThis.__chat.saved.push(a);'
    });
    const ui = drawn(t, app, 'TeamNow');
    await ui.later();
    const rows = ui.all('tr', ui.all('tbody')).map((x) => [ui.words(ui.all('b', [x])), ui.words(ui.all('.dk-chip', [x])), String(x.props.className).includes('is-attention'), ui.all('.is-bad', [x]).length]);
    assert.deepEqual(rows, [
        ['Bad check', 'Check step', true, 1], ['Checking', 'Check running', false, 0], ['At work', 'Working', false, 0], ['Closed after a bad check', 'Studio closed', false, 0]
    ]);
    ui.press(ui.all('button').find((x) => ui.words(x) === 'CSV'));
    const last = w.saved[0][1].split('\r\n').at(-1);
    assert.match(last, /^"Closed after a bad check","T-a","Studio closed","","4","",/);
    // a name a spreadsheet would run as a formula is only text there
    app.exportCsv(['=HYPERLINK("http://x")', '+1', '-1', '@a', 'Li=1'].map((name, i) => one(`x${i}`, name, {})), now);
    assert.deepEqual(w.saved.at(-1)[1].split('\r\n').slice(1).map((l) => /^"((?:[^"]|"")*)"/.exec(l)[1]), ['\'=HYPERLINK(""http://x"")', '\'+1', '\'-1', '\'@a', 'Li=1']);
});

/** An address bar that follows the history */
function bar(first = '/index.html') {
    const location = { origin: 'null', href: 'app://m3d/' };
    const to = (href) => { const { pathname, search, hash, href: all } = new URL(href ?? '', location.href); Object.assign(location, { pathname, search, hash, href: all }); };
    to(first);
    return { location, history: { state: null, pushState: (_s, _t, u) => to(u), replaceState: (_s, _t, u) => to(u) } };
}

test('the chats kept on this PC open without the site: at once when it is known to be away, or in place of its missing answer', async (t) => {
    const place = bar();
    const w = win(t, { globals: place });
    const asked = [];
    w.call = async (channel, p) => { asked.push([channel, p]); throw down; };
    const router = await load('app/router.ts');
    const base = { lang: 'en', path: '/', testSite: false, me: null, nav: [], navGroup: '', navHit: false, chatUnread: 0 };
    let me = null;
    router.setOfflineShared(() => ({ ...base, me }));
    await assert.rejects(router.visit('/chat', { away: true }), { status: 0, code: 'network' }, 'nobody is signed in');
    me = { id: 'li', active: true, admin: false };
    asked.length = 0;
    const page = await router.visit('/chat/c/c1', { away: true });
    assert.deepEqual([page.page, page.props, page.shared.me.id, place.location.pathname, asked], ['chat', { me: 'li', admin: false, open: 'c1' }, 'li', '/chat/c/c1', []]);
    const other = await router.visit('/chat/c/c2');
    assert.deepEqual([other.page, other.props.open, asked], ['chat', 'c2', [['site.visit', '/chat/c/c2']]], 'asked, and no answer');
    await assert.rejects(router.visit('/g/work'), { code: 'network' }, 'only the chats are kept');
    // signed out: the next person's own screens are theirs
    me = null;
    router.forgetPage();
    assert.equal(router.deskPage('/desk/studio').shared.me, null);
});

test('Tasks was pressed and is still loading; the person goes on in the chat: Tasks does not come over it', async (t) => {
    const place = bar();
    const w = win(t, { globals: place });
    let answer;
    w.call = () => new Promise((r) => { answer = r; });
    const router = await load('app/router.ts');
    const shown = [];
    router.onPage((page) => shown.push(page.url));
    const work = { page: { page: 'org-work', title: 'T', css: [], bodyClass: '', url: '/g/work', props: {}, shared: {} } };
    const first = router.visit('/g/work');
    router.stay();
    answer(work);
    assert.deepEqual([await first, shown, place.location.pathname], [null, [], '/index.html'], 'nothing is shown, and the address stays');
    // the next press counts again; with nothing on its way there is nothing to hold back
    router.stay();
    const next = router.visit('/g/work');
    answer(work);
    assert.deepEqual([(await next).page, shown, place.location.pathname], ['org-work', ['/g/work'], '/g/work']);
    // the chat screen says so whenever it goes to a conversation, also with "back"
    const chat = fs.readFileSync(path.join(SRC, 'features/chat/ChatPage.tsx'), 'utf8');
    assert.equal(chat.match(/\bstay\(\);/g)?.length, 2);
});

/** The whole window from its start: main, what the main process answers; the screens themselves are named only */
async function started(t, main) {
    const place = bar();
    const w = win(t, { globals: place });
    const asked = [];
    w.main = { 'app.info': { lang: 'en', kept: true }, 'team.now': { allowed: false }, ...main };
    w.call = async (channel, ...a) => { asked.push([channel, ...a]); const x = w.main[channel]; if (x?.status === 0) throw x; return (typeof x === 'function' ? x(...a) : x) ?? null; };
    w.shown = [];
    const app = await load(['app/Root.tsx', 'features/session/session.ts'], ['app/router.ts'], {
        'app/PageHost.tsx': `export const dropCss = () => {}; export const swapCss = async () => {}; export const mirrorTransfers = () => {}; export const Hosts = () => null; export const prepare = async () => () => null;
            export const SiteApp = ({ first }) => { globalThis.__chat.shown.push(first); return 'SCREEN ' + first.page; };`,
        'features/session/SignIn.tsx': 'export const SignIn = ({ onSignedIn }) => { globalThis.__chat.signIn = onSignedIn; return "SIGN IN"; };', 'features/session/ChoosePassword.tsx': 'export const ChoosePassword = () => null;',
        'features/settings/SettingsPage.tsx': 'export const SettingsPage = () => null;', 'features/studio/StudioPage.tsx': 'export const StudioPage = () => null;', 'features/shell/UpdateBanner.tsx': 'export const UpdateBanner = () => null;'
    });
    const ui = screen(t, () => h(app.App));
    await ui.later();
    return { ...w, w, app, ui, asked, place, sites: () => asked.filter((x) => x[0] === 'site.visit').map((x) => x[1]) };
}

test('started without the site: what got no answer (the contacts, a picture) is asked for again with the first connection', async (t) => {
    const w = win(t);
    const info = { live: false, online: false };
    let people = null;
    const asked = [];
    w.call = async (channel) => (channel === 'app.info' ? info : null);
    w.getJson = async (url) => { asked.push(url); if (!people) throw down; return people; };
    const app = await load(['shared/lib/live.ts', 'features/chat/people.ts']);
    let pic;
    const Part = () => { pic = app.usePicture(); return String(app.usePeopleList().failed); };
    const ui = screen(t, () => h(Part));
    app.startLive();
    await ui.later();
    pic.lost();
    await ui.later();
    assert.deepEqual([asked.length, ui.words(), pic.gone], [1, 'true', true]);
    people = { people: [], ownTeam: '' };
    w.tell('live-state', true);
    await ui.later();
    await ui.later();
    assert.deepEqual([asked.length, ui.words(), pic.gone], [2, 'false', false]);
    // once they are here a lost connection asks for nothing
    w.tell('live-state', false);
    await ui.later();
    w.tell('live-state', true);
    await ui.later();
    assert.equal(asked.length, 2);
});

test('an ordinary start: its first connection is no return, the next one is', async (t) => {
    const w = win(t);
    w.call = async (channel) => (channel === 'app.info' ? { live: false, online: true } : null);
    const app = await load('shared/lib/live.ts');
    let back = 0;
    const Part = () => { app.useReconnect(() => { back += 1; }); return ''; };
    const ui = screen(t, () => h(Part));
    app.startLive();
    await ui.later();
    for (const up of [true, false, true]) { w.tell('live-state', up); await ui.later(); }
    assert.equal(back, 1);
});

test('chat: a picture that did not come is named, with a way to ask again; a copy kept here does not ask for older messages by itself', async (t) => {
    const { chat, site, calls, state } = await chats(t, { k: 5 }, { also: ['features/chat/Messages.tsx', 'shared/lib/hooks.ts'] });
    site.all.k[4].file = { name: 'picture.png', size: 1000, image: true };
    site.copy = { k: site.all.k };
    await chat.openConv('k');
    const ui = drawn(t, chat, 'Messages', { id: 'k', me: 'me', title: 'T' });
    const pictures = () => ui.all('img', ui.all('.ch-photo')).length;
    assert.deepEqual([pictures(), state().cached.k], [1, true]);
    ui.all('img', ui.all('.ch-photo'))[0].props.onError();
    ui.now();
    const lost = ui.all('.is-lost')[0];
    assert.deepEqual([pictures(), ui.words(lost)], [0, 'picture.pngchat.Messages.photoNotLoaded']);
    ui.press(lost);
    assert.equal(pictures(), 1, 'asked for again');
    // the top of a short copy is on the screen at once
    const top = { scrollTop: 0, scrollHeight: 100, clientHeight: 100 };
    const older = () => calls('chat.messages').filter(([, q]) => q?.before).length;
    ui.all('.ch-msgs')[0].props.onScroll({ currentTarget: top });
    await ui.later();
    assert.deepEqual([older(), state().notice], [0, '']);
    ui.press('chat.Messages.loadEarlierMessages');
    await ui.later();
    assert.equal(older(), 1, 'when it is pressed it is asked');
});

test('a person\'s photo that does not come leaves the initials, until there is another one', async (t) => {
    const { chat } = await chats(t, { k: 1 }, { also: ['shared/ui/bits.tsx', 'features/chat/parts.tsx'] });
    const [first, next] = ['/account/avatar/li.webp?v=1', '/account/avatar/li.webp?v=2'];
    let show;
    const Two = () => {
        const [photo, set] = React.useState(first);
        show = set;
        return h('div', null, h(chat.Avatar, { person: { initials: 'LN', photo } }), h(chat.Face, { id: 'li', initials: 'LN', photo, online: true }), h(chat.Avatar, { person: { initials: 'WW', photo: 'javascript:alert(1)' } }));
    };
    const ui = screen(t, () => h(Two));
    const look = () => { ui.now(); return [ui.all('img').map((el) => el.props.src), ui.words()]; };
    assert.deepEqual(look(), [[first, first], 'WW']);
    for (const el of ui.all('img')) el.props.onError();
    assert.deepEqual(look(), [[], 'LNLNWW']);
    show(next);
    assert.deepEqual(look(), [[next, next], 'WW'], 'a new photo');
});

test('started without the site: "Saved chats" opens them, nothing is asked; once the site is back it says who this is, and the page is asked for', async (t) => {
    const { w, ui, app, tell, sites } = await started(t, { 'auth.resume': { account: LI, offline: true }, 'auth.me': down, 'site.visit': down });
    ui.press('Saved chats');
    await ui.later();
    assert.deepEqual([ui.words(), w.shown.at(-1).props, w.shown.at(-1).shared.me.name, sites()], ['SCREEN chat', { me: 'li', admin: false, open: '' }, 'Li Na', []]);
    tell('net', { online: true }); // (its answer was about something else: the site does not say yet who this is)
    await ui.later();
    assert.deepEqual([app.session.get().unchecked, sites()], [true, []]);
    w.main['auth.me'] = LI;
    w.main['site.visit'] = { page: { page: 'chat', props: {}, shared: {} } };
    tell('net', { online: true });
    await ui.later();
    assert.deepEqual([app.session.get(), sites()], [{ kind: 'online', account: LI }, ['/chat']]);
});

test('started without the site and suspended meanwhile: the saved chats close as soon as the site says so', async (t) => {
    const { w, ui, app, tell } = await started(t, { 'auth.resume': { account: LI, offline: true }, 'auth.me': down });
    ui.press('Saved chats');
    await ui.later();
    w.main['auth.me'] = { ...LI, status: 'suspended' };
    tell('net', { online: true });
    await ui.later();
    assert.equal(app.session.get().kind, 'waiting');
    assert.doesNotMatch(ui.words(), /SCREEN/);
});

test('the app\'s own first screen knows whose it is (calls and announcements need it), also after someone else signed out', async (t) => {
    const boss = { ...LI, id: 'boss', name: 'Bo Ss', roles: ['admin'] };
    const { w, ui, tell } = await started(t, { 'auth.resume': { account: boss } });
    const now = () => { const p = w.shown.at(-1); return [p.page, p.shared.me?.id, p.shared.me?.active]; };
    assert.deepEqual(now(), ['desk-team', 'boss', true]);
    tell('signed-out', {});
    ui.now();
    assert.equal(ui.words(), 'SIGN IN');
    void w.signIn({ ...boss, id: 'wu', name: 'Wu' });
    await ui.later();
    assert.deepEqual(now(), ['desk-team', 'wu', true]);
});

test('the rail shows how many messages wait also when they were counted before it was drawn (the app\'s own screens come with no count)', async (t) => {
    const { app, ui, w, tell, items } = await rail(t);
    assert.equal(items()[0], 'Messages');
    w.call = async (channel) => (channel === 'app.info' ? { online: true, unread: 5 } : null);
    const next = drawn(t, app, 'ShellFrame', {}); // the window is opened again, say
    await next.later();
    const first = () => next.words(next.all('.n-badge')[0]);
    assert.equal(first(), '5');
    tell('unread', { total: 2 });
    next.now();
    assert.equal(first(), '2');
    assert.ok(ui);
});

test('the copy of the chats does not say who is online or writing: that is not known without the site', async (t) => {
    let away = false;
    const person = { id: 'li', name: 'Li', photo: '', online: true };
    const { h } = handlers(t, () => { if (away) throw new ApiError(0, 'network'); return { conversations: [conv('c1', 1, { online: true, lastSeen: at(0), typing: ['li'], members: [person] })] }; });
    const now = (await h['chat.list']()).conversations[0];
    assert.deepEqual([now.online, now.typing, now.members], [true, ['li'], [person]]);
    away = true;
    const kept = (await h['chat.list']()).conversations[0];
    assert.deepEqual([kept.online, kept.typing, kept.members, kept.lastSeen, kept.title], [undefined, [], [{ id: 'li', name: 'Li', photo: '' }], at(0), now.title]);
});

test('"what is shown may be old" goes as soon as the site is back, not with the next check minutes later', async (t) => {
    const w = win(t, { globals: { fetch: async () => { throw new TypeError('Failed to fetch'); } } });
    const api = await load('shared/lib/api.ts');
    for (let i = 0; i < 3; i++) await assert.rejects(api.getJson('/chat/api/calls'));
    w.tell('net', { online: false });
    assert.equal(api.misses.get(), 3);
    w.tell('net', { online: true });
    assert.equal(api.misses.get(), 0);
});

test('one banner says that the site is away, also when it answers with nothing but errors', async (t) => {
    const { app, ui, tell } = await rail(t);
    const banner = () => ui.now().all('.dk-offline-note').map((x) => ui.words(x).slice(0, 29));
    assert.deepEqual(banner(), []);
    app.misses.set(3);
    assert.deepEqual(banner(), ['The website cannot be reached']);
    tell('net', { online: false });
    assert.equal(banner().length, 1);
    tell('net', { online: true });
    app.misses.set(0);
    assert.deepEqual(banner(), []);
});

// ---------- several files at once, and lost messages that go again (as in the phone app)

const pic = (name, size = 5) => ({ path: `C:\\${name}`, name, size, type: 'image/png' });

test('chat: several files wait together, at most 9; each goes as its own message, in order, the words with the last', async (t) => {
    const { chat, site, state } = await chats(t, { k: 5 });
    await chat.openConv('k');
    chat.addFiles('k', [pic('a.png'), pic('b.png')]);
    chat.addFiles('k', Array.from({ length: 9 }, (_, i) => pic(`${i}.png`)));
    assert.equal(chat.filesOf(state().drafts.k).length, 9);
    assert.match(state().notice, /atMostFiles/);
    for (let i = 8; i > 2; i--) chat.removeFile('k', i);
    assert.deepEqual(chat.filesOf(state().drafts.k).map((f) => f.name), ['a.png', 'b.png', '0.png']);
    const went = [];
    let going = 0;
    let seq = 5;
    site.more['chat.sendData'] = async (id, cid, o) => {
        going += 1;
        assert.equal(going, 1, 'one after another');
        await wait(5);
        going -= 1;
        went.push([o.name, o.text || '', o.replyTo ?? null]);
        // the second gets no answer: the third goes all the same
        if (o.name === 'b.png') throw down;
        seq += 1;
        return { message: { seq, from: 'me', at: at(seq) } };
    };
    await chat.sendFiles('k', 'look', chat.filesOf(state().drafts.k), [], [], { seq: 3 });
    assert.deepEqual(went, [['a.png', '', 3], ['b.png', '', null], ['0.png', 'look', null]]);
    assert.deepEqual(state().pending.map((p) => [p.file.name, p.failed, p.unsure]), [['b.png', true, true]]);
});

test('chat: a message the connection lost goes again by itself when it is back, as the same message; a refused one waits', async (t) => {
    const { chat, site, state, tell } = await chats(t, { k: 5 });
    await chat.openConv('k');
    const tried = [];
    let answer = () => { throw down; };
    site.more['chat.send'] = (id, text, cid) => { tried.push([text, cid]); return answer(text); };
    void chat.send('k', 'one', null);
    void chat.send('k', 'two', null);
    await wait(5);
    assert.deepEqual(state().pending.map((p) => [p.text, p.failed]), [['one', true], ['two', true]]);
    const cids = state().pending.map((p) => p.cid);
    // still away: the first try ends the round, and each stays where it was
    tell('live-state', true);
    await wait(5);
    assert.deepEqual([tried.length, state().pending.map((p) => p.cid)], [3, cids]);
    let seq = 5;
    answer = (text) => { if (text === 'two') throw { status: 400, code: 'too-long', message: 'no', zh: '不行', en: 'no' }; seq += 1; return { message: { seq, from: 'me', text, at: at(seq) } }; };
    tell('live-state', true);
    await wait(10);
    assert.deepEqual(tried.slice(3), [['one', cids[0]], ['two', cids[1]]]);
    assert.deepEqual(state().pending.map((p) => [p.text, p.failed, Boolean(p.unsure)]), [['two', true, false]]);
    tell('live-state', true);
    await wait(5);
    assert.equal(tried.length, 5, 'what the site refused is not sent again by itself');
});
