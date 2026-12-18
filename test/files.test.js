'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { uploadResult, download, finishVerdict, safeName, dispositionName, partPath } = require('../src/main/transfers/files');
const { PieceError } = require('../src/main/transfers/pieces');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

function tmp(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm3d-files-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

/** A server holding uploads like the site's (upload-sessions.js): start, pieces at an offset, finish */
function uploadServer({ chunk = 1024 * 1024, already = 0, dropAt = -1 } = {}) {
    const s = { start: null, pieces: [], held: Buffer.alloc(0), received: already, finished: false, dropped: false };
    s.api = {
        call: async (method, url, data) => {
            if (url.endsWith('/uploads')) {
                s.start = { url, fields: Object.fromEntries(data) };
                return { ok: true, id: 'up1', received: s.received, chunk };
            }
            if (url.endsWith('/up1/finish')) { s.finished = true; return { ok: true, state: 'checking', text: '' }; }
            throw new Error(`unexpected ${method} ${url}`);
        },
        authed: async (url, opts) => {
            const offset = Number(new URL(url, 'http://x').searchParams.get('offset'));
            s.pieces.push({ url, offset, length: opts.body.length, sha: opts.headers['X-Piece-SHA256'] });
            if (offset === dropAt && !s.dropped) { s.dropped = true; return json(503, { ok: false }); }
            if (offset !== s.received) return json(409, { ok: false, received: s.received });
            assert.equal(opts.headers['X-Piece-SHA256'], sha(opts.body));
            s.received += opts.body.length;
            return json(200, { ok: true, received: s.received });
        }
    };
    return s;
}

test('upload: starts with packName / packSize / packModified / packHead (SHA-256 of the first MB), sends the pieces, finishes', async (t) => {
    const dir = tmp(t);
    const file = path.join(dir, 'SH010.zip');
    const bytes = crypto.randomBytes(2.5 * 1024 * 1024);
    fs.writeFileSync(file, bytes);
    const srv = uploadServer();
    const seen = [];
    const end = await uploadResult(srv.api, { org: 'g1', taskId: 't1', file, on: { start: (r, total) => seen.push(['start', r, total]), progress: (r) => seen.push(['p', r]) } });
    assert.equal(srv.start.url, '/g1/work/tasks/t1/uploads');
    assert.equal(srv.start.fields.packName, 'SH010.zip');
    assert.equal(srv.start.fields.packSize, String(bytes.length));
    assert.match(srv.start.fields.packModified, /^\d+$/);
    assert.equal(srv.start.fields.packHead, sha(bytes.subarray(0, 1024 * 1024)));
    assert.deepEqual(srv.pieces.map((p) => p.offset), [0, 1024 * 1024, 2 * 1024 * 1024]);
    assert.ok(srv.pieces.every((p) => p.url.startsWith('/g1/work/tasks/t1/uploads/up1/pack?offset=')));
    assert.equal(srv.received, bytes.length);
    assert.deepEqual(end, { state: 'checking', ok: true, text: '' });
    assert.deepEqual(finishVerdict(end), { waiting: true, good: true });
    assert.deepEqual(seen[0], ['start', 0, bytes.length]);
});

test('upload: resumes from what the server holds and resends a dropped piece after the wait', async (t) => {
    const dir = tmp(t);
    const file = path.join(dir, 'a.zip');
    fs.writeFileSync(file, crypto.randomBytes(3 * 1024));
    const srv = uploadServer({ chunk: 1024, already: 1024, dropAt: 2048 });
    const waits = [];
    const retries = [];
    await uploadResult(srv.api, { org: 'g1', taskId: 't1', file, wait: async (ms) => waits.push(ms), on: { retry: (s) => retries.push(s) } });
    assert.deepEqual(srv.pieces.map((p) => p.offset), [1024, 2048, 2048]);
    assert.deepEqual(waits, [3000]);
    assert.deepEqual(retries, [3]);
    assert.equal(srv.received, 3 * 1024);
});

test('upload: only ZIP files, and a final refusal stops with its status', async (t) => {
    const dir = tmp(t);
    const txt = path.join(dir, 'a.txt');
    fs.writeFileSync(txt, 'x');
    await assert.rejects(uploadResult({}, { org: 'g', taskId: 't', file: txt }), (e) => e.code === 'not-zip');
    const file = path.join(dir, 'b.zip');
    fs.writeFileSync(file, 'zip');
    const api = {
        call: async () => ({ ok: true, id: 'u', received: 0, chunk: 1024 }),
        authed: async () => json(413, { ok: false, error: 'too large' })
    };
    await assert.rejects(uploadResult(api, { org: 'g', taskId: 't', file }), (e) => e instanceof PieceError && e.status === 413 && e.said === 'too large');
});

test('finish verdicts: done+ok passed, failed refused', () => {
    assert.deepEqual(finishVerdict({ state: 'done', ok: true }), { waiting: false, good: true });
    assert.deepEqual(finishVerdict({ state: 'failed', ok: false }), { waiting: false, good: false });
    assert.deepEqual(finishVerdict({ state: 'queued', ok: true }), { waiting: true, good: true });
});

test('download: a dropped connection carries on from the bytes on disk (Range) and the file gets the site\'s name', async (t) => {
    const dir = tmp(t);
    const bytes = crypto.randomBytes(5000);
    const asked = [];
    let first = true;
    const api = {
        authed: async (url, opts) => {
            const range = opts.headers.Range || '';
            asked.push(range);
            if (first) {
                first = false;
                // sends 2000 bytes, then the connection drops
                const stream = new ReadableStream({
                    start(c) { c.enqueue(bytes.subarray(0, 2000)); setTimeout(() => c.error(new Error('reset')), 5); }
                });
                return new Response(stream, { status: 200, headers: { 'content-length': '5000', 'content-disposition': "attachment; filename*=UTF-8''SH010%20%E9%95%9C%E5%A4%B4.zip" } });
            }
            const from = Number(/bytes=(\d+)-/.exec(range)[1]);
            return new Response(bytes.subarray(from), { status: 206, headers: { 'content-length': String(5000 - from), 'content-range': `bytes ${from}-4999/5000` } });
        }
    };
    const waits = [];
    const out = await download(api, { path: '/x/download', dir, wait: async (ms) => waits.push(ms) });
    assert.equal(path.basename(out), 'SH010 镜头.zip');
    assert.deepEqual(fs.readFileSync(out), bytes);
    assert.deepEqual(asked, ['', 'bytes=2000-']);
    assert.deepEqual(waits, [3000]);
    assert.equal(fs.existsSync(`${out}.part`), false);
});

test('download: a refusal is not retried; names are made safe for Windows', async (t) => {
    const dir = tmp(t);
    const api = { authed: async () => json(403, { ok: false, error: '这个镜头不是你的' }) };
    await assert.rejects(download(api, { path: '/x', dir, name: 'a.zip', wait: async () => assert.fail('no wait') }), (e) => e.status === 403 && e.message === '这个镜头不是你的');
    assert.equal(safeName('a/b:c*?.zip'), 'a_b_c__.zip');
    assert.equal(safeName('...'), 'file');
    assert.equal(dispositionName('attachment; filename="x.zip"'), 'x.zip');
});

test('download: a 206 that starts somewhere else than the part ends is not stitched on; it starts again', async (t) => {
    const dir = tmp(t);
    const bytes = crypto.randomBytes(3000);
    const part = partPath(dir, 'a.zip', '/x/download');
    fs.writeFileSync(part, Buffer.alloc(1000, 7));   // 1000 wrong bytes left from somewhere
    const asked = [];
    const api = {
        authed: async (url, opts) => {
            const range = opts.headers.Range || '';
            asked.push(range);
            // the site answers from 0 although 1000 was asked for
            if (range) return new Response(bytes, { status: 206, headers: { 'content-length': '3000', 'content-range': 'bytes 0-2999/3000' } });
            return new Response(bytes, { status: 200, headers: { 'content-length': '3000' } });
        }
    };
    const out = await download(api, { path: '/x/download', dir, name: 'a.zip', wait: async () => {} });
    assert.deepEqual(fs.readFileSync(out), bytes);
    assert.equal(asked[0], 'bytes=1000-');
});

test('upload: a lost answer to finish is asked again (no answer, 408, 429, 5xx); a refusal is not', async (t) => {
    const { finishWithRetry } = require('../src/main/transfers/files');
    const { ApiError } = require('../src/main/net/api');
    const waits = [];
    const wait = async (ms) => { waits.push(ms); };
    let n = 0;
    const answers = [new ApiError(0, 'network', 'timeout'), new ApiError(503, 'http-503'), new ApiError(429, 'http-429'), { ok: true, state: 'checking' }];
    const out = await finishWithRetry(async () => { const a = answers[n++]; if (a instanceof Error) throw a; return a; }, { wait });
    assert.deepEqual(out, { ok: true, state: 'checking' });
    assert.equal(waits.length, 3);
    n = 0;
    await assert.rejects(finishWithRetry(async () => { n += 1; throw new ApiError(409, 'gone'); }, { wait }), (e) => e.status === 409);
    assert.equal(n, 1, 'a refusal is final');
    await assert.rejects(finishWithRetry(async () => { throw new ApiError(0, 'aborted'); }, { wait }), (e) => e.code === 'aborted');
});

test('download: stopped mid-body (the site still sending) ends at once as Stopped, the part kept for a resume', async (t) => {
    const { Stopped } = require('../src/main/transfers/pieces');
    const dir = tmp(t);
    const ctrl = new AbortController();
    const api = {
        authed: async (_url, opts) => {
            const body = new ReadableStream({
                start(c) { c.enqueue(new TextEncoder().encode('first bytes')); },
                // as fetch does: the request's signal ends its body too
                pull(c) { return new Promise((resolve) => opts.signal.addEventListener('abort', () => { c.error(new DOMException('stopped', 'AbortError')); resolve(); }, { once: true })); }
            });
            setTimeout(() => ctrl.abort(), 50);
            return new Response(body, { status: 200, headers: { 'content-length': '100000', 'content-disposition': 'attachment; filename="a.zip"' } });
        }
    };
    const started = Date.now();
    await assert.rejects(download(api, { path: '/g1/work/tasks/t1/download', dir, name: 'a.zip', signal: ctrl.signal }), (e) => e instanceof Stopped);
    assert.ok(Date.now() - started < 5000);
    assert.ok(!fs.existsSync(path.join(dir, 'a.zip')));
});
