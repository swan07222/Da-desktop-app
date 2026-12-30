import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { useStable } from '../../shared/lib/hooks';
import { path } from '../../shared/lib/path';
import { reload as reloadPage } from '../../app/router';
import type { RowData } from './rowTypes';
import { tabRequests, type TaskTab as Tab } from './tabRequests';
import { type Part, loadTab } from './taskLists';

/** The other tabs are asked for again with a new page (a form's answer) at most this often; Refresh always asks */
const OTHERS_AGAIN = 30_000;

/**
 * The lists of the Tasks page's other tabs (the site's page answers for one, props.tab), and how many each shows now (live).
 * Bulk Studio actions need To do and Returned: those at once, the tab in front (view) first, the history a little later, one
 * at a time. order: every tab; named: a task named from elsewhere that may be in one of them
 */
export function useTabParts(props: { org: { id: string }; tab: Tab; production: string; rows: RowData[]; tabs: { key: string; n: number; href: string }[] }, view: Tab, order: Tab[], named: RefObject<string>) {
    const { org, tab } = props;
    const [parts, setParts] = useState<Partial<Record<Tab, Part>>>({});
    const [live, setLive] = useState<Partial<Record<Tab, number>>>({});
    const onTotal = useCallback((k: Tab, n: number) => setLive((x) => (x[k] === n ? x : { ...x, [k]: n })), []);
    const hrefOf = useCallback((k: Tab) => props.tabs.find((x) => x.key === k)?.href || `${path`/${org.id}`}/work${k === 'todo' ? '' : `/${k}`}`, [props.tabs, org.id]);
    const requested = useRef<ReturnType<typeof tabRequests<Part>> | null>(null);
    const othersAt = useRef(0);
    const [generation, setGeneration] = useState(0);
    /** All of them again */
    const refresh = () => setGeneration((n) => n + 1);
    const othersKey = JSON.stringify([org.id, props.production, tab, ...order.map(hrefOf)]);
    const hasRows = useStable((k: Tab) => (props.tabs.find((x) => x.key === k)?.n ?? 0) > 0);
    // biome-ignore lint/correctness/useExhaustiveDependencies: invalidate all pending requests on a new page scope or refresh
    useEffect(() => {
        othersAt.current = Date.now();
        setParts({});
        setLive({});
        const batch = tabRequests(tab, hasRows, (k) => loadTab(hrefOf(k)),
            (k, part) => setParts((x) => ({ ...x, [k]: part })));
        requested.current = batch;
        // (a task named from elsewhere may be in one of those)
        const timer = setTimeout(batch.warmHistory, named.current ? 400 : 3000);
        return () => { clearTimeout(timer); batch.dispose(); };
    }, [othersKey, generation, tab, hasRows]);
    // biome-ignore lint/correctness/useExhaustiveDependencies: also load the selected tab after invalidation
    useEffect(() => { void requested.current?.select(view); }, [view, othersKey, generation]);
    const rowsSeen = useRef(props.rows);
    // biome-ignore lint/correctness/useExhaustiveDependencies: for new rows of the page only
    useEffect(() => {
        if (rowsSeen.current === props.rows) return;
        rowsSeen.current = props.rows;
        if (Date.now() - othersAt.current >= OTHERS_AGAIN) refresh();
    }, [props.rows]);
    /** One list again, in its place: no other list is touched and nothing is shown as loading. → false when it could not be fetched */
    const scope = useRef('');
    scope.current = `${othersKey}\n${generation}`;
    const renew = useStable(async (k: Tab) => {
        if (k === tab) return reloadPage().then(() => true, () => false);
        const of = scope.current;
        const part = await loadTab(hrefOf(k));
        if (!part.failed && scope.current === of) setParts((x) => ({ ...x, [k]: part }));
        return !part.failed;
    });
    return { parts, live, onTotal, hrefOf, refresh, renew };
}
