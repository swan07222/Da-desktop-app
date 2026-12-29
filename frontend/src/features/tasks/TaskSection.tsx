// One tab's list on the Tasks screen: its rows, pages and search
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { call } from '../../shared/lib/bridge';
import { getJson, ApiError } from '../../shared/lib/api';
import { startDownload } from '../../shared/lib/downloads';
import { useMounted, useStable } from '../../shared/lib/hooks';
import { t } from '../../shared/i18n/i18n';
import { go } from '../../app/router';
import type { Paged } from '../../shared/lib/types';
import { cx } from '../../shared/ui/bits';
import { toast } from '../../shared/ui/overlay';
import { EmptyState, Loading } from '../../shared/ui/ScreenState';
import { type Compare } from './Overlay';
import { Row } from './Row';
import type { RowData } from './rowTypes';
import { useRows } from './useRows';
import { type TaskTab as Tab } from './tabRequests';
import { sayGuide, showError } from '../studio/StudioButtons';
import { putTasks } from './taskIndex';
import { w } from '../../shared/i18n/words';
import { type Part, loadTab, matches, needSignIn } from './taskLists';

const NO_ROWS: RowData[] = [];

/** A tab's address for one of its pages or for a search across the full active list. */
function pageOf(href: string, page: number | 'all') {
    const u = new URL(href, 'http://x');
    u.searchParams.set('page', String(page));
    return u.pathname + u.search;
}

/** detail: the picked task's details, to draw under its row (a narrow window); onHas: whether this list has that task */
export function Section({ tab, title, n, part, org, member, production, query, shown: visible, more, picked, detail, onPick, onHas, onCompare, onTotal, onRenew }: {
    tab: Tab; title: string; n: number; part: Part | undefined; org: string; member: boolean; production: string; query: string; shown: boolean; more: string;
    picked: string; detail: ReactNode; onPick: (id: string) => void; onHas: (k: Tab, id: string) => void; onCompare: (c: Compare) => void; onTotal: (k: Tab, n: number) => void; onRenew: (k: Tab) => Promise<boolean>;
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
    const list = useRows(org, tab, base, tab !== 'approved' && tab !== 'final' && (!paged || paged.page >= paged.pages), production, visible, () => onRenew(tab));
    // Shots that came into this list since it was loaded are fetched by themselves (a returned one is there when its tab is opened).
    // With the pointer or the keyboard on the list no row may move under a click: it is said then, with a button
    const box = useRef<HTMLElement>(null);
    // a list in pages does not know which shots came, only how many the tab has now (without those that left this list)
    const now = list.counts?.[tab];
    const came = list.arrived || (part?.paged && now !== undefined ? Math.max(0, now - part.paged.total + (base.length - list.rows.length)) : 0);
    const behind = came > 0 && Boolean(part && !part.failed);
    const paging = Boolean(extra);
    const [held, setHeld] = useState(false);
    const asked = useRef({ at: 0, came: 0 });
    useEffect(() => { if (visible) asked.current.at = 0; }, [visible]);
    useEffect(() => {
        if (!behind || (!visible && tab !== 'fix')) { setHeld(false); return; }
        let over = false;
        const look = async () => {
            // (more pages shown: they would close)
            if (paging || (visible && (box.current?.matches(':hover') || box.current?.querySelector(':focus-visible')))) { setHeld(true); return; }
            // (one that did not settle it, or found no site, is not asked again at once)
            if (Date.now() - asked.current.at < (came === asked.current.came ? 60_000 : 5000)) return;
            asked.current = { at: Date.now(), came };
            const ok = await onRenew(tab);
            if (!over) setHeld(!ok);
        };
        void look();
        const timer = setInterval(() => void look(), 1000);
        return () => { over = true; clearInterval(timer); };
    }, [behind, came, visible, tab, onRenew, paging]);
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
                const c = await getJson<{ ok: boolean; error?: string; gone?: boolean; guide?: string }>(href.replace(/\/download$/, '/can-download.json'), { cache: 'no-store' })
                    .catch((err) => (err instanceof ApiError ? { ok: false, error: '', gone: false, guide: '', ...(err.data as object | null) } : { ok: true, error: '', gone: false, guide: '' }));
                if (!c.ok) {
                    if (c.gone) list.setGone(r.id); else list.setNote(r.id, 'bad', t('page.org-work.downloadNotPossible'));
                    const why = c.error || t('page.org-work.downloadFailedTryAgain');
                    if (c.guide) sayGuide(why, c.guide); else toast.error(why);
                    return;
                }
            }
            startDownload(href, name);
            if (task && r.claim === 'none') list.setMine(r);
        } finally { downloading.current.delete(r.id); }
    });
    const onRefresh = useStable(list.refresh);
    const onReread = useStable(list.reread);
    const shown = list.rows.filter((r) => matches(r, query));
    // the live counts once the server sent them (a row that moved on leaves this count), else the page's
    const total = list.counts?.[tab] ?? Math.max(n, list.rows.length);
    useEffect(() => { onTotal(tab, total); }, [onTotal, tab, total]);
    // (the tab of those the client accepted is only there once there are any: this list says so)
    const accepted = tab === 'approved' ? list.counts?.final : undefined;
    useEffect(() => { if (accepted !== undefined) onTotal('final', accepted); }, [onTotal, accepted]);
    const has = Boolean(picked) && shown.some((r) => r.id === picked);
    useEffect(() => { onHas(tab, has ? picked : ''); }, [onHas, tab, has, picked]);
    return (
        <section className={cx('dk-section', 'is-tab', `is-${tab}`, part && !part.failed && !shown.length && 'is-empty',
            picked && list.rows.some((r) => r.id === picked) && 'has-picked')} hidden={!visible}
            id={`sec-${tab}`} ref={box} role="tabpanel" aria-labelledby={`tab-${tab}`} aria-label={title} data-picked={picked || undefined}>
            {behind && held && <p className="wk-qnote" role="status">{t('page.org-work.newInThisTab', { n: came })} <button type="button" className="wk-live-reload" onClick={list.refresh}>{t('common.refresh')}</button></p>}
            {!part && <Loading />}
            {part?.failed && <p className="dk-empty">{words.loadFailed} <button type="button" className="dk-link" onClick={() => void go(more)}>{words.refresh}</button></p>}
            {part && !part.failed && !shown.length && (
                <EmptyState icon="list">{t(query ? 'desk.tasks.noMatch' : 'desk.tasks.sectionEmpty')}
                    {!query && tab === 'todo' && <> <button type="button" className="dk-link" onClick={() => void call('studio.open', 'practice').catch(showError)}>{t('desk.tasks.practiceLink')}</button></>}
                </EmptyState>
            )}
            {shown.length > 0 && (
                <ul className="wk-list is-compact">
                    {shown.map((r) => (
                        <Fragment key={r.id}>
                            <Row r={r} org={org} tab={tab} member={member} hidden={false} strip={list.strips[r.id]} gone={Boolean(list.gone[r.id])}
                                note={list.notes[r.id]} chip={list.chips[r.id]} picked={r.id === picked} onPick={onPick}
                                onCompare={onCompare} onDownload={onDownload} onRefresh={onRefresh} onReread={onReread} />
                            {detail && r.id === picked && <li className="wk-detail-row">{detail}</li>}
                        </Fragment>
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
