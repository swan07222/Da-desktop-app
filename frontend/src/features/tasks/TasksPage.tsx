// Tasks: a work group's shots in four sections, one under the other: Returned (first, red), To do, Uploaded (waiting for
// review) and Approved; the task picked shows on the right (the reviewer's note, pay, deadlines, files, the video, the history,
// ask about it). The site's page answers for one tab (/g/work, /g/work/fix …). Fetch the other tabs as needed.
// Each row is one line (areas/workbench/Row.tsx): code, name, state, due time, ONE main button
// (desk/StudioButtons.tsx NextStep: Download → Fix → Upload → waiting → Approved; a free shot: Take; someone else's: Review /
// Fix in Studio) and a ⋯ menu for the rare actions; every list keeps itself fresh the site's way (useRows: changes, uploads,
// moves between tabs). Rare actions for the whole list (download all my to-do tasks) are in the ⋯ at the top. The panel on the
// right is TaskDetail.tsx; offline shots matching my tasks are offered by LinkOffline.tsx.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { call, on, type Transfer } from '../../shared/lib/bridge';
import { getJson, post, ApiError } from '../../shared/lib/api';
import { startDownload } from '../../shared/lib/downloads';
import { fmtClock } from '../../shared/lib/format';
import { useEvent, useMounted, useShared, useStable } from '../../shared/lib/hooks';
import { path } from '../../shared/lib/path';
import { t } from '../../shared/i18n/i18n';
import { go, workPagePath } from '../../app/router';
import type { Paged, PageObject } from '../../shared/lib/types';
import { cx, Flash, Ic } from '../../shared/ui/bits';
import { toast } from '../../shared/ui/overlay';
import { EmptyState, Loading } from '../../shared/ui/ScreenState';
import { Shell } from '../shell/Shell';
import { OverlayDialog, type Compare } from './Overlay';
import { WorkError, type Head } from './parts';
import { Row } from './Row';
import type { RowData } from './rowTypes';
import { useRows } from './useRows';
import { tabRequests, type TaskTab as Tab } from './tabRequests';
import { PreviewDialog, type Preview } from './PreviewDialog';
import { showError } from '../studio/StudioButtons';
import { shotOfTask, useStudio } from '../studio/studio';
import { putTasks, tasksDot, type TaskHit } from './taskIndex';
import { Detail } from './TaskDetail';
import { LinkOffline } from './LinkOffline';
import { Menu } from '../../shared/ui/Menu';
import { tabKeys } from '../../shared/ui/tabKeys';
import { said, w } from '../../shared/i18n/words';

type Props = Head & {
    deskSearch?: TaskHit[];
    tab: Tab; mineOnly: boolean; production: string; member: boolean; rows: RowData[]; paged: Paged;
    qUnread: number; message: string; errorMsg: string; v: string;
    uploaded: { code: string; team: boolean } | null;
};
type Part = { rows: RowData[]; paged: Paged | null; failed: boolean; deskSearch?: TaskHit[] };

const ORDER: Tab[] = ['fix', 'todo', 'review', 'approved'];
/** The other tabs are asked for again with a new page (a form's answer) at most this often; Refresh always asks */
const OTHERS_AGAIN = 30_000;
/** Download all into Studio: at most this many at a time */
const FETCH_MAX = 50;
type Left = { taskId: string; name: string; zh: string; en: string };
/** Why tasks were left out, each reason once with the shots it is for (the first few) */
function skipped(failed: Left[]) {
    const by = new Map<string, string[]>();
    for (const x of failed) { const why = said(x) || w().loadFailed; by.set(why, [...(by.get(why) || []), x.name || x.taskId]); }
    return [...by].map(([why, codes]) => `${codes.slice(0, 5).join(', ')}${codes.length > 5 ? ' …' : ''}: ${why}`).join(' ');
}
const needSignIn = () => t('page.org-work.youAreNotSignedIn');

/** One tab's rows, with the same optional paging as the initial router request. */
async function loadTab(href: string): Promise<Part> {
    try {
        const r = await call<{ page?: PageObject }>('site.visit', workPagePath(new URL(href, location.href)), { method: 'GET' });
        const p = r.page?.props as { rows?: RowData[]; paged?: Paged; deskSearch?: TaskHit[] } | undefined;
        if (!p?.rows) return { rows: [], paged: null, failed: true };
        return { rows: p.rows, paged: p.paged ?? null, failed: false, deskSearch: p.deskSearch };
    } catch {
        return { rows: [], paged: null, failed: true };
    }
}

const matches = (r: RowData, q: string) => !q || [r.name, r.code, r.file, r.claimName, r.project, r.production].some((x) => String(x || '').toLowerCase().includes(q));

export default function Tasks(props: Props) {
    const { org, tab } = props;
    const s = useShared();
    const words = w();
    const [parts, setParts] = useState<Partial<Record<Tab, Part>>>({});
    const [q, setQ] = useState('');
    // like the site's page: one tab shown at a time (Returned first when something came back); the others stay loaded and live
    const [view, setView] = useState<Tab>(() => (props.tab === 'todo' && (props.tabs.find((x) => x.key === 'fix')?.n ?? 0) > 0 ? 'fix' : props.tab));
    // another tab or group in the address shows that tab (the first render keeps the choice above: Returned first)
    const viewFor = useRef(`${props.tab}\n${org.id}`);
    useEffect(() => {
        const key = `${props.tab}\n${org.id}`;
        if (viewFor.current === key) return;
        viewFor.current = key;
        setView(props.tab);
    }, [props.tab, org.id]);
    const [live, setLive] = useState<Partial<Record<Tab, number>>>({});
    const onTotal = useCallback((k: Tab, n: number) => setLive((x) => (x[k] === n ? x : { ...x, [k]: n })), []);
    const hrefOf = useCallback((k: Tab) => props.tabs.find((x) => x.key === k)?.href || `${path`/${org.id}`}/work${k === 'todo' ? '' : `/${k}`}`, [props.tabs, org.id]);
    // Bulk Studio actions need To do and Returned. Give the selected tab priority and
    // warm the search index for history one tab at a time after the opening burst.
    const requested = useRef<ReturnType<typeof tabRequests<Part>> | null>(null);
    const othersAt = useRef(0);
    const [generation, reload] = useState(0);
    const othersKey = JSON.stringify([org.id, props.production, tab, ...ORDER.map(hrefOf)]);
    const hasRows = useStable((k: Tab) => (props.tabs.find((x) => x.key === k)?.n ?? 0) > 0);
    // biome-ignore lint/correctness/useExhaustiveDependencies: invalidate all pending requests on a new page scope or refresh
    useEffect(() => {
        othersAt.current = Date.now();
        setParts({});
        setLive({});
        const batch = tabRequests(tab, hasRows, (k) => loadTab(hrefOf(k)),
            (k, part) => setParts((x) => ({ ...x, [k]: part })));
        requested.current = batch;
        const timer = setTimeout(batch.warmHistory, 3000);
        return () => { clearTimeout(timer); batch.dispose(); };
    }, [othersKey, generation, tab, hasRows]);
    // biome-ignore lint/correctness/useExhaustiveDependencies: also load the selected tab after invalidation
    useEffect(() => { void requested.current?.select(view); }, [view, othersKey, generation]);
    const rowsSeen = useRef(props.rows);
    useEffect(() => {
        if (rowsSeen.current === props.rows) return;
        rowsSeen.current = props.rows;
        if (Date.now() - othersAt.current >= OTHERS_AGAIN) reload((n) => n + 1);
    }, [props.rows]);
    // a form's result is shown once: a refresh must not show it again
    // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a form result arrives (triggers)
    useEffect(() => {
        const u = new URL(location.href);
        if (!['msg', 'err', 'ms', 'es'].some((k) => u.searchParams.has(k))) return;
        for (const k of ['msg', 'err', 'ms', 'es']) u.searchParams.delete(k);
        history.replaceState(history.state, '', u.pathname + u.search + u.hash);
    }, [props.message, props.errorMsg]);

    // the task shown on the right: picked in a list, named in the address (?open=, #task-…), or the one Studio just closed on
    const [picked, setPicked] = useState(() => new URLSearchParams(location.search).get('open') || (location.hash.startsWith('#task-') ? decodeURIComponent(location.hash.slice(6)) : ''));
    useEvent('m3d:studio-closed', (e) => {
        const id = e.detail?.taskId;
        if (id) { setPicked(id); requestAnimationFrame(() => document.getElementById(`task-${id}`)?.scrollIntoView({ block: 'center' })); }
    });
    useEffect(() => { tasksDot.set(false); }, []);
    const pick = (e: React.MouseEvent) => {
        const el = e.target as Element;
        if (el.closest('a, button, input, select, textarea, summary, label, form, dialog, details.wk-tech')) return;
        const li = el.closest('li[data-task]') as HTMLElement | null;
        if (li?.dataset.task) setPicked(li.dataset.task);
    };
    const [preview, setPreview] = useState<Preview | null>(null);
    const [compare, setCompare] = useState<Compare | null>(null);
    const previewSrc = (r: RowData) => path`/${org.id}/work/tasks/${r.id}/preview?v=${props.v}`;
    const onPreview = useStable((r: RowData, at?: number) => {
        if (at === undefined) { setPreview({ src: previewSrc(r), title: r.file, note: t('page.org-work.n640PxPreviewStaysOn') }); return; }
        const time = fmtClock(at);
        setPreview({
            src: r.sub?.comparison ? path`/${org.id}/work/tasks/${r.id}/comparison` : previewSrc(r), title: `${r.name} · ${time}`, at,
            note: r.sub?.comparison ? t('page.org-work.yourComparisonVideoOriginalOn', { time }) : t('page.org-work.originalVideoPreviewPausedAt', { time })
        });
    });
    const onCompare = useStable((c: Compare) => {
        if (c.base?.endsWith('/source')) post(`${c.base}/start`).catch(() => { /* the video still plays */ });
        setCompare(c);
    });

    // other work groups this person can open (admins, people in more than one)
    const groups = useMemo(() => {
        const out: { href: string; name: string }[] = [];
        for (const g of s.nav) {
            const href = [g.href, ...g.items.map((it) => it.href)].map((h) => h.split('?')[0]).find((h) => /^\/[^/]+\/work$/.test(h));
            if (href && !out.some((x) => x.href === href)) out.push({ href, name: g.name });
        }
        return out;
    }, [s.nav]);
    const here = path`/${org.id}/work`;
    const query = q.trim().toLowerCase();
    const count = (k: Tab) => props.tabs.find((x) => x.key === k)?.n ?? 0;
    const label: Record<Tab, string> = { todo: t('desk.tasks.sectionTodo'), fix: t('desk.tasks.sectionFix'), review: t('desk.tasks.sectionUploaded'), approved: t('desk.tasks.sectionDone') };
    // Download all my to-do tasks into Studio (the main process takes them two at a time): in the list's ⋯ menu
    const { list: inStudio } = useStudio();
    const todoRows = (tab === 'todo' ? props.rows : parts.todo?.rows) ?? [];
    const mineToFetch = todoRows.filter((r) => r.claim === 'mine' && !r.trialOf && !shotOfTask(inStudio, r.id));
    const [fetching, setFetching] = useState(false);
    const fetchAll = async () => {
        setFetching(true);
        try {
            const some = mineToFetch.slice(0, FETCH_MAX);
            const out = await call<{ failed?: Left[] } | null>('work.toStudioAll', some.map((r) => ({ taskId: r.id, name: `${(r.pkg || r.id).replace(/\.zip$/i, '')}.zip`, code: r.code })));
            // more than one round: say how many of them went, so the rest is not thought to be on its way
            const failed = out?.failed ?? [];
            const n = some.length - failed.length;
            if (n) toast(some.length < mineToFetch.length ? t('desk.tasks.fetchAllSome', { n, total: mineToFetch.length, max: FETCH_MAX }) : t('desk.tasks.fetchAllStarted', { n }));
            if (failed.length) toast.error(t('desk.tasks.fetchAllSkipped', { n: failed.length, why: skipped(failed) }));
        } catch (e) { showError(e); } finally { setFetching(false); }
    };

    // tasks whose upload runs now (from here or a row's own button): not offered again until it ends
    const [uploading, setUploading] = useState<Set<string>>(() => new Set());
    useEffect(() => on('transfer', (x: Transfer) => {
        if (x.kind !== 'up' || !x.taskId) return;
        const going = x.state === 'queued' || x.state === 'running' || x.state === 'retry';
        setUploading((s) => {
            if (going === s.has(x.taskId!)) return s;
            const next = new Set(s);
            if (going) next.add(x.taskId!); else next.delete(x.taskId!);
            return next;
        });
    }), []);
    // another work group (the selector): the picked task and the other tabs were the old group's
    const shownOrg = useRef(org.id);
    useEffect(() => {
        if (shownOrg.current === org.id) return;
        shownOrg.current = org.id;
        setPicked('');
        setParts({});
        setUploading(new Set());
    }, [org.id]);

    // Upload all finished: my tasks whose ZIP passed the check in Studio and was not handed in yet (never a returned task's old copy)
    const ready = [...new Map([...(tab === 'todo' ? props.rows : parts.todo?.rows) ?? [], ...(tab === 'fix' ? props.rows : parts.fix?.rows) ?? []].map((r) => [r.id, r])).values()]
        .map((r) => ({ r, shot: r.claim === 'mine' && !r.trialOf ? shotOfTask(inStudio, r.id) : null }))
        .filter((x) => x.shot?.zip && !x.shot.zip.verifying && !x.shot.handedIn && !(x.r.state === 'fix' && !x.shot.fix) && !uploading.has(x.r.id));
    // one after another (the main process queues each upload), with how far it got and a Stop; leaving the page does not stop
    // it (the person asked for these uploads), it only stops drawing the progress
    const mounted = useMounted();
    const [sending, setSending] = useState<{ at: number; n: number } | null>(null);
    const stopSending = useRef(false);
    const sendAll = async () => {
        const list = ready;
        stopSending.current = false;
        setSending({ at: 0, n: list.length });
        let n = 0;
        for (const [i, { r, shot }] of list.entries()) {
            if (stopSending.current) break;
            if (mounted()) setSending({ at: i + 1, n: list.length });
            try {
                await call('work.fromStudio', r.id, shot!.package);
                n += 1;
                if (mounted()) setUploading((s) => new Set(s).add(r.id));
            } catch (e) { showError(e); }
        }
        if (stopSending.current) toast(t('desk.tasks.sendingStopped', { done: n, n: list.length }));
        else if (n) toast(t('desk.tasks.uploadAllStarted', { n }));
        if (mounted()) setSending(null);
    };

    return (
        <Shell>
            <main id="main" className="dk-main dk-tasks">
                <header className="dk-head">
                    <div>
                        <h1>{words.tasks} · {org.name}</h1>
                        <p className="dk-note">{props.summary.approved} / {props.summary.total} {t('common.approved')}</p>
                    </div>
                    <div className="dk-actions">
                        {groups.length > 1 && (
                            <label className="wk-select"><span className="sr-only">{t('desk.tasks.groupPick')}</span>
                                <select value={groups.some((g) => g.href === here) ? here : ''} onChange={(e) => { if (e.target.value) void go(e.target.value); }}>
                                    {!groups.some((g) => g.href === here) && <option value="">{org.name}</option>}
                                    {groups.map((g) => <option key={g.href} value={g.href}>{g.name}</option>)}
                                </select>
                            </label>
                        )}
                        <label className="wk-search dk-search">
                            <span className="sr-only">{t('desk.tasks.search')}</span>
                            <input type="search" placeholder={t('desk.tasks.search')} value={q} onChange={(e) => setQ(e.target.value)} />
                        </label>
                        <button type="button" className="btn" onClick={() => { reload((n) => n + 1); void go(location.pathname + location.search, { keep: true }); }}><Ic name="undo" />{words.refresh}</button>
                        {sending ? (
                            <>
                                <span className="dk-note" role="status">{t('desk.tasks.sending', { done: sending.at, n: sending.n })}</span>
                                <button type="button" className="btn" onClick={() => { stopSending.current = true; }}>{t('desk.tasks.stopSending')}</button>
                            </>
                        ) : (
                            <button type="button" className="btn btn-primary" disabled={!ready.length} title={ready.length ? t('desk.tasks.uploadAllTitle') : t('desk.tasks.uploadAllNone')} onClick={() => void sendAll()}>
                                <Ic name="upload" />{ready.length ? t('desk.tasks.uploadAllN', { n: ready.length }) : t('desk.tasks.uploadAll')}
                            </button>
                        )}
                        <Menu label="⋯" title={t('desk.tasks.listMore')} align="right" items={[
                            { label: t('desk.tasks.fetchAll', { n: mineToFetch.length }), icon: 'download', disabled: fetching || !mineToFetch.length, onClick: () => void fetchAll() }
                        ]} />
                    </div>
                </header>
                <Flash ok={props.uploaded ? t(props.uploaded.team ? 'page.org-work.uploadedTeam' : 'page.org-work.uploadedSite', { code: props.uploaded.code }) : props.message} />
                {props.uploaded && <details className="wk-tech"><summary>{t('page.org-work.technicalDetails')}</summary><p>{props.message}</p></details>}
                <WorkError text={props.errorMsg} />
                {props.qUnread > 0 && (
                    <p className="wk-qnote" role="status">{props.qUnread === 1 ? t('page.org-work.theDispatcherRepliedToYour') : t('page.org-work.theDispatcherRepliedToOf', { n: props.qUnread })}{' '}
                        <a href={path`/${org.id}/work/questions`}>{t('page.org-work.readTheReply')}</a></p>
                )}
                <LinkOffline org={org.id} />
                {/* the tab list takes the arrow keys, Home and End (one tab in the Tab order) */}
                <nav className="wk-tabs dk-task-tabs" role="tablist" aria-label={t('workbench.parts.taskStatus')} onKeyDown={tabKeys}>
                    {ORDER.map((k) => {
                        const n = live[k] ?? count(k);
                        return (
                            <button key={k} type="button" role="tab" id={`tab-${k}`} aria-selected={view === k} aria-controls={`sec-${k}`} tabIndex={view === k ? 0 : -1}
                                className={cx('wk-tab', view === k && 'is-active', k === 'fix' && n > 0 && 'is-alert')} onClick={() => setView(k)}>
                                {label[k]} <span className="wk-count">{n}</span>
                            </button>
                        );
                    })}
                </nav>
                <div className="dk-split">
                    {/* biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: each row's name is its button for the keyboard (Row onPick); a click anywhere on a row also shows it on the right */}
                    <div className="dk-split-list" onClick={pick}>
                        {ORDER.map((k) => {
                            const part: Part | undefined = k === tab ? { rows: props.rows, paged: props.paged, failed: false, deskSearch: props.deskSearch } : parts[k];
                            return (
                                <Section key={k} tab={k} title={label[k]} n={count(k)} part={part} org={org.id} member={props.member} production={props.production}
                                    query={query} shown={view === k} more={hrefOf(k)} picked={picked} onPick={setPicked} onCompare={onCompare} onTotal={onTotal} />
                            );
                        })}
                    </div>
                    <Detail org={org.id} id={picked} v={props.v} list={props.rows} onPreview={onPreview} onClose={() => setPicked('')} />
                </div>
                {preview && <PreviewDialog p={preview} onClose={() => setPreview(null)} />}
                {compare && <OverlayDialog c={compare} onClose={() => setCompare(null)} />}
            </main>
        </Shell>
    );
}

const NO_ROWS: RowData[] = [];

/** A tab's address for one of its pages or for a search across the full active list. */
function pageOf(href: string, page: number | 'all') {
    const u = new URL(href, 'http://x');
    u.searchParams.set('page', String(page));
    return u.pathname + u.search;
}

function Section({ tab, title, n, part, org, member, production, query, shown: visible, more, picked, onPick, onCompare, onTotal }: {
    tab: Tab; title: string; n: number; part: Part | undefined; org: string; member: boolean; production: string; query: string; shown: boolean; more: string;
    picked: string; onPick: (id: string) => void; onCompare: (c: Compare) => void; onTotal: (k: Tab, n: number) => void;
}) {
    const words = w();
    // Show more: the tab's next pages, asked of the site here and added under the first (a new first page drops them)
    const [added, setAdded] = useState<{ of: RowData[]; rows: RowData[]; paged: Paged } | null>(null);
    const extra = added && added.of === part?.rows ? added : null;
    const paged = extra?.paged ?? part?.paged ?? null;
    const [loadingMore, setLoadingMore] = useState(false);
    const mounted = useMounted();
    const base = useMemo(() => {
        const first = part?.rows ?? NO_ROWS;
        if (!extra) return first;
        const have = new Set(first.map((r) => r.id));
        const combined = [...first];
        for (const row of extra.rows) if (!have.has(row.id)) {
            have.add(row.id);
            combined.push(row);
        }
        return combined;
    }, [part?.rows, extra]);
    const showMore = async () => {
        if (!part || !paged || loadingMore) return;
        const of = part.rows;
        setLoadingMore(true);
        const next = await loadTab(pageOf(more, paged.page + 1));
        if (!mounted()) return;
        setLoadingMore(false);
        if (next.failed || !next.paged) { toast.error(words.loadFailed); return; }
        const got = next.paged;
        setAdded((was) => {
            // A full search can finish while a previous page request is in flight.
            if (was?.of === of && was.paged.page >= was.paged.pages) return was;
            return { of, rows: [...(was && was.of === of ? was.rows : []), ...next.rows], paged: got };
        });
    };
    const list = useRows(org, tab, base, tab !== 'approved' && (!paged || paged.page >= paged.pages), production, visible);
    useEffect(() => {
        const hits = part?.deskSearch;
        if (!hits?.length || !paged || paged.page >= paged.pages) return putTasks(org, tab, list.rows);
        const loaded = new Set(base.map((r) => r.id));
        putTasks(org, tab, [...list.rows, ...hits.filter((r) => !loaded.has(r.id))]);
    }, [org, tab, list.rows, part?.deskSearch, paged, base]);
    // Local search also matches project and claimant names. Only fetch all details when a
    // person searches a truncated active list. Ignore late answers after a group change.
    const searchRows = part?.deskSearch?.length ? part.rows : null;
    const searching = Boolean(visible && query && searchRows && paged && paged.page < paged.pages);
    useEffect(() => {
        if (!searching || !searchRows) return;
        let cancelled = false;
        const timer = setTimeout(async () => {
            const full = await loadTab(pageOf(more, 'all'));
            if (cancelled) return;
            if (full.failed || !full.paged) { toast.error(w().loadFailed); return; }
            setAdded({ of: searchRows, rows: full.rows, paged: full.paged });
        }, 200);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [searching, searchRows, more]);
    const downloading = useRef(new Set<string>());
    const onDownload = useStable(async (r: RowData, href: string, name: string, task: boolean) => {
        if (task && !member) { toast.error(needSignIn()); return; }
        if (downloading.current.has(r.id)) return;
        downloading.current.add(r.id);
        try {
            if (task) {
                // who is responsible, and whether the file is there, is checked first (the site's workbench does the same)
                const c = await getJson<{ ok: boolean; error?: string; gone?: boolean }>(href.replace(/\/download$/, '/can-download.json'), { cache: 'no-store' })
                    .catch((err) => (err instanceof ApiError ? { ok: false, error: '', gone: false, ...(err.data as object | null) } : { ok: true, error: '', gone: false }));
                if (!c.ok) {
                    if (c.gone) list.setGone(r.id); else list.setNote(r.id, 'bad', t('page.org-work.downloadNotPossible'));
                    toast.error(c.error || t('page.org-work.downloadFailedTryAgain'));
                    return;
                }
            }
            startDownload(href, name);
            if (task && r.claim === 'none') list.setMine(r);
        } finally { downloading.current.delete(r.id); }
    });
    const onRefresh = useStable(list.refresh);
    const shown = list.rows.filter((r) => matches(r, query));
    // the live counts once the server sent them (a row that moved on leaves this count), else the page's
    const total = list.counts?.[tab] ?? Math.max(n, list.rows.length);
    useEffect(() => { onTotal(tab, total); }, [onTotal, tab, total]);
    return (
        <section className={cx('dk-section', 'is-tab', `is-${tab}`, part && !part.failed && !shown.length && 'is-empty',
            picked && list.rows.some((r) => r.id === picked) && 'has-picked')} hidden={!visible}
            id={`sec-${tab}`} role="tabpanel" aria-labelledby={`tab-${tab}`} aria-label={title} data-picked={picked || undefined}>
            {list.arrived > 0 && <p className="wk-qnote" role="status">{t('page.org-work.newInThisTab', { n: list.arrived })} <button type="button" className="wk-live-reload" onClick={list.refresh}>{t('common.refresh')}</button></p>}
            {!part && <Loading />}
            {part?.failed && <p className="dk-empty">{words.loadFailed} <button type="button" className="dk-link" onClick={() => void go(more)}>{words.refresh}</button></p>}
            {part && !part.failed && !shown.length && (
                <EmptyState icon="list">{t('desk.tasks.sectionEmpty')}
                    {tab === 'todo' && <> <button type="button" className="dk-link" onClick={() => void call('studio.open', 'practice').catch(showError)}>{t('desk.tasks.practiceLink')}</button></>}
                </EmptyState>
            )}
            {shown.length > 0 && (
                <ul className="wk-list is-compact">
                    {shown.map((r) => (
                        <Row key={r.id} r={r} org={org} tab={tab} member={member} hidden={false} strip={list.strips[r.id]} gone={Boolean(list.gone[r.id])}
                            note={list.notes[r.id]} chip={list.chips[r.id]} picked={r.id === picked} onPick={onPick}
                            onCompare={onCompare} onDownload={onDownload} onRefresh={onRefresh} />
                    ))}
                </ul>
            )}
            {paged && paged.page < paged.pages && (
                <p className="dk-more">
                    <span className="dk-note">{t('desk.tasks.shownOf', { n: base.length, total: paged.total })}</span>{' '}
                    <button type="button" className="dk-link" disabled={loadingMore} aria-busy={loadingMore} onClick={() => void showMore()}>{t('desk.tasks.loadMore')}</button>
                </p>
            )}
        </section>
    );
}
