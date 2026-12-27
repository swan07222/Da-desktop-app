'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { sendPieces, finalStatus, sha256Hex, Stopped, PieceError, WAITS } = require('../backend/transfers/pieces');

const data = Buffer.from('abcdefghijklmnopqrstuvwxyz0123456789');
const read = async (o, n) => data.subarray(o, o + n);
const noWait = (waits) => async (ms) => { waits.push(ms / 1000); };

test('sends every piece with its SHA-256 and resolves with the size', async () => {
    const puts = [];
    const done = await sendPieces({
        size: data.length, from: 0, chunk: 10, read, wait: noWait([]),
        put: async (offset, bytes, sha) => { puts.push([offset, bytes.length]); assert.equal(sha, sha256Hex(bytes)); return { status: 200, received: offset + bytes.length }; }
    });
    assert.equal(done, data.length);
    assert.deepEqual(puts, [[0, 10], [10, 10], [20, 10], [30, 6]]);
});

test('starts from what the server already holds', async () => {
    const puts = [];
    await sendPieces({ size: data.length, from: 30, chunk: 10, read, put: async (o, b) => { puts.push(o); return { status: 200, received: o + b.length }; } });
    assert.deepEqual(puts, [30]);
});

test('409 carries on from the amount the server holds', async () => {
    const puts = [];
    let first = true;
    await sendPieces({
        size: data.length, from: 0, chunk: 10, read,
        put: async (o, b) => {
            puts.push(o);
            if (first) { first = false; return { status: 409, received: 20 }; }
            return { status: 200, received: o + b.length };
        }
    });
    assert.deepEqual(puts, [0, 20, 30]);
});

test('a dropped piece waits 3, 5, 10, 20, 30, 60, 60 … seconds and is sent again', async () => {
    const waits = [];
    let fails = 8;
    const retries = [];
    let back = 0;
    await sendPieces({
        size: 10, from: 0, chunk: 10, read, wait: noWait(waits), onRetry: (s) => retries.push(s), onBack: () => back++,
        put: async (o, b) => (fails-- > 0 ? { status: fails % 2 ? 0 : 503 } : { status: 200, received: o + b.length })
    });
    assert.deepEqual(waits, [...WAITS, 60, 60]);
    assert.deepEqual(retries, waits);
    assert.equal(back, 1);
});

test('final answers stop at once: 507, 413 and 4xx other than 408 / 429', async () => {
    for (const s of [507, 413, 400, 401, 403, 404, 410]) assert.equal(finalStatus(s), true, String(s));
    for (const s of [0, 408, 429, 500, 502, 503]) assert.equal(finalStatus(s), false, String(s));
    await assert.rejects(
        sendPieces({ size: 10, from: 0, chunk: 10, read, put: async () => ({ status: 507, error: 'disk full' }) }),
        (e) => e instanceof PieceError && e.status === 507 && e.message === 'disk full'
    );
});

test('a 409 that keeps the server where it was stops after a few tries', async () => {
    let n = 0;
    await assert.rejects(
        sendPieces({ size: 10, from: 0, chunk: 10, read, put: async () => { n++; return { status: 409, received: 0, error: 'piece damaged' }; } }),
        (e) => e instanceof PieceError && e.status === 409
    );
    assert.equal(n, 4);
});

test('cancelling stops while waiting', async () => {
    const ctrl = new AbortController();
    const p = sendPieces({ size: 10, from: 0, chunk: 10, read, signal: ctrl.signal, put: async () => ({ status: 0 }) });
    setTimeout(() => ctrl.abort(), 30);
    await assert.rejects(p, (e) => e instanceof Stopped);
});

test('invalid offsets and stalled successful replies never finish the upload or loop', async () => {
    for (const received of [-1, 1.5, 11, 0]) {
        let puts = 0;
        const result = sendPieces({
            size: 10, from: 0, chunk: 10, read,
            put: async () => ({ status: 200, received: ++puts > 5 ? 10 : received })
        });
        await assert.rejects(result, PieceError);
        assert.ok(puts <= 4);
    }
    await assert.rejects(sendPieces({ size: 10, from: 11, chunk: 10, read }), PieceError);
});

test('a 409 can rewind by several chunks while the client catches up', async () => {
    const offsets = [];
    const done = await sendPieces({
        size: data.length, from: 30, chunk: 5, read,
        put: async (offset, bytes) => {
            offsets.push(offset);
            return offsets.length === 1 ? { status: 409, received: 0 } : { status: 200, received: offset + bytes.length };
        }
    });
    assert.equal(done, data.length);
    assert.deepEqual(offsets, [30, 0, 5, 10, 15, 20, 25, 30, 35]);
});

test('repeated conflicts cannot send the same two pieces forever', async () => {
    let puts = 0;
    await assert.rejects(sendPieces({
        size: 10, from: 0, chunk: 5, read,
        put: async offset => {
            if (++puts > 10) return { status: 200, received: 10 };
            return offset === 0 ? { status: 200, received: 5 } : { status: 409, received: 0 };
        }
    }), e => e instanceof PieceError && e.status === 409);
});
