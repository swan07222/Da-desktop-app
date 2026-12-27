import { on } from './bridge';
import { createStore } from './store';

/** Calls to the JSON endpoints. Throws ApiError with the server's message. */
export class ApiError extends Error {
    constructor(message: string, readonly status: number, readonly data: unknown) { super(message); }
}

// sent to the sign-in page (session expired): the answer is HTML, not data
const toLogin = (res: Response) => res.redirected && /^\/login(\/|$)/.test(new URL(res.url, location.href).pathname);

async function read<T>(res: Response, strict = false): Promise<T> {
    if (toLogin(res)) throw new ApiError('signed out', 401, null);
    const type = res.headers.get('content-type') || '';
    const json = /json/.test(type);
    const data: unknown = json ? await res.json().catch(() => null) : await res.text();
    // a JSON endpoint that answered with something else (a login or error page)
    if (strict && res.ok && !json) throw new ApiError(res.redirected ? 'signed out' : 'not json', res.redirected ? 401 : res.status, null);
    if (!res.ok) {
        const d = data as { error?: string; message?: string } | null;
        const message = typeof data === 'string' ? (/^\s*</.test(data) ? '' : data) : String(d?.error || d?.message || '');
        throw new ApiError(message || `${res.status}`, res.status, data);
    }
    return data as T;
}

/**
 * Reads of data in a row that got no answer (no network, the server down or failing). The pages' regular checks drop a failed
 * one quietly and try again; after a few the app says that what is shown may be out of date (core/App.tsx).
 */
export const misses = createStore(0);
const miss = (on: boolean) => { const n = on ? misses.get() + 1 : 0; if (n !== misses.get()) misses.set(n); };
// the main process reached the site again: the next regular check can be minutes away
on('net', (x) => { if (typeof x === 'boolean' ? x : x?.online !== false) miss(false); });

export const getJson = <T>(url: string, init: RequestInit = {}) =>
    fetch(url, { credentials: 'same-origin', ...init, headers: { Accept: 'application/json', ...init.headers } }).then(
        (r) => { miss(r.status >= 500); return read<T>(r, true); },
        (err: unknown) => { if (!(err instanceof DOMException && err.name === 'AbortError')) miss(true); throw err; }
    );

/** body: an object (sent as a form), FormData, or text with your own content-type header */
export function post<T>(url: string, body?: Record<string, unknown> | FormData | URLSearchParams | string, init: RequestInit = {}) {
    const form = body && typeof body === 'object' && !(body instanceof FormData) && !(body instanceof URLSearchParams)
        ? new URLSearchParams(Object.entries(body).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)]))
        : (body as BodyInit | undefined);
    return fetch(url, { method: 'POST', credentials: 'same-origin', ...init, body: form, headers: { Accept: 'application/json', ...init.headers } }).then((r) => read<T>(r));
}
export const postJson = <T>(url: string, data: unknown) => post<T>(url, JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
