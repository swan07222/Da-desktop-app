'use strict';

const { whyOf, wordsFor } = require('./why');

// The site's gates in front of everything else (website: requests, accounts): an account with no password yet is sent to
// /account/password?next=… (GET; a POST answers a plain 403), an admin without two-step sign-in to /account?twofactor=required.
// A download or a call sent there did not fail by itself: the person has to do that step first (the password in the app's own
// step, two-step sign-in on the page it names)
const PASSWORD_GATE = /^\/account\/password(?:[/?#]|$)/;
const PASSWORD_TEXT = /^\s*Set your password first\.?\s*$/i;
const TWO_STEP_GATE = /^\/account\?(?:[^#]*&)?twofactor=required(?:[&#]|$)/;
const GATE_WORDS = {
    'password-needed': { zh: '请先为账号设置密码，然后再试。', en: 'Set a password for your account first, then try again.', page: '/account/password' },
    'two-factor-needed': { zh: '管理员账号需要先开启两步验证，然后再试。', en: 'Admin accounts must turn on two-step sign-in first, then try again.', page: '/account?twofactor=required' }
};

class ApiError extends Error {
    /** @type {number | undefined} */
    retryAfter;
    /** @type {string | undefined} */
    zh;
    /** @type {string | undefined} */
    en;
    /** Why the site could not be reached (code 'network'): see why.js @type {string | undefined} */
    why;

    /** status 0: the site could not be reached (code 'network'), or the call was stopped ('aborted') */
    constructor(status, code, message, data) {
        super(message || code || `HTTP ${status}`);
        this.status = status;
        this.code = code || `http-${status}`;
        this.data = data;
    }
}

/** Worth asking again later: no answer, too slow, too many requests, or the site's own trouble. Not a refusal */
const retryable = (status) => status === 0 || status === 408 || status === 429 || status >= 500;

/** Where a redirect goes: its path, '' when there is none */
function redirectPath(r, base) {
    if (r.status < 300 || r.status >= 400) return '';
    const loc = r.headers.get('location');
    if (!loc) return '';
    // only a page of this site: a redirect to another address is not this site's sign-in or password page
    try {
        const to = new URL(loc, base);
        return to.origin === new URL(base).origin ? to.pathname + to.search : '';
    } catch (_) { return ''; }
}

/** The ApiError(0) for a request that ended early: stopped by its caller ('aborted'), out of time ('timeout'), or the network */
function stopped(e, signal) {
    if (e instanceof ApiError) return e;
    const name = e && e.name;
    // the time limit's reason is a TimeoutError; a stop by the caller is an AbortError
    if ((signal && signal.aborted && name !== 'TimeoutError') || (!signal && name === 'AbortError')) return new ApiError(0, 'aborted');
    // what really went wrong stays with it (Node says it only in .cause): the log has it, and the person gets words that help
    const err = Object.assign(new ApiError(0, 'network', name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : String(e?.message || e)), { cause: e });
    err.why = whyOf(e);
    return Object.assign(err, wordsFor(err.why));
}

// Redirects and rejected media never need their bodies. Buffering them can hold a slot indefinitely.
async function discard(r) {
    try { await r.body?.cancel(); } catch { /* already closed or errored */ }
}

/** Preserve HTTP errors even for malformed JSON. A transport failure must not look like a completed action. */
async function bodyOf(r) {
    if (r.status === 204 || r.status === 205) return '';
    const type = r.headers.get('content-type') || '';
    try {
        return type.toLowerCase().includes('json') ? await r.json() : await r.text();
    } catch (err) {
        if (err instanceof SyntaxError) {
            if (!r.ok) return '';
            throw new ApiError(502, 'bad-answer', 'Invalid JSON response');
        }
        throw stopped(err);
    }
}

/** Enforce the decoded size while streaming, including responses with no Content-Length. */
async function limitedBytes(r, limit) {
    if (Number(r.headers.get('content-length')) > limit) {
        await discard(r);
        return null;
    }
    if (!r.body) return null;
    let size = 0;
    const chunks = [];
    for await (const chunk of r.body) {
        size += chunk.byteLength;
        if (size > limit) return null;
        chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
}

/**
 * A gate the site sent a request to instead of answering it (see PASSWORD_GATE): ApiError 403 'password-needed' |
 * 'two-factor-needed' (data.page: where the person does that step), else null. body: the answer's text, when it was read
 */
function gateOf(r, base, lang = 'zh', body = undefined) {
    const to = redirectPath(r, base);
    const told = r.status === 403 && typeof body === 'string' && PASSWORD_TEXT.test(body);
    const code = told || PASSWORD_GATE.test(to) ? 'password-needed' : TWO_STEP_GATE.test(to) ? 'two-factor-needed' : '';
    if (!code) return null;
    const w = GATE_WORDS[code];
    const e = new ApiError(403, code, lang === 'en' ? w.en : w.zh, { page: w.page });
    e.zh = w.zh;
    e.en = w.en;
    return e;
}

/** An error for a refused answer: the site's own words ({ error, message }) when it gave them */
function errorOf(status, body) {
    // a plain-text answer (the site's gates answer a POST this way): its words, when they are short and not a web page
    if (typeof body === 'string' && body.trim() && body.length <= 500 && !/^\s*</.test(body)) return new ApiError(status, `http-${status}`, body.trim());
    const b = body && typeof body === 'object' ? body : {};
    const code = typeof b.error === 'string' && /^[a-z0-9-]{1,40}$/.test(b.error) ? b.error : `http-${status}`;
    const message = typeof b.message === 'string' && b.message ? b.message
        : typeof b.error === 'string' && b.error ? b.error
            : (b.props && typeof b.props.message === 'string' && b.props.message) || '';
    return new ApiError(status, code, message, b);
}

module.exports = { ApiError, redirectPath, gateOf, stopped, bodyOf, errorOf, discard, limitedBytes, retryable };
