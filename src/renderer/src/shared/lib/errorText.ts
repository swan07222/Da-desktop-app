// What went wrong, in words a person can read (zh/en): the main process's own words when it sent them, else words for the
// common codes and statuses. Never a raw code, status or address ("no-access", "bad method", "404").
import { said, w } from '../i18n/words';

type Err = { status?: number; code?: string; message?: string; zh?: string; en?: string; hint?: { zh?: string; en?: string } | null };

export function errorText(e: unknown): string {
    const t = w();
    const x: Err = e && typeof e === 'object' ? (e as Err) : {};
    const own = said(x);
    if (own) return own;
    const code = String(x.code || x.message || '').toLowerCase();
    const status = typeof x.status === 'number' ? x.status : -1;
    // codes with their own words (before the status: 'studio-open' is a 409, 'open-failed' a 500)
    if (code === 'studio-open') return t.errStudioOpen;
    if (code === 'open-failed') return t.errOpenFailed;
    // fetch's own failure (no answer at all) or a status 0 from the main process
    if (status === 0 || (e instanceof TypeError && /fetch|network|load failed/i.test(e.message)) || /network|failed to fetch|offline|timeout|unreachable/.test(code)) return t.errNetwork;
    if (status === 401 || /signed[- ]out|login/.test(code)) return t.errSignedOut;
    if (status === 403 || /no-access|forbidden/.test(code)) return t.errNoAccess;
    if (status === 404 || /not[- ]found/.test(code)) return t.errNotFound;
    if (status === 409) return t.errConflict;
    if (status === 429 || /too many|rate/.test(code)) return t.errTooMany;
    if (status >= 500) return t.errServer;
    return t.errOther;
}
