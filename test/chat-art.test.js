'use strict';

// The chat's icons and GIFs, the main process's part: which of the site's addresses the window may use for them, and a GIF read to be
// sent as a file. (The picker and how they are shown: chat-fixes.test.js)

const test = require('node:test');
const assert = require('node:assert/strict');
const { sitePath } = require('../backend/shared/rules');
const { createProtocol } = require('../backend/app/protocol');
const { chatDataForm } = require('../backend/chat/chatform');
const { win, load } = require('./window-kit');
const own = require('../frontend/src/features/chat/emoji.json');

const GIF = Buffer.from('GIF89a-of-the-site');

test('the window may read the list and the pictures of the site\'s set, and nothing else under /static', () => {
    assert.equal(sitePath('GET', '/static/chat-art/pack.json'), '/static/chat-art/pack.json');
    for (const url of ['/static/chat-art/e/1f468_200d_1f4bb.webp?v=a1', '/static/chat-art/g/drawn-hello.gif?v=a1']) assert.equal(sitePath('media', url), url);
    for (const url of ['/static/chat-art/pack.json', '/static/chat-art/e/a.gif', '/static/chat-art/g/a.svg', '/static/chat-art/g/x/a.gif', '/static/chat-art/g/../../app.gif', '/static/css/g/a.gif', '/static/chat-art/CREDITS.txt']) assert.equal(sitePath('media', url), '', url);
    for (const url of ['/static/chat-art/e/1f602.webp', '/static/chat-art/CREDITS.txt', '/static/app.json']) assert.equal(sitePath('GET', url), '', url);
});

test('a picture of the set comes from the site and is kept while the window is open; others are not', async () => {
    const asked = [];
    const { serveUi } = createProtocol({ api: { account: () => ({ id: 'a' }), accessToken: () => 't', authed: async (p) => { asked.push(p); return new Response(GIF, { headers: { 'content-type': 'image/gif' } }); } } });
    const kept = async (p) => { const r = await serveUi(new Request(`https://m3d${p}`)); return [r.status, r.headers.get('cache-control')]; };
    assert.deepEqual(await kept('/static/chat-art/g/1f602.gif?v=a1'), [200, 'private, max-age=604800, immutable']);
    assert.deepEqual(await kept('/chat/files/c1/3'), [200, 'no-store']);
    assert.deepEqual(asked, ['/static/chat-art/g/1f602.gif?v=a1', '/chat/files/c1/3']);
});

test('chat.gif: the bytes of one of the set\'s GIFs, sent on as they are with the reply; no other address, no other kind of answer', async () => {
    const load = require('module')._load;
    require('module')._load = function (name, ...rest) { return name === 'electron' ? {} : load.call(this, name, ...rest); };
    let answer = () => new Response(GIF, { headers: { 'content-type': 'image/gif' } });
    const asked = [];
    let h;
    try {
        h = require('../backend/handlers/chat')(new Proxy({
            api: { sessionSignal: () => new AbortController().signal, authed: async (p) => { asked.push(p); return answer(); } },
            need: (ok) => { if (!ok) throw new Error('bad request'); }
        }, { get: (o, k) => o[k] ?? (() => {}) }));
    } finally { require('module')._load = load; }
    const bytes = await h['chat.gif']('/static/chat-art/g/1f602.gif?v=a1');
    assert.deepEqual(Buffer.from(bytes), GIF);
    const { form } = chatDataForm('message-1', { name: 'Joy.gif', type: 'image/gif', bytes, text: '', replyTo: 9 });
    assert.deepEqual([form.get('file').name, form.get('file').type, form.get('replyTo'), form.get('text')], ['Joy.gif', 'image/gif', '9', null]);
    for (const url of ['/chat/files/c1/3', '/static/chat-art/e/1f602.webp', 'https://evil.test/a.gif', undefined]) await assert.rejects(h['chat.gif'](url), /bad request/);
    assert.equal(asked.length, 1);
    answer = () => new Response('<html>', { headers: { 'content-type': 'text/html' } });
    await assert.rejects(h['chat.gif']('/static/chat-art/g/1f602.gif'), { code: 'no-file' });
    answer = () => new Response('', { status: 404 });
    await assert.rejects(h['chat.gif']('/static/chat-art/g/1f602.gif'), { status: 404 });
});

test('one icon is told from words, several icons and signs; the app\'s own few are icons with groups in both languages', async (t) => {
    win(t);
    const { isOneIcon, codeOf, isGif } = await load('features/chat/art.ts');
    for (const s of ['😂', ' 👍 ', '❤️', '👍🏽', '👨‍👩‍👧', '🇨🇳', '✌️']) assert.equal(isOneIcon(s), true, s);
    for (const s of ['', 'ok', '😂😂', '😂 ok', '1', '#', '©', '™', 'T001']) assert.equal(isOneIcon(s), false, s);
    assert.deepEqual([codeOf('❤️'), codeOf('👨‍💻'), isGif('a.GIF'), isGif('gif.png')], ['2764', '1f468_200d_1f4bb', true, false]);
    const icons = own.flatMap((g) => g.icons);
    assert.equal(new Set(icons).size, icons.length);
    assert.deepEqual(icons.filter((i) => !isOneIcon(i)), []);
    assert.ok(own.every((g) => g.en && g.zh));
});
