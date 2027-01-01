// @ts-check
'use strict';

// The window's own address app://m3d/ (its built files, the site's pictures, videos and voice messages fetched signed in) with the strict
// content policy, and calls: the media server the site named, and the camera, microphone and screen for this window only

const { discard } = require('../net/response');
const { openStream } = require('../net/stream');
const fs = require('fs');
const path = require('path');
const { sitePath } = require('../shared/rules');

const UI_DIR = path.join(__dirname, '..', '..', 'frontend', 'dist');
// connect-src: for calls only (LiveKit's media server, wss:/https:); onBeforeRequest below lets through only the server a
// call's join answer named, so the window still reaches nothing else
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src wss: https:; media-src 'self' blob: mediastream:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const CALL_JOIN = /^\/(chat\/api\/c\/[^/]+\/call|chat\/api\/calls\/[^/]+\/join|meet\/api\/r\/[^/]+\/join)$/;
const MEDIA_ASKS = ['media', 'display-capture', 'speaker-selection'];
const HEADERS = { 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };
// audio: voice messages in chat
const MEDIA_TYPE = /^(image\/(png|jpeg|gif|webp|avif|bmp)|video\/(mp4|webm|quicktime)|audio\/(mp4|webm|ogg|wav|mpeg))(;|$)/i;
/** The content types of the window's own files */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
const UI_FILE = /^\/(index\.html|app\.js|styles\.css|window\.css|icon\.png|c\/|fonts\/|img\/|static\/(img|fonts|css)\/|desk\/)/;

function createProtocol(ctx) {
    const { api } = ctx;
    const mediaHosts = new Set();
    function allowMedia(url) {
        try {
            const u = new URL(url);
            if (u.protocol === 'wss:' || u.protocol === 'https:') mediaHosts.add(u.host.toLowerCase());
        } catch (_) { /* not an address */ }
    }
    function mayLoad(url) {
        if (/^(app|devtools|chrome-extension|data|blob|mediastream):/.test(url)) return true;
        try {
            const u = new URL(url);
            return (u.protocol === 'wss:' || u.protocol === 'https:') && mediaHosts.has(u.host.toLowerCase());
        } catch (_) { return false; }
    }
    const isAppWindow = (wc) => Boolean(ctx.win && !ctx.win.isDestroyed() && wc && wc === ctx.win.webContents && String(wc.getURL()).startsWith('app://m3d/'));

    /**
     * app://m3d/<file>: the built window files (frontend/dist), with the strict content policy. Two more kinds of address:
     * an app page (/g/work, /chat …) is the window itself again (index.html, after a reload), and the pictures and videos the
     * site's pages show (backend/shared/rules.js sitePath 'media') are fetched from the site here, signed in, and passed on
     */
    /** a window file's stat, or null when there is no such file */
    async function fileStat(file) {
        try { const s = await fs.promises.stat(file); return s.isFile() ? s : null; } catch (_) { return null; }
    }
    // the window's files, kept in memory while unchanged (the same few are asked for on every start and reload)
    const uiCache = new Map();
    async function readUi(file, st) {
        const had = uiCache.get(file);
        if (had && had.mtimeMs === st.mtimeMs && had.size === st.size) return had.data;
        const data = await fs.promises.readFile(file);
        uiCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, data });
        return data;
    }

    async function serveUi(request) {
        let u;
        try { u = new URL(request.url); } catch (_) { return new Response('Not found', { status: 404 }); }
        // the window is app://m3d/ and nothing else: another name after app:// is no address of the app
        if (u.host !== 'm3d') return new Response('Not found', { status: 404 });
        const media = sitePath('media', u.pathname + u.search);
        if (media && !UI_FILE.test(u.pathname)) return serveMedia(request, media);
        let rel;
        try { rel = decodeURIComponent(u.pathname).replace(/^\/+/, '') || 'index.html'; } catch (_) { rel = ''; }
        rel = rel.replace(/^static\/(img|fonts)\//, '$1/');
        let file = path.normalize(path.join(UI_DIR, rel));
        // the site's pages and the app's own (/desk/…) are all the one window (index.html, after a reload); a file the window
        // carries (app.js, styles.css, fonts, pictures) is always that file
        const carried = rel && file.startsWith(UI_DIR + path.sep) && Boolean(await fileStat(file));
        if (rel && !carried && !media && (sitePath('page', u.pathname) || /^\/desk\/[a-z]+(?:\/[A-Za-z0-9_]+){0,2}$/.test(u.pathname))) {
            rel = 'index.html';
            file = path.join(UI_DIR, rel);
        }
        const st = rel && file.startsWith(UI_DIR + path.sep) ? await fileStat(file) : null;
        if (!st) {
            // a picture of the site's the app does not carry (examples on the workbench): from the site, signed in only
            return media ? serveMedia(request, media) : new Response('Not found', { status: 404 });
        }
        return new Response(await readUi(file, st), { headers: { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', ...HEADERS } });
    }
    async function serveMedia(request, p) {
        if (!api.account() && !api.accessToken()) return new Response('', { status: 404 });
        const range = request.headers.get('range');
        try {
            const r = await openStream(api, p, { signal: request.signal, headers: { Accept: 'image/*,video/*,audio/*', ...(range && /^bytes=\d*-\d*$/.test(range) ? { Range: range } : {}) } });
            const type = r.headers.get('content-type') || '';
            if ((r.status !== 200 && r.status !== 206) || !MEDIA_TYPE.test(type)) {
                await discard(r);
                return new Response('', { status: 404 });
            }
            const headers = { 'Content-Type': type, ...HEADERS };
            // the chat's icons and GIFs carry their version in the address (?v=): not asked for again while the window has them
            if (p.startsWith('/static/chat-art/')) headers['Cache-Control'] = 'private, max-age=604800, immutable';
            for (const h of ['content-length', 'content-range', 'accept-ranges']) { const v = r.headers.get(h); if (v) headers[h] = v; }
            return new Response(r.body, { status: r.status, headers });
        } catch (_) {
            return new Response('', { status: 404 });
        }
    }

    /** Signed out: the call servers this account was let into are not open to the next one */
    const forgetMedia = () => mediaHosts.clear();
    return { serveUi, mayLoad, allowMedia, forgetMedia, isAppWindow };
}

module.exports = { CSP, CALL_JOIN, MEDIA_ASKS, createProtocol };
