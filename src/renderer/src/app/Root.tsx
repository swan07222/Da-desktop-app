// The window. Signed out it is the offline tasker: the Studio home and settings, with a Sign in button that opens the sign-in
// modal, and it asks nothing of the network. Signed in and let in, it is the app's own work layout (areas/shell/Shell.tsx: a
// rail of Messages, Tasks, Studio, Meetings, Team now, Settings); the rest of the website opens in the browser. Signed in but
// waiting for an admin, or the site out of reach: the Studio home with a note.
import { type ComponentType, useEffect, useRef, useState } from 'react';
import { call, on, type Account, type AppInfo } from '../shared/lib/bridge';
import { dropCss, Hosts, mirrorTransfers, prepare, SiteApp, swapCss } from './PageHost';
import { SharedContext, useMounted } from '../shared/lib/hooks';
import { getLang } from '../shared/i18n/i18n';
import { chatPath, deskPage, go, isAppPage, onPage, setOfflineShared, startRouter, visit } from './router';
import { useStore } from '../shared/lib/store';
import type { PageObject, Shared } from '../shared/lib/types';
import { toast } from '../shared/ui/overlay';
import { cx } from '../shared/ui/bits';
import { OfflineTop } from './deskPages';
import { SettingsPage } from '../features/settings/SettingsPage';
import { SignInModal, signInOpen } from '../features/session/SignIn';
import { lastPath } from '../features/shell/Shell';
import { canWatch } from '../features/team/teamNow';
import { StudioPage } from '../features/studio/StudioPage';
import { account, homeHref, langTick, loadWords, session, signOut, signedIn } from '../features/session/session';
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

/** Signed out: a call still running ends (the microphone off), and is not joined again at the next sign-in */
export async function leaveCall() {
    try {
        const { calls } = await import('../features/calls/callStore');
        if (calls().get().active) await calls().leave();
    } catch { /* no call */ }
}

let routerOn = false;
function router() {
    if (routerOn) return;
    routerOn = true;
    startRouter((err) => toast.error(errorText(err)));
}

/** Signed out or waiting: the Studio home, settings, and the sign-in modal */
function OfflineApp() {
    const s = useStore(session);
    const asking = useStore(signInOpen);
    useStore(langTick);
    // waiting for approval: the screen picked here (signed out, the session holds it)
    const [waitScreen, setWaitScreen] = useState<'studio' | 'settings'>(() => (location.pathname === '/desk/settings' ? 'settings' : 'studio'));
    const screen = s.kind === 'offline' ? s.screen : waitScreen;
    // signed in from Settings: still on Settings while waiting
    useEffect(() => { if (s.kind === 'offline') setWaitScreen(s.screen === 'settings' ? 'settings' : 'studio'); }, [s]);
    useEffect(() => {
        document.body.className = 'ac-body dk-body';
        void swapCss(['account', 'auth']).then(() => dropCss(['account', 'auth']));
        // links to /desk/… go through the router, which draws them here
        return onPage((page) => {
            const next = page.page === 'desk-settings' ? 'settings' : 'studio';
            const now = session.get();
            if (now.kind === 'offline') session.set({ kind: 'offline', screen: next });
            else setWaitScreen(next);
        });
    }, []);
    return (
        <SharedContext.Provider value={offlineShared()}>
            <div className={`dk-offline is-${screen}`}>
                <OfflineTop screen={screen} />
                {s.kind === 'waiting' && <Waiting account={s.account} unreachable={s.unreachable} />}
                {screen === 'settings' ? <SettingsPage signedIn={s.kind !== 'offline'} /> : <StudioPage signedIn={s.kind !== 'offline'} />}
            </div>
            {asking && s.kind === 'offline' && <SignInModal onClose={() => signInOpen.set(false)} onSignedIn={async (a) => { await enter(a); signInOpen.set(false); }} />}
            <Hosts active={false} />
        </SharedContext.Provider>
    );
}

/** Waiting for an admin (checked every 20 s), or the site out of reach (Retry) */
function Waiting({ account, unreachable }: { account: Account; unreachable: boolean }) {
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
        try { const a = await call<Account>('auth.me'); await enter(a); } catch { /* still waiting or still away */ } finally { running.current = false; if (alive()) setBusy(false); }
    };
    // the timer is set once; it calls the latest check through a ref
    const latest = useRef(check);
    latest.current = check;
    useEffect(() => {
        const id = setInterval(() => void latest.current(), 20_000);
        return () => clearInterval(id);
    }, []);
    return (
        <div className="dk-banner" role="status">
            <span>
                {!unreachable && <span className={cx('dk-status', `is-${kind}`)}>{t.statusTag[kind]}</span>}{' '}
                {unreachable ? t.unreachable : kind === 'pending' ? t.waiting : t[kind]} <b>{account.name}</b>
                {!unreachable && <> {kind === 'pending' ? t.waitingNext : t.stoppedNext}</>}
            </span>
            <button type="button" className="btn" disabled={busy} onClick={() => void check()}>{t.retry}</button>
            <button type="button" className="btn" onClick={() => void signOut()}>{t.signOut}</button>
        </div>
    );
}

type First = { page: PageObject; view: ComponentType<Record<string, unknown>> };
let first: First | null = null;
// the sign-in being opened now: a second call while it runs (the waiting timer, Retry, the sign-in modal) gets the same one
let sessionGeneration = 0;
let entering: Promise<void> | null = null;
/** Signed in: open the person's home (a tasker's to-do list) or the page the window was on; the site out of reach keeps the Studio home */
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
                session.set({ kind: 'offline', screen: 'studio' });
                history.replaceState({ m3d: 1 }, '', '/desk/studio');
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
                if (d.screen === 'studio') { if (online) void go('/desk/studio'); return; }
                if (d.screen === 'settings') { if (online) void go('/desk/settings'); else session.set({ kind: 'offline', screen: 'settings' }); }
                else if (online && d.screen === 'chats') void go(chatPath(d.id || ''));
                else if (online && d.screen === 'notices') void go('/chat/c/notices'); // the bell's notices, in Chat
            })
        ];
        if (!booted) {
            booted = true;
            void (async () => {
            const info = await call<AppInfo>('app.info');
            await loadWords(info.lang);
            if (!location.pathname.startsWith('/desk/') && !info.kept) history.replaceState({ m3d: 1 }, '', '/desk/studio');
            // a kept sign-in: resumed (the only network at start); none: the offline tasker
            const out = info.kept ? await call<{ account: Account; offline: boolean } | null>('auth.resume').catch(() => null) : null;
            if (!out) { session.set({ kind: 'offline', screen: location.pathname === '/desk/settings' ? 'settings' : 'studio' }); return; }
            if (out.offline) { session.set({ kind: 'waiting', account: out.account, unreachable: true }); return; }
            await enter(out.account);
        })().catch(() => session.set({ kind: 'offline', screen: 'studio' }));
        }
        return () => offs.forEach((f) => f());
    }, []);
    if (s.kind === 'boot') return null;
    if (s.kind === 'online' && first) return <SiteApp key={s.account.id} first={first.page} view={first.view} />;
    return <OfflineApp />;
}
