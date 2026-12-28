import { useEffect } from 'react';
import { reload } from '../../app/router';
import { fmtTimeFull } from '../../shared/lib/format';
import { useLiveSoon, useReconnect } from '../../shared/lib/live';
import { t } from '../../shared/i18n/i18n';
import { cx, Flash } from '../../shared/ui/bits';
import { Form, Submit } from '../../shared/ui/form';
import { EmptyState } from '../../shared/ui/ScreenState';
import { Shell } from '../shell/Shell';
import { NoticeFiles, type NoticeFile } from './NoticeFiles';

type Row = {
    id: string; title: string; body: string; at: string; by: string; audience: 'all' | 'teams'; teams: string[]; files: NoticeFile[];
    withdrawn: boolean; canAck: boolean; ackedAt: string; corrected: string;
};
type Props = { rows: Row[]; q: string; openCount: number; ok: string; error: string };

function State({ r }: { r: Row }) {
    const [text, cls] = r.withdrawn ? [t('page.notices.withdrawn'), 'is-closed'] : r.ackedAt ? [t('page.notices.confirmed'), 'is-open'] : r.canAck ? [t('page.notices.needsConfirm'), 'is-new'] : ['', ''];
    return text ? <span className={cx('br-pill', cls)}>{text}</span> : null;
}

/** The announcements sent to this person (the site's /notices): all of them, searchable; one not confirmed yet can be confirmed here too */
export default function NoticesPage({ rows, q, openCount, ok, error }: Props) {
    // #n-<id> in the address (from the pop-up): that one is open
    useEffect(() => {
        const at = document.getElementById(location.hash.slice(1));
        if (at instanceof HTMLDetailsElement) at.open = true;
    }, []);
    useLiveSoon('notice', () => reload());
    useReconnect(() => reload());
    return (
        <Shell>
            <main id="main" className="dk-main">
                <header className="dk-head">
                    <div>
                        <h1>{t('page.notices.title')}</h1>
                        <p className="dk-note">{t('page.notices.lead')}</p>
                    </div>
                </header>
                <Flash ok={ok === 'acked' ? t('page.notices.acked') : ''} err={error} />
                <Form className="nb-search" action="/notices" method="get">
                    <input type="search" name="q" key={q} defaultValue={q} placeholder={t('page.notices.searchPlaceholder')} aria-label={t('common.search')} />
                    <Submit className="btn">{t('common.search')}</Submit>
                    {q && <a className="btn btn-quiet" href="/notices">{t('page.notices.clearSearch')}</a>}
                </Form>
                {openCount > 0 && <p className="nb-todo" role="status">{t('page.notices.waitingForYourConfirm', { n: openCount })}</p>}
                {!rows.length && <EmptyState icon="bell">{q ? t('page.notices.nothingMatches') : t('page.notices.noAnnouncements')}</EmptyState>}
                <div className="nb-list">
                    {rows.map((r) => (
                        <details className="nb-item" id={`n-${r.id}`} key={r.id}>
                            <summary className="nb-sum">
                                <span className="nb-title">{r.title}</span>
                                <span className="br-time">{fmtTimeFull(r.at)}</span>
                                <State r={r} />
                            </summary>
                            <div className="nb-body">{r.body}<NoticeFiles id={r.id} files={r.files} /></div>
                            <p className="nb-meta">
                                <span>{r.by || '—'}</span>
                                <span>{r.audience === 'all' ? t('page.notices.everyone') : r.teams.join(' · ')}</span>
                                {r.corrected && <span>{t('ui.NoticeGate.corrected', { at: fmtTimeFull(r.corrected) })}</span>}
                                {r.ackedAt && <span>{t('page.notices.confirmedOn', { at: fmtTimeFull(r.ackedAt) })}</span>}
                            </p>
                            {r.canAck && !r.withdrawn && (
                                <Form className="nb-ack" action={`/notices/${encodeURIComponent(r.id)}/ack`} keep>
                                    <Submit className="btn btn-primary">{t('ui.NoticeGate.readIt')}</Submit>
                                </Form>
                            )}
                        </details>
                    ))}
                </div>
            </main>
        </Shell>
    );
}
