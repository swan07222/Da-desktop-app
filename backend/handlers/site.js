'use strict';

// The window asks: site.* (the site's own pages and JSON calls, and files from them)

const fs = require('fs');
const { sitePath } = require('../shared/rules');
const { ApiError, errorOf, bodyOf, redirectPath, discard, retryable } = require('../net/response');
const { safeName } = require('../transfers/files');
const { CALL_JOIN } = require('../app/protocol');
const { bytesOf } = require('../chat/chatform');
const { checkUploadPath, multipart, streamed } = require('../net/upload');

/** A file a page sends by its path (read from disk as it goes), and the bytes it may send itself (a pasted picture) */
const SITE_FILE_MAX = 4 * 1024 * 1024 * 1024;
const SITE_BYTES_MAX = 20 * 1024 * 1024;
const TYPE_RE = /^[a-z0-9][\w.+-]{0,60}\/[\w.+-]{1,100}(?:;[\w =.+-]{0,100})?$/i;
/** The pages whose last answer is kept for a time without a connection (backend/app/copies.js), and the notices' newest page */
const KEPT_PAGES = new Set(['org-work', 'notices', 'briefs', 'brief', 'documents', 'work', 'work-item', 'plan', 'earnings', 'client', 'client-work']);
const KEPT_CALL = /^\/notices\/api\?limit=30(?:&kind=[a-z,-]{1,200})?$/;
/** No answer, or a site in trouble (not one that says "slower") */
const away = (e) => e instanceof ApiError && (e.code === 'network' || (e.status !== 0 && e.status !== 429 && retryable(e.status)));
const typeOf = (t, or = 'application/octet-stream') => (typeof t === 'string' && TYPE_RE.test(t) ? t : or);

module.exports = (ctx) => {
    const { api, settings, checkUnread, allowMedia, startDownload, need, str, grants, calls, send, copies } = ctx;

    /**
     * A page's multipart form: { name, value } | { name, file: { name, type, path } } (a file the person gave the app, read from
     * disk as it is sent) | { name, file: { name, type, bytes } } (a pasted picture: no path). → the parts net/upload.js takes
     */
    async function partsOf(list) {
        need(Array.isArray(list) && list.length <= 100, 'bad form');
        const parts = [];
        let bytes = 0;
        for (const p of list) {
            need(p && typeof p === 'object' && typeof p.name === 'string' && p.name.length <= 200, 'bad form');
            if (!p.file) {
                const value = str(p.value, 200_000);
                bytes += Buffer.byteLength(value);
                need(bytes <= SITE_BYTES_MAX, 'too long');
                parts.push({ name: p.name, value });
                continue;
            }
            const f = p.file;
            need(typeof f === 'object', 'bad form');
            const type = typeOf(f.type);
            const filename = safeName(str(f.name, 200), 'blob');
            if (f.path !== undefined) {
                const at = checkUploadPath(f.path, grants, SITE_FILE_MAX);
                parts.push({ name: p.name, filename: f.name ? filename : at.name, type, blob: await fs.openAsBlob(at.path, { type }) });
            } else {
                const buf = bytesOf(f.bytes);
                need(buf, 'bad form');
                if (!buf) continue;
                bytes += buf.length;
                need(bytes <= SITE_BYTES_MAX, 'too long');
                parts.push({ name: p.name, filename, type, blob: new Blob([buf], { type }) });
            }
        }
        return parts;
    }
    async function requestParts(method, data, id) {
        let body;
        const headers = {};
        if (data && typeof data === 'object' && data.headers && typeof data.headers === 'object') {
            for (const [k, v] of Object.entries(data.headers)) if (/^(x-piece-sha256|x-requested-with|if-match|x-m3d-[\w-]+)$/i.test(k) && !/^x-m3d-(page|from)$/i.test(k)) headers[k] = str(v, 500);
        }
        if (method !== 'GET' && data && typeof data === 'object') {
            if (data.json !== undefined) {
                body = JSON.stringify(data.json);
                headers['Content-Type'] = 'application/json';
            } else if (data.form && typeof data.form === 'object') {
                body = new URLSearchParams(Object.entries(data.form).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)]));
            } else if (typeof data.text === 'string') {
                body = data.text;
                headers['Content-Type'] = typeOf(data.type, 'text/plain');
            } else if (data.multipart) {
                const out = streamed(multipart(await partsOf(data.multipart)), (loaded, total) => { if (id) send('upload', { id, loaded, total }); });
                body = out.body;
                Object.assign(headers, out.headers);
            } else if (data.raw !== undefined) {
                const buf = bytesOf(data.raw);
                need(buf && buf.length <= SITE_BYTES_MAX, 'too long');
                body = buf;
                headers['Content-Type'] = typeOf(data.type);
            }
            need(!body || typeof body === 'function' || Buffer.isBuffer(body) || String(body).length <= 200_000, 'too long');
        }
        return { headers, body };
    }

    return {
        // ---------- The site's own pages, shown in the window (only the addresses backend/shared/rules.js sitePath lists) ----------
        /**
         * A page's data (GET), or a form sent from a page (POST, urlencoded text) and the page it leads to. Redirects are
         * followed while they stay on app pages; one elsewhere answers { external: path } (the window opens it in the browser).
         * The site out of reach: the page as it was last seen on this PC, when it is one that is kept
         */
        'site.visit': async (url, o) => {
            const session = api.sessionSignal();
            const post = Boolean(o && o.method === 'POST');
            const first = sitePath(post ? 'form' : 'page', url);
            need(first, 'not an app page');
            const from = o && sitePath('page', o.from);
            const headers = { 'X-M3D-Page': '1', ...(from ? { 'X-M3D-From': from } : {}) };
            const run = calls.start(typeof o?.id === 'string' ? o.id : '');
            const who = api.account()?.id || '';
            try {
                let at = first;
                let r = await api.authed(first, post ? { method: 'POST', signal: run.signal, headers, body: new URLSearchParams(str(o.body, 200_000)) } : { headers, signal: run.signal });
                for (let i = 0; r.status >= 300 && r.status < 400; i++) {
                    const to = redirectPath(r, settings.site());
                    // a password has to be chosen first: the window has a step of its own for it, no page and no browser
                    const gate = api.gate(r);
                    await discard(r);
                    if (gate && gate.code === 'password-needed') throw gate;
                    const next = sitePath('page', to);
                    if (!next || i > 4) return { external: to || '/' };
                    session.throwIfAborted();
                    at = next;
                    r = await api.authed(next, { signal: run.signal, headers: { 'X-M3D-Page': '1' } });
                }
                const body = await bodyOf(r);
                session.throwIfAborted();
                if (!body || typeof body !== 'object' || !body.page) throw api.gate(r, body) || errorOf(r.status, body);
                if (body.page === 'no-access') throw new ApiError(403, 'no-access');
                // (not the answer to a form, nor a search)
                if (at === first && !post && r.ok && KEPT_PAGES.has(body.page) && !/[?&](?:q|find|ok|err|msg)=/.test(at)) void copies.put(who, at, body);
                return { page: body, url: at, redirected: at !== first, status: r.status };
            } catch (e) {
                const kept = !post && away(e) && !session.aborted ? await copies.get(who, first) : null;
                if (!kept || session.aborted) throw e;
                return { page: kept, url: first, redirected: false, status: 200 };
            } finally { run.end(); }
        },
        /** The site's last answer to a call, kept on this PC (the notices' newest page); null when there is none */
        'site.kept': async (url) => {
            const p = sitePath('GET', url);
            need(p && KEPT_CALL.test(p), 'not an app address');
            const session = api.sessionSignal();
            const kept = await copies.get(api.account()?.id || '', p);
            return session.aborted ? null : kept;
        },
        /**
         * A JSON call a page makes: { status, data } as the site answered it (the window reads errors the site's way). data:
         * { json } | { form } | { text, type } | { multipart: Part[] } | { raw: bytes, type }, plus { headers } (the X-… ones a
         * page sends) and { id }: a form with a file tells its progress ('upload' { id, loaded, total }), and any call with an id
         * can be stopped by site.cancel(id)
         */
        'site.call': async (method, url, data) => {
            need(['GET', 'POST', 'PUT'].includes(method), 'bad method');
            const p = sitePath(method, url);
            need(p, 'not an app address');
            const session = api.sessionSignal();
            const id = data && typeof data === 'object' && typeof data.id === 'string' ? data.id : '';
            const run = calls.start(id);
            try {
                const { headers, body } = await requestParts(method, data, id);
                if (session.aborted || run.signal?.aborted) throw new ApiError(0, 'aborted');
                const r = await api.authed(p, { method, headers, body, signal: run.signal, ...(typeof body === 'function' ? { timeoutMs: 60 * 60e3 } : {}) });
                // a redirect to the sign-in page is a sign-out; any other (a form's POST → 303 to its page) is the call done:
                // answered as a success with no body and where it leads (not followed: that page is HTML, not this call's JSON)
                if (r.status >= 300 && r.status < 400) {
                    const to = redirectPath(r, settings.site());
                    await discard(r);
                    if (!to || /^\/(login|signin)(\/|\?|$)/.test(to)) return { status: 401, data: null };
                    return { status: 200, data: null, redirect: to };
                }
                if (/^\/chat\/api\/c\/[^/]+\/(read|messages)$/.test(p.split('?')[0]) && method === 'POST') checkUnread();
                const answer = await bodyOf(r);
                session.throwIfAborted();
                if (method === 'GET' && r.ok && answer && KEPT_CALL.test(p)) void copies.put(api.account()?.id || '', p, answer);
                api.gate(r, answer); // (told to the window, which shows that step)
                // a call's join answer names its media server (LiveKit): the window may reach that one, nothing else
                if (method === 'POST' && CALL_JOIN.test(p.split('?')[0]) && answer && typeof answer.url === 'string' && answer.token) allowMedia(answer.url);
                return { status: r.status, data: answer };
            } finally { run.end(); }
        },
        /** Stop a call under way (site.call or a chat file) by the id it was given: true when one was */
        'site.cancel': (id) => calls.cancel(str(id, 80)),
        /** A file from a page (a shot's source, a result, a brief's file, a chat file) saved into the downloads folder */
        'site.download': (url, name) => {
            const p = sitePath('file', url);
            need(p, 'not a file address');
            return startDownload({ urlPath: p, name: '', fallbackName: safeName(str(name, 200), 'download') });
        },
    };
};
