// The app's own layout after sign-in (not the website's menu): a narrow rail on the left, DingTalk-style, with Messages
// and Notices (unread numbers), Tasks (a dot when something changed), Studio, Meetings (when the site has them), Review (team leaders,
// reviewers and admins: uploads to look at or fix in Studio), Team now (team leaders and admins) and Settings, and the account at the bottom; the screen goes on the right. Everything the app does not do itself
// (admin, dispatch, billing …) is the account menu's one "Open website", in the browser. Around it: one banner while the site is out of reach, one
// for the app's update, search (the rail's first button, or Ctrl+K), the last screen remembered, and Blender closing brings the window back to that task.
// Every screen renders its own <main id="main"> inside.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { call, on, type AppInfo, type Words } from '../../shared/lib/bridge';
import { mentioned, showChat, useChat } from '../chat/store';
import { useBellLive, useUnreadNotices } from '../notices/Bell';
import { useLive } from '../../shared/lib/live';
import { chatPath, go } from '../../app/router';
import { t as tr } from '../../shared/i18n/i18n';
import { toast } from '../../shared/ui/overlay';
import { misses } from '../../shared/lib/api';
import { useShared } from '../../shared/lib/hooks';
import { isAppPage, openOutside } from '../../app/router';
import { useStore } from '../../shared/lib/store';
import { Avatar, cx, Ic } from '../../shared/ui/bits';
import { useMenuKeys } from '../../shared/ui/menuKeys';
import { SkipLink, TestSite } from './PublicTop';
import { account, personOf, session, signOutAsk } from '../session/session';
import { askSearch, SearchBox } from './Search';
import { UpdateBanner } from './UpdateBanner';
import { tasksDot, useTasksDot } from '../tasks/taskIndex';
import { canWatch, useCanWatch } from '../team/teamNow';
import { canReview, useCanReview } from '../review/review';
import { said, w } from '../../shared/i18n/words';

/** open: how it opens when its screen may be there already (else by its address) */
type Item = { key: string; href: string; icon: string; name: string; on: boolean; badge?: number; dot?: boolean; open?: () => void };
const NOTICES = '/chat/c/notices';

/** Someone @mentioned me: a note with the way there (none when that conversation is open; the main process notifies the OS) */
function useMentions() {
    useEffect(() => on('chat-mention', (d: { id?: string; seq?: number; from?: string; fromName?: string }) => {
        if (!d?.id) return;
        mentioned(d.id, d.seq);
        const there = chatPath(d.id);
        if (location.pathname === there) return;
        toast(w().mentioned(d.fromName || ''), <button type="button" className="dk-link" onClick={() => void go(there)}>{w().openChat}</button>);
    }), []);
}

/** Meetings only when the site has a meeting server and lets this person use it (meet.available, asked once per sign-in) */
let meetAsked: Promise<boolean> | null = null;
// the last answer: a rail drawn again starts from it, so Meetings does not drop out for a moment
let meetKnown = false;
on('signed-out', () => { meetAsked = null; meetKnown = false; });
function useMeetings(up: boolean) {
    const [yes, setYes] = useState(meetKnown);
    useEffect(() => {
        if (!up) return;
        let gone = false;
        const asked = meetAsked ??= call<boolean>('meet.available').then(Boolean, () => { if (meetAsked === asked) meetAsked = null; return false; });
        void asked.then((x) => { if (meetAsked === asked) meetKnown = x; if (!gone) setYes(x); });
        return () => { gone = true; };
    }, [up]);
    return yes;
}

/**
 * The site out of reach while signed in: one quiet banner; the screens keep what they have and try again by themselves.
 * says: words that help with this trouble (a wrong PC clock, a proxy …), when the main process has some
 */
function useNet() {
    const [net, setNet] = useState<{ up: boolean; says?: Partial<Words> | null }>({ up: true });
    useEffect(() => {
        let told = false;
        // (a rail drawn after the connection went: it is told only of changes)
        void call<AppInfo>('app.info').then((i) => { if (!told && i?.online === false) setNet({ up: false, says: i.netWords }); }).catch(() => {});
        const off = on('net', (x) => { told = true; setNet(typeof x === 'boolean' ? { up: x } : { up: x?.online !== false, says: x }); });
        return () => { told = true; off(); };
    }, []);
    return net;
}

/** The screen and conversation the window was on, for the next start (desk App enter): kept per account, so another person
 * signing in on this PC does not open the last one's conversation */
const lastKey = (accountId: string) => `m3d.lastPath.${accountId}`;
export const lastPath = (accountId: string) => { if (!accountId) return ''; try { return localStorage.getItem(lastKey(accountId)) || ''; } catch { return ''; } };

/** The tasks of the person's work group: their own group, else the first work group the site's menu has */
export function tasksHref(nav: { items: { href: string }[]; href: string }[]): string {
    const a = account();
    if (a?.orgId) return `/${encodeURIComponent(a.orgId)}/work`;
    for (const g of nav) {
        for (const href of [g.href, ...g.items.map((it) => it.href)]) {
            if (/^\/[^/]+\/work$/.test(href.split('?')[0])) return href.split('?')[0];
        }
    }
    return '';
}

/** The unread messages: the page's count, then the main process's (the tray badge) as it changes */
function useUnread(start: number) {
    const [n, setN] = useState(start);
    useEffect(() => { setN(start); }, [start]);
    useEffect(() => {
        let told = false;
        // (a rail drawn after it was counted: the app's own screens come with no count)
        void call<AppInfo>('app.info').then((i) => { if (!told && i?.unread) setN((was) => was || i.unread); }).catch(() => {});
        const off = on('unread', (x: number | { n?: number; unread?: number; total?: number }) => { told = true; setN(typeof x === 'number' ? x : Number(x?.total ?? x?.n ?? x?.unread ?? 0)); });
        return () => { told = true; off(); };
    }, []);
    return n;
}

function Account({ name, email, me }: { name: string; email: string; me: Parameters<typeof Avatar>[0]['person'] }) {
    const [open, setOpen] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    useMenuKeys(open, () => setOpen(false), box);
    const t = w();
    return (
        <div className="dk-rail-me" ref={box}>
            <button type="button" className="dk-rail-avatar" aria-haspopup="menu" aria-expanded={open} title={name} onClick={() => setOpen(!open)}>
                <Avatar person={me} />
            </button>
            {open && (
                <div className="dk-rail-pop" role="menu">
                    <div className="dk-rail-who"><b>{name}</b>{email && <small>{email}</small>}</div>
                    {/* the language is in Settings only; the website is one item here (and in Settings → Advanced) */}
                    <button type="button" role="menuitem" className="dk-menu-item" onClick={() => { setOpen(false); openOutside('/start'); }}><Ic name="link" />{t.openWebsite}</button>
                    <button type="button" role="menuitem" className="dk-menu-item" onClick={() => { setOpen(false); void signOutAsk(); }}><Ic name="logout" />{t.signOut}</button>
                </div>
            )}
        </div>
    );
}

/** Inside the rail drawn by the page host: a page's own <Shell> adds nothing */
const Framed = createContext(false);

/**
 * Rail and screen of every signed-in page. The page host (app/PageHost) draws the rail once above the page (ShellFrame), so
 * it stays while moving between screens; a page's own <Shell> then only passes its screen through (and draws the rail itself
 * when shown without the host's, as a fallback).
 */
export function Shell({ children }: { children: ReactNode }) {
    return useContext(Framed) ? <>{children}</> : <ShellFrame>{children}</ShellFrame>;
}

/** The rail and the pane the screen goes in */
export function ShellFrame({ children }: { children: ReactNode }) {
    const s = useShared();
    const ses = useStore(session);
    // a shot changed or returned while I look at another screen: the rail's dot (cleared when Tasks opens). Here, not in
    // the Tasks screen, which is not mounted then
    useLive('work', () => { if (!/\/work(\/|$)/.test(location.pathname)) tasksDot.set(true); });
    const net = useNet();
    // it answers, but only with errors: what is on the screen gets old as well
    const failing = useStore(misses) >= 3;
    const watch = useCanWatch();
    // Review (team leaders, reviewers, admins): when a review desk of the site lets this person in
    const reviews = useCanReview();
    // (asked again when the site is back: it could not answer before)
    useEffect(() => { if (net.up) { void canReview(); void canWatch(); } }, [net.up]);
    const unread = useUnread(s.chatUnread || 0);
    const dot = useTasksDot();
    const meetings = useMeetings(net.up);
    useMentions();
    const t = w();
    // Chat switches use pushState without changing the page host's path.
    const currentChat = useChat((state) => state.current);
    const noticesOn = useChat((state) => state.notices);
    const path = !s.path.startsWith('/chat') ? s.path : noticesOn ? NOTICES : chatPath(currentChat);
    const tasks = tasksHref(s.nav);
    useEffect(() => {
        const here = location.pathname + location.search;
        const p = location.pathname;
        // the next start reopens a conversation or the tasks (the desk screens start at home: Tasks or Team now)
        const me = account()?.id;
        if (me && isAppPage(p) && !p.startsWith('/desk/')) { try { localStorage.setItem(lastKey(me), here); localStorage.removeItem('m3d.lastPath'); } catch { /* private */ } }
        // the main process knows what is on screen: no notification for the chat being read
        const chat = /^\/chat\/c\/([^/]+)$/.exec(p);
        const screen = chat || p === '/chat' ? 'chats' : /\/work(\/|$)/.test(p) ? 'tasks' : p.startsWith('/meet') ? 'meet' : p.startsWith('/desk/') ? p.slice(6) : '';
        void call('app.setLast', { screen, id: chat ? decodeURIComponent(chat[1]) : '' }).catch(() => {});
    }, [path]);
    const acc = ses.kind === 'online' ? ses.account : null;
    // the app's own screens (/desk/…) may have no page account: the signed-in one stands in
    const me = s.me || personOf(acc);
    useBellLive(Boolean(me?.active));
    const notices = useUnreadNotices();
    const items: Item[] = [
        { key: 'chat', href: '/chat', icon: 'chat', name: t.messages, on: path.startsWith('/chat') && path !== NOTICES, badge: unread, open: () => showChat('', !net.up) },
        { key: 'notices', href: NOTICES, icon: 'bell', name: t.notices, on: path === NOTICES, badge: notices, open: () => showChat('notices', !net.up) },
        ...(tasks ? [{ key: 'tasks', href: tasks, icon: 'list', name: t.tasks, on: /^\/[^/]+\/work(\/|$)/.test(path.split(/[?#]/)[0]), dot }] : []),
        { key: 'studio', href: '/desk/studio', icon: 'cube', name: t.studio, on: path.startsWith('/desk/studio') },
        ...(meetings ? [{ key: 'meet', href: '/meet', icon: 'video', name: t.meetings, on: path.startsWith('/meet') }] : []),
        ...(reviews ? [{ key: 'review', href: '/desk/review', icon: 'eye', name: t.reviewRail, on: path.startsWith('/desk/review') }] : []),
        ...(watch ? [{ key: 'team', href: '/desk/team', icon: 'gauge', name: t.teamNow, on: path.startsWith('/desk/team') }] : []),
        { key: 'settings', href: '/desk/settings', icon: 'sliders', name: t.settings, on: path.startsWith('/desk/settings') }
    ];
    return (
        <Framed.Provider value>
            <TestSite />
            <SkipLink />
            <div className="dk-app">
                <nav className="dk-rail" aria-label={tr('desk.rail')}>
                    <img className="dk-rail-logo" src="/static/img/logo-64.webp" alt="Ybtianke" width={32} height={32} />
                    <button type="button" className="dk-rail-item" title={`${t.searchTitle} (Ctrl+K)`} aria-keyshortcuts="Control+K" aria-haspopup="dialog" onClick={askSearch}>
                        <Ic name="search" /><span className="dk-rail-txt">{t.searchTitle}</span>
                    </button>
                    {items.map((it) => (
                        <a key={it.key} className={cx('dk-rail-item', it.on && 'is-on')} href={it.href} aria-current={it.on ? 'page' : undefined} title={it.name}
                            onClick={it.open && ((e) => { if (e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); it.open!(); })}>
                            <Ic name={it.icon} />
                            <span className="dk-rail-txt">{it.key === 'studio' ? 'Studio' : it.name}</span>
                            {it.badge ? <span className="dk-rail-badge">{it.badge > 99 ? '99+' : it.badge}</span> : it.dot && !it.on ? <span className="dk-rail-dot" aria-label={t.changed} /> : null}
                        </a>
                    ))}
                    <div className="dk-rail-foot">
                        {me && <Account name={me.name} email={acc?.email || me.email || ''} me={me} />}
                    </div>
                </nav>
                <div className="dk-pane">
                    {(!net.up || failing) && <p className="dk-banner dk-offline-note" role="status">{said(net.says) || t.siteAway}</p>}
                    <UpdateBanner />
                    {children}
                </div>
                <SearchBox tasks={tasks} />
            </div>
        </Framed.Provider>
    );
}
