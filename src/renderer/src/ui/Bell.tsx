import { useEffect, useRef, useState } from 'react';
import { getJson, postJson } from '../core/api';
import { fmtAgo, fmtMinute, fmtTimeFull } from '../core/format';
import { useEvent, useShared } from '../core/hooks';
import { t } from '../core/i18n';
import { createStore, useStore } from '../core/store';
import { useConnected, useLive, usePoll, useReconnect } from '../core/live';
import { cx, Ic } from './bits';

/**
 * The bell in the top bar: notices about shots and projects (GET /notices/api), in pages, by kind, each marked read on its own.
 * One list for the tab (the bell is drawn again with every page).
 */
type NoticeItem = {
    id: string; at: string; kind: string; text: string; what: string; code: string; note: string; url: string;
    projectId: string; projectTitle: string; read: boolean;
};
const FILTERS: Record<string, string> = {
    all: '',
    submitted: 'submitted',
    released: 'released,abandoned,final-abandoned,claim-expired,fix-expired,voided,deleted',
    reviews: 'review,team-review,appealed,upload-refused,sample-passed,sample-failed',
    client: 'client-approved,client-changes,client-return,delivered'
};
const FILTER_KEYS = ['all', 'submitted', 'released', 'reviews', 'client'] as const;
type Bell = { items: NoticeItem[]; unread: number; hasMore: boolean; filter: string; loading: boolean; ready: boolean; failed: boolean; at: number };
const store = createStore<Bell>({ items: [], unread: 0, hasMore: false, filter: 'all', loading: false, ready: false, failed: false, at: 0 });
const bell = store.get;
const put = store.patch;
const useBell = () => useStore(store);

type Answer = { items: NoticeItem[]; unread: number; hasMore: boolean };
let turn = 0;
/**
 * more: the next page after what is shown; refresh: the newest page merged into what is shown
 * (background news: keeps the pages already loaded and leaves a pending "more" alone); otherwise the newest page again
 */
async function loadBell(how: 'more' | 'refresh' | 'first' = 'first') {
    const mine = how === 'first' ? (turn += 1) : turn;
    const kind = FILTERS[bell().filter] || '';
    const before = how === 'more' && bell().items.length ? bell().items[bell().items.length - 1].id : '';
    if (how !== 'refresh') put({ loading: true, failed: false });
    try {
        const d = await getJson<Answer>(`/notices/api?limit=30${kind ? `&kind=${kind}` : ''}${before ? `&before=${before}` : ''}`, { cache: 'no-store' });
        if (mine !== turn) return;
        if (how === 'refresh') {
            const fresh = new Set(d.items.map((n) => n.id));
            const tail = bell().items.filter((n) => !fresh.has(n.id));
            // with older pages loaded, whether more exist is still what the last of them said
            put({ items: [...d.items, ...tail], unread: d.unread, hasMore: tail.length ? bell().hasMore : d.hasMore, ready: true, failed: false, at: Date.now() });
            return;
        }
        put({ items: how === 'more' ? [...bell().items, ...d.items.filter((n) => !bell().items.some((x) => x.id === n.id))] : d.items, unread: d.unread, hasMore: d.hasMore, loading: false, ready: true, at: Date.now() });
    } catch {
        if (mine !== turn) return;
        if (how !== 'refresh') put({ loading: false, failed: true });
        else if (!bell().ready) put({ failed: true });
    }
}
function setBellFilter(filter: string) {
    if (filter === bell().filter) return;
    put({ filter, items: [], hasMore: false, ready: false });
    void loadBell();
}
async function readNotices(ids: string[] | 'all') {
    const all = ids === 'all';
    put({ items: bell().items.map((n) => (all || ids.includes(n.id) ? { ...n, read: true } : n)), unread: all ? 0 : Math.max(0, bell().unread - bell().items.filter((n) => !n.read && ids.includes(n.id)).length) });
    try {
        const d = await postJson<{ unread: number }>('/notices/api/read', all ? { all: true } : { ids });
        put({ unread: d.unread });
    } catch { /* shown read here; the next load says the truth */ }
}

/**
 * Opening the panel is reading it: the count goes to 0 and the server marks every notice read. The dots stay on the ones that
 * were new until the panel closes (shownRead), so the person can still see which they are.
 */
async function seeAll() {
    if (!bell().unread) return;
    put({ unread: 0 });
    try {
        const d = await postJson<{ unread: number }>('/notices/api/read', { all: true });
        put({ unread: d.unread });
    } catch { /* the next load says the truth */ }
}
function shownRead() {
    if (bell().items.some((n) => !n.read)) put({ items: bell().items.map((n) => (n.read ? n : { ...n, read: true })) });
}

let soon: ReturnType<typeof setTimeout> | undefined;
/**
 * Keeps the list current: news over the live connection. Asked for every 30 s while the connection is down (was every
 * minute), and once when it is back; every 2 minutes while it is up, only as a safety net for a half-open socket that
 * still reads as connected (was never)
 */
export function useBellLive(on: boolean) {
    const connected = useConnected();
    useEffect(() => { if (on && Date.now() - bell().at > 30000) void loadBell(); }, [on]);
    usePoll(() => loadBell('refresh'), on ? (connected ? 120_000 : 30_000) : null);
    useReconnect(() => { if (on) void loadBell('refresh'); });
    useLive('notice', () => {
        if (!on) return;
        clearTimeout(soon);
        soon = setTimeout(() => void loadBell('refresh'), 300);
    });
}

const groupsOf = (items: NoticeItem[]) => {
    const map = new Map<string, { key: string; title: string; items: NoticeItem[] }>();
    for (const n of items) {
        const key = n.projectId || '-';
        if (!map.has(key)) map.set(key, { key, title: n.projectTitle || t('ui.Bell.otherNotices'), items: [] });
        map.get(key)!.items.push(n);
    }
    return [...map.values()];
};

/** The list with its filters (in the bell's panel, and on /chat/c/notices) */
export function NoticeFeed({ onGo }: { onGo?: () => void }) {
    const b = useBell();
    return (
        <div className="nt-feed">
            <div className="nt-tools">
                <div className="nt-chips" role="group" aria-label={t('ui.Bell.show')}>
                    {FILTER_KEYS.map((k) => (
                        <button key={k} type="button" className={cx('nt-chip', b.filter === k && 'is-on')} aria-pressed={b.filter === k} onClick={() => setBellFilter(k)}>{t(`ui.Bell.filter.${k}`)}</button>
                    ))}
                </div>
                <button type="button" className="nt-all" disabled={!b.unread} onClick={() => void readNotices('all')}>{t('ui.Bell.markAllRead')}</button>
            </div>
            <div className="nt-scroll">
                {b.ready && !b.items.length && <p className="nt-empty">{b.filter === 'all' ? t('ui.Bell.nothingYet') : t('ui.Bell.nothingOfThisKind')}</p>}
                {!b.ready && b.loading && <p className="nt-empty">{t('ui.Bell.loading')}</p>}
                {b.failed && <p className="nt-empty">{t('ui.Bell.couldNotLoad')} <button type="button" className="nt-link" onClick={() => void loadBell()}>{t('ui.Bell.tryAgain')}</button></p>}
                {groupsOf(b.items).map((g) => (
                    <section key={g.key} className="nt-group">
                        <h3>{g.title}</h3>
                        <ul className="nt-list">
                            {g.items.map((n) => {
                                const body = (
                                    <>
                                        <span className="nt-what">{!n.read && <i className="nt-dot" role="img" aria-label={t('ui.Bell.unread')} />}<b>{n.what}</b>{n.code && ` · ${n.code}`}</span>
                                        {n.note && <span className="nt-note">{n.note}</span>}
                                        <time dateTime={n.at} title={fmtTimeFull(n.at)}>{fmtAgo(n.at) || fmtMinute(n.at)}</time>
                                    </>
                                );
                                const click = () => { if (!n.read) void readNotices([n.id]); onGo?.(); };
                                return (
                                    <li key={n.id} className={cx(!n.read && 'is-unread')}>
                                        {n.url ? <a href={n.url} onClick={click}>{body}</a> : <button type="button" onClick={click}>{body}</button>}
                                    </li>
                                );
                            })}
                        </ul>
                    </section>
                ))}
                {b.hasMore && <button type="button" className="btn btn-small nt-more" disabled={b.loading} onClick={() => void loadBell('more')}>{b.loading ? t('ui.Bell.loading') : t('ui.Bell.loadMore')}</button>}
            </div>
            <footer className="nt-foot">
                <a className="nt-link" href="/notices" onClick={onGo}>{t('ui.Bell.announcements')}</a>
            </footer>
        </div>
    );
}

/** The bell button and its panel (a drop-down; a full-screen sheet on phones) */
export function BellButton() {
    const { me } = useShared();
    const on = Boolean(me?.active);
    useBellLive(on);
    const b = useBell();
    const [open, setOpen] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    const btn = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (!open) return;
        void loadBell().then(() => void seeAll());
        return shownRead;
    }, [open]);
    useEvent('click', (e) => { if (open && !box.current?.contains(e.target as Node)) setOpen(false); });
    useEvent('keydown', (e) => { if (e.key === 'Escape' && open) { setOpen(false); btn.current?.focus(); } });
    // /chat/c/notices (the old address) opens the bell
    useEffect(() => {
        const h = () => setOpen(true);
        window.addEventListener('m3d:bell', h);
        return () => window.removeEventListener('m3d:bell', h);
    }, []);
    if (!on) return null;
    const label = b.unread ? t('ui.Bell.titleUnread', { n: b.unread }) : t('ui.Bell.title');
    return (
        <div className="nt" ref={box}>
            <button ref={btn} type="button" className={cx('nt-btn', open && 'is-on')} title={label} aria-label={label} aria-expanded={open} aria-controls="bellPanel" onClick={() => setOpen(!open)}>
                <Ic name="bell" />
                {b.unread > 0 && <span className="acct-badge">{b.unread > 99 ? '99+' : b.unread}</span>}
            </button>
            {open && (
                <div className="nt-panel" id="bellPanel" role="dialog" aria-label={t('ui.Bell.title')}>
                    <header className="nt-head">
                        <b>{t('ui.Bell.title')}</b>
                        <button type="button" className="nt-close" aria-label={t('common.close')} onClick={() => { setOpen(false); btn.current?.focus(); }}><Ic name="x" /></button>
                    </header>
                    <NoticeFeed onGo={() => setOpen(false)} />
                </div>
            )}
        </div>
    );
}
