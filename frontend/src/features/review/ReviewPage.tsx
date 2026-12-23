// Review (team leaders, reviewers, admins): the uploads waiting for review from the site's review desks (review.list), one row
// per shot with two buttons on the right: "Review in Studio" (studio.review mode 'review': a read-only copy) and "Fix"
// (mode 'fix': editable in Studio). Deciding (approve / return) stays on the website: "Open on website".
import { useEffect } from 'react';
import { usePoll, useConnected } from '../../shared/lib/live';
import { fmtAgo } from '../../shared/lib/format';
import { openOutside } from '../../app/router';
import { EmptyState, Loading } from '../../shared/ui/ScreenState';
import { Shell } from '../shell/Shell';
import { cx, Ic } from '../../shared/ui/bits';
import { tabKeys } from '../../shared/ui/tabKeys';
import { StudioButton } from '../studio/StudioButtons';
import { loadReview, useReviewList, type ReviewStatus } from './review';
import { w } from '../../shared/i18n/words';

const TABS: ReviewStatus[] = ['pending', 'approved', 'rejected', 'all'];

export function ReviewPage() {
    const t = w();
    const s = useReviewList();
    const up = useConnected();
    useEffect(() => { void loadReview(); }, []);
    usePoll(() => loadReview(), up ? 60_000 : 30_000);
    return (
        <Shell>
            <main id="main" className="dk-main dk-review">
                <header className="dk-head">
                    <div>
                        <h1>{t.reviewRail}</h1>
                        <p className="dk-note">{t.reviewLead}</p>
                    </div>
                    <div className="dk-actions">
                        <button type="button" className="btn" onClick={() => void loadReview()}><Ic name="undo" />{t.refresh}</button>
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
                {s.allowed && !s.error && !s.items.length && <EmptyState icon="eye">{t.reviewEmpty}</EmptyState>}
                {s.items.length > 0 && (
                    <table className="dk-shots dk-team-table dk-review-table">
                        <thead><tr>{t.reviewCols.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>
                        <tbody>
                            {s.items.map((x) => (
                                <tr key={x.taskId}>
                                    <td><b>{x.code || x.name || x.taskId}</b>{x.desk === 'team' && <span className="dk-muted"> · {t.reviewDesk.team}</span>}</td>
                                    <td>{x.project}</td>
                                    <td>{x.worker}</td>
                                    <td>{x.revision ? `v${x.revision}` : ''}{x.at ? <span className="dk-muted"> · {fmtAgo(x.at)}</span> : null}</td>
                                    <td>
                                        <span className={cx('dk-chip', `is-${x.state}`)}>{t.reviewTabs[x.state] || x.state}</span>
                                        {x.busyBy && <span className="dk-muted"> · {t.busyBy(x.busyBy)}</span>}
                                    </td>
                                    <td className="dk-row-actions"><div>
                                        <button type="button" className="btn" title={t.openWebsite}
                                            onClick={() => openOutside(`${x.desk === 'team' ? '/team/review' : '/reviewer'}/tasks/${encodeURIComponent(x.taskId)}`)}>
                                            <Ic name="link" />{t.website}
                                        </button>
                                        {x.file && <StudioButton org={x.org} taskId={x.taskId} code={x.code} url={x.url} mode="review" />}
                                        {x.file && <StudioButton org={x.org} taskId={x.taskId} code={x.code} url={x.url} mode="fix" />}
                                    </div></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
            </main>
        </Shell>
    );
}
