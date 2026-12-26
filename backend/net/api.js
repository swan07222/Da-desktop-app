'use strict';

// The website's API, called from the main process only (Node fetch): the window never talks to the network itself.
// Requests count as the desktop app on the site (modules/accounts/app-client.js): X-M3D-Client and the app's user agent, no
// Origin header (Node's fetch sends none) and only the language cookie. Tokens come in JSON bodies: the access token stays in memory, the
// refresh token is kept by `store` (encrypted with safeStorage, backend/net/session-store.js). A request answered 401 (or sent
// on to the sign-in page, the way the site's pages answer a signed-out visitor) refreshes once, one refresh for all requests
// at a time, and is sent again.
// Kept apart from Electron so it can be tested with a stub fetch (test/api.test.js).

const LOGIN = /^\/login(?:[/?#]|$)/;
const START = /^\/start(?:[/?#]|$)/;
// Signed out, the app is an offline tasker (MERGE.md): it makes no request at all, except the sign-in steps the person starts
// (these addresses) and what a caller marks { anyway: true } because the person pressed it (Check for updates)
const SIGN_IN = /^\/api\/v1\/auth\/(?:login|two-factor|code|code\/resend|code\/verify|join)$/;
const { ApiError, redirectPath, gateOf, stopped, bodyOf, errorOf, discard, retryable } = require('./response');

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
     * @param {string} path
     * @param {{method?: string, headers?: Record<string,string>, body?: BodyInit | (() => ReadableStream<Uint8Array>),
     *   signal?: AbortSignal, timeoutMs?: number, auth?: boolean, anyway?: boolean}} options
     */
    async function raw(path, { method = 'GET', headers = {}, body, signal, timeoutMs = 30_000, auth = true, anyway = false } = {}) {
        if (!anyway && !isSignedIn() && !SIGN_IN.test(String(path).split('?')[0])) throw new ApiError(0, 'offline-mode', 'Not signed in: the app works offline');
        const base = site();
        if (!base) throw new ApiError(0, 'no-site', 'No site address');
        if (signal && signal.aborted) throw new ApiError(0, 'aborted');
        // the caller's signal and the time limit stay on the answer's body too: a stop or a site that stalls mid-body ends the read
        const parts = [lifetime.signal, signal, timeoutMs ? AbortSignal.timeout(timeoutMs) : null].filter((s) => s instanceof AbortSignal);
        const linked = AbortSignal.any(parts);
        // a body given as a function (a streamed file): each try reads it afresh
        if (typeof body === 'function') body = body();
        try {
            const res = await doFetch(base + path, {
                method, body, redirect: 'manual', signal: linked,
                headers: { ...clientHeaders(), Accept: 'application/json', ...(auth && access ? { Authorization: `Bearer ${access}` } : {}), ...headers },
                ...(body instanceof ReadableStream ? { duplex: 'half' } : {})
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

    // messages and files going out (not the transfers' own pieces): an update waits for them (sending())
    let going = 0;
    const isSend = (path, /** @type {{ method?: string, body?: unknown }} */ { method = 'GET', body } = {}) => method !== 'GET'
        && (typeof body === 'function' || body instanceof FormData || /^\/chat\/api\/c\/[^/]+\/messages$/.test(path));
    async function authed(path, opts = {}) {
        if (!isSend(path, opts)) return ask(path, opts);
        going++;
        try { return await ask(path, opts); } finally { going--; }
    }

    /** A signed-in request: refreshes once on 401 (or a redirect to the sign-in page) and sends it again */
    async function ask(path, opts = {}) {
        const started = lifetime;
        if (!access && store.load()?.refresh) {
            const still = await refresh().catch((e) => { if (e.status === 0) throw e; return true; });
            checkSession(started);
            if (!still) throw new ApiError(401, 'signed-out');      // refresh() told onSignedOut
        }
        // A late 401 may refer to the previous token, even after the shared refresh has settled.
        const sentToken = access;
        let r = await raw(path, opts);
        checkSession(started);
        if (signedOutAnswer(r)) {
            await discard(r);
            checkSession(started);
            if (sentToken === access && !(await refresh())) throw new ApiError(401, 'signed-out');
            checkSession(started);
            r = await raw(path, opts);
            checkSession(started);
            if (signedOutAnswer(r)) {
                await discard(r);
                checkSession(started);
                forget();
                onSignedOut();
                throw new ApiError(401, 'signed-out');
            }
        }
        // a pending account (joined, not approved yet) is sent to /start by the site's pages
        if (START.test(redirectPath(r, site()))) {
            await discard(r);
            throw new ApiError(403, 'pending');
        }
        return r;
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
        if (gate) { await discard(r); throw gate; }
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
        if (gate) { await discard(r); throw gate; }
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
        if (gate) { await discard(r); throw gate; }
        const to = redirectPath(r, site());
        if (to) {
            await discard(r);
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
        /** How many messages and files are on their way to the site */
        sending: () => going,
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
         * At start: still signed in? (the kept refresh token accepted). Offline, or while the site is in trouble (too slow, too
         * many requests, 5xx while it restarts), the kept sign-in opens the app ({ offline: true }); null when there is no sign-in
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
                if (e instanceof ApiError && retryable(e.status) && kept.account) {
                    account = kept.account;
                    return { account: kept.account, offline: true };
                }
                if (e instanceof ApiError && e.status === 401) return null;
                throw e;
            }
        },
        /**
         * Sign out: the site voids the session at once; signed out here in any case. The refresh token goes along, so the
         * session also ends when the access token has expired or was never fetched (an older site ignores the field)
         */
        async logout() {
            // signed out here first, so nothing still on its way (a refresh) can sign back in; then the site is told
            const token = access;
            let kept = '';
            try { kept = store.load()?.refresh || ''; } catch (_) { /* unreadable: the access token alone */ }
            forget();
            try {
                // raw() takes the site's address before anything is awaited: a new address set right after gets no old token
                if (token || kept) {
                    await discard(await raw('/api/v1/auth/logout', {
                        method: 'POST', timeoutMs: 8000, auth: false, anyway: true,
                        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(kept ? { 'Content-Type': 'application/json' } : {}) },
                        body: kept ? JSON.stringify({ refreshToken: kept }) : undefined
                    }));
                }
            } catch (_) { /* signed out here anyway */ }
        },
        forget
    };
}

module.exports = { createApi, ApiError, errorOf, bodyOf, redirectPath, gateOf };
