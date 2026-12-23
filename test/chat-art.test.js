'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { chatDataForm } = require('../backend/chat/chatform');
const pack = require('../frontend/src/features/chat/gifs.json');
const categories = require('../frontend/src/features/chat/emoji.json');

test('chat picker offers distinct emoji and bilingual labels', () => {
    const icons = categories.flatMap(group => group.icons);
    assert.equal(new Set(icons).size, icons.length);
    assert.ok(icons.length >= 120);
    assert.ok([...categories, ...pack].every(item => item.en && item.zh));
});

test('each looping GIF uploads without conversion and carries the caption and reply', async () => {
    assert.equal(new Set(pack.map(item => item.id)).size, 12);
    for (const item of pack) {
        const bytes = Buffer.from(item.gif, 'base64');
        assert.equal(bytes.subarray(0, 6).toString(), 'GIF89a');
        assert.ok(bytes.includes('NETSCAPE2.0'));
        assert.equal(Buffer.from(item.png, 'base64').subarray(1, 4).toString(), 'PNG');
        const name = item.id + '.gif';
        const { form } = chatDataForm('message-1', { name, type: 'image/gif', bytes, text: 'Hi 👋', replyTo: 9 });
        assert.equal(form.get('file').name, name);
        assert.equal(form.get('file').type, 'image/gif');
        assert.deepEqual(Buffer.from(await form.get('file').arrayBuffer()), bytes);
        assert.equal(form.get('text'), 'Hi 👋');
        assert.equal(form.get('replyTo'), '9');
    }
});
