'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { uploadResult, download, finishVerdict, safeName, dispositionName, partPath } = require('../backend/transfers/files');
const { PieceError } = require('../backend/transfers/pieces');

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
    await assert.rejects(uploadResult(api, { org: 'g', taskId: 't', file }), (e) => e instanceof PieceError && e.status === 413 && e.message === 'too large');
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
                    start(c) { c.enqueue(bytes.subarray(0, 2000)); },
                    pull(c) { c.error(new Error('reset')); }
                }, { highWaterMark: 0 });
                return new Response(stream, { status: 200, headers: { 'content-length': '5000', etag: '"shot-1"', 'content-disposition': "attachment; filename*=UTF-8''SH010%20%E9%95%9C%E5%A4%B4.zip" } });
            }
            assert.equal(opts.headers['If-Range'], '"shot-1"');
            const from = Number(/bytes=(\d+)-/.exec(range)[1]);
            return new Response(bytes.subarray(from), { status: 206, headers: { etag: '"shot-1"', 'content-length': String(5000 - from), 'content-range': `bytes ${from}-4999/5000` } });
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
    fs.writeFileSync(part + '.json', JSON.stringify({ version: 'one', total: 3000 }));
    fs.writeFileSync(part, Buffer.alloc(1000, 7));   // 1000 wrong bytes left from somewhere
    const asked = [];
    const api = {
        authed: async (url, opts) => {
            const range = opts.headers.Range || '';
            asked.push(range);
            // the site answers from 0 although 1000 was asked for
            if (range) return new Response(bytes, { status: 206, headers: { 'x-m3d-version': 'one', 'content-length': '3000', 'content-range': 'bytes 0-2999/3000' } });
            return new Response(bytes, { status: 200, headers: { 'content-length': '3000' } });
        }
    };
    const out = await download(api, { path: '/x/download', dir, name: 'a.zip', wait: async () => {} });
    assert.deepEqual(fs.readFileSync(out), bytes);
    assert.equal(asked[0], 'bytes=1000-');
});

test('upload: a lost answer to finish is asked again (no answer, 408, 429, 5xx); a refusal is not', async (t) => {
    const { finishWithRetry } = require('../backend/transfers/files');
    const { ApiError } = require('../backend/net/api');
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
    n = 0;
    await assert.rejects(finishWithRetry(async () => { n += 1; throw Object.assign(new Error('ours'), { status: 503 }); }, { wait }), /ours/);
    assert.equal(n, 1, 'an error that is not the site\'s is not asked again');
});

test('upload: an answer that names no upload is refused, never put into an address', async (t) => {
    const file = path.join(tmp(t), 'a.zip');
    fs.writeFileSync(file, 'zip');
    for (const answer of [null, '', {}, { id: 7 }, { id: '' }, { id: '../x' }, { id: 'a/b' }, { id: 'x'.repeat(121) }]) {
        const api = { call: async () => answer, authed: async () => assert.fail('no piece is sent') };
        await assert.rejects(uploadResult(api, { org: 'g', taskId: 't', file }), (e) => e.status === 500 && e.code === 'bad-answer', JSON.stringify(answer));
    }
});

test('download: stopped mid-body (the site still sending) ends at once as Stopped, the part kept for a resume', async (t) => {
    const { Stopped } = require('../backend/transfers/pieces');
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

test('resume rejects changed versions and restarts unverified partial files', async (t) => {
    for (const known of [true, false]) {
        const dir = tmp(t);
        const part = partPath(dir, 'shot.zip', '/shot');
        fs.writeFileSync(part, 'OLD');
        if (known) fs.writeFileSync(part + '.json', JSON.stringify({ version: '1', total: 6 }));
        const requests = [];
        const api = { authed: async (_, { headers }) => {
            requests.push(headers.Range);
            if (headers.Range) return new Response('456', { status: 206, headers: { 'content-range': 'bytes 3-5/6', 'x-m3d-version': '2' } });
            return new Response('123456', { headers: { 'x-m3d-version': '2' } });
        } };
        const file = await download(api, { dir, name: 'shot.zip', path: '/shot', wait: async () => {} });
        assert.deepEqual(requests, known ? ['bytes=3-', undefined] : [undefined]);
        assert.equal(fs.readFileSync(file, 'utf8'), '123456');
        assert.deepEqual(fs.readdirSync(dir), ['shot.zip']);
    }
});

test('malformed range responses back off and stop at the retry limit', async (t) => {
    const { MAX_TRIES } = require('../backend/transfers/pieces');
    let requests = 0;
    const waits = [];
    const api = { authed: async () => {
        assert.ok(++requests <= MAX_TRIES + 1);
        return new Response('x', { status: 206, headers: { 'content-range': 'bytes 2-2/3' } });
    } };
    await assert.rejects(download(api, { path: '/x', dir: tmp(t), wait: async (ms) => waits.push(ms) }), { code: 'network' });
    assert.equal(waits.length, MAX_TRIES);
    assert.ok(waits.every(ms => ms > 0));
});

test('a header timeout retries without limiting the duration of a healthy download', async (t) => {
    const { ApiError } = require('../backend/net/api');
    let calls = 0;
    const api = { authed: async (_, { signal }) => {
        if (++calls === 1) return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new ApiError(0, 'aborted'))));
        return new Response('ok');
    } };
    const file = await download(api, { path: '/x', dir: tmp(t), headerTimeout: 10, wait: async () => {} });
    assert.equal(fs.readFileSync(file, 'utf8'), 'ok');
    assert.equal(calls, 2);
});

test('a 416 for a stale partial file restarts and verifies the expected checksum', async (t) => {
    const dir = tmp(t);
    fs.writeFileSync(partPath(dir, 'shot.zip', '/shot'), 'wrong bytes');
    const requests = [];
    const api = { authed: async (_, { headers }) => {
        requests.push(headers.Range);
        return headers.Range ? new Response(null, { status: 416 }) : new Response('new');
    } };
    const file = await download(api, { path: '/shot', dir, name: 'shot.zip', sha256: sha('new'), wait: async () => {} });
    assert.equal(fs.readFileSync(file, 'utf8'), 'new');
    assert.deepEqual(requests, ['bytes=11-', undefined]);
});

test('insufficient space stops before a partial file is truncated', async (t) => {
    const dir = tmp(t);
    const part = partPath(dir, 'shot.zip', '/shot');
    fs.writeFileSync(part, 'old');
    const api = { authed: async () => new Response('new data', { headers: { 'content-length': '8' } }) };
    await assert.rejects(download(api, { path: '/shot', dir, name: 'shot.zip',
        statfs: async () => ({ bsize: 1, bavail: 2 }) }), { code: 'disk-full' });
    assert.equal(fs.readFileSync(part, 'utf8'), 'old');
});

test('resuming an upload refuses a replacement ZIP before contacting the site', async (t) => {
    const file = path.join(tmp(t), 'shot.zip');
    fs.writeFileSync(file, 'original');
    const original = fs.statSync(file);
    fs.writeFileSync(file, 'replacement');
    await assert.rejects(uploadResult({}, { file, original, org: 'g', taskId: 't' }), { code: 'file-changed' });
});

test('a paused task upload reopens at the confirmed server offset and finishes only once', async t => {
    const { createTransferFlow } = require('../backend/transfers/transferflow');
    const dir = tmp(t);
    const file = path.join(dir, 'shot.zip');
    fs.writeFileSync(file, crypto.randomBytes(3 * 1024 * 1024));
    const server = uploadServer();
    const put = server.api.authed;
    const call = server.api.call;
    let finishes = 0, starts = 0;
    let pending;
    const interrupted = new Promise(resolve => { pending = resolve; });
    server.api.account = () => null;
    server.api.call = async (...args) => {
        if (args[1].endsWith('/finish')) finishes++;
        else starts++;
        return call(...args);
    };
    server.api.authed = async (url, opts) => {
        const result = await put(url, opts);
        if (server.pieces.length !== 1) return result;
        pending();
        return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(opts.signal.reason), { once: true }));
    };
    const completed = Promise.withResolvers();
    const flow = createTransferFlow({
        api: server.api, settings: { get: (_, fallback) => fallback }, refreshTray() {}, T: () => ({}),
        send: (_, x) => {
            if (x.state === 'done') completed.resolve();
            if (x.state === 'failed' || x.state === 'stopped') completed.reject(new Error(x.state));
        }
    }, { powerSaveBlocker: { start: () => 1, stop() {} }, Notification: { isSupported: () => false } });
    const { id } = flow.startUpload('g', 't', file);
    await interrupted;
    assert.ok(flow.pauseTransfer(id, true));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(finishes, 0);
    assert.ok(flow.pauseTransfer(id, false));
    await completed.promise;
    assert.equal(starts, 2);
    assert.equal(finishes, 1);
    assert.deepEqual(server.pieces.map(x => x.offset), [0, 1048576, 2097152]);
});

test('an upload whose ZIP is gone (chosen again by Retry), or that runs already, is refused in both languages', async (t) => {
    const { createTransferFlow } = require('../backend/transfers/transferflow');
    const dir = tmp(t);
    const file = path.join(dir, 'p1_t001-1.zip');
    fs.writeFileSync(file, 'zip');
    const server = { calls: 0, call: () => { server.calls++; return new Promise(() => {}); }, account: () => null };
    const flow = createTransferFlow({
        api: server, settings: { get: (_, fallback) => fallback }, refreshTray() {}, T: () => ({}), send() {}
    }, { powerSaveBlocker: { start: () => 1, stop() {} }, Notification: { isSupported: () => false } });
    const words = (code) => (err) => err.code === code && /[\u4e00-\u9fff]/.test(err.zh) && !/ENOENT/.test(err.en);
    assert.throws(() => flow.startUpload('g', 't', path.join(dir, 'gone.zip')), words('no-file'));
    assert.equal(flow.transferList.list().length, 0);
    flow.startUpload('g', 't', file);
    assert.throws(() => flow.startUpload('g', 't', file), words('already-uploading'));
    flow.stopForSignOut();
});

test('a changed Studio ZIP is rejected before the upload session starts', async (t) => {
    const file = path.join(tmp(t), 'p1_t001-1.zip');
    fs.writeFileSync(file, 'replaced');
    await assert.rejects(uploadResult({}, {
        file, original: fs.statSync(file), org: 'g', taskId: 't', fields: { expectedZip: sha('approved') }
    }), { code: 'file-changed' });
});

/** A stored file as the site sends it (Express): a weak ETag and its date, Range with If-Range, cut after `cut` bytes */
function flakyFile({ data, cut, changed = () => false }) {
    const s = { ranges: [] };
    const stamp = (n) => ({ etag: `W/"${data.length}-${n}"`, 'last-modified': new Date(Date.UTC(2026, 11, n)).toUTCString() });
    s.api = { authed: async (_, { headers }) => {
        const now = stamp(changed() ? 2 : 1);
        s.ranges.push(headers.Range);
        const from = headers.Range && headers['If-Range'] === now['last-modified'] ? Number(/\d+/.exec(headers.Range)[0]) : 0;
        const body = new ReadableStream({
            start(c) { c.enqueue(data.subarray(from, from + cut)); },
            pull(c) { if (from + cut >= data.length) c.close(); else c.error(new Error('dropped')); }
        });
        return new Response(body, from
            ? { status: 206, headers: { ...now, 'content-range': `bytes ${from}-${data.length - 1}/${data.length}`, 'content-length': String(data.length - from) } }
            : { headers: { ...now, 'content-length': String(data.length) } });
    } };
    return s;
}

test('download: a file with a weak ETag and a date is carried on, and a connection that drops often but moves on finishes', async (t) => {
    const { MAX_TRIES } = require('../backend/transfers/pieces');
    const drops = MAX_TRIES * 2;
    const data = crypto.randomBytes(drops * 100 + 50);
    const s = flakyFile({ data, cut: 100 });
    const waits = [];
    const file = await download(s.api, { path: '/shot', dir: tmp(t), name: 'shot.zip', wait: async (ms) => { waits.push(ms); } });
    assert.deepEqual(fs.readFileSync(file), data);
    assert.equal(s.ranges.length, drops + 1);
    assert.equal(s.ranges[1], 'bytes=100-');
    assert.ok(waits.every((ms) => ms === waits[0]), 'each piece that arrives starts the waits again');
});

test('download: a file replaced between two drops starts again, never stitched together', async (t) => {
    const data = crypto.randomBytes(300);
    const s = flakyFile({ data, cut: 200, changed: () => s.ranges.length >= 1 });
    const file = await download(s.api, { path: '/shot', dir: tmp(t), name: 'shot.zip', wait: async () => {} });
    assert.deepEqual(fs.readFileSync(file), data);
    // the changed date is refused by If-Range: a whole answer, and only then on from what that one brought
    assert.deepEqual(s.ranges, [undefined, 'bytes=200-', 'bytes=200-']);
});
