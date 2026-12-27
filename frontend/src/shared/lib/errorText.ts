// What went wrong, in words a person can read (zh/en): the main process's own words when it sent them, then the site's own sentence
// (it answers in the person's language: "Li took this shot a minute ago"), else words for the common codes and statuses. Never a
// raw code, status or address ("no-access", "bad method", "404").
import { said, w } from '../i18n/words';

type Err = { status?: number; code?: string; message?: string; zh?: string; en?: string; hint?: { zh?: string; en?: string } | null };

/**
 * A sentence of the site's, for a person: Chinese, or English of three words and more (most of the site's end without a full stop); not
 * a code, a status line, a page, or a developer's note. The main process has the same rule (backend/shared/hints.js)
 */
export function sentence(x: unknown) {
    const s = typeof x === 'string' ? x.trim() : '';
    if (!s || s.length > 300 || /[<>{}]|https?:|^HTTP \d|\n\s*at /.test(s)) return '';
    return /[\u4e00-\u9fff]/.test(s) || (/^[A-Z][^\s_]*(?:\s+\S+){2,}$/.test(s) && /[a-z]/.test(s)) ? s : '';
}

export function errorText(e: unknown): string {
    const t = w();
    const x: Err = e && typeof e === 'object' ? (e as Err) : {};
    const own = said(x);
    if (own) return own;
    const code = String(x.code || x.message || '').toLowerCase();
    const status = typeof x.status === 'number' ? x.status : -1;
    // fetch's own failure (no answer at all) or a status 0 from the main process
    if (status === 0 || (e instanceof TypeError && /fetch|network|load failed/i.test(e.message)) || /network|failed to fetch|offline|timeout|unreachable/.test(code)) return t.errNetwork;
    if (status === 401 || /signed[- ]out|login/.test(code)) return t.errSignedOut;
    // a refusal says why, in the site's words
    const why = status >= 400 && status < 500 && status !== 404 ? sentence(x.message) : '';
    if (why) return why;
    if (status === 403 || /no-access|forbidden/.test(code)) return t.errNoAccess;
    if (status === 404 || /not[- ]found/.test(code)) return t.errNotFound;
    if (status === 409) return t.errConflict;
    if (status === 429 || /too many|rate/.test(code)) return t.errTooMany;
    if (status >= 500) return t.errServer;
    return t.errOther;
}

/** Why a transfer failed: the site's own reason, else the main process's words */
export const whyFailed = (x: { text?: string; hint?: Err['hint'] }) => x.text || said(x.hint);

/** The site (or this PC) said no: what is shown is older than what it knows, so it is asked for again. No answer at all says nothing of that */
export function refused(e: unknown) {
    const status = Number((e as Err | null | undefined)?.status);
    return status >= 400 && status < 500 && status !== 401;
}
