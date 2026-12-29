'use strict';

// The window's plain rules (no screen needed): addresses (router, path``), words for errors, which pending chat messages are
// still "sending", which meeting rooms are listed, the call chat's merge, a foreign-language guess, the shared live feed of
// Tasks, and the word keys built from parts. The TypeScript is bundled for Node with esbuild (as scripts/build-renderer.js
// does for the window); each module's other imports are stand-ins, so only the module tested runs.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');
const { PAGE_TIMERS } = require('./window-kit');

test('tasks: bulk tabs first, history once on demand and no late results from a previous group', async () => {
    const { tabRequests } = await load('features/tasks/tabRequests.ts');
    const asked = [], shown = [];
    let finish;
    const requests = tabRequests('todo', () => true, async (k) => {
        asked.push(k);
        if (k === 'review') await new Promise((resolve) => { finish = resolve; });
        return k;
    }, (k) => shown.push(k));
    await requests.select('fix');
    assert.deepEqual(asked, ['fix']);
    const pending = requests.select('review');
    const warm = requests.warmHistory();
    assert.deepEqual(asked, ['fix', 'review']);
    requests.dispose();
    finish();
    await Promise.all([pending, warm]);
    assert.deepEqual(shown, ['fix']);
    assert.deepEqual(asked, ['fix', 'review']);
    const empty = tabRequests('fix', () => false, async (k) => k, (k) => shown.push(k));
    await empty.warmHistory();
    assert.deepEqual(shown, ['fix']);
    await empty.select('approved');
    assert.deepEqual(shown, ['fix', 'approved']);
    // the search index gets the finished ones too, also those the client accepted
    const later = [];
    await tabRequests('todo', (k) => k !== 'fix', async (k) => k, (k) => later.push(k)).warmHistory();
    assert.deepEqual(later, ['review', 'approved', 'final']);
});

const SRC = path.join(__dirname, '..', 'frontend', 'src');
const LOCALES = path.join(SRC, 'shared', 'i18n', 'locales');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');

test('Tasks and Review tabs move focus and activate the same tab, wrapping at both ends', async () => {
    const { tabKeys } = await load('shared/ui/tabKeys.ts');
    const actions = [];
    const tabs = [0, 1, 2].map((i) => ({
        focus: () => actions.push(['focus', i]),
        click: () => actions.push(['click', i])
    }));
    function press(i, key) {
        tabKeys({ currentTarget: { querySelectorAll: () => tabs }, target: tabs[i], key,
            preventDefault: () => actions.push(['prevent']) });
        return actions.splice(0);
    }
    for (const [i, key, to] of [[0, 'ArrowLeft', 2], [2, 'ArrowRight', 0], [1, 'Home', 0], [0, 'End', 2]]) {
        assert.deepEqual(press(i, key), [['prevent'], ['focus', to], ['click', to]]);
    }
    assert.deepEqual(press(1, 'Tab'), []);
});

test('chat: message actions fit beside wide replies and scroll when neither side has room', async () => {
    const { menuPosition } = await load('features/chat/messageMenu.ts');
    const panel = { top: 60, bottom: 490, left: 397, right: 946 };
    const outgoing = { top: 230, bottom: 258, left: 504, right: 532 };
    const short = menuPosition(panel, outgoing, 288, 152);
    assert.equal(short.left + outgoing.left, panel.left + 4);
    assert.equal(short.up, true);
    const tall = menuPosition(panel, outgoing, 288, 270);
    assert.equal(tall.up, false);
    assert.ok(tall.maxHeight + outgoing.bottom < panel.bottom);
    const last = menuPosition(panel, { top: 432, bottom: 460, left: 870, right: 898 }, 288, 270);
    assert.equal(last.up, true);
    assert.ok(last.maxHeight >= 270);
    assert.equal(last.left + 870 + 288, 898);
});

/** What a stand-in module hands out: a set value for some names, else something that can be called and read without failing */
const stand = new Map();
const dummy = new Proxy(function stub() {}, {
    get: (_t, k) => (k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : dummy),
    apply: () => dummy
});
globalThis.__windowStub = (rel, name) => {
    const own = stand.get(rel);
    return own && name in own ? own[name] : dummy;
};
let lang = 'en';
stand.set('shared/i18n/i18n.ts', { getLang: () => lang, t: (k, vars) => (vars ? `${k} ${JSON.stringify(vars)}` : k) });

/** The names a module exports (its values; types are gone once built) */
function exportsOf(file) {
    const text = fs.readFileSync(file, 'utf8');
    const names = new Set();
    for (const m of text.matchAll(/^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
    for (const m of text.matchAll(/^export\s*\{([^}]*)\}/gm)) {
        for (const part of m[1].split(',')) {
            const name = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/).pop();
            if (name && !/^type\s/.test(part.trim())) names.add(name);
        }
    }
    return [...names];
}

function resolveFile(from, spec) {
    const base = path.resolve(path.dirname(from), spec);
    for (const f of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
        if (fs.existsSync(f) && fs.statSync(f).isFile()) return f;
    }
    return null;
}

/** One window module for Node: `real` (paths under frontend/src) are bundled as they are, every other import is a stand-in */
async function load(entry, real = []) {
    const keep = new Set([entry, ...real].map((p) => path.join(SRC, p)));
    const out = await esbuild.build({
        entryPoints: [path.join(SRC, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node18', logLevel: 'silent',
        define: { 'import.meta.env': '{"DEV":false,"MODE":"test"}' },
        external: ['react', 'react-dom', 'livekit-client'],
        plugins: [{
            name: 'stand-ins',
            setup(b) {
                b.onResolve({ filter: /^\./ }, (args) => {
                    const file = resolveFile(args.importer, args.path);
                    if (!file || keep.has(file)) return undefined;
                    if (/\.(css|json)$/.test(file)) return { path: file, namespace: 'empty' };
                    return { path: file, namespace: 'stand-in' };
                });
                b.onLoad({ filter: /.*/, namespace: 'empty' }, () => ({ contents: 'export default {}', loader: 'js' }));
                b.onLoad({ filter: /.*/, namespace: 'stand-in' }, (args) => {
                    const rel = path.relative(SRC, args.path).split(path.sep).join('/');
                    const lines = exportsOf(args.path).map((n) => `export const ${n} = globalThis.__windowStub(${JSON.stringify(rel)}, ${JSON.stringify(n)});`);
                    return { contents: lines.join('\n') || 'export {}', loader: 'js' };
                });
            }
        }]
    });
    const mod = { exports: {} };
    // biome-ignore lint/security/noGlobalEval: the bundle just built from the window's own sources
    new Function('module', 'exports', 'require', PAGE_TIMERS + out.outputFiles[0].text)(mod, mod.exports, require);
    return mod.exports;
}

test('router: the chat page\'s addresses, the app\'s own pages, and which pages are drawn in the rail', async () => {
    // the window's address when the module starts (the router keeps the one shown)
    globalThis.location ??= new URL('app://m3d/chat');
    const r = await load('app/router.ts');
    const work = (path) => r.workPagePath(new URL('app://m3d' + path));
    assert.equal(work('/g/work'), '/g/work?deskList=1');
    assert.equal(work('/g/work/fix?production=p'), '/g/work/fix?production=p&deskList=1');
    assert.equal(work('/g/work/review?page=2'), '/g/work/review?page=2&deskList=1');
    for (const href of ['/g/work?open=id', '/g/work?page=all', '/g/work/approved', '/chat', '/g/work/tasks/42']) {
        assert.equal(work(href), href);
    }
    assert.equal(r.chatIdOf('/chat'), '');
    assert.equal(r.chatIdOf('/chat/c/dm:alice:bob'), 'dm:alice:bob');
    assert.equal(r.chatIdOf('/chat/c/a%2Fb'), null, 'an encoded slash is not an id');
    assert.equal(r.chatIdOf('/meet'), null);
    assert.equal(r.chatPath('dm:alice:bob'), '/chat/c/dm:alice:bob', 'the id as it is (the app\'s addresses take : as it is)');
    assert.equal(r.chatPath('a/b'), '/chat', 'an id an address cannot hold: the list');
    assert.equal(r.chatPath(''), '/chat');
    for (const p of ['/chat', '/chat/c/g_1', '/meet', '/meet/abc-defg-hij', '/acme/work', ...['fix', 'review', 'approved', 'final'].map((k) => `/acme/work/${k}`), '/desk/studio', '/desk/review']) assert.ok(r.isAppPage(p), p);
    for (const p of ['/acme/work/tasks/1/download', '/acme/settings', '/chat/c/../x', '/x/work/other', '/a b/work']) assert.ok(!r.isAppPage(p), p);
    assert.equal(r.wantsRail('confirm-password', { active: true }, true), false);
    assert.equal(r.wantsRail('error', null, true), false, 'an error page for nobody signed in: no rail');
    assert.equal(r.wantsRail('error', { active: true }, false), true);
    assert.equal(r.wantsRail('chat', null, false), true);
    assert.equal(r.wantsRail('desk-studio', null, false), false, 'signed out and offline: Studio alone');
    assert.equal(r.wantsRail('desk-studio', null, true), true);
});

test('path``: each value is one part of the address; pictureUrl lets only pictures through', async () => {
    const { path: p, pictureUrl } = await load('shared/lib/path.ts');
    assert.equal(p`/chat/api/c/${'a/b?c#d'}/messages/${7}`, '/chat/api/c/a%2Fb%3Fc%23d/messages/7');
    assert.equal(p`/chat/c/${'dm:a@b'}`, '/chat/c/dm:a@b');
    for (const good of ['/avatar/u1.png?v=2', 'https://s.test/a.png', 'data:image/png;base64,iVBORw0=']) assert.equal(pictureUrl(good), good);
    for (const bad of ['javascript:alert(1)', 'data:text/html;base64,PGI+', 'data:image/svg+xml;base64,PHN2Zz4=', '//else.test/a.png', 'file:///c:/a.png', '', null, undefined]) assert.equal(pictureUrl(bad), '');
});

test('errorText: words for a person, never a bare code or status', async () => {
    const { errorText } = await load('shared/lib/errorText.ts', ['shared/i18n/words.ts', 'shared/i18n/words.zh.ts', 'shared/i18n/words.en.ts']);
    lang = 'en';
    const all = new Set();
    for (const e of [{ status: 0 }, { status: 401 }, { status: 403 }, { code: 'no-access' }, { status: 404 }, { status: 409 }, { status: 429 }, { status: 502 }, {}, null, new TypeError('Failed to fetch')]) {
        const text = errorText(e);
        assert.ok(text && !/^(no-access|\d+)$/.test(text), JSON.stringify(e));
        all.add(text);
    }
    assert.ok(all.size >= 7, 'different words for the different cases');
    assert.equal(errorText({ status: 500, zh: '中', en: 'The server said so' }), 'The server said so', 'the main process\'s own words first');
    lang = 'zh';
    assert.match(errorText({ status: 404 }), /[\u4e00-\u9fff]/);
    lang = 'en';
});

test('chat: a pending message is shown once, as the message the site sent back', async () => {
    const { unconfirmed } = await load('features/chat/unsent.ts');
    const pend = (cid, text, after = 10) => ({ cid, text, after, conv: 'c1', key: 1, at: '', file: null, shots: [], progress: 0, failed: false });
    const msg = (seq, text, from = 'me', clientId) => ({ seq, text, from, clientId, file: null });
    const a = pend('k1', 'hi');
    const b = pend('k2', 'hi');
    assert.deepEqual(unconfirmed([a, b], [msg(11, 'hi')], 'me', 'c1'), [b], 'the same words twice: one message stands for one of them');
    assert.deepEqual(unconfirmed([a, b], [msg(11, 'hi'), msg(12, 'hi')], 'me', 'c1'), []);
    assert.deepEqual(unconfirmed([a], [msg(9, 'hi')], 'me', 'c1'), [a], 'an older message with the same words is not it');
    assert.deepEqual(unconfirmed([a], [msg(11, 'hi', 'you')], 'me', 'c1'), [a], 'someone else\'s message is not it');
    assert.deepEqual(unconfirmed([a, b], [msg(11, 'hi', 'me', 'k2')], 'me', 'c1'), [a], 'the cid sent back matches exactly');
    assert.deepEqual(unconfirmed([pend('k3', 'x')], [], 'me', 'c2'), [], 'another conversation\'s are not listed');
});

test('call chat: two lists as one, each message once, in order', async () => {
    const { mergeChat, unreadChat } = await load('features/calls/callRules.ts');
    const m = (n, by = 'u1') => ({ n, by: { id: by, name: '', initials: '', photo: '' }, text: String(n), at: '' });
    assert.deepEqual(mergeChat([m(1), m(3)], [m(2), m(3)]).map((x) => x.n), [1, 2, 3]);
    assert.equal(unreadChat([m(1), m(2, 'me'), m(3)], 1, 'me'), 1);
});

test('meetings: my rooms always listed, others\' only before they were held or while people are in them', async () => {
    const { shown, roomState, codeOf, pickedFirst } = await load('features/calls/rooms.ts');
    const held = [{ id: 'h', startedAt: '2026-12-01T01:00:00Z', endedAt: '2026-12-01T02:00:00Z', minutes: 60, people: 2, notes: 0 }];
    assert.equal(shown({ mine: true, live: null, history: held }), true, 'my reusable room after its meeting: still mine to use');
    assert.equal(shown({ mine: false, live: null, history: held }), false, 'someone else\'s ended meeting');
    assert.equal(shown({ mine: false, live: null, history: [] }), true, 'not held yet');
    assert.equal(shown({ mine: false, live: { people: 0, locked: false }, history: held }), false, 'open but empty');
    assert.equal(shown({ mine: false, live: { people: 2, locked: false }, history: held }), true);
    assert.deepEqual(roomState({ live: null, history: held }), { kind: 'closed', endedAt: held[0].endedAt });
    assert.deepEqual(roomState({ live: null, history: [] }), { kind: 'never' });
    assert.equal(codeOf('https://x.example/meet/ABC-DEFG-HIJ'), 'abc-defg-hij');
    assert.equal(codeOf('abc defg hij'), 'abc-defg-hij');
    assert.equal(codeOf('abc'), '');
    const people = [{ id: 'a', name: 'Ann' }, { id: 'b', name: 'Bob' }, { id: 'c', name: 'Cid' }];
    assert.deepEqual(pickedFirst(people, ['c'], 'bo').map((p) => p.id), ['c', 'b']);
});

test('translate: only a message in another language is offered', async () => {
    const { isForeign, lru } = await load('features/chat/foreign.ts');
    assert.equal(isForeign('今天的镜头做完了', 'en'), true);
    assert.equal(isForeign('done with the shot', 'en'), false);
    assert.equal(isForeign('The shot is finished, please review it', 'zh'), true);
    assert.equal(isForeign('看一下 SH010_v2.zip', 'zh'), false, 'file names and codes are not words');
    assert.equal(isForeign('好的 ok', 'zh'), false);
    const c = lru(2);
    c.set('a', 1); c.set('b', 2); c.get('a'); c.set('c', 3);
    assert.equal(c.get('b'), undefined, 'the least used goes first');
    assert.equal(c.get('a'), 1);
    assert.equal(c.size, 2);
});

test('tasks: one live.json feed for every section, its stamp moving on only when all took the change', async () => {
    const { createFeeds } = await load('features/tasks/liveFeed.ts');
    const asked = [];
    let answer = { v: 's1' };
    const feeds = createFeeds(async (url) => { asked.push(url); return answer; });
    const takes = [];
    const one = { current: (d) => { takes.push(['one', d.v]); return true; } };
    let twoDone = false;
    const two = { current: (d) => { takes.push(['two', d.v]); return twoDone; } };
    const offOne = feeds.join('acme', '', one);
    feeds.join('acme', '', two);
    await Promise.all([feeds.poll('acme', ''), feeds.poll('acme', '')]);
    assert.equal(asked.length, 1, 'two sections asking at once: one request');
    assert.deepEqual(takes, [['one', 's1'], ['two', 's1']]);
    assert.equal(feeds.peek('acme', '').stamp, '', 'a section left rows for later: the stamp waits');
    twoDone = true;
    await feeds.poll('acme', '');
    assert.equal(feeds.peek('acme', '').stamp, 's1');
    answer = { v: 's2' };
    await feeds.poll('acme', '');
    assert.match(asked[2], /^\/acme\/work\/live\.json\?v=s1&production=$/);
    feeds.reset('acme', '');
    assert.equal(feeds.peek('acme', '').stamp, '', 'new rows: the shots are asked for in full again');
    offOne();
    assert.equal(feeds.peek('acme', '').takers, 1);
});

test('word keys built from parts are there in English and in Chinese', () => {
    const words = (l) => JSON.parse(fs.readFileSync(path.join(LOCALES, `${l}.json`), 'utf8'));
    const find = (tree, key) => key.split('.').reduce((at, part) => (at && typeof at === 'object' ? at[part] : undefined), tree);
    const listOf = (rel, re) => {
        const m = re.exec(read(rel));
        assert.ok(m, `${rel}: ${re}`);
        return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
    };
    const keys = [];
    // calls.error.<errorKey(message)> and the store's own error words
    const errorKeys = listOf('features/calls/callErrors.ts', /const errorKey = \(m: string\) => \(\[([^\]]*)\]/).map((x) => x.replace(/ /g, '-'));
    const storeErrors = [...read('features/calls/callStore.ts').matchAll(/error: '([a-z-]+)'/g)].map((x) => x[1]);
    for (const k of new Set([...errorKeys, 'failed', ...storeErrors])) keys.push(`calls.error.${k}`);
    for (const k of listOf('features/chat/ChatList.tsx', /const ORDER: Section\[\] = \[([^\]]*)\]/)) keys.push(`chat.ChatList.section.${k}`);
    for (const k of listOf('features/notices/Bell.tsx', /const FILTER_KEYS = \[([^\]]*)\]/)) keys.push(`ui.Bell.filter.${k}`);
    assert.ok(keys.length > 25, `only ${keys.length} keys: the lists were not found`);
    for (const l of ['en', 'zh']) {
        const tree = words(l);
        assert.deepEqual(keys.filter((k) => typeof find(tree, k) !== 'string'), [], `missing in ${l}`);
    }
});

async function chatHarness(t, call, getJson, post = () => dummy) {
    const events = {};
    stand.set('shared/lib/bridge.ts', { call, pathOf: () => '', on: (event, fn) => {
        events[event] = fn;
        return () => { delete events[event]; };
    } });
    stand.set('shared/lib/api.ts', { getJson, post });
    stand.set('shared/lib/live.ts', { isHidden: () => false });
    t.after(() => { for (const f of ['bridge', 'api', 'live']) stand.delete(`shared/lib/${f}.ts`); });
    const chat = await load('features/chat/store.ts', ['shared/lib/store.ts', 'shared/lib/format.ts',
        ...['conversations', 'drafts', 'errors', 'messageActions', 'pins', 'sending', 'shotCards', 'state', 'submitMessage', 'unsent', 'voices'].map((n) => `features/chat/${n}.ts`)]);
    chat.start('first');
    return { chat, events };
}

test('chat keeps a live message when a slower refresh of the same thread finishes', async t => {
    const late = Promise.withResolvers();
    let first = true;
    const { chat, events } = await chatHarness(t, channel => {
        if (channel !== 'chat.messages') return Promise.resolve({});
        if (!first) return late.promise;
        first = false;
        return Promise.resolve({ messages: [{ seq: 1 }] });
    });
    await chat.openConv('thread');
    const refresh = chat.openConv('thread');
    events['chat-messages']({ id: 'thread', messages: [{ seq: 2 }] });
    late.resolve({ messages: [{ seq: 1, edited: true }] });
    await refresh;
    assert.deepEqual(chat.chatState().msgs.thread, [{ seq: 1, edited: true }, { seq: 2 }]);
});

test('chat ignores previous account responses and reloads quick replies after sign-out', async t => {
    const late = Promise.withResolvers();
    const replies = Promise.withResolvers();
    let requests = 0;
    const { chat, events } = await chatHarness(t, () => late.promise,
        () => ++requests === 1 ? replies.promise : Promise.resolve({ replies: ['new'] }));
    const list = chat.loadList();
    const thread = chat.openConv('thread');
    chat.loadReplies();
    events['signed-out']();
    assert.equal(chat.chatState().current, '');
    chat.start('second');
    chat.loadReplies();
    late.resolve({ conversations: [{ id: 'old' }], messages: [{ seq: 1 }] });
    replies.resolve({ replies: ['old'] });
    await Promise.all([list, thread]);
    assert.deepEqual(chat.chatState().convs, []);
    assert.deepEqual(chat.chatState().msgs, {});
    assert.deepEqual(chat.chatState().replies, ['new']);
});

test('an old team request cannot restore access or displace the next account request', async t => {
    const first = Promise.withResolvers(), second = Promise.withResolvers();
    let requests = 0;
    stand.set('shared/lib/bridge.ts', { on() {}, call: () => ++requests === 1 ? first.promise : second.promise });
    t.after(() => stand.delete('shared/lib/bridge.ts'));
    const team = await load('features/team/teamNow.ts', ['shared/lib/store.ts']);
    const previous = team.canWatch();
    team.forgetTeamNow();
    const current = team.canWatch();
    first.resolve({ allowed: true, taskers: [{ name: 'old' }] });
    await previous;
    assert.equal(team.teamNow.get().allowed, null);
    assert.equal(team.canWatch(), current);
    second.resolve({ allowed: false });
    assert.equal(await current, false);
    assert.deepEqual(team.teamNow.get().list, []);
});

test('chat sends text and replies through the correct channels and keeps newer live edits', async t => {
    const calls = [];
    const { chat, events } = await chatHarness(t, async (channel, ...args) => {
        calls.push([channel, ...args]);
        if (channel === 'chat.messages') return { messages: [{ seq: 1 }] };
        if (channel === 'chat.send') return { message: { seq: 2, text: 'hello' } };
        if (channel === 'site.call') return { status: 201, data: { message: { seq: 3, text: 'reply' } } };
        return { conversations: [] };
    });
    await chat.openConv('c1');
    chat.send('c1', 'hello', null, [], 'id1');
    events['chat-messages']({ id: 'c1', messages: [{ seq: 2, text: 'edited' }] });
    await new Promise(resolve => setImmediate(resolve));
    chat.send('c1', 'reply', null, [{ id: 's1' }], 'id2', ['user'], { reply: { seq: 2 } });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls.find(([channel]) => channel === 'chat.send'), ['chat.send', 'c1', 'hello', 'id1']);
    assert.deepEqual(calls.find(([channel]) => channel === 'site.call').at(-1),
        { json: { text: 'reply', cid: 'id2', replyTo: 2, shots: ['s1'], mentions: ['user'] } });
    assert.deepEqual(chat.chatState().msgs.c1, [{ seq: 1 }, { seq: 2, text: 'edited' }, { seq: 3, text: 'reply' }]);
    assert.deepEqual(chat.chatState().pending, []);
});

test('a recorded reply uses the chat uploader and keeps the recording and cid on manual retry', async t => {
    const uploads = [];
    const { chat, events } = await chatHarness(t, async (channel, ...args) => {
        if (channel !== 'chat.sendData') return { conversations: [] };
        uploads.push(args);
        if (uploads.length === 1) throw { status: 0, code: 'network' };
        return { message: { seq: 8, voice: { ms: 2450 } } };
    });
    const file = new File([Uint8Array.of(26, 69, 223, 163)], 'voice.webm', { type: 'audio/webm' });
    chat.send('c1', '', file, [], 'voice-id', [], { voice: 2450, reply: { seq: 7 } });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(uploads[0], ['c1', 'voice-id', {
        name: 'voice.webm', type: 'audio/webm', bytes: Uint8Array.of(26, 69, 223, 163),
        text: '', shots: [], mentions: [], voice: 2450, replyTo: 7
    }]);
    const pending = chat.chatState().pending[0];
    assert.equal(pending.failed, true);
    assert.equal(pending.file, file);
    chat.retry(pending);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(uploads, [uploads[0], uploads[0]]);
    assert.deepEqual(chat.chatState().pending, []);
    assert.deepEqual(chat.chatState().msgs.c1, [{ seq: 8, voice: { ms: 2450 } }]);
    assert.equal(events.upload, undefined);
});

test('a cancelled recording cannot start uploading after its bytes become available', async t => {
    const calls = [];
    const { chat } = await chatHarness(t, async channel => { calls.push(channel); });
    const bytes = Promise.withResolvers();
    const file = new File(['audio'], 'voice.webm', { type: 'audio/webm' });
    file.arrayBuffer = () => bytes.promise;
    chat.send('c1', '', file, [], 'voice-id', [], { voice: 2000 });
    chat.cancelPending(chat.chatState().pending[0]);
    bytes.resolve(new ArrayBuffer(5));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls.filter((c) => !/unsent/i.test(c)), ['chat.drafts', 'site.cancel']);
    assert.deepEqual(chat.chatState().pending, []);
});

test('a contact lookup is shared and a late result cannot replace the new directory', async t => {
    const old = Promise.withResolvers(), next = Promise.withResolvers();
    let requests = 0, reset;
    stand.set('shared/lib/bridge.ts', { on(event, fn) { if (event === 'signed-out') reset = fn; } });
    stand.set('shared/lib/api.ts', { getJson: () => ++requests === 1 ? old.promise : next.promise });
    t.after(() => {
        stand.delete('shared/lib/bridge.ts');
        stand.delete('shared/lib/api.ts');
    });
    const directory = await load('features/chat/people.ts', ['shared/lib/store.ts']);
    const before = directory.loadPeople();
    assert.equal(directory.loadPeople(), before);
    reset();
    const after = directory.loadPeople();
    old.resolve({ people: [] });
    await before;
    assert.equal(directory.loadPeople(), after);
    next.resolve({ people: [] });
    await after;
    await directory.loadPeople();
    assert.equal(requests, 2);
});

test('an upload cancelled while the window reads a blob never reaches IPC', async t => {
    const original = globalThis.window;
    globalThis.window = { XMLHttpRequest: class {} };
    globalThis.location ??= new URL('app://m3d/chat');
    const calls = [];
    stand.set('shared/lib/bridge.ts', { call: async (...args) => { calls.push(args); return {}; } });
    t.after(() => {
        stand.delete('shared/lib/bridge.ts');
        if (original === undefined) delete globalThis.window;
        else globalThis.window = original;
    });
    const { siteRequest } = await load('app/net.ts');
    const bytes = Promise.withResolvers();
    const file = new Blob(['data']);
    file.arrayBuffer = () => bytes.promise;
    const controller = new AbortController();
    const request = siteRequest('POST', new URL('app://m3d/chat/api/c/c1/messages'), new Headers(), file, 'id', controller.signal);
    controller.abort();
    bytes.resolve(new ArrayBuffer(4));
    await assert.rejects(request, { name: 'AbortError' });
    assert.deepEqual(calls, []);
});

test('Studio page: while Studio is open the line never says it is closed, even before the site was told', async () => {
    const { SharedLine } = await load('features/studio/StudioPage.tsx', ['shared/i18n/words.ts', 'shared/i18n/words.zh.ts', 'shared/i18n/words.en.ts']);
    const line = (body, pending) => SharedLine({ now: { signedIn: true, shared: { missing: false, body, pending } } }).props.children;
    const closed = { studioOpen: false };
    const open = { studioOpen: true, step: 'choose', checking: false };
    assert.match(line(closed, open), /is open/);
    assert.match(line(closed, closed), /is closed/);
    assert.match(line(null, closed), /is closed/);
});

test('the transfer dock never counts a failed transfer as finished', async () => {
    const { dockSummary } = await load('shared/ui/Transfers.tsx');
    const of = (...states) => dockSummary(states.map((state) => ({ state })));
    assert.equal(of('done', 'failed'), 'ui.Transfers.finished {"itemsCount":1} · ui.Transfers.failed {"failed":1}');
    assert.equal(of('failed'), 'ui.Transfers.failed {"failed":1}');
    assert.equal(of('done', 'done'), 'ui.Transfers.finished {"itemsCount":2}');
    assert.equal(of('failed', 'queued', 'running'), 'ui.Transfers.active {"active":2}');
});

test('the transfer dock: an upload the site took and then refused is said to have failed', async t => {
    const saved = globalThis.window;
    t.after(() => { globalThis.window = saved; });
    globalThis.window = new EventTarget();
    const { addTransfer, dockItems } = await load('shared/ui/Transfers.tsx', ['shared/lib/store.ts']);
    const it = addTransfer('up', 'shot.zip');
    it.finish(true, 'received');
    assert.equal(dockItems()[0].state, 'done');
    it.finish(false, 'refused');
    assert.equal(dockItems()[0].state, 'failed');
    assert.equal(dockItems()[0].text, 'refused');
});

test('a running transfer never keeps the window from closing (quit, reload): it lives in the main process', async t => {
    const saved = globalThis.window;
    t.after(() => { globalThis.window = saved; });
    globalThis.window = new EventTarget();
    const { addTransfer, dockItems } = await load('shared/ui/Transfers.tsx', ['shared/lib/store.ts']);
    addTransfer('down', 'shot.zip');
    assert.equal(dockItems()[0].state, 'running');
    // Electron silently drops a quit or a reload when the page cancels this event
    const leave = new Event('beforeunload', { cancelable: true });
    globalThis.window.dispatchEvent(leave);
    assert.equal(leave.defaultPrevented, false);
});

test('chat: a file is refused by the limit the site gave this account, and the next account starts from the default', async t => {
    const MB = 1024 * 1024;
    let answer = { conversations: [], maxAttachmentBytes: 20 * MB };
    const { chat, events } = await chatHarness(t, () => Promise.resolve(answer));
    const file = (size) => ({ name: 'a.zip', size });
    const taken = (size) => {
        chat.stageFile('c1', null);
        chat.stageFile('c1', file(size));
        return Boolean(chat.chatState().drafts.c1.file);
    };
    assert.equal(taken(50 * MB), true, 'not asked yet: the default');
    await chat.loadList();
    assert.equal(taken(20 * MB), true, 'at the limit');
    assert.equal(taken(20 * MB + 1), false, 'one byte over');
    assert.match(chat.chatState().notice, /fileIsTooLarge.*"size":"20 MB"/);
    answer = { conversations: [], cached: true };
    await chat.loadList();
    assert.equal(taken(20 * MB + 1), false, 'the copy on this PC says nothing about it');
    events['chat-list']({ conversations: [], maxAttachmentBytes: 30 * MB });
    assert.equal(taken(30 * MB), true);
    assert.equal(taken(30 * MB + 1), false);
    answer = { messages: [], maxAttachmentBytes: 10 * MB };
    await chat.openConv('c1');
    assert.equal(taken(10 * MB + 1), false, 'the messages say it too');
    const late = Promise.withResolvers();
    answer = late.promise;
    const [list, thread] = [chat.loadList(), chat.openConv('c1')];
    chat.start('second');
    late.resolve({ conversations: [], messages: [], maxAttachmentBytes: 10 * MB });
    await Promise.all([list, thread]);
    assert.equal(taken(50 * MB), true, 'another account: the first one\'s limit is gone');
    assert.equal(taken(50 * MB + 1), false);
    answer = { conversations: [], maxAttachmentBytes: 20 * MB };
    await chat.loadList();
    answer = { conversations: [] };
    await chat.loadList();
    assert.equal(taken(50 * MB), true, 'an older site: the default');
});

test('chat: the too-large words carry the limit in both languages', () => {
    for (const l of ['en', 'zh']) {
        const words = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'frontend', 'src', 'shared', 'i18n', 'locales', `${l}.json`), 'utf8')).chat.store;
        for (const k of ['fileIsTooLarge', 'fileTooLargeMax']) assert.ok(words[k].includes('{size}') && !/50/.test(words[k]), `${l} ${k}`);
    }
});

/** React's hooks for one component drawn by hand: state kept between draws, effects only collected */
function fakeHooks(t) {
    const React = require('react');
    const slots = [];
    const effects = [];
    let at = 0;
    const slot = (first) => { const i = at++; if (!(i in slots)) slots[i] = first(); return i; };
    t.mock.method(React, 'useState', (first) => { const i = slot(() => first); return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }]; });
    t.mock.method(React, 'useRef', (first) => slots[slot(() => ({ current: first }))]);
    t.mock.method(React, 'useEffect', (run) => { effects.push(run); });
    t.mock.method(React, 'useLayoutEffect', () => {});
    return { effects, draw: (run) => { at = 0; effects.length = 0; return run(); } };
}

/** useRecorder outside a page: its state kept between draws, its effects run by mount() and leave(); a microphone and a recorder made by hand */
async function recorderHarness(t) {
    const hooks = fakeHooks(t);
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
    const seen = { asked: 0, made: 0, micOff: 0, sent: [], said: [], last: null, allow: () => {}, refuse: () => {} };
    const { MediaRecorder: hadRecorder } = globalThis;
    const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    globalThis.MediaRecorder = class {
        static isTypeSupported() { return true; }
        constructor() { this.state = 'inactive'; seen.made++; seen.last = this; }
        start() { this.state = 'recording'; }
        // what a real one hands over when the microphone gave no sound: the file's header alone
        stop() { this.state = 'inactive'; this.ondataavailable({ data: new Blob(['x'.repeat(110)]) }); this.onstop(); }
    };
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: () => {
        seen.asked++;
        return new Promise((ok, no) => { seen.allow = () => ok({ getTracks: () => [{ stop: () => { seen.micOff++; } }] }); seen.refuse = no; });
    } } } });
    t.after(() => {
        globalThis.MediaRecorder = hadRecorder;
        if (nav) Object.defineProperty(globalThis, 'navigator', nav); else delete globalThis.navigator;
    });
    const { useRecorder } = await load('features/chat/extras.tsx');
    const draw = () => hooks.draw(() => useRecorder((file, ms) => seen.sent.push([file.size, ms]), (text) => seen.said.push(text)));
    draw();
    const ends = hooks.effects.map((run) => run());
    return { seen, draw, leave: () => ends.forEach((end) => end?.()), settle: () => new Promise((r) => setImmediate(r)) };
}

test('voice: the chat left before the microphone was allowed: nothing is recorded and the microphone goes off', async (t) => {
    const { seen, draw, leave, settle } = await recorderHarness(t);
    draw().start();
    leave();
    seen.allow();
    await settle();
    assert.deepEqual([seen.made, seen.micOff], [0, 1]);
});

test('voice: two presses ask for the microphone once; a refusal can be tried again', async (t) => {
    const { seen, draw, settle } = await recorderHarness(t);
    draw().start();
    draw().start();
    assert.equal(seen.asked, 1);
    seen.refuse(new Error('no'));
    await settle();
    assert.deepEqual(seen.said, ['chat.Composer.micDenied']);
    draw().start();
    seen.allow();
    await settle();
    assert.deepEqual([seen.asked, seen.made, draw().on], [2, 1, true]);
    draw().cancel();
    assert.deepEqual([seen.micOff, seen.sent], [1, []]);
});

test('voice: a microphone that has not started sends nothing and its clock stands still; the length runs from the first sound', async (t) => {
    const { seen, draw, settle } = await recorderHarness(t);
    draw().start();
    seen.allow();
    await settle();
    t.mock.timers.tick(3000);
    assert.equal(draw().ms, 0);
    draw().send();
    assert.deepEqual(seen.sent, []);
    assert.deepEqual(seen.said, ['chat.Composer.voiceEmpty']);
    draw().start();
    seen.allow();
    await settle();
    t.mock.timers.tick(2000);
    seen.last.ondataavailable({ data: new Blob(['x'.repeat(2000)]) });
    t.mock.timers.tick(1000);
    draw().send();
    assert.deepEqual(seen.sent, [[2110, 1400]]);
    assert.equal(seen.micOff, 2);
});

test('chat: out of a group, it leaves the list and closes, with nothing of it left to send; an unknown id changes nothing', async (t) => {
    const saved = new Map();
    const had = { sessionStorage: Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage'), location: globalThis.location, history: globalThis.history, window: globalThis.window, document: globalThis.document };
    globalThis.document = { hidden: true };
    globalThis.window = { dispatchEvent() {} };
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v), removeItem: (k) => saved.delete(k) } });
    globalThis.location = { pathname: '/chat/c/g1', search: '' };
    const moved = [];
    globalThis.history = { state: null, replaceState: (_s, _t, to) => moved.push(to) };
    stand.set('app/router.ts', { chatIdOf: (p) => p.split('/')[3] || '' });
    t.after(() => {
        stand.delete('app/router.ts');
        if (had.sessionStorage) Object.defineProperty(globalThis, 'sessionStorage', had.sessionStorage); else delete globalThis.sessionStorage;
        for (const k of ['location', 'history', 'window', 'document']) if (had[k] === undefined) delete globalThis[k]; else globalThis[k] = had[k];
    });
    const group = (id) => ({ id, title: id, type: 'group', members: [], typing: [], unread: 0, seq: 1 });
    const calls = [];
    const late = Promise.withResolvers();
    let list = Promise.resolve({ conversations: [group('g1'), group('g2')] });
    const { chat, events } = await chatHarness(t, (channel, ...args) => {
        calls.push([channel, ...args]);
        if (channel === 'chat.list') return list;
        if (channel === 'chat.drafts') return Promise.resolve({ g3: 'kept from before' });
        if (channel === 'chat.messages') return Promise.resolve({ messages: [{ seq: 1 }], conversation: group(args[0]) });
        if (channel === 'chat.sendData') return late.promise;
        if (channel === 'chat.send') return Promise.reject({ status: 0 });
        return Promise.resolve(true);
    });
    await chat.loadList();
    await chat.openConv('g1');
    chat.togglePin('g1');
    chat.send('g1', 'failed', null, [], 'cid-text');
    chat.send('g1', '', { name: 'a', size: 1, arrayBuffer: async () => new ArrayBuffer(1) }, [], 'cid-file');
    await new Promise((r) => setImmediate(r));
    assert.equal(chat.chatState().pending.length, 2);
    chat.setDraft('g1', { text: 'not sent yet' });
    chat.startReply('g1', { seq: 1, from: 'x', text: 'q' });
    await new Promise((r) => setTimeout(r, 10));
    const gone = (id) => events.live({ event: 'chat', data: { id, gone: true } });
    const before = chat.chatState();
    for (const id of ['nobody', '', undefined, 7, '__proto__']) gone(id);
    events.live({ event: 'chat', data: { id: 'g1' } });
    assert.equal(chat.chatState(), before, 'an unknown id, or a plain change');

    const slow = Promise.withResolvers();
    list = slow.promise;
    const asked = chat.loadList();
    gone('g1');
    slow.resolve({ conversations: [group('g1'), group('g2')] });
    await asked;
    const s = chat.chatState();
    assert.deepEqual(s.convs.map((c) => c.id), ['g2'], 'also when a list asked for before comes in late');
    assert.deepEqual([s.current, s.pending, s.pins, s.msgs.g1, s.replying.g1, s.drafts.g1.text], ['', [], [], undefined, undefined, '']);
    assert.match(s.notice, /noLongerInGroup.*g1/);
    assert.deepEqual(moved, ['/chat']);
    assert.deepEqual([...saved.keys()], [], 'nothing of it in the session storage');
    assert.ok(calls.some(([c, id]) => c === 'site.cancel' && id === 'cid-file'), 'the upload stops');
    late.reject({ status: 0, code: 'aborted' });
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(chat.chatState().pending, [], 'the stopped upload does not come back');
    assert.match(chat.chatState().notice, /noLongerInGroup/);

    await chat.openConv('g2');
    assert.equal(chat.chatState().drafts.g3.text, 'kept from before');
    gone('g3');
    assert.equal(chat.chatState().drafts.g3.text, '', 'a draft kept for a group not open now');
    assert.equal(chat.chatState().current, 'g2', 'the open chat stays');
    await new Promise((r) => setTimeout(r, 650));
    assert.ok(calls.some(([c, id, text]) => c === 'chat.saveDraft' && id === 'g3' && text === ''), 'and in the main process');
});

test('chat: a group left by one\'s own click goes without a message; removed by somebody else, it says so', async (t) => {
    const had = { location: globalThis.location, history: globalThis.history };
    globalThis.location = { pathname: '/chat', search: '' };
    globalThis.history = { state: null, replaceState() {} };
    t.after(() => { for (const k of ['location', 'history']) if (had[k] === undefined) delete globalThis[k]; else globalThis[k] = had[k]; });
    let answer;
    const { chat, events } = await chatHarness(t, async (channel) => (channel === 'chat.messages'
        ? { messages: [], conversation: { id: 'g1', title: 'g1', type: 'group', members: [], typing: [] } } : { conversations: [] }), undefined, () => answer());
    const gone = () => events.live({ event: 'chat', data: { id: 'g1', gone: true } });
    const shown = () => [chat.chatState().current, chat.chatState().convs.length, chat.chatState().notice];
    // the event before the answer, after it, and never
    for (const order of ['before', 'after', 'never']) {
        await chat.openConv('g1');
        answer = async () => { if (order === 'before') gone(); };
        await chat.leaveGroup('g1');
        if (order === 'after') gone();
        assert.deepEqual(shown(), ['', 0, ''], order);
    }
    // a leave the site refused: still in it, and a later removal by somebody else is told
    await chat.openConv('g1');
    answer = async () => { throw new Error('refused'); };
    await assert.rejects(chat.leaveGroup('g1'));
    assert.equal(chat.chatState().current, 'g1');
    gone();
    assert.match(chat.chatState().notice, /noLongerInGroup/);
});

test('chat: the open dialog about a group closes when this person is out of it, not for another group', async (t) => {
    const hooks = fakeHooks(t);
    const conv = { id: 'g1', title: 'g1', type: 'group', members: [], typing: [] };
    const state = { convs: [conv], current: 'g1', msgs: {}, pins: [], notice: '' };
    let live;
    const GroupInfoDialog = () => null;
    stand.set('features/chat/store.ts', { useChat: (pick) => pick(state) });
    stand.set('features/chat/dialogs.tsx', { GroupInfoDialog });
    stand.set('shared/lib/live.ts', { useLive: (_type, fn) => { live = fn; }, useConnected: () => true, usePoll() {} });
    t.after(() => { for (const f of ['features/chat/store.ts', 'features/chat/dialogs.tsx', 'shared/lib/live.ts']) stand.delete(f); });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { default: Chat } = await load('features/chat/ChatPage.tsx');
    const find = (el, ok) => (Array.isArray(el) ? el.map((x) => find(x, ok)).find(Boolean) : !el?.props ? null : ok(el) ? el : find(el.props.children, ok));
    const draw = () => hooks.draw(() => Chat({ me: 'me', admin: false, open: 'g1' }));
    const dialog = () => find(draw(), (el) => el.type === GroupInfoDialog);
    assert.equal(dialog(), undefined);
    find(draw(), (el) => el.props.onInfo).props.onInfo();
    assert.ok(dialog(), 'open');
    live({ id: 'g2', gone: true });
    assert.ok(dialog(), 'another group');
    live({ id: 'g1', gone: true });
    assert.ok(!dialog(), 'closed');
});
