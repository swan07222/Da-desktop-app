/**
 * Moving between the app's screens, the way the website's own router does it (website app/src/core/router.ts): a screen's
 * data comes from the site (through the main process, channel site.visit) and is drawn here, and the window's address follows
 * (app://m3d/g/work …). Only the screens the app has open here (APP below: chat, meetings, tasks, and the app's own /desk/…
 * screens); every other page of the website opens in the person's browser, links to files are saved (site.download).
 */
import { call } from '../shared/lib/bridge';
import type { PageObject, Shared } from '../shared/lib/types';
import { startDownload } from '../shared/lib/downloads';
import { encode } from './net';
import { getLang, t } from '../shared/i18n/i18n';
import { w } from '../shared/i18n/words';
import { hw } from '../features/hub/words';

type Listener = (page: PageObject, how: { scroll: boolean; at?: number }) => void;
const nobody: Listener = () => {};
let listener: Listener = nobody;
let current: PageObject | null = null;
let shown = location.href;
let quiet = false;
/** The page on screen came from a refresh in the background. */
export const wasQuiet = () => quiet;
let turn = 0;
let pending = 0;
const busy = new Set<(on: boolean) => void>();

/** Who hears of each new page (one at a time: the signed-in pages or the offline screens); returns the way to stop */
export const onPage = (fn: Listener) => { listener = fn; return () => { if (listener === fn) listener = nobody; }; };
export const onBusy = (fn: (on: boolean) => void) => { busy.add(fn); return () => { busy.delete(fn); }; };
export const setPage = (p: PageObject) => { current = p; };
/** The site's menu and person of now, for the app's own pages (they come without the site's answer) */
export const setShared = (s: Shared) => { if (current) current = { ...current, shared: { ...current.shared, me: s.me, nav: s.nav, views: s.views } }; };
/** Signed out: the page shown says who it was for, and one still on its way is that person's too */
export const forgetPage = () => { current = null; turn += 1; };
const setBusy = (d: number) => { pending += d; busy.forEach((f) => f(pending > 0)); };

type VisitOptions = {
    method?: string;
    /** a form's fields: urlencoded text, URLSearchParams or FormData (with files: sent as multipart) */
    body?: BodyInit;
    keep?: boolean;
    replace?: boolean;
    quiet?: boolean;
    /** the site is known to be out of reach: a chat address is not asked for, the chats kept on this PC are shown */
    away?: boolean;
    /** the app opens it by itself (a start), nobody pressed anything: a page the app does not have is not opened in the browser */
    own?: boolean;
};

function safeDecode(s: string) {
    try { return decodeURIComponent(s); } catch { return ''; }
}
export const hashElement = () => (location.hash ? document.getElementById(safeDecode(location.hash.slice(1))) : null);

/** A page that did not open; with the main process's own words for it, when it had some (a wrong PC clock, a proxy …) */
class VisitError extends Error {
    readonly code?: string;
    constructor(message: string, readonly status: number, more: { code?: string; zh?: string; en?: string } = {}) { super(message); Object.assign(this, more); }
}

// ---------- which addresses are files, pages of the site, or the app's own pages
const DESK = /^\/desk\/(studio|settings|team|review|teams|trials|start|hall(?:\/(?:new|h_[A-Za-z0-9]{1,40}(?:\/edit)?))?)$/;
/** One id in an address (a conversation, a work group): the same rule as the main process's (backend/shared/rules.js S) */
const ID = '[A-Za-z0-9_.:-]{1,120}';
/** The website's pages the app draws itself: chat, announcements, briefs, a project's guide, a general project's tasks, my plan and pay, a client's projects, meetings, a group's tasks (each tab of it), and one shot (the site leads on to its tab) */
const APP = new RegExp(`^/(?:chat(?:/c/${ID}|/help)?|notices|briefs(?:/${ID})?|documents|work(?:/items/${ID})?|work/shot/${ID}|plan|earnings|client(?:/work|/projects/${ID})?|meet(?:/[A-Za-z0-9_-]{1,80})?|${ID}/work(?:/(?:fix|review|approved|final))?)$`);
const CHAT = new RegExp(`^/chat(?:/c/(${ID}))?/?$`);
/** The chat page's conversation in an address: '' for the list, null when the address is not the chat page */
export function chatIdOf(pathname: string): string | null {
    const m = CHAT.exec(pathname);
    return m ? m[1] || '' : null;
}
/** The chat page's address for a conversation (an id the app's addresses cannot hold: the list) */
export const chatPath = (id: string) => (id && new RegExp(`^${ID}$`).test(id) ? `/chat/c/${id}` : '/chat');
/** The site's pages the app has as a screen of its own */
const OWN: [RegExp, string][] = [[/^\/hall(\/h_[A-Za-z0-9]{1,40})?$/, '/desk/hall$1'], [/^\/(?:reviewer|team\/review)(?:\/.*)?$/, '/desk/review'], [/^\/team$/, '/desk/teams'], [/^\/start$/, '/desk/start']];
/** The app's address for a page of the site ('/chat' when the app has none): what a notification is about */
export function appPath(href: string) {
    const u = new URL(href || '/chat', location.href);
    const own = OWN.find(([site]) => site.test(clean(u.pathname)));
    return own ? clean(u.pathname).replace(...own) : u.origin === location.origin && isAppPage(u.pathname) ? u.pathname + u.search + u.hash : '/chat';
}
/** The site's file addresses (its own list, website core/router.ts FILE, and the ones its pages link as downloads) */
const FILE = /\/(download|download-all|repair-download|package|result|comparison|delivery|sha256|export|thumb|source)(\/|$)|\/file\/[A-Za-z]+\/\d+$|^\/chat\/files\/|\/statements\/[^/]+\/download|\.(zip|rar|7z|blend|mp4|mov|json|csv|xlsx|xls|pdf|txt|py|jpg|jpeg|png|webp)$/i;
/** Addresses that look like files but are pages (the list inside a submitted ZIP) or pictures shown in the page */
const NOT_FILE = /\/result\/(contents|white)$|\/(delivery)\/(abandoned|unfinished)$|^\/(client|dispatch)\/projects\/[^/]+\/delivery$/;
const isFile = (pathname: string, search = '') => /[?&](download|dl)=1(&|$)/.test(search) || (FILE.test(pathname) && !NOT_FILE.test(pathname));
/** A same-site path the window may ask for: plain parts only (backend/shared/rules.js checks the same in the main process) */
const SAFE = /^(\/[A-Za-z0-9_.:@~-]{1,160})+\/?$|^\/$/;
const clean = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p);
export const isAppPage = (pathname: string) => {
    const p = clean(pathname);
    if (DESK.test(p)) return true;
    if (!SAFE.test(p) || p.split('/').some((x) => x === '.' || x === '..')) return false;
    return APP.test(p) && !isFile(p);
};

// ---------- the app's own pages (/desk/studio, /desk/settings, /desk/team): drawn here, nothing is asked of the site
type DeskName = 'studio' | 'settings' | 'team' | 'review' | 'teams' | 'trials' | 'start' | 'hall';
/** The window title of an app page, in the language shown */
const deskTitle = (name: DeskName) => ({ studio: w().studio, settings: w().settings, team: w().teamNow, review: w().reviewRail, teams: hw().teams, trials: hw().trials, start: hw().start, hall: hw().projects })[name];
let offlineShared: () => Shared = () => ({ lang: 'zh', path: '/desk/studio', testSite: false, me: null, nav: [], navGroup: '', navHit: false, chatUnread: 0 });
/** The shared part of an app page when no site page was shown yet (signed out: no menu, no account) */
export const setOfflineShared = (fn: () => Shared) => { offlineShared = fn; };
export function deskPage(pathname: string): PageObject | null {
    const m = DESK.exec(clean(pathname));
    if (!m) return null;
    // (a project post's address: /desk/hall/<id>, the rest is the page's)
    const [name, ...rest] = m[1].split('/') as [DeskName, ...string[]];
    const base = current?.shared ?? offlineShared();
    // the site's menu stays, with nothing in it marked open
    const nav = base.nav.map((g) => ({ ...g, on: false, items: g.items.map((it) => ({ ...it, on: false })) }));
    return { page: `desk-${name}`, title: `${deskTitle(name)} · Ybtianke`, css: name === 'team' ? ['account', 'org'] : name === 'review' ? ['account', 'org', 'review'] : name === 'studio' || name === 'settings' ? ['account', 'auth'] : ['account', 'briefs'], bodyClass: 'ac-body dk-body', props: rest.length ? { sub: rest.join('/') } : {}, shared: { ...base, lang: getLang(), path: pathname, nav, navHit: false }, url: pathname, v: current?.v ?? '' };
}

/**
 * The chat screen without the site's answer: its page holds no chats itself, and the ones kept on this PC come from the main
 * process, which says so (chat.list, chat.messages). null: another address, or nobody let in is signed in
 */
function chatPage(pathname: string): PageObject | null {
    const open = chatIdOf(pathname);
    const base = current?.shared ?? offlineShared();
    if (open === null || !base.me?.active) return null;
    return {
        page: 'chat', title: `${t('common.chat')} · Ybtianke`, css: ['account', 'chat'], bodyClass: 'ch-body', url: pathname, v: current?.v ?? '',
        props: { me: base.me.id, admin: base.me.admin, open }, shared: { ...base, lang: getLang(), path: '/chat', navHit: false }
    };
}
/** No answer from the site, or one that says it is in trouble */
const isAway = (e: { status?: number; code?: string }) => e.code === 'network' || e.status === 408 || (e.status ?? 0) >= 500;

/** The error page drawn here when the site's answer had no page in it */
function errorPage(status: number, at: string): PageObject {
    const base = current?.shared ?? offlineShared();
    return {
        page: 'error', title: `${t('core.App.somethingWentWrongOnThis')} · Ybtianke`, css: ['account'], bodyClass: 'ac-body', url: at, v: current?.v ?? '',
        props: { status, title: t('core.App.somethingWentWrongOnThis'), message: t('common.thatDidNotWorkPlease'), back: null, home: '/chat' },
        shared: { ...base, lang: getLang(), path: at }
    };
}

/**
 * Whether a page is drawn inside the app's rail (features/shell/Shell): the work screens always, the app's own Studio and
 * Settings (and a site page the app does not draw) whenever someone is signed in, not found and error pages for a member let in,
 * and the password check never. The rail is drawn once above the page (PageHost), so moving between screens keeps it.
 */
export function wantsRail(page: string, me: { active?: boolean } | null | undefined, online: boolean): boolean {
    if (page === 'confirm-password') return false;
    if (page === '404' || page === 'error') return Boolean(me?.active);
    if (['chat', 'meet', 'org-work', 'desk-team', 'desk-review', 'no-access'].includes(page)) return true;
    return Boolean(me) || online;
}

/** A site address the app does not show: in the person's browser */
export const openOutside = (href: string) => {
    const u = new URL(href, location.href);
    void call('app.openExternal', u.protocol === 'app:' ? u.pathname + u.search + u.hash : u.href).catch(() => {});
};

type Answer = { page?: PageObject; url?: string; redirected?: boolean; external?: string; status?: number };

/** Request bounded active work lists without changing the user's navigation URL.
 * Older servers ignore the flag. Deep links need the selected row even outside page one. */
export function workPagePath(url: URL) {
    const href = url.pathname + url.search;
    if (!/^\/(?!client\/)[^/]+\/work(?:\/(?:fix|review))?$/.test(url.pathname) || url.hash ||
        url.searchParams.has('open') || url.searchParams.has('find') || url.searchParams.has('deskList') ||
        url.searchParams.get('page') === 'all') return href;
    return href + (url.search ? '&' : '?') + 'deskList=1';
}

export async function visit(href: string, o: VisitOptions = {}): Promise<PageObject | null> {
    const url = new URL(href, location.href);
    const method = (o.method || 'GET').toUpperCase();
    const top = method !== 'GET' || o.keep ? window.scrollY : 0;
    if (url.origin !== location.origin) { openOutside(url.href); return null; }
    if (method === 'GET' && isFile(url.pathname, url.search)) { startDownload(url.pathname + url.search); return null; }
    if (method === 'GET' && !isAppPage(url.pathname)) { openOutside(url.href); return null; }
    const mine = (turn += 1);
    const desk = method === 'GET' ? deskPage(url.pathname) ?? (o.away ? chatPage(url.pathname) : null) : null;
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
                res = await call<Answer>('site.visit', workPagePath(url), { method, ...(o.keep ? { from } : {}) });
            } else {
                const data = await encode(o.body, typeof o.body === 'string' ? 'application/x-www-form-urlencoded' : '');
                const body = data?.form ? new URLSearchParams(data.form).toString() : data?.text ?? '';
                res = await call<Answer>('site.visit', url.pathname + url.search, { method, body, ...(data?.multipart ? { multipart: data.multipart } : {}), from });
            }
        } catch (err) {
            const e = (err || {}) as { status?: number; message?: string; code?: string; zh?: string; en?: string };
            const page = method === 'GET' && isAway(e) ? chatPage(url.pathname) : null;
            if (!page) throw new VisitError(e.message || String(e.status ?? ''), e.status ?? 0, { code: e.code, zh: e.zh, en: e.en });
            res = { page };
        }
        if (res.external !== undefined) {
            // a form refused with words on a page the app does not have (nothing free to take: /start?err=…): said here
            const why = method === 'GET' ? '' : new URL(res.external, location.href).searchParams.get('err') || '';
            if (why) throw new VisitError(why, 409, { zh: why, en: why });
            if (!o.own) openOutside(res.external);
            return null;
        }
        if (mine !== turn) return null;
        // an answer with no page (and no address elsewhere): the error page, not nothing
        const next = res.page ?? errorPage(res.status || 500, url.pathname + url.search);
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

/** The person went on within the screen shown: a page they asked for before, and that is still on its way, does not come over it */
export const stay = () => { if (pending) turn += 1; };

/** Opens a page through the router; a failure says so (the page shown stays) */
export const go = (href: string, o: VisitOptions = {}) => visit(href, o).catch((err) => { onFail(err); return null; });
let onFail: (err: unknown) => void = () => {};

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
        void visit(location.href, { replace: true }).catch(failed);
    });
    history.replaceState({ m3d: 1 }, '');
}
