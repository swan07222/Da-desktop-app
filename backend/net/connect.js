// @ts-check
'use strict';

// How the app's connections are made: through the proxy Windows is set to (asked for every new connection, so a changed one is
// noticed without a restart), trusting the certificates Windows trusts as well as Node's own list (a company network or an
// antivirus program brings its own). Requests stay Node's fetch, with its streamed bodies, Range and manual redirects: it only
// gets its connections from here, and so does the live socket. A proxy that does not answer is no dead end: the site is then
// tried directly, as before the app knew about proxies. No Electron here: resolveProxy(url) is session.resolveProxy.

const net = require('net');
const tls = require('tls');

/** One try at a connection, and one answer of a proxy */
const WAIT_MS = 10_000;
/** A page of a proxy that says no is cut off here */
const MOST_HEAD = 16 * 1024;
const PORTS = { http: 80, https: 443, socks4: 1080, socks5: 1080 };
const TYPES = { DIRECT: 'direct', PROXY: 'http', HTTP: 'http', HTTPS: 'https', SOCKS: 'socks4', SOCKS4: 'socks4', SOCKS5: 'socks5' };
const DIRECT = { type: 'direct', host: '', port: 0 };

/** Windows' answer ("PROXY a:8080;SOCKS5 b:1080;DIRECT") as routes, in its order */
function routesOf(answer) {
    const routes = [];
    for (const part of String(answer || '').split(';')) {
        const m = /^\s*([A-Z0-9]+)(?:\s+(\[[^\]]+\]|[^\s:]+)(?::(\d{1,5}))?)?\s*$/i.exec(part);
        const type = m && TYPES[m[1].toUpperCase()];
        if (type === 'direct') routes.push(DIRECT);
        else if (m && type && m[2]) routes.push({ type, host: m[2].replace(/^\[|\]$/g, ''), port: Number(m[3]) || PORTS[type] });
    }
    return routes;
}

const failure = (code, message, cause = undefined) => Object.assign(new Error(message, cause ? { cause } : undefined), { code });

/** A socket's own event, or its failure, or the end of the time @param {any} socket @returns {Promise<any>} */
function until(socket, event, what) {
    return new Promise((resolve, reject) => {
        const done = (err) => {
            clearTimeout(timer);
            socket.off(event, ok);
            socket.off('error', done);
            socket.off('close', closed);
            if (err) { socket.on('error', () => {}); socket.destroy(); reject(err); } else resolve(socket);
        };
        const ok = () => done(null);
        const closed = () => done(failure('ECONNRESET', `${what}: closed`));
        const timer = setTimeout(() => done(failure('ETIMEDOUT', `${what}: no answer`)), WAIT_MS);
        socket.once(event, ok);
        socket.once('error', done);
        socket.once('close', closed);
    });
}
const tcp = (host, port) => until(net.connect({ host, port, noDelay: true, keepAlive: true, keepAliveInitialDelay: 60_000 }), 'connect', `${host}:${port}`);
/** TLS to host, over a socket that is there already (a proxy's tunnel) or a new one @param {string} host @param {number} port @param {any} [socket] */
function secure(host, port, socket = undefined) {
    // from here on its errors are the TLS socket's: one that comes on the socket itself must not end the app
    if (socket) socket.on('error', () => {});
    return until(tls.connect({
        ...(socket ? { socket } : { host, port, noDelay: true, keepAlive: true, keepAliveInitialDelay: 60_000 }),
        // an address in numbers has no name to ask for
        servername: net.isIP(host) ? '' : host, ALPNProtocols: ['http/1.1']
    }), 'secureConnect', `${host}:${port}`);
}

/** The next bytes of a socket nobody else reads yet: enough(all) says how many of them are the answer (0: more is needed) */
function answerOf(socket, enough) {
    return new Promise((resolve, reject) => {
        let all = Buffer.alloc(0);
        const done = (err, n = 0) => {
            clearTimeout(timer);
            socket.off('readable', read);
            socket.off('error', failed);
            socket.off('end', ended);
            if (err) { socket.on('error', () => {}); socket.destroy(); reject(err); return; }
            if (all.length > n) socket.unshift(all.subarray(n));
            resolve(all.subarray(0, n));
        };
        const failed = (e) => done(failure('PROXY_FAILED', 'the proxy closed the connection', e));
        const ended = () => done(failure('PROXY_FAILED', 'the proxy closed the connection'));
        const read = () => {
            for (let part = socket.read(); part !== null; part = socket.read()) {
                all = Buffer.concat([all, part]);
                const n = enough(all);
                if (n > 0) { done(null, n); return; }
                if (all.length > MOST_HEAD) { done(failure('PROXY_FAILED', 'the proxy did not answer as one')); return; }
            }
        };
        const timer = setTimeout(() => done(failure('PROXY_FAILED', 'the proxy did not answer')), WAIT_MS);
        socket.on('readable', read);
        socket.once('error', failed);
        socket.once('end', ended);
        read();
    });
}

/** An HTTP proxy asked for a tunnel to host:port */
async function tunnel(socket, host, port) {
    const target = `${net.isIPv6(host) ? `[${host}]` : host}:${port}`;
    socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Connection: Keep-Alive\r\n\r\n`);
    const head = await answerOf(socket, (all) => { const end = all.indexOf('\r\n\r\n'); return end < 0 ? 0 : end + 4; });
    const status = Number((/^HTTP\/1\.\d (\d{3})/.exec(head.toString('latin1')) || [])[1]);
    if (status >= 200 && status < 300) return socket;
    socket.destroy();
    throw status === 407 ? failure('PROXY_LOGIN', 'the proxy asks for a name and password') : failure('PROXY_REFUSED', `the proxy answered ${status || 'something else'}`);
}

/** A SOCKS proxy asked for host:port; it looks the name up itself (SOCKS 5, and 4 with names) */
async function socks(socket, host, port, five) {
    const name = Buffer.from(host);
    const at = Buffer.from([port >> 8, port & 255]);
    if (five) {
        socket.write(Buffer.from([5, 1, 0]));
        const hello = await answerOf(socket, (all) => (all.length >= 2 ? 2 : 0));
        if (hello[0] !== 5 || hello[1] !== 0) { socket.destroy(); throw failure(hello[1] === 0xff ? 'PROXY_LOGIN' : 'PROXY_FAILED', 'the proxy asks for a name and password'); }
        socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, at]));
        // version, answer, 0, then the address it uses: IPv4, a name, or IPv6
        const reply = await answerOf(socket, (all) => {
            if (all.length < 5) return 0;
            const size = 6 + (all[3] === 1 ? 4 : all[3] === 4 ? 16 : 1 + all[4]);
            return all.length >= size ? size : 0;
        });
        if (reply[1] !== 0) { socket.destroy(); throw failure('PROXY_REFUSED', `the proxy answered ${reply[1]}`); }
        return socket;
    }
    socket.write(Buffer.concat([Buffer.from([4, 1]), at, Buffer.from([0, 0, 0, 1, 0]), name, Buffer.from([0])]));
    const reply = await answerOf(socket, (all) => (all.length >= 8 ? 8 : 0));
    if (reply[1] !== 90) { socket.destroy(); throw failure('PROXY_REFUSED', `the proxy answered ${reply[1]}`); }
    return socket;
}

/** A ready TLS connection to host:port over one route */
async function over(route, host, port) {
    if (route.type === 'direct') return secure(host, port);
    let socket;
    try {
        socket = await (route.type === 'https' ? secure(route.host, route.port) : tcp(route.host, route.port));
    } catch (e) { throw failure('PROXY_UNREACHABLE', 'the proxy does not answer', e); }
    await (route.type === 'socks4' || route.type === 'socks5' ? socks(socket, host, port, route.type === 'socks5') : tunnel(socket, host, port));
    return secure(host, port, socket);
}

/**
 * resolveProxy(url): Windows' answer for an address (session.resolveProxy); onError(err): something here could not be done.
 * → { fetch, createConnection (for ws), open, proxied: requests go through here too }
 * @param {{ resolveProxy?: (url: string) => Promise<string>, onError?: (err: unknown) => void, fetch?: typeof globalThis.fetch }} [options]
 */
function createNet({ resolveProxy = async () => 'DIRECT', onError = () => {}, fetch: doFetch = globalThis.fetch } = {}) {
    trustWindows(onError);

    // the route that worked last, for as long as Windows gives the same answer: a dead proxy is not waited for each time
    let last = { answer: '', route: DIRECT };

    async function routesTo(host, port) {
        let answer = 'DIRECT';
        let timer;
        try {
            const late = new Promise((resolve) => { timer = setTimeout(() => resolve('DIRECT'), WAIT_MS); });
            answer = String(await Promise.race([resolveProxy(`https://${net.isIPv6(host) ? `[${host}]` : host}:${port}/`), late]) || 'DIRECT');
        } catch (e) { onError(e); } finally { clearTimeout(timer); }
        const routes = routesOf(answer);
        if (!routes.some((r) => r.type === 'direct')) routes.push(DIRECT);
        return { answer, routes };
    }

    /** A connection to host:port that is ready to use. Plain http is only ever for this computer: no proxy for that */
    async function open({ host, port, tls: safe }) {
        if (!safe) return tcp(host, port);
        const { answer, routes } = await routesTo(host, port);
        const same = (a, b) => a.type === b.type && a.host === b.host && a.port === b.port;
        const first = last.answer === answer ? routes.findIndex((r) => same(r, last.route)) : 0;
        const order = [...routes.keys()].sort((a, b) => Number(b === first) - Number(a === first) || a - b);
        const errors = [];
        for (const i of order) {
            try {
                const socket = await over(routes[i], host, port);
                last = { answer, route: routes[i] };
                return socket;
            } catch (e) { errors[i] = e; }
        }
        // what went wrong on the way Windows is set to, not on the last one tried
        throw errors.find(Boolean);
    }

    /** ws: createConnection(options, done) */
    const createConnection = (o, done) => {
        open({ host: String(o.host), port: Number(o.port), tls: true }).then((socket) => done(null, socket), (e) => done(e));
    };

    const dispatcher = agentFor(open);
    if (!dispatcher) onError(new Error('no agent in this Node: requests ignore the proxy'));
    return {
        open,
        createConnection,
        proxied: Boolean(dispatcher),
        /** @type {typeof globalThis.fetch} */
        fetch: (url, init) => doFetch(url, dispatcher ? /** @type {any} */ ({ ...init, dispatcher }) : init)
    };
}

/** fetch's own kind of agent, made from the one Node keeps for itself (its class is not exported), with our connections; null when there is none */
function agentFor(open) {
    void new Headers(); // Node makes its agent the first time fetch is touched
    const own = globalThis[Symbol.for('undici.globalDispatcher.1')];
    const Agent = own && own.constructor;
    if (typeof Agent !== 'function') return null;
    try {
        return new Agent({
            connect: (o, done) => {
                const safe = o.protocol === 'https:';
                open({ host: String(o.hostname).replace(/^\[|\]$/g, ''), port: Number(o.port) || (safe ? 443 : 80), tls: safe }).then((socket) => done(null, socket), (e) => done(e, null));
            }
        });
    } catch (_) { return null; }
}

/** Once: the certificates Windows trusts, beside Node's own list */
let trusted = false;
function trustWindows(onError) {
    if (trusted) return;
    trusted = true;
    try {
        const all = [...tls.getCACertificates('default'), ...tls.getCACertificates('system')];
        tls.setDefaultCACertificates([...new Set(all)]);
    } catch (e) { onError(e); }
}

module.exports = { createNet, routesOf };
