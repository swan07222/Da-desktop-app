'use strict';

// The window's fixes after the review of 2026-12-24: the microphone against the mute button, moving between calls, links in
// Chinese text, chats opened at an old message or that did not load, drafts kept for the next start, picked files, a task's
// panel, a team's day, offline shots. The real modules bundled for Node; only the bridge, the words and pop-ups are stand-ins.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');
const { PAGE_TIMERS } = require('./window-kit');
const React = require('react');

const SRC = path.join(__dirname, '..', 'frontend', 'src');
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const STUBS = {
    'shared/i18n/i18n.ts': 'export const getLang = () => "en"; export const t = (k, v) => v ? k + " " + JSON.stringify(v) : k; export const setLang = () => {}; export const loadLocale = async () => {};',
    'shared/lib/bridge.ts': `export const call = (...a) => globalThis.__fix?.call(...a) ?? Promise.resolve(); export const pathOf = () => '';
        export const on = (e, f) => { globalThis.__fix.events[e] = f; return () => {}; }; export const isUnknownChannel = () => false;`,
    'shared/lib/api.ts': `export class ApiError extends Error {} export const getJson = (...a) => globalThis.__fix.getJson(...a);
        export const post = (...a) => globalThis.__fix.post(...a); export const postJson = post;`,
    'shared/ui/overlay.tsx': `export const confirm = (...a) => globalThis.__fix.confirm(...a); export const toast = (x) => { globalThis.__fix.said.push(x); };
        toast.error = (x) => { globalThis.__fix.said.push(x); }; export const Modal = null; export const Dialog = null; export const Menu = null; export const MarkImage = null;`,
    'shared/lib/live.ts': `export const usePicture = () => ({ gone: false, lost() {}, again() {} }); export const liveSend = () => true; export const useConnected = () => true; export const useReconnect = () => {}; export const usePoll = () => {};
        export const useLive = () => {}; export const useLiveSoon = (type, f) => { globalThis.__fix.live = f; }; export const isHidden = () => false; export const onShown = () => () => {};`,
    'features/studio/StudioButtons.tsx': 'export const showError = (e) => { globalThis.__fix.said.push(e.message); }; export const NextStep = null; export const OnThisPc = null; export const StudioButton = null;',
    'app/router.ts': 'export const chatIdOf = () => null; export const chatPath = (id) => `/chat/c/${id}`; export const go = () => {}; export const wasQuiet = () => false; export const openOutside = () => {};'
};

/** more: stand-ins of this test only */
async function load(entry, more = {}) {
    const stubs = { ...STUBS, ...more };
    const out = await esbuild.build({
        entryPoints: [path.join(SRC, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', jsx: 'automatic',
        define: { 'import.meta.env': '{"DEV":false}' }, external: ['react', 'react-dom', 'react/jsx-runtime', 'livekit-client'], loader: { '.css': 'empty' },
        plugins: [{ name: 'stand-ins', setup(b) {
            b.onLoad({ filter: /\.tsx?$/ }, (a) => {
                const rel = path.relative(SRC, a.path).split(path.sep).join('/');
                return rel in stubs && rel !== entry ? { contents: stubs[rel], loader: 'js' } : undefined;
            });
        } }]
    });
    const mod = { exports: {} };
    // biome-ignore lint/security/noGlobalEval: the bundle just built from the window's own sources
    new Function('module', 'exports', 'require', PAGE_TIMERS + out.outputFiles[0].text)(mod, mod.exports, require);
    return mod.exports;
}

/** A window for one test: its session storage, page events, and what the main process and the site answer */
function win(t, o = {}) {
    const keys = ['sessionStorage', 'localStorage', 'window', 'document', 'location', '__fix'];
    const had = keys.map((k) => Object.getOwnPropertyDescriptor(globalThis, k));
    const kept = new Map();
    const store = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, String(v)); }, removeItem: (k) => { kept.delete(k); } };
    const heard = {};
    const target = { addEventListener: (e, f) => { heard[e] = f; }, removeEventListener() {}, dispatchEvent() {} };
    const fix = { call: async () => null, getJson: async () => ({}), post: async () => ({}), confirm: async () => true, events: {}, said: [], ...o };
    const values = {
        sessionStorage: store, localStorage: store, window: target, location: { pathname: '/chat', search: '' }, __fix: fix,
        document: { ...target, hidden: false, getElementById: () => null, createElement: () => ({ remove() {}, querySelectorAll: () => [] }), body: { appendChild() {} } }
    };
    for (const k of keys) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: values[k] });
    t.after(() => keys.forEach((k, i) => { if (had[i]) Object.defineProperty(globalThis, k, had[i]); else delete globalThis[k]; }));
    return { fix, heard, kept };
}

// ---------- calls

async function callHarness(t, answer = {}) {
    const { fix, kept } = win(t);
    const log = [];
    const rooms = [];
    const view = (id) => ({ id, conversationId: `conv-${id}`, me: 'joined', people: [] });
    const known = [];
    fix.getJson = async (url) => (url === '/chat/api/calls' ? { enabled: true, calls: known } : { messages: [] });
    fix.post = async (url) => {
        log.push(url);
        const id = /\/c\/(\w+)\/call$/.exec(url)?.[1] || /\/calls\/(\w+)\/join$/.exec(url)?.[1];
        if (!id) return {};
        if (answer[id]) throw answer[id];
        known.push(view(id));
        return { call: view(id), url: 'u', token: 't' };
    };
    const { createCallStore } = await load('features/calls/callStore.ts');
    const store = createCallStore(async () => {
        const r = { mic: false, micCalls: [], open: false };
        r.room = {
            on() {}, connect: () => new Promise((ok) => { r.go = () => { r.open = true; ok(); }; }), disconnect: async () => { r.open = false; r.mic = false; log.push('disconnect'); },
            canPlaybackAudio: true, remoteParticipants: new Map(),
            localParticipant: { identity: 'me', setMicrophoneEnabled: async (v) => { r.micCalls.push(v); await r.slow; r.mic = v; if (v) log.push(`mic ${rooms.filter((x) => x.mic).length}`); } }
        };
        rooms.push(r);
        return { events: new Proxy({}, { get: (_, k) => String(k) }), room: r.room };
    });
    const start = async (id) => { const p = store.start(id); await wait(); rooms.at(-1).go(); await p; };
    return { store, rooms, log, start, kept, fix };
}

for (const press of ['toggleMute', 'toggleDeafen']) {
    test(`calls: ${press} while connecting leaves the microphone off`, async (t) => {
        const { store, rooms } = await callHarness(t);
        const p = store.start('a');
        await wait();
        await store[press]();
        assert.equal(store.get().active.muted, true);
        rooms[0].go();
        await p;
        assert.deepEqual([store.get().active.muted, store.get().active.connecting, rooms[0].mic], [true, false, false]);
        await store.toggleMute();
        assert.deepEqual([store.get().active.muted, rooms[0].mic], [false, true]);
    });
}

test('calls: mute pressed while the microphone is being turned on turns it off again', async (t) => {
    const { store, rooms } = await callHarness(t);
    const p = store.start('a');
    await wait();
    const slow = Promise.withResolvers();
    rooms[0].slow = slow.promise;
    rooms[0].go();
    await wait();
    assert.deepEqual(rooms[0].micCalls, [true]);
    await store.toggleMute();
    slow.resolve();
    await p;
    assert.deepEqual([store.get().active.muted, rooms[0].mic, rooms[0].micCalls], [true, false, [true, false]]);
});

test('calls: muted stays muted when the call is joined again after a reload', async (t) => {
    const { store, rooms, start } = await callHarness(t);
    await start('a');
    await store.toggleMute();
    const { createCallStore } = await load('features/calls/callStore.ts');
    const mic = [];
    const again = createCallStore(async () => ({ events: {}, room: { ...rooms[0].room, connect: async () => {}, localParticipant: { setMicrophoneEnabled: async (v) => { mic.push(v); } } } }));
    await again.resume();
    assert.deepEqual([again.get().active.muted, mic], [true, []]);
});

test('calls: a call that is refused leaves the current one alone; one that goes through ends it before its microphone comes on', async (t) => {
    const { store, rooms, log, start } = await callHarness(t, { b: new Error('busy') });
    await start('a');
    await assert.rejects(store.start('b'), /busy/);
    assert.deepEqual([store.get().active.id, rooms[0].open, rooms[0].mic], ['a', true, true]);
    log.length = 0;
    await start('c');
    assert.deepEqual([store.get().active.id, rooms[0].mic, rooms[1].mic], ['c', false, true]);
    assert.deepEqual(log.filter((x) => !x.includes('/leave')), ['/chat/api/c/c/call', 'disconnect', 'mic 1']);
});

test('calls: calling while in a call is asked first', async (t) => {
    const { fix } = win(t);
    fix.getJson = async () => ({ enabled: true, calls: [] });
    let asked = 0;
    fix.confirm = async () => { asked += 1; return false; };
    const { okToSwitch } = await load('features/calls/switchCall.ts');
    assert.equal(await okToSwitch(), true);
    assert.equal(asked, 0, 'no call: nothing to ask');
    // both buttons that call go through it
    for (const f of ['features/calls/CallLayer.tsx', 'features/team/TeamNowPage.tsx']) assert.match(fs.readFileSync(path.join(SRC, f), 'utf8'), /if \(!\(await okToSwitch\(\)\)\) return;/, f);
});

// ---------- links

test('links: they end at Chinese punctuation and before the sentence\'s own, brackets in the address stay', async () => {
    const { splitLinks } = await load('shared/lib/links.ts');
    const links = (s) => { const p = splitLinks(s); assert.equal(p.join(''), s, 'nothing lost'); return p.filter((_, i) => i % 2); };
    assert.deepEqual(links('看 https://example.com/a，然后重新上传。谢谢'), ['https://example.com/a']);
    assert.deepEqual(links('（https://example.com/a）和「http://b.cn/c?x=1&y=2」'), ['https://example.com/a', 'http://b.cn/c?x=1&y=2']);
    assert.deepEqual(links('see https://example.com/a. Or (https://example.com/b), ok?'), ['https://example.com/a', 'https://example.com/b']);
    assert.deepEqual(links('https://en.wikipedia.org/wiki/Blender_(software) (https://x.org/a_(b))'), ['https://en.wikipedia.org/wiki/Blender_(software)', 'https://x.org/a_(b)']);
    assert.deepEqual(links('https://a.b/c/?q=[1] https://中文.com/路径 https://'), ['https://a.b/c/?q=[1]', 'https://中文.com/路径']);
    assert.deepEqual(links('no link, javascript:alert(1)'), []);
    for (const f of ['features/chat/Messages.tsx', 'features/calls/MeetingScreen.tsx']) assert.match(fs.readFileSync(path.join(SRC, f), 'utf8'), /splitLinks\(text\)/, f);
});

// ---------- chat

/** A chat of n messages on the site, answered as the site does: 60 a page, 500 after one */
async function chatHarness(t, n = 1000) {
    const w = win(t);
    const all = Array.from({ length: n }, (_, i) => ({ seq: i + 1, from: 'you', text: `m${i + 1}` }));
    const conv = () => ({ id: 'k', seq: all.length, typing: [], unread: 0, type: 'direct' });
    const site = { all, conv, drafts: {}, saved: [], fail: null, asked: [] };
    w.fix.call = async (channel, id, q, ...rest) => {
        site.asked.push([channel, id, q, ...rest]);
        if (channel === 'chat.list') return { conversations: [conv()] };
        if (channel === 'chat.drafts') return site.drafts;
        if (channel === 'chat.saveDraft') { site.saved.push([id, q]); return true; }
        if (channel === 'chat.send') { if (site.fail) throw site.fail; all.push({ seq: all.length + 1, from: 'me', text: q }); return { message: all.at(-1) }; }
        if (channel !== 'chat.messages') return site.other ? site.other(channel, id, q, ...rest) : null;
        if (site.fail) throw site.fail;
        const messages = q?.after ? all.filter((m) => m.seq > q.after).slice(0, 500) : (q?.before ? all.filter((m) => m.seq < q.before) : all).slice(-60);
        return { conversation: conv(), messages, hasMore: !q?.after && messages[0]?.seq > 1 };
    };
    const chat = await load('features/chat/store.ts');
    chat.start('me');
    chat.hookDrafts();
    await chat.loadList();
    const seqs = () => (chat.chatState().msgs.k || []).map((m) => m.seq);
    const whole = () => { const s = seqs(); assert.deepEqual(s, s.map((_, i) => s[0] + i), 'no message missing between'); return [s[0], s.at(-1)]; };
    const push = (m) => { all.push(m); w.fix.events['chat-messages']({ id: 'k', messages: [m], after: m.seq - 1 }); };
    return { ...w, chat, site, whole, seqs, push };
}

test('chat: opened at an old message, news never joins past a hole, and the newest can be reached both ways', async (t) => {
    const { chat, whole, push } = await chatHarness(t);
    await chat.openConv('k', 200);
    assert.equal(chat.chatState().behind.k, true);
    const at = whole();
    push({ seq: 1001, from: 'you', text: 'new' });
    await chat.poll();
    assert.deepEqual(whole(), at);
    await chat.loadNewer('k');
    assert.deepEqual([whole()[1], chat.chatState().behind.k], [1001, false]);
    push({ seq: 1002, from: 'you', text: 'newer' });
    assert.equal(whole()[1], 1002);
    await chat.openConv('k', 100);
    await chat.openConv('k');
    assert.deepEqual([whole()[1], chat.chatState().behind.k], [1002, false]);
});

test('chat: a message written under an old one shows the newest, with it at the end', async (t) => {
    const { chat, whole } = await chatHarness(t);
    await chat.openConv('k', 200);
    chat.send('k', 'mine', null);
    await wait(20);
    assert.deepEqual([whole()[1], chat.chatState().behind.k, chat.chatState().pending.length], [1001, false, 0]);
});

test('chat: messages missed while others wrote are asked for, not skipped', async (t) => {
    const { chat, whole, site, fix } = await chatHarness(t, 50);
    await chat.openConv('k');
    for (let i = 0; i < 3; i++) site.all.push({ seq: 51 + i, from: 'you', text: 'x' });
    chat.send('k', 'mine', null);
    await wait(20);
    assert.deepEqual(whole(), [1, 54]);
    for (let i = 0; i < 5; i++) site.all.push({ seq: 55 + i, from: 'you', text: 'x' });
    fix.events['chat-messages']({ id: 'k', messages: [site.all.at(-1)], after: 58 });
    await wait(20);
    assert.deepEqual(whole(), [1, 59]);
});

test('chat: one that did not load says so, and loads by itself or on a press', async (t) => {
    const { chat, site, whole } = await chatHarness(t, 80);
    site.fail = { status: 500, message: 'x' };
    await chat.openConv('k');
    assert.equal(chat.chatState().failed.k.again, true);
    assert.equal(chat.chatState().msgs.k, undefined);
    const said = chat.chatState().failed.k;
    const again = chat.poll();
    await wait();
    await again;
    assert.deepEqual(chat.chatState().failed.k, said);
    site.fail = null;
    await chat.poll();
    assert.deepEqual([whole(), chat.chatState().failed.k, chat.chatState().more.k], [[21, 80], undefined, true]);
});

test('chat: a refused one is not asked for again by itself, only on a press', async (t) => {
    const { chat, site, whole } = await chatHarness(t, 80);
    site.fail = { status: 403, message: 'not allowed' };
    await chat.openConv('k');
    assert.deepEqual(chat.chatState().failed.k, { text: 'chat.store.youAreNotAllowedTo', again: false });
    site.fail = null;
    await chat.poll();
    assert.equal(chat.chatState().msgs.k, undefined);
    await chat.reopen('k');
    assert.deepEqual(whole(), [21, 80]);
});

test('chat: written before the messages loaded, the older ones come too', async (t) => {
    const { chat, site, whole } = await chatHarness(t, 80);
    site.fail = { status: 500 };
    await chat.openConv('k');
    site.fail = null;
    chat.send('k', 'mine', null);
    await wait(20);
    assert.deepEqual([whole(), chat.chatState().more.k], [[22, 81], true]);
});

test('drafts: kept for the next start, saved at once when the window is hidden, and never another account\'s', async (t) => {
    const { chat, site, heard, kept, fix } = await chatHarness(t, 5);
    await chat.openConv('k');
    chat.setDraft('k', { text: 'half a mess' });
    chat.setDraft('k', { text: 'half a message' });
    assert.deepEqual(site.saved, []);
    document.hidden = true;
    heard.visibilitychange();
    assert.deepEqual(site.saved, [['k', 'half a message']]);
    // typed, and signed out before it was saved: nothing goes to the next account
    chat.setDraft('k', { text: 'secret' });
    fix.events['signed-out']();
    chat.start('other');
    heard.pagehide();
    await chat.openConv('k');
    assert.equal(site.saved.length, 1);
    assert.equal(chat.chatState().drafts.k.text, '');
    // the app started again (a new session, the main process has the text), also when it answers after the chat is open
    kept.clear();
    const late = Promise.withResolvers();
    site.drafts = late.promise;
    const next = await load('features/chat/store.ts');
    next.start('me');
    await next.openConv('k');
    next.stageFile('k', { path: 'C:\\a.zip', name: 'a.zip', size: 1, type: 'application/zip' });
    late.resolve({ k: 'half a message' });
    await wait();
    assert.equal(next.chatState().drafts.k.text, 'half a message');
    next.setDraft('k', { text: '' });
    next.closeConv();
    await next.openConv('k');
    assert.equal(next.chatState().drafts.k.text, '');
});

test('drafts: they still work in this window when the main process cannot keep them', async (t) => {
    const { chat, fix, heard } = await chatHarness(t, 5);
    const was = fix.call;
    fix.call = (c, ...a) => (/raft/.test(c) ? Promise.reject(new Error('no')) : was(c, ...a));
    chat.setDraft('k', { text: 'words' });
    heard.pagehide();
    await wait();
    await chat.openConv('k');
    assert.equal(chat.chatState().drafts.k.text, 'words');
});

test('drafts: a message that did not go is kept as words until it goes', async (t) => {
    const { chat, site, heard } = await chatHarness(t, 5);
    const unsent = [];
    site.other = (channel, list) => { if (channel === 'chat.saveUnsent') unsent.push(list.map((m) => m.text)); return null; };
    await chat.openConv('k');
    site.fail = { status: 0, code: 'network' };
    chat.send('k', 'not sent', null);
    chat.setDraft('k', { text: 'next' });
    await wait();
    heard.pagehide();
    assert.deepEqual([site.saved.at(-1), unsent.at(-1)], [['k', 'next'], ['not sent']], 'as a message of its own, not in the box');
    assert.equal(chat.chatState().drafts.k.text, 'next');
    site.fail = null;
    chat.retry(chat.chatState().pending[0]);
    await wait(20);
    assert.deepEqual([unsent.at(-1), chat.chatState().drafts.k.text], [[], 'next']);
});

test('chat: a picked file waits with the words and the reply, and is tried again with the same cid', async (t) => {
    const { chat, site } = await chatHarness(t, 5);
    const picked = { path: 'C:\\shot.zip', name: 'shot.zip', size: 20, type: 'application/zip' };
    const sent = [];
    site.other = (channel, ...a) => {
        if (channel === 'chat.pickFile') return { files: [picked] };
        if (channel !== 'chat.sendData') return null;
        sent.push(a);
        if (sent.length === 1) throw { status: 0, code: 'network' };
        return { message: { seq: 6, from: 'me' } };
    };
    await chat.openConv('k');
    await chat.pickAttachment('k');
    assert.deepEqual(chat.chatState().drafts.k.file, picked);
    assert.equal(sent.length, 0, 'nothing goes until Send');
    chat.send('k', 'the shot', picked, [], undefined, [], { reply: { seq: 3 } });
    await wait();
    const p = chat.chatState().pending[0];
    assert.deepEqual([p.failed, p.file], [true, picked]);
    chat.retry(p);
    await wait(20);
    assert.deepEqual(sent[0], ['k', p.cid, { name: 'shot.zip', type: 'application/zip', text: 'the shot', shots: [], mentions: [], replyTo: 3, path: 'C:\\shot.zip' }]);
    assert.deepEqual(sent[1], sent[0]);
    assert.equal(chat.chatState().pending.length, 0);
});

// ---------- tasks, team, settings

/** React's hooks drawn by hand: state kept between draws, an effect run when what it depends on changed */
function hooks(t) {
    const slots = [];
    let at = 0;
    const slot = (make) => { const i = at++; if (!(i in slots)) slots[i] = make(); return i; };
    const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
    let after = [];
    t.mock.method(React, 'useState', (first) => { const i = slot(() => (typeof first === 'function' ? first() : first)); return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }]; });
    t.mock.method(React, 'useRef', (v) => slots[slot(() => ({ current: v }))]);
    t.mock.method(React, 'useCallback', (f) => slots[slot(() => f)]);
    t.mock.method(React, 'useEffect', (run, deps) => { const s = slots[slot(() => ({}))]; if (!same(s.deps, deps)) after.push(() => { s.end?.(); s.end = run(); s.deps = deps; }); });
    return (render) => { at = 0; after = []; const out = render(); for (const f of after) f(); return out; };
}

test('tasks: the panel is read again on a change and with the list, keeps what it shows meanwhile, and can be tried again', async (t) => {
    const { fix } = win(t);
    const draw = hooks(t);
    const { useTaskRow } = await load('features/tasks/useTaskRow.ts');
    let row = { id: 't1', state: 'todo', size: 5 };
    fix.getJson = async (url) => { if (!row) throw new Error('down'); return { ...row, url }; };
    let id = 't1';
    let list = [];
    const see = async () => { draw(() => useTaskRow('org', id, list)); await wait(); return draw(() => useTaskRow('org', id, list)); };
    assert.equal((await see()).r.state, 'todo');
    row = { ...row, state: 'fix' };
    await fix.live();
    assert.equal((await see()).r.state, 'fix', 'a live change');
    row = { ...row, state: 'review' };
    list = [];
    assert.equal(draw(() => useTaskRow('org', id, list)).r.state, 'fix', 'the old data while it loads');
    await wait();
    assert.equal((await see()).r.state, 'review', 'the list loaded again');
    row = null;
    await fix.live();
    const bad = await see();
    assert.deepEqual([bad.failed, bad.r.state], [true, 'review']);
    row = { id: 't1', state: 'approved', size: 5 };
    bad.retry();
    await wait();
    assert.deepEqual([(await see()).failed, (await see()).r.state], [false, 'approved']);
    id = 't2';
    assert.equal(draw(() => useTaskRow('org', id, list)).r, null, 'never another task\'s row');
});

test('team day: no other day\'s figures under a date, and a failure is not an empty day', async (t) => {
    const { fix } = win(t);
    const draw = hooks(t);
    const { useTeamDay } = await load('features/team/TeamDay.tsx');
    let fail = false;
    fix.call = async (_c, day) => { if (fail) throw new Error('down'); return { teams: [{ id: day, members: [] }] }; };
    let day = '2026-12-23';
    const see = () => draw(() => useTeamDay(day));
    see();
    await wait();
    assert.equal(see().teams[0].id, day);
    fail = true;
    day = '2026-12-22';
    assert.equal(see().teams, null);
    await wait();
    assert.deepEqual([see().teams, see().failed], [null, true]);
    fail = false;
    see().retry();
    see();
    await wait();
    assert.deepEqual([see().teams[0].id, see().failed], [day, false]);
});

/** The buttons of a component drawn once, by their words */
function buttons(node, out = {}) {
    if (Array.isArray(node)) { for (const x of node) buttons(x, out); return out; }
    if (!node || typeof node !== 'object') return out;
    if (node.type === 'button') out[[].concat(node.props.children).flat().filter((x) => typeof x === 'string').join('')] = node.props;
    buttons(node.props?.children, out);
    return out;
}

/** What moves now, as the test says */
const MOVING = { 'shared/lib/moving.ts': 'export const useAllMoving = () => globalThis.__fix.moving || {};' };
test('offline shots: what failed stays offered, and "asked" is written only once the upload started', async (t) => {
    const { fix } = win(t);
    const draw = hooks(t);
    const { LinkOffline } = await load('features/tasks/LinkOffline.tsx', MOVING);
    let bad = true;
    const calls = [];
    fix.call = async (channel, x) => {
        if (channel === 'studio.matchTasks') return { link: ['a', 'b'].map((p) => ({ package: p, taskId: p, code: p })), ask: [{ package: 'c', taskId: 'c', code: 'C', zip: 'c.zip' }] };
        calls.push(channel);
        if (bad && (x === 'b' || channel === 'work.fromStudio')) throw new Error('down');
        return channel === 'work.fromStudio' ? { id: 'up1' } : true;
    };
    const see = () => draw(() => LinkOffline({ org: 'o' }));
    see();
    await wait();
    buttons(see())['desk.tasks.linkOfflineBtn'].onClick();
    assert.equal(buttons(see())['desk.tasks.uploadPassedZip'].disabled, true, 'one at a time');
    await wait(5);
    assert.match(JSON.stringify(see()), /b → b/);
    assert.doesNotMatch(JSON.stringify(see()), /a → a/);
    calls.length = 0;
    buttons(see())['desk.tasks.uploadPassedZip'].onClick();
    await wait(5);
    assert.deepEqual(calls, ['work.fromStudio']);
    bad = false;
    buttons(see())['desk.tasks.uploadPassedZip'].onClick();
    await wait(5);
    assert.deepEqual(calls.slice(1), ['work.fromStudio', 'studio.askedUpload']);
    assert.equal(buttons(see())['desk.tasks.uploadPassedZip'], undefined);
});

test('finished shots that are not uploaded: one question for all of them, and none for one that is uploading', async (t) => {
    const { fix } = win(t);
    const draw = hooks(t);
    const { LinkOffline } = await load('features/tasks/LinkOffline.tsx', MOVING);
    const calls = [];
    fix.call = async (channel, x, y) => {
        if (channel === 'studio.matchTasks') return { link: [], ask: ['a', 'b', 'c'].map((p) => ({ package: p, taskId: `t-${p}`, code: p.toUpperCase(), zip: `${p}.zip` })) };
        calls.push([channel, y || x]);
        if (channel === 'work.fromStudio' && x === 't-b') throw new Error('down');
        return channel === 'work.fromStudio' ? { id: `up-${x}` } : true;
    };
    const see = () => draw(() => LinkOffline({ org: 'o' }));
    see();
    await wait();
    assert.match(JSON.stringify(see()), /askUploadMany/);
    buttons(see())['desk.tasks.uploadAllN {"n":3}'].onClick();
    await wait(10);
    assert.deepEqual(calls, [['work.fromStudio', 'a'], ['studio.askedUpload', 'a'], ['work.fromStudio', 'b'], ['work.fromStudio', 'c'], ['studio.askedUpload', 'c']]);
    assert.ok(buttons(see())['desk.tasks.uploadPassedZip'], 'the one that could not start stays, alone');
    calls.length = 0;
    buttons(see())['desk.tasks.notNow'].onClick();
    await wait(5);
    assert.deepEqual(calls, [['studio.askedUpload', 'b']]);
    assert.equal(see(), null);
    // started from its own row meanwhile
    const again = hooks(t);
    const look = () => again(() => LinkOffline({ org: 'o' }));
    look();
    await wait();
    fix.moving = { 't-a': { up: { id: 'u' } }, 't-b': { down: { id: 'd' } } };
    look();
    assert.match(JSON.stringify(look()), /B, C/);
    assert.doesNotMatch(JSON.stringify(look()), /A, B/);
});

test('download all: what was left out is said, with the shots and why', async () => {
    const { errorAnswer } = require('../backend/app/guard');
    const { errorOf } = require('../backend/net/response');
    const { leftOut } = await load('features/tasks/rowText.ts');
    // backend/handlers/work.js answers { ids, failed: [{ taskId, name, and why, as a refused call says it }] }
    const left = (name, status, error, own) => ({ taskId: `id-${name}`, name, ...errorAnswer(Object.assign(errorOf(status, { ok: false, error }), own)).error });
    const taken = 'Li Wei took this shot a minute ago';
    const text = leftOut([left('T1', 409, taken), left('T2', 403, '', { zh: '不可以', en: 'You may not' }), left('T3', 409, taken), left('T4', 404, ''), left('', 409, taken)]);
    assert.match(text, /T1, T3, id-: Li Wei took this shot a minute ago/, 'each reason once, with its shots');
    assert.match(text, /T2: You may not/);
    assert.match(text, /T4: .*no longer there/, 'no bare status');
    assert.doesNotMatch(text, /http-|undefined/);
    assert.match(leftOut(Array.from({ length: 7 }, (_, i) => left(`S${i}`, 409, taken))), /S4 …: Li Wei/, 'the first few by name');
    // the toast counts the ones that went
    assert.match(fs.readFileSync(path.join(SRC, 'features/tasks/TasksPage.tsx'), 'utf8'), /const n = some\.length - failed\.length/);
});

test('chat: an action the site refuses says why in its own words, a known code in ours, and never a bare code', async () => {
    const { errorAnswer } = require('../backend/app/guard');
    const { errorOf } = require('../backend/net/response');
    const { reason } = await load('features/chat/errors.ts');
    const say = (status, error) => reason(errorAnswer(errorOf(status, { ok: false, error })).error);
    assert.equal(say(403, 'Only the person who made this group can rename it'), 'Only the person who made this group can rename it');
    assert.equal(say(409, '只有创建者可以改名'), '只有创建者可以改名');
    assert.match(say(403, 'not allowed'), /youAreNotAllowedTo/);
    for (const [status, raw] of [[409, 'conflict'], [409, ''], [403, 'no-access'], [500, 'Internal Server Error here']]) assert.doesNotMatch(say(status, raw), /conflict|http-|no-access|Internal/, String(raw));
});
