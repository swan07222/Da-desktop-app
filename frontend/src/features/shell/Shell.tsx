// The app's own layout after sign-in (not the website's menu): a narrow rail on the left, DingTalk-style, with Messages
// (unread number), New group, Tasks (a dot when something changed), Studio, Meetings (when the site has them), Review (team leaders,
// reviewers and admins: uploads to look at or fix in Studio), Team now (team leaders and admins) and Settings, and the account at the bottom; the
// screen goes on the right. Which of them are listed is the role's (views.ts). Everything the app does not do itself
// (admin, billing …) is the account menu's one "Open website", in the browser. Around it: one banner while the site is out of reach, one
// for the app's update, the last screen remembered, and Blender closing brings the window back to that task.
// Every screen renders its own <main id="main"> inside.
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { call, on, type AppInfo, type Words } from '../../shared/lib/bridge';
import { mentioned, showChat, useChat } from '../chat/store';
import { GroupDialog } from '../chat/dialogs';
import { NoticeStrip } from '../notices/waiting';
import { useLive, usePoll } from '../../shared/lib/live';
import { chatPath, go } from '../../app/router';
import { t as tr } from '../../shared/i18n/i18n';
import { toast } from '../../shared/ui/overlay';
import { misses } from '../../shared/lib/api';
import { useShared } from '../../shared/lib/hooks';
import { isAppPage, openOutside } from '../../app/router';
import { useStore } from '../../shared/lib/store';
import { Badge, cx, Ic } from '../../shared/ui/bits';
import { SkipLink, TestSite } from './PublicTop';
import { account, personOf, session, noTeam, worksInGroup } from '../session/session';
import { groupOf, isProjectPath, useMenuPlaces, words as placeWords } from './places';
import { UpdateBanner } from './UpdateBanner';
import { clientOnly, lookAtWaiting, useWaiting } from '../hub/api';
import { hw } from '../hub/words';
import { inView, useViews } from './views';
import { DeadlineNote } from '../tasks/Clocks';
import { useDeadlineWatch } from '../tasks/deadlines';
import { tasksDot, useTasksDot } from '../tasks/taskIndex';
import { canWatch, useCanWatch } from '../team/teamNow';
import { canReview, useCanReview } from '../review/review';
import { said, w } from '../../shared/i18n/words';
import { useBriefs, useMeetings } from './rights';
import { Account } from './AccountMenu';
import { shownAccount } from '../../shared/lib/account';

/** open: how it opens when its screen may be there already (else by its address). No address: it opens over the screen shown */
type Item = { key: string; href?: string; icon: string; name: string; on: boolean; badge?: number; dot?: boolean; open?: () => void; /** more than the name says, as the button's hint */ title?: string };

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
export const lastPath = (accountId: string) => {
    if (!accountId) return '';
    // (up to 1.1.15 the notices were a screen of the chat page)
    try { return (localStorage.getItem(lastKey(accountId)) || '').replace(/^\/chat\/c\/notices$/, '/chat'); } catch { return ''; }
};

/** The tasks of the person's work group: their own group, else the first work group the site's menu has */
function tasksHref(nav: { items: { href: string }[]; href: string }[]): string {
    const a = account();
    if (a && worksInGroup(a)) return `/${encodeURIComponent(a.orgId)}/work`;
    for (const g of nav) {
        for (const href of [g.href, ...g.items.map((it) => it.href)]) if (groupOf(href)) return href.split('?')[0];
    }
    return '';
}

/** A screen of tasks: a work group's shots, or a general project's tasks (not a client's page of one) */
const onTaskScreen = (path: string) => isProjectPath(path) || /^\/(?!client\/)[^/]+\/work(\/|$)/.test(path);

/** The work groups whose deadlines are mine: my own and those in the site's menu (an admin has none) */
function clockOrgs(nav: Parameters<typeof tasksHref>[0], admin: boolean) {
    if (admin) return [];
    const hrefs = [tasksHref(nav), ...nav.flatMap((g) => [g.href, ...g.items.map((it) => it.href)])];
    const orgs = hrefs.map(groupOf).filter(Boolean);
    return [...new Set(orgs.map(decodeURIComponent))].slice(0, 10);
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
    useLive('work', () => { if (!onTaskScreen(location.pathname)) tasksDot.set(true); });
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
    const briefs = useBriefs(net.up);
    useMentions();
    const t = w();
    // teams' requests and invitations waiting for me, and whether my first steps are still open
    const mine = useWaiting();
    const signed = ses.kind === 'online' && !ses.unchecked;
    useEffect(() => { if (signed) void lookAtWaiting(); }, [signed]);
    usePoll(() => (signed ? lookAtWaiting() : undefined), 120_000);
    // Chat switches use pushState without changing the page host's path.
    const currentChat = useChat((state) => state.current);
    const path = s.path.startsWith('/chat') ? chatPath(currentChat) : s.path;
    const places = useMenuPlaces(s.nav);
    const { list: views, view } = useViews(s, Boolean(watch));
    const [grouping, setGrouping] = useState(false);
    // no work group: the first general project they work in (the reviewer's view: its projects only, not my own shots)
    const tasks = view === 'review' ? places.projects[0]?.href || '' : tasksHref(s.nav) || places.groups[0]?.href || places.projects[0]?.href || '';
    useEffect(() => {
        const here = location.pathname + location.search;
        const p = location.pathname;
        // the next start reopens a conversation or the tasks (the desk screens start at home: Tasks or Team now)
        const me = account()?.id;
        if (me && isAppPage(p) && !p.startsWith('/desk/')) { try { localStorage.setItem(lastKey(me), here); localStorage.removeItem('m3d.lastPath'); } catch { /* private */ } }
        // the main process knows what is on screen: no notification for the chat being read
        const chat = /^\/chat\/c\/([^/]+)$/.exec(p);
        const screen = chat || p === '/chat' ? 'chats' : onTaskScreen(p) ? 'tasks' : p.startsWith('/meet') ? 'meet' : p.startsWith('/desk/') ? p.slice(6) : '';
        void call('app.setLast', { screen, id: chat ? decodeURIComponent(chat[1]) : '' }).catch(() => {});
    }, [path]);
    const acc = ses.kind === 'online' ? ses.account : null;
    // the app's own screens (/desk/…) may have no page account: the signed-in one stands in
    const me = s.me || personOf(acc);
    useDeadlineWatch(me?.active ? clockOrgs(s.nav, Boolean(me.admin)) : []);
    const onTasks = /^\/(?!client\/)([^/]+)\/work(?:\/|$)/.exec(path.split(/[?#]/)[0])?.[1] || '';
    // an offline tasker's own list is a page of the website only: said on the button, and only a press opens the browser
    const webTasks = acc && !worksInGroup(acc) && acc.orgId && acc.roles.includes('tasker_offline') ? `/${encodeURIComponent(acc.orgId)}/offline` : '';
    const items: Item[] = [
        { key: 'chat', href: '/chat', icon: 'chat', name: t.messages, on: path.startsWith('/chat'), badge: unread, open: () => showChat('', !net.up) },
        { key: 'group', icon: 'plus', name: tr('chat.dialogs.newGroup'), on: false, open: () => setGrouping(true) },
        ...(tasks ? [{ key: 'tasks', href: tasks, icon: 'list', name: t.tasks, on: onTaskScreen(path.split(/[?#]/)[0]), dot }] : []),
        ...(webTasks ? [{ key: 'web-tasks', href: webTasks, icon: 'list', name: `${t.tasks} ↗`, title: t.tasksOnWebsite, on: false, open: () => openOutside(webTasks) }] : []),
        ...(places.client ? [{ key: 'client', href: '/client', icon: 'folder', name: placeWords.client(), on: path.startsWith('/client') }] : []),
        { key: 'studio', href: '/desk/studio', icon: 'cube', name: t.studio, on: path.startsWith('/desk/studio') },
        ...(meetings ? [{ key: 'meet', href: '/meet', icon: 'video', name: t.meetings, on: path.startsWith('/meet') }] : []),
        ...(briefs ? [{ key: 'briefs', href: '/briefs', icon: 'file', name: tr('desk.briefs'), on: path.startsWith('/briefs') }] : []),
        ...(reviews ? [{ key: 'review', href: '/desk/review', icon: 'eye', name: t.reviewRail, on: path.startsWith('/desk/review') }] : []),
        ...(watch ? [{ key: 'team', href: '/desk/team', icon: 'gauge', name: t.teamNow, on: /^\/desk\/team$/.test(path) }] : []),
        ...(acc && !clientOnly(acc.roles) ? [{ key: 'teams', href: '/desk/teams', icon: 'users', name: hw().teams, on: path.startsWith('/desk/teams'), badge: mine.teams }] : []),
        ...(acc && (watch || acc.roles.some((r) => r === 'tasker_online' || r === 'tasker_offline' || r === 'admin' || r === 'superadmin')) ? [{ key: 'trials', href: '/desk/trials', icon: 'video', name: hw().trials, on: path.startsWith('/desk/trials') }] : []),
        ...(mine.steps ? [{ key: 'start', href: '/desk/start', icon: 'check', name: hw().start, on: path.startsWith('/desk/start') }] : []),
        ...(acc ? [{ key: 'hall', href: '/desk/hall', icon: 'folder', name: hw().projects, on: path.startsWith('/desk/hall') }] : []),
        { key: 'settings', href: '/desk/settings', icon: 'sliders', name: t.settings, on: path.startsWith('/desk/settings') }
    ];
    // the role chosen in the switcher lists its own screens, the same ones whatever page is open
    const railed = items.filter((it) => inView(view, it.key, places.projects.length > 0));
    // the screen shown is in view in a list too long for the window
    const list = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => { list.current?.querySelector?.('.is-on')?.scrollIntoView?.({ block: 'nearest' }); }, [path, railed.length]);
    const railItem = (it: Item) => (!it.href ? (
        <button key={it.key} type="button" className="dk-rail-item" aria-haspopup="dialog" title={it.name} onClick={it.open}>
            <Ic name={it.icon} /><span className="dk-rail-txt">{it.name}</span>
        </button>
    ) : (
        <a key={it.key} className={cx('dk-rail-item', it.on && 'is-on')} href={it.href} aria-current={it.on ? 'page' : undefined} title={it.title || it.name}
            onClick={it.open && ((e) => { if (e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); it.open!(); })}>
            <Ic name={it.icon} />
            <span className="dk-rail-txt">{it.key === 'studio' ? 'Studio' : it.name}</span>
            {it.badge ? <Badge n={it.badge} /> : it.dot && !it.on ? <span className="dk-rail-dot" aria-label={t.changed} /> : null}
        </a>
    ));
    return (
        <Framed.Provider value>
            <TestSite />
            <SkipLink />
            <div className="dk-app">
                <nav className="dk-rail" aria-label={tr('desk.rail')}>
                    <img className="dk-rail-logo" src="/static/img/logo-64.webp" alt="Ybtianke" width={32} height={32} />
                    <div className="dk-rail-list" ref={list}>{railed.filter((it) => it.key !== 'settings').map(railItem)}</div>
                    <div className="dk-rail-foot">
                        {railed.filter((it) => it.key === 'settings').map(railItem)}
                        {me && <Account name={me.name} email={shownAccount(acc?.email || me.email || '')} me={me} places={places} views={views} />}
                    </div>
                </nav>
                <div className="dk-pane">
                    {(!net.up || failing) && <p className="dk-banner dk-offline-note" role="status">{said(net.says) || t.siteAway}</p>}
                    {noTeam(acc) && (
                        <div className="dk-banner" role="status">
                            <span>{t.noTeam}</span>
                            <button type="button" className="btn" onClick={() => void go('/desk/teams')}>{t.noTeamJoin}</button>
                        </div>
                    )}
                    <UpdateBanner />
                    <NoticeStrip path={path} />
                    <DeadlineNote here={decodeURIComponent(onTasks)} />
                    {children}
                </div>
                {grouping && <GroupDialog onClose={() => setGrouping(false)} onDone={(id) => { setGrouping(false); showChat(id); }} />}
            </div>
        </Framed.Provider>
    );
}
