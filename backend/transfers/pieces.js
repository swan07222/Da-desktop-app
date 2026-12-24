// @ts-check
'use strict';

// Resumable uploads, as the website's own pages send them (frontend/app/src/core/upload.ts, sendPieces): a file goes up in
// pieces (PUT …?offset=N, raw bytes, X-Piece-SHA256) and the server answers with how much it holds. A 409 (the server holds a
// different amount) carries on from there; a dropped piece waits and is sent again, so nothing already sent is sent twice.
// Kept apart from Electron and the network (read / put are passed in) so it can be tested (test/pieces.test.js).

const crypto = require('crypto');

// Waits after a dropped piece; the last one repeats until the network comes back (or the upload is cancelled)
const WAITS = [3, 5, 10, 20, 30, 60];
const MAX_TRIES = 30;
const MAX_STALLS = 3;
/** Bytes at the start of a file the server checks against the hash sent when the upload starts (upload-sessions.js HEAD_BYTES) */
const HEAD_BYTES = 1024 * 1024;

/** The upload was cancelled (the signal was aborted) */
class Stopped extends Error {}
/** Ended because it was stopped, not because it failed (Stopped, or a transfer stopped while waiting its turn) */
const isStopped = (err) => err instanceof Stopped || Boolean(err && err.stopped);
/** The pieces could not go up: status is the server's refusal, or 0 when the connection stayed lost; said: the server's own
 *  reason ({ error } in its answer) */
class PieceError extends Error {
    constructor(status, said = '') {
        super(said || (status ? `HTTP ${status}` : 'connection lost'));
        this.status = status;
        this.said = said;
    }
}

/** Answers that sending the same piece again cannot change: a refusal (4xx, but not a timeout or "too many"), the disk being
 *  full (507) or the piece too large (413). Everything else (dropped, 5xx while the server restarts) is waited out and resent */
const finalStatus = (status) => status === 507 || status === 413 || (status >= 400 && status < 500 && status !== 408 && status !== 429);

const sha256Hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** Waits ms, or less when signal is aborted (then throws Stopped) */
function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new Stopped());
        const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); };
        const timer = setTimeout(() => { done(); resolve(undefined); }, ms);
        const stop = () => { done(); reject(new Stopped()); };
        signal?.addEventListener('abort', stop, { once: true });
    });
}

/**
 * Sends the file from `from` to its end. Resolves with the bytes the server holds; throws Stopped or PieceError.
 *   size: the file's size; chunk: the piece size the server asked for
 *   read(offset, length) → Buffer: the piece's bytes (may fail for a moment: waited for like a dropped send)
 *   put(offset, bytes, sha) → { status, received?, error? }: status 0 when the connection dropped
 *   onProgress(received, sending), onBack(), onRetry(seconds, received); wait(ms, signal): for tests
 */
async function sendPieces(o) {
    const validOffset = n => Number.isSafeInteger(n) && n >= 0 && n <= o.size;
    if (!Number.isSafeInteger(o.size) || !validOffset(o.from) || !Number.isSafeInteger(o.chunk) || o.chunk <= 0) {
        throw new PieceError(502, 'Invalid upload range');
    }
    const wait = o.wait || sleep;
    let done = o.from;
    let tries = 0;
    // Count only rewinds and stalls until we pass the previous high point. Catching up can take many chunks.
    let furthest = done;
    let stalled = 0;
    while (done < o.size) {
        if (o.signal?.aborted) throw new Stopped();
        const from = done;
        const length = Math.min(o.size, from + o.chunk) - from;
        let piece = null;
        let sha = '';
        try {
            piece = await o.read(from, length);
            sha = o.pieceHash === false ? '' : sha256Hex(piece);
        } catch (_) {
            piece = null;
        }
        if (o.signal?.aborted) throw new Stopped();
        let result;
        if (!piece) result = { status: 0 };
        else {
            o.onProgress?.(from, 0);
            try {
                result = await o.put(from, piece, sha);
            } catch (_) {
                result = { status: 0 };
            }
        }
        if (o.signal?.aborted) throw new Stopped();
        if (result.status === 200 || result.status === 409) {
            if (!validOffset(result.received)) throw new PieceError(result.status === 409 ? 409 : 502, result.error || 'Invalid upload offset');
            if (result.received > furthest) {
                furthest = result.received;
                stalled = 0;
            } else if (result.received <= from && ++stalled > MAX_STALLS) {
                throw new PieceError(409, result.error || '');
            }
            done = result.received;
            if (tries) o.onBack?.();
            tries = 0;
            o.onProgress?.(done, 0);
            continue;
        }
        if (finalStatus(result.status)) throw new PieceError(result.status, result.error || '');
        // dropped or the server is busy: wait and send the same piece again
        tries += 1;
        if (tries > MAX_TRIES) throw new PieceError(0);
        const seconds = WAITS[Math.min(tries - 1, WAITS.length - 1)];
        o.onRetry?.(seconds, done);
        await wait(seconds * 1000, o.signal);
    }
    return done;
}

module.exports = { sendPieces, finalStatus, sha256Hex, sleep, Stopped, isStopped, PieceError, WAITS, MAX_TRIES, HEAD_BYTES };
