'use strict';

// Files sent by path (src/main/net/upload.js): only paths the person gave the app, read from disk as they go out, with their
// real progress, and stoppable by id.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { cleanPath, createGrants, checkUploadPath, multipart, counted, streamed, createCalls, GRANT_MS } = require('../src/main/net/upload');
const { chatDataForm, partsOf, CHAT_FILE_MAX } = require('../src/main/chat/chatform');
const { createApi } = require('../src/main/net/api');

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'm3d-up-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('paths: absolute local files only (no UNC or device path, no relative one, no NUL)', () => {
    const abs = path.join(os.tmpdir(), 'a.png');
    assert.equal(cleanPath(abs), path.resolve(abs));
    for (const bad of ['', 'a.png', './a.png', '..\\a.png', '\\\\server\\share\\a.png', '//server/share/a.png', '\\\\?\\C:\\a.png', `${abs}\0x`, 42, null, undefined]) {
        assert.equal(cleanPath(bad), '', String(bad));
    }
});

test('the stream upload path check: only a granted path, a regular file, within the size limit', (t) => {
    const dir = tmp(t);
    const file = path.join(dir, 'shot.png');
    fs.writeFileSync(file, Buffer.alloc(1000, 1));
    const other = path.join(dir, 'secret.txt');
    fs.writeFileSync(other, 'x');
    const grants = createGrants();
    // never given: refused, whatever it is
    assert.throws(() => checkUploadPath(file, grants, 5000), (e) => e.status === 403 && e.code === 'not-granted');
    grants.grant([file, '\\\\server\\share\\x', 'relative.txt', 7]);
    const ok = checkUploadPath(file, grants, 5000);
    assert.deepEqual(ok, { path: path.resolve(file), size: 1000, name: 'shot.png' });
    // the same file named another way (case on Windows, a .. on the way) is the same grant
    assert.ok(checkUploadPath(path.join(dir, 'x', '..', 'shot.png'), grants, 5000));
    if (process.platform === 'win32') assert.ok(checkUploadPath(file.toUpperCase(), grants, 5000));
    // a file beside it is not granted; nor are the bad paths given with it
    assert.throws(() => checkUploadPath(other, grants, 5000), (e) => e.status === 403);
    assert.throws(() => checkUploadPath('\\\\server\\share\\x', grants, 5000), (e) => e.status === 403);
    // too large: 413 with words
    assert.throws(() => checkUploadPath(file, grants, 999), (e) => e.status === 413 && e.code === 'file-too-large' && Boolean(e.zh) && Boolean(e.en));
    // a granted folder, or a file gone since: not sent
    grants.grant(dir);
    assert.throws(() => checkUploadPath(dir, grants, 5000), (e) => e.status === 404 && e.code === 'no-file');
    fs.rmSync(file);
    assert.throws(() => checkUploadPath(file, grants, 5000), (e) => e.status === 404);
    // signed out: forgotten
    grants.clear();
    assert.throws(() => checkUploadPath(other, grants, 5000), (e) => e.status === 403);
});

test('grants run out after a while, and only so many are kept', () => {
    let now = 1000;
    const grants = createGrants({ now: () => now });
    const p = path.join(os.tmpdir(), 'a.bin');
    grants.grant(p);
    assert.ok(grants.has(p));
    now += GRANT_MS + 1;
    assert.equal(grants.has(p), false);
    const many = Array.from({ length: 250 }, (_, i) => path.join(os.tmpdir(), `f${i}.bin`));
    grants.grant(many);
    assert.equal(grants.has(many[0]), false);
    assert.ok(grants.has(many[249]));
});

test('a multipart body streamed from disk reads back as the same form, with its real progress', async (t) => {
    const dir = tmp(t);
    const file = path.join(dir, '图 a.bin');
    const bytes = Buffer.alloc(300_000);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
    fs.writeFileSync(file, bytes);
    const blob = await fs.openAsBlob(file, { type: 'application/x-test' });
    const body = multipart([{ name: 'cid', value: 'c1' }, { name: 'text', value: 'line1\nline2' }, { name: 'file', filename: '图 "a".bin', type: blob.type, blob }]);
    assert.match(body.type, /^multipart\/form-data; boundary=----m3d[0-9a-f]{24}$/);
    const seen = [];
    const out = streamed(body, (sent, total) => seen.push([sent, total]));
    assert.equal(out.headers['Content-Length'], String(body.size));
    assert.equal(typeof out.body, 'function');
    const form = await new Response(out.body(), { headers: { 'content-type': body.type } }).formData();
    assert.equal(form.get('cid'), 'c1');
    assert.equal(form.get('text'), 'line1\r\nline2');
    const f = form.get('file');
    assert.equal(f.type, 'application/x-test');
    // the name as browsers write it (UTF-8, a quote as %22), read back whole
    assert.equal(f.name, '图 "a".bin');
    assert.deepEqual(Buffer.from(await f.arrayBuffer()), bytes);
    // progress: grows to the whole body, ends with all of it
    assert.ok(seen.length >= 1);
    assert.deepEqual(seen.at(-1), [body.size, body.size]);
    for (let i = 1; i < seen.length; i++) assert.ok(seen[i][0] >= seen[i - 1][0]);
    // each try gets its own stream from the start (a request sent again after its sign-in was refreshed)
    const again = await new Response(out.body()).arrayBuffer();
    assert.equal(again.byteLength, body.size);
});

test('counted streams tell progress in steps, and a stop cancels the read', async () => {
    const blob = new Blob([Buffer.alloc(200_000)]);
    const seen = [];
    const reader = counted(blob, (s) => seen.push(s), { every: 0 }).getReader();
    const first = await reader.read();
    assert.ok(first.value.byteLength > 0);
    assert.equal(seen[0], first.value.byteLength);
    await reader.cancel();
});

test('calls under way can be stopped by id; a call without an id cannot be named', () => {
    const calls = createCalls();
    const a = calls.start('r1');
    assert.equal(a.signal.aborted, false);
    assert.equal(calls.cancel('r1'), true);
    assert.equal(a.signal.aborted, true);
    assert.equal(calls.cancel('r1'), false);
    const b = calls.start('r2');
    b.end();
    assert.equal(calls.cancel('r2'), false);
    const none = calls.start('');
    assert.equal(none.signal, undefined);
    assert.equal(calls.start('../x y').signal, undefined);
    // the same id again: the earlier one is stopped
    const c1 = calls.start('r3');
    calls.start('r3');
    assert.equal(c1.signal.aborted, true);
});

test('a chat file from disk: the form names it and carries the file without reading it', async (t) => {
    const dir = tmp(t);
    const file = path.join(dir, 'drop.txt');
    fs.writeFileSync(file, 'hello');
    const blob = await fs.openAsBlob(file, { type: 'text/plain' });
    const { form, name, size } = chatDataForm('c1', { text: 'see', mentions: ['a'] }, { blob, size: 5, name: 'drop.txt' });
    assert.equal(name, 'drop.txt');
    assert.equal(size, 5);
    const parts = partsOf(form);
    assert.deepEqual(parts.filter((p) => !p.blob), [{ name: 'cid', value: 'c1' }, { name: 'text', value: 'see' }, { name: 'mentions', value: 'a' }]);
    const fp = parts.find((p) => p.blob);
    assert.equal(fp.name, 'file');
    assert.equal(fp.filename, 'drop.txt');
    assert.equal(await fp.blob.text(), 'hello');
    assert.throws(() => chatDataForm('c1', {}, { blob, size: CHAT_FILE_MAX + 1, name: 'big' }), (e) => e.status === 413);
});

test('the api sends a streamed body afresh on each try and stops it with the caller\'s signal', async () => {
    const got = [];
    const fetch = async (url, o) => {
        if (o.signal && o.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        got.push({ body: Buffer.from(await new Response(o.body).arrayBuffer()).toString(), duplex: o.duplex, type: o.headers['Content-Type'] });
        return new Response(JSON.stringify({ ok: true, n: got.length }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const api = createApi({ fetch, site: () => 'https://example.test', version: '1', store: { load: () => ({ refresh: 'r' }), save() {}, clear() {} } });
    const body = multipart([{ name: 'a', value: 'b' }]);
    const out = streamed(body, () => {});
    const first = await api.raw('/x', { method: 'POST', body: out.body, headers: out.headers, anyway: true });
    assert.equal(first.status, 200);
    await api.raw('/x', { method: 'POST', body: out.body, headers: out.headers, anyway: true });
    assert.equal(got.length, 2);
    assert.equal(got[0].body, got[1].body);
    assert.match(got[0].body, /name="a"\r\n\r\nb\r\n/);
    assert.equal(got[0].duplex, 'half');
    const stop = new AbortController();
    stop.abort();
    await assert.rejects(api.raw('/x', { method: 'POST', body: out.body, signal: stop.signal, anyway: true }), (e) => e.status === 0 && e.code === 'aborted');
});

test('site.cancel stays registered until the response body finishes', async () => {
    const calls = createCalls();
    const reading = Promise.withResolvers();
    const result = Promise.withResolvers();
    const h = require('../src/main/handlers/site')({
        calls, need: assert.ok, str: String,
        api: { sessionSignal: () => new AbortController().signal, authed: async (_url, { signal }) => ({
            status: 200, headers: new Headers(),
            text() {
                reading.resolve();
                signal.addEventListener('abort', () => result.reject(signal.reason));
                return result.promise;
            }
        }) }
    });
    const request = h['site.call']('GET', '/chat/api/people', { id: 'reading' });
    await reading.promise;
    assert.equal(h['site.cancel']('reading'), true);
    await assert.rejects(request, { code: 'aborted' });
    assert.equal(calls.size(), 0);
});

test('site.call can be cancelled during multipart preparation before sending anything', async () => {
    const calls = createCalls();
    let sent = false;
    const h = require('../src/main/handlers/site')({
        calls, need: assert.ok, str: String, send() {},
        api: {
            sessionSignal: () => new AbortController().signal,
            authed: async () => { sent = true; return new Response(''); }
        }
    });
    const request = h['site.call']('POST', '/chat/api/c/chat1/messages', {
        id: 'encoding', multipart: [{ name: 'file', file: { name: 'foo.txt', bytes: Uint8Array.of(1, 2) } }]
    });
    assert.equal(h['site.cancel']('encoding'), true);
    await assert.rejects(request, { code: 'aborted' });
    assert.equal(sent, false);
    assert.equal(calls.size(), 0);
});
