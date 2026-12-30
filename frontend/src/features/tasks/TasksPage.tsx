// Tasks: a work group's shots in four sections, one under the other: Returned (first, red), To do, Uploaded (waiting for
// review) and Approved; the task picked shows on the right (the reviewer's note, pay, deadlines, files, the video, the history,
// ask about it). The site's page answers for one tab (/g/work, /g/work/fix …). Fetch the other tabs as needed.
// Each row is one line (Row.tsx): code, name, state, due time, ONE main button (features/studio/StudioButtons.tsx NextStep:
// Take → Download → Fix → Upload → waiting → Approved; someone else's upload: Review) and a ⋯ menu for the rare actions
// (RowMenu.tsx); every list keeps itself fresh the site's way (useRows: changes, uploads, moves between tabs). Rare actions for
// the whole list (download all my to-do tasks) are in the ⋯ at the top. The panel on the right is TaskDetail.tsx; offline shots
// matching my tasks are offered by LinkOffline.tsx.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { call } from '../../shared/lib/bridge';
import { post } from '../../shared/lib/api';
import { fmtBytes, fmtClock } from '../../shared/lib/format';
import { useEvent, useMedia, useMounted, useShared, useStable } from '../../shared/lib/hooks';
import { useAllMoving } from '../../shared/lib/moving';
import { path } from '../../shared/lib/path';
import { t } from '../../shared/i18n/i18n';
import { go, reload as reloadPage } from '../../app/router';
import type { Paged } from '../../shared/lib/types';
import { Badge, cx, Flash, Ic } from '../../shared/ui/bits';
import { confirm, toast } from '../../shared/ui/overlay';
import { Shell } from '../shell/Shell';
import { OverlayDialog, type Compare } from './Overlay';
import type { Head } from './parts';
import { leftOut, type Left } from './rowText';
import type { RowData } from './rowTypes';
import { tabRequests, type TaskTab as Tab } from './tabRequests';
import { PreviewDialog, type Preview } from './PreviewDialog';
import { canSend, sendFromStudio } from '../studio/handIn';
import { MyClocks } from './Clocks';
import { showError } from '../studio/StudioButtons';
import { shotOfTask, useStudio } from '../studio/studio';
import { tasksDot, type TaskHit } from './taskIndex';
import { detailsAt, firstTab, returnedToMe } from './firstTab';
import { Detail } from './TaskDetail';
import { LinkOffline } from './LinkOffline';
import { Menu } from '../../shared/ui/Menu';
import { groupOf, usePlaces } from '../shell/places';
import { PlaceTabs } from '../work/PlaceTabs';
import { tabKeys } from '../../shared/ui/tabKeys';
import { w } from '../../shared/i18n/words';
import { type Part, loadTab } from './taskLists';
import { Section } from './TaskSection';

type Props = Head & {
    deskSearch?: TaskHit[];
    tab: Tab; mineOnly: boolean; production: string; member: boolean; rows: RowData[]; paged: Paged;
    qUnread: number; message: string; errorMsg: string; v: string;
    uploaded: { code: string; team: boolean } | null;
};

/** final: approved ones the client has accepted; its tab is there once there are any */
const ORDER: Tab[] = ['fix', 'todo', 'review', 'approved', 'final'];
/** The other tabs are asked for again with a new page (a form's answer) at most this often; Refresh always asks */
const OTHERS_AGAIN = 30_000;
/** Download all into Studio: at most this many at a time */
const FETCH_MAX = 50;
/** Too narrow for the details beside the list (css/desk.css: the same width): they open under the task's row */
const NARROW = '(max-width: 1100px)';

export default function Tasks(props: Props) {
    const { org, tab } = props;
    const s = useShared();
    const words = w();
    const [parts, setParts] = useState<Partial<Record<Tab, Part>>>({});
    const [q, setQ] = useState('');
    // the task shown on the right: picked in a list, named in the address (?open=, #task-…), or the one Studio just closed on
    const [picked, setPicked] = useState(() => new URLSearchParams(location.search).get('open') || (location.hash.startsWith('#task-') ? decodeURIComponent(location.hash.slice(6)) : ''));
    /** One named from elsewhere, until a list has it: that list comes to the front then (a tab or a task pressed meanwhile stays) */
    const named = useRef(picked);
    // like the site's page: one tab shown at a time (firstTab.ts says which first); the others stay loaded and live
    const returned = props.tabs.find((x) => x.key === 'fix')?.n ?? 0;
    const [view, setView] = useState<Tab>(() => firstTab(props.tab, returned));
    /** Nobody pressed a tab yet */
    const unasked = useRef(true);
    const show = (k: Tab) => { unasked.current = false; named.current = ''; setView(k); };
    /** Pressed: the details of a task another tab has do not stay beside this one's list */
    const press = (k: Tab) => { show(k); if (!narrow && k !== view && picked && has[k] !== picked) setPicked(''); };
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
        // (a task named from elsewhere may be in one of those)
        const timer = setTimeout(batch.warmHistory, named.current ? 400 : 3000);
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

    // Returned came first, and none of it is for this person
    const fixRows = tab === 'fix' ? props.rows : parts.fix?.failed ? undefined : parts.fix?.rows;
    const forMe = useRef(false);
    if (fixRows) forMe.current = returnedToMe(fixRows); // (kept while the list is fetched again)
    useEffect(() => {
        if (!fixRows || !unasked.current) return;
        unasked.current = false;
        setView((v) => (v === 'fix' ? firstTab(tab, 1, fixRows) : v));
    }, [fixRows, tab]);
    useEffect(() => { tasksDot.set(false); }, []);
    const narrow = useMedia(NARROW);
    // under its row the details close again with a second press
    const onPick = useStable((id: string) => setPicked((was) => (narrow && was === id ? '' : id)));
    // the tabs whose list has the picked task (its details then go under that row): its id
    const [has, setHas] = useState<Partial<Record<Tab, string>>>({});
    const onHas = useCallback((k: Tab, id: string) => setHas((x) => ((x[k] || '') === id ? x : { ...x, [k]: id })), []);
    const [closedOn, setClosedOn] = useState(0);
    useEvent('m3d:studio-closed', (e) => { const id = e.detail?.taskId; if (id) { named.current = id; setPicked(id); setClosedOn((n) => n + 1); } });
    // biome-ignore lint/correctness/useExhaustiveDependencies: Studio closed on the task that is picked already (closedOn) brings it to the front too (trigger)
    useEffect(() => {
        const at = named.current && named.current === picked && ORDER.find((k) => has[k] === picked);
        if (!at) return;
        show(at);
        requestAnimationFrame(() => document.getElementById(`task-${picked}`)?.scrollIntoView({ block: 'center' }));
    }, [picked, has, closedOn]);
    const pick = (e: React.MouseEvent) => {
        const el = e.target as Element;
        // a task's main button while another one's details are shown: the details follow the task worked on
        const by = el.closest('.dk-next')?.closest('li[data-task]') as HTMLElement | null | undefined;
        if (by?.dataset.task && picked && picked !== by.dataset.task) { setPicked(by.dataset.task); return; }
        if (el.closest('a, button, input, select, textarea, summary, label, form, dialog, details.wk-tech')) return;
        const li = el.closest('li[data-task]') as HTMLElement | null;
        if (li?.dataset.task) onPick(li.dataset.task);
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
            const href = [g.href, ...g.items.map((it) => it.href)].find(groupOf)?.split('?')[0];
            if (href && !out.some((x) => x.href === href)) out.push({ href, name: g.name });
        }
        return out;
    }, [s.nav]);
    // (with general projects too, they are tabs above the title)
    const { projects } = usePlaces();
    const here = path`/${org.id}/work`;
    const query = q.trim().toLowerCase();
    const count = (k: Tab) => props.tabs.find((x) => x.key === k)?.n ?? 0;
    const label: Record<Tab, string> = { todo: t('desk.tasks.sectionTodo'), fix: t('desk.tasks.sectionFix'), review: t('desk.tasks.sectionUploaded'), approved: t('desk.tasks.sectionDone'), final: t('desk.tasks.sectionFinal') };
    const tabs = ORDER.filter((k) => k !== 'final' || live.final || count('final') || view === 'final');
    // Download all my to-do tasks into Studio (the main process takes them two at a time): in the list's ⋯ menu
    const { list: inStudio } = useStudio();
    const todoRows = (tab === 'todo' ? props.rows : parts.todo?.rows) ?? [];
    // the projects in the lists, each with its guide (features/guide)
    const guides = [...new Map([props.rows, ...Object.values(parts).map((p) => p?.rows ?? [])].flat().filter((r) => r.productionId).map((r) => [r.productionId, r.production || r.productionId]))].slice(0, 8);
    const mineToFetch = todoRows.filter((r) => r.claim === 'mine' && !r.trialOf && !shotOfTask(inStudio, r.id));
    const [fetching, setFetching] = useState(false);
    const fetchAll = async () => {
        const some = mineToFetch.slice(0, FETCH_MAX);
        // asked first: a downloaded task's clock runs, and it can be a lot of data
        const size = some.every((r) => r.size > 0) ? some.reduce((n, r) => n + r.size, 0) : 0;
        const clocks = some.filter((r) => r.clockWaits).length;
        const ask = [t('desk.tasks.fetchAllAsk', { n: some.length }), size && t('desk.tasks.fetchAllSize', { size: fmtBytes(size) }), clocks && t('desk.tasks.fetchAllClock', { n: clocks })];
        if (!(await confirm(ask.filter(Boolean).join(' '), { ok: words.toStudio }))) return;
        setFetching(true);
        try {
            const out = await call<{ failed?: Left[] } | null>('work.toStudioAll', some.map((r) => ({ taskId: r.id, name: `${(r.pkg || r.id).replace(/\.zip$/i, '')}.zip`, code: r.code })));
            // more than one round: say how many of them went, so the rest is not thought to be on its way
            const failed = out?.failed ?? [];
            const n = some.length - failed.length;
            if (n) toast(some.length < mineToFetch.length ? t('desk.tasks.fetchAllSome', { n, total: mineToFetch.length, max: FETCH_MAX }) : t('desk.tasks.fetchAllStarted', { n }));
            if (failed.length) toast.error(t('desk.tasks.fetchAllSkipped', { n: failed.length, why: leftOut(failed) }));
        } catch (e) { showError(e); } finally { setFetching(false); }
    };

    // tasks whose upload runs now (from any screen): not offered again until it ends
    const moving = useAllMoving();
    // another work group (the selector): the picked task and the other tabs were the old group's
    const shownOrg = useRef(org.id);
    useEffect(() => {
        if (shownOrg.current === org.id) return;
        shownOrg.current = org.id;
        setPicked('');
        setParts({});
    }, [org.id]);

    // Upload all finished: my tasks whose ZIP passed the check in Studio and the site does not have (never a returned task's old copy)
    const ready = [...new Map([...(tab === 'todo' ? props.rows : parts.todo?.rows) ?? [], ...(tab === 'fix' ? props.rows : parts.fix?.rows) ?? []].map((r) => [r.id, r])).values()]
        .map((r) => ({ r, shot: r.claim === 'mine' && !r.trialOf ? shotOfTask(inStudio, r.id) : null }))
        .filter((x) => canSend(x.shot, x.r) && !moving[x.r.id]?.up);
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
                if (await sendFromStudio(r.id, shot!.package)) n += 1;
            } catch (e) { showError(e); }
        }
        if (stopSending.current) toast(t('desk.tasks.sendingStopped', { done: n, n: list.length }));
        else if (n) toast(t('desk.tasks.uploadAllStarted', { n }));
        if (mounted()) setSending(null);
    };

    const detail = <Detail org={org.id} id={picked} v={props.v} list={props.rows} onPreview={onPreview} onClose={() => setPicked('')} />;
    const place = detailsAt({ narrow, picked, named: named.current, view, has });

    return (
        <Shell>
            <main id="main" className="dk-main dk-tasks">
                <PlaceTabs here={org.id} />
                <header className="dk-head">
                    <div>
                        <h1>{words.tasks} · {org.name}</h1>
                        <p className="dk-note">{props.summary.approved} / {props.summary.total} {t('common.approved')}</p>
                    </div>
                    <div className="dk-actions">
                        {groups.length > 1 && !projects.length && (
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
                        <button type="button" className="btn" onClick={() => { reload((n) => n + 1); void go(location.pathname + location.search, { keep: true }); }}><Ic name="refresh" />{words.refresh}</button>
                        {sending ? (
                            <>
                                <span className="dk-note" role="status">{t('desk.tasks.sending', { done: sending.at, n: sending.n })}</span>
                                <button type="button" className="btn" onClick={() => { stopSending.current = true; }}>{t('desk.tasks.stopSending')}</button>
                            </>
                        ) : ready.length > 0 && (
                            <button type="button" className="btn btn-primary" title={t('desk.tasks.uploadAllTitle')} onClick={() => void sendAll()}><Ic name="upload" />{t('desk.tasks.uploadAllN', { n: ready.length })}</button>
                        )}
                        <Menu label="⋯" title={t('desk.tasks.listMore')} align="right" items={[
                            { label: mineToFetch.length ? t('desk.tasks.fetchAll', { n: mineToFetch.length }) : t('desk.tasks.fetchAllNone'), icon: 'download', disabled: fetching || !mineToFetch.length, onClick: () => void fetchAll() },
                            ...guides.map(([id, name]) => ({ label: t('desk.tasks.guideOf', { name }), icon: 'file', onClick: () => void go(`/documents?production=${encodeURIComponent(id)}`) }))
                        ]} />
                    </div>
                </header>
                <Flash ok={props.uploaded ? t(props.uploaded.team ? 'page.org-work.uploadedTeam' : 'page.org-work.uploadedSite', { code: props.uploaded.code }) : props.message} err={props.errorMsg} />
                {props.uploaded && <details className="wk-tech"><summary>{t('page.org-work.technicalDetails')}</summary><p>{props.message}</p></details>}
                {props.qUnread > 0 && (
                    <p className="wk-qnote" role="status">{props.qUnread === 1 ? t('page.org-work.theDispatcherRepliedToYour') : t('page.org-work.theDispatcherRepliedToOf', { n: props.qUnread })}{' '}
                        <a href={path`/${org.id}/work/questions`}>{t('page.org-work.readTheReply')}</a></p>
                )}
                <LinkOffline org={org.id} />
                <MyClocks org={org.id} todo={todoRows} openFixes={() => show('fix')} openTodo={() => show('todo')} />
                {/* the tab list takes the arrow keys, Home and End (one tab in the Tab order) */}
                <nav className="wk-tabs dk-task-tabs" role="tablist" aria-label={t('workbench.parts.taskStatus')} onKeyDown={tabKeys}>
                    {tabs.map((k) => {
                        const n = live[k] ?? count(k);
                        return (
                            <button key={k} type="button" role="tab" id={`tab-${k}`} aria-selected={view === k} aria-controls={`sec-${k}`} tabIndex={view === k ? 0 : -1}
                                className={cx('wk-tab', view === k && 'is-active', k === 'fix' && n > 0 && forMe.current && 'is-alert')} onClick={() => press(k)}>
                                {label[k]} {k === 'fix' && forMe.current ? <Badge n={n} /> : <span className="wk-count">{n}</span>}
                            </button>
                        );
                    })}
                </nav>
                <div className="dk-split">
                    {place === 'top' && detail}
                    {/* biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: each row's name is its button for the keyboard (Row onPick); a click anywhere on a row also shows it on the right */}
                    <div className="dk-split-list" onClick={pick}>
                        {tabs.map((k) => {
                            const part: Part | undefined = k === tab ? { rows: props.rows, paged: props.paged, failed: false, deskSearch: props.deskSearch } : parts[k];
                            return (
                                <Section key={k} tab={k} title={label[k]} n={count(k)} part={part} org={org.id} member={props.member} production={props.production}
                                    query={query} shown={view === k} more={hrefOf(k)} picked={picked} onPick={onPick} onHas={onHas} detail={place === 'row' && view === k ? detail : null} onCompare={onCompare} onTotal={onTotal} onRenew={renew} />
                            );
                        })}
                    </div>
                    {place === 'side' && detail}
                </div>
                {preview && <PreviewDialog p={preview} onClose={() => setPreview(null)} />}
                {compare && <OverlayDialog c={compare} onClose={() => setCompare(null)} />}
            </main>
        </Shell>
    );
}
