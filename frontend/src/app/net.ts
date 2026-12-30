/**
 * The window's network, the app's way: the site's code calls fetch, XMLHttpRequest and navigator.sendBeacon for its own
 * addresses as it does in a browser, and this layer sends each one through the main process instead (the window itself
 * reaches no server; strict CSP). Page data (header X-M3D-Page: 1) goes to site.visit, every other call to site.call, and the
 * answer comes back as a Response / XHR load the site's code reads as usual. The app's own files (app.js, sheets, pictures)
 * load as they are.
 *
 * site.call(method, path, data): data is one of
 *   { json } | { form: {name: value} } | { text, type } | { multipart: Part[] } | { raw: Uint8Array, type }
 * plus { headers } (X-Piece-SHA256 and the like) and { id }: the main process tells a file's real progress by it ('upload'
 * events) and stops the call when the site's code aborts it (site.cancel). site.visit(path, { method, body?: urlencoded,
 * multipart?: Part[], from? }).
 *
 * A file on disk (dropped, pasted or picked) goes by its path: the main process reads it from disk as it sends it, so a big file
 * is never read into the window nor copied over IPC. Only a file with no path (a pasted picture) goes as its bytes.
 */
import { call, isBridgeError, on, pathOf } from '../shared/lib/bridge';

export type Part = { name: string; value: string }
    | { name: string; file: { name: string; type: string; path: string } }
    | { name: string; file: { name: string; type: string; bytes: Uint8Array } };
type Data = { json?: unknown; form?: Record<string, string>; text?: string; type?: string; multipart?: Part[]; raw?: Uint8Array; headers?: Record<string, string> };

/** What came back: enough for a Response or an XHR */
export type Answer = { status: number; body: string; type: string; page: boolean; url: string; redirected: boolean };

const ORIGIN = location.origin;
/** The app's own files and what the main process serves itself (pictures, fonts, the site's static files) */
const LOCAL = /^\/(?:index\.html|app\.js|styles\.css|window\.css|icon\.png|img\/|fonts\/|static\/|avatar\/|desk\/)/;
/** The chat's icons and GIFs are under /static/ too, but of the site */
const ART = '/static/chat-art/';
const isSite = (u: URL) => u.origin === ORIGIN && (u.pathname.startsWith(ART) || !LOCAL.test(u.pathname));

const PASS_HEADERS = /^(x-piece-sha256|x-m3d-from|x-requested-with|if-match|x-m3d-.+)$/i;

async function bytesOf(b: Blob) { return new Uint8Array(await b.arrayBuffer()); }
/** A file part: by its path when it has one on disk, else its bytes */
async function filePart(name: string, v: Blob): Promise<Part> {
    const fileName = (v as File).name || 'blob';
    const type = v.type || 'application/octet-stream';
    const at = v instanceof File ? pathOf(v) : '';
    return at ? { name, file: { name: fileName, type, path: at } } : { name, file: { name: fileName, type, bytes: await bytesOf(v) } };
}

let ids = 0;
/** An id for one request, so the main process can tell its progress and stop it */
const newId = () => `r${Date.now().toString(36)}-${(ids += 1)}`;
/** Stop a request in the main process too (it may be sending a big file) */
const cancel = (id: string) => { void call('site.cancel', id).catch(() => {}); };
function formOf(params: URLSearchParams): Data {
    const keys = [...params.keys()];
    // a name given twice: as text (an object would keep one)
    if (new Set(keys).size !== keys.length) return { text: params.toString(), type: 'application/x-www-form-urlencoded' };
    return { form: Object.fromEntries(params) };
}

/** A request body as the bridge takes it */
export async function encode(body: unknown, contentType: string): Promise<Data | undefined> {
    if (body === undefined || body === null) return undefined;
    const type = contentType.toLowerCase();
    if (typeof body === 'string') {
        if (/json/.test(type)) { try { return { json: JSON.parse(body) }; } catch { return { text: body, type: contentType }; } }
        if (!type || /x-www-form-urlencoded/.test(type)) return formOf(new URLSearchParams(body));
        return { text: body, type: contentType };
    }
    if (body instanceof URLSearchParams) return formOf(body);
    if (body instanceof FormData) {
        const entries = [...body.entries()];
        if (!entries.some(([, v]) => typeof v !== 'string')) return formOf(new URLSearchParams(entries as [string, string][]));
        const parts: Part[] = [];
        for (const [name, v] of entries) {
            if (typeof v === 'string') parts.push({ name, value: v });
            else parts.push(await filePart(name, v));
        }
        return { multipart: parts };
    }
    if (body instanceof Blob) {
        const t = body.type || contentType;
        if (/json/.test(t) && body.size <= 2_000_000) { try { return { json: JSON.parse(await body.text()) }; } catch { /* as bytes */ } }
        return { raw: await bytesOf(body), type: t || 'application/octet-stream' };
    }
    if (body instanceof ArrayBuffer) return { raw: new Uint8Array(body.slice(0)), type: contentType || 'application/octet-stream' };
    if (ArrayBuffer.isView(body)) return { raw: new Uint8Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength)), type: contentType || 'application/octet-stream' };
    return { text: String(body), type: contentType || 'text/plain' };
}

const json = (v: unknown) => JSON.stringify(v ?? null);
const errorBody = (message: string) => json({ error: message });

let sessionGeneration = 0;

/**
 * One request of the site's code, through the main process. Throws TypeError('Failed to fetch') when the site is out of reach
 * (as fetch does), so the site's own "no network" handling applies.
 */
export async function siteRequest(method: string, url: URL, headers: Headers, body: unknown, id = '', signal?: AbortSignal | null): Promise<Answer> {
    const started = sessionGeneration;
    if (signal?.aborted) throw abortError();
    const path = url.pathname + url.search;
    const m = method.toUpperCase();
    const data = m === 'GET' || m === 'HEAD' ? undefined : await encode(body, headers.get('content-type') || '');
    if (signal?.aborted || started !== sessionGeneration) throw abortError();
    const extra: Record<string, string> = {};
    headers.forEach((v, k) => { if (PASS_HEADERS.test(k) && k.toLowerCase() !== 'x-m3d-page' && k.toLowerCase() !== 'x-m3d-from') extra[k] = v; });
    try {
        if (headers.get('x-m3d-page') === '1') {
            const from = headers.get('x-m3d-from') || undefined;
            const o: Record<string, unknown> = { method: m === 'GET' ? 'GET' : 'POST', ...(from ? { from } : {}), ...(id ? { id } : {}) };
            if (data?.multipart) o.multipart = data.multipart;
            else if (data?.form) o.body = new URLSearchParams(data.form).toString();
            else if (data?.text !== undefined) o.body = data.text;
            const r = await call<{ page?: unknown; url?: string; redirected?: boolean; status?: number; external?: string }>('site.visit', path, o);
            if (r.external !== undefined) return { status: 200, body: '', type: 'text/html', page: false, url: new URL(r.external, ORIGIN).href, redirected: true };
            return { status: r.status || 200, body: json(r.page), type: 'application/json', page: true, url: new URL(r.url || path, ORIGIN).href, redirected: Boolean(r.redirected) };
        }
        const more = { ...(Object.keys(extra).length ? { headers: extra } : {}), ...(id ? { id } : {}) };
        const payload = data ? { ...data, ...more } : (Object.keys(more).length ? more : undefined);
        const r = await call<{ status: number; data: unknown }>('site.call', m, path, payload);
        // the main process says 401 for a redirect to the sign-in page: the site's code reads that as "signed out"
        const out = r.status === 401 && r.data === null;
        const text = typeof r.data === 'string';
        return { status: r.status, body: text ? (r.data as string) : json(r.data), type: text ? 'text/plain' : 'application/json', page: false, url: url.href, redirected: out };
    } catch (err) {
        if (isBridgeError(err)) {
            // (with the main process's own words for it, when it has some: a wrong PC clock, a proxy …)
            if (err.status === 0) { const { zh, en } = err as { zh?: string; en?: string }; throw Object.assign(new TypeError('Failed to fetch'), { zh, en }); }
            if (err.code === 'signed-out') return { status: 401, body: 'null', type: 'application/json', page: false, url: url.href, redirected: true };
            return { status: err.status || 500, body: errorBody(err.message || err.code), type: 'application/json', page: false, url: url.href, redirected: false };
        }
        throw err;
    }
}

function toResponse(a: Answer): Response {
    const nobody = a.status === 204 || a.status === 205 || a.status === 304;
    const status = a.status >= 200 && a.status <= 599 ? a.status : 500;
    const res = new Response(nobody ? null : a.body, { status, headers: { 'content-type': a.type, ...(a.page ? { 'X-M3D-Page': '1' } : {}) } });
    Object.defineProperty(res, 'url', { value: a.url });
    Object.defineProperty(res, 'redirected', { value: a.redirected });
    return res;
}

const abortError = () => new DOMException('The operation was aborted.', 'AbortError');

// ---------- XMLHttpRequest (uploads with progress: chat files, pieces, forms with a file) ----------
type Listener = ((this: unknown, ev: Event) => unknown) | null;

class SiteUpload extends EventTarget {
    onprogress: Listener = null; onload: Listener = null; onloadstart: Listener = null; onloadend: Listener = null;
    onerror: Listener = null; onabort: Listener = null; ontimeout: Listener = null;
}

const NativeXHR = window.XMLHttpRequest;

class SiteXHR extends EventTarget {
    static readonly UNSENT = 0; static readonly OPENED = 1; static readonly HEADERS_RECEIVED = 2; static readonly LOADING = 3; static readonly DONE = 4;
    readonly UNSENT = 0; readonly OPENED = 1; readonly HEADERS_RECEIVED = 2; readonly LOADING = 3; readonly DONE = 4;
    readyState = 0; status = 0; statusText = ''; responseText = ''; responseURL = ''; responseType: XMLHttpRequestResponseType = '';
    timeout = 0; withCredentials = false; upload = new SiteUpload();
    onreadystatechange: Listener = null; onload: Listener = null; onloadstart: Listener = null; onloadend: Listener = null;
    onerror: Listener = null; onabort: Listener = null; ontimeout: Listener = null; onprogress: Listener = null;
    private method = 'GET';
    private url: URL | null = null;
    private headers = new Headers();
    private type = '';
    private page = false;
    private done = false;
    private native: XMLHttpRequest | null = null;

    get response(): unknown {
        if (this.native) return this.native.response;
        if (this.responseType === 'json') { try { return JSON.parse(this.responseText); } catch { return null; } }
        return this.responseText;
    }

    open(method: string, url: string | URL) {
        this.controller?.abort();
        if (!this.done && this.id) cancel(this.id);
        this.stopListening();
        this.id = '';
        this.native?.abort();
        this.native = null;
        this.headers = new Headers();
        this.method = method.toUpperCase();
        this.url = new URL(String(url), location.href);
        this.readyState = 1;
        this.done = false;
        if (!isSite(this.url)) {
            // the app's own files: a real request
            const x = new NativeXHR();
            this.native = x;
            x.open(method, this.url.href);
            for (const ev of ['readystatechange', 'load', 'loadend', 'error', 'abort', 'timeout', 'progress']) {
                x.addEventListener(ev, () => {
                    this.readyState = x.readyState; this.status = x.status; this.statusText = x.statusText; this.responseURL = x.responseURL;
                    if (x.readyState === 4 && (x.responseType === '' || x.responseType === 'text')) this.responseText = x.responseText;
                    this.fire(ev);
                });
            }
        }
    }
    setRequestHeader(name: string, value: string) { if (this.native) this.native.setRequestHeader(name, value); else this.headers.set(name, value); }
    getResponseHeader(name: string) {
        if (this.native) return this.native.getResponseHeader(name);
        const n = name.toLowerCase();
        if (this.readyState < 2) return null;
        if (n === 'content-type') return this.type;
        if (n === 'x-m3d-page') return this.page ? '1' : null;
        return null;
    }
    getAllResponseHeaders() {
        if (this.native) return this.native.getAllResponseHeaders();
        return this.readyState < 2 ? '' : `content-type: ${this.type}\r\n${this.page ? 'x-m3d-page: 1\r\n' : ''}`;
    }
    overrideMimeType(_m: string) { /* answers are text or JSON */ }

    private fire(type: string, target: EventTarget = this, init: ProgressEventInit = {}) {
        const ev = new ProgressEvent(type, init);
        const h = (target as unknown as Record<string, Listener>)[`on${type}`];
        try { h?.call(target, ev); } catch (err) { console.error(err); }
        target.dispatchEvent(ev);
    }

    private id = '';
    private controller?: AbortController;
    private off: (() => void) | null = null;

    send(body?: Document | XMLHttpRequestBodyInit | null) {
        if (this.native) { this.native.timeout = this.timeout; this.native.responseType = this.responseType; this.native.send(body as XMLHttpRequestBodyInit); return; }
        const url = this.url!;
        let size = body instanceof Blob ? body.size : typeof body === 'string' ? body.length : body instanceof FormData
            ? [...body.values()].reduce((n, v) => n + (typeof v === 'string' ? v.length : v.size), 0) : 0;
        const id = newId();
        this.id = id;
        this.controller = new AbortController();
        // the real progress, as the main process reads the file out ('upload' { id, loaded, total }: total is the whole body)
        this.off = on('upload', (u) => {
            if (u.id !== id || this.done) return;
            size = u.total || size;
            this.fire('progress', this.upload, { lengthComputable: true, loaded: Math.min(u.loaded, size), total: size });
        });
        let timer: ReturnType<typeof setTimeout> | undefined;
        if (this.timeout > 0) timer = setTimeout(() => { if (this.id === id) this.end('timeout'); }, this.timeout);
        this.fire('loadstart', this);
        this.fire('loadstart', this.upload, { lengthComputable: true, loaded: 0, total: size });
        siteRequest(this.method, url, this.headers, body ?? undefined, id, this.controller.signal).then((a) => {
            clearTimeout(timer);
            if (this.id !== id) return;
            this.stopListening();
            if (this.done) return;
            this.fire('progress', this.upload, { lengthComputable: true, loaded: size, total: size });
            this.fire('load', this.upload, { lengthComputable: true, loaded: size, total: size });
            this.fire('loadend', this.upload, { lengthComputable: true, loaded: size, total: size });
            this.done = true;
            this.status = a.status;
            this.statusText = String(a.status);
            this.responseText = a.status === 204 ? '' : a.body;
            this.responseURL = a.url;
            this.type = a.type;
            this.page = a.page;
            this.readyState = 2; this.fire('readystatechange');
            this.readyState = 4; this.fire('readystatechange');
            this.fire('load', this, { lengthComputable: true, loaded: this.responseText.length, total: this.responseText.length });
            this.fire('loadend', this);
        }, () => { clearTimeout(timer); if (this.id === id) this.end('error'); });
    }
    private stopListening() { this.off?.(); this.off = null; }
    private end(how: 'error' | 'abort' | 'timeout') {
        this.stopListening();
        if (this.done) return;
        // stopped here (abort, timeout): stopped in the main process too
        if (how !== 'error' && this.id) { this.controller?.abort(); cancel(this.id); }
        this.done = true;
        this.status = 0;
        this.readyState = 4;
        this.fire('readystatechange');
        this.fire(how, this.upload);
        this.fire('loadend', this.upload);
        this.fire(how);
        this.fire('loadend');
    }
    abort() {
        if (this.native) { this.native.abort(); return; }
        if (this.readyState === 0 || this.done) return;
        this.end('abort');
    }
}

let installed = false;
/** Puts the layer in place (once, before any site code runs) */
export function installNet() {
    if (installed) return;
    installed = true;
    on('signed-out', () => { sessionGeneration++; });
    const nativeFetch = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const req = input instanceof Request ? input : null;
        const url = new URL(req ? req.url : String(input), location.href);
        if (!isSite(url)) return nativeFetch(input, init);
        const signal = init.signal ?? req?.signal ?? null;
        if (signal?.aborted) throw abortError();
        const headers = new Headers(init.headers ?? req?.headers);
        const started = sessionGeneration;
        const body = init.body ?? (req && req.method !== 'GET' && req.method !== 'HEAD' ? await req.blob() : undefined);
        if (signal?.aborted || started !== sessionGeneration) throw abortError();
        const id = signal ? newId() : '';
        const asked = siteRequest(init.method || req?.method || 'GET', url, headers, body, id, signal).then(toResponse);
        if (!signal) return asked;
        return new Promise<Response>((ok, fail) => {
            // aborted: the main process stops the request too (it may be sending a big file)
            const stop = () => { cancel(id); fail(abortError()); };
            signal.addEventListener('abort', stop, { once: true });
            asked.then((r) => { signal.removeEventListener('abort', stop); ok(r); }, (e) => { signal.removeEventListener('abort', stop); fail(e); });
        });
    };
    window.XMLHttpRequest = SiteXHR as unknown as typeof XMLHttpRequest;
    const beacon = navigator.sendBeacon?.bind(navigator);
    navigator.sendBeacon = (url: string | URL, data?: BodyInit | null) => {
        const u = new URL(String(url), location.href);
        if (!isSite(u)) return beacon ? beacon(url, data) : false;
        void siteRequest('POST', u, new Headers(), data ?? undefined).catch(() => {});
        return true;
    };
}
