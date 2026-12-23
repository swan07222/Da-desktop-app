// A fresh session opens on Sign in / Join. Studio and Settings are also available offline.
// A saved session restores the workspace or shows its approval or connection status.
import { type ComponentType, useEffect, useRef, useState } from 'react';
import { call, on, type Account, type AppInfo } from '../shared/lib/bridge';
import { dropCss, Hosts, mirrorTransfers, prepare, SiteApp, swapCss } from './PageHost';
import { SharedContext, useMounted } from '../shared/lib/hooks';
import { getLang } from '../shared/i18n/i18n';
import { chatPath, deskPage, go, isAppPage, onPage, setOfflineShared, startRouter, visit } from './router';
import { useStore } from '../shared/lib/store';
import type { PageObject, Shared } from '../shared/lib/types';
import { toast } from '../shared/ui/overlay';
import { OfflineTop } from './deskPages';
import { SettingsPage } from '../features/settings/SettingsPage';
import { SignIn } from '../features/session/SignIn';
import { lastPath } from '../features/shell/Shell';
import { canWatch } from '../features/team/teamNow';
import { StudioPage } from '../features/studio/StudioPage';
import { account, homeHref, langTick, leaveCall, loadWords, session, showSignIn, signOut, signedIn } from '../features/session/session';
import { w } from '../shared/i18n/words';
import { errorText } from '../shared/lib/errorText';

const offlineShared = (): Shared => ({ lang: getLang(), path: location.pathname, testSite: false, me: null, nav: [], navGroup: '', navHit: false, chatUnread: 0 });
setOfflineShared(offlineShared);

/** A forced sign-out: nothing of the last account stays for the next one (what signOut() clears too) */
async function forgetAccountState() {
    const [{ forgetTeamNow }, { forgetReview }, { taskIndex, tasksDot }] = await Promise.all([import('../features/team/teamNow'), import('../features/review/review'), import('../features/tasks/taskIndex')]);
    forgetTeamNow(); forgetReview(); taskIndex.set({ org: '', rows: {} }); tasksDot.set(false);
    await leaveCall();
}

export { leaveCall } from '../features/session/session';

let routerOn = false;
function router() {
    if (routerOn) return;
    routerOn = true;
    startRouter((err) => toast.error(errorText(err)));
}

/** No workspace until the account is active. */
function OfflineApp() {
    const s = useStore(session);
    useStore(langTick);
    // waiting for approval: the screen picked here (signed out, the session holds it)
    const [waitScreen, setWaitScreen] = useState<'studio' | 'settings' | 'status'>('status');
    const screen = s.kind === 'offline' ? s.screen : waitScreen;
    useEffect(() => {
        if (screen === 'signin') {
            setWaitScreen('status');
            document.title = 'Ybtianke';
            window.scrollTo(0, 0);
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
                {screen === 'signin' ? <SignIn onSignedIn={enter} /> : <>
                    <OfflineTop screen={screen} />
                    {s.kind === 'waiting' && <Waiting account={s.account} unreachable={s.unreachable} full={screen === 'status'} />}
                    {screen === 'settings' && <SettingsPage signedIn={s.kind !== 'offline'} />}
                    {screen === 'studio' && <StudioPage signedIn={s.kind !== 'offline'} />}
                </>}
            </div>
            <Hosts active={false} />
        </SharedContext.Provider>
    );
}

/** Waiting for an admin (checked every 20 s), or the site out of reach (Retry) */
function Waiting({ account, unreachable, full }: { account: Account; unreachable: boolean; full: boolean }) {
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
        } catch { /* still waiting or still away */ } finally { running.current = false; if (alive()) setBusy(false); }
    };
    // the timer is set once; it calls the latest check through a ref
    const latest = useRef(check);
    latest.current = check;
    useEffect(() => {
        const id = setInterval(() => void latest.current(), 20_000);
        return () => clearInterval(id);
    }, []);
    const message = unreachable ? t.unreachable : kind === 'pending' ? t.waiting : t[kind];
    const actions = <>
        <button type="button" className="btn" disabled={busy} onClick={() => void check()}>{t.retry}</button>
        <button type="button" className="btn" onClick={() => void signOut()}>{t.signOut}</button>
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

type First = { page: PageObject; view: ComponentType<Record<string, unknown>> };
let first: First | null = null;
// the sign-in being opened now: a second call while it runs (the waiting timer, Retry, the sign-in page) gets the same one
let sessionGeneration = 0;
let entering: Promise<void> | null = null;
/** Signed in: open the person's home (a tasker's to-do list) or the page the window was on; connection failures offer offline Studio */
function enter(account: Account): Promise<void> {
    if (entering) return entering;
    const generation = sessionGeneration;
    entering = enterNow(account, generation).finally(() => {
        if (generation === sessionGeneration) entering = null;
    });
    return entering;
}
async function enterNow(account: Account, generation: number) {
    if (account.status !== 'active') { signedIn(account); return; }
    const here = location.pathname;
    // the screen the window was on (a link that opened it, or the last screen of the last time), else home
    const last = lastPath(account.id);
    const watch = account.roles.includes('admin') ? true : await canWatch().catch(() => false);
    if (generation !== sessionGeneration) return;
    const start = isAppPage(here) && !here.startsWith('/desk/') ? here + location.search
        : last && isAppPage(new URL(last, location.href).pathname) ? last : homeHref(account, watch);
    let page: PageObject | null;
    try {
        page = (await visit(start, { replace: true, asked: true })) ?? deskPage('/desk/studio');
    } catch (e) {
        if (generation !== sessionGeneration) return;
        const status = (e as { status?: number })?.status ?? 0;
        if (status === 0) { session.set({ kind: 'waiting', account, unreachable: true }); return; }
        toast.error(errorText(e));
        page = here === start ? null : await visit(homeHref(account, watch), { replace: true, asked: true }).catch(() => null);
        page ??= deskPage('/desk/studio');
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
    session.set({ kind: 'online', account });
}

let booted = false;
export function App() {
    const s = useStore(session);
    useStore(langTick);
    useEffect(() => {
        router();
        mirrorTransfers();
        const offs = [
            on('signed-out', () => {
                sessionGeneration++;
                entering = null;
                first = null;
                void forgetAccountState();
                showSignIn();
            }),
            on('open', (d: { screen?: string; id?: string; taskId?: string; package?: string; next?: string }) => {
                const online = session.get().kind === 'online';
                // Blender closed on a task: back to that task, its next step ready (the Tasks screen picks it)
                if (d.screen === 'tasks' && online && d.taskId) {
                    const org = account()?.orgId;
                    const tasks = org ? `/${encodeURIComponent(org)}/work` : '';
                    if (/\/work(\/|$)/.test(location.pathname)) window.dispatchEvent(new CustomEvent('m3d:studio-closed', { detail: { taskId: d.taskId, next: d.next } }));
                    else if (tasks) void go(`${tasks}?open=${encodeURIComponent(d.taskId)}`);
                    return;
                }
                if (d.screen === 'studio') { void go('/desk/studio'); return; }
                if (d.screen === 'settings') { void go('/desk/settings'); }
                else if (online && d.screen === 'chats') void go(chatPath(d.id || ''));
                else if (online && d.screen === 'notices') void go('/chat/c/notices'); // the bell's notices, in Chat
            })
        ];
        if (!booted) {
            booted = true;
            void (async () => {
                const info = await call<AppInfo>('app.info');
                await loadWords(info.lang);
                // Only a saved session needs the network at startup.
                const out = info.kept ? await call<{ account: Account; offline: boolean } | null>('auth.resume').catch(() => null) : null;
                if (!out) { showSignIn(); return; }
                if (out.offline) { session.set({ kind: 'waiting', account: out.account, unreachable: true }); return; }
                await enter(out.account);
            })().catch(showSignIn);
        }
        return () => offs.forEach((f) => f());
    }, []);
    if (s.kind === 'boot') return null;
    if (s.kind === 'online' && first) return <SiteApp key={s.account.id} first={first.page} view={first.view} />;
    return <OfflineApp />;
}
