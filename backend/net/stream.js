'use strict';

// A picture, video or voice message read from the site as it is shown. How long it takes in all does not matter (a video is read
// as it plays, and may be paused): only an answer that does not begin, or stops coming while it is waited for, ends it.

const { ApiError } = require('./response');

const HEADER_MS = 30_000;
const IDLE_MS = 60_000;

/**
 * api.authed(path) with a deadline for the answer's start, and one for each next part of its body. → Response
 * @param {{ authed: Function }} api @param {string} path
 * @param {{ signal?: AbortSignal, headers?: Record<string, string>, headerMs?: number, idleMs?: number }} [options]
 */
async function openStream(api, path, { signal, headers = {}, headerMs = HEADER_MS, idleMs = IDLE_MS } = {}) {
    const late = new AbortController();
    const timer = setTimeout(() => late.abort(new DOMException('no answer', 'TimeoutError')), headerMs);
    let r;
    try {
        r = await api.authed(path, { headers, timeoutMs: 0, signal: signal ? AbortSignal.any([signal, late.signal]) : late.signal });
    } finally { clearTimeout(timer); }
    if (!r.ok || !r.body) return r;
    const reader = r.body.getReader();
    const body = new ReadableStream({
        async pull(c) {
            let idle;
            try {
                // the clock runs only while something is waited for: a paused video asks for nothing
                const { done, value } = await Promise.race([
                    reader.read(),
                    new Promise((_, reject) => { idle = setTimeout(() => reject(new ApiError(0, 'network', 'timeout')), idleMs); })
                ]);
                if (done) c.close();
                else c.enqueue(value);
            } catch (err) {
                reader.cancel(err).catch(() => {});
                c.error(err);
            } finally { clearTimeout(idle); }
        },
        cancel(reason) { return reader.cancel(reason); }
    }, { highWaterMark: 0 });
    return new Response(body, { status: r.status, headers: r.headers });
}

module.exports = { openStream };
