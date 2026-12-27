// Review (team leaders, reviewers, admins): the uploads waiting for review from the site's review desks (review.list), one row
// per shot. "Review" opens it inside the app (ShotReview.tsx), and so do a click on the row and Enter; everything else is in the
// row's ⋯ menu. A general task has no shot and no video: it is reviewed on the website.
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { usePoll, useConnected, useLiveSoon } from '../../shared/lib/live';
import { fmtAgo } from '../../shared/lib/format';
import { go, openOutside } from '../../app/router';
import { EmptyState, Loading } from '../../shared/ui/ScreenState';
import { Shell } from '../shell/Shell';
import { cx, Ic } from '../../shared/ui/bits';
import { tabKeys } from '../../shared/ui/tabKeys';
import { loadReview, useReviewList, type ReviewItem, type ReviewStatus } from './review';
import { shotAt, shotHref, waitsForMe } from './rules';
import { ShotReview } from './ShotReview';
import { useUploadMenu } from './UploadMenu';
import { w } from '../../shared/i18n/words';

const TABS: ReviewStatus[] = ['pending', 'approved', 'rejected', 'all'];
/** the shot opened last: its row has the keyboard again when the list comes back */
let last = '';

/** The list, or the shot the address names (router.ts draws this page anew for every address) */
export function ReviewPage() {
    const [shot] = useState(() => shotAt(location.search));
    useEffect(() => { if (shot) last = shot.taskId; }, [shot]);
    return <Shell>{shot ? <ShotReview {...shot} /> : <List />}</Shell>;
}

function List() {
    const t = w();
    const s = useReviewList();
    const up = useConnected();
    const rows = useRef<HTMLTableSectionElement>(null);
    useEffect(() => {
        void loadReview();
        rows.current?.querySelector<HTMLElement>(`[data-shot="${CSS.escape(last)}"]`)?.focus();
        last = '';
    }, []);
    usePoll(() => loadReview(), up ? 60_000 : 30_000);
    useLiveSoon('review', () => loadReview());
    return (
        <main id="main" className="dk-main dk-review">
            <header className="dk-head">
                <div>
                    <h1>{t.reviewRail}</h1>
                    <p className="dk-note">{t.reviewLead}</p>
                </div>
                <div className="dk-actions">
                    <button type="button" className="btn" onClick={() => void loadReview()}><Ic name="refresh" />{t.refresh}</button>
                </div>
            </header>
            <div className="dk-task-tabs" role="tablist" aria-label={t.reviewRail} onKeyDown={tabKeys}>
                {TABS.map((x) => (
                    <button key={x} type="button" role="tab" aria-selected={s.status === x} tabIndex={s.status === x ? 0 : -1}
                        className={cx('wk-tab', s.status === x && 'is-active')} onClick={() => void loadReview(x)}>
                        {t.reviewTabs[x]}
                    </button>
                ))}
            </div>
            {s.allowed === false && <p className="dk-empty">{t.reviewNotAllowed}</p>}
            {s.error && <p className="dk-banner" role="alert">{t.loadFailed} {s.error}</p>}
            {s.allowed === null && !s.error && <Loading />}
            {s.allowed && !s.error && !s.items.length && <EmptyState icon="eye">{s.status === 'pending' ? t.reviewEmpty : t.rvNone}</EmptyState>}
            {s.items.length > 0 && (
                <table className="dk-shots dk-team-table rv-list">
                    <thead><tr>{t.reviewCols.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>
                    <tbody ref={rows}>{s.items.map((x) => <Row key={x.taskId} x={x} />)}</tbody>
                </table>
            )}
            {s.more > 0 && <p className="dk-muted rv-note">{t.rvMore(s.more)}</p>}
        </main>
    );
}

/** The row's own controls: a click on one of them is not a click on the row */
const onControl = (e: MouseEvent) => (e.target as Element).closest('button, a, [role="menu"]');

function Row({ x }: { x: ReviewItem }) {
    const t = w();
    // a fix is handed in at the team's desk only, for a shot that waits there or was returned
    const { busy, menu } = useUploadMenu(x, { file: x.file, fix: x.desk === 'team' && ['pending', 'rejected'].includes(x.state) });
    const open = () => void go(shotHref(x));
    const mine = waitsForMe(x);
    const row = x.general ? {} : {
        tabIndex: 0,
        // (words picked with the mouse, to copy them, are not a click either)
        onClick: (e: MouseEvent) => { if (!onControl(e) && getSelection()?.type !== 'Range') open(); },
        onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Enter' && e.target === e.currentTarget) open(); }
    };
    return (
        <tr data-shot={x.taskId} className={cx(!x.general && 'is-open-here')} {...row}>
            <td>
                <b>{x.code || x.name || x.taskId}</b>
                {x.desk === 'team' && <span className="dk-muted rv-line">{t.reviewDesk.team}</span>}
                {x.general && <span className="dk-muted rv-line">{t.rvGeneral}</span>}
            </td>
            <td>{x.project}</td>
            <td>{x.worker}</td>
            <td>{x.revision ? `v${x.revision}` : ''}{x.at ? <span className="dk-muted"> · {fmtAgo(x.at)}</span> : null}</td>
            <td>
                <div className="rv-chips">
                    <span className={cx('dk-chip', `is-${x.state}`)}>{t.reviewTabs[x.state] || x.state}</span>
                    {x.appeal && <span className="dk-chip is-warn">{t.rvSecondCheck}</span>}
                </div>
                {x.waitsOther && <span className="dk-muted rv-line">{t.rvWaitsOther}</span>}
                {x.busyBy && <span className="dk-muted rv-line">{t.busyBy(x.busyBy)}</span>}
                {busy && <span className="dk-muted rv-line" role="status">{busy}</span>}
            </td>
            <td className="dk-row-actions"><div>
                {x.general
                    ? <button type="button" className={cx('btn', mine && 'btn-primary')} onClick={() => openOutside(x.website)}><Ic name="link" />{t.rvWebsite}</button>
                    : <><button type="button" className={cx('btn', mine && 'btn-primary')} onClick={open}>{mine ? t.rvReview : t.rvView}</button>{menu}</>}
            </div></td>
        </tr>
    );
}
