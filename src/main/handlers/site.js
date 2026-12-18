'use strict';

// The window asks: site.* (the site's own pages and JSON calls, and files from them)

const { sitePath } = require('../shared/rules');
const { ApiError, errorOf, bodyOf, redirectPath } = require('../net/api');
const { safeName } = require('../transfers/files');
const { CALL_JOIN } = require('../app/protocol');

module.exports = (ctx) => {
    const { api, settings, checkUnread, allowMedia, startDownload, need, str } = ctx;
    return {
        // ---------- The site's own pages, shown in the window (only the addresses src/main/shared/rules.js sitePath lists) ----------
        /**
         * A page's data (GET), or a form sent from a page (POST, urlencoded text) and the page it leads to. Redirects are
         * followed while they stay on app pages; one elsewhere answers { external: path } (the window opens it in the browser)
         */
        'site.visit': async (url, o) => {
            const post = Boolean(o && o.method === 'POST');
            const first = sitePath(post ? 'form' : 'page', url);
            need(first, 'not an app page');
            const from = o && sitePath('page', o.from);
            const headers = { 'X-M3D-Page': '1', ...(from ? { 'X-M3D-From': from } : {}) };
            let at = first;
            let r = await api.authed(first, post ? { method: 'POST', headers, body: new URLSearchParams(str(o.body, 200_000)) } : { headers });
            for (let i = 0; r.status >= 300 && r.status < 400; i++) {
                const to = redirectPath(r, settings.site());
                try { await r.arrayBuffer(); } catch (_) { /* gone */ }
                const next = sitePath('page', to);
                if (!next || i > 4) return { external: to || '/' };
                at = next;
                r = await api.authed(next, { headers: { 'X-M3D-Page': '1' } });
            }
            const body = await bodyOf(r);
            if (!body || typeof body !== 'object' || !body.page) throw errorOf(r.status, body);
            if (body.page === 'no-access') throw new ApiError(403, 'no-access');
            return { page: body, url: at, redirected: at !== first, status: r.status };
        },
        /** A JSON call a page makes: { status, data } as the site answered it (the window reads errors the site's way) */
        'site.call': async (method, url, data) => {
            need(['GET', 'POST', 'PUT'].includes(method), 'bad method');
            const p = sitePath(method, url);
            need(p, 'not an app address');
            let body;
            const headers = {};
            if (method !== 'GET' && data && typeof data === 'object') {
                if (data.json !== undefined) {
                    body = JSON.stringify(data.json);
                    headers['Content-Type'] = 'application/json';
                } else if (data.form && typeof data.form === 'object') {
                    body = new URLSearchParams(Object.entries(data.form).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)]));
                }
                need(!body || String(body).length <= 200_000, 'too long');
            }
            const r = await api.authed(p, { method, headers, body });
            // a redirect to the sign-in page is a sign-out; any other (a form's POST → 303 to its page) is the call done:
            // answered as a success with no body and where it leads (not followed: that page is HTML, not this call's JSON)
            if (r.status >= 300 && r.status < 400) {
                const to = redirectPath(r, settings.site());
                try { await r.arrayBuffer(); } catch (_) { /* gone */ }
                if (!to || /^\/(login|signin)(\/|\?|$)/.test(to)) return { status: 401, data: null };
                return { status: 200, data: null, redirect: to };
            }
            if (/^\/chat\/api\/c\/[^/]+\/(read|messages)$/.test(p.split('?')[0]) && method === 'POST') checkUnread();
            const answer = await bodyOf(r);
            // a call's join answer names its media server (LiveKit): the window may reach that one, nothing else
            if (method === 'POST' && CALL_JOIN.test(p.split('?')[0]) && answer && typeof answer.url === 'string' && answer.token) allowMedia(answer.url);
            return { status: r.status, data: answer };
        },
        /** A file from a page (a shot's source, a result, a brief's file, a chat file) saved into the downloads folder */
        'site.download': (url, name) => {
            const p = sitePath('file', url);
            need(p, 'not a file address');
            return startDownload({ urlPath: p, name: '', fallbackName: safeName(str(name, 200), 'download') });
        },
    };
};
