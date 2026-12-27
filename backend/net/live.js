'use strict';

// The site's live connection (/live/ws, app/web/live-socket.js): hints that something changed ({ event, data }: 'chat' with the
// conversation id, 'notice', 'work', …), so screens fetch at once instead of polling. Signed in with the access token in the
// Authorization header and the app's X-M3D-Client header; no Origin and no cookie (the site accepts apps this way).
// Reconnects with growing pauses; a refused connection (most often an expired access token) refreshes the token first.

const WebSocketImpl = require('ws');

const EVICTED = 4001; // pushed out by a newer connection of the same account: wait longer before coming back
const RESTART = 1012; // the site restarts: come back soon
const SILENT_MS = 70_000; // the site pings every 25 s: nothing for this long means the connection is dead

/**
 * connect: how an encrypted connection is made (net/connect.js: Windows' proxy and certificates); onError(err): one could not be
 * @param {{ site: () => string, api: any, onEvent: (event: string, data: any) => void, onState?: (online: boolean) => void,
 *   onError?: (err: any) => void, connect?: Function, WebSocket?: any }} options
 */
function createLive({ site, api, onEvent, onState = (_online) => {}, onError = (_err) => {}, connect: createConnection = undefined, WebSocket = WebSocketImpl }) {
    let ws = null;
    let wanted = false;
    let generation = 0;
    let tries = 0;
    let timer = null;
    let silent = null;
    let online = false;
    let refused = false;
    let evicted = false;

    function setOnline(v) {
        if (online === v) return;
        online = v;
        onState(v);
    }

    function watch(sock) {
        clearTimeout(silent);
        silent = setTimeout(() => { try { sock.terminate(); } catch (_) { /* gone */ } }, SILENT_MS);
    }

    async function connect() {
        if (!wanted || ws) return;
        const started = generation;
        // signed out: the offline tasker makes no connection (MERGE.md)
        if (api.signedIn && !api.signedIn()) { wanted = false; return; }
        if (!api.accessToken()) {
            try {
                const refreshed = await api.refresh();
                if (started !== generation) return;
                if (!refreshed) { wanted = false; return; }
            } catch (_) {
                if (started === generation) schedule();
                return;
            }
        }
        if (!wanted || ws) return;
        const base = site();
        if (!base) return;
        const url = `${base.replace(/^http/, 'ws')}/live/ws`;
        let sock;
        try {
            sock = new WebSocket(url, {
                headers: { ...api.clientHeaders(), Authorization: `Bearer ${api.accessToken()}` }, handshakeTimeout: 15_000, perMessageDeflate: false,
                ...(createConnection && url.startsWith('wss:') ? { createConnection } : {})
            });
        } catch (_) {
            return schedule();
        }
        ws = sock;
        refused = false;
        evicted = false;
        sock.on('open', () => {
            if (ws !== sock) return;
            tries = 0;
            watch(sock);
            setOnline(true);
            onEvent('open', {});
        });
        sock.on('ping', () => { if (ws === sock) watch(sock); });
        sock.on('message', (raw, binary) => {
            if (ws !== sock) return;
            watch(sock);
            if (binary) return;
            let m;
            try { m = JSON.parse(String(raw)); } catch (_) { return; }
            if (m && typeof m.event === 'string') {
                try { onEvent(m.event, m.data && typeof m.data === 'object' ? m.data : {}); } catch (_) { /* one listener's error is not the socket's */ }
            }
        });
        sock.on('unexpected-response', (req, res) => {
            // 401: the access token is too old (or the sign-in ended); 403: not an active account (yet)
            try { req.destroy(); } catch (_) { /* gone */ }
            try { res.destroy(); } catch (_) { /* gone */ }
            if (ws !== sock) return;
            refused = res.statusCode === 401 || res.statusCode === 403;
            ws = null;
            setOnline(false);
            schedule();
        });
        sock.on('error', (err) => { onError(err); /* 'close' follows */ });
        sock.on('close', (code) => {
            // a late close of a replaced socket must not stop the new one's watchdog or flip the online flag
            if (ws !== sock) return;
            clearTimeout(silent);
            if (code === EVICTED) evicted = true;
            ws = null;
            setOnline(false);
            if (code === RESTART) tries = 0;
            schedule();
        });
    }

    function schedule() {
        if (!wanted || timer || ws) return;
        const wait = evicted ? 60_000 : Math.min(30_000, 1000 * 2 ** Math.min(tries++, 5));
        const started = generation;
        timer = setTimeout(async () => {
            timer = null;
            if (refused) {
                try {
                    const refreshed = await api.refresh();
                    if (started !== generation || ws) return;
                    if (!refreshed) { wanted = false; return; }
                } catch (_) { /* offline: try again later */ }
            }
            if (started === generation) connect();
        }, wait);
    }

    return {
        start() {
            if (api.signedIn && !api.signedIn()) return;
            wanted = true;
            tries = 0;
            connect();
        },
        stop() {
            generation++;
            refused = false;
            evicted = false;
            wanted = false;
            clearTimeout(timer);
            clearTimeout(silent);
            timer = null;
            const sock = ws;
            ws = null;
            if (sock) { try { sock.close(1000); } catch (_) { /* gone */ } }
            setOnline(false);
        },
        /** Try now (the network came back, the window was shown) */
        poke() {
            if (!wanted || ws) return;
            clearTimeout(timer);
            timer = null;
            tries = 0;
            connect();
        },
        online: () => online,
        /** Send a message up ({ type, data }): chat typing hints */
        send(type, data) {
            if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify({ type, data })); return true; } catch (_) { /* below */ } }
            return false;
        }
    };
}

module.exports = { createLive };
