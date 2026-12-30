// A fresh session opens on Sign in / Join. Studio and Settings are also available offline.
// A saved session restores the workspace or shows its approval or connection status.
import { type ComponentType, useEffect, useRef, useState } from 'react';
import { call, on, type Account, type AppInfo, type Words } from '../shared/lib/bridge';
import { dropCss, Hosts, mirrorTransfers, prepare, SiteApp, swapCss } from './PageHost';
import { SharedContext, useMounted } from '../shared/lib/hooks';
import { getLang } from '../shared/i18n/i18n';
import { appPath, chatIdOf, chatPath, deskPage, forgetPage, go, isAppPage, onPage, reload, setOfflineShared, setShared, startRouter, visit } from './router';
import { usePoll } from '../shared/lib/live';
import { useStore } from '../shared/lib/store';
import type { PageObject, Shared } from '../shared/lib/types';
import { toast } from '../shared/ui/overlay';
import { OfflineTop } from './deskPages';
import { SettingsPage } from '../features/settings/SettingsPage';
import { SignIn } from '../features/session/SignIn';
import { ChoosePassword } from '../features/session/ChoosePassword';
import { lastPath } from '../features/shell/Shell';
import { forgetViews } from '../features/shell/views';
import { UpdateBanner } from '../features/shell/UpdateBanner';
import { canWatch } from '../features/team/teamNow';
import { AccountWatch } from '../features/session/AccountWatch';
import { StudioPage } from '../features/studio/StudioPage';
import { account, homeHref, langTick, leaveCall, loadWords, personOf, savedView, session, showSignIn, signedIn, signOutAsk, worksInGroup } from '../features/session/session';
import { said, w } from '../shared/i18n/words';
import { errorText } from '../shared/lib/errorText';

const offlineShared = (): Shared => ({ lang: getLang(), path: location.pathname, testSite: false, me: null, nav: [], navGroup: '', navHit: false, chatUnread: 0 });
/** Whose screens are opened (known before the session says "online"): the pages the app draws itself are theirs too */
let who: Account | null = null;
setOfflineShared(() => ({ ...offlineShared(), me: personOf(who) }));

/** A forced sign-out: nothing of the last account stays for the next one (what signOut() clears too) */
async function forgetAccountState() {
    const [{ forgetTeamNow }, { forgetReview }, { taskIndex, tasksDot }] = await Promise.all([import('../features/team/teamNow'), import('../features/review/review'), import('../features/tasks/taskIndex')]);
    forgetTeamNow(); forgetReview(); forgetViews(); taskIndex.set({ org: '', rows: {} }); tasksDot.set(false);
}


/** The main process's own words of an error, when it has some */
const wordsOf = (e: unknown): Words | null => { const { zh, en } = (e || {}) as Partial<Words>; return zh && en ? { zh, en } : null; };
/** The site wants a password chosen first: the window shows that step (see 'password-needed'), so no error is said for it */
const isGate = (e: unknown) => (e as { code?: string } | null)?.code === 'password-needed';

let routerOn = false;
function router() {
    if (routerOn) return;
    routerOn = true;
    startRouter((err) => { if (!isGate(err)) toast.error(errorText(err)); });
}

/** No workspace until the account is active. */
function OfflineApp() {
    const s = useStore(session);
    useStore(langTick);
    // waiting for approval: the screen picked here (signed out, the session holds it)
    const [waitScreen, setWaitScreen] = useState<'studio' | 'settings' | 'status'>('status');
    const screen = s.kind === 'offline' ? s.screen : waitScreen;
    useEffect(() => {
        window.scrollTo(0, 0);
        if (screen === 'signin') {
            setWaitScreen('status');
            document.title = 'Ybtianke';
        }
    }, [screen]);
    useEffect(() => {
        document.body.className = 'ac-body dk-body';
        void swapCss(['account', 'auth']).then(() => {
            if (session.get().kind !== 'online') dropCss(['account', 'auth']);
        });
        // links to /desk/… go through the router, which draws them here
        return onPage((page) => {
            if (entering || (page.page !== 'desk-studio' && page.page !== 'desk-settings')) return;
            const next = page.page === 'desk-settings' ? 'settings' : 'studio';
            const now = session.get();
            if (now.kind === 'offline') session.set({ kind: 'offline', screen: next });
            else setWaitScreen(next);
        });
    }, []);
    return (
        <SharedContext.Provider value={offlineShared()}>
            <div className={`dk-offline is-${screen}`}>
                <UpdateBanner onlyWhenAsked />
                {screen === 'signin' ? <SignIn why={s.kind === 'offline' ? s.why : undefined} onSignedIn={enter} /> : <>
                    <OfflineTop screen={screen} />
                    {s.kind === 'waiting' && (!s.password ? <Waiting account={s.account} unreachable={s.unreachable} says={s.says} full={screen === 'status'} />
                        : screen === 'status' ? <ChoosePassword onDone={enter} />
                            : <div className="dk-banner" role="status"><span>{w().pwNeeded}</span><button type="button" className="btn" onClick={() => setWaitScreen('status')}>{w().pwChoose}</button></div>)}
                    {screen === 'settings' && <SettingsPage signedIn={s.kind !== 'offline'} />}
                    {screen === 'studio' && <StudioPage signedIn={s.kind !== 'offline'} />}
                </>}
            </div>
            <Hosts active={false} />
        </SharedContext.Provider>
    );
}

/** Waiting for an admin (checked every 20 s), or the site out of reach (Retry) */
function Waiting({ account, unreachable, says, full }: { account: Account; unreachable: boolean; says?: Words | null; full: boolean }) {
    const t = w();
    const [busy, setBusy] = useState(false);
    // what the site says of the account: in review (new), suspended, not approved, or closed (archived, inactive …)
    const st = String(account.status || 'pending');
    const kind: 'pending' | 'suspended' | 'rejected' | 'closed' = st === 'suspended' ? 'suspended' : st === 'rejected' ? 'rejected' : st === 'pending' || st === 'review' ? 'pending' : 'closed';
    // one look at a time: the 20 s timer skips while Retry's (or the last timer's) look is still running
    const running = useRef(false);
    const alive = useMounted();
    const check = async () => {
        if (running.current) return;
        running.current = true;
        setBusy(true);
        try {
            const a = await call<Account>('auth.me');
            const now = session.get();
            if (alive() && now.kind === 'waiting' && now.account.id === a.id) await enter(a);
        } catch (e) {
            // still waiting or still away: what is in the way may be known now, or another thing
            const now = session.get();
            if (now.kind === 'waiting' && now.unreachable) session.set({ ...now, says: wordsOf(e) });
        } finally { running.current = false; if (alive()) setBusy(false); }
    };
    // the timer is set once; it calls the latest check through a ref
    const latest = useRef(check);
    latest.current = check;
    useEffect(() => {
        const id = setInterval(() => void latest.current(), 20_000);
        return () => clearInterval(id);
    }, []);
    const message = unreachable ? said(says) || t.unreachable : kind === 'pending' ? t.waiting : t[kind];
    const actions = <>
        {unreachable && st === 'active' && !account.mustSetPassword && <button type="button" className="btn" onClick={() => void enter(account, { kept: true })}>{t.savedChats}</button>}
        <button type="button" className="btn" disabled={busy} onClick={() => void check()}>{t.retry}</button>
        <button type="button" className="btn" onClick={() => void signOutAsk()}>{t.signOut}</button>
    </>;
    if (!full) return <div className="dk-banner" role="status"><span>{message}</span>{actions}</div>;
    return (
        <main id="main" className="ac-main ac-narrow">
            <section className="ac-card dk-account-state">
                <img src="/static/img/cube.svg" width={114} height={90} alt="" />
                <h1>{unreachable ? t.offlineNow : kind === 'pending' ? t.pending : t.statusTag[kind]}</h1>
                <p role="status">{message} {!unreachable && (kind === 'pending' ? t.waitingNext : t.stoppedNext)}</p>
                <div className="dk-actions">
                    <button type="button" className="btn btn-primary" onClick={() => void go('/desk/studio')}>{t.offlineStudio}</button>
                    {actions}
                </div>
            </section>
        </main>
    );
}

/** Opened with the chats kept on this PC: once the site answers it says who this is, and the page shown is asked of it */
function Recheck() {
    const look = async () => {
        const a = await call<Account>('auth.me').catch(() => null); // still away, or the sign-in is over ('signed-out' says so)
        const s = session.get();
        if (!a || s.kind !== 'online' || !s.unchecked || s.account.id !== a.id) return;
        if (a.status !== 'active' || a.mustSetPassword) { void enter(a); return; }
        session.set({ kind: 'online', account: a });
        void reload().catch(() => { /* gone again: what is shown stays */ });
    };
    usePoll(look, 20_000);
    // biome-ignore lint/correctness/useExhaustiveDependencies: heard for as long as it is there; look reads the session itself
    useEffect(() => on('net', (x) => { if (typeof x === 'boolean' ? x : x?.online !== false) void look(); }), []);
    return null;
}

type First = { page: PageObject; view: ComponentType<Record<string, unknown>> };
let first: First | null = null;
// the sign-in being opened now: a second call while it runs (the waiting timer, Retry, the sign-in page) gets the same one
let sessionGeneration = 0;
let entering: Promise<void> | null = null;
/** The site asked for a password before anything else while the sign-in was being opened */
let gated = false;
/**
 * Signed in: open the person's home (a tasker's to-do list) or the page the window was on; connection failures offer offline
 * Studio. kept: the site is out
 * of reach, the chats kept on this PC are opened (Recheck asks the site as soon as it is back)
 */
function enter(account: Account, { kept = false } = {}): Promise<void> {
    if (entering) return entering;
    const generation = sessionGeneration;
    gated = false;
    entering = enterNow(account, generation, kept).finally(() => {
        if (generation === sessionGeneration) entering = null;
    });
    return entering;
}
async function enterNow(account: Account, generation: number, kept: boolean) {
    if (account.status !== 'active') { signedIn(account); return; }
    const choose = () => session.set({ kind: 'waiting', account, unreachable: false, password: 'must' });
    if (account.mustSetPassword) { choose(); return; }
    who = account;
    // the menu the site sends is the one of the role chosen last time
    await call('app.setView', savedView(account.id)).catch(() => {});
    const here = location.pathname;
    // the screen the window was on (a link that opened it, or the last screen of the last time), else home
    const last = lastPath(account.id);
    const watch = kept ? false : account.roles.includes('admin') ? true : await canWatch().catch(() => false);
    if (generation !== sessionGeneration) return;
    const chat = kept && last ? chatIdOf(new URL(last, location.href).pathname) : '';
    const start = kept ? (chat ? last : '/chat')
        : isAppPage(here) && (!here.startsWith('/desk/') || here === '/desk/review') ? here + location.search
        : last && isAppPage(new URL(last, location.href).pathname) ? last : homeHref(account, watch);
    let page: PageObject | null;
    try {
        page = await visit(start, { replace: true, away: kept, own: true });
        // (the last screen may be a page of the website now: another way to work, another group)
        const home = homeHref(account, watch);
        if (!page && start !== home && generation === sessionGeneration) page = await visit(home, { replace: true, own: true });
        page ??= deskPage('/desk/studio');
    } catch (e) {
        if (generation !== sessionGeneration) return;
        const status = (e as { status?: number })?.status ?? 0;
        if (status === 0) { session.set({ kind: 'waiting', account, unreachable: true, says: wordsOf(e) }); return; }
        if (isGate(e)) { choose(); return; }
        toast.error(errorText(e));
        page = here === start ? null : await visit(homeHref(account, watch), { replace: true }).catch(() => null);
        page ??= deskPage('/desk/studio');
    }
    // the app's own screens come without the site's menu: asked for, so the rail and the role switcher are there from the start
    if (!kept && page?.page.startsWith('desk-') && !page.shared.nav.length) {
        const menu = await call<{ page?: PageObject }>('site.visit', '/chat', { method: 'GET' }).catch(() => null);
        if (generation !== sessionGeneration) return;
        const shared = menu?.page?.shared;
        if (shared) {
            setShared(shared);
            page = { ...page, shared: { ...page.shared, me: shared.me, nav: shared.nav, views: shared.views } };
        }
    }
    try {
        const view = await prepare(page!);
        if (generation !== sessionGeneration) return;
        first = { page: page!, view };
    } catch (e) {
        console.error(e);
        const desk = deskPage('/desk/studio')!;
        const view = await prepare(desk);
        if (generation !== sessionGeneration) return;
        first = { page: desk, view };
    }
    if (gated) choose(); else session.set({ kind: 'online', account, ...(kept ? { unchecked: true } : {}) });
}

let booted = false;
export function App() {
    const s = useStore(session);
    useStore(langTick);
    useEffect(() => {
        router();
        mirrorTransfers();
        const offs = [
            on('signed-out', (d) => {
                sessionGeneration++;
                entering = null;
                first = null;
                who = null;
                forgetPage();
                void forgetAccountState();
                showSignIn(d?.why === 'ended' ? 'ended' : undefined);
            }),
            // whatever was asked of the site, it wants a password chosen first: that step, in place of the screens
            on('password-needed', () => {
                gated = true;
                const s = session.get();
                if (s.kind === 'online' || (s.kind === 'waiting' && !s.password && s.account.status === 'active')) {
                    session.set({ kind: 'waiting', account: s.account, unreachable: false, password: 'must' });
                }
            }),
            on('open', (d: { screen?: string; url?: string; id?: string; taskId?: string; package?: string; next?: string }) => {
                const online = session.get().kind === 'online';
                // Blender closed on a task: back to that task, its next step ready (the Tasks screen picks it)
                if (d.screen === 'tasks' && online && d.taskId) {
                    const me = account();
                    const tasks = me && worksInGroup(me) ? `/${encodeURIComponent(me.orgId)}/work` : '';
                    if (/\/work(\/|$)/.test(location.pathname)) window.dispatchEvent(new CustomEvent('m3d:studio-closed', { detail: { taskId: d.taskId, next: d.next } }));
                    else if (tasks) void go(`${tasks}?open=${encodeURIComponent(d.taskId)}`);
                    else if (me?.orgId) void go('/desk/studio'); // (an offline tasker's list is on the website)
                    return;
                }
                if (d.screen === 'studio') { void go('/desk/studio'); return; }
                if (d.screen === 'settings') { void go('/desk/settings'); }
                else if (online && d.screen === 'chats') void go(chatPath(d.id || ''));
                else if (online && d.screen === 'page') void go(appPath(d.url || '')); // what a notification is about
            })
        ];
        if (!booted) {
            booted = true;
            void (async () => {
                const info = await call<AppInfo>('app.info');
                await loadWords(info.lang);
                // Only a saved session needs the network at startup.
                const out = info.kept ? await call<{ account: Account; offline: boolean } & Partial<Words> | null>('auth.resume')
                    .catch((e) => { setTimeout(() => toast.error(errorText(e)), 600); return null; }) : null; // (said once the screen is there)
                // (a sign-in the site no longer takes was said already: 'signed-out')
                if (!out) { if (session.get().kind === 'boot') showSignIn(info.restarted ? 'restarted' : undefined); return; }
                if (out.offline) { session.set({ kind: 'waiting', account: out.account, unreachable: true, says: wordsOf(out) }); return; }
                await enter(out.account);
            })().catch(() => showSignIn());
        }
        return () => offs.forEach((f) => f());
    }, []);
    // the call's buttons go with the workspace (signed out, a password to choose, an account stopped): the call ends with them,
    // or its microphone would stay on with nothing to turn it off
    const online = s.kind === 'online';
    useEffect(() => (online ? () => { void leaveCall(); } : undefined), [online]);
    if (s.kind === 'boot') return null;
    if (s.kind === 'online' && first) return <>{s.unchecked ? <Recheck /> : <AccountWatch stopped={(a) => void enter(a)} />}<SiteApp key={s.account.id} first={first.page} view={first.view} /></>;
    return <OfflineApp />;
}
