import { Component, useEffect, useLayoutEffect, useState, type ComponentType, type ReactNode } from 'react';
import { on, type Transfer } from '../shared/lib/bridge';
import { CallLayer } from '../features/calls/CallLayer';
import { ConfirmHost, ToastHost, toast } from '../shared/ui/overlay';
import { w as desk } from '../shared/i18n/words';
import { errorText, whyFailed } from '../shared/lib/errorText';
import { NoticeGate } from '../features/notices/NoticeGate';
import { addTransfer, resetTransfers, TransferDock } from '../shared/ui/Transfers';
import { misses } from '../shared/lib/api';
import { SharedContext } from '../shared/lib/hooks';
import { useStore } from '../shared/lib/store';
import { loadLocale, setLang, t } from '../shared/i18n/i18n';
import { startLive } from '../shared/lib/live';
import { hashElement, onBusy, onPage, setPage, wantsRail } from './router';
import { ShellFrame } from '../features/shell/Shell';
import { session } from '../features/session/session';
import type { PageObject } from '../shared/lib/types';
import { DeskSettings, DeskStudio, OnWebsite } from './deskPages';
import { TeamNow } from '../features/team/TeamNowPage';
import { ReviewPage } from '../features/review/ReviewPage';
import { TeamsPage } from '../features/hub/TeamsPage';
import { TrialsPage } from '../features/hub/TrialsPage';
import { ChecklistPage } from '../features/hub/ChecklistPage';
import { HallPage } from '../features/hub/HallPage';
import Chat from '../features/chat/ChatPage';
import Meet from '../features/calls/MeetPage';
import Tasks from '../features/tasks/TasksPage';
import NoticesPage from '../features/notices/NoticesPage';
import BriefsPage from '../features/briefs/BriefsPage';
import BriefPage from '../features/briefs/BriefPage';
import GuidePage from '../features/guide/GuidePage';
import WorkPage from '../features/work/WorkPage';
import WorkItemPage from '../features/work/WorkItemPage';
import WorkAgreePage from '../features/work/WorkAgreePage';
import PlanPage from '../features/account/PlanPage';
import EarningsPage from '../features/account/EarningsPage';
import ClientPage from '../features/client/ClientPage';
import ClientWorkPage from '../features/client/ClientWorkPage';
import NotFound from '../features/shell/NotFoundPage';
import ErrorPage from '../features/shell/ErrorPage';
import NoAccess from '../features/shell/NoAccessPage';
import ConfirmPassword from '../features/session/ConfirmPasswordPage';

/**
 * The app's screens (the website's core/App.tsx, with only what the app shows): chat, announcements, briefs, a project's guide,
 * meetings, a group's tasks, a general project's tasks, my plan and pay, a client's projects, the pages a
 * form can lead to (not found, an error, no access, confirm your password), and the app's own (/desk/…). Any other website
 * page the site answers with (a redirect elsewhere) is offered in the browser (desk/pages.tsx OnWebsite). The page style
 * sheets are served by the app (dist/static/css/<name>.css).
 */
type View = ComponentType<Record<string, unknown>>;
const PAGES: Record<string, View> = {
    chat: Chat as View, meet: Meet as View, 'org-work': Tasks as View, notices: NoticesPage as View, briefs: BriefsPage as View, brief: BriefPage as View, documents: GuidePage as View,
    work: WorkPage as View, 'work-item': WorkItemPage as View, 'work-agree': WorkAgreePage as View, plan: PlanPage as View, earnings: EarningsPage as View, client: ClientPage as View, 'client-work': ClientWorkPage as View, 404: NotFound as View, error: ErrorPage as View,
    'no-access': NoAccess as View, 'confirm-password': ConfirmPassword as View,
    'desk-studio': DeskStudio as View, 'desk-settings': DeskSettings as View, 'desk-team': TeamNow as View, 'desk-review': ReviewPage as View,
    'desk-teams': TeamsPage as View, 'desk-trials': TrialsPage as View, 'desk-start': ChecklistPage as View, 'desk-hall': HallPage as View
};

async function loadPage(name: string) {
    return PAGES[name] || (OnWebsite as View);
}

/** The site names sheets of its own pages too: only the app's are asked for (frontend/css) */
const SHEETS = new Set(['account', 'auth', 'briefs', 'chat', 'documents', 'notices', 'org', 'review', 'work']);
const pageCss = () => new Map([...document.querySelectorAll<HTMLLinkElement>('link[data-page-css]')].map((l) => [l.dataset.pageCss!, l]));
const loaded = (l: HTMLLinkElement) => new Promise<boolean>((r) => {
    if (l.sheet) return r(true);
    l.addEventListener('load', () => r(true));
    l.addEventListener('error', () => { l.remove(); r(false); });
    setTimeout(() => r(true), 4000);
});

/** Each page has its own style sheets (base.css is styles.css, always there): the next page's go in before it shows */
export async function swapCss(list: string[]) {
    const have = pageCss();
    const before = document.querySelector('link[data-app-css]');
    const waits: Promise<boolean>[] = [];
    let prev: Element | null = document.querySelector('link[href="/styles.css"]');
    for (const name of list.filter((n) => SHEETS.has(n))) {
        let l = have.get(name);
        if (!l) {
            l = document.createElement('link');
            l.rel = 'stylesheet';
            l.dataset.pageCss = name;
            l.href = `/static/css/${name}.css`;
        }
        waits.push(loaded(l));
        if (!l.isConnected || (prev && !(prev.compareDocumentPosition(l) & Node.DOCUMENT_POSITION_FOLLOWING))) document.head.insertBefore(l, prev ? prev.nextSibling : before);
        prev = l;
    }
    await Promise.all(waits);
}
/** Takes away the sheets the page shown does not list */
export const dropCss = (keep: string[]) => pageCss().forEach((l, name) => { if (!keep.includes(name)) l.remove(); });

class Boundary extends Component<{ children: ReactNode; k: string }, { bad: boolean }> {
    state = { bad: false };
    static getDerivedStateFromError() { return { bad: true }; }
    componentDidCatch(err: unknown) { console.error(err); }
    componentDidUpdate(p: { k: string }) { if (p.k !== this.props.k && this.state.bad) this.setState({ bad: false }); }
    render() {
        if (!this.state.bad) return this.props.children;
        return <main id="main" style={{ padding: 32 }}><h1>{t('core.App.somethingWentWrongOnThis')}</h1><p><button type="button" className="btn btn-primary" onClick={() => location.reload()}>{t('core.App.reload')}</button></p></main>;
    }
}

/** Around the parts outside the page (calls, toasts): one of them failing leaves the page as it is. */
class Quiet extends Component<{ children: ReactNode }, { bad: boolean }> {
    state = { bad: false };
    static getDerivedStateFromError() { return { bad: true }; }
    componentDidCatch(err: unknown) { console.error(err); }
    render() { return this.state.bad ? null : this.props.children; }
}

function Busy() {
    const [shown, setShown] = useState(false);
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout>;
        const off = onBusy((b) => { clearTimeout(timer); if (b) timer = setTimeout(() => setShown(true), 150); else setShown(false); });
        return () => { off(); clearTimeout(timer); };
    }, []);
    return shown ? <div className="m3d-progress" role="status"><span className="sr-only">{t('core.App.loading')}</span></div> : null;
}

function Stale() {
    const n = useStore(misses);
    return n >= 3 ? <p className="m3d-stale" role="status">{t('core.App.stale')}</p> : null;
}

/** The main process's uploads and downloads (work, chat files, briefs, any site file) in the site's transfer dock */
const mirrored = new Map<string, ReturnType<typeof addTransfer>>();
let mirroring = false;
/** uploads whose afterFailed was said already (the transfer is told again when it ends) */
const toldAfter = new Set<string>();
/** Speed and time left of a transfer (the main process measures them); a retry says it goes on by itself */
function howFast(x: Transfer) {
    const w = desk();
    if (x.paused) return w.pausedFile;
    if (x.state === 'retry') return w.resumes;
    if (x.state === 'queued') return w.queued;
    if (!x.speed) return x.text || undefined;
    const mbs = (x.speed / 1048576).toFixed(x.speed < 10485760 ? 1 : 0);
    const left = typeof x.secondsLeft === 'number' && x.secondsLeft >= 0 ? ` · ${w.timeLeft(x.secondsLeft)}` : '';
    return `${mbs} MB/s${left}${x.resumed ? ` · ${w.resumed}` : ''}`;
}

export function mirrorTransfers() {
    if (mirroring) return;
    mirroring = true;
    on('signed-out', () => {
        mirrored.clear();
        toldAfter.clear();
        resetTransfers();
    });
    on('transfer', (x: Transfer) => {
        // the upload went through, but what came after it (the upload mark in Studio) did not: said once, with why
        if (x.afterFailed && !toldAfter.has(x.id)) {
            toldAfter.add(x.id);
            toast.error([desk().afterFailed, whyFailed(x)].filter(Boolean).join(' '));
        }
        let it = mirrored.get(x.id);
        if (!it) {
            if (x.state !== 'running' && x.state !== 'retry' && x.state !== 'queued') return;
            // a queued one shows as waiting (the lists keep updating until it really moves)
            it = addTransfer(x.kind, x.name, () => { void window.m3d.invoke('transfer.cancel', x.id); }, {
                queued: x.state === 'queued',
                // dismissed: the main process forgets it too (and what a failed one left half done)
                gone: () => { void window.m3d.invoke('transfer.clear', x.id).catch(() => {}); }
            });
            mirrored.set(x.id, it);
        }
        if (x.state === 'running' || x.state === 'retry' || x.state === 'queued') {
            it.controls(x.name, x.canPause ? {
                label: x.paused ? desk().resumeFile : desk().pauseFile,
                run: () => { void window.m3d.invoke('transfer.pause', x.id, !x.paused).catch(e => toast(errorText(e))); }
            } : undefined);
            it.progress(x.pct, howFast(x) || '…', { queued: x.state === 'queued', received: x.received, total: x.total });
            return;
        }
        // a finished download with its file: "Show in folder" (the main process opens only files of its own transfers)
        const file = x.state === 'done' && x.kind === 'down' && x.path ? x.path : '';
        const open = file ? { label: desk().showInFolder, run: () => { void window.m3d.invoke('app.showItem', file).catch(() => {}); } } : undefined;
        // a failed one the main process can start again: "Retry" (a new transfer comes as its own row; true: this row may go;
        // a check that says no this time says why, and the row stays)
        const again = x.state === 'failed' && x.canRetry
            ? { label: desk().retry, run: () => window.m3d.invoke('transfer.retry', x.id).then((r) => Boolean(r), (e) => { toast(errorText(e)); return false; }) }
            : undefined;
        // retries stay quiet; one word at the end, the main process's own (what went wrong and what to do)
        it.finish(x.state === 'done', x.state === 'failed' ? whyFailed(x) : x.text || (x.state === 'stopped' ? t('common.cancel') : ''), open, again);
        // still being checked by the site: its answer comes to the same row
        if (!(x.state === 'done' && x.result?.waiting)) mirrored.delete(x.id);
    });
}

/** Everything around a page: calls, announcements, the transfer dock, dialogs and notes */
export function Hosts({ active }: { active: boolean }) {
    return (
        <>
            {active && <Quiet><CallLayer /></Quiet>}
            {active && <Quiet><NoticeGate /></Quiet>}
            <Quiet><TransferDock /></Quiet>
            <Quiet><ConfirmHost /></Quiet>
            <Quiet><ToastHost /></Quiet>
            <Quiet><Busy /></Quiet>
            <Quiet><Stale /></Quiet>
        </>
    );
}

/** The window's title: the screen and the app's own name (the site's pages end with the website's) */
export const windowTitle = (title: string) => { const x = title.replace(/ · (?:延边天科|Yanbian Tianke|Ybtianke)$/, ''); return x && x !== 'Ybtianke' ? `${x} · Ybtianke` : 'Ybtianke'; };

type State = { page: PageObject; view: View; n: number };

export function SiteApp({ first, view }: { first: PageObject; view: View }) {
    const [state, set] = useState<State>({ page: first, view, n: 0 });
    const [said, say] = useState('');
    useEffect(() => {
        setPage(first);
        hashElement()?.scrollIntoView();
        document.title = windowTitle(first.title);
        document.body.className = first.bodyClass;
        dropCss(first.css);
    }, [first]);
    // biome-ignore lint/correctness/useExhaustiveDependencies: the page listener is set once
    useEffect(() => {
        let turn = 0;
        let who = first.shared.me?.id;
        let gone = false;
        const stop = onPage((page, how) => {
            const id = page.shared.me?.id;
            // another account (signed in again as someone else): start clean
            if (who && id && who !== id) { location.reload(); return; }
            who = id ?? who;
            const mine = (turn += 1);
            void Promise.all([loadPage(page.page), swapCss(page.css), loadLocale(page.shared.lang, page.page)]).then(([next]) => {
                if (mine !== turn) return;
                setLang(page.shared.lang);
                document.title = windowTitle(page.title);
                set((s) => ({ page, view: next, n: how.scroll || next !== s.view ? s.n + 1 : s.n }));
                const flags = [...document.body.classList].filter((c) => c.startsWith('has-'));
                document.body.className = [page.bodyClass, ...flags].join(' ').trim();
                requestAnimationFrame(() => {
                    if (mine === turn) dropCss(page.css);
                    if (!how.scroll) {
                        if (how.at !== undefined) window.scrollTo(0, how.at);
                        return;
                    }
                    const at = hashElement();
                    if (at) at.scrollIntoView(); else window.scrollTo(0, 0);
                    const main = document.getElementById('main');
                    if (main && !main.contains(document.activeElement)) {
                        if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
                        main.focus({ preventScroll: true });
                    }
                    say('');
                    setTimeout(() => { if (!gone) say(windowTitle(page.title)); }, 100);
                });
            }).catch((err) => { console.error(err); });
        });
        return () => { gone = true; turn += 1; stop(); };
    }, []);
    const { page, view: View, n } = state;
    // a new screen starts at its top. What scrolls is the pane beside the rail (not the window), and it stays between screens; a
    // screen that goes to a place of its own (a task named from elsewhere) does so after this
    // biome-ignore lint/correctness/useExhaustiveDependencies: another screen (n) is the trigger
    useLayoutEffect(() => { document.querySelector('.dk-pane')?.scrollTo(0, 0); }, [n]);
    const active = Boolean(page.shared.me?.active);
    const online = useStore(session).kind === 'online';
    // the rail once, above the page: moving between screens changes only the page under it
    const framed = wantsRail(page.page, page.shared.me, online);
    // signed in: the main process's live connection is passed on to the screens (it keeps the connection itself)
    useEffect(() => { if (active || framed) startLive(); }, [active, framed]);
    const shown = <Boundary k={`${page.page}${n}`}><View key={`${page.page}:${n}:${page.shared.lang}`} {...page.props} /></Boundary>;
    return (
        <SharedContext.Provider value={page.shared}>
            {framed ? <ShellFrame>{shown}</ShellFrame> : shown}
            <Hosts active={active} />
            <p className="sr-only" role="status" aria-live="polite">{said}</p>
        </SharedContext.Provider>
    );
}

/** The first page's script, sheets and words, before it is drawn */
export async function prepare(first: PageObject) {
    const [view] = await Promise.all([loadPage(first.page), swapCss(first.css), loadLocale(first.shared.lang, first.page)]);
    setLang(first.shared.lang);
    return view;
}
