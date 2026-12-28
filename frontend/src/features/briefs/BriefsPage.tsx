import { reload } from '../../app/router';
import { fmtTimeFull } from '../../shared/lib/format';
import { useReconnect } from '../../shared/lib/live';
import { t } from '../../shared/i18n/i18n';
import { cx } from '../../shared/ui/bits';
import { EmptyState } from '../../shared/ui/ScreenState';
import { Shell } from '../shell/Shell';
import { briefPath, FileLinks, none, Videos, type Files, type Head } from './parts';

type Row = Head & Files & { open: boolean; unread: boolean; feedback: number; samples: number; status: 'selected' | 'sample' | 'feedback' | 'none' };

function MyState({ status }: { status: Row['status'] }) {
    const text = { selected: t('page.briefs.selected'), sample: t('page.briefs.sampleSent'), feedback: t('page.briefs.commentSent'), none: t('page.briefs.noResponse') }[status];
    return <span className={cx('br-pill', status === 'selected' ? 'is-selected' : status === 'none' ? 'is-todo' : 'is-open')}>{text}</span>;
}
const Tile = ({ n, text }: { n: number; text: string }) => <div className="br-tile"><b>{n}</b><span>{text}</span></div>;

/** The client's briefs sent to this team leader (the site's /briefs) */
export default function BriefsPage({ rows, openCount, unreadCount }: { rows: Row[]; openCount: number; unreadCount: number }) {
    useReconnect(() => reload());
    return (
        <Shell>
            <main id="main" className="dk-main">
                <header className="dk-head">
                    <div>
                        <h1>{t('page.briefs.receivedBriefs')}</h1>
                        <p className="dk-note">{t('page.briefs.clientBriefsFromDispatchRead')}</p>
                    </div>
                </header>
                <div className="br-tiles">
                    <Tile n={openCount} text={t('page.briefs.openBriefs')} />
                    <Tile n={unreadCount} text={t('page.briefs.unread')} />
                </div>
                {!rows.length && <EmptyState icon="file">{t('page.briefs.noBriefsYetTheyAppear')}</EmptyState>}
                <div className="br-list">
                    {rows.map((r) => {
                        const base = briefPath(r.id);
                        return (
                            <article className={cx('br-card', r.unread && 'is-unread')} key={r.id}>
                                <div className="br-head">
                                    <h2 className="br-title"><a href={base}>{r.title}</a></h2>
                                    <span className={cx('br-pill', r.open ? 'is-open' : 'is-closed')}>{r.open ? t('common.open2') : t('page.briefs.closed')}</span>
                                    <MyState status={r.status} />
                                    {r.unread && <span className="br-pill is-new">{t('page.briefs.new')}</span>}
                                    <span className="br-time">{fmtTimeFull(r.publishedAt)}</span>
                                </div>
                                <p className="br-meta">
                                    <span>{t('common.client2')}{r.client || none()}</span>
                                    {r.feedbackUntil && <span>{t('page.briefs.due')}{r.feedbackUntil}</span>}
                                    <span>{t('page.briefs.myComments')} <b>{r.feedback}</b> · {t('page.briefs.mySamples')} <b>{r.samples}</b></span>
                                </p>
                                {r.docs.length + r.results.length > 0 && (
                                    <ul className="br-files br-files-list">
                                        <FileLinks base={base} kind="docs" list={r.docs} label={t('page.briefs.doc')} />
                                        <FileLinks base={base} kind="demoResults" list={r.results} label={t('common.result')} />
                                    </ul>
                                )}
                                <Videos base={base} videos={r.videos} />
                                <p className="br-actions"><a className="btn" href={base}>{t('page.briefs.openCommentUploadSample')}</a></p>
                            </article>
                        );
                    })}
                </div>
            </main>
        </Shell>
    );
}
