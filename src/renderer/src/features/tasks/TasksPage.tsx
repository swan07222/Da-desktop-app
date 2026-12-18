// Tasks: a work group's shots in four sections, one under the other: Returned (first, red), To do, Uploaded (waiting for
// review) and Approved; the task picked shows on the right (the reviewer's note, pay, deadlines, files, the video, the history,
// ask about it). The site's page answers for one tab (/g/work, /g/work/fix …); the other tabs are asked for alongside it, so the
// whole picture is on one screen. Each row is one line (areas/workbench/Row.tsx): code, name, state, due time, ONE main button
// (desk/StudioButtons.tsx NextStep: Download → Fix → Upload → waiting → Approved; a free shot: Take; someone else's: Review /
// Fix in Studio) and a ⋯ menu for the rare actions; every list keeps itself fresh the site's way (useRows: changes, uploads,
// moves between tabs). Rare actions for the whole list (download all my to-do tasks) are in the ⋯ at the top.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { call, on, type Transfer } from '../../shared/lib/bridge';
import { getJson, post, ApiError } from '../../shared/lib/api';
import { startDownload } from '../../shared/lib/downloads';
import { fmtClock, fmtTime } from '../../shared/lib/format';
import { useEvent, useShared, useStable } from '../../shared/lib/hooks';
import { t } from '../../shared/i18n/i18n';
import { go, openOutside } from '../../app/router';
import type { Paged, PageObject } from '../../shared/lib/types';
import { cx, Flash, Ic } from '../../shared/ui/bits';
import { toast } from '../../shared/ui/overlay';
import { SeekContext, ShotHistory } from '../../shared/ui/review';
import { askAboutShot } from '../chat/ask';
import { Shell } from '../shell/Shell';
import { OverlayDialog, type Compare } from './Overlay';
import { WorkError, type Head } from './parts';
import { Row, RowFacts, type RowData } from './Row';
import { useRows } from './useRows';
import { PreviewDialog, type Preview } from './WorkPanels';
import { NextStep, OnThisPc, StudioButton, showError } from '../studio/StudioButtons';
import { shotOfTask, useStudio } from '../studio/studio';
import { putTasks, tasksDot } from './taskIndex';
import { Menu } from '../../shared/ui/Menu';
import { w } from '../../shared/i18n/words';

type Tab = 'todo' | 'fix' | 'review' | 'approved';
type Props = Head & {
    tab: Tab; mineOnly: boolean; production: string; member: boolean; rows: RowData[]; paged: Paged;
    qUnread: number; message: string; errorMsg: string; v: string;
    uploaded: { code: string; team: boolean } | null;
};
type Part = { rows: RowData[]; paged: Paged | null; failed: boolean };

const ORDER: Tab[] = ['fix', 'todo', 'review', 'approved'];
const needSignIn = () => t('page.org-work.youAreNotSignedIn');

/** One tab's rows, asked of the site as its own page would be (the same address the site's tab links to) */
async function loadTab(href: string): Promise<Part> {
    try {
        const r = await call<{ page?: PageObject }>('site.visit', href, { method: 'GET' });
        const p = r.page?.props as { rows?: RowData[]; paged?: Paged } | undefined;
        if (!p?.rows) return { rows: [], paged: null, failed: true };
        return { rows: p.rows, paged: p.paged ?? null, failed: false };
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
    useEffect(() => { setView(props.tab); }, [props.tab, org.id]);
    const [live, setLive] = useState<Partial<Record<Tab, number>>>({});
    const onTotal = useCallback((k: Tab, n: number) => setLive((x) => (x[k] === n ? x : { ...x, [k]: n })), []);
    const hrefOf = useCallback((k: Tab) => props.tabs.find((x) => x.key === k)?.href || `/${org.id}/work${k === 'todo' ? '' : `/${k}`}`, [props.tabs, org.id]);
    // the other tabs, each time the page itself is new (after a form, a refresh)
    useEffect(() => {
        let gone = false;
        for (const k of ORDER) {
            if (k === tab) continue;
            void loadTab(hrefOf(k)).then((part) => { if (!gone) setParts((x) => ({ ...x, [k]: part })); });
        }
        return () => { gone = true; };
    }, [props.rows, tab, hrefOf]);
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
    useEvent('m3d:studio-closed' as keyof WindowEventMap, (e) => {
        const id = (e as unknown as CustomEvent<{ taskId: string }>).detail?.taskId;
        if (id) { setPicked(id); requestAnimationFrame(() => document.getElementById(`task-${id}`)?.scrollIntoView({ block: 'center' })); }
    });
    useEffect(() => { tasksDot.set(false); }, []);
    // the picked row is marked in its list
    useEffect(() => {
        document.querySelectorAll('.wk-row.is-picked').forEach((el) => el.classList.remove('is-picked'));
        if (picked) document.getElementById(`task-${picked}`)?.classList.add('is-picked');
    }, [picked, view, parts, props.rows]);
    const pick = (e: React.MouseEvent) => {
        const el = e.target as Element;
        if (el.closest('a, button, input, select, textarea, summary, label, form, dialog, details.wk-tech')) return;
        const li = el.closest('li[data-task]') as HTMLElement | null;
        if (li?.dataset.task) setPicked(li.dataset.task);
    };
    const [preview, setPreview] = useState<Preview | null>(null);
    const [compare, setCompare] = useState<Compare | null>(null);
    const previewSrc = (r: RowData) => `/${org.id}/work/tasks/${encodeURIComponent(r.id)}/preview?v=${encodeURIComponent(props.v)}`;
    const onPreview = useStable((r: RowData, at?: number) => {
        if (at === undefined) { setPreview({ src: previewSrc(r), title: r.file, note: t('page.org-work.n640PxPreviewStaysOn') }); return; }
        const time = fmtClock(at);
        setPreview({
            src: r.sub?.comparison ? `/${org.id}/work/tasks/${r.id}/comparison` : previewSrc(r), title: `${r.name} · ${time}`, at,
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
    const here = `/${org.id}/work`;
    const query = q.trim().toLowerCase();
    const count = (k: Tab) => props.tabs.find((x) => x.key === k)?.n ?? 0;
    const label: Record<Tab, string> = { todo: words.sectionTodo, fix: words.sectionFix, review: words.sectionUploaded, approved: words.sectionDone };
    // Download all my to-do tasks into Studio (the main process takes them two at a time): in the list's ⋯ menu
    const { list: inStudio } = useStudio();
    const todoRows = (tab === 'todo' ? props.rows : parts.todo?.rows) ?? [];
    const mineToFetch = todoRows.filter((r) => r.claim === 'mine' && !r.trialOf && !shotOfTask(inStudio, r.id));
    const [fetching, setFetching] = useState(false);
    const fetchAll = async () => {
        setFetching(true);
        try {
            await call('work.toStudioAll', mineToFetch.slice(0, 50).map((r) => ({ taskId: r.id, name: `${(r.pkg || r.id).replace(/\.zip$/i, '')}.zip`, code: r.code })));
            toast(words.fetchAllStarted(mineToFetch.length));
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
        .filter((x) => x.shot?.zip && !x.shot.handedIn && !(x.r.state === 'fix' && !x.shot.fix) && !uploading.has(x.r.id));
    const [sending, setSending] = useState(false);
    const sendAll = async () => {
        setSending(true);
        let n = 0;
        for (const { r, shot } of ready) {
            try {
                await call('work.fromStudio', r.id, shot!.package);
                n += 1;
                setUploading((s) => new Set(s).add(r.id));
            } catch (e) { showError(e); }
        }
        if (n) toast(words.uploadAllStarted(n));
        setSending(false);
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
                            <label className="wk-select"><span className="sr-only">{words.groupPick}</span>
                                <select value={groups.some((g) => g.href === here) ? here : ''} onChange={(e) => { if (e.target.value) void go(e.target.value); }}>
                                    {!groups.some((g) => g.href === here) && <option value="">{org.name}</option>}
                                    {groups.map((g) => <option key={g.href} value={g.href}>{g.name}</option>)}
                                </select>
                            </label>
                        )}
                        <label className="wk-search dk-search">
                            <span className="sr-only">{words.search}</span>
                            <input type="search" placeholder={words.search} value={q} onChange={(e) => setQ(e.target.value)} />
                        </label>
                        <button type="button" className="btn" onClick={() => void go(location.pathname + location.search, { keep: true })}><Ic name="undo" />{words.refresh}</button>
                        <button type="button" className="btn btn-primary" disabled={sending || !ready.length} title={ready.length ? words.uploadAllTitle : words.uploadAllNone} onClick={() => void sendAll()}><Ic name="upload" />{words.uploadAll(ready.length)}</button>
                        <Menu label="⋯" title={words.listMore} align="right" items={[
                            { label: words.fetchAll(mineToFetch.length), icon: 'download', disabled: fetching || !mineToFetch.length, onClick: () => void fetchAll() }
                        ]} />
                    </div>
                </header>
                <Flash ok={props.uploaded ? t(props.uploaded.team ? 'page.org-work.uploadedTeam' : 'page.org-work.uploadedSite', { code: props.uploaded.code }) : props.message} />
                {props.uploaded && <details className="wk-tech"><summary>{t('page.org-work.technicalDetails')}</summary><p>{props.message}</p></details>}
                <WorkError text={props.errorMsg} />
                {props.qUnread > 0 && (
                    <p className="wk-qnote" role="status">{props.qUnread === 1 ? t('page.org-work.theDispatcherRepliedToYour') : t('page.org-work.theDispatcherRepliedToOf', { n: props.qUnread })}{' '}
                        <a href={`/${org.id}/work/questions`}>{t('page.org-work.readTheReply')}</a></p>
                )}
                <LinkOffline org={org.id} />
                <nav className="wk-tabs dk-task-tabs" role="tablist" aria-label={t('workbench.parts.taskStatus')}>
                    {ORDER.map((k) => {
                        const n = live[k] ?? count(k);
                        return (
                            <button key={k} type="button" role="tab" id={`tab-${k}`} aria-selected={view === k} aria-controls={`sec-${k}`}
                                className={cx('wk-tab', view === k && 'is-active', k === 'fix' && n > 0 && 'is-alert')} onClick={() => setView(k)}>
                                {label[k]} <span className="wk-count">{n}</span>
                            </button>
                        );
                    })}
                </nav>
                <div className="dk-split">
                    {/* biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: the rows' own buttons are the keyboard way; a click on a row also shows it on the right */}
                    <div className="dk-split-list" onClick={pick}>
                        {ORDER.map((k) => {
                            const part: Part | undefined = k === tab ? { rows: props.rows, paged: props.paged, failed: false } : parts[k];
                            return (
                                <Section key={k} tab={k} title={label[k]} n={count(k)} part={part} org={org.id} member={props.member} production={props.production}
                                    query={query} shown={view === k} more={hrefOf(k)} picked={picked} onCompare={onCompare} onTotal={onTotal} />
                            );
                        })}
                    </div>
                    <Detail org={org.id} id={picked} v={props.v} onPreview={onPreview} onClose={() => setPicked('')} />
                </div>
                {preview && <PreviewDialog p={preview} onClose={() => setPreview(null)} />}
                {compare && <OverlayDialog c={compare} onClose={() => setCompare(null)} />}
            </main>
        </Shell>
    );
}

const NO_ROWS: RowData[] = [];

function Section({ tab, title, n, part, org, member, production, query, shown: visible, more, picked, onCompare, onTotal }: {
    tab: Tab; title: string; n: number; part: Part | undefined; org: string; member: boolean; production: string; query: string; shown: boolean; more: string;
    picked: string; onCompare: (c: Compare) => void; onTotal: (k: Tab, n: number) => void;
}) {
    const words = w();
    const list = useRows(org, tab, part?.rows ?? NO_ROWS, tab !== 'approved', production, visible);
    useEffect(() => { putTasks(org, tab, list.rows); }, [org, tab, list.rows]);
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
        <section className={cx('dk-section', 'is-tab', `is-${tab}`, picked && list.rows.some((r) => r.id === picked) && 'has-picked')} hidden={!visible}
            id={`sec-${tab}`} role="tabpanel" aria-labelledby={`tab-${tab}`} aria-label={title} data-picked={picked || undefined}>
            {list.arrived > 0 && <p className="wk-qnote" role="status">{t('page.org-work.newInThisTab', { n: list.arrived })} <button type="button" className="wk-live-reload" onClick={list.refresh}>{t('common.refresh')}</button></p>}
            {!part && <p className="dk-empty">…</p>}
            {part?.failed && <p className="dk-empty">{words.loadFailed} <button type="button" className="dk-link" onClick={() => void go(more)}>{words.refresh}</button></p>}
            {part && !part.failed && !shown.length && (
                <p className="dk-empty">{words.sectionEmpty}
                    {tab === 'todo' && <> <button type="button" className="dk-link" onClick={() => void call('studio.open', 'practice').catch(showError)}>{words.practiceLink}</button></>}
                </p>
            )}
            {shown.length > 0 && (
                <ul className="wk-list is-compact">
                    {shown.map((r) => (
                        <Row key={r.id} r={r} org={org} tab={tab} member={member} hidden={false} strip={list.strips[r.id]} gone={Boolean(list.gone[r.id])}
                            note={list.notes[r.id]} chip={list.chips[r.id]} onCompare={onCompare} onDownload={onDownload} onRefresh={onRefresh} />
                    ))}
                </ul>
            )}
            {part?.paged && part.paged.pages > 1 && (
                <p className="dk-more"><button type="button" className="dk-link" onClick={() => openOutside(more)}>{words.loadMore}</button></p>
            )}
        </section>
    );
}

/** The row of a task is on screen: its own main button is in view, so the panel does not draw a second one */
function useRowInView(id: string, loaded: unknown) {
    const [seen, setSeen] = useState(false);
    // biome-ignore lint/correctness/useExhaustiveDependencies: loaded is the trigger (the row may appear after its section loads)
    useEffect(() => {
        setSeen(false);
        const el = id ? document.getElementById(`task-${id}`) : null;
        if (!el) return undefined;
        const io = new IntersectionObserver(([e]) => setSeen(Boolean(e?.isIntersecting)));
        io.observe(el);
        return () => io.disconnect();
    }, [id, loaded]);
    return seen;
}

/**
 * The task picked, on the right: its state, the reviewer's note with the marked frames, pay, deadlines, where it belongs, its
 * file and last upload (RowFacts), the video, the history, ask about it. The main button only when its row is not in view.
 */
function Detail({ org, id, v, onPreview, onClose }: { org: string; id: string; v: string; onPreview: (r: RowData, at?: number) => void; onClose: () => void }) {
    const words = w();
    const [r, setR] = useState<RowData | null>(null);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        setR(null);
        setFailed(false);
        if (!id) return undefined;
        let gone = false;
        void getJson<RowData>(`/${org}/work/tasks/${encodeURIComponent(id)}/row`, { cache: 'no-store' })
            .then((x) => {
                if (gone) return;
                setR(x);
                // the size before downloading: the row's can be 0, the main process asks the site's download answer then
                if (!x.size) void call<{ size: number | null }>('work.size', id).then((z) => { if (!gone && z?.size) setR((y) => (y ? { ...y, size: z.size as number } : y)); }, () => {});
            }, () => { if (!gone) setFailed(true); });
        return () => { gone = true; };
    }, [org, id]);
    const inView = useRowInView(id, r);
    if (!id) return <aside className="dk-split-detail is-empty"><p className="dk-empty">{words.pickTask}</p></aside>;
    const base = `/${org}/work/tasks/${encodeURIComponent(id)}`;
    const own = r?.claim === 'mine' && !r.trialOf;
    return (
        <aside className="dk-split-detail" aria-label={words.taskDetail}>
            <div className="dk-detail-head">
                <h2>{r ? `${r.code} · ${r.name}` : id}</h2>
                <button type="button" className="btn btn-quiet btn-icon" aria-label={words.close} onClick={onClose}><Ic name="x" /></button>
            </div>
            {failed && <p className="dk-empty">{words.loadFailed}</p>}
            {r && (
                <SeekContext.Provider value={(at) => onPreview(r, at)}>
                    <p className="dk-detail-meta">
                        <span className={cx('dk-chip', `is-${r.state}`)}>{words.states[r.state] || r.state}</span>
                        {r.dueMs > 0 && <span className={cx('dk-due', r.dueMs < Date.now() && (r.state === 'todo' || r.state === 'fix') && 'is-late')}>{words.due} {fmtTime(r.dueMs)}</span>}
                        <OnThisPc taskId={r.id} />
                    </p>
                    <div className="dk-actions">
                        {!inView && (own ? <NextStep r={r} /> : (r.sub || r.state === 'fix') && <StudioButton org={org} taskId={r.id} code={r.code} mode={r.sub && r.state !== 'fix' ? 'review' : 'fix'} primary />)}
                        <button type="button" className="btn" onClick={() => void askAboutShot(r.id)}><Ic name="chat" />{words.askAbout}</button>
                    </div>
                    <RowFacts r={r} org={org} />
                    {r.video && (
                        // biome-ignore lint/a11y/useMediaCaption: a shot's source clip has no words
                        <video className="dk-detail-video" controls preload="metadata" src={`${base}/preview?v=${encodeURIComponent(v)}`} />
                    )}
                    {r.history && <ShotHistory h={r.history} />}
                </SeekContext.Provider>
            )}
        </aside>
    );
}

/**
 * After sign-in (studio.matchTasks, asked once per Tasks visit): shots made offline in Studio whose names match tasks of mine,
 * to link to them (studio.link; nothing uploads by itself), and linked shots that passed their check but are not uploaded,
 * to upload now or not (studio.askedUpload: not asked again for that ZIP)
 */
type Match = { link: { package: string; taskId: string; code: string; state: string }[]; ask: { package: string; taskId: string; code: string; zip: string }[] };
function LinkOffline({ org }: { org: string }) {
    const words = w();
    const [m, setM] = useState<Match | null>(null);
    useEffect(() => { void call<Match>('studio.matchTasks').then(setM, () => {}); }, [org]);
    if (!m || (!m.link.length && !m.ask.length)) return null;
    const link = async () => {
        let n = 0;
        for (const x of m.link) { try { await call('studio.link', x.package, x.taskId, x.code); n += 1; } catch (e) { showError(e); } }
        if (n) toast(words.linked(n));
        setM((was) => was && { ...was, link: [] });
    };
    const answer = async (x: Match['ask'][number], up: boolean) => {
        try {
            await call('studio.askedUpload', x.package);
            if (up) await call('work.fromStudio', x.taskId, x.package);
        } catch (e) { showError(e); }
        setM((was) => was && { ...was, ask: was.ask.filter((y) => y.package !== x.package) });
    };
    return (
        <>
            {m.link.length > 0 && (
                <div className="dk-banner is-info" role="status">
                    <span>{words.linkOffline(m.link.length)} <small>{m.link.map((x) => `${x.package} → ${x.code}`).join(', ')}</small></span>
                    <button type="button" className="btn btn-primary" onClick={() => void link()}>{words.linkOfflineBtn}</button>
                    <button type="button" className="btn" onClick={() => setM((was) => was && { ...was, link: [] })}>{words.later}</button>
                </div>
            )}
            {m.ask.map((x) => (
                <div key={x.package} className="dk-banner is-info" role="status">
                    <span>{words.askUpload(x.code || x.package)}</span>
                    <button type="button" className="btn btn-primary" onClick={() => void answer(x, true)}>{words.uploadPassedZip}</button>
                    <button type="button" className="btn" onClick={() => void answer(x, false)}>{words.notNow}</button>
                </div>
            ))}
        </>
    );
}
