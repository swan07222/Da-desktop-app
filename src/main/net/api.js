'use strict';

// The website's API, called from the main process only (Node fetch): the window never talks to the network itself.
// Requests count as the desktop app on the site (modules/accounts/app-client.js): X-M3D-Client and the app's user agent, no
// Origin header (Node's fetch sends none) and no cookies. Tokens come in JSON bodies: the access token stays in memory, the
// refresh token is kept by `store` (encrypted with safeStorage, src/main/net/session-store.js). A request answered 401 (or sent
// on to the sign-in page, the way the site's pages answer a signed-out visitor) refreshes once, one refresh for all requests
// at a time, and is sent again.
// Kept apart from Electron so it can be tested with a stub fetch (test/api.test.js).

const LOGIN = /^\/login(?:[/?#]|$)/;
const START = /^\/start(?:[/?#]|$)/;
// Signed out, the app is an offline tasker (MERGE.md): it makes no request at all, except the sign-in steps the person starts
// (these addresses) and what a caller marks { anyway: true } because the person pressed it (Check for updates)
const SIGN_IN = /^\/api\/v1\/auth\/(?:login|two-factor|code|code\/resend|code\/verify|join)$/;
// The site's gates in front of everything else (website: requests, accounts): an account with no password yet is sent to
// /account/password?next=… (GET; a POST answers a plain 403), an admin without two-step sign-in to /account?twofactor=required.
// A download or a call sent there did not fail by itself: the person has to do that step first (on the page it names)
const PASSWORD_GATE = /^\/account\/password(?:[/?#]|$)/;
const TWO_STEP_GATE = /^\/account\?(?:[^#]*&)?twofactor=required(?:[&#]|$)/;
const GATE_WORDS = {
    'password-needed': { zh: '请先为账号设置密码，然后再试。', en: 'Set a password for your account first, then try again.', page: '/account/password' },
    'two-factor-needed': { zh: '管理员账号需要先开启两步验证，然后再试。', en: 'Admin accounts must turn on two-step sign-in first, then try again.', page: '/account?twofactor=required' }
};

class ApiError extends Error {
    /** status 0: the site could not be reached (code 'network'), or the call was stopped ('aborted') */
    constructor(status, code, message, data) {
        super(message || code || `HTTP ${status}`);
        this.status = status;
        this.code = code || `http-${status}`;
        this.data = data;
    }
}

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

/** The answer's body: JSON when it says so, else text ('' when it cannot be read) */
/** The ApiError(0) for a request that ended early: stopped by its caller ('aborted'), out of time ('timeout'), or the network */
function stopped(e, signal) {
    if (e instanceof ApiError) return e;
    const name = e && e.name;
    // the time limit's reason is a TimeoutError; a stop by the caller is an AbortError
    if ((signal && signal.aborted && name !== 'TimeoutError') || (!signal && name === 'AbortError')) return new ApiError(0, 'aborted');
    return new ApiError(0, 'network', name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : String(e?.message || e));
}

/** The answer's body (JSON or text; '' when it is not readable). A stop or the time limit mid-body throws ApiError(0) */
async function bodyOf(r) {
    const type = r.headers.get('content-type') || '';
    try {
        if (type.includes('json')) return await r.json();
        return await r.text();
    } catch (e) {
        if (e && (e.name === 'AbortError' || e.name === 'TimeoutError')) throw stopped(e);
        return '';
    }
}

/**
 * A gate the site sent a request to instead of answering it (see PASSWORD_GATE): ApiError 403 'password-needed' |
 * 'two-factor-needed' (data.page: where the person does that step), else null
 */
function gateOf(r, base, lang = 'zh') {
    const to = redirectPath(r, base);
    const code = PASSWORD_GATE.test(to) ? 'password-needed' : TWO_STEP_GATE.test(to) ? 'two-factor-needed' : '';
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

/**
 * fetch: the fetch to use (tests pass a stub); site(): the site's address; version: the app's version; lang(): 'zh' | 'en';
 * store: { load(): { refresh, account } | null, save(value), clear() }; onSignedOut(): the sign-in ended (refused refresh)
 */
function createApi({ fetch: doFetch = globalThis.fetch, site, version, os = 'Windows', lang = () => 'zh', store, onSignedOut = () => {}, onReached = () => {} }) {
    let access = '';
    let account = null;
    let refreshing = null;
    // A refresh keeps the current session. Logout and fresh sign-in invalidate all earlier work.
    let lifetime = new AbortController();
    function rotate() {
        const previous = lifetime;
        lifetime = new AbortController();
        refreshing = null;
        previous.abort();
    }
    function checkSession(started) {
        if (started !== lifetime) throw new ApiError(401, 'signed-out');
    }

    const clientHeaders = () => ({
        'X-M3D-Client': `desktop/${version}`,
        'User-Agent': `Model3D-Desktop/${version} (${os})`,
        'Accept-Language': lang() === 'en' ? 'en' : 'zh-CN',
        // The site picks the page language from this cookie only (request-lang.js), never from Accept-Language: without it
        // every page comes back Chinese and undoes the switch to English. It is the only cookie the app sends.
        Cookie: `m3d_lang=${lang() === 'en' ? 'en' : 'zh'}`
    });

    /**
     * One request, as is: no refresh. timeoutMs 0: no time limit (downloads keep their own idle timer). Throws ApiError(0) when
     * the site cannot be reached
     */
    async function raw(path, { method = 'GET', headers = {}, body, signal, timeoutMs = 30_000, auth = true, anyway = false } = {}) {
        if (!anyway && !isSignedIn() && !SIGN_IN.test(String(path).split('?')[0])) throw new ApiError(0, 'offline-mode', 'Not signed in: the app works offline');
        const base = site();
        if (!base) throw new ApiError(0, 'no-site', 'No site address');
        if (signal && signal.aborted) throw new ApiError(0, 'aborted');
        // the caller's signal and the time limit stay on the answer's body too: a stop or a site that stalls mid-body ends the read
        const parts = [lifetime.signal, signal, timeoutMs ? AbortSignal.timeout(timeoutMs) : null].filter(Boolean);
        const linked = parts.length ? AbortSignal.any(parts) : undefined;
        // a body given as a function (a streamed file): each try reads it afresh
        if (typeof body === 'function') body = body();
        try {
            const res = await doFetch(base + path, {
                method, body, redirect: 'manual', signal: linked,
                headers: { ...clientHeaders(), Accept: 'application/json', ...(auth && access ? { Authorization: `Bearer ${access}` } : {}), ...headers },
                ...(body && typeof body.getReader === 'function' ? { duplex: 'half' } : {})
            });
            try { onReached(); } catch (_) { /* only a signal */ }
            return res;
        } catch (e) {
            throw stopped(e, signal);
        }
    }

    /** Signed in (or a kept sign-in to resume): only then does the app use the network on its own */
    function isSignedIn() {
        if (access) return true;
        try { return Boolean(store.load()?.refresh); } catch (_) { return false; }
    }

    const signedOutAnswer = (r) => r.status === 401 || LOGIN.test(redirectPath(r, site()));

    function keep(body, fresh = false) {
        access = body.accessToken || '';
        if (body.account) account = body.account;
        const kept = fresh ? {} : store.load() || {};
        // a refresh within the site's grace time answers without a new refresh token: the one kept stays
        store.save({ refresh: body.refreshToken || kept.refresh || '', account: account || kept.account || null });
        return account;
    }

    function forget() {
        rotate();
        access = '';
        account = null;
        refreshing = null;
        store.clear();
    }

    /** Swap the kept refresh token for new tokens. False when the sign-in is over; throws ApiError(0) when offline */
    function refresh() {
        if (refreshing) return refreshing;
        const started = lifetime;
        const run = (async () => {
            const token = store.load()?.refresh;
            if (!token) {
                if (access) { forget(); try { onSignedOut(); } catch (_) { /* only a signal */ } }
                return false;
            }
            const r = await raw('/api/v1/auth/refresh', {
                method: 'POST', auth: false, anyway: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: token })
            });
            const body = await bodyOf(r);
            // signed out while it ran: its answer belongs to a session that is over
            if (started !== lifetime) return false;
            if (r.status === 401 || r.status === 400) {
                forget();
                // every caller (a request, the live socket) learns the sign-in ended, once
                try { onSignedOut(); } catch (_) { /* only a signal */ }
                return false;
            }
            if (!r.ok || !body || !body.accessToken) throw errorOf(r.status, body);
            keep(body);
            return true;
        })().catch((err) => {
            if (started !== lifetime) return false;
            throw err;
        }).finally(() => { if (refreshing === run) refreshing = null; });
        refreshing = run;
        return run;
    }

    /** A signed-in request: refreshes once on 401 (or a redirect to the sign-in page) and sends it again */
    async function authed(path, opts = {}) {
        const started = lifetime;
        if (!access && store.load()?.refresh) {
            const still = await refresh().catch((e) => { if (e.status === 0) throw e; return true; });
            checkSession(started);
            if (!still) throw new ApiError(401, 'signed-out');      // refresh() told onSignedOut
        }
        let r = await raw(path, opts);
        checkSession(started);
        if (signedOutAnswer(r)) {
            await drain(r);
            checkSession(started);
            if (!(await refresh())) throw new ApiError(401, 'signed-out');
            checkSession(started);
            r = await raw(path, opts);
            checkSession(started);
            if (signedOutAnswer(r)) {
                await drain(r);
                checkSession(started);
                forget();
                onSignedOut();
                throw new ApiError(401, 'signed-out');
            }
        }
        // a pending account (joined, not approved yet) is sent to /start by the site's pages
        if (START.test(redirectPath(r, site()))) {
            await drain(r);
            throw new ApiError(403, 'pending');
        }
        return r;
    }

    async function drain(r) {
        try { await r.arrayBuffer(); } catch (_) { /* already gone */ }
    }

    /** JSON in (object, URLSearchParams or FormData) and JSON out */
    async function call(method, path, data, opts = {}) {
        const started = lifetime;
        const json = data !== undefined && typeof data !== 'function' && !(data instanceof URLSearchParams) && !(typeof FormData !== 'undefined' && data instanceof FormData);
        const r = await authed(path, {
            ...opts, method,
            headers: { ...(json ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) },
            body: data === undefined ? undefined : json ? JSON.stringify(data) : data
        });
        const gate = gateOf(r, site(), lang());
        if (gate) { await drain(r); throw gate; }
        const body = await bodyOf(r);
        checkSession(started);
        if (!r.ok || (body && body.ok === false)) throw errorOf(r.status, body);
        return body;
    }

    /**
     * A site page's data: GET with X-M3D-Page: 1 → { page, title, props }. The site answers every page as JSON this way
     * (app/web/react-pages.js); a page the account may not open answers 403 (no-access)
     */
    async function page(path) {
        const started = lifetime;
        const r = await authed(path, { headers: { 'X-M3D-Page': '1' } });
        const gate = gateOf(r, site(), lang());
        if (gate) { await drain(r); throw gate; }
        const body = await bodyOf(r);
        checkSession(started);
        if (r.status >= 300 && r.status < 400) throw new ApiError(404, 'moved');
        if (!r.ok || !body || typeof body !== 'object') throw errorOf(r.status, body);
        if (body.page === 'no-access') throw new ApiError(403, 'no-access');
        return body;
    }

    /**
     * A form the site answers with a redirect to a page that says how it went (?msg= / ?ok= or ?err=): claim, release, brief
     * feedback and samples. → { ok, message }
     */
    async function form(path, data, opts = {}) {
        const started = lifetime;
        const r = await authed(path, { method: 'POST', body: data, timeoutMs: opts.timeoutMs ?? 30_000, signal: opts.signal });
        const gate = gateOf(r, site(), lang());
        if (gate) { await drain(r); throw gate; }
        const to = redirectPath(r, site());
        if (to) {
            await drain(r);
            checkSession(started);
            const q = new URL(to, 'http://x').searchParams;
            const err = q.get('err');
            return { ok: !err, message: err ? err.split(' | ')[0] : q.get('msg') || '', done: q.get('ok') || '' };
        }
        const body = await bodyOf(r);
        checkSession(started);
        if (!r.ok || (body && body.ok === false)) throw errorOf(r.status, body);
        return { ok: true, message: (body && typeof body === 'object' && body.message) || '' };
    }

    // ---------- Signing in ----------
    async function post(path, data) {
        const started = lifetime;
        const r = await raw(path, { method: 'POST', auth: false, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
        const body = await bodyOf(r);
        checkSession(started);
        return { r, body, started };
    }
    /** A sign-in answer: { account }, or { pendingToken } when the two-step code is needed next */
    function signedIn({ r, body, started }) {
        checkSession(started);
        if (body && body.error === 'two-factor-required' && body.pendingToken) return { pendingToken: body.pendingToken };
        if (!r.ok || !body || !body.accessToken) {
            const e = errorOf(r.status, body);
            const wait = Number(r.headers.get('retry-after'));
            if (wait > 0) e.retryAfter = wait;
            throw e;
        }
        if (isSignedIn()) {
            forget();
            onSignedOut();
        } else rotate();
        account = null;
        return { account: keep(body, true) };
    }
    /** An email-code step: { verifyToken, sentTo } */
    function codeStep({ r, body }) {
        if (!r.ok || !body || body.ok === false || !body.verifyToken) throw errorOf(r.status, body);
        return { verifyToken: body.verifyToken, sentTo: body.sentTo || '' };
    }

    return {
        clientHeaders,
        /** the gate a request was sent to (see gateOf), for callers reading answers themselves (downloads) */
        gate: (r) => gateOf(r, site(), lang()),
        signedIn: isSignedIn,
        sessionSignal: () => lifetime.signal,
        downloadScope: () => JSON.stringify([site(), account?.id || store.load()?.account?.id || '']),
        accessToken: () => access,
        account: () => account,
        raw,
        authed,
        refresh,
        call,
        get: (path, opts) => call('GET', path, undefined, opts),
        post: (path, data, opts) => call('POST', path, data ?? {}, opts),
        page,
        form,
        login: async (email, password) => signedIn(await post('/api/v1/auth/login', { email, password })),
        twoFactor: async (pendingToken, code) => signedIn(await post('/api/v1/auth/two-factor', { pendingToken, code })),
        codeStart: async (email, verifyToken) => codeStep(await post('/api/v1/auth/code', { email, ...(verifyToken ? { verifyToken } : {}) })),
        join: async (name, email, note) => codeStep(await post('/api/v1/auth/join', { name, email, note })),
        codeResend: async (verifyToken) => codeStep(await post('/api/v1/auth/code/resend', { verifyToken })),
        codeVerify: async (verifyToken, code) => signedIn(await post('/api/v1/auth/code/verify', { verifyToken, code })),
        /** Who is signed in now (also for a pending account: it turns 'active' when an admin approves it) */
        async me() {
            const started = lifetime;
            const body = await call('GET', '/api/v1/auth/me');
            checkSession(started);
            account = body.account;
            const kept = store.load();
            if (kept) store.save({ ...kept, account });
            return account;
        },
        /**
         * At start: still signed in? (the kept refresh token accepted). Offline, the kept sign-in opens the app
         * ({ offline: true }); null when there is no sign-in
         */
        async resume() {
            const started = lifetime;
            const kept = store.load();
            if (!kept || !kept.refresh) return null;
            try {
                if (!(await refresh())) return null;
                checkSession(started);
                const current = await this.me();
                checkSession(started);
                return { account: current, offline: false };
            } catch (e) {
                if (started !== lifetime) return null;
                if (e instanceof ApiError && e.status === 0 && kept.account) {
                    account = kept.account;
                    return { account: kept.account, offline: true };
                }
                if (e instanceof ApiError && e.status === 401) return null;
                throw e;
            }
        },
        /** Sign out: the site voids the session at once; signed out here in any case */
        async logout() {
            // signed out here first, so nothing still on its way (a refresh) can sign back in; then the site is told
            const token = access;
            forget();
            try {
                if (token) await raw('/api/v1/auth/logout', { method: 'POST', timeoutMs: 8000, auth: false, anyway: true, headers: { Authorization: `Bearer ${token}` } });
            } catch (_) { /* signed out here anyway */ }
        },
        forget
    };
}

module.exports = { createApi, ApiError, errorOf, bodyOf, redirectPath, gateOf };
