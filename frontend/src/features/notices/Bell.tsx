import { useEffect } from 'react';
import { getJson, postJson } from '../../shared/lib/api';
import { call, on } from '../../shared/lib/bridge';
import { fmtAgo, fmtMinute, fmtTimeFull } from '../../shared/lib/format';
import { t } from '../../shared/i18n/i18n';
import { createStore, useStore } from '../../shared/lib/store';
import { useConnected, useLiveSoon, usePoll, useReconnect } from '../../shared/lib/live';
import { cx } from '../../shared/ui/bits';

/**
 * Notices about shots and projects (GET /notices/api), in pages, by kind, each marked read on its own. One list for the app:
 * the rail shows how many are unread (features/shell/Shell), /chat/c/notices the list.
 */
type NoticeItem = {
    id: string; at: string; kind: string; text: string; what: string; code: string; note: string; url: string;
    projectId: string; projectTitle: string; read: boolean;
};
/** The site's groups (its ui/Bell.tsx): every kind of notice is in one of them */
const FILTERS: Record<string, string> = {
    all: '',
    submitted: 'submitted',
    mine: 'assigned,rejected,approved,due-soon',
    released: 'released,abandoned,final-abandoned,claim-expired,fix-expired,voided,deleted',
    reviews: 'review,team-review,appealed,upload-refused,check-warning,sample-passed,sample-failed',
    client: 'client-approved,client-changes,client-return,delivered',
    other: 'document,question,project-late,pay'
};
const FILTER_KEYS = ['all', 'mine', 'submitted', 'released', 'reviews', 'client', 'other'] as const;
type Bell = { items: NoticeItem[]; unread: number; hasMore: boolean; filter: string; loading: boolean; ready: boolean; failed: boolean; at: number };
const EMPTY: Bell = { items: [], unread: 0, hasMore: false, filter: 'all', loading: false, ready: false, failed: false, at: 0 };
const store = createStore<Bell>(EMPTY);
const bell = store.get;
const put = store.patch;
const useBell = () => useStore(store);
export const useUnreadNotices = () => useStore(store, (b) => b.unread);

type Answer = { items: NoticeItem[]; unread: number; hasMore: boolean };
let turn = 0;
/** Whose notices these are: an answer for the account before is not this one's */
let signIn = 0;
on('signed-out', () => { signIn += 1; turn += 1; put(EMPTY); });
/**
 * more: the next page after what is shown; refresh: the newest page merged into what is shown
 * (background news: keeps the pages already loaded and leaves a pending "more" alone); otherwise the newest page again
 */
async function loadBell(how: 'more' | 'refresh' | 'first' = 'first') {
    const mine = how === 'first' ? (turn += 1) : turn;
    const kind = FILTERS[bell().filter] || '';
    const before = how === 'more' && bell().items.length ? bell().items[bell().items.length - 1].id : '';
    if (how !== 'refresh') put({ loading: true, failed: false });
    const newest = `/notices/api?limit=30${kind ? `&kind=${kind}` : ''}`;
    try {
        const d = await getJson<Answer>(`${newest}${before ? `&before=${before}` : ''}`, { cache: 'no-store' });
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
        // nothing to show yet: what this PC last saw (at stays 0, so the list is asked for again when it is opened)
        if (bell().ready) return;
        const kept = await call<Answer | null>('site.kept', newest).catch(() => null);
        if (mine === turn && !bell().ready && kept?.items) put({ items: kept.items, unread: kept.unread, hasMore: false, ready: true, failed: false });
    }
}
function setBellFilter(filter: string) {
    if (filter === bell().filter) return;
    put({ filter, items: [], hasMore: false, ready: false });
    void loadBell();
}
async function readNotices(ids: string[] | 'all') {
    const mine = signIn;
    const all = ids === 'all';
    put({ items: bell().items.map((n) => (all || ids.includes(n.id) ? { ...n, read: true } : n)), unread: all ? 0 : Math.max(0, bell().unread - bell().items.filter((n) => !n.read && ids.includes(n.id)).length) });
    try {
        const d = await postJson<{ unread: number }>('/notices/api/read', all ? { all: true } : { ids });
        if (mine === signIn) put({ unread: d.unread });
    } catch { /* shown read here; the next load says the truth */ }
}

/**
 * Keeps the list and the count current (the rail runs it): news over the live connection. Asked for every 30 s while the
 * connection is down, and once when it is back; every 2 minutes while it is up, only as a safety net for a half-open socket
 * that still reads as connected
 */
export function useBellLive(active: boolean) {
    const connected = useConnected();
    useEffect(() => { if (active) void loadBell(bell().ready ? 'refresh' : 'first'); }, [active]);
    usePoll(() => loadBell('refresh'), active ? (connected ? 120_000 : 30_000) : null);
    useReconnect(() => { if (active) void loadBell('refresh'); });
    useLiveSoon('notice', () => { if (active) return loadBell('refresh'); });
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

/** The list with its filters, on /chat/c/notices */
export function NoticeFeed({ onGo }: { onGo?: () => void }) {
    const b = useBell();
    // opened: what came in the last half minute is asked for too
    useEffect(() => { if (Date.now() - bell().at > 30_000) void loadBell(bell().ready ? 'refresh' : 'first'); }, []);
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
