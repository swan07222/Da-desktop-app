/**
 * Moving between the app's screens, the way the website's own router does it (website app/src/core/router.ts): a screen's
 * data comes from the site (through the main process, channel site.visit) and is drawn here, and the window's address follows
 * (app://m3d/g/work …). Only the screens the app has open here (APP below: chat, meetings, tasks, and the app's own /desk/…
 * screens); every other page of the website opens in the person's browser, links to files are saved (site.download).
 */
import { call } from '../bridge';
import type { PageObject, Shared } from './types';
import { startDownload } from './downloads';
import { encode } from './net';
import { getLang } from './i18n';
import { w } from '../desk/words';

type Listener = (page: PageObject, how: { scroll: boolean; at?: number }) => void;
let listener: Listener = () => {};
let current: PageObject | null = null;
let shown = location.href;
let quiet = false;
/** The page on screen came from a refresh in the background. */
export const wasQuiet = () => quiet;
let turn = 0;
let pending = 0;
const busy = new Set<(on: boolean) => void>();

export const onPage = (fn: Listener) => { listener = fn; };
export const onBusy = (fn: (on: boolean) => void) => { busy.add(fn); return () => { busy.delete(fn); }; };
export const setPage = (p: PageObject) => { current = p; };
export const currentPage = () => current;
const setBusy = (d: number) => { pending += d; busy.forEach((f) => f(pending > 0)); };

const guards = new Set<() => boolean>();
export function guardLeave(fn: () => boolean) { guards.add(fn); return () => { guards.delete(fn); }; }
export const mayLeave = () => [...guards].every((g) => g());

type VisitOptions = {
    method?: string;
    /** a form's fields: urlencoded text, URLSearchParams or FormData (with files: sent as multipart) */
    body?: BodyInit;
    keep?: boolean;
    replace?: boolean;
    quiet?: boolean;
    asked?: boolean;
};

export function safeDecode(s: string) {
    try { return decodeURIComponent(s); } catch { return ''; }
}
export const hashElement = () => (location.hash ? document.getElementById(safeDecode(location.hash.slice(1))) : null);

/** Headers that ask the server for a page as JSON (core/net.ts sends such a request to site.visit) */
export const PAGE_HEADERS = { 'X-M3D-Page': '1', Accept: 'text/html' } as const;
export const isPageAnswer = (res: Response) => res.headers.get('X-M3D-Page') === '1';

export class VisitError extends Error {
    constructor(message: string, readonly status: number) { super(message); }
}

// ---------- which addresses are files, pages of the site, or the app's own pages
const DESK = /^\/desk\/(studio|settings|team|review)$/;
/** The website's pages the app draws itself: chat, meetings, and a group's tasks (each tab of it) */
const APP = /^\/(?:chat(?:\/c\/[A-Za-z0-9_.:-]{1,120})?|meet(?:\/[A-Za-z0-9_-]{1,80})?|[A-Za-z0-9_.:-]{1,120}\/work(?:\/(?:fix|review|approved))?)$/;
/** The site's file addresses (its own list, website core/router.ts FILE, and the ones its pages link as downloads) */
const FILE = /\/(download|download-all|repair-download|package|result|comparison|delivery|sha256|export|thumb|source)(\/|$)|\/file\/[A-Za-z]+\/\d+$|^\/chat\/files\/|\/statements\/[^/]+\/download|\.(zip|rar|7z|blend|mp4|mov|json|csv|xlsx|xls|pdf|txt|py|jpg|jpeg|png|webp)$/i;
/** Addresses that look like files but are pages (the list inside a submitted ZIP) or pictures shown in the page */
const NOT_FILE = /\/result\/(contents|white)$|\/(delivery)\/(abandoned|unfinished)$|^\/(client|dispatch)\/projects\/[^/]+\/delivery$/;
const isFile = (pathname: string, search = '') => /[?&](download|dl)=1(&|$)/.test(search) || (FILE.test(pathname) && !NOT_FILE.test(pathname));
/** A same-site path the window may ask for: plain parts only (src/main/shared/rules.js checks the same in the main process) */
const SAFE = /^(\/[A-Za-z0-9_.:@~-]{1,160})+\/?$|^\/$/;
const clean = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p);
export const isAppPage = (pathname: string) => {
    const p = clean(pathname);
    if (DESK.test(p)) return true;
    if (!SAFE.test(p) || p.split('/').some((x) => x === '.' || x === '..')) return false;
    return APP.test(p) && !isFile(p);
};

// ---------- the app's own pages (/desk/studio, /desk/settings, /desk/team): drawn here, nothing is asked of the site
const DESK_PAGES = { studio: 'Ybtianke Studio', settings: 'Settings', team: 'Team now', review: 'Review' } as const;
/** The window title of an app page, in the language shown */
const deskTitle = (name: keyof typeof DESK_PAGES) => ({ studio: w().studio, settings: w().settings, team: w().teamNow, review: w().reviewRail })[name] ?? DESK_PAGES[name];
let offlineShared: () => Shared = () => ({ lang: 'zh', path: '/desk/studio', testSite: false, me: null, nav: [], navGroup: '', navHit: false, chatUnread: 0 });
/** The shared part of an app page when no site page was shown yet (signed out: no menu, no account) */
export const setOfflineShared = (fn: () => Shared) => { offlineShared = fn; };
export function deskPage(pathname: string): PageObject | null {
    const m = DESK.exec(clean(pathname));
    if (!m) return null;
    const name = m[1] as keyof typeof DESK_PAGES;
    const base = current?.shared ?? offlineShared();
    // the site's menu stays, with nothing in it marked open
    const nav = base.nav.map((g) => ({ ...g, on: false, items: g.items.map((it) => ({ ...it, on: false })) }));
    return { page: `desk-${name}`, title: `${deskTitle(name)} · Ybtianke`, css: name === 'team' || name === 'review' ? ['account', 'org'] : ['account', 'auth'], bodyClass: 'ac-body dk-body', props: {}, shared: { ...base, lang: getLang(), path: pathname, nav, navHit: false }, url: pathname, v: current?.v ?? '' };
}

/** A site address the app does not show: in the person's browser */
export const openOutside = (href: string) => {
    const u = new URL(href, location.href);
    void call('app.openExternal', u.protocol === 'app:' ? u.pathname + u.search + u.hash : u.href).catch(() => {});
};

type Answer = { page?: PageObject; url?: string; redirected?: boolean; external?: string; status?: number };

export async function visit(href: string, o: VisitOptions = {}): Promise<PageObject | null> {
    const url = new URL(href, location.href);
    const method = (o.method || 'GET').toUpperCase();
    const top = method !== 'GET' || o.keep ? window.scrollY : 0;
    if (url.origin !== location.origin) { openOutside(url.href); return null; }
    if (method === 'GET' && isFile(url.pathname, url.search)) { startDownload(url.pathname + url.search); return null; }
    if (method === 'GET' && !isAppPage(url.pathname)) { openOutside(url.href); return null; }
    if (method === 'GET' && !o.keep && !o.asked && !mayLeave()) return null;
    const mine = (turn += 1);
    const desk = method === 'GET' ? deskPage(url.pathname) : null;
    if (desk) {
        if (!o.keep) history[url.href === location.href || o.replace ? 'replaceState' : 'pushState']({ m3d: 1 }, '', url.pathname + url.search + url.hash);
        current = desk;
        quiet = Boolean(o.quiet);
        shown = location.href;
        listener(desk, { scroll: !o.keep });
        return desk;
    }
    if (!o.quiet) setBusy(1);
    try {
        let res: Answer;
        try {
            const from = location.pathname + location.search;
            if (method === 'GET') {
                res = await call<Answer>('site.visit', url.pathname + url.search, { method, ...(o.keep ? { from } : {}) });
            } else {
                const data = await encode(o.body, typeof o.body === 'string' ? 'application/x-www-form-urlencoded' : '');
                const body = data?.form ? new URLSearchParams(data.form).toString() : data?.text ?? '';
                res = await call<Answer>('site.visit', url.pathname + url.search, { method, body, ...(data?.multipart ? { multipart: data.multipart } : {}), from });
            }
        } catch (err) {
            const e = err as { status?: number; message?: string };
            throw new VisitError(e?.message || String(e?.status ?? ''), e?.status ?? 0);
        }
        if (res.external !== undefined) { openOutside(res.external); return null; }
        const next = res.page!;
        if (mine !== turn) return null;
        const to = new URL(res.redirected || method !== 'GET' ? res.url || url.pathname : url.href, location.href);
        if (!to.hash && url.hash) to.hash = url.hash;
        const here = Boolean(res.redirected) && to.pathname === location.pathname && to.search === location.search;
        const stay = (o.keep && (!res.redirected || here)) || (method !== 'GET' && !res.redirected);
        const hold = (method !== 'GET' || !!o.keep) && (!res.redirected || to.pathname === location.pathname);
        if (!stay) history[to.href === location.href || o.replace ? 'replaceState' : 'pushState']({ m3d: 1 }, '', to.pathname + to.search + to.hash);
        current = next;
        quiet = Boolean(o.quiet);
        shown = location.href;
        listener(next, { scroll: !stay && !hold, at: hold ? top : undefined });
        return next;
    } finally {
        if (!o.quiet) setBusy(-1);
    }
}

/** Opens a page through the router; a failure says so (the page shown stays) */
export const go = (href: string, o: VisitOptions = {}) => visit(href, o).catch((err) => { onFail(err); return null; });
let onFail: (err: unknown) => void = () => {};

const IN_ROW = 'a, button, input, select, textarea, summary, details, form, label, dialog';
/** A table row that opens href when clicked outside its own controls (one window: Ctrl opens it here too) */
export function rowLink(href: string) {
    const open = (e: { target: EventTarget; type: string; button: number; ctrlKey: boolean; metaKey: boolean }) => {
        if ((e.target as Element).closest(IN_ROW)) return;
        if (e.type === 'auxclick') return;
        if (String(window.getSelection() ?? '')) return;
        void go(href);
    };
    return { onClick: open, onAuxClick: open };
}

/** The same page again, with fresh data. */
export const reload = (o: VisitOptions = {}) => (pending ? Promise.resolve(null) : visit(location.pathname + location.search, { keep: true, quiet: true, ...o }));

/**
 * Plain <a href> links work: site pages open here, files are saved, anything else opens in the browser. failed: a page did
 * not open (no network, refused)
 */
export function startRouter(failed: (err: unknown) => void) {
    onFail = failed;
    document.addEventListener('click', (e) => {
        if (e.defaultPrevented || e.button !== 0) return;
        const a = (e.target as Element).closest?.('a[href]') as HTMLAnchorElement | null;
        if (!a) return;
        const raw = a.getAttribute('href') || '';
        if (raw.startsWith('#')) return;
        const u = new URL(a.href, location.href);
        // a file the page made itself (an export, a picture): left to the browser (the main process saves it)
        if (u.protocol === 'blob:' || u.protocol === 'data:') return;
        e.preventDefault();
        if (u.protocol !== 'app:') { openOutside(u.href); return; }
        if (u.hash && u.pathname === location.pathname && u.search === location.search) {
            history.pushState({ m3d: 1 }, '', u.pathname + u.search + u.hash);
            hashElement()?.scrollIntoView();
            window.dispatchEvent(new HashChangeEvent('hashchange'));
            return;
        }
        if (isFile(u.pathname, u.search) || a.hasAttribute('download')) { startDownload(u.pathname + u.search, a.getAttribute('download') || ''); return; }
        if (!isAppPage(u.pathname)) { openOutside(u.href); return; }
        void go(u.pathname + u.search + u.hash);
    });
    // a middle click must not open a window
    document.addEventListener('auxclick', (e) => { if ((e.target as Element).closest?.('a[href]')) e.preventDefault(); });
    window.addEventListener('popstate', (e) => {
        const was = new URL(shown);
        if (!e.state && location.hash && was.pathname === location.pathname && was.search === location.search) return;
        if (!mayLeave()) { history.pushState({ m3d: 1 }, '', shown); return; }
        void visit(location.href, { replace: true, asked: true }).catch(failed);
    });
    history.replaceState({ m3d: 1 }, '');
}
